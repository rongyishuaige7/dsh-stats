import { mkdtempSync, mkdirSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { generateKeyPairSync, sign } from 'node:crypto';
import pricing from '../src/pricing.cjs';
import { PricingStore, verifyEnvelope } from '../src/pricing-store.js';
import limits from '../src/pricing-validation.cjs';
import { parsePricingResult, pricingRequestSchema } from '../src/rpc-client.js';

const homes = [];
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const now = Date.parse(pricing.BUILTIN.publishedAt) + 86400000;
const base = structuredClone(pricing.BUILTIN);
function envelope(catalog) { const payload = JSON.stringify(catalog); return { payload, signature: sign(null, Buffer.from(payload), privateKey).toString('base64') }; }
function fixture(fetchImpl) { const home = mkdtempSync(join(tmpdir(), 'pricing-test-')); homes.push(home); return new PricingStore(home, { fetchImpl, now: () => now, publicKey, retryDelays: { auto: [], manual: [] } }); }
function custom(extra = {}) { return { id: 'custom-astra', providerId: 'yi-api', family: 'unknown', canonical: 'gpt-6-astra', aliases: ['gpt-6-astra'], currency: 'CNY', rates: { uncached: 1, output: 2, cacheRead: 0, cacheWrite: null }, sourceUrl: null, retrievedAt: '2026-09-17', confidence: 'estimated', reasoningIncludedInOutput: true, ...extra }; }
function usage(extra = {}) { return { providerId: 'yi-api', model: 'gpt-6-astra', time: now, uncached: 1000, output: 100, ...extra }; }
afterEach(() => { while (homes.length) rmSync(homes.pop(), { recursive: true, force: true }); });

test('signed update adds a new model without changing the plugin and survives restart', async () => {
  const catalog = { ...base, version: base.version + 1, rules: [...base.rules, { ...custom({ providerId: 'gateway', sourceUrl: 'https://example.com/pricing', canonical: 'future-model', aliases: ['future-model'] }) }] };
  const store = fixture(async () => new Response(JSON.stringify(envelope(catalog))));
  expect(store.snapshot().priceUsage(usage({ providerId: 'gateway', model: 'future-model' })).amount).toBeNull();
  expect((await store.refresh()).error).toBeNull();
  expect(store.snapshot().priceUsage(usage({ providerId: 'gateway', model: 'future-model' })).amount).toBeCloseTo(0.0012);
  const restored = new PricingStore(homes[0], { publicKey });
  expect(restored.catalog.version).toBe(catalog.version);
  expect(restored.snapshot().priceUsage(usage({ providerId: 'gateway', model: 'future-model' })).amount).toBeCloseTo(0.0012);
});

test('invalid signature and a failed refresh retain the last valid prices with an explicit error', async () => {
  const valid = envelope({ ...base, version: base.version + 1 });
  let response = valid;
  const store = fixture(async () => new Response(JSON.stringify(response)));
  await store.refresh(); const version = store.catalog.version;
  response = { ...valid, payload: valid.payload.replace('gpt-6-astra', 'evil-model') };
  expect((await store.refresh({ force: true })).error).toBe('pricing-signature-invalid');
  expect(store.catalog.version).toBe(version);
  store.fetch = async () => { throw new Error('private network details'); };
  expect((await store.refresh({ force: true })).error).toBe('pricing-update-failed');
  expect(store.catalog.version).toBe(version);
});

test('replayed versions and mutations of an existing version are rejected', async () => {
  let value = { ...base, version: base.version + 1 };
  const store = fixture(async () => new Response(JSON.stringify(envelope(value))));
  await store.refresh(); value = base;
  expect((await store.refresh({ force: true })).error).toBe('pricing-version-regressed');
  value = { ...base, version: base.version + 1, publishedAt: '2026-09-17T09:00:00Z' };
  expect((await store.refresh({ force: true })).error).toBe('pricing-version-conflict');
});

test('custom scoped prices take precedence, preview does not save, and stale revisions cannot overwrite settings', async () => {
  const store = fixture(vi.fn());
  const before = store.snapshot().priceUsage(usage()).amount;
  expect(store.preview([custom()]).priceUsage(usage()).amount).toBeCloseTo(0.0012);
  expect(store.snapshot().priceUsage(usage()).amount).toBe(before);
  store.save({ revision: 0, autoUpdate: false, overrides: [custom()] });
  expect(store.snapshot().priceUsage(usage()).amount).toBeCloseTo(0.0012);
  expect(store.snapshot().priceUsage(usage({ providerId: 'another-gateway' })).amount).toBe(before);
  expect(() => store.save({ revision: 0, autoUpdate: true, overrides: [] })).toThrow('conflict');
  await store.refresh(); expect(store.fetch).not.toHaveBeenCalled();
});

test('request times choose different historical prices inside the same half-hour slot', () => {
  const split = '2026-09-17T08:15:00Z';
  const engine = pricing.createPricing(base, [custom({ id: 'old', effectiveTo: split }), custom({ id: 'new', effectiveFrom: split, rates: { uncached: 2, output: 4, cacheRead: 0, cacheWrite: null } })]);
  const at = Date.parse(split);
  expect(engine.priceUsage(usage({ time: at - 1 })).amount).toBeCloseTo(0.0012);
  expect(engine.priceUsage(usage({ time: at })).amount).toBeCloseTo(0.0024);
  expect(() => pricing.createPricing(base, [custom(), custom({ id: 'overlap' })])).toThrow('overlapping');
});

test('missing cache prices preserve known costs and cannot turn missing tokens into free usage', () => {
  const engine = pricing.createPricing(base, [custom()]);
  const cost = engine.priceUsage(usage({ cacheWrite: 50 }));
  expect(cost).toMatchObject({ status: 'partial', unpricedTokens: 50, amount: 0.0012 });
  expect(engine.priceUsage(usage({ uncached: 0, output: 0, cacheWrite: 50 }))).toMatchObject({ status: 'unsupported', amount: null, unpricedTokens: 50 });
  expect(engine.priceUsage(usage({ accountType: 'subscription' })).status).toBe('subscription');
});

test('catalog rejects unsupported structures and invalid rates even if signed', () => {
  for (const rate of [-1, Infinity, '0']) {
    expect(() => pricing.createPricing(base, [custom({ rates: { uncached: rate, cacheRead: 0, cacheWrite: null, output: 1 } })])).toThrow();
  }
  expect(() => verifyEnvelope(envelope({ ...base, schemaVersion: 999 }), publicKey)).toThrow();
});

test('rollback remains pinned during in-flight refresh and across restarts; resume loads newest valid cache', { timeout: 20000 }, async () => {
  let value = { ...base, version: base.version + 1 };
  const store = fixture(async () => new Response(JSON.stringify(envelope(value))));
  await store.refresh();
  value = { ...base, version: base.version + 2 };
  await store.refresh({ force: true });
  const restore = base.version + 1;
  let release;
  store.fetch = () => new Promise(resolve => { release = resolve; });
  const pending = store.refresh({ force: true });
  store.rollback(restore, 0);
  release(new Response(JSON.stringify(envelope({ ...base, version: base.version + 3 }))));
  await pending;
  expect(store.catalog.version).toBe(restore);
  const reopened = new PricingStore(homes[0], { publicKey });
  expect(reopened.catalog.version).toBe(restore);
  expect(reopened.settings.autoUpdate).toBe(false);
  store.save({ revision: 1, autoUpdate: true, overrides: [] });
  expect(store.catalog.version).toBe(base.version + 2);
  expect(store.settings.pinnedVersion).toBeNull();
});

test('another process settings are reloaded and stale writes are rejected', () => {
  const first = fixture(vi.fn());
  const second = new PricingStore(homes[0], { publicKey });
  first.save({ revision: 0, autoUpdate: false, overrides: [custom()] });
  expect(() => second.save({ revision: 0, autoUpdate: true, overrides: [] })).toThrow('pricing-settings-conflict');
  expect(second.snapshot().priceUsage(usage()).amount).toBeCloseTo(0.0012);
});

test('rollback and restart use only rules present in the signed selected catalog', { timeout: 20000 }, async () => {
  const older = { ...base, version: base.version + 1, rules: base.rules.filter(r => r.canonical !== 'gemini-3.8-flash') };
  let selected = older;
  const store = fixture(async () => new Response(JSON.stringify(envelope(selected))));
  const row = usage({ providerId: 'google', model: 'gemini-3.8-flash', time: Date.parse('2026-10-17T12:00:00Z') });
  await store.refresh();
  expect(store.snapshot().priceUsage(row).status).toBe('unsupported');
  selected = { ...base, version: base.version + 2 };
  await store.refresh({ force: true });
  expect(store.snapshot().priceUsage(row).amount).not.toBeNull();
  const result = store.rollback(older.version, 0);
  expect(store.snapshot().RULES).toEqual(JSON.parse(result.catalogJson).rules);
  expect(store.snapshot().priceUsage(row).status).toBe('unsupported');
  const reopened = new PricingStore(homes.at(-1), { publicKey });
  expect(reopened.snapshot().priceUsage(row).status).toBe('unsupported');
  expect(reopened.snapshot().RULES).toHaveLength(older.rules.length);
});

test('preview fingerprints detect intervening price updates and custom revisions are archived', async () => {
  const store = fixture(async () => new Response(JSON.stringify(envelope({ ...base, version: base.version + 1 }))));
  const fingerprint = store.fingerprint;
  await store.refresh();
  expect(() => store.save({ revision: 0, autoUpdate: true, overrides: [custom()], fingerprint })).toThrow('pricing-settings-conflict');
  store.save({ revision: 0, autoUpdate: true, overrides: [custom()] });
  const { readFileSync } = await import('node:fs');
  expect(JSON.parse(readFileSync(join(store.dir, 'settings-1.json'), 'utf8')).overrides[0].id).toBe('custom-astra');
  expect(() => pricing.validateOverrides([custom(), custom({ id: 'relay', accountType: 'relay' })])).toThrow('overlapping');
});

test('disposing the host cancels updates without recreating its data directory', async () => {
  let release;
  const store = fixture(() => new Promise(resolve => { release = resolve; }));
  const pending = store.refresh();
  store.close();
  release(new Response(JSON.stringify(envelope({ ...base, version: base.version + 1 }))));
  await pending;
  const { existsSync } = await import('node:fs');
  expect(existsSync(store.dir)).toBe(false);
  expect(store.catalog.version).toBe(base.version);
});

test('a malformed stale lock is reclaimed but a fresh lock stays busy', () => {
  const home = mkdtempSync(join(tmpdir(), 'pricing-lock-'));
  homes.push(home);
  const store = new PricingStore(home, { publicKey });
  const dir = join(home, 'plugins', 'dsh-stats', 'pricing');
  mkdirSync(dir, { recursive: true });
  const lock = join(dir, 'settings.lock');
  writeFileSync(lock, '');
  expect(() => store.withLock(() => 1)).toThrow('pricing-settings-busy');
  const old = new Date(Date.now() - 11 * 60 * 1000);
  utimesSync(lock, old, old);
  expect(store.withLock(() => 42)).toBe(42);
});

test('status reuses the catalog history until the directory changes', () => {
  const home = mkdtempSync(join(tmpdir(), 'pricing-history-'));
  homes.push(home);
  const store = new PricingStore(home, { publicKey });
  mkdirSync(store.dir, { recursive: true });
  writeFileSync(join(store.dir, 'catalog-2.json'), '{}');
  expect(store.status().history).toEqual([2]);
  writeFileSync(join(store.dir, 'catalog-3.json'), '{}');
  const future = new Date(Date.now() + 2000);
  utimesSync(store.dir, future, future);
  expect(store.status().history).toEqual([3, 2]);
});

const versionsOf = (dir, prefix) => readdirSync(dir).filter(name => new RegExp('^' + prefix + '-\\d+\\.json$').test(name))
  .map(name => Number(name.slice(prefix.length + 1, -5))).sort((a, b) => b - a);

test('catalog snapshots are pruned to the newest 20 but the pinned and active versions survive', { timeout: 15000 }, async () => {
  let value = { ...base, version: base.version + 1 };
  const store = fixture(async () => new Response(JSON.stringify(envelope(value))));
  await store.refresh();
  store.rollback(base.version + 1, 0);
  for (let v = base.version + 2; v <= base.version + 25; v++) writeFileSync(join(store.dir, 'catalog-' + v + '.json'), '{}');
  value = { ...base, version: base.version + 50 };
  expect((await store.refresh({ force: true })).error).toBeNull();
  const kept = Array.from({ length: 19 }, (_, i) => base.version + 25 - i);
  expect(versionsOf(store.dir, 'catalog')).toEqual([base.version + 50, ...kept, base.version + 1]);
  expect(store.catalog.version).toBe(base.version + 1);
  expect(new PricingStore(homes[0], { publicKey }).catalog.version).toBe(base.version + 1);
  // Unpinning makes the newest download active; the old pin is then ordinary history.
  store.save({ revision: 1, autoUpdate: true, overrides: [] });
  value = { ...base, version: base.version + 51 };
  await store.refresh({ force: true });
  expect(store.catalog.version).toBe(base.version + 51);
  expect(versionsOf(store.dir, 'catalog')).toHaveLength(20);
  expect(versionsOf(store.dir, 'catalog')).not.toContain(base.version + 1);
});

test('a snapshot that cannot be removed does not fail the update', async () => {
  const store = fixture(async () => new Response(JSON.stringify(envelope({ ...base, version: base.version + 30 }))));
  mkdirSync(join(store.dir, 'catalog-1.json'), { recursive: true });
  for (let v = base.version + 2; v <= base.version + 21; v++) writeFileSync(join(store.dir, 'catalog-' + v + '.json'), '{}');
  expect((await store.refresh()).error).toBeNull();
  expect(store.catalog.version).toBe(base.version + 30);
  const kept = Array.from({ length: 19 }, (_, i) => base.version + 21 - i);
  expect(versionsOf(store.dir, 'catalog')).toEqual([base.version + 30, ...kept, 1]);
});

test('settings revisions are pruned to the newest 10 and the store reopens from the latest', { timeout: 15000 }, () => {
  const store = fixture(vi.fn());
  for (let revision = 0; revision < 12; revision++) store.save({ revision, autoUpdate: revision % 2 === 0, overrides: [] });
  expect(versionsOf(store.dir, 'settings')).toEqual(Array.from({ length: 10 }, (_, i) => 12 - i));
  const reopened = new PricingStore(homes[0], { publicKey });
  expect(reopened.settings).toMatchObject({ revision: 12, autoUpdate: false });
});

test('large escaped catalogs survive download, disk restart, rollback and browser RPC', { timeout: 20000 }, async () => {
  const catalog = { ...base, version: base.version + 1, rules: Array.from({ length: 3100 }, (_, i) => custom({
    id: 'large-' + i, canonical: 'large-' + i, aliases: ['large-' + i],
    sourceUrl: 'https://example.com/pricing', note: '"\\'.repeat(500),
  })) };
  const signed = envelope(catalog), transfer = JSON.stringify(signed);
  expect(Buffer.byteLength(signed.payload)).toBeLessThan(limits.MAX_CATALOG_BYTES);
  expect(Buffer.byteLength(transfer)).toBeGreaterThan(limits.MAX_CATALOG_BYTES);
  expect(Buffer.byteLength(transfer)).toBeLessThan(limits.MAX_ENVELOPE_BYTES);
  const store = fixture(async () => new Response(transfer));
  const result = await store.refresh();
  expect(result.error).toBeNull();
  expect(parsePricingResult(result).version).toBe(catalog.version);
  const restored = new PricingStore(homes.at(-1), { publicKey });
  expect(restored.catalog.version).toBe(catalog.version);
  expect(restored.error).toBeNull();
  expect(parsePricingResult(restored.rollback(catalog.version, 0)).version).toBe(catalog.version);
  expect(new PricingStore(homes.at(-1), { publicKey }).catalog.version).toBe(catalog.version);
});

test('host and RPC limits count UTF-8 bytes for multibyte overrides and catalog strings', () => {
  const overrides = Array.from({ length: 400 }, (_, i) => custom({ id: 'utf8-' + i, canonical: 'utf8-' + i, aliases: ['utf8-' + i], note: '中'.repeat(1000) }));
  const json = JSON.stringify(overrides);
  expect(json.length).toBeLessThan(limits.MAX_OVERRIDES_BYTES);
  expect(Buffer.byteLength(json)).toBeGreaterThan(limits.MAX_OVERRIDES_BYTES);
  expect(() => pricing.validateOverrides(overrides)).toThrow('overrides bytes');
  expect(pricingRequestSchema.safeParse({ action: 'save', overridesJson: json }).success).toBe(false);
  const store = fixture(vi.fn());
  expect(() => parsePricingResult({ ...store.status(), catalogJson: '中'.repeat(Math.ceil(limits.MAX_CATALOG_BYTES / 3)) })).toThrow('UTF-8');
  expect(() => parsePricingResult({ ...store.status(), catalogJson: 'a'.repeat(limits.MAX_CATALOG_BYTES) })).not.toThrow();
});

test.each([true, false])('oversized envelope is rejected and cancelled (content-length: %s)', async (header) => {
  let cancelled = false;
  const store = fixture(async () => new Response(new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(limits.MAX_ENVELOPE_BYTES + 1)); },
    cancel() { cancelled = true; },
  }), { headers: header ? { 'content-length': String(limits.MAX_ENVELOPE_BYTES + 1) } : {} }));
  expect((await store.refresh()).error).toBe('pricing-response-too-large');
  expect(cancelled).toBe(true);
  expect(store.catalog.version).toBe(base.version);
});
