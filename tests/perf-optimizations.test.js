import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { z } from 'zod';
import { StatsService } from '../src/index.js';
import { TYPERT } from '../src/typert-host.js';
import { TYPERT_REMOTE } from '../src/typert-remote-client.js';
import { mergePricedSlotUsages, rawSlotUsages, repriceSnapshot, slotUsages } from '../src/host-usage.js';
import { deriveSessionInfoFromEvents } from '../src/host-sessions.js';
import {
	diskCachePath,
	flushDiskCache,
	isRealFileRevision,
	loadDiskCache,
	loadDiskCacheAsync,
	scheduleDiskCacheSave,
	serializeEntriesWithinBudget,
	writeDiskCacheAtomic
} from '../src/host-disk-cache.js';

const require = createRequire(import.meta.url);
const pricing = require('../src/pricing.cjs');
const createRpcSchemas = require('../src/rpc-schemas.cjs');
const {
	aggregateSnapshotFingerprint,
	readAggregateSnapshot,
	writeAggregateSnapshot
} = require('../src/client-cache.cjs');

const createdHomes = [];
const originalHome = process.env.DSH_HOME;

afterEach(() => {
	if (originalHome === undefined) delete process.env.DSH_HOME;
	else process.env.DSH_HOME = originalHome;
	while (createdHomes.length) rmSync(createdHomes.pop(), { recursive: true, force: true });
});

function tempHome() {
	const dir = mkdtempSync(join(tmpdir(), 'dsh-stats-perf-'));
	createdHomes.push(dir);
	process.env.DSH_HOME = dir;
	return dir;
}

describe('post-pricing 30-minute slotUsage merge', () => {
	test('merges same-slot same-rate calls with zero cost loss and splits across context thresholds', () => {
		const slotBase = Date.parse('2026-09-10T10:00:00+08:00');
		const usages = [
			{ time: slotBase + 1000, providerId: 'deepseek', model: 'deepseek-v4-flash', accountType: 'api', serviceTier: 'standard', uncached: 1000, output: 200, cacheRead: 5000, cacheWrite: 0, reasoning: 0 },
			{ time: slotBase + 2500, providerId: 'deepseek', model: 'deepseek-v4-flash', accountType: 'api', serviceTier: 'standard', uncached: 2000, output: 300, cacheRead: 8000, cacheWrite: 0, reasoning: 0 },
			{ time: slotBase + 5000, providerId: 'deepseek', model: 'deepseek-v4-flash', accountType: 'api', serviceTier: 'standard', uncached: 3000, output: 400, cacheRead: 12000, cacheWrite: 0, reasoning: 0 },
		];
		const raw = rawSlotUsages(usages, pricing);
		const merged = slotUsages(usages, pricing);
		expect(raw).toHaveLength(3);
		expect(merged).toHaveLength(1);
		expect(merged[0]).toMatchObject({ uncached: 6000, output: 900, cacheRead: 25000 });
		const rawTotal = raw.reduce((s, r) => s + r.cost.amount, 0);
		expect(merged[0].cost.amount).toBeCloseTo(rawTotal, 10);
		const rawOffPeak = raw.reduce((s, r) => s + (r.cost.pricing?.offPeakAmount || 0), 0);
		if (rawOffPeak > 0) expect(merged[0].cost.pricing.offPeakAmount).toBeCloseTo(rawOffPeak, 10);

		// Gemini 200k long-context split must stay separate even inside the same 30-min slot.
		const geminiUsages = [
			{ time: slotBase + 1000, providerId: 'google', model: 'gemini-2.5-pro', accountType: 'api', serviceTier: 'standard', uncached: 10000, output: 100, cacheRead: 50000, cacheWrite: 0, reasoning: 0 },
			{ time: slotBase + 2000, providerId: 'google', model: 'gemini-2.5-pro', accountType: 'api', serviceTier: 'standard', uncached: 10000, output: 100, cacheRead: 220000, cacheWrite: 0, reasoning: 0 },
		];
		const mergedGemini = mergePricedSlotUsages(rawSlotUsages(geminiUsages, pricing), pricing);
		expect(mergedGemini).toHaveLength(2);
	});

	test('respects custom override contextThreshold during slotUsages pre-bucketing', () => {
		const slotBase = Date.parse('2026-09-10T10:00:00+08:00');
		const customEngine = pricing.createPricing(pricing.BUILTIN, [{
			id: 'custom-tiered-128k',
			family: 'custom',
			providerId: 'my-relay',
			canonical: 'relay-x',
			aliases: ['relay-x'],
			currency: 'CNY',
			confidence: 'exact',
			sourceUrl: null,
			retrievedAt: '2026-10-01',
			reasoningIncludedInOutput: true,
			contextThreshold: 128000,
			contextTiers: {
				short: { uncached: 1, cacheRead: 0.1, cacheWrite: 1, output: 2 },
				long: { uncached: 10, cacheRead: 1, cacheWrite: 10, output: 20 }
			}
		}]);
		const usages = [
			{ time: slotBase + 1000, providerId: 'my-relay', model: 'relay-x', accountType: 'api', serviceTier: 'standard', contextTokens: 50000, uncached: 50000, output: 1000, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
			{ time: slotBase + 2000, providerId: 'my-relay', model: 'relay-x', accountType: 'api', serviceTier: 'standard', contextTokens: 140000, uncached: 140000, output: 1000, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
		];
		const raw = rawSlotUsages(usages, customEngine);
		const bucketed = slotUsages(usages, customEngine);
		expect(bucketed).toHaveLength(2);
		const rawSum = raw.reduce((sum, row) => sum + row.cost.amount, 0);
		const bucketSum = bucketed.reduce((sum, row) => sum + row.cost.amount, 0);
		expect(bucketSum).toBeCloseTo(rawSum, 10);
	});

	test('repriceSnapshot uses _rawSlotUsage when present for exact preview repricing', () => {
		const slotBase = Date.parse('2026-09-10T10:00:00+08:00');
		const usages = [
			{ time: slotBase + 1000, providerId: 'deepseek', model: 'deepseek-v4-flash', accountType: 'api', serviceTier: 'standard', uncached: 500000, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
			{ time: slotBase + 2000, providerId: 'deepseek', model: 'deepseek-v4-flash', accountType: 'api', serviceTier: 'standard', uncached: 500000, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
		];
		const raw = rawSlotUsages(usages, pricing);
		const merged = mergePricedSlotUsages(raw, pricing);
		const session = { id: 's1', slotUsage: merged, modelUsage: [], cost: pricing.summarizeCostsCny(merged.map(r => r.cost)) };
		Object.defineProperty(session, '_rawSlotUsage', { value: raw, enumerable: false });
		const snapshot = { projects: [{ id: 'p1', sessions: [session], cost: session.cost }], cost: session.cost };
		const custom = pricing.createPricing(pricing.BUILTIN, [{
			id: 'custom/ds', providerId: 'deepseek', family: 'deepseek', canonical: 'deepseek-v4-flash', aliases: ['deepseek-v4-flash'],
			currency: 'CNY', sourceUrl: null, retrievedAt: '2026-09-10', confidence: 'estimated', reasoningIncludedInOutput: true,
			rates: { uncached: 42, cacheRead: 0, cacheWrite: 0, output: 0 },
		}]);
		const repriced = repriceSnapshot(snapshot, custom);
		expect(repriced.projects[0].sessions[0].slotUsage).toHaveLength(1);
		expect(repriced.cost.totals[0].amount).toBeCloseTo(42, 8);
	});

	test('pre-bucketed slotUsages preserves partial cacheWrite status and mid-slot effectiveFrom splits', () => {
		const slotBase = Date.parse('2026-09-10T10:00:00Z');
		const midSlot = new Date(slotBase + 10 * 60 * 1000).toISOString();
		const engine = pricing.createPricing(pricing.BUILTIN, [
			{
				id: 'custom/null-cw-a', providerId: 'custom-co', family: 'custom', canonical: 'custom-m', aliases: ['custom-m'],
				currency: 'CNY', sourceUrl: null, retrievedAt: '2026-09-10', confidence: 'exact', reasoningIncludedInOutput: true,
				effectiveTo: midSlot,
				rates: { uncached: 10, cacheRead: 1, cacheWrite: null, output: 20 },
			},
			{
				id: 'custom/null-cw-b', providerId: 'custom-co', family: 'custom', canonical: 'custom-m', aliases: ['custom-m'],
				currency: 'CNY', sourceUrl: null, retrievedAt: '2026-09-10', confidence: 'exact', reasoningIncludedInOutput: true,
				effectiveFrom: midSlot,
				rates: { uncached: 30, cacheRead: 3, cacheWrite: null, output: 60 },
			}
		]);
		const usages = [
			{ time: slotBase + 1000, providerId: 'custom-co', model: 'custom-m', accountType: 'api', serviceTier: 'standard', uncached: 100000, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
			{ time: slotBase + 2000, providerId: 'custom-co', model: 'custom-m', accountType: 'api', serviceTier: 'standard', uncached: 100000, output: 0, cacheRead: 0, cacheWrite: 5000, reasoning: 0 },
			{ time: slotBase + 15 * 60 * 1000, providerId: 'custom-co', model: 'custom-m', accountType: 'api', serviceTier: 'standard', uncached: 100000, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
		];
		const fast = slotUsages(usages, engine);
		const ref = mergePricedSlotUsages(rawSlotUsages(usages, engine), engine);
		expect(fast).toHaveLength(3);
		expect(fast).toEqual(ref);
		expect(fast.map(r => r.cost.status)).toEqual(['exact', 'partial', 'exact']);
		expect(fast.reduce((s, r) => s + r.cost.exactAmount, 0)).toBeCloseTo(4, 10);
		expect(fast.reduce((s, r) => s + r.cost.estimatedAmount, 0)).toBeCloseTo(1, 10);
	});
});

describe('fast strict aggregate validator', () => {
	const schemas = createRpcSchemas(z);
	function validPayload() {
		return {
			projects: [{
				id: 'p1', name: 'Demo', path: '/tmp/demo', sessionCount: 1, subagentCount: 0, lastActiveAt: 1000,
				stats: { turns: 1, steps: 1, llmMs: 10, toolMs: 0, ttftMs: 5, ttftSteps: 1, decodeMs: 5, decodeTokens: 10, uncached: 100, output: 10, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
				cost: { status: 'exact', totals: [{ currency: 'CNY', amount: 0.5, exactAmount: 0.5, estimatedAmount: 0 }], unpricedTokens: 0, unknownRows: 0 },
				sessions: [{
					id: 's1', title: 'Test', updatedAt: 1000, createdAt: 900, model: 'deepseek-v4-flash',
					providerId: 'deepseek', providerFamily: 'deepseek', modelRaw: 'deepseek-v4-flash', modelCanonical: 'deepseek-v4-flash', accountType: 'api',
					modelUsage: [], cost: { status: 'exact', totals: [], unpricedTokens: 0, unknownRows: 0 },
					archived: false, blank: false, subagent: false, origin: null, parentSession: null, seedLength: null,
					calls: 1,
					stats: { turns: 1, steps: 1, llmMs: 10, toolMs: 0, ttftMs: 5, ttftSteps: 1, decodeMs: 5, decodeTokens: 10, uncached: 100, output: 10, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
					durMs: 10, slots: [{ slot: 10, ms: 10 }], slotStats: [],
					slotUsage: [{
						model: 'deepseek-v4-flash', providerId: 'deepseek', providerFamily: 'deepseek', modelRaw: 'deepseek-v4-flash', modelCanonical: 'deepseek-v4-flash', accountType: 'api',
						serviceTier: 'standard', contextTokens: 100, contextOver512k: false, slot: 10, time: 1000,
						uncached: 100, output: 10, cacheRead: 0, cacheWrite: 0, reasoning: 0,
						cost: {
							status: 'exact', amount: 0.5, currency: 'CNY', exactAmount: 0.5, estimatedAmount: 0, unpricedTokens: 0,
							ruleId: 'r1', sourceUrl: 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing', retrievedAt: '2026-09-10',
							providerId: 'deepseek', providerFamily: 'deepseek', modelCanonical: 'deepseek-v4-flash',
							pricing: { catalogVersion: 1, ruleRevision: 'r1', pricedAt: 1000, basis: 'provider', timeOfUse: 'offPeak' }
						}
					}],
					quality: 'exact', cwd: '/tmp/demo'
				}]
			}],
			cost: { status: 'exact', totals: [], unpricedTokens: 0, unknownRows: 0 },
			timeline: { slotMinutes: 30, days: [{ date: '2026-09-10', dayTotalMs: 10, slotBlocks: [{ slot: 0, projectId: 'p1', name: 'Demo', colorIndex: 0, ms: 10 }] }] },
			meta: { schemaVersion: 2, source: 'host', generatedAt: 1000, degraded: false, warnings: [] }
		};
	}

	test('accepts valid v2 payload and rejects strict/type/URL violations', () => {
		const ok = validPayload();
		expect(schemas.aggregateSchema.parse(ok)).toBe(ok);
		expect(schemas.parseAggregateResult(ok)).toBe(ok);

		const extraKey = validPayload();
		extraKey.projects[0].unexpected = 123;
		expect(() => schemas.aggregateSchema.parse(extraKey)).toThrow(/Unrecognized key/);

		const badUrl = validPayload();
		badUrl.projects[0].sessions[0].slotUsage[0].cost.sourceUrl = 'not-a-url';
		expect(() => schemas.parseAggregateResult(badUrl)).toThrow(/sourceUrl/);

		const negToken = validPayload();
		negToken.projects[0].stats.uncached = -1;
		expect(() => schemas.aggregateSchema.parse(negToken)).toThrow(/projects\[0\]\.stats\.uncached/);
	});

	test('every manifest codec is a real Zod v4 schema, as typert loaders before Harness 0.1.7 require', () => {
		const codecs = [
			...TYPERT.invocations.map(row => [row.id, row]),
			...TYPERT_REMOTE.descriptors.map(row => ['remote ' + row.id, row]),
		].flatMap(([id, row]) => [[id + ':result', row.result], ...row.parameters.map(param => [id + ':' + param.name, param.codec])]);
		expect(codecs.length).toBeGreaterThanOrEqual(14);
		for (const [name, codec] of codecs) expect(codec.schema instanceof z.ZodType && '_zod' in codec.schema, name).toBe(true);
	});

	test('the manifest schema returns the payload as is and reports the failing path', () => {
		const ok = validPayload();
		expect(schemas.aggregateSchema.safeParse(ok)).toMatchObject({ success: true });
		expect(schemas.aggregateSchema.safeParse(ok).data).toBe(ok);
		const bad = validPayload();
		bad.projects[0].sessions[0].stats.output = 'x';
		const result = schemas.aggregateSchema.safeParse(bad);
		expect(result.success).toBe(false);
		expect(result.error.issues[0].path).toEqual(['projects', 0, 'sessions', 0, 'stats', 'output']);
		expect(schemas.aggregateSchema.safeParse(undefined).success).toBe(false);
	});
});

describe('non-allocating packed chunk derivation', () => {
	test('computes exact times, activityTimes and firstTokenTime from packed chunks', () => {
		const t0 = Date.parse('2026-09-10T10:00:00+08:00');
		const info = deriveSessionInfoFromEvents([
			{ type: 'session', seq: 0, time: t0, version: 4 },
			{ type: 'step/start', seq: 1, time: t0 + 100, data: { turn: 1, step: 0 } },
			{ type: 'text-chunks', seq0: 2, time0: t0 + 250, data: { turn: 1, step: 0, index: 0, dt: [20, 30], texts: ['', 'hi', '!'] } },
			{ type: 'assistant/message', seq: 5, time: t0 + 400, data: { turn: 1, step: 0, usage: { inputTokens: 100, outputTokens: 20 }, message: { source: { provider: 'deepseek', model: 'deepseek-v4-flash' } } } },
			{ type: 'step/end', seq: 6, time: t0 + 410, data: { turn: 1, step: 0 } },
		]);
		expect(info.seqGap).toBe(false);
		expect(info.malformedRecords).toBe(0);
		expect(info.lastSeq).toBe(6);
		expect(info.times).toEqual([t0, t0 + 100, t0 + 250, t0 + 270, t0 + 300, t0 + 400, t0 + 410]);
		// First non-empty token delta is index 1 ('hi') at t0 + 270, so TTFT = 170ms.
		expect(info.stats.ttftMs).toBe(170);
		expect(info.stats.ttftSteps).toBe(1);
		expect(info.stats.decodeMs).toBe(130);
		expect(info.stats.decodeTokens).toBe(20);
	});
});

describe('host persistent disk cache, zero-token skip, deduped listing and snapshot reuse', () => {
	test('disk cache persists real file revisions across cold StatsService restarts and invalidates on change', async () => {
		const home = tempHome();
		const now = Date.parse('2026-12-12T12:00:00+08:00');
		const logPath = join(home, 's-disk.v4.jsonl');
		writeFileSync(logPath, JSON.stringify({ type: 'session', time: now }) + '\n');
		const statRev = async () => {
			const st = await fs.stat(logPath, { bigint: true });
			return `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
		};
		expect(isRealFileRevision(await statRev())).toBe(true);
		expect(isRealFileRevision('r1')).toBe(false);

		const header = { id: 's-disk', cwd: '/tmp/disk', createdAt: now, version: 4, isSeeded: false };
		const events = [
			{ type: 'step/start', seq: 0, time: now, data: { turn: 1, step: 0 } },
			{ type: 'assistant/message', seq: 1, time: now + 200, data: { turn: 1, step: 0, usage: { inputTokens: 400, outputTokens: 50 }, message: { source: { provider: 'deepseek', model: 'deepseek-v4-flash' } } } },
			{ type: 'step/end', seq: 2, time: now + 250, data: { turn: 1, step: 0 } },
		];
		let rev = await statRev();
		const open1 = vi.fn(async () => ({ header, inheritedEventCount: 0, readEvents: async () => events, close: async () => {} }));
		const makeOwner = (open) => ({
			ctx: {
				workspaceRegistry: { list: () => [{ id: 'w1', title: 'Disk', path: '/tmp/disk', sessionIds: ['s-disk'] }] },
				sessions: { get: () => undefined, list: () => [] },
				sessionPersistence: { list: async () => [{ header, revision: rev, formatStatus: 'current', location: { kind: 'jsonl', path: logPath } }] },
				sessionData: { open },
				sessionProjections: { getProjections: () => ({ asOfSeq: 2, values: { title: 'Disk Session' }, meta: {} }), getProjectionsFromCache: () => undefined },
			}
		});

		const owner1 = makeOwner(open1);
		const r1 = await StatsService.prototype.aggregate.call(owner1);
		expect(open1).toHaveBeenCalledTimes(1);
		expect(r1.projects[0].sessions[0].stats).toMatchObject({ uncached: 400, output: 50, turns: 1 });

		// Wait for scheduled atomic disk flush.
		await vi.waitFor(() => {
			expect(loadDiskCache(home).has('s-disk')).toBe(true);
		});

		// Second completely fresh StatsService instance hydrates from disk: zero log opens!
		const open2 = vi.fn(async () => { throw new Error('should hydrate from disk cache'); });
		const owner2 = makeOwner(open2);
		const r2 = await StatsService.prototype.aggregate.call(owner2);
		expect(open2).not.toHaveBeenCalled();
		expect(r2.projects[0].sessions[0].stats).toMatchObject({ uncached: 400, output: 50, turns: 1 });

		// Mutate the file revision -> third fresh instance must invalidate and re-open.
		writeFileSync(logPath, JSON.stringify({ type: 'session', time: now }) + '\n{"type":"step/end"}\n');
		rev = await statRev();
		const open3 = vi.fn(async () => ({ header, inheritedEventCount: 0, readEvents: async () => events, close: async () => {} }));
		const owner3 = makeOwner(open3);
		await StatsService.prototype.aggregate.call(owner3);
		expect(open3).toHaveBeenCalledTimes(1);

		// Corrupt disk cache file fails soft, and an explicit atomic write
		// supersedes any pending scheduled flush without racing.
		mkdirSync(join(home, 'cache'), { recursive: true });
		writeFileSync(diskCachePath(home), '{broken-json');
		expect(loadDiskCache(home).size).toBe(0);
		await writeDiskCacheAtomic(home, { version: 999, entries: {} });
		await flushDiskCache(home);
		expect(loadDiskCache(home).size).toBe(0);
		expect((await loadDiskCacheAsync(home)).size).toBe(0);

		// Eviction keeps newest sessions when UTF-8 payload exceeds budget.
		const entries = new Map();
		for (let i = 0; i < 6; i++) {
			entries.set(`s-${i}`, {
				revision: `1:2:3:4:${i}`,
				metadataKey: '[]',
				warnings: [],
				value: { info: { lastTime: 1000 + i * 100, usages: [], note: '中'.repeat(200) } }
			});
		}
		const trimmedJson = serializeEntriesWithinBudget(entries, 1800);
		expect(trimmedJson).not.toBeNull();
		expect(Buffer.byteLength(trimmedJson, 'utf8')).toBeLessThanOrEqual(1800);
		const trimmedIds = Object.keys(JSON.parse(trimmedJson).entries);
		expect(trimmedIds.length).toBeGreaterThan(0);
		expect(trimmedIds.length).toBeLessThan(6);
		expect(trimmedIds).toContain('s-5');
		expect(trimmedIds).not.toContain('s-0');

		// Deleted sessions are garbage-collected from disk even when zero sessions remain.
		const owner4 = makeOwner(vi.fn(async () => ({ header, inheritedEventCount: 0, readEvents: async () => events, close: async () => {} })));
		await StatsService.prototype.aggregate.call(owner4);
		await flushDiskCache(home);
		expect((await loadDiskCacheAsync(home)).has('s-disk')).toBe(true);
		owner4.ctx.workspaceRegistry = { list: () => [{ id: 'w1', title: 'Disk', path: '/tmp/disk', sessionIds: [] }] };
		owner4.ctx.sessionPersistence = { list: async () => [] };
		await StatsService.prototype.aggregate.call(owner4);
		await flushDiskCache(home);
		expect((await loadDiskCacheAsync(home)).size).toBe(0);
	});

	test('skips sessionData.open for empty zero-token v4 sessions without statsRoute', async () => {
		tempHome();
		const now = Date.parse('2026-12-12T12:00:00+08:00');
		const header = { id: 'empty-cli', cwd: '/tmp/cli', createdAt: now, version: 4, isSeeded: false };
		const open = vi.fn(async () => { throw new Error('empty 0-token session must skip sessionData.open'); });
		const owner = {
			ctx: {
				workspaceRegistry: { list: () => [{ id: 'w1', title: 'CLI', path: '/tmp/cli', sessionIds: ['empty-cli'] }] },
				sessions: { get: () => undefined, list: () => [] },
				sessionPersistence: { list: async () => [{ header, revision: 'r1', formatStatus: 'current' }] },
				sessionData: { open },
				sessionProjections: {
					getProjections: vi.fn(),
					getProjectionsFromCache: () => ({
						asOfSeq: 1,
						values: {
							tokenUsage: { uncachedInputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
							sessionStats: { turns: 0, steps: 0, llmMs: 0, toolMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 },
						},
						meta: {
							tokenUsage: { seq: 1, stateVersion: 2, registered: true, error: false },
							sessionStats: { seq: 1, stateVersion: 1, registered: true, error: false },
						},
					}),
				},
			},
		};
		const res = await StatsService.prototype.aggregate.call(owner);
		expect(open).not.toHaveBeenCalled();
		expect(res.projects[0].sessions[0].stats).toMatchObject({ turns: 0, steps: 0, uncached: 0, output: 0 });
	});

	test('deduplicates persistence.list when sessions.list exists and reuses host aggregate snapshot on unchanged revisions', async () => {
		tempHome();
		const now = Date.parse('2026-12-12T12:00:00+08:00');
		const header = { id: 'snap-1', cwd: '/tmp/snap', createdAt: now, version: 4, isSeeded: false };
		let rev = 'rev-a';
		const persistenceList = vi.fn(async () => [{ header, revision: rev, formatStatus: 'current' }]);
		const queryList = vi.fn(async () => [{ header }]);
		const getProjectionsFromCache = vi.fn(() => ({
			asOfSeq: 2,
			values: {
				sessionStats: { turns: 1, steps: 1, llmMs: 100, toolMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 },
				tokenUsage: { uncachedInputTokens: 100, outputTokens: 20, cacheReadTokens: 0, cacheWriteTokens: 0 },
				statsRoute: {
					origin: null, parentSession: null, seedLength: null, inheritedEventCount: 0,
					current: { providerId: 'deepseek', model: 'deepseek-v4-flash', accountType: 'api', serviceTier: 'standard' },
					routes: [{ providerId: 'deepseek', model: 'deepseek-v4-flash', accountType: 'api', serviceTier: 'standard', slot: Math.floor(now / 1800000), time: now + 50, contextTokens: 100, count: 1, uncached: 100, output: 20, cacheRead: 0, cacheWrite: 0, reasoning: 0 }],
				},
			},
			meta: { statsRoute: { seq: 2, stateVersion: 3, registered: true, error: false } },
		}));
		const owner = {
			ctx: {
				workspaceRegistry: { list: () => [{ id: 'w1', title: 'Snap', path: '/tmp/snap', sessionIds: ['snap-1'] }] },
				sessions: { get: () => undefined, list: () => [] },
				sessionQuery: { listSessions: queryList },
				sessionPersistence: { list: persistenceList },
				sessionData: { open: vi.fn() },
				sessionProjections: { getProjections: vi.fn(), getProjectionsFromCache },
			},
		};

		const first = await StatsService.prototype.aggregate.call(owner);
		expect(persistenceList).toHaveBeenCalledTimes(1);
		expect(queryList).not.toHaveBeenCalled();
		expect(getProjectionsFromCache).toHaveBeenCalledTimes(1);

		// Second call with identical revision and projection watermark hits
		// aggregateSnapshotCache immediately without opening any log files.
		const second = await StatsService.prototype.aggregate.call(owner);
		expect(persistenceList).toHaveBeenCalledTimes(2);
		expect(owner.ctx.sessionData.open).not.toHaveBeenCalled();
		expect(second.projects).toBe(first.projects);
		expect(second.meta.generatedAt).toBeGreaterThanOrEqual(first.meta.generatedAt);
	});

	test('snapshotSignature caches live sessions, invalidates when live title changes, and explicit atomic write wins over queued flush', async () => {
		const home = tempHome();
		const now = Date.parse('2026-12-12T12:00:00+08:00');
		const liveHeader = { id: 'live-1', title: 'Initial Title', cwd: '/tmp/live', createdAt: now, updatedAt: now, version: 4, isSeeded: false };
		const readEvents = vi.fn(async () => [
			{ type: 'step/start', seq: 0, time: now, data: { turn: 1, step: 0 } },
			{ type: 'assistant/message', seq: 1, time: now + 100, data: { turn: 1, step: 0, usage: { inputTokens: 100, outputTokens: 10 }, message: { source: { provider: 'deepseek', model: 'deepseek-v4-flash' } } } },
			{ type: 'step/end', seq: 2, time: now + 120, data: { turn: 1, step: 0 } }
		]);
		const liveSession = {
			seq: 3,
			header: liveHeader,
			inheritedEventCount: 0,
			readEvents
		};
		let persistedTitle = 'Initial Title';
		const owner = {
			ctx: {
				workspaceRegistry: { list: () => [{ id: 'w1', title: 'Live', path: '/tmp/live', sessionIds: ['live-1'] }] },
				sessions: { get: (id) => (id === 'live-1' ? liveSession : undefined), list: () => [liveSession] },
				sessionPersistence: { list: async () => [{ header: { ...liveHeader, title: persistedTitle }, revision: 'rev-live', formatStatus: 'current' }] },
				sessionData: { open: vi.fn() },
				sessionProjections: {
					getProjections: () => ({ asOfSeq: 3, values: { title: liveSession.header.title }, meta: {} }),
					getProjectionsFromCache: () => undefined
				}
			}
		};

		const first = await StatsService.prototype.aggregate.call(owner);
		expect(first.projects[0].sessions[0].title).toBe('Initial Title');
		expect(readEvents).toHaveBeenCalledTimes(1);

		// Unchanged live session reuses aggregateSnapshotCache with zero extra reads.
		const cached = await StatsService.prototype.aggregate.call(owner);
		expect(cached.projects).toBe(first.projects);
		expect(readEvents).toHaveBeenCalledTimes(1);

		// Mutate live title without bumping live.seq or updatedAt -> must invalidate snapshot cache.
		liveSession.header = { ...liveHeader, title: 'Renamed Title' };
		persistedTitle = 'Renamed Title';
		const second = await StatsService.prototype.aggregate.call(owner);
		expect(second.projects).not.toBe(first.projects);
		expect(second.projects[0].sessions[0].title).toBe('Renamed Title');
		expect(readEvents).toHaveBeenCalledTimes(2);

		// Explicit writeDiskCacheAtomic must win over a 0ms scheduled disk flush.
		const sampleEntries = new Map([['s1', {
			revision: '1:2:3:4:5',
			metadataKey: '[]',
			warnings: [],
			value: { info: { lastTime: now, usages: [] } }
		}]]);
		scheduleDiskCacheSave(home, sampleEntries, { debounceMs: 0 });
		await writeDiskCacheAtomic(home, { version: 999, entries: {} });
		await flushDiskCache(home);
		expect(loadDiskCache(home).size).toBe(0);
	});
});

describe('client IndexedDB instant-paint snapshot cache', () => {
	function makeFakeIndexedDB() {
		const stores = new Map();
		const ensureStore = (name) => {
			if (!stores.has(name)) stores.set(name, new Map());
			return stores.get(name);
		};
		return {
			open() {
				const req = {};
				const db = {
					objectStoreNames: { contains: (name) => stores.has(name) },
					createObjectStore: (name) => ensureStore(name),
					transaction(name) {
						const storeMap = ensureStore(name);
						const tx = {};
						tx.objectStore = () => ({
							get(key) {
								const r = {};
								queueMicrotask(() => { r.result = storeMap.get(key); r.onsuccess?.(); });
								return r;
							},
							put(val, key) {
								storeMap.set(key, val);
								queueMicrotask(() => { tx.oncomplete?.(); });
							},
						});
						return tx;
					},
					close() {},
				};
				queueMicrotask(() => {
					req.result = db;
					req.onupgradeneeded?.();
					req.onsuccess?.();
				});
				return req;
			},
		};
	}

	test('fails soft without indexedDB, validates schema v2 shape, and fingerprints without generatedAt', async () => {
		expect(await readAggregateSnapshot({ indexedDB: null })).toBeNull();
		expect(await writeAggregateSnapshot({ projects: [] }, { indexedDB: null })).toBe(false);

		const fakeIdb = makeFakeIndexedDB();
		const now = 1_700_000_000_000;
		const payload = {
			projects: [{ id: 'p1', name: 'Demo', sessionCount: 1, lastActiveAt: now, stats: { turns: 1, steps: 1, uncached: 100, output: 20, cacheRead: 0, cacheWrite: 0 }, sessions: [{ id: 's1', updatedAt: now, calls: 1, archived: false, blank: false, title: 'Hi', stats: { uncached: 100, output: 20, cacheRead: 0, cacheWrite: 0 } }] }],
			cost: { status: 'exact', totals: [{ currency: 'CNY', amount: 1.25, exactAmount: 1.25, estimatedAmount: 0 }], unpricedTokens: 0, unknownRows: 0 },
			timeline: { slotMinutes: 30, days: [{ date: '2026-12-26', dayTotalMs: 60000, slotBlocks: [] }] },
			meta: { schemaVersion: 2, source: 'host', pricingVersion: 1, pricingFingerprint: 'fp-1', generatedAt: now, degraded: false, warnings: [] }
		};
		expect(await writeAggregateSnapshot(payload, { indexedDB: fakeIdb, now: () => now })).toBe(true);
		expect(await readAggregateSnapshot({ indexedDB: fakeIdb, now: () => now + 60_000 })).toEqual(payload);
		// Expired (> 7 days) returns null.
		expect(await readAggregateSnapshot({ indexedDB: fakeIdb, now: () => now + 8 * 86_400_000 })).toBeNull();
		// Fingerprint ignores generatedAt bumps but detects real data changes.
		const sameDataNewTime = { ...payload, meta: { ...payload.meta, generatedAt: now + 60_000 } };
		expect(aggregateSnapshotFingerprint(sameDataNewTime)).toBe(aggregateSnapshotFingerprint(payload));
		const changedCost = { ...payload, cost: { ...payload.cost, totals: [{ currency: 'CNY', amount: 2.5, exactAmount: 2.5, estimatedAmount: 0 }] } };
		expect(aggregateSnapshotFingerprint(changedCost)).not.toBe(aggregateSnapshotFingerprint(payload));
		// Rejects legacy/malformed payloads without schemaVersion 2 or timeline/cost.
		expect(await writeAggregateSnapshot({ projects: [], meta: { schemaVersion: 1, source: 'host', generatedAt: now } }, { indexedDB: fakeIdb, now: () => now })).toBe(false);
		expect(await writeAggregateSnapshot({ projects: [], meta: { schemaVersion: 2, source: 'host', generatedAt: now } }, { indexedDB: fakeIdb, now: () => now })).toBe(false);
		// Manually poison IDB with a v1 record and ensure read rejects it cleanly.
		const req = fakeIdb.open();
		await new Promise((resolve) => { queueMicrotask(resolve); });
		req.result.transaction('snapshots').objectStore('snapshots').put({ savedAt: now, data: { projects: [], meta: { schemaVersion: 1, source: 'host', generatedAt: now } } }, 'aggregate-v2');
		expect(await readAggregateSnapshot({ indexedDB: fakeIdb, now: () => now + 1000 })).toBeNull();
	});
});
