import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRequire } from 'node:module';
import { StatsService } from '../src/index.js';
import { collectAccounts } from '../src/accounts.js';
import { STATS_ROUTE_PROJECTION, deriveSessionInfoFromEvents } from '../src/host-sessions.js';
import { slotUsages } from '../src/host-usage.js';

const require = createRequire(import.meta.url);
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const pricing = require('../src/pricing.cjs');
const { fmtCostSummary } = require('../src/client-format.cjs');
const { applyDate, createOpenStore, dayStartMs } = require('../src/client-data.cjs');
const { accountRunway } = require('../src/client-balance-model.cjs');
const { createBudgetSync } = require('../src/client-budget-sync.cjs');
const { formatMarkdownSummary } = require('../src/client-overview-model.cjs');
const { OverviewKpis } = require('../src/client-overview.cjs');
const { zh } = require('../src/client-locale.cjs');
const { writeAggregateSnapshot } = require('../src/client-cache.cjs');
const clientMod = require('../src/client.cjs');
const { StatsPanel } = clientMod.__test;

const createdHomes = [];
const originalHome = process.env.DSH_HOME;

afterEach(() => {
	if (originalHome === undefined) delete process.env.DSH_HOME;
	else process.env.DSH_HOME = originalHome;
	while (createdHomes.length) rmSync(createdHomes.pop(), { recursive: true, force: true });
});

function tempHome() {
	const dir = mkdtempSync(join(tmpdir(), 'dsh-stats-audit2-'));
	createdHomes.push(dir);
	process.env.DSH_HOME = dir;
	return dir;
}

// Lightweight React hook harness that executes real function components with
// real React hooks (useState, useRef, useMemo, useCallback, useEffect) without
// requiring an external browser DOM package.
function mountComponent(Component, initialProps) {
	const states = [];
	const refs = [];
	const memos = [];
	const callbacks = [];
	const effects = [];
	let stateIdx = 0;
	let refIdx = 0;
	let memoIdx = 0;
	let cbIdx = 0;
	let effectIdx = 0;
	let currentProps = initialProps;
	let lastTree = null;
	let dirty = false;

	const internals = React.__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED;
	const dispatcherHolder = internals?.ReactCurrentDispatcher || internals?.H;

	const depsChanged = (prev, next) => {
		if (!prev || !next || prev.length !== next.length) return true;
		for (let i = 0; i < next.length; i++) if (!Object.is(prev[i], next[i])) return true;
		return false;
	};

	const subscriptions = [];
	const flushRender = () => {
		dirty = false;
		stateIdx = 0;
		refIdx = 0;
		memoIdx = 0;
		cbIdx = 0;
		effectIdx = 0;
		const pendingEffects = [];

		const dispatcher = {
			useState(init) {
				const idx = stateIdx++;
				if (idx >= states.length) states.push(typeof init === 'function' ? init() : init);
				const setState = (next) => {
					const prev = states[idx];
					const resolved = typeof next === 'function' ? next(prev) : next;
					if (!Object.is(prev, resolved)) {
						states[idx] = resolved;
						if (!dirty) {
							dirty = true;
							queueMicrotask(() => { if (dirty) flushRender(); });
						}
					}
				};
				return [states[idx], setState];
			},
			useRef(init) {
				const idx = refIdx++;
				if (idx >= refs.length) refs.push({ current: init });
				return refs[idx];
			},
			useMemo(fn, deps) {
				const idx = memoIdx++;
				if (idx >= memos.length || depsChanged(memos[idx].deps, deps)) {
					memos[idx] = { value: fn(), deps };
				}
				return memos[idx].value;
			},
			useCallback(fn, deps) {
				const idx = cbIdx++;
				if (idx >= callbacks.length || depsChanged(callbacks[idx].deps, deps)) {
					callbacks[idx] = { value: fn, deps };
				}
				return callbacks[idx].value;
			},
			useEffect(fn, deps) {
				const idx = effectIdx++;
				if (idx >= effects.length) {
					effects.push({ deps, cleanup: null });
					pendingEffects.push({ idx, fn });
				} else if (deps === undefined || depsChanged(effects[idx].deps, deps)) {
					effects[idx].deps = deps;
					pendingEffects.push({ idx, fn });
				}
			},
			useLayoutEffect(fn, deps) { return dispatcher.useEffect(fn, deps); },
			useContext() { return null; },
			useSyncExternalStore(subscribe, getSnapshot) {
				if (!subscriptions.includes(subscribe)) {
					subscriptions.push(subscribe);
					subscribe(() => {
						if (!dirty) {
							dirty = true;
							queueMicrotask(() => { if (dirty) flushRender(); });
						}
					});
				}
				return getSnapshot();
			},
		};

		const prevDispatcher = dispatcherHolder.current;
		dispatcherHolder.current = dispatcher;
		try {
			lastTree = Component(currentProps);
		} finally {
			dispatcherHolder.current = prevDispatcher;
		}

		for (const item of pendingEffects) {
			if (typeof effects[item.idx].cleanup === 'function') {
				try { effects[item.idx].cleanup(); } catch {}
			}
			const cleanup = item.fn();
			effects[item.idx].cleanup = typeof cleanup === 'function' ? cleanup : null;
		}
	};

	const flush = async (ticks = 6) => {
		for (let i = 0; i < ticks; i++) {
			if (dirty) flushRender();
			await new Promise((r) => setTimeout(r, 0));
			if (dirty) flushRender();
		}
	};

	flushRender();
	return {
		tree: () => lastTree,
		rerender: (nextProps) => { currentProps = nextProps; flushRender(); },
		flush,
		unmount: () => {
			dirty = false;
			for (const eff of effects) {
				if (typeof eff?.cleanup === 'function') try { eff.cleanup(); } catch {}
			}
		},
	};
}

function findInTree(node, predicate) {
	if (!node || typeof node !== 'object') return null;
	if (predicate(node)) return node;
	const children = node.props?.children;
	if (Array.isArray(children)) {
		for (const child of children) {
			const found = findInTree(child, predicate);
			if (found) return found;
		}
	} else if (children) {
		return findInTree(children, predicate);
	}
	return null;
}

function makeFakeIdb() {
	const stores = new Map();
	return {
		stores,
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
}

describe('P1-1: real DSH 0.3.0-rc.5 DeepSeekAccountService switch isolation', () => {
	test('uses getPlatformSession() grant identity when getState() has no accountId and never leaks prior balance on failure', async () => {
		const NOW = Date.parse('2026-12-20T10:00:00+08:00');
		const owner = {};
		let activeToken = 'grant-token-A';
		let activeUserId = 'user-A';
		let balanceValue = '17.00';
		let failBalance = false;
		const listeners = new Map();

		// Matches real DSH 0.3.0-rc.5 getState() shape: ONLY status, attempt, links.
		const service = {
			getState: vi.fn(async () => ({
				status: 'credential-stored',
				attempt: null,
				links: { topUpUrl: 'https://platform.deepseek.com/top_up' },
			})),
			getPlatformSession: vi.fn(async () => ({
				origin: 'https://platform.deepseek.com',
				token: activeToken,
				userId: activeUserId,
				requestHeaders: {},
			})),
			getBalance: vi.fn(async () => {
				if (failBalance) return { status: 'failed' };
				return { status: 'ready', value: [{ currency: 'CNY', balance: balanceValue }], bonusWallets: [] };
			}),
		};
		const ctx = {
			settings: { describe: () => [] },
			deepseekAccount: service,
			on: (event, fn) => {
				if (!listeners.has(event)) listeners.set(event, []);
				listeners.get(event).push(fn);
				return () => {};
			},
		};

		const rA = await collectAccounts(owner, ctx, { deps: { now: () => NOW, fetch: vi.fn() } });
		expect(rA.accounts[0].balance.remaining).toBe(17);

		// Directly switch to Account B with IDENTICAL getState() output.
		activeToken = 'grant-token-B';
		activeUserId = 'user-B';
		balanceValue = '23.00';
		const rB = await collectAccounts(owner, ctx, { deps: { now: () => NOW + 10_000, fetch: vi.fn() } });
		expect(rB.accounts[0].balance.remaining).toBe(23);
		expect(service.getBalance).toHaveBeenCalledTimes(2);

		// Switch to Account C (even with userId: null before profile loads) and fail force refresh:
		// must report unavailable with null balance instead of leaking B's ¥23 as stale.
		activeToken = 'grant-token-C';
		activeUserId = null;
		failBalance = true;
		const rCFail = await collectAccounts(owner, ctx, { force: true, deps: { now: () => NOW + 20_000, fetch: vi.fn() } });
		expect(rCFail.accounts[0]).toMatchObject({ status: 'unavailable', stale: false, balance: null });

		// Account C recovers on next refresh.
		failBalance = false;
		balanceValue = '31.00';
		const rCOk = await collectAccounts(owner, ctx, { force: true, deps: { now: () => NOW + 30_000, fetch: vi.fn() } });
		expect(rCOk.accounts[0].balance.remaining).toBe(31);

		// Emitting signed-out event clears cache immediately.
		for (const fn of listeners.get('deepseek-account/signed-out') || []) fn();
		balanceValue = '42.00';
		const rAfterEvent = await collectAccounts(owner, ctx, { deps: { now: () => NOW + 35_000, fetch: vi.fn() } });
		expect(rAfterEvent.accounts[0].balance.remaining).toBe(42);
	});
});

describe('P1-2 & double-RPC regression: real StatsPanel hostScope IndexedDB isolation and refreshTick dedup', () => {
	test('real StatsPanel scopes IndexedDB by hostScope handshake, blocks cross-env bleed on RPC failure, and never double-fetches after refresh', async () => {
		const fakeIdb = makeFakeIdb();
		const hadIdb = Object.prototype.hasOwnProperty.call(globalThis, 'indexedDB');
		const prevIdb = globalThis.indexedDB;
		globalThis.indexedDB = fakeIdb;

		const now = Date.parse('2026-12-20T12:00:00+08:00');
		const makePayload = (hostScope, projId, projName) => ({
			projects: [{
				id: projId, name: projName, path: `/tmp/${projId}`, sessionCount: 1, subagentCount: 0, lastActiveAt: now,
				stats: { turns: 1, steps: 1, llmMs: 1000, toolMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0, uncached: 500, output: 50, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
				cost: { status: 'exact', totals: [{ currency: 'CNY', amount: 1, exactAmount: 1, estimatedAmount: 0 }], unpricedTokens: 0, unknownRows: 0 },
				sessions: [{
					id: `${projId}-s1`, title: 'S1', updatedAt: now, createdAt: now, model: 'deepseek-v4-flash',
					providerId: 'deepseek', providerFamily: 'deepseek', modelRaw: 'deepseek-v4-flash', modelCanonical: 'deepseek-v4-flash', accountType: 'api',
					modelUsage: [], cost: { status: 'exact', totals: [{ currency: 'CNY', amount: 1, exactAmount: 1, estimatedAmount: 0 }], unpricedTokens: 0, unknownRows: 0 },
					archived: false, blank: false, subagent: false, origin: null, parentSession: null, seedLength: null, calls: 1,
					stats: { turns: 1, steps: 1, llmMs: 1000, toolMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0, uncached: 500, output: 50, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
					durMs: 1000, slots: [{ slot: Math.floor(now / 1800000), ms: 1000 }], slotStats: [], slotUsage: [], quality: 'exact', cwd: `/tmp/${projId}`,
				}],
			}],
			cost: { status: 'exact', totals: [{ currency: 'CNY', amount: 1, exactAmount: 1, estimatedAmount: 0 }], unpricedTokens: 0, unknownRows: 0 },
			timeline: { slotMinutes: 30, days: [{ date: '2026-12-20', dayTotalMs: 1000, slotBlocks: [{ slot: 24, projectId: projId, name: projName, colorIndex: 0, ms: 1000 }] }] },
			meta: { schemaVersion: 2, source: 'host', hostScope, generatedAt: now, degraded: false, warnings: [] },
		});

		try {
			const makeOpenHook = (store) => () => React.useSyncExternalStore(store.subscribe, store.getSnapshot);
			// 1. Environment A opens panel, writes scoped snapshot under aggregate-v2:host-a.
			const openStoreA = createOpenStore();
			openStoreA.open();
			const aggA = vi.fn(async () => makePayload('host-a', 'ws-a', 'Project-A'));
			const provA = vi.fn(async () => ({ generatedAt: now, hostScope: 'host-a', providers: [] }));
			const panelA = mountComponent(StatsPanel, {
				useStatsOpen: makeOpenHook(openStoreA),
				useSessions: () => ({}),
				useWorkspaces: () => [{ id: 'ws-a' }],
				onClose: () => openStoreA.close(),
				aggregate: aggA,
				providers: provA,
				t: (k) => zh[k] || k,
			});
			await panelA.flush();
			expect(aggA).toHaveBeenCalledTimes(1);
			expect(fakeIdb.stores.get('snapshots').has('aggregate-v2:host-a')).toBe(true);
			expect(fakeIdb.stores.get('snapshots').has('aggregate-v2')).toBe(false);

			// Also verify refreshTick double-RPC fix on panelA:
			// Close -> reopen: +1 call (total 2).
			openStoreA.close();
			await panelA.flush();
			openStoreA.open();
			await panelA.flush();
			expect(aggA).toHaveBeenCalledTimes(2);

			// Trigger manual refresh button: +1 call (total 3).
			const refreshBtn = findInTree(panelA.tree(), (n) => n.props?.['data-action'] === 'refresh');
			expect(refreshBtn).not.toBeNull();
			refreshBtn.props.onClick();
			await panelA.flush();
			expect(aggA).toHaveBeenCalledTimes(3);

			// Close -> reopen after manual refresh: must add ONLY +1 call (total 4, NOT 5!).
			openStoreA.close();
			await panelA.flush();
			openStoreA.open();
			await panelA.flush();
			expect(aggA).toHaveBeenCalledTimes(4);

			// Close -> reopen again: must add ONLY +1 call (total 5, NOT 7!).
			openStoreA.close();
			await panelA.flush();
			openStoreA.open();
			await panelA.flush();
			expect(aggA).toHaveBeenCalledTimes(5);
			panelA.unmount();

			// 2. Environment B opens panel on SAME browser IndexedDB, and host RPC fails:
			// must NEVER hydrate or export Project-A!
			const openStoreB = createOpenStore();
			openStoreB.open();
			const panelB = mountComponent(StatsPanel, {
				useStatsOpen: makeOpenHook(openStoreB),
				useSessions: () => ({}),
				useWorkspaces: () => null,
				onClose: () => openStoreB.close(),
				aggregate: vi.fn(async () => { throw new Error('host B offline'); }),
				providers: vi.fn(async () => { throw new Error('host B offline'); }),
				t: (k) => zh[k] || k,
			});
			await panelB.flush();
			const exportMenuB = findInTree(panelB.tree(), (n) => Array.isArray(n.props?.projects) && typeof n.props?.onExportJSON === 'function');
			expect(exportMenuB.props.projects).toEqual([]);
			panelB.unmount();

			// 3. Same Environment A opens a new panel while aggregate() is still pending:
			// providers handshake returns host-a immediately -> hydrates Project-A for instant paint!
			const openStoreA2 = createOpenStore();
			openStoreA2.open();
			let resolveSlowAgg;
			const panelA2 = mountComponent(StatsPanel, {
				useStatsOpen: makeOpenHook(openStoreA2),
				useSessions: () => ({}),
				useWorkspaces: () => [{ id: 'ws-a' }],
				onClose: () => openStoreA2.close(),
				aggregate: vi.fn(() => new Promise((res) => { resolveSlowAgg = res; })),
				providers: vi.fn(async () => ({ generatedAt: now, hostScope: 'host-a', providers: [] })),
				t: (k) => zh[k] || k,
			});
			await panelA2.flush();
			const exportMenuA2 = findInTree(panelA2.tree(), (n) => Array.isArray(n.props?.projects) && typeof n.props?.onExportJSON === 'function');
			expect(exportMenuA2.props.projects.map((p) => p.id)).toEqual(['ws-a']);
			resolveSlowAgg(makePayload('host-a', 'ws-a', 'Project-A'));
			await panelA2.flush();
			panelA2.unmount();
		} finally {
			if (hadIdb) globalThis.indexedDB = prevIdb;
			else delete globalThis.indexedDB;
		}
	});
});

describe('P1-3, P1-4, v4 timing parity and O(1) watermark performance', () => {
	test('P1-3: cross-day cold session keeps projection tokens & cost when sessionData.open fails', async () => {
		tempHome();
		const day1 = Date.parse('2026-12-20T23:55:00+08:00');
		const day2 = Date.parse('2026-12-21T00:01:00+08:00');
		const header = { id: 's-xday-fail', cwd: '/tmp/xday', createdAt: day1, version: 4, isSeeded: false };
		const owner = {
			ctx: {
				workspaceRegistry: { list: () => [{ id: 'w1', title: 'XDay', path: '/tmp/xday', sessionIds: ['s-xday-fail'] }] },
				sessions: { get: () => undefined, list: () => [] },
				sessionPersistence: { list: async () => [{ header, revision: 'rev-xfail', formatStatus: 'current' }] },
				sessionData: { open: vi.fn(async () => { throw new Error('EACCES: log unreadable'); }) },
				sessionProjections: {
					getProjections: vi.fn(),
					getProjectionsFromCache: () => ({
						asOfSeq: 6,
						values: {
							tokenUsage: { uncachedInputTokens: 2000, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0 },
							sessionStats: { turns: 2, steps: 2, llmMs: 480_000, toolMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 },
							statsRoute: {
								origin: null, parentSession: null, seedLength: null, inheritedEventCount: 0,
								current: { providerId: 'deepseek', model: 'deepseek-v4-flash', accountType: 'api', serviceTier: 'standard' },
								routes: [
									{ providerId: 'deepseek', model: 'deepseek-v4-flash', accountType: 'api', serviceTier: 'standard', slot: Math.floor(day1 / 1800000), time: day1 + 240_000, contextTokens: 1000, count: 1, uncached: 1000, output: 100, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
									{ providerId: 'deepseek', model: 'deepseek-v4-flash', accountType: 'api', serviceTier: 'standard', slot: Math.floor(day2 / 1800000), time: day2 + 240_000, contextTokens: 1000, count: 1, uncached: 1000, output: 100, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
								],
							},
						},
						meta: { statsRoute: { seq: 6, stateVersion: 3, registered: true, error: false } },
					}),
				},
			},
		};
		const res = await StatsService.prototype.aggregate.call(owner);
		const sess = res.projects[0].sessions[0];
		expect(sess.stats.uncached).toBe(2000);
		expect(sess.stats.output).toBe(200);
		expect(sess.cost.totals[0].amount).toBeGreaterThan(0);
		expect(sess.quality).toBe('partial');
		expect(res.meta.warnings.some((w) => w.code === 'OFFICIAL_PERSISTENCE_FAILED')).toBe(true);
	});

	test('P1-4 & Perf: recordFor gives true O(1) zero-decode watermark and fallback cutSignature catches model/metadata changes', async () => {
		tempHome();
		const now = Date.parse('2026-12-20T10:00:00+08:00');
		const slot = Math.floor(now / 1800000);
		const header = { id: 's-o1', cwd: '/tmp/o1', createdAt: now, version: 4, isSeeded: false };

		// Part A: With sessionProjectionCache.recordFor, warm snapshot skips getProjectionsFromCache completely.
		let rowSeq = 2;
		let tokCount = 1000;
		const getProjectionsFromCache = vi.fn(() => ({
			asOfSeq: rowSeq,
			values: {
				tokenUsage: { uncachedInputTokens: tokCount, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 },
				sessionStats: { turns: 1, steps: 1, llmMs: 1000, toolMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 },
				statsRoute: {
					origin: null, parentSession: null, seedLength: null, inheritedEventCount: 0,
					current: { providerId: 'deepseek', model: 'deepseek-v4-flash', accountType: 'api', serviceTier: 'standard' },
					routes: [{ providerId: 'deepseek', model: 'deepseek-v4-flash', accountType: 'api', serviceTier: 'standard', slot, time: now + 100, contextTokens: tokCount, count: 1, uncached: tokCount, output: 100, cacheRead: 0, cacheWrite: 0, reasoning: 0 }],
				},
			},
			meta: { statsRoute: { seq: rowSeq, stateVersion: 3, registered: true, error: false } },
		}));
		// Match the lifecycle checks in DSH 0.3/0.4, including the inherited cut.
		const recordFor = vi.fn((id, expected) => id === header.id && expected.formatVersion === header.version &&
			expected.isSeeded === false && expected.inheritedEventCount === 0 &&
			expected.createdAt === header.createdAt && expected.cwd === header.cwd ? ({
			identity: { createdAt: now, cwd: '/tmp/o1' },
			rows: {
				statsRoute: { ver: 3, seq: rowSeq, val: {} },
				tokenUsage: { ver: 2, seq: rowSeq, val: {} },
				sessionStats: { ver: 1, seq: rowSeq, val: {} },
			},
		}) : undefined);
		const ownerA = {
			ctx: {
				workspaceRegistry: { list: () => [{ id: 'w1', title: 'O1', path: '/tmp/o1', sessionIds: ['s-o1'] }] },
				sessions: { get: () => undefined, list: () => [] },
				sessionPersistence: { list: async () => [{ header, revision: 'rev-o1', formatStatus: 'current' }] },
				sessionData: { open: vi.fn() },
				sessionProjectionCache: { recordFor },
				sessionProjections: { getProjections: vi.fn(), getProjectionsFromCache },
			},
		};
		const a1 = await StatsService.prototype.aggregate.call(ownerA);
		expect(getProjectionsFromCache).toHaveBeenCalledTimes(1);
		expect(a1.projects[0].sessions[0].stats.uncached).toBe(1000);

		// Warm call: recordFor seq unchanged -> ZERO extra getProjectionsFromCache calls!
		const a2 = await StatsService.prototype.aggregate.call(ownerA);
		expect(a2.projects).toBe(a1.projects);
		expect(getProjectionsFromCache).toHaveBeenCalledTimes(1);

		// Projection advances in recordFor -> invalidates and picks up 2000 tokens.
		rowSeq = 5;
		tokCount = 2000;
		const a3 = await StatsService.prototype.aggregate.call(ownerA);
		expect(a3.projects[0].sessions[0].stats.uncached).toBe(2000);
		expect(getProjectionsFromCache).toHaveBeenCalledTimes(2);

		// A cache miss must not become a stable "no record" signature for a
		// non-empty cut returned by the projection service.
		recordFor.mockReturnValue(undefined);
		rowSeq = 6;
		tokCount = 3000;
		await StatsService.prototype.aggregate.call(ownerA);
		rowSeq = 7;
		tokCount = 4000;
		const recovered = await StatsService.prototype.aggregate.call(ownerA);
		expect(recovered.projects[0].sessions[0].stats.uncached).toBe(4000);

		// Part B: Without recordFor, fallback cutSignature catches model change (same total tokens) & metadata blank change.
		let modelName = 'deepseek-v4-flash';
		let uncached = 800;
		let output = 200;
		let isBlank = true;
		const ownerB = {
			ctx: {
				workspaceRegistry: { list: () => [{ id: 'w1', title: 'B', path: '/tmp/o1', sessionIds: ['s-o1'] }] },
				sessions: { get: () => undefined, list: () => [] },
				sessionPersistence: { list: async () => [{ header, revision: 'rev-b', formatStatus: 'current' }] },
				sessionData: { open: vi.fn() },
				sessionProjections: {
					getProjections: vi.fn(),
					getProjectionsFromCache: () => ({
						asOfSeq: 4,
						values: {
							sessionListMetadata: { blank: isBlank, lastPromptAt: now + 100 },
							tokenUsage: { uncachedInputTokens: uncached, outputTokens: output, cacheReadTokens: 0, cacheWriteTokens: 0 },
							sessionStats: { turns: 1, steps: 1, llmMs: 1000, toolMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 },
							statsRoute: {
								origin: null, parentSession: null, seedLength: null, inheritedEventCount: 0,
								current: { providerId: 'deepseek', model: modelName, accountType: 'api', serviceTier: 'standard' },
								routes: [{ providerId: 'deepseek', model: modelName, accountType: 'api', serviceTier: 'standard', slot, time: now + 100, contextTokens: uncached, count: 1, uncached, output, cacheRead: 0, cacheWrite: 0, reasoning: 0 }],
							},
						},
						meta: { statsRoute: { seq: 4, stateVersion: 3, registered: true, error: false } },
					}),
				},
			},
		};
		const b1 = await StatsService.prototype.aggregate.call(ownerB);
		// Initially blank: true metadata hides the session (or marks it blank).
		expect(b1.projects[0]?.sessions?.length || 0).toBe(0);

		// Same total tokens (1000) & same seq=4, but model switches Flash -> Pro, split changes, blank -> false.
		modelName = 'deepseek-v4-pro';
		uncached = 500;
		output = 500;
		isBlank = false;
		const b2 = await StatsService.prototype.aggregate.call(ownerB);
		expect(b2.projects[0].sessions[0]).toMatchObject({ model: 'deepseek-v4-pro', blank: false });
		expect(b2.projects[0].sessions[0].stats).toMatchObject({ uncached: 500, output: 500 });
	});

	test('STATS_ROUTE_PROJECTION v4 matches full-log active duration for same-day 22m gap and cross-day sessions with zero log opens', async () => {
		tempHome();
		const r1 = Date.parse('2026-12-20T10:00:00+08:00');
		const r2 = r1 + 26 * 60_000; // 4m round + 22m idle gap (> 10m GAP_MS)
		const header = { id: 's-v4-gap', cwd: '/tmp/gap', createdAt: r1, version: 4, isSeeded: false };
		const events = [
			{ type: 'session', seq: 0, time: r1 },
			{ type: 'step/start', seq: 1, time: r1, data: { turn: 1, step: 0 } },
			{ type: 'assistant/message', seq: 2, time: r1 + 240_000, data: { turn: 1, step: 0, usage: { inputTokens: 1000, outputTokens: 100 }, message: { source: { provider: 'deepseek', model: 'deepseek-v4-flash' } } } },
			{ type: 'step/end', seq: 3, time: r1 + 240_000, data: { turn: 1, step: 0 } },
			{ type: 'step/start', seq: 4, time: r2, data: { turn: 2, step: 0 } },
			{ type: 'assistant/message', seq: 5, time: r2 + 240_000, data: { turn: 2, step: 0, usage: { inputTokens: 1000, outputTokens: 100 }, message: { source: { provider: 'deepseek', model: 'deepseek-v4-flash' } } } },
			{ type: 'step/end', seq: 6, time: r2 + 240_000, data: { turn: 2, step: 0 } },
		];
		// Fold events through v4 STATS_ROUTE_PROJECTION.
		let state = STATS_ROUTE_PROJECTION.init(header);
		for (const ev of events) state = STATS_ROUTE_PROJECTION.apply(state, ev);
		const view = STATS_ROUTE_PROJECTION.view(state);
		expect(STATS_ROUTE_PROJECTION.stateVersion).toBe(4);
		expect(view.intervals).toEqual([[r1, r1 + 240_000], [r2, r2 + 240_000]]);

		const openSpy = vi.fn();
		const projOwner = {
			ctx: {
				workspaceRegistry: { list: () => [{ id: 'w1', title: 'Gap', path: '/tmp/gap', sessionIds: ['s-v4-gap'] }] },
				sessions: { get: () => undefined, list: () => [] },
				sessionPersistence: { list: async () => [{ header, revision: 'rev-v4', formatStatus: 'current' }] },
				sessionData: { open: openSpy },
				sessionProjections: {
					getProjections: vi.fn(),
					getProjectionsFromCache: () => ({
						asOfSeq: 6,
						values: {
							statsRoute: view,
							tokenUsage: { uncachedInputTokens: 2000, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0 },
							sessionStats: { turns: 2, steps: 2, llmMs: 480_000, toolMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 },
						},
						meta: { statsRoute: { seq: 6, stateVersion: 4, registered: true, error: false } },
					}),
				},
			},
		};
		const projRes = await StatsService.prototype.aggregate.call(projOwner);
		expect(openSpy).not.toHaveBeenCalled();
		expect(projRes.timeline.days[0].dayTotalMs).toBe(480_000); // Exact 8 min, NOT 5 min!

		// Compare directly against full log read.
		const fullOwner = {
			ctx: {
				workspaceRegistry: { list: () => [{ id: 'w1', title: 'Gap', path: '/tmp/gap', sessionIds: ['s-v4-gap'] }] },
				sessions: { get: () => undefined, list: () => [] },
				sessionPersistence: { list: async () => [{ header, revision: 'rev-v4', formatStatus: 'current' }] },
				sessionData: { open: vi.fn(async () => ({ header, inheritedEventCount: 0, readEvents: async () => events, close: async () => {} })) },
				sessionProjections: { getProjections: vi.fn(), getProjectionsFromCache: () => null },
			},
		};
		const fullRes = await StatsService.prototype.aggregate.call(fullOwner);
		expect(projRes.timeline.days[0].dayTotalMs).toBe(fullRes.timeline.days[0].dayTotalMs);
		expect(projRes.projects[0].sessions[0].slotStats).toEqual(fullRes.projects[0].sessions[0].slotStats);
	});
});

describe('P2/P3 parity: 25-month copy+export, date calls/lastActiveAt, subscription summary, budget 50->100 error, 4d348cf wallets', () => {
	test('25-month TrendsView, Copy Markdown summary and JSON export all agree at 2400 tokens', async () => {
		const slotUsage = [];
		for (let i = 0; i < 25; i++) {
			const year = 2024 + Math.floor((11 + i) / 12);
			const month = ((11 + i) % 12) + 1;
			const day = `${year}-${String(month).padStart(2, '0')}-15`;
			slotUsage.push({
				slot: dayStartMs(day) / 1800000 + 20, time: dayStartMs(day) + 36000000, calls: 1,
				providerId: 'deepseek', providerFamily: 'deepseek', model: 'deepseek-v4-flash', modelRaw: 'deepseek-v4-flash', modelCanonical: 'deepseek-v4-flash',
				accountType: 'api', serviceTier: 'standard', contextTokens: 100, contextOver512k: false,
				uncached: 100, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0,
				cost: { status: 'exact', currency: 'CNY', amount: 0.01, exactAmount: 0.01, estimatedAmount: 0, unpricedTokens: 0 },
			});
		}
		const now = dayStartMs('2026-12-20') + 36000000;
		const payload = {
			projects: [{
				id: 'p25', name: 'LongHistory', path: '/tmp/p25', sessionCount: 1, subagentCount: 0, lastActiveAt: now,
				stats: { turns: 25, steps: 25, llmMs: 25000, toolMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0, uncached: 2500, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
				cost: { status: 'exact', totals: [{ currency: 'CNY', amount: 0.25, exactAmount: 0.25, estimatedAmount: 0 }], unpricedTokens: 0, unknownRows: 0 },
				sessions: [{
					id: 's25', title: '25M', updatedAt: now, createdAt: dayStartMs('2024-12-15'), model: 'deepseek-v4-flash',
					providerId: 'deepseek', providerFamily: 'deepseek', modelRaw: 'deepseek-v4-flash', modelCanonical: 'deepseek-v4-flash', accountType: 'api',
					modelUsage: [], cost: { status: 'exact', totals: [{ currency: 'CNY', amount: 0.25, exactAmount: 0.25, estimatedAmount: 0 }], unpricedTokens: 0, unknownRows: 0 },
					archived: false, blank: false, subagent: false, origin: null, parentSession: null, seedLength: null, calls: 25,
					stats: { turns: 25, steps: 25, llmMs: 25000, toolMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0, uncached: 2500, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
					durMs: 25000, slots: [], slotStats: [], slotUsage, quality: 'exact', cwd: '/tmp/p25',
				}],
			}],
			cost: { status: 'exact', totals: [{ currency: 'CNY', amount: 0.25, exactAmount: 0.25, estimatedAmount: 0 }], unpricedTokens: 0, unknownRows: 0 },
			timeline: { slotMinutes: 30, days: [{ date: '2026-12-20', dayTotalMs: 1000, slotBlocks: [] }] },
			meta: { schemaVersion: 2, source: 'host', hostScope: 'h25', generatedAt: now, degraded: false, warnings: [] },
		};
		const openStore = createOpenStore();
		openStore.open();
		const panel = mountComponent(StatsPanel, {
			useStatsOpen: () => React.useSyncExternalStore(openStore.subscribe, openStore.getSnapshot),
			useSessions: () => ({}),
			useWorkspaces: () => [{ id: 'p25' }],
			onClose: () => openStore.close(),
			aggregate: async () => payload,
			providers: async () => ({ generatedAt: now, hostScope: 'h25', providers: [] }),
			disableSnapshotCache: true,
			t: (k) => zh[k] || k,
		});
		await panel.flush();
		// Switch to trends tab and set range = 'month'.
		const trendsTab = findInTree(panel.tree(), (n) => n.props?.id === 'dss-tab-trends');
		trendsTab.props.onClick();
		await panel.flush();
		const trendsView = findInTree(panel.tree(), (n) => typeof n.props?.setPrefs === 'function' && n.props?.prefs?.range !== undefined);
		trendsView.props.setPrefs({ range: 'month' });
		await panel.flush();

		const exportMenu = findInTree(panel.tree(), (n) => Array.isArray(n.props?.projects) && typeof n.props?.onCopySummary === 'function');
		expect(exportMenu).not.toBeNull();
		const exportedTokens = exportMenu.props.projects[0].sessions[0].stats.uncached;
		expect(exportedTokens).toBe(2400);
		const md = formatMarkdownSummary({ projects: exportMenu.props.projects, scope: { range: 'month', today: '2026-12-20' }, t: (k) => zh[k] || k });
		expect(md).toContain('2.4K');
		expect(md).not.toContain('2.5K');
		panel.unmount();
	});

	test('date filter clips calls and project lastActiveAt to the selected day', () => {
		const d1 = dayStartMs('2026-12-19') + 10 * 3600000;
		const d2 = dayStartMs('2026-12-20') + 10 * 3600000;
		const su = slotUsages([
			{ time: d1, providerId: 'deepseek', model: 'deepseek-v4-flash', accountType: 'api', serviceTier: 'standard', uncached: 100_000, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
			{ time: d2, providerId: 'deepseek', model: 'deepseek-v4-flash', accountType: 'api', serviceTier: 'standard', uncached: 100_000, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
			{ time: d2 + 10_000, providerId: 'deepseek', model: 'deepseek-v4-flash', accountType: 'api', serviceTier: 'standard', uncached: 100_000, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
		], pricing);
		const proj = {
			id: 'p1', name: 'P', path: '/tmp/p', sessionCount: 1, subagentCount: 0, lastActiveAt: d2 + 10_000,
			stats: { uncached: 300_000, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, turns: 3, steps: 3, llmMs: 0, toolMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 },
			sessions: [{
				id: 's1', title: 'S', updatedAt: d2 + 10_000, createdAt: d1, calls: 3,
				model: 'deepseek-v4-flash', providerId: 'deepseek', accountType: 'api',
				slotUsage: su, slotStats: [], slots: [], modelUsage: [],
				stats: { uncached: 300_000, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, turns: 3, steps: 3, llmMs: 0, toolMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 },
				durMs: 0, archived: false, blank: false, subagent: false,
			}],
		};
		const todayClip = applyDate([proj], '2026-12-20')[0];
		expect(todayClip.sessions[0].calls).toBe(2);
		expect(todayClip.sessions[0].stats.uncached).toBe(200_000);

		const yestClip = applyDate([proj], '2026-12-19')[0];
		expect(yestClip.sessions[0].calls).toBe(1);
		expect(yestClip.lastActiveAt).toBe(d1);
	});

	test('subscription usage never shows pending-price warnings or "待计价" in KPIs or Markdown summary', () => {
		const row = pricing.priceUsage({
			providerId: 'minimax-coding', model: 'MiniMax-M2', accountType: 'coding-plan',
			uncached: 100, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0,
		});
		expect(row.status).toBe('subscription');
		const summary = pricing.summarizeCostsCny([row]);
		expect(summary).toEqual({ status: 'subscription', totals: [], unpricedTokens: 0, unknownRows: 0 });
		const t = (k) => zh[k] || k;
		expect(fmtCostSummary(summary, t)).toBe('订阅套餐');

		const html = renderToStaticMarkup(React.createElement(OverviewKpis, {
			totals: { main: 1, subagent: 0, llmMs: 1000, toolMs: 0, input: 100, output: 0, cacheRead: 0, cost: summary },
			dayMode: true, devMs: 1000, t,
		}));
		expect(html).toContain('订阅套餐');
		expect(html).not.toContain('待计价');

		const md = formatMarkdownSummary({
			projects: [{
				id: 'p1', name: 'SubProj', sessionCount: 1,
				stats: { inputTokens: 100, outputTokens: 0, uncached: 100, output: 0, cacheRead: 0, cacheWrite: 0, llmMs: 1000, toolMs: 0 },
				cost: summary,
				sessions: [{
					id: 's1', providerId: 'minimax-coding', model: 'MiniMax-M2', accountType: 'token-plan',
					stats: { inputTokens: 100, outputTokens: 0, uncached: 100, output: 0, cacheRead: 0, cacheWrite: 0, llmMs: 1000, toolMs: 0 },
					cost: summary,
					slotUsage: [{ slot: 1, providerId: 'minimax-coding', model: 'MiniMax-M2', accountType: 'token-plan', uncached: 100, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, cost: row }],
				}],
			}],
			scope: { date: '2026-12-20' },
			t,
		});
		expect(md).toContain('订阅套餐');
		expect(md).not.toContain('待计价');
	});

	test('editing an existing budget (50 -> 100) that fails does not silently reset or drop error state', async () => {
		const hostHistory = [];
		let rejectSet;
		const sync = createBudgetSync((req) => {
			if (req.action === 'get') return Promise.resolve({ revision: 1, budget: { amount: 50, currency: 'CNY' } });
			return new Promise((_res, rej) => { rejectSet = () => rej(new Error('disk full')); });
		}, {
			readLocal: () => null,
			saveLocal: () => {},
			clearLocal: () => {},
			onHostBudget: (v) => hostHistory.push(v),
		});
		await sync.visit();
		expect(hostHistory).toEqual([{ amount: 50, currency: 'CNY' }]);
		hostHistory.length = 0;

		const pending = sync.edit({ amount: 100, currency: 'CNY' }, { host: { amount: 50, currency: 'CNY' }, value: { amount: 50, currency: 'CNY' } });
		await Promise.resolve();
		// Must NOT optimistically push 100 then roll back to 50, which clears BudgetForm's error.
		expect(hostHistory).toEqual([]);
		rejectSet();
		await expect(pending).rejects.toThrow('disk full');
		expect(hostHistory).toEqual([]);
	});

	test('4d348cf: routes sharing one secret key under different env vars deduplicate wallet balance, avoid /v1/usage, and merge runway spend', async () => {
		const requests = [];
		const ctx = {
			settings: {
				get: (name) => name === 'llm-pi-ai'
					? {
						providers: {
							'route-a': { apiKeyEnv: 'KEY_VAR_1', baseURL: 'https://api.deepseek.com/v1' },
							'route-b': { apiKeyEnv: 'KEY_VAR_2', baseURL: 'https://api.deepseek.com/anthropic' },
						},
					}
					: null,
			},
			credentials: {
				resolve: async (ref) => (ref === 'KEY_VAR_1' || ref === 'KEY_VAR_2') ? { value: 'sk-same-secret-wallet' } : null,
			},
		};
		const fetch = async (url, init) => {
			requests.push(url);
			return {
				ok: true, status: 200, headers: { get: () => null },
				json: async () => ({ is_available: true, balance_infos: [{ currency: 'CNY', total_balance: '50.00', topped_up_balance: '50.00', granted_balance: '0.00' }] }),
			};
		};
		const { accounts } = await collectAccounts({}, ctx, { deps: { fetch, dshVersion: async () => '0.3.0-rc.5' } });
		// Single ¥50 wallet (NOT ¥100), route-b deduplicated without bogus /v1/usage requests.
		const pricedWallets = accounts.filter((a) => a.balance);
		expect(pricedWallets).toHaveLength(1);
		expect(pricedWallets[0].id).toBe('route-a');
		expect(pricedWallets[0].balance.remaining).toBe(50);
		expect(pricedWallets[0].walletRoutes).toEqual(['route-a', 'route-b']);
		expect(accounts.find((a) => a.id === 'route-b')).toBeUndefined();
		expect(requests).toEqual(['https://api.deepseek.com/user/balance']);

		// Runway merges spend of route-a (1/day) + route-b (4/day) = 5/day -> 50 / 5 = 10 days.
		const perDay = (amount) => ({ amounts: { CNY: amount * 7 }, unpricedTokens: 0, days: new Set(['d1', 'd2', 'd3']), incomplete: false });
		const spend = new Map([['route-a', perDay(1)], ['route-b', perDay(4)]]);
		const runway = accountRunway(pricedWallets[0], spend);
		expect(runway).not.toBeNull();
		expect(runway.perDay).toBeCloseTo(5, 6);
		expect(runway.days).toBeCloseTo(10, 6);
	});
});

describe('Startup pre-warm (host late-mount + client closed-panel preload)', () => {
	test('host pre-warms automatically even when sessionPersistence & sessionProjections mount after StatsService construction', async () => {
		tempHome();
		vi.useFakeTimers();
		try {
			const cleanups = [];
			let projCallback = null;
			const services = {};
			const mockCtx = {
				reflect: {
					provide: () => {},
					get: (name) => services[name],
				},
				inject: (deps, cb) => {
					expect(deps).toEqual(['sessionProjections']);
					projCallback = cb;
				},
				effect: (fn) => {
					const dispose = fn();
					if (typeof dispose === 'function') cleanups.push(dispose);
				},
			};
			const svc = new StatsService(mockCtx);
			const aggSpy = vi.spyOn(svc, 'aggregate').mockResolvedValue({ projects: [], meta: { generatedAt: Date.now() } });

			// First 2000ms: official session services not mounted yet -> must NOT call aggregate.
			await vi.advanceTimersByTimeAsync(2000);
			expect(aggSpy).toHaveBeenCalledTimes(0);

			// Cordis later mounts sessionPersistence and sessionProjections; pre-warm fires ONCE.
			services.sessionPersistence = { list: async () => [] };
			projCallback({
				sessionProjections: { register: () => () => {} },
				effect: (fn) => {
					const dispose = fn();
					if (typeof dispose === 'function') cleanups.push(dispose);
				},
			});
			await vi.advanceTimersByTimeAsync(2000);
			expect(aggSpy).toHaveBeenCalledTimes(1);

			// Advancing further must NOT re-trigger startup pre-warm.
			await vi.advanceTimersByTimeAsync(10000);
			expect(aggSpy).toHaveBeenCalledTimes(1);

			for (const fn of cleanups) fn();
		} finally {
			vi.useRealTimers();
		}
	});

	test('client pre-warms IndexedDB + background aggregate while closed and coalesces when opened mid-flight', async () => {
		const fakeIdb = makeFakeIdb();
		const prevIdb = globalThis.indexedDB;
		const hadIdb = Object.prototype.hasOwnProperty.call(globalThis, 'indexedDB');
		globalThis.indexedDB = fakeIdb;
		const now = Date.parse('2026-12-20T10:00:00+08:00');
		const makePayload = (projName) => ({
			projects: [{
				id: 'ws-pre', name: projName, path: '/tmp/pre', sessionCount: 1, subagentCount: 0, lastActiveAt: now,
				stats: { turns: 1, steps: 1, llmMs: 1000, toolMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0, uncached: 800, output: 80, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
				cost: { status: 'exact', totals: [{ currency: 'CNY', amount: 1.2, exactAmount: 1.2, estimatedAmount: 0 }], unpricedTokens: 0, unknownRows: 0 },
				sessions: [{
					id: 's-pre', title: 'Prewarm Session', updatedAt: now, createdAt: now, model: 'deepseek-v4-flash',
					providerId: 'deepseek', providerFamily: 'deepseek', modelRaw: 'deepseek-v4-flash', modelCanonical: 'deepseek-v4-flash', accountType: 'api',
					modelUsage: [], cost: { status: 'exact', totals: [{ currency: 'CNY', amount: 1.2, exactAmount: 1.2, estimatedAmount: 0 }], unpricedTokens: 0, unknownRows: 0 },
					archived: false, blank: false, subagent: false, origin: null, parentSession: null, seedLength: null, calls: 1,
					stats: { turns: 1, steps: 1, llmMs: 1000, toolMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0, uncached: 800, output: 80, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
					durMs: 1000, slots: [{ slot: Math.floor(now / 1800000), ms: 1000 }], slotStats: [], slotUsage: [], quality: 'exact', cwd: '/tmp/pre',
				}],
			}],
			cost: { status: 'exact', totals: [{ currency: 'CNY', amount: 1.2, exactAmount: 1.2, estimatedAmount: 0 }], unpricedTokens: 0, unknownRows: 0 },
			timeline: { slotMinutes: 30, days: [{ date: '2026-12-20', dayTotalMs: 1000, slotBlocks: [{ slot: 24, projectId: 'ws-pre', name: projName, colorIndex: 0, ms: 1000 }] }] },
			meta: { schemaVersion: 2, source: 'host', hostScope: 'host-pre', generatedAt: now, degraded: false, warnings: [] },
		});

		try {
			const makeOpenHook = (store) => () => React.useSyncExternalStore(store.subscribe, store.getSnapshot);
			// Seed scoped snapshot in IndexedDB first.
			await writeAggregateSnapshot(makePayload('Cached-Pre'), { scope: 'host-pre' });

			// Mount panel CLOSED (simulating DSH desktop startup).
			const openStore = createOpenStore();
			let resolveAgg;
			const agg = vi.fn(() => new Promise((res) => { resolveAgg = res; }));
			const prov = vi.fn(async () => ({ generatedAt: now, hostScope: 'host-pre', providers: [] }));
			const balance = vi.fn(() => new Promise(() => {}));
			const panel = mountComponent(StatsPanel, {
				useStatsOpen: makeOpenHook(openStore),
				useSessions: () => ({}),
				useWorkspaces: () => ({ items: [{ workspaceId: 'ws-pre' }] }),
				onClose: () => openStore.close(),
				aggregate: agg,
				providers: prov,
				balance,
				prewarmDelayMs: 15,
				t: (k) => zh[k] || k,
			});

			// Right after mount while closed, timer has not elapsed yet.
			expect(agg).toHaveBeenCalledTimes(0);

			// Wait for prewarm timer (15ms) while panel stays CLOSED.
			await new Promise((r) => setTimeout(r, 40));
			await panel.flush();
			expect(prov).toHaveBeenCalledTimes(1);
			expect(agg).toHaveBeenCalledTimes(1);

			// User clicks Usage while prewarm aggregate is still in flight:
			// single-flight coalesces (NO duplicate aggregate RPC) and hydrated snapshot is ready immediately!
			openStore.open();
			await panel.flush();
			expect(agg).toHaveBeenCalledTimes(1);
			const exportDuringFlight = findInTree(panel.tree(), (n) => Array.isArray(n.props?.projects) && typeof n.props?.onExportJSON === 'function');
			expect(exportDuringFlight.props.projects.map((p) => p.name)).toEqual(['Cached-Pre']);

			// Live aggregate completes -> upgrades seamlessly to live payload.
			resolveAgg(makePayload('Live-Pre'));
			await panel.flush();
			const exportAfterLive = findInTree(panel.tree(), (n) => Array.isArray(n.props?.projects) && typeof n.props?.onExportJSON === 'function');
			expect(exportAfterLive.props.projects.map((p) => p.name)).toEqual(['Live-Pre']);
			// Balances ask the providers: neither the pre-warm nor another tab reads them.
			expect(balance).toHaveBeenCalledTimes(0);
			findInTree(panel.tree(), (n) => n.props?.id === 'dss-tab-balance').props.onClick();
			await panel.flush();
			expect(balance).toHaveBeenCalledTimes(1);
			panel.unmount();
		} finally {
			if (hadIdb) globalThis.indexedDB = prevIdb;
			else delete globalThis.indexedDB;
		}
	});
});

describe('stats/providers is asked once per panel mount', () => {
	const originalStorage = globalThis.localStorage;
	afterEach(() => {
		if (originalStorage === undefined) delete globalThis.localStorage;
		else globalThis.localStorage = originalStorage;
	});
	const listed = [{ id: 'openrouter', displayName: 'OpenRouter', providerFamily: 'openrouter', accountMode: 'balance', adapter: 'openrouter', configured: true, status: 'pending', fetchedAt: null }];

	function mountOnTab(tab, providers) {
		const saved = new Map([['dsh-stats.tab', JSON.stringify(tab)]]);
		globalThis.localStorage = { getItem: (k) => saved.get(k) ?? null, setItem: (k, v) => { saved.set(k, String(v)); }, removeItem: (k) => { saved.delete(k); } };
		const openStore = createOpenStore();
		openStore.open();
		return mountComponent(StatsPanel, {
			useStatsOpen: () => React.useSyncExternalStore(openStore.subscribe, openStore.getSnapshot),
			useSessions: () => ({}),
			useWorkspaces: () => [],
			onClose: () => openStore.close(),
			aggregate: () => new Promise(() => {}),
			balance: () => new Promise(() => {}),
			providers,
			t: (k) => zh[k] || k,
		});
	}
	const balanceProviders = (panel) => findInTree(panel.tree(), (n) => n.type === clientMod.__test.BalanceView)?.props.providers;

	test('opening straight on the balance tab shares one answer between the snapshot scope and the skeleton', async () => {
		const providers = vi.fn(async () => ({ generatedAt: 1, providers: listed }));
		const panel = mountOnTab('balance', providers);
		try {
			await panel.flush();
			expect(providers).toHaveBeenCalledTimes(1);
			expect(balanceProviders(panel)).toEqual(listed);
		} finally { panel.unmount(); }
	});

	test('a failed first answer does not stop the balance tab from asking again', async () => {
		const providers = vi.fn(async () => ({ generatedAt: 1, providers: listed }));
		providers.mockRejectedValueOnce(new Error('offline'));
		const panel = mountOnTab('overview', providers);
		try {
			await panel.flush();
			expect(providers).toHaveBeenCalledTimes(1);
			findInTree(panel.tree(), (n) => n.props?.id === 'dss-tab-balance').props.onClick();
			await panel.flush();
			expect(providers).toHaveBeenCalledTimes(2);
			expect(balanceProviders(panel)).toEqual(listed);
		} finally { panel.unmount(); }
	});
});

describe('export menu feedback', () => {
	const { ExportMenu } = require('../src/client-header.cjs');
	const mountMenu = (onCopySummary) => mountComponent(ExportMenu, { projects: [], onCopySummary, onExportCSV() {}, onExportJSON() {}, t: (k) => zh[k] || k });
	const label = (menu) => findInTree(menu.tree().props.trigger, (n) => n.props?.className === 'dss-export-label').props.children;

	test.each([
		['a copied summary', () => Promise.resolve(true), '已复制'],
		['a refused clipboard', () => Promise.resolve(false), '复制失败'],
		['a rejected copy', () => Promise.reject(new Error('denied')), '复制失败'],
		['a summary that throws', () => { throw new Error('broken'); }, '复制失败'],
	])('%s changes the button label', async (_name, onCopySummary, expected) => {
		const menu = mountMenu(onCopySummary);
		try {
			expect(label(menu)).toBe('导出');
			findInTree(menu.tree(), (n) => n.props?.action === 'export-copy-summary').props.onSelect();
			await menu.flush();
			expect(label(menu)).toBe(expected);
		} finally { menu.unmount(); }
	});
});

test('a project opened by a search match can be closed again until the search changes', async () => {
	const { ProjectTable } = require('../src/client-overview.cjs');
	const session = (id, title) => ({ id, title, updatedAt: 1, stats: {}, cost: { status: 'exact', totals: [{ currency: 'CNY', amount: 1 }], unpricedTokens: 0 } });
	const project = (id, title) => ({ id, name: id, path: '/' + id, stats: {}, sessionCount: 1, lastActiveAt: 1, sessions: [session('s-' + id, title)] });
	const table = mountComponent(ProjectTable, {
		projects: [project('alpha', 'fix the parser'), project('beta', 'fix the docs')],
		shares: new Map(), colorIndexes: new Map(), onOpenPricing() {}, onShowAll() {}, t: (k) => zh[k] || k,
	});
	const row = (id) => findInTree(table.tree(), (n) => n.props?.['data-project-id'] === id);
	const isOpen = (id) => row(id).props['aria-expanded'];
	const search = async (value) => {
		findInTree(table.tree(), (n) => n.props?.['data-action'] === 'project-search').props.onChange({ target: { value } });
		await table.flush();
	};
	try {
		await search('fix');
		expect([isOpen('alpha'), isOpen('beta')]).toEqual([true, true]);
		row('alpha').props.onClick();
		await table.flush();
		expect([isOpen('alpha'), isOpen('beta')]).toEqual([false, true]);
		row('alpha').props.onClick();
		await table.flush();
		expect(isOpen('alpha')).toBe(true);
		row('alpha').props.onClick();
		await table.flush();
		await search('fix the');
		expect(isOpen('alpha')).toBe(true);
		// Without a search the row opens and closes as before.
		await search('');
		expect(isOpen('alpha')).toBe(false);
		row('alpha').props.onClick();
		await table.flush();
		expect(isOpen('alpha')).toBe(true);
	} finally { table.unmount(); }
});
