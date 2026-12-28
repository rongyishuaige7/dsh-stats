import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { StatsService } from '../src/index.js';
import { collectAccounts } from '../src/accounts.js';
import { infoFromProjectionValues } from '../src/host-sessions.js';
import { mergePricedSlotUsages, rawSlotUsages, slotUsages } from '../src/host-usage.js';
import { flushDiskCache, loadDiskCacheAsync, serializeEntriesWithinBudget } from '../src/host-disk-cache.js';

const require = createRequire(import.meta.url);
const pricing = require('../src/pricing.cjs');
const { exportFileName, usageCacheSaving, usagePeakDetail } = require('../src/client-format.cjs');
const { applyDate, applyMonthRange, dayStartMs, modelAgg, providerSpend } = require('../src/client-data.cjs');
const { accountRunway } = require('../src/client-balance-model.cjs');
const { channelBreakdown, monthPoints } = require('../src/client-trends-model.cjs');
const { createBudgetSync } = require('../src/client-budget-sync.cjs');
const { createSingleFlight } = require('../src/client-overview-model.cjs');
const {
	aggregateSnapshotFingerprint,
	readAggregateSnapshot,
	snapshotMatchesWorkspaces,
	writeAggregateSnapshot
} = require('../src/client-cache.cjs');
const { projectCsvTable } = require('../src/client.cjs').__test;

const createdHomes = [];
const originalHome = process.env.DSH_HOME;

afterEach(() => {
	if (originalHome === undefined) delete process.env.DSH_HOME;
	else process.env.DSH_HOME = originalHome;
	while (createdHomes.length) rmSync(createdHomes.pop(), { recursive: true, force: true });
});

function tempHome() {
	const dir = mkdtempSync(join(tmpdir(), 'dsh-stats-audit-'));
	createdHomes.push(dir);
	process.env.DSH_HOME = dir;
	return dir;
}

describe('P1-1: cold cacheOnly projection lag and zero-token projection invalidation', () => {
	test('invalidates readCache and aggregateSnapshotCache when lagging or zero projection catches up on unchanged file revision', async () => {
		const home = tempHome();
		const now = Date.parse('2026-12-20T10:00:00+08:00');
		const logPath = join(home, 's-lag.v4.jsonl');
		writeFileSync(logPath, JSON.stringify({ type: 'session', time: now }) + '\n');
		const st = await fs.stat(logPath, { bigint: true });
		const rev = `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
		const header = { id: 's-lag', cwd: '/tmp/lag', createdAt: now, version: 4, isSeeded: false };
		const slot = Math.floor(now / 1800000);

		// Stage 1: zero-token projection cut before background indexing completes.
		let projectionCut = {
			asOfSeq: 1,
			values: {
				tokenUsage: { uncachedInputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
				sessionStats: { turns: 0, steps: 0, llmMs: 0, toolMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 },
			},
			meta: {
				tokenUsage: { seq: 1, stateVersion: 2, registered: true, error: false },
				sessionStats: { seq: 1, stateVersion: 1, registered: true, error: false },
			},
		};

		const owner = {
			ctx: {
				workspaceRegistry: { list: () => [{ id: 'w1', title: 'Lag', path: '/tmp/lag', sessionIds: ['s-lag'] }] },
				sessions: { get: () => undefined, list: () => [] },
				sessionPersistence: { list: async () => [{ header, revision: rev, formatStatus: 'current', location: { kind: 'jsonl', path: logPath } }] },
				sessionData: { open: vi.fn(async () => ({ header, inheritedEventCount: 0, readEvents: async () => [], close: async () => {} })) },
				sessionProjections: {
					getProjections: vi.fn(),
					getProjectionsFromCache: () => projectionCut,
				},
			},
		};

		const r0 = await StatsService.prototype.aggregate.call(owner);
		expect(r0.projects[0].sessions[0].stats.uncached).toBe(0);
		await flushDiskCache(home);
		// cacheOnly entries must never be persisted to disk cache.
		expect((await loadDiskCacheAsync(home)).has('s-lag')).toBe(false);

		// Stage 2: projection catches up to half (1000 tokens) without file revision changing.
		projectionCut = {
			asOfSeq: 3,
			values: {
				tokenUsage: { uncachedInputTokens: 1000, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 },
				sessionStats: { turns: 1, steps: 1, llmMs: 500, toolMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 },
				statsRoute: {
					origin: null, parentSession: null, seedLength: null, inheritedEventCount: 0,
					current: { providerId: 'deepseek', model: 'deepseek-v4-flash', accountType: 'api', serviceTier: 'standard' },
					routes: [{ providerId: 'deepseek', model: 'deepseek-v4-flash', accountType: 'api', serviceTier: 'standard', slot, time: now + 1000, contextTokens: 1000, count: 1, uncached: 1000, output: 100, cacheRead: 0, cacheWrite: 0, reasoning: 0 }],
				},
			},
			meta: {
				statsRoute: { seq: 3, stateVersion: 3, registered: true, error: false },
				tokenUsage: { seq: 3, stateVersion: 2, registered: true, error: false },
				sessionStats: { seq: 3, stateVersion: 1, registered: true, error: false },
			},
		};
		const r1 = await StatsService.prototype.aggregate.call(owner);
		expect(r1.projects[0].sessions[0].stats.uncached).toBe(1000);

		// Stage 3: projection finishes catching up (2000 tokens) while revision stays identical.
		projectionCut = {
			asOfSeq: 6,
			values: {
				tokenUsage: { uncachedInputTokens: 2000, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0 },
				sessionStats: { turns: 2, steps: 2, llmMs: 1000, toolMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 },
				statsRoute: {
					origin: null, parentSession: null, seedLength: null, inheritedEventCount: 0,
					current: { providerId: 'deepseek', model: 'deepseek-v4-flash', accountType: 'api', serviceTier: 'standard' },
					routes: [{ providerId: 'deepseek', model: 'deepseek-v4-flash', accountType: 'api', serviceTier: 'standard', slot, time: now + 2000, contextTokens: 2000, count: 2, uncached: 2000, output: 200, cacheRead: 0, cacheWrite: 0, reasoning: 0 }],
				},
			},
			meta: {
				statsRoute: { seq: 6, stateVersion: 3, registered: true, error: false },
				tokenUsage: { seq: 6, stateVersion: 2, registered: true, error: false },
				sessionStats: { seq: 6, stateVersion: 1, registered: true, error: false },
			},
		};
		const r2 = await StatsService.prototype.aggregate.call(owner);
		expect(r2.projects[0].sessions[0].stats.uncached).toBe(2000);

		// Stage 4: subsequent warm call with unchanged seq=6 hits fresh aggregateSnapshotCache (never regresses to 0 or 1000).
		const r3 = await StatsService.prototype.aggregate.call(owner);
		expect(r3.projects).toBe(r2.projects);
		expect(r3.projects[0].sessions[0].stats.uncached).toBe(2000);
	});
});

describe('P1-2: cross-Beijing-day cold sessions recover exact per-day durations from full log', () => {
	test('reads full log once for cross-midnight cold session instead of dumping Day 1 llmMs into Day 2', async () => {
		tempHome();
		const day1Start = Date.parse('2026-12-20T23:55:00+08:00');
		const day2Start = Date.parse('2026-12-21T00:01:00+08:00');
		const header = { id: 's-xday', cwd: '/tmp/xday', createdAt: day1Start, version: 4, isSeeded: false };
		const events = [
			{ type: 'step/start', seq: 0, time: day1Start, data: { turn: 1, step: 0 } },
			{ type: 'assistant/message', seq: 1, time: day1Start + 240_000, data: { turn: 1, step: 0, usage: { inputTokens: 1000, outputTokens: 100 }, message: { source: { provider: 'deepseek', model: 'deepseek-v4-flash' } } } },
			{ type: 'step/end', seq: 2, time: day1Start + 240_000, data: { turn: 1, step: 0 } },
			{ type: 'step/start', seq: 3, time: day2Start, data: { turn: 2, step: 0 } },
			{ type: 'assistant/message', seq: 4, time: day2Start + 240_000, data: { turn: 2, step: 0, usage: { inputTokens: 1000, outputTokens: 100 }, message: { source: { provider: 'deepseek', model: 'deepseek-v4-flash' } } } },
			{ type: 'step/end', seq: 5, time: day2Start + 240_000, data: { turn: 2, step: 0 } },
		];
		const open = vi.fn(async () => ({ header, inheritedEventCount: 0, readEvents: async () => events, close: async () => {} }));
		const owner = {
			ctx: {
				workspaceRegistry: { list: () => [{ id: 'w1', title: 'CrossDay', path: '/tmp/xday', sessionIds: ['s-xday'] }] },
				sessions: { get: () => undefined, list: () => [] },
				sessionPersistence: { list: async () => [{ header, revision: 'rev-xday', formatStatus: 'current' }] },
				sessionData: { open },
				sessionProjections: {
					getProjections: () => ({ asOfSeq: 5, values: { title: 'Cross-day' }, meta: {} }),
					getProjectionsFromCache: () => ({
						asOfSeq: 5,
						values: {
							sessionStats: { turns: 2, steps: 2, llmMs: 480_000, toolMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 },
							tokenUsage: { uncachedInputTokens: 2000, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0 },
							statsRoute: {
								origin: null, parentSession: null, seedLength: null, inheritedEventCount: 0,
								current: { providerId: 'deepseek', model: 'deepseek-v4-flash', accountType: 'api', serviceTier: 'standard' },
								routes: [
									{ providerId: 'deepseek', model: 'deepseek-v4-flash', accountType: 'api', serviceTier: 'standard', slot: Math.floor(day1Start / 1800000), time: day1Start + 240_000, contextTokens: 1000, count: 1, uncached: 1000, output: 100, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
									{ providerId: 'deepseek', model: 'deepseek-v4-flash', accountType: 'api', serviceTier: 'standard', slot: Math.floor(day2Start / 1800000), time: day2Start + 240_000, contextTokens: 1000, count: 1, uncached: 1000, output: 100, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
								],
							},
						},
						meta: { statsRoute: { seq: 5, stateVersion: 3, registered: true, error: false } },
					}),
				},
			},
		};

		const res = await StatsService.prototype.aggregate.call(owner);
		expect(open).toHaveBeenCalledTimes(1);
		const d1 = applyDate(res.projects, '2026-12-20')[0].sessions[0];
		const d2 = applyDate(res.projects, '2026-12-21')[0].sessions[0];
		expect(d1.stats.llmMs).toBe(240_000);
		expect(d2.stats.llmMs).toBe(240_000);
		expect(d1.stats.uncached).toBe(1000);
		expect(d2.stats.uncached).toBe(1000);
	});
});

describe('P1-3: account switch balance isolation and client IndexedDB host scoping', () => {
	test('direct DeepSeek account switch without sign-out and API key rotation invalidate cached balance', async () => {
		const NOW = Date.parse('2026-12-20T10:00:00+08:00');
		const owner = {};
		let accountId = 'acct-A';
		let balanceValue = '17.00';
		const service = {
			getState: vi.fn(async () => ({ status: 'credential-stored', accountId, links: { topUpUrl: 'https://platform.deepseek.com/top_up' } })),
			getBalance: vi.fn(async () => ({ status: 'ready', value: [{ currency: 'CNY', balance: balanceValue }], bonusWallets: [] })),
		};
		const ctx = { settings: { describe: () => [] }, deepseekAccount: service };
		const r1 = await collectAccounts(owner, ctx, { deps: { now: () => NOW, fetch: vi.fn() } });
		expect(r1.accounts[0].balance.remaining).toBe(17);

		// Directly switch signed-in account without an intermediate signed-out read.
		accountId = 'acct-B';
		balanceValue = '23.00';
		const r2 = await collectAccounts(owner, ctx, { deps: { now: () => NOW + 10_000, fetch: vi.fn() } });
		expect(r2.accounts[0].balance.remaining).toBe(23);
		expect(service.getBalance).toHaveBeenCalledTimes(2);

		// Rotating an API key under the same env ref must also invalidate cached balance.
		let activeKey = 'sk-key-1';
		const fetchMock = vi.fn(async (_url, init) => {
			const auth = init?.headers?.authorization || init?.headers?.Authorization || '';
			return {
				ok: true, status: 200, headers: { get: () => null },
				json: async () => ({ balance_infos: [{ currency: 'CNY', total_balance: auth.includes('sk-key-1') ? '11' : '99', topped_up_balance: '0', granted_balance: '0' }] }),
			};
		});
		const keyOwner = {};
		const keyCtx = {
			settings: { describe: () => [{ ns: 'llm-deepseek', value: { apiKeyEnv: 'DEEPSEEK_API_KEY' } }] },
			configEditor: { entries: () => [{ options: { id: 'llm-deepseek', name: '@deepseek-ai/dsh-llm-deepseek-api-key' } }] },
			credentials: { resolve: async () => ({ value: activeKey }) },
		};
		const k1 = await collectAccounts(keyOwner, keyCtx, { deps: { now: () => NOW, fetch: fetchMock } });
		expect(k1.accounts[0].balance.remaining).toBe(11);
		activeKey = 'sk-key-2';
		const k2 = await collectAccounts(keyOwner, keyCtx, { deps: { now: () => NOW + 10_000, fetch: fetchMock } });
		expect(k2.accounts[0].balance.remaining).toBe(99);
	});

	test('IndexedDB isolates host scopes, checks workspace overlap, and fingerprints path and duration changes', async () => {
		const stores = new Map();
		const fakeIdb = {
			open() {
				const req = {};
				const db = {
					objectStoreNames: { contains: (n) => stores.has(n) },
					createObjectStore: (n) => { stores.set(n, new Map()); },
					transaction(n) {
						if (!stores.has(n)) stores.set(n, new Map());
						const map = stores.get(n);
						const tx = {};
						tx.objectStore = () => ({
							get(k) { const r = {}; queueMicrotask(() => { r.result = map.get(k); r.onsuccess?.(); }); return r; },
							put(v, k) { map.set(k, v); queueMicrotask(() => { tx.oncomplete?.(); }); },
						});
						return tx;
					},
					close() {},
				};
				queueMicrotask(() => { req.result = db; req.onupgradeneeded?.(); req.onsuccess?.(); });
				return req;
			},
		};
		const now = 1_700_000_000_000;
		const makeSnap = (hostScope, projId, path, durMs) => ({
			projects: [{ id: projId, name: 'P', path, sessionCount: 1, lastActiveAt: now, stats: { turns: 1, steps: 1, llmMs: durMs, toolMs: 0, uncached: 100, output: 10, cacheRead: 0, cacheWrite: 0 }, sessions: [{ id: 's1', updatedAt: now, calls: 1, durMs, archived: false, blank: false, title: 'T', stats: { llmMs: durMs, toolMs: 0, uncached: 100, output: 10, cacheRead: 0, cacheWrite: 0 } }] }],
			cost: { status: 'exact', totals: [{ currency: 'CNY', amount: 1, exactAmount: 1, estimatedAmount: 0 }], unpricedTokens: 0, unknownRows: 0 },
			timeline: { slotMinutes: 30, days: [{ date: '2026-12-26', dayTotalMs: durMs, slotBlocks: [] }] },
			meta: { schemaVersion: 2, source: 'host', hostScope, generatedAt: now, degraded: false, warnings: [] },
		});
		const snapA = makeSnap('host-a', 'ws-a', '/path/a', 1000);
		await writeAggregateSnapshot(snapA, { indexedDB: fakeIdb, scope: 'profile-a', now: () => now });
		expect(await readAggregateSnapshot({ indexedDB: fakeIdb, scope: 'profile-b', now: () => now + 1000 })).toBeNull();
		expect(await readAggregateSnapshot({ indexedDB: fakeIdb, scope: 'profile-a', expectedHostScope: 'host-b', now: () => now + 1000 })).toBeNull();
		expect(await readAggregateSnapshot({ indexedDB: fakeIdb, scope: 'profile-a', expectedHostScope: 'host-a', now: () => now + 1000 })).toEqual(snapA);

		expect(snapshotMatchesWorkspaces(snapA, [{ id: 'ws-other' }])).toBe(false);
		expect(snapshotMatchesWorkspaces(snapA, [{ id: 'ws-a' }])).toBe(true);
		// The shape the DSH client really hands over.
		expect(snapshotMatchesWorkspaces(snapA, { items: [{ workspaceId: 'ws-other', path: '/path/other' }] })).toBe(false);
		expect(snapshotMatchesWorkspaces(snapA, { items: [{ workspaceId: 'ws-other' }, { workspaceId: 'ws-a' }] })).toBe(true);

		const snapPathChanged = makeSnap('host-a', 'ws-a', '/path/renamed', 1000);
		const snapDurChanged = makeSnap('host-a', 'ws-a', '/path/a', 2500);
		expect(aggregateSnapshotFingerprint(snapPathChanged)).not.toBe(aggregateSnapshotFingerprint(snapA));
		expect(aggregateSnapshotFingerprint(snapDurChanged)).not.toBe(aggregateSnapshotFingerprint(snapA));
	});
});

describe('P1-4: custom fixed pricing parity for cache savings and peak/off-peak', () => {
	test('equal-rate custom DeepSeek override yields ¥0 cache saving and no peak/off-peak split', () => {
		const slotBase = Date.parse('2026-10-21T10:00:00+08:00'); // Wednesday peak hour
		const customEngine = pricing.createPricing(pricing.BUILTIN, [{
			id: 'custom-ds-flat',
			family: 'deepseek',
			providerId: 'deepseek',
			canonical: 'deepseek-v4-flash',
			aliases: ['deepseek-v4-flash'],
			currency: 'CNY',
			confidence: 'exact',
			sourceUrl: null,
			retrievedAt: '2026-10-20',
			reasoningIncludedInOutput: true,
			rates: { uncached: 2, cacheRead: 2, cacheWrite: 2, output: 3 },
		}]);
		const [row] = slotUsages([{
			time: slotBase + 1000, providerId: 'deepseek', model: 'deepseek-v4-flash',
			accountType: 'api', serviceTier: 'standard',
			uncached: 0, cacheRead: 1_000_000, cacheWrite: 0, output: 0, reasoning: 0,
		}], customEngine);
		expect(row.cost.amount).toBeCloseTo(2, 10);
		expect(row.cost.pricing.basis).toBe('custom');
		expect(row.cost.pricing.cacheSavingAmount).toBe(0);
		expect(usageCacheSaving(row)).toEqual({ amount: 0, tokens: 1_000_000, pending: 0 });
		expect(usagePeakDetail(row, row.cost)).toBeNull();

		// Custom override with a real cache discount computes exact custom saving.
		const discountEngine = pricing.createPricing(pricing.BUILTIN, [{
			id: 'custom-ds-discount',
			family: 'deepseek',
			providerId: 'deepseek',
			canonical: 'deepseek-v4-flash',
			aliases: ['deepseek-v4-flash'],
			currency: 'CNY',
			confidence: 'exact',
			sourceUrl: null,
			retrievedAt: '2026-10-20',
			reasoningIncludedInOutput: true,
			rates: { uncached: 5, cacheRead: 1, cacheWrite: 5, output: 8 },
		}]);
		const [discRow] = slotUsages([{
			time: slotBase + 1000, providerId: 'deepseek', model: 'deepseek-v4-flash',
			accountType: 'api', serviceTier: 'standard',
			uncached: 0, cacheRead: 1_000_000, cacheWrite: 0, output: 0, reasoning: 0,
		}], discountEngine);
		expect(usageCacheSaving(discRow).amount).toBeCloseTo(4, 10);
	});
});

describe('P2 & P3 regressions: exports, USD runway, token-plan channel, monthly alignment, budget, singleFlight, perf', () => {
	test('applyDate clips session.modelUsage to match clipped slotUsage and stats', () => {
		const d1Slot = dayStartMs('2026-12-19') / 1800000 + 20;
		const d2Slot = dayStartMs('2026-12-20') / 1800000 + 20;
		const project = {
			id: 'p1', name: 'Demo', path: '/tmp/p1', sessionCount: 1, subagentCount: 0,
			lastActiveAt: dayStartMs('2026-12-20') + 3600000,
			stats: { inputTokens: 300_000, uncached: 300_000, outputTokens: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, turns: 2, steps: 2, llmMs: 0, toolMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 },
			sessions: [{
				id: 's1', title: 'TwoDay', updatedAt: dayStartMs('2026-12-20') + 3600000, createdAt: dayStartMs('2026-12-19') + 3600000,
				model: 'deepseek-v4-flash', providerId: 'deepseek', accountType: 'api',
				modelUsage: [{ model: 'deepseek-v4-flash', providerId: 'deepseek', providerFamily: 'deepseek', modelRaw: 'deepseek-v4-flash', modelCanonical: 'deepseek-v4-flash', accountType: 'api', uncached: 300_000, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 }],
				slotUsage: [
					{ slot: d1Slot, providerId: 'deepseek', model: 'deepseek-v4-flash', accountType: 'api', serviceTier: 'standard', uncached: 100_000, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
					{ slot: d2Slot, providerId: 'deepseek', model: 'deepseek-v4-flash', accountType: 'api', serviceTier: 'standard', uncached: 200_000, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
				],
				slotStats: [], slots: [{ slot: d1Slot, ms: 1000 }, { slot: d2Slot, ms: 1000 }],
				stats: { inputTokens: 300_000, uncached: 300_000, outputTokens: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, turns: 2, steps: 2, llmMs: 0, toolMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 },
				durMs: 0, archived: false, blank: false, subagent: false,
			}],
		};
		const clipped = applyDate([project], '2026-12-20')[0].sessions[0];
		expect(clipped.stats.uncached).toBe(200_000);
		expect(clipped.modelUsage).toHaveLength(1);
		expect(clipped.modelUsage[0].uncached).toBe(200_000);
	});

	test('CSV export keeps ruleId, sourceUrl and retrievedAt for 1-row merged slotUsage sessions', () => {
		const slotBase = Date.parse('2026-10-21T10:00:00+08:00');
		const merged = slotUsages([
			{ time: slotBase + 1000, providerId: 'deepseek', model: 'deepseek-v4-flash', accountType: 'api', serviceTier: 'standard', uncached: 1000, output: 200, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
			{ time: slotBase + 2000, providerId: 'deepseek', model: 'deepseek-v4-flash', accountType: 'api', serviceTier: 'standard', uncached: 2000, output: 300, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
		], pricing);
		expect(merged).toHaveLength(1);
		const table = projectCsvTable([{
			id: 'p1', name: 'P', path: '/tmp/p', sessionCount: 1,
			stats: { turns: 1, steps: 1, llmMs: 100, toolMs: 0, inputTokens: 3000, outputTokens: 500, cacheHitPct: 0 },
			sessions: [{
				id: 's1', title: 'S', updatedAt: slotBase + 2000, quality: 'exact',
				model: 'deepseek-v4-flash', providerId: 'deepseek', accountType: 'api',
				cost: pricing.summarizeCostsCny(merged.map((r) => r.cost)),
				slotUsage: merged,
				stats: { turns: 1, steps: 1, llmMs: 100, toolMs: 0, inputTokens: 3000, outputTokens: 500 },
			}],
		}], (k) => k);
		const headers = table[0];
		const row = table[1];
		expect(row[headers.indexOf('ruleId')]).toBe(merged[0].cost.ruleId);
		expect(row[headers.indexOf('pricingSource')]).toBe(merged[0].cost.sourceUrl);
		expect(row[headers.indexOf('pricingRetrievedAt')]).toBe(merged[0].cost.retrievedAt);
	});

	test('USD account runway reads native USD spend even after host CNY conversion', () => {
		const today = '2026-12-20';
		const makeUsdUsage = (day) => ({
			slot: dayStartMs(day) / 1800000 + 20,
			providerId: 'openrouter',
			model: 'anthropic/claude-sonnet-4-5',
			accountType: 'api',
			serviceTier: 'standard',
			uncached: 500_000, output: 50_000, cacheRead: 0, cacheWrite: 0, reasoning: 0,
			cost: {
				status: 'estimated',
				currency: 'CNY',
				amount: 18.0,
				exactAmount: 0,
				estimatedAmount: 18.0,
				unpricedTokens: 0,
				pricing: { nativeCurrency: 'USD', nativeAmount: 2.5, fxRate: 7.2, fxDate: '2026-12-20' },
			},
		});
		const projects = [{
			id: 'p1', name: 'OR',
			sessions: [{
				id: 's1', providerId: 'openrouter', accountType: 'api',
				slotUsage: [makeUsdUsage('2026-12-18'), makeUsdUsage('2026-12-19'), makeUsdUsage('2026-12-20')],
			}],
		}];
		const spend = providerSpend(projects, today, 7);
		const acct = { id: 'openrouter', mode: 'balance', stale: false, balance: { currency: 'USD', remaining: 10, unlimited: false } };
		const runway = accountRunway(acct, spend);
		expect(runway).not.toBeNull();
		expect(runway.currency).toBe('USD');
		expect(runway.total).toBeCloseTo(7.5, 6);
		expect(runway.days).toBeCloseTo(10 / (7.5 / 7), 6);
	});

	test('token-plan / coding-plan usage classifies as subscription in channelBreakdown', () => {
		const models = [{
			providerId: 'minimax-coding',
			modelRaw: 'minimax-m2',
			accountType: pricing.normalizeAccountType('coding-plan'),
			sessions: 1, input: 1000, output: 200, cacheRead: 0, cacheWrite: 0, uncached: 1000, reasoning: 0,
			costSummary: { status: 'unsupported', totals: [], unpricedTokens: 1200, unknownRows: 1 },
		}];
		const breakdown = channelBreakdown(models, 'token');
		expect(breakdown.subscriptionTokens).toBe(1200);
		expect(breakdown.pendingTokens).toBe(0);
		expect(breakdown.rows[0].channelKind).toBe('subscription');
	});

	test('applyMonthRange aligns 25-month history with 24-month monthPoints window', () => {
		const byDay = new Map();
		const dayCosts = new Map();
		const slotUsage = [];
		for (let i = 0; i < 25; i++) {
			const year = 2024 + Math.floor((11 + i) / 12);
			const month = ((11 + i) % 12) + 1;
			const day = `${year}-${String(month).padStart(2, '0')}-15`;
			byDay.set(day, { input: 100, output: 0, cacheRead: 0, cacheWrite: 0, uncached: 100, reasoning: 0 });
			dayCosts.set(day, { status: 'exact', totals: [{ currency: 'CNY', amount: 1, exactAmount: 1, estimatedAmount: 0 }], unpricedTokens: 0, unknownRows: 0 });
			slotUsage.push({ slot: dayStartMs(day) / 1800000 + 20, providerId: 'deepseek', model: 'deepseek-v4-flash', accountType: 'api', serviceTier: 'standard', uncached: 100, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 });
		}
		const points = monthPoints(byDay, dayCosts, '2026-12-20');
		expect(points).toHaveLength(24);
		const summaryTokens = points.reduce((s, p) => s + p.tokens, 0);
		expect(summaryTokens).toBe(2400);
		const rawProjects = [{ id: 'p1', name: 'Long', sessions: [{ id: 's1', providerId: 'deepseek', model: 'deepseek-v4-flash', accountType: 'api', slotUsage, slotStats: [], slots: [], stats: {} }] }];
		const aligned = applyMonthRange(rawProjects, points[0].month, points.at(-1).month);
		const modelTokens = modelAgg(aligned[0].sessions).reduce((s, r) => s + r.input + r.output, 0);
		expect(modelTokens).toBe(summaryTokens);
	});

	test('first budget save failure does not optimistically toggle null -> set before host responds', async () => {
		const changes = [];
		let rejectSet;
		const sync = createBudgetSync((req) => {
			if (req.action === 'get') return Promise.resolve({ revision: 0, budget: null });
			return new Promise((_res, rej) => { rejectSet = () => rej(new Error('denied')); });
		}, {
			readLocal: () => null,
			saveLocal: () => {},
			clearLocal: () => {},
			onHostBudget: (v) => { changes.push(v); },
		});
		await sync.visit();
		changes.length = 0;
		const pending = sync.edit({ amount: 500, currency: 'CNY' }, { host: null, value: null });
		await Promise.resolve();
		// Must NOT optimistically push { amount: 500 } before host accepts, or OverviewKpis unmounts the Popover.
		expect(changes).toEqual([]);
		rejectSet();
		await expect(pending).rejects.toThrow('denied');
		expect(changes).toEqual([]);
	});

	test('createSingleFlight schedules one fresh rerun after active background refresh when rerun: true', async () => {
		const flight = createSingleFlight();
		let finishFirst;
		const calls = [];
		const p1 = flight(() => new Promise((resolve) => {
			calls.push('bg-old-price');
			finishFirst = () => resolve('old');
		}));
		const p2 = flight(() => {
			calls.push('post-pricing-save');
			return Promise.resolve('new');
		}, { rerun: true });
		await Promise.resolve();
		expect(calls).toEqual(['bg-old-price']);
		finishFirst();
		await expect(p1).resolves.toBe('old');
		await expect(p2).resolves.toBe('new');
		expect(calls).toEqual(['bg-old-price', 'post-pricing-save']);
	});

	test('exportFileName formats monthly trends cleanly and perf helpers handle large inputs linearly', () => {
		expect(exportFileName({ range: 'month', today: '2026-12-26' }, 'csv')).toBe('dsh-usage-monthly-2026-12-26.csv');
		const base = Date.parse('2026-12-20T10:00:00+08:00');
		const routes = Array.from({ length: 5000 }, (_, i) => ({
			providerId: 'deepseek', model: 'deepseek-v4-flash', accountType: 'api', serviceTier: 'standard',
			slot: Math.floor(base / 1800000), time: base + (i % 1000), contextTokens: 100, count: 1,
			uncached: 10, output: 1, cacheRead: 0, cacheWrite: 0, reasoning: 0,
		}));
		const info = infoFromProjectionValues({ statsRoute: { routes } }, {});
		expect(info.times).toHaveLength(1000);

		const entries = new Map();
		for (let i = 0; i < 20; i++) {
			entries.set(`s-${i}`, { revision: `1:2:3:4:${i}`, metadataKey: '[]', warnings: [], value: { info: { lastTime: 1000 + i, usages: [], pad: 'a'.repeat(200) } } });
		}
		const trimmed = serializeEntriesWithinBudget(entries, 1800);
		expect(trimmed).not.toBeNull();
		expect(Buffer.byteLength(trimmed, 'utf8')).toBeLessThanOrEqual(1800);
		const parsed = JSON.parse(trimmed);
		expect(parsed.entries['s-19']).toBeDefined();
		expect(parsed.entries['s-0']).toBeUndefined();
	});
});
