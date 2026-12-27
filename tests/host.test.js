import { mkdtempSync, mkdirSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib';
import { generateKeyPairSync, sign } from 'node:crypto';
import pricing from '../src/pricing.cjs';
import { pricingStore } from '../src/pricing-store.js';
import { StatsService, fetchDeepSeekBalance } from '../src/index.js';
import { OFFICIAL_READ_LIMITS, STATS_METADATA_PROJECTION_KEYS, STATS_PROJECTION_KEYS, infoFromProjectionValues, sessionInfo } from '../src/host-sessions.js';
import { readJson, readSessionProjcache, scanZstdFrames } from '../src/host-util.js';
import { LEGACY_LOG_LIMITS } from '../src/host-log.js';
import { TYPERT } from '../src/typert-host.js';
import { TYPERT_REMOTE } from '../src/typert-remote-client.js';

const createdHomes = [];
const previousDshHome = process.env.DSH_HOME;
const previousFetch = globalThis.fetch;

afterEach(() => {
	globalThis.fetch = previousFetch;
	if (previousDshHome === undefined) delete process.env.DSH_HOME;
	else process.env.DSH_HOME = previousDshHome;
	while (createdHomes.length) rmSync(createdHomes.pop(), { recursive: true, force: true });
});

function credentials(value = 'sk-test') {
	return { resolve: async (ref) => ref === 'DEEPSEEK_API_KEY' ? { value, source: 'test' } : undefined };
}

function balanceResponse(balanceInfos, isAvailable = true) {
	return { ok: true, status: 200, json: async () => ({ is_available: isAvailable, balance_infos: balanceInfos }) };
}

test('DeepSeek balance maps all currencies and keeps the key host-side', async () => {
	let requested;
	const result = await fetchDeepSeekBalance(credentials(), async (url, init) => {
		requested = { url, init };
		return balanceResponse([
			{ currency: 'CNY', total_balance: '18.64', topped_up_balance: '10.00', granted_balance: '8.64' },
			{ currency: 'USD', total_balance: '2.5', topped_up_balance: '2', granted_balance: '0.5' },
		]);
	}, 1234);

	expect(requested.url).toBe('https://api.deepseek.com/user/balance');
	expect(requested.init.headers.authorization).toBe('Bearer sk-test');
	expect(result.accounts).toEqual([
		expect.objectContaining({ currency: 'CNY', total: 18.64, toppedUp: 10, granted: 8.64, fetchedAt: 1234 }),
		expect.objectContaining({ currency: 'USD', total: 2.5 }),
	]);
	expect(result.accounts[0]).not.toHaveProperty('apiKey');
});

test('DeepSeek balance normalizes missing credentials and invalid responses', async () => {
	await expect(fetchDeepSeekBalance({ resolve: async () => undefined }, async () => balanceResponse([]))).rejects.toMatchObject({ code: 'no-api-key' });
	await expect(fetchDeepSeekBalance(credentials(), async () => balanceResponse([{ currency: 'CNY', total_balance: 'not-a-number' }]))).rejects.toMatchObject({ code: 'invalid-response' });
});

test('StatsService balance current caches and deduplicates requests', async () => {
	let calls = 0;
	globalThis.fetch = async () => {
		calls++;
		return balanceResponse([{ currency: 'CNY', total_balance: '18.64', topped_up_balance: '10', granted_balance: '8.64' }]);
	};
	const service = { ctx: { reflect: { get: () => credentials() } } };
	const [first, second] = await Promise.all([StatsService.prototype.current.call(service), StatsService.prototype.current.call(service)]);
	expect(calls).toBe(1);
	expect(first).toBe(second);
	expect(first.accounts[0].total).toBe(18.64);
	const cached = await StatsService.prototype.current.call(service);
	expect(calls).toBe(1);
	expect(cached).toBe(first);
	const descriptor = TYPERT.invocations.find((invocation) => invocation.method === 'current');
	descriptor.result.schema.parse(cached);
});

test('StatsService balance returns explicit unconfigured and error states', async () => {
	const unconfigured = await StatsService.prototype.current.call({});
	expect(unconfigured.accounts[0]).toMatchObject({ status: 'unconfigured', total: null, errorCode: 'no-api-key' });
	TYPERT.invocations.find((invocation) => invocation.method === 'current').result.schema.parse(unconfigured);
	globalThis.fetch = async () => ({ ok: false, status: 503 });
	const failed = await StatsService.prototype.current.call({ ctx: { reflect: { get: () => credentials() } } });
	expect(failed.accounts[0]).toMatchObject({ status: 'error', total: null, errorCode: 'http-5xx' });
});

test('StatsService balance keeps the last successful value as stale on refresh failure', async () => {
	const previousNow = Date.now;
	let now = 1_000_000;
	Date.now = () => now;
	try {
		globalThis.fetch = async () => balanceResponse([{ currency: 'CNY', total_balance: '18.64' }]);
		const service = { ctx: { reflect: { get: () => credentials() } } };
		const fresh = await StatsService.prototype.current.call(service);
		now += 60_001;
		globalThis.fetch = async () => ({ ok: false, status: 503 });
		const stale = await StatsService.prototype.current.call(service);
		expect(stale.accounts[0]).toMatchObject({ status: 'stale', total: 18.64, errorCode: 'http-5xx' });
	} finally {
		Date.now = previousNow;
	}
});

test('StatsService account resolves configured pi-ai providers through the host context', async () => {
	const settings = {
		get: async (name) => {
			if (name === 'llm-deepseek') return { apiKeyEnv: 'DEEPSEEK_API_KEY', baseURL: 'https://api.deepseek.com' };
			if (name === 'llm-pi-ai') return { providers: {
				'yi-api': { apiKeyEnv: 'YI_API_API_KEY', api: 'openai-responses', baseURL: 'https://yiapi.cloud', displayName: 'yi-api' }
			} };
			return null;
		}
	};
	const credentialsByRef = {
		DEEPSEEK_API_KEY: 'deepseek-secret',
		YI_API_API_KEY: 'yi-secret'
	};
	const credentialsService = { resolve: async (ref) => ({ value: credentialsByRef[ref], source: 'test' }) };
	const requested = [];
	globalThis.fetch = async (url, init) => {
		requested.push({ url, authorization: init?.headers?.authorization || init?.headers?.Authorization });
		if (url === 'https://api.deepseek.com/user/balance') {
			return { ok: true, status: 200, json: async () => ({ is_available: true, balance_infos: [{ currency: 'CNY', total_balance: 18.64 }] }) };
		}
		if (url === 'https://yiapi.cloud/v1/usage') {
			return { ok: true, status: 200, json: async () => ({ remaining: 95349.09, balance: 95349.09, unit: 'USD', isValid: true }) };
		}
		throw new Error(`unexpected account URL: ${url}`);
	};
	const service = { ctx: { reflect: { get: (name) => ({ settings, credentials: credentialsService }[name]) } } };
	const result = await StatsService.prototype.account.call(service, true);
	const deepseek = result.accounts.find((account) => account.id === 'deepseek-official');
	const yi = result.accounts.find((account) => account.id === 'yi-api');
	expect(deepseek).toMatchObject({ status: 'ok', balance: { currency: 'CNY', remaining: 18.64 } });
	expect(yi).toMatchObject({ id: 'yi-api', displayName: 'yi-api', providerFamily: 'unknown', adapter: 'generic-usage', status: 'ok', balance: { currency: 'USD', remaining: 95349.09 } });
	expect(requested.map((entry) => entry.url)).toEqual(expect.arrayContaining(['https://api.deepseek.com/user/balance', 'https://yiapi.cloud/v1/usage']));
	expect(JSON.stringify(result)).not.toContain('deepseek-secret');
	expect(JSON.stringify(result)).not.toContain('yi-secret');
	TYPERT.invocations.find((invocation) => invocation.method === 'account').result.schema.parse(result);
});

function captureRouteProjection() {
	let definition;
	const ctx = {
		reflect: { provide: () => {} },
		inject: (keys, callback) => {
			expect(keys).toEqual(['sessionProjections']);
			callback({ sessionProjections: { register: (value) => { definition = value; } } });
		},
	};
	new StatsService(ctx);
	return definition;
}

test('route projection stays out of session summaries', () => {
	expect(captureRouteProjection().wire.summary).toBe(false);
});

test.each([
	['an async rejection', () => Object.assign(() => {}, { then: (_ok, fail) => Promise.reject(new Error('stateVersion conflict')).then(undefined, fail) }), true],
	['a synchronous throw', () => { throw new Error('stateVersion conflict'); }, true],
	['an awaitable success', () => Object.assign(() => {}, { then: (ok) => Promise.resolve({}).then(ok) }), false],
	['a legacy disposer', () => () => {}, false],
])('route projection registration reports %s without failing the service', async (_name, register, warns) => {
	const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
	try {
		new StatsService({ reflect: { provide: () => {} }, inject: (_keys, callback) => callback({ sessionProjections: { register } }) });
		await new Promise((resolve) => setImmediate(resolve));
		const calls = warn.mock.calls.filter(([message]) => String(message).includes('statsRoute projection registration failed'));
		expect(calls).toHaveLength(warns ? 1 : 0);
		if (warns) expect(calls[0][1]).toBe('stateVersion conflict');
	} finally {
		warn.mockRestore();
	}
});

test('pricing preview reads a generating session once and reprices the same usage', async () => {
 const now = Date.parse('2026-09-08T10:00:00+08:00');
 fixture({ current: projection(now) });
 let reads = 0;
 const service = { aggregate: StatsService.prototype.aggregate, ctx: {
  workspaceRegistry: { list: () => [{ id: 'fixture', path: '/tmp/fixture', sessionIds: ['current'] }] },
  sessions: { get: () => ({ header: { id: 'current', version: 3, cwd: '/tmp/fixture', createdAt: now }, inheritedEventCount: 0,
   snapshotEvents: () => Array.from({ length: ++reads }, (_, turn) => ({ type: 'assistant/message', seq: turn, time: now + turn,
    data: { turn, step: 0, usage: { inputTokens: 1000, outputTokens: 100 }, message: { source: { provider: 'deepseek', model: 'deepseek-v4-flash' } } } })) }) }
 } };
 const result = JSON.parse((await StatsService.prototype.pricing.call(service, { action: 'preview', overridesJson: '[]' })).previewJson);
 expect(reads).toBe(1);
 expect(result.changed).toEqual([]);
 expect(result.before).toEqual(result.after);
 const rule = { id: 'test', providerId: 'deepseek', family: 'deepseek', canonical: 'deepseek-v4-flash', aliases: ['deepseek-v4-flash'], currency: 'CNY',
  rates: { uncached: 1, cacheRead: 0, cacheWrite: null, output: 2 }, sourceUrl: null, retrievedAt: '2026-09-25', confidence: 'estimated', reasoningIncludedInOutput: true };
 const changed = JSON.parse((await StatsService.prototype.pricing.call(service, { action: 'preview', overridesJson: JSON.stringify([rule]) })).previewJson);
 expect(reads).toBe(2);
 expect(changed.changed).toHaveLength(1);
 expect(changed.after.totals[0].amount).toBeCloseTo(0.0024);
});

test('preview keeps projection-only prices estimated after applying an exact rule', async () => {
 const now = Date.parse('2026-09-08T10:00:00+08:00');
 fixture({ current: projection(now, { usage: { uncachedInputTokens: 1000, outputTokens: 100 } }) });
 const service = { aggregate: StatsService.prototype.aggregate };
 const rule = { id: 'test', providerId: 'unknown', family: 'unknown', canonical: '(unknown)', aliases: ['(unknown)'], currency: 'CNY',
  rates: { uncached: 1, cacheRead: 0, cacheWrite: 0, output: 2 }, sourceUrl: null, retrievedAt: '2026-09-25', confidence: 'exact', reasoningIncludedInOutput: true };
 const result = JSON.parse((await StatsService.prototype.pricing.call(service, { action: 'preview', overridesJson: JSON.stringify([rule]) })).previewJson);
 expect(result.after.status).toBe('estimated');
 expect(result.after.totals[0].exactAmount).toBe(0);
});

test.each(['header', 'snapshot'])('persistence %s listings retain sessions without workspace membership', async (shape) => {
	const now = Date.parse('2026-09-08T10:00:00+08:00');
	fixture({});
	const header = { id: 'unassigned', createdAt: now, cwd: '/tmp/fixture', version: 2, isSeeded: false };
	const events = [{ type: 'assistant/message', seq: 0, time: now + 1, data: { turn: 1, step: 1,
		usage: { inputTokens: 7, outputTokens: 2 }, message: { source: { provider: 'deepseek', model: 'deepseek-v4-flash' } } } }];
	const result = await StatsService.prototype.aggregate.call({ ctx: {
		workspaceRegistry: { list: () => [] },
		sessionPersistence: { list: async () => [shape === 'snapshot' ? { header, revision: 'r1', eventCount: 1 } : header],
			open: async () => ({ header, inheritedEventCount: 0, read: async () => ({ events }), close: async () => {} }) }
	} });
	const sessions = result.projects.flatMap(project => project.sessions);
	expect(sessions).toHaveLength(1);
	expect(sessions[0]).toMatchObject({ id: 'unassigned', stats: { uncached: 7, output: 2 } });
});

test('request context and counts survive cold projection replay without mutating old snapshots', async () => {
	const now = Date.parse('2026-09-08T10:00:00+08:00');
	fixture({ current: projection(now) });
	const header = { id: 'current', cwd: '/tmp/fixture', createdAt: now, version: 1 };
	const events = [0, 1].map((turn) => ({ type: 'assistant/message', seq: turn, time: now + turn + 1,
		data: { turn, step: 0, usage: { inputTokens: 300000, outputTokens: 1000 }, message: { source: { provider: 'minimax', model: 'MiniMax-M3' } } } }));
	const definition = captureRouteProjection();
	const first = definition.apply(definition.init(header, 0), events[0]);
	const saved = JSON.stringify(first);
	const second = definition.apply(first, events[1]);
	expect(JSON.stringify(first)).toBe(saved);
	definition.stateSchema.parse(JSON.parse(JSON.stringify(second)));
	expect(definition.view(second).routes).toHaveLength(2);
	expect(definition.view(second).routes.reduce((sum, row) => sum + row.uncached, 0)).toBe(600000);
	const base = { workspaceRegistry: { list: () => [{ id: 'fixture', path: '/tmp/fixture', sessionIds: ['current'] }] } };
	const live = await StatsService.prototype.aggregate.call({ ctx: { ...base, sessions: { get: () => ({ header, inheritedEventCount: 0, snapshotEvents: () => events }) } } });
	const cold = await StatsService.prototype.aggregate.call({ ctx: { ...base,
		sessionProjectionCache: { coldSnapshot: async () => ({ values: { statsRoute: definition.view(second) } }) }
	} });
	for (const result of [live, cold]) {
		const session = result.projects[0].sessions[0];
		expect(session.calls).toBe(2);
		expect(session.cost.totals[0].amount).toBeCloseTo(1.2768, 8);
		expect(session.slotUsage[0].contextTokens).toBe(300000);
	}
});

test('unchanged disk logs skip body reads and replacement files invalidate the cache', async () => {
	const now = Date.parse('2026-09-08T10:00:00+08:00');
	const home = fixture({ cached: projection(now) });
	const records = [{ type: 'session', time: now }, { type: 'assistant/message', seq: 0, time: now + 1,
		data: { turn: 0, step: 0, usage: { inputTokens: 10, outputTokens: 1 }, message: { source: { provider: 'minimax', model: 'MiniMax-M3' } } } }];
	writePlainLog(home, 'cached', records);
	const read = vi.spyOn(fs.promises, 'open');
	syncBuiltinESMExports();
	try {
		await aggregate();
		const bodyReads = () => read.mock.calls.filter(([path]) => String(path).endsWith('session.jsonl')).length;
		expect(bodyReads()).toBeGreaterThan(0);
		const first = bodyReads();
		await aggregate();
		expect(bodyReads()).toBe(first);
		records[1].data.usage.inputTokens = 20;
		writePlainLog(home, 'cached', records);
		const result = await aggregate();
		expect(bodyReads()).toBeGreaterThan(first);
		expect(result.projects[0].sessions[0].stats.uncached).toBe(20);
	} finally { read.mockRestore(); syncBuiltinESMExports(); }
});

test.each([2, 3].flatMap(version => ['query', 'live', 'live-async', 'data', 'handle', 'disk', 'disk-zstd'].map(mode => [version, mode])))('v%s streams and retries exclude the inherited prefix through %s', async (version, mode) => {
	const now = Date.parse('2026-09-08T10:00:00+08:00');
	const home = fixture({ child: projection(now) });
	const header = { type: 'session', id: 'child', cwd: '/tmp/fixture', createdAt: now, version, parentSession: 'parent', isSeeded: true };
	const event = (type, seq, data) => ({ type, seq, time: now + seq * 100, data });
	const stream = (inputTokens, outputTokens, time) => [{ type: 'text-chunks', time0: time, index: 0, texts: ['', 'a'], dt: [10] },
		{ type: 'chunk', time: time + 20, chunk: { type: 'usage', usage: { inputTokens, outputTokens } } }];
	const events = [
		event('assistant/message', 0, { turn: 0, step: 0, usage: { inputTokens: 9999, outputTokens: 999 } }),
		event('session/end-seed', 1, { inherited: true }),
		event('request/header', 2, { header: { config: { provider: 'deepseek', model: 'deepseek-v4-flash' } } }),
		event('step/start', 3, { turn: 1, step: 0 }),
		event('assistant/attempt', 4, { turn: 1, step: 0, stream: stream(5, 1, now + 350) }),
		event('llm/retry-started', 5, { turn: 1, step: 0 }),
		event('assistant/message', 6, { turn: 1, step: 0, stream: stream(20, 4, now + 550) }),
		event('step/end', 7, { turn: 1, step: 0 })
	];
	const closed = vi.fn();
	const ctx = { workspaceRegistry: { list: () => [{ id: 'fixture', path: '/tmp/fixture', sessionIds: ['child'] }] } };
	if (mode === 'query') ctx.sessionQuery = { readSession: async () => ({ session: header, inheritedEventCount: 1, events }) };
	if (mode === 'live') ctx.sessions = { get: () => ({ header, inheritedEventCount: 1, snapshotEvents: () => events }) };
	// 0.2.3 deprecates snapshotEvents; the awaitable readEvents is preferred.
	const deprecatedRead = vi.fn(() => events);
	if (mode === 'live-async') ctx.sessions = { get: () => ({ header, inheritedEventCount: 1, readEvents: async () => events, snapshotEvents: deprecatedRead }) };
	// 0.3.0 reads a stored log through a sessionData read open.
	if (mode === 'data') {
		ctx.sessionProjections = { getProjections: () => ({ asOfSeq: events.length - 1, values: {}, meta: {} }) };
		ctx.sessionData = { open: async (id, options) => {
			expect([id, options]).toEqual(['child', { mode: 'read' }]);
			return { header, inheritedEventCount: 1, readEvents: async () => events, snapshotEvents: deprecatedRead, close: closed };
		} };
	}
	if (mode === 'handle') ctx.sessionPersistence = { open: async (id, access) => {
		expect([id, access]).toEqual(['child', 'read']);
		return { header, inheritedEventCount: 1, read: async () => ({ events }), close: closed };
	} };
	if (mode === 'disk' || mode === 'disk-zstd') {
		const dir = join(home, 'sessions', 'workspace', 'child');
		mkdirSync(dir, { recursive: true });
		const content = Buffer.from([header, ...events].map(JSON.stringify).join('\n') + '\n');
		writeFileSync(join(dir, `session.v${version}.jsonl${mode === 'disk-zstd' ? '.zstd' : ''}`), mode === 'disk-zstd' ? zstdCompressSync(content) : content);
	}
	const result = await StatsService.prototype.aggregate.call({ ctx });
	const session = result.projects[0].sessions[0];
	expect(session.stats).toMatchObject({ uncached: 25, output: 5, steps: 1, ttftMs: 60, decodeTokens: 4 });
	expect(session.calls).toBe(2);
	expect(result.meta.warnings.some((w) => w.code === 'SESSION_FORMAT_VERSION_UNSUPPORTED')).toBe(false);
	if (mode === 'handle' || mode === 'data') expect(closed).toHaveBeenCalledOnce();
	expect(deprecatedRead).not.toHaveBeenCalled();
	const definition = captureRouteProjection();
	const state = events.reduce(definition.apply, definition.init(header, 1));
	expect(definition.view(state).routes.reduce((sum, row) => sum + row.uncached, 0)).toBe(25);
});

test.each(['cache', 'restore', 'data'])('current %s receives the full observation and supplies official metadata', async (mode) => {
	const now = Date.parse('2026-09-08T10:00:00+08:00');
	fixture({ current: projection(now) });
	const header = { id: 'current', cwd: '/tmp/fixture', createdAt: now, version: 1, isSeeded: false };
	const events = [];
	let blank = true;
	const check = (meta, count, log) => {
		expect(meta).toBe(header); expect(count).toBe(0); expect(log).toBe(events);
		return { values: { title: 'Official title', sessionListMetadata: { blank, lastPromptAt: now + 10 }, tokenUsage: { uncachedInputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 } } };
	};
	const ctx = { workspaceRegistry: { list: () => [{ id: 'fixture', path: '/tmp/fixture', sessionIds: ['current'] }] },
		sessionQuery: { readSession: async () => ({ session: header, inheritedEventCount: 0, events }) } };
	if (mode === 'cache') ctx.sessionProjectionCache = { coldSnapshot(meta, count, log) { return check(meta, count, log); } };
	else if (mode === 'restore') ctx.sessionProjections = { restore(checkpoint, log, floor, meta, count) { expect(floor).toBe(0); return { snapshot: check(meta, count, log) }; } };
	else {
		// 0.3.0: the projection cut is read over the same data the log came from.
		const data = { header, inheritedEventCount: 0, readEvents: async () => events, close: async () => {} };
		ctx.sessionData = { open: async () => data };
		ctx.sessionProjections = { getProjections(subject) { expect(subject).toBe(data); return { asOfSeq: -1, meta: {}, ...check(subject.header, subject.inheritedEventCount, events) }; } };
	}
	const empty = await StatsService.prototype.aggregate.call({ ctx });
	expect(empty.projects[0].sessions).toHaveLength(0);
	blank = false;
	const result = await StatsService.prototype.aggregate.call({ ctx });
	expect(result.projects[0].sessions[0]).toMatchObject({ title: 'Official title', blank: false, updatedAt: now + 10 });
	expect(result.meta.warnings.some((w) => /FAILED/.test(w.code))).toBe(false);
});

test('route projection is valid for rc6 and rc2 contracts and replaces same-step usage', () => {
	const definition = captureRouteProjection();
	let state = definition.init();
	const now = Date.parse('2026-08-17T12:30:00+08:00');
	const event = (type, seq, time, data = {}) => ({ type, seq, time, data });
	state = definition.apply(state, { type: 'session', seq: 0, time: now });
	state = definition.apply(state, event('assistant/message', 1, now + 1, { turn: 0, step: 0, usage: { inputTokens: 900, outputTokens: 90, cacheReadTokens: 40, cacheWriteTokens: 5 }, message: { source: { provider: 'openai', model: 'gpt-5.6-sol' } } }));
	// A finalized message for the same turn/step replaces the streaming sample.
	state = definition.apply(state, event('assistant/message', 2, now + 2, { turn: 0, step: 0, usage: { inputTokens: 1000, outputTokens: 100, cacheReadTokens: 50, cacheWriteTokens: 6 }, message: { source: { provider: 'openai', model: 'gpt-5.6-sol', serviceTier: 'priority' } } }));
	state = definition.apply(state, event('request/header', 3, now + 3, { header: { provider: 'openai', config: { model: 'gpt-5.6-terra', serviceTier: 'standard' } } }));
	state = definition.apply(state, event('assistant/message', 4, now + 4, { turn: 1, step: 0, usage: { inputTokens: 20, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 4 }, message: { source: { model: 'gpt-5.6-terra' } } }));
	const view = definition.view(state);
	const priority = view.routes.find((row) => row.model === 'gpt-5.6-sol');
	const standard = view.routes.find((row) => row.model === 'gpt-5.6-terra');
	expect(priority).toMatchObject({ providerId: 'openai', serviceTier: 'priority', uncached: 1000, output: 100, cacheRead: 50, cacheWrite: 6 });
	expect(standard).toMatchObject({ providerId: 'openai', serviceTier: 'standard', uncached: 20, output: 2, cacheRead: 3, cacheWrite: 4 });
	expect(view.parentSession).toBeNull();
	definition.schema.parse(view); // rc6 registry contract
	definition.wire.viewSchema.parse(view); // rc2 wire contract
	definition.stateSchema.parse(state); // rc2 state contract
	expect(() => definition.stateSchema.parse({ ...state, last: { key: '0:0', routeKey: 'x', output: -1, uncached: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 } })).toThrow();
});

test('route projection excludes inherited fork seed usage before rendering the view', () => {
	const definition = captureRouteProjection();
	let state = definition.apply(definition.init(), { type: 'session', seq: 0, time: 1, parentSession: 'parent', seedLength: 3 });
	state = definition.apply(state, { type: 'assistant/message', seq: 1, time: 2, data: { turn: 0, step: 0, usage: { inputTokens: 9999, outputTokens: 999 }, message: { source: { provider: 'openai', model: 'gpt-5.6-luna' } } } });
	state = definition.apply(state, { type: 'request/header', seq: 3, time: 3, data: { header: { config: { provider: 'openai', model: 'gpt-5.6-luna' } } } });
	state = definition.apply(state, { type: 'assistant/message', seq: 4, time: 4, data: { turn: 1, step: 0, usage: { inputTokens: 10, outputTokens: 2, cacheReadTokens: 7, cacheWriteTokens: 1 }, message: { source: { model: 'gpt-5.6-luna' } } } });
	const view = definition.view(state);
	expect(view.routes).toHaveLength(1);
	expect(view.routes[0]).toMatchObject({ uncached: 10, output: 2, cacheRead: 7, cacheWrite: 1 });
});

test('aggregate prefers official session services and restores projection suffixes from the watermark', async () => {
	const now = Date.parse('2026-08-17T10:00:00+08:00');
	fixture({ official: projection(now) });
	const calls = [];
	const ctx = {
		workspaceRegistry: {
			list: () => [{ id: 'fixture', title: 'Fixture', path: '/tmp/fixture', sessionIds: ['official'] }],
		},
		sessionQuery: {
			readSession: async (sessionId) => {
				calls.push(['readSession', sessionId]);
				return { session: { id: sessionId, cwd: '/tmp/fixture', createdAt: now }, events: [{ type: 'session', seq: 0, time: now }] };
			},
		},
		sessionPersistence: {
			readFrom: async (sessionId, floor) => {
				calls.push(['readFrom', sessionId, floor]);
				return { events: [] };
			},
		},
		sessionProjections: {
			restoreFloor: (checkpoint) => { calls.push(['restoreFloor', checkpoint]); return 2; },
			restore: (checkpoint, events, floor) => {
				calls.push(['restore', checkpoint, events, floor]);
				return { snapshot: { values: {
					sessionStats: { turns: 4, steps: 5, llmMs: 60, toolMs: 7, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 },
					tokenUsage: { totals: { uncachedInputTokens: 12, outputTokens: 3, cacheReadTokens: 8, cacheWriteTokens: 0 } },
				} } };
			},
		},
	};
	const result = await StatsService.prototype.aggregate.call({ ctx });
	const session = result.projects[0].sessions[0];
	expect(calls.some((call) => call[0] === 'readSession')).toBe(false);
	expect(calls.some((call) => call[0] === 'readFrom' && call[2] === 2)).toBe(true);
	expect(calls.some((call) => call[0] === 'restore' && call[3] === 2)).toBe(true);
	expect(session.stats).toMatchObject({ turns: 4, steps: 5, uncached: 12, output: 3, cacheRead: 8 });
	expect(result.meta.warnings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'OFFICIAL_PROJECTION_VALUES_USED', sessionId: 'official' })]));
	TYPERT.invocations.find((invocation) => invocation.method === 'aggregate').result.schema.parse(result);
});

test('aggregate uses the official projection-cache cold snapshot when available', async () => {
	const now = Date.parse('2026-08-17T11:00:00+08:00');
	fixture({ cached: projection(now) });
	let restoreCalled = false;
	const result = await StatsService.prototype.aggregate.call({ ctx: {
		workspaceRegistry: { list: () => [{ id: 'fixture', title: 'Fixture', path: '/tmp/fixture', sessionIds: ['cached'] }] },
		sessionQuery: { readSession: async (id) => ({ session: { id, cwd: '/tmp/fixture', createdAt: now }, events: [{ type: 'session', seq: 0, time: now }] }) },
		sessionProjectionCache: { coldSnapshot: async () => ({ asOfSeq: 4, values: {
			sessionStats: { turns: 2, steps: 3, llmMs: 20, toolMs: 4, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 },
			tokenUsage: { totals: { uncachedInputTokens: 9, outputTokens: 2, cacheReadTokens: 6, cacheWriteTokens: 0 } },
		} }) },
		sessionProjections: { restore: () => { restoreCalled = true; return { snapshot: { values: {} } }; } },
	} });
	const session = result.projects[0].sessions[0];
	expect(restoreCalled).toBe(false);
	expect(session.stats).toMatchObject({ turns: 2, steps: 3, uncached: 9, output: 2, cacheRead: 6 });
	expect(result.meta.warnings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'OFFICIAL_PROJECTION_CACHE_USED', sessionId: 'cached' })]));
});

test('official projection cache rejects a snapshot from a different session lifecycle', async () => {
	const now = Date.parse('2026-08-17T11:15:00+08:00');
	const entry = projection(now);
	entry.identity.parentSession = 'new-parent';
	entry.identity.seedLength = 4;
	const home = fixture({ child: entry });
	const events = [
		{ type: 'session', seq: 0, time: now, origin: 'subagent', parentSession: 'new-parent', seedLength: 4 },
		{ type: 'assistant/message', seq: 4, time: now + 100, data: { turn: 0, step: 0, usage: { inputTokens: 7, outputTokens: 2 }, message: { source: { model: 'deepseek-v4-flash' } } } },
	];
	const result = await StatsService.prototype.aggregate.call({ ctx: {
		workspaceRegistry: { list: () => [{ id: 'fixture', title: 'Fixture', path: '/tmp/fixture', sessionIds: ['child'] }] },
		sessionQuery: {
			listSessions: async () => [{ header: { id: 'child', cwd: '/tmp/fixture', createdAt: now, parentSession: 'new-parent', seedLength: 4 } }],
			readSession: async (id) => ({ session: { id, cwd: '/tmp/fixture', createdAt: now, parentSession: 'new-parent', seedLength: 4 }, events })
		},
		sessionProjectionCache: { coldSnapshot: async () => ({ asOfSeq: 4, values: {
			sessionStats: { turns: 99, steps: 99, llmMs: 0, toolMs: 0 },
			tokenUsage: { totals: { uncachedInputTokens: 999, outputTokens: 999, cacheReadTokens: 0, cacheWriteTokens: 0 } },
			statsRoute: { origin: 'subagent', parentSession: 'old-parent', seedLength: 3,
				current: { providerId: 'openai', model: 'gpt-5.6-luna', accountType: 'api', serviceTier: 'standard' }, routes: [] }
		} }) }
	} });
	const session = result.projects[0].sessions[0];
	expect(session.stats).toMatchObject({ uncached: 7, output: 2 });
	expect(session.stats.uncached).not.toBe(999);
	expect(result.meta.warnings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'SESSION_CACHE_LIFECYCLE_MISMATCH', sessionId: 'child' })]));
});

test('route projection cache avoids reopening a cold log and keeps model pricing', async () => {
	const now = Date.parse('2026-08-17T11:30:00+08:00');
	fixture({ cachedRoute: projection(now) });
	const calls = [];
	const result = await StatsService.prototype.aggregate.call({ ctx: {
		workspaceRegistry: { list: () => [{ id: 'fixture', title: 'Fixture', path: '/tmp/fixture', sessionIds: ['cachedRoute'] }] },
		sessionQuery: { readSession: async (id) => { calls.push(['readSession', id]); throw new Error('route cache should avoid a full read'); } },
		sessionProjectionCache: { coldSnapshot: async () => ({ asOfSeq: 8, values: {
			sessionStats: { turns: 2, steps: 2, llmMs: 20, toolMs: 4, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 },
			tokenUsage: { totals: { uncachedInputTokens: 1000, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 } },
			sessionListMetadata: { blank: false, lastPromptAt: now + 500 },
			statsRoute: { origin: null, parentSession: null, seedLength: null,
				current: { providerId: 'openai', model: 'gpt-5.6-luna', accountType: 'api', serviceTier: 'standard' },
				routes: [{ providerId: 'openai', model: 'gpt-5.6-luna', accountType: 'api', serviceTier: 'standard', slot: Math.floor(now / (30 * 60 * 1000)), time: now + 500, uncached: 1000, output: 100, cacheRead: 0, cacheWrite: 0, reasoning: 0 }]
			}
		} }) }
	} });
	const session = result.projects[0].sessions[0];
	expect(calls).toEqual([]);
	expect(session.model).toBe('gpt-5.6-luna');
	expect(session.stats).toMatchObject({ uncached: 1000, output: 100 });
	expect(session.cost.status).toBe('estimated');
	expect(session.cost.totals[0].currency).toBe('CNY');
	expect(result.meta.warnings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'OFFICIAL_ROUTE_PROJECTION_USED', sessionId: 'cachedRoute' })]));
	TYPERT.invocations.find((invocation) => invocation.method === 'aggregate').result.schema.parse(result);
});

test('cold projection accepts persisted statsRoute state objects and weights the primary route', async () => {
	const now = Date.parse('2026-08-17T12:00:00+08:00');
	const slot = Math.floor(now / (30 * 60 * 1000));
	const result = await StatsService.prototype.aggregate.call({ ctx: {
		workspaceRegistry: { list: () => [{ id: 'fixture', title: 'Fixture', path: '/tmp/fixture', sessionIds: ['stateRoutes'] }] },
		sessionProjectionCache: { coldSnapshot: async () => ({ asOfSeq: 8, values: {
			sessionStats: { turns: 2, steps: 2, llmMs: 20, toolMs: 4, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 },
			tokenUsage: { totals: { uncachedInputTokens: 2100, outputTokens: 110, cacheReadTokens: 0, cacheWriteTokens: 0 } },
			sessionListMetadata: { blank: false, lastPromptAt: now + 500 },
			statsRoute: {
				origin: null,
				parentSession: null,
				seedLength: null,
				// This is the rc2/rc6 persisted state shape. `current` is the
				// latest route, while the largest bucket is the primary route.
				current: { providerId: 'yi-api', model: 'gpt-5.6-luna', accountType: 'api', serviceTier: 'standard' },
				routes: {
					openai: { providerId: 'openai', model: 'gpt-5.6-sol', accountType: 'api', serviceTier: 'standard', slot, time: now + 100, uncached: 2000, output: 100, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
					yi: { providerId: 'yi-api', model: 'gpt-5.6-luna', accountType: 'api', serviceTier: 'standard', slot, time: now + 500, uncached: 100, output: 10, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
					bad: { providerId: 'ignored', model: 'bad-row', serviceTier: 'standard', slot, time: 'invalid', uncached: 999999 }
				},
				samples: {}
			}
		} }) }
	} });
	const session = result.projects[0].sessions[0];
	expect(session.model).toBe('gpt-5.6-sol');
	expect(session.providerId).toBe('openai');
	expect(session.stats).toMatchObject({ uncached: 2100, output: 110 });
	expect(session.modelUsage).toEqual(expect.arrayContaining([
		expect.objectContaining({ providerId: 'openai', model: 'gpt-5.6-sol', uncached: 2000, output: 100 }),
		expect.objectContaining({ providerId: 'yi-api', model: 'gpt-5.6-luna', uncached: 100, output: 10 })
	]));
	expect(session.modelUsage).toHaveLength(2);
	TYPERT.invocations.find((invocation) => invocation.method === 'aggregate').result.schema.parse(result);
});

// rc6/0.1.x hosts expose coldSnapshot(id, signal), so every cold session takes
// the projection-values path. Those values are complete at their watermark and
// must not mark a healthy session, or the whole page, as incomplete.
function rc6ColdCtx(id, values) {
	return {
		workspaceRegistry: { list: () => [{ id: 'fixture', title: 'Fixture', path: '/tmp/fixture', sessionIds: [id] }] },
		sessionProjectionCache: { coldSnapshot: async function (sessionId, signal) { return { asOfSeq: 8, values }; } }
	};
}

test('a cold session read from official route projections is exact, not partial', async () => {
	const now = Date.parse('2026-08-17T12:30:00+08:00');
	const result = await StatsService.prototype.aggregate.call({ ctx: rc6ColdCtx('coldRoute', {
		sessionStats: { turns: 2, steps: 2, llmMs: 20, toolMs: 4, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 },
		tokenUsage: { totals: { uncachedInputTokens: 1000, outputTokens: 100, cacheReadTokens: 0, cacheWriteTokens: 0 } },
		sessionListMetadata: { blank: false, lastPromptAt: now + 500 },
		statsRoute: { origin: null, parentSession: null, seedLength: null,
			current: { providerId: 'openai', model: 'gpt-5.6-luna', accountType: 'api', serviceTier: 'standard' },
			routes: [{ providerId: 'openai', model: 'gpt-5.6-luna', accountType: 'api', serviceTier: 'standard', slot: Math.floor(now / (30 * 60 * 1000)), time: now + 500, uncached: 1000, output: 100, cacheRead: 0, cacheWrite: 0, reasoning: 0 }]
		}
	}) });
	const session = result.projects[0].sessions[0];
	expect(session).toMatchObject({ quality: 'exact', model: 'gpt-5.6-luna', stats: { uncached: 1000, output: 100 } });
	expect(result.meta.degraded).toBe(false);
	expect(result.meta.warnings.map((row) => row.code)).not.toContain('SESSION_LOG_PARTIAL');
	TYPERT.invocations.find((invocation) => invocation.method === 'aggregate').result.schema.parse(result);
});

test('official projection totals without route buckets stay partial without a log-partial warning', async () => {
	const now = Date.parse('2026-08-17T13:00:00+08:00');
	const result = await StatsService.prototype.aggregate.call({ ctx: rc6ColdCtx('coldTotals', {
		sessionStats: { turns: 1, steps: 1, llmMs: 10, toolMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 },
		tokenUsage: { totals: { uncachedInputTokens: 30, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 } },
		sessionListMetadata: { blank: false, lastPromptAt: now }
	}) });
	const session = result.projects[0].sessions[0];
	// The totals are official, but without route buckets there is no model
	// attribution to price, so the session remains partial.
	expect(session).toMatchObject({ quality: 'partial', stats: { uncached: 30, output: 5 } });
	const codes = result.meta.warnings.map((row) => row.code);
	expect(codes).toContain('SESSION_USAGE_FALLBACK');
	expect(codes).not.toContain('SESSION_LOG_PARTIAL');
});

test.each(['used', 'stopped', 'behind'])('0.3.0 cold sessions read through sessionData and take only a whole projection cut (%s)', async (mode) => {
	const now = Date.parse('2026-12-12T10:00:00+08:00');
	// The legacy projection file must not be consulted once the host has the 0.3.0 read faces.
	fixture({ cold: projection(now, { title: 'Legacy title', usage: { uncachedInputTokens: 777 } }) });
	const header = { id: 'cold', cwd: '/tmp/fixture', createdAt: now, version: 4, isSeeded: false };
	const events = [
		{ type: 'step/start', seq: 0, time: now, data: { turn: 1, step: 0 } },
		{ type: 'assistant/message', seq: 1, time: now + 100, data: { turn: 1, step: 0, usage: { inputTokens: 20, outputTokens: 4 } } },
		{ type: 'step/end', seq: 2, time: now + 200, data: { turn: 1, step: 0 } },
	];
	const close = vi.fn(async () => {});
	const data = { header, inheritedEventCount: 0, readEvents: async () => events, close };
	const getProjections = vi.fn(() => ({
		asOfSeq: mode === 'behind' ? 1 : 2,
		values: {
			title: 'Official title',
			sessionStats: { turns: 4, steps: 5, llmMs: 60, toolMs: 7, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 },
			tokenUsage: { uncachedInputTokens: 12, outputTokens: 3, cacheReadTokens: 8, cacheWriteTokens: 0 },
		},
		meta: mode === 'stopped' ? { title: { seq: 1, error: true } } : {},
	}));
	const readSession = vi.fn();
	const result = await StatsService.prototype.aggregate.call({ ctx: {
		workspaceRegistry: { list: () => [{ id: 'fixture', path: '/tmp/fixture', sessionIds: ['cold'] }] },
		sessionQuery: { readSession },
		sessionData: { open: async () => data },
		sessionProjections: { getProjections },
	} });
	const session = result.projects[0].sessions[0];
	expect(getProjections).toHaveBeenCalledWith(data, STATS_METADATA_PROJECTION_KEYS);
	expect(close).toHaveBeenCalledOnce();
	expect(readSession).not.toHaveBeenCalled();
	expect(result.meta.warnings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'OFFICIAL_SOURCE_USED', sessionId: 'cold', message: 'session events loaded through sessionData' })]));
	expect(result.meta.warnings.some((w) => w.code === 'SESSION_CACHE_READ_FAILED')).toBe(false);
	// With the log in hand, token totals and step stats come from the plugin's
	// own replay, as on every other host; the cut supplies metadata.
	expect(session.stats).toMatchObject({ turns: 1, steps: 1, uncached: 20, output: 4, cacheRead: 0 });
	expect(session.title === 'Official title').toBe(mode === 'used');
	if (mode === 'stopped') expect(result.meta.warnings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'OFFICIAL_PROJECTION_UNIT_STOPPED', sessionId: 'cold' })]));
	if (mode === 'behind') expect(result.meta.warnings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'OFFICIAL_PROJECTION_WATERMARK_MISMATCH', sessionId: 'cold' })]));
	TYPERT.invocations.find((invocation) => invocation.method === 'aggregate').result.schema.parse(result);
});

test('live sessions read projections through getProjections when the deprecated snapshot alias also exists', async () => {
	const now = Date.parse('2026-12-12T11:00:00+08:00');
	fixture({ live: projection(now) });
	const header = { id: 'live', cwd: '/tmp/fixture', createdAt: now, version: 4, isSeeded: false };
	const events = [{ type: 'assistant/message', seq: 0, time: now, data: { turn: 1, step: 0, usage: { inputTokens: 5, outputTokens: 1 } } }];
	const live = { header, inheritedEventCount: 0, readEvents: async () => events };
	const cut = { asOfSeq: 0, values: { tokenUsage: { uncachedInputTokens: 5, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 } }, meta: {} };
	const getProjections = vi.fn(() => cut);
	const snapshot = vi.fn(() => cut);
	const result = await StatsService.prototype.aggregate.call({ ctx: {
		workspaceRegistry: { list: () => [{ id: 'fixture', path: '/tmp/fixture', sessionIds: ['live'] }] },
		sessions: { get: (id) => id === 'live' ? live : undefined },
		sessionProjections: { getProjections, snapshot },
	} });
	expect(getProjections).toHaveBeenCalledWith(live, STATS_METADATA_PROJECTION_KEYS);
	expect(snapshot).not.toHaveBeenCalled();
	expect(result.projects[0].sessions[0].stats).toMatchObject({ uncached: 5, output: 1 });
});

test('0.3.0 cold sessions with cached statsRoute read zero-I/O without opening logs or calling per-session stat', async () => {
	const now = Date.parse('2026-12-12T12:00:00+08:00');
	fixture({});
	const header = { id: 'zero-io', cwd: '/tmp/fixture', createdAt: now, version: 4, isSeeded: false };
	const routeCut = {
		asOfSeq: 12,
		values: {
			title: 'Cached 0.3.0 session',
			sessionListMetadata: { blank: false, lastPromptAt: now + 500 },
			sessionStats: { turns: 2, steps: 3, llmMs: 1200, toolMs: 300, ttftMs: 400, ttftSteps: 2, decodeMs: 800, decodeTokens: 200 },
			tokenUsage: { uncachedInputTokens: 1000, outputTokens: 200, cacheReadTokens: 5000, cacheWriteTokens: 0 },
			statsRoute: {
				origin: null, parentSession: null, seedLength: null, inheritedEventCount: 0,
				current: { providerId: 'deepseek', model: 'deepseek-v4-flash', accountType: 'api', serviceTier: 'standard' },
				routes: [{
					providerId: 'deepseek', model: 'deepseek-v4-flash', accountType: 'api', serviceTier: 'standard',
					slot: Math.floor(now / (30 * 60 * 1000)), time: now + 500, contextTokens: 6000, count: 1,
					uncached: 1000, output: 200, cacheRead: 5000, cacheWrite: 0, reasoning: 0,
				}],
			},
		},
		meta: {
			statsRoute: { seq: 12, stateVersion: 3, registered: true, error: false },
			sessionStats: { seq: 12, stateVersion: 1, registered: true, error: false },
			tokenUsage: { seq: 12, stateVersion: 2, registered: true, error: false },
		},
	};
	const open = vi.fn(async () => { throw new Error('sessionData.open must not run when cache has statsRoute'); });
	const stat = vi.fn(async () => { throw new Error('persistence.stat must not run when list() supplies revision'); });
	const getProjectionsFromCache = vi.fn(() => routeCut);
	const owner = { ctx: {
		workspaceRegistry: { list: () => [{ id: 'fixture', path: '/tmp/fixture', sessionIds: ['zero-io'] }] },
		sessions: { get: () => undefined },
		sessionQuery: { listSessions: async () => [{ header, live: false, persisted: true, formatStatus: 'current' }] },
		sessionPersistence: {
			list: async () => [{ header, revision: 'rev-1', formatStatus: 'current' }],
			stat,
		},
		sessionData: { open },
		sessionProjections: { getProjections: vi.fn(), getProjectionsFromCache },
	} };

	const first = await StatsService.prototype.aggregate.call(owner);
	expect(open).not.toHaveBeenCalled();
	expect(stat).not.toHaveBeenCalled();
	expect(getProjectionsFromCache).toHaveBeenCalledTimes(1);
	expect(getProjectionsFromCache).toHaveBeenCalledWith(header, STATS_PROJECTION_KEYS);
	const session = first.projects[0].sessions[0];
	expect(session).toMatchObject({
		id: 'zero-io', title: 'Cached 0.3.0 session', quality: 'exact',
		model: 'deepseek-v4-flash', providerId: 'deepseek', calls: 1,
		stats: { turns: 2, steps: 3, llmMs: 1200, toolMs: 300, uncached: 1000, output: 200, cacheRead: 5000 },
	});
	expect(first.meta.degraded).toBe(false);
	expect(first.meta.warnings).toEqual(expect.arrayContaining([
		expect.objectContaining({ code: 'OFFICIAL_ROUTE_PROJECTION_USED', sessionId: 'zero-io' }),
	]));

	// Second call with unchanged revision checks the in-memory projection watermark
	// (so lagging projections cannot stay pinned) and reuses the cached snapshot with zero disk I/O.
	const second = await StatsService.prototype.aggregate.call(owner);
	expect(getProjectionsFromCache).toHaveBeenCalledTimes(2);
	expect(open).not.toHaveBeenCalled();
	expect(stat).not.toHaveBeenCalled();
	expect(second.projects).toBe(first.projects);
	TYPERT.invocations.find((invocation) => invocation.method === 'aggregate').result.schema.parse(first);
});

test.each(['missing-route', 'behind-route', 'stopped-route'])('0.3.0 cold session falls back to sessionData.open when cached statsRoute is unusable (%s)', async (reason) => {
	const now = Date.parse('2026-12-12T12:30:00+08:00');
	fixture({});
	const header = { id: 'cli-sess', cwd: '/tmp/fixture', createdAt: now, version: 4, isSeeded: false };
	const events = [
		{ type: 'step/start', seq: 0, time: now, data: { turn: 1, step: 0 } },
		{ type: 'assistant/message', seq: 1, time: now + 150, data: { turn: 1, step: 0,
			usage: { inputTokens: 800, outputTokens: 120 },
			message: { source: { provider: 'deepseek', model: 'deepseek-v4-flash' } } } },
		{ type: 'step/end', seq: 2, time: now + 200, data: { turn: 1, step: 0 } },
	];
	const routeStub = {
		origin: null, parentSession: null, seedLength: null, inheritedEventCount: 0,
		current: { providerId: 'deepseek', model: 'deepseek-v4-flash', accountType: 'api', serviceTier: 'standard' },
		routes: [],
	};
	const cachedCut = {
		asOfSeq: reason === 'behind-route' ? 1 : 2,
		values: {
			tokenUsage: { uncachedInputTokens: 800, outputTokens: 120, cacheReadTokens: 0, cacheWriteTokens: 0 },
			...(reason === 'missing-route' ? {} : { statsRoute: routeStub }),
		},
		meta: {
			tokenUsage: { seq: 2, stateVersion: 2, registered: true, error: false },
			...(reason === 'missing-route' ? {} : {
				statsRoute: { seq: reason === 'behind-route' ? 1 : 2, stateVersion: 3, registered: true, error: reason === 'stopped-route' },
			}),
		},
	};
	const data = { header, inheritedEventCount: 0, readEvents: async () => events, close: vi.fn(async () => {}) };
	const open = vi.fn(async () => data);
	const getProjections = vi.fn(() => ({ asOfSeq: 2, values: { title: 'CLI session' }, meta: {} }));
	const result = await StatsService.prototype.aggregate.call({ ctx: {
		workspaceRegistry: { list: () => [{ id: 'fixture', path: '/tmp/fixture', sessionIds: ['cli-sess'] }] },
		sessions: { get: () => undefined },
		sessionPersistence: { list: async () => [{ header, revision: 'r1', formatStatus: 'current' }] },
		sessionData: { open },
		sessionProjections: { getProjections, getProjectionsFromCache: vi.fn(() => cachedCut) },
	} });
	expect(open).toHaveBeenCalledTimes(1);
	expect(getProjections).toHaveBeenCalledWith(data, STATS_METADATA_PROJECTION_KEYS);
	expect(result.projects[0].sessions[0]).toMatchObject({
		id: 'cli-sess', title: 'CLI session', quality: 'exact',
		model: 'deepseek-v4-flash', stats: { turns: 1, steps: 1, uncached: 800, output: 120 },
	});
});

test('0.3.0 external file revision change bypasses stale in-memory projection cache when asOfSeq did not advance', async () => {
	const now = Date.parse('2026-12-12T13:00:00+08:00');
	const home = fixture({});
	const logPath = join(home, 'ext.v4.jsonl');
	writeFileSync(logPath, JSON.stringify({ type: 'session', time: now }) + '\n');
	const statRev = async () => {
		const st = await fs.promises.stat(logPath, { bigint: true });
		return `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
	};
	const header = { id: 'ext', cwd: '/tmp/fixture', createdAt: now, version: 4, isSeeded: false };
	let currentRev = await statRev();
	const staleCut = {
		asOfSeq: 5,
		values: {
			sessionStats: { turns: 1, steps: 1, llmMs: 100, toolMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 },
			tokenUsage: { uncachedInputTokens: 100, outputTokens: 10, cacheReadTokens: 0, cacheWriteTokens: 0 },
			statsRoute: {
				origin: null, parentSession: null, seedLength: null, inheritedEventCount: 0,
				current: { providerId: 'deepseek', model: 'deepseek-v4-flash', accountType: 'api', serviceTier: 'standard' },
				routes: [{
					providerId: 'deepseek', model: 'deepseek-v4-flash', accountType: 'api', serviceTier: 'standard',
					slot: Math.floor(now / (30 * 60 * 1000)), time: now + 100, contextTokens: 100, count: 1,
					uncached: 100, output: 10, cacheRead: 0, cacheWrite: 0, reasoning: 0,
				}],
			},
		},
		meta: { statsRoute: { seq: 5, stateVersion: 3, registered: true, error: false } },
	};
	const freshEvents = [
		{ type: 'assistant/message', seq: 0, time: now + 200, data: { turn: 1, step: 0,
			usage: { inputTokens: 500, outputTokens: 50 },
			message: { source: { provider: 'deepseek', model: 'deepseek-v4-flash' } } } },
	];
	const open = vi.fn(async () => ({ header, inheritedEventCount: 0, readEvents: async () => freshEvents, close: async () => {} }));
	const stat = vi.fn(async () => { throw new Error('direct file stat must avoid per-session persistence.stat'); });
	const owner = { ctx: {
		workspaceRegistry: { list: () => [{ id: 'fixture', path: '/tmp/fixture', sessionIds: ['ext'] }] },
		sessions: { get: () => undefined },
		sessionPersistence: {
			list: async () => [{ header, revision: currentRev, formatStatus: 'current', location: { kind: 'jsonl', path: logPath } }],
			stat,
		},
		sessionData: { open },
		sessionProjections: {
			getProjections: () => ({ asOfSeq: 0, values: {}, meta: {} }),
			getProjectionsFromCache: () => staleCut,
		},
	} };

	// First scan accepts the zero-I/O cache cut.
	const first = await StatsService.prototype.aggregate.call(owner);
	expect(open).not.toHaveBeenCalled();
	expect(first.projects[0].sessions[0].stats).toMatchObject({ uncached: 100, output: 10 });

	// Simulate an external CLI process appending to the log on disk while the
	// desktop host's in-memory projection cache still holds asOfSeq=5.
	writeFileSync(logPath, '{"type":"session","time":' + now + '}\n{"type":"turn/start","seq":0}\n');
	currentRev = await statRev();
	const second = await StatsService.prototype.aggregate.call(owner);
	expect(open).toHaveBeenCalledTimes(1);
	expect(stat).not.toHaveBeenCalled();
	expect(second.projects[0].sessions[0].stats).toMatchObject({ uncached: 500, output: 50 });

	// Third scan with unchanged updated revision reuses the newly cached log read.
	const third = await StatsService.prototype.aggregate.call(owner);
	expect(open).toHaveBeenCalledTimes(1);
	expect(stat).not.toHaveBeenCalled();
	expect(third.projects[0].sessions[0].stats).toMatchObject({ uncached: 500, output: 50 });
});

test('0.3.0 direct JSONL file stat rejects caching when the log mutates mid-read', async () => {
	const now = Date.parse('2026-12-12T13:30:00+08:00');
	const home = fixture({});
	const logPath = join(home, 'race.v4.jsonl');
	writeFileSync(logPath, JSON.stringify({ type: 'session', time: now }) + '\n');
	const statRev = async () => {
		const st = await fs.promises.stat(logPath, { bigint: true });
		return `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
	};
	const header = { id: 'race', cwd: '/tmp/fixture', createdAt: now, version: 4, isSeeded: false };
	const initialRev = await statRev();
	let mutated = false;
	const open = vi.fn(async () => {
		if (!mutated) {
			mutated = true;
			writeFileSync(logPath, '{"type":"session","time":' + now + '}\n{"type":"turn/start","seq":0}\n');
		}
		return { header, inheritedEventCount: 0, readEvents: async () => [], close: async () => {} };
	});
	const stat = vi.fn(async () => { throw new Error('persistence.stat must not be called for current JSONL files'); });
	const owner = { ctx: {
		workspaceRegistry: { list: () => [{ id: 'fixture', path: '/tmp/fixture', sessionIds: ['race'] }] },
		sessions: { get: () => undefined },
		sessionPersistence: {
			list: async () => [{ header, revision: initialRev, formatStatus: 'current', location: { kind: 'jsonl', path: logPath } }],
			stat,
		},
		sessionData: { open },
		sessionProjections: { getProjections: () => ({ asOfSeq: -1, values: {}, meta: {} }), getProjectionsFromCache: () => undefined },
	} };

	await StatsService.prototype.aggregate.call(owner);
	await StatsService.prototype.aggregate.call(owner);
	expect(open).toHaveBeenCalledTimes(2);
	expect(stat).not.toHaveBeenCalled();
});

test('persistence.list revisions stay disabled when sessionQuery is mounted without a live sessions registry', async () => {
	const now = Date.parse('2026-12-12T14:00:00+08:00');
	fixture({});
	const header = { id: 'unversioned', cwd: '/tmp/fixture', createdAt: now, version: 4, isSeeded: false };
	const readSession = vi.fn(async () => ({ header, inheritedEventCount: 0, events: [] }));
	const list = vi.fn(async () => [{ header, revision: 'r1', formatStatus: 'current' }]);
	const owner = { ctx: {
		workspaceRegistry: { list: () => [{ id: 'fixture', path: '/tmp/fixture', sessionIds: ['unversioned'] }] },
		sessionQuery: { listSessions: async () => [{ header }], readSession },
		sessionPersistence: { list },
	} };

	await StatsService.prototype.aggregate.call(owner);
	await StatsService.prototype.aggregate.call(owner);
	expect(readSession).toHaveBeenCalledTimes(2);
	expect(list).not.toHaveBeenCalled();
});

test('0.3.0 seeded fork sessions bypass zero-I/O cache so inherited turns and timings are excluded', async () => {
	const now = Date.parse('2026-12-12T14:30:00+08:00');
	fixture({});
	const header = { id: 'fork-child', cwd: '/tmp/fixture', createdAt: now, version: 4, isSeeded: true, parentSession: 'fork-parent' };
	const events = [
		// Inherited parent turn (seq 0..2)
		{ type: 'step/start', seq: 0, time: now, data: { turn: 1, step: 0 } },
		{ type: 'assistant/message', seq: 1, time: now + 500, data: { turn: 1, step: 0,
			usage: { inputTokens: 9999, outputTokens: 999 },
			message: { source: { provider: 'deepseek', model: 'deepseek-v4-flash' } } } },
		{ type: 'step/end', seq: 2, time: now + 500, data: { turn: 1, step: 0 } },
		{ type: 'session/end-seed', seq: 3, time: now + 501, data: { inherited: true } },
		// Child's own turn (seq 4..6)
		{ type: 'step/start', seq: 4, time: now + 1000, data: { turn: 2, step: 0 } },
		{ type: 'assistant/message', seq: 5, time: now + 1200, data: { turn: 2, step: 0,
			usage: { inputTokens: 300, outputTokens: 30 },
			message: { source: { provider: 'deepseek', model: 'deepseek-v4-flash' } } } },
		{ type: 'step/end', seq: 6, time: now + 1200, data: { turn: 2, step: 0 } },
	];
	const getProjectionsFromCache = vi.fn(() => ({
		asOfSeq: 6,
		values: {
			// Official sessionStats includes the inherited parent turn (turns: 2, llmMs: 700).
			sessionStats: { turns: 2, steps: 2, llmMs: 700, toolMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 },
			statsRoute: {
				origin: null, parentSession: 'fork-parent', seedLength: null, inheritedEventCount: 4,
				current: { providerId: 'deepseek', model: 'deepseek-v4-flash', accountType: 'api', serviceTier: 'standard' },
				routes: [{
					providerId: 'deepseek', model: 'deepseek-v4-flash', accountType: 'api', serviceTier: 'standard',
					slot: Math.floor((now + 1200) / (30 * 60 * 1000)), time: now + 1200, contextTokens: 300, count: 1,
					uncached: 300, output: 30, cacheRead: 0, cacheWrite: 0, reasoning: 0,
				}],
			},
		},
		meta: { statsRoute: { seq: 6, stateVersion: 3, registered: true, error: false } },
	}));
	const open = vi.fn(async () => ({ header, inheritedEventCount: 4, readEvents: async () => events, close: async () => {} }));
	const result = await StatsService.prototype.aggregate.call({ ctx: {
		workspaceRegistry: { list: () => [{ id: 'fixture', path: '/tmp/fixture', sessionIds: ['fork-child'] }] },
		sessions: { get: () => undefined },
		sessionPersistence: { list: async () => [{ header, revision: 'r1', formatStatus: 'current' }] },
		sessionData: { open },
		sessionProjections: {
			getProjections: () => ({ asOfSeq: 6, values: {}, meta: {} }),
			getProjectionsFromCache,
		},
	} });
	expect(getProjectionsFromCache).not.toHaveBeenCalled();
	expect(open).toHaveBeenCalledTimes(1);
	expect(result.projects[0].sessions[0].stats).toMatchObject({ turns: 1, steps: 1, llmMs: 200, uncached: 300, output: 30 });
});

test('0.3.0 unseeded subagent sessions use zero-I/O cache while preserving parent attribution', async () => {
	const now = Date.parse('2026-12-12T14:45:00+08:00');
	fixture({});
	const header = { id: 'sub-child', cwd: '/tmp/fixture', createdAt: now, version: 4, isSeeded: false, parentSession: 'root-parent', delegationDepth: 1 };
	const getProjectionsFromCache = vi.fn(() => ({
		asOfSeq: 8,
		values: {
			title: 'Subagent task',
			sessionListMetadata: { blank: false, lastPromptAt: now + 400 },
			sessionStats: { turns: 1, steps: 2, llmMs: 400, toolMs: 50, ttftMs: 100, ttftSteps: 1, decodeMs: 300, decodeTokens: 80 },
			tokenUsage: { uncachedInputTokens: 400, outputTokens: 80, cacheReadTokens: 1200, cacheWriteTokens: 0 },
			statsRoute: {
				origin: 'subagent', parentSession: 'root-parent', seedLength: null, inheritedEventCount: 0,
				current: { providerId: 'deepseek', model: 'deepseek-v4-flash', accountType: 'api', serviceTier: 'standard' },
				routes: [{
					providerId: 'deepseek', model: 'deepseek-v4-flash', accountType: 'api', serviceTier: 'standard',
					slot: Math.floor((now + 400) / (30 * 60 * 1000)), time: now + 400, contextTokens: 1600, count: 1,
					uncached: 400, output: 80, cacheRead: 1200, cacheWrite: 0, reasoning: 0,
				}],
			},
		},
		meta: { statsRoute: { seq: 8, stateVersion: 3, registered: true, error: false } },
	}));
	const open = vi.fn(async () => { throw new Error('unseeded subagent must not open the log'); });
	const result = await StatsService.prototype.aggregate.call({ ctx: {
		workspaceRegistry: { list: () => [{ id: 'fixture', path: '/tmp/fixture', sessionIds: ['sub-child'] }] },
		sessions: { get: () => undefined },
		sessionPersistence: { list: async () => [{ header, revision: 'r1', formatStatus: 'current' }] },
		sessionData: { open },
		sessionProjections: { getProjections: () => ({ asOfSeq: 8, values: {}, meta: {} }), getProjectionsFromCache },
	} });
	expect(getProjectionsFromCache).toHaveBeenCalledWith(header, STATS_PROJECTION_KEYS);
	expect(open).not.toHaveBeenCalled();
	expect(result.projects[0].subagentCount).toBe(1);
	expect(result.projects[0].sessions[0]).toMatchObject({
		id: 'sub-child',
		subagent: true,
		origin: 'subagent',
		parentSession: 'root-parent',
		stats: { turns: 1, steps: 2, llmMs: 400, uncached: 400, output: 80, cacheRead: 1200 },
	});
});

test('warm aggregate reuses derived pricing for unchanged fingerprint while honoring overridePricing', async () => {
	const now = Date.parse('2026-12-12T15:00:00+08:00');
	fixture({});
	const header = { id: 'cached-price', cwd: '/tmp/fixture', createdAt: now, version: 4, isSeeded: false };
	const routeCut = {
		asOfSeq: 4,
		values: {
			sessionStats: { turns: 1, steps: 1, llmMs: 100, toolMs: 0, ttftMs: 50, ttftSteps: 1, decodeMs: 50, decodeTokens: 1000 },
			tokenUsage: { uncachedInputTokens: 1000000, outputTokens: 1000, cacheReadTokens: 0, cacheWriteTokens: 0 },
			statsRoute: {
				origin: null, parentSession: null, seedLength: null, inheritedEventCount: 0,
				current: { providerId: 'minimax', model: 'MiniMax-M2.7', accountType: 'api', serviceTier: 'standard' },
				routes: [{
					providerId: 'minimax', model: 'MiniMax-M2.7', accountType: 'api', serviceTier: 'standard',
					slot: Math.floor(now / (30 * 60 * 1000)), time: now, contextTokens: 1000000, count: 1,
					uncached: 1000000, output: 1000, cacheRead: 0, cacheWrite: 0, reasoning: 0,
				}],
			},
		},
		meta: { statsRoute: { seq: 4, stateVersion: 3, registered: true, error: false } },
	};
	const owner = { ctx: {
		workspaceRegistry: { list: () => [{ id: 'fixture', path: '/tmp/fixture', sessionIds: ['cached-price'] }] },
		sessions: { get: () => undefined },
		sessionPersistence: { list: async () => [{ header, revision: 'r1', formatStatus: 'current' }] },
		sessionData: { open: async () => { throw new Error('must stay zero-I/O'); } },
		sessionProjections: { getProjections: () => routeCut, getProjectionsFromCache: () => routeCut },
	} };

	const first = await StatsService.prototype.aggregate.call(owner);
	const second = await StatsService.prototype.aggregate.call(owner);
	expect(first.projects[0].sessions[0].cost.totals[0].amount).toBeGreaterThan(0);
	expect(second.projects[0].sessions[0].cost).toBe(first.projects[0].sessions[0].cost);

	const customEngine = pricing.createPricing(pricing.BUILTIN, [{
		id: 'custom/minimax-m2.7', providerId: 'minimax', family: 'minimax', canonical: 'MiniMax-M2.7', aliases: ['minimax-m2.7'],
		currency: 'CNY', sourceUrl: null, retrievedAt: '2026-12-12', confidence: 'estimated',
		reasoningIncludedInOutput: true, rates: { uncached: 100, cacheRead: 10, cacheWrite: null, output: 200 },
	}]);
	const preview = await StatsService.prototype.aggregate.call(owner, customEngine);
	expect(preview.projects[0].sessions[0].cost.totals[0].amount).toBeCloseTo(100.2, 4);
	// Override preview must not overwrite the cached default-pricing derivation.
	const third = await StatsService.prototype.aggregate.call(owner);
	expect(third.projects[0].sessions[0].cost.totals[0].amount).toBe(first.projects[0].sessions[0].cost.totals[0].amount);
});

function projection(createdAt, overrides = {}) {
	const rows = {
		title: { val: overrides.title || 'Fixture session' },
		sessionListMetadata: { val: { blank: false, lastPromptAt: overrides.lastPromptAt ?? createdAt } },
		sessionStats: { val: { turns: 0, steps: 0, llmMs: 0, toolMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0, ...overrides.stats } },
		tokenUsage: { val: { totals: { uncachedInputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, ...overrides.usage } } },
	};
	if (overrides.route) rows.statsRoute = { val: overrides.route };
	return {
		identity: { createdAt, cwd: '/tmp/fixture' },
		rows,
	};
}

function fixture(entries, sessionIds = Object.keys(entries), archivedSessionIds = []) {
	const home = mkdtempSync(join(tmpdir(), 'dsh-stats-test-'));
	createdHomes.push(home);
	mkdirSync(join(home, 'storages'), { recursive: true });
	writeFileSync(join(home, 'storages', 'workspace.json'), JSON.stringify({
		tables: { workspaces: { fixture: { title: 'Fixture', path: '/tmp/fixture', sessionIds } } },
		global: { archivedSessionIds },
	}));
	writeFileSync(join(home, 'storages', 'session_projcache.json'), JSON.stringify({ tables: { sessions: entries } }));
	process.env.DSH_HOME = home;
	return home;
}

function writeLog(home, sessionId, records, suffix) {
	const encoded = encodeSessionId(sessionId);
	const dir = join(home, 'sessions', 'workspace', encoded);
	mkdirSync(dir, { recursive: true });
	const frame = zstdCompressSync(Buffer.from(records.map((record) => JSON.stringify(record)).join('\n') + '\n'));
	writeFileSync(join(dir, 'session.jsonl.zstd'), suffix ? Buffer.concat([frame, suffix]) : frame);
}

function writePlainLog(home, sessionId, records) {
	const encoded = encodeSessionId(sessionId);
	const dir = join(home, 'sessions', 'workspace', encoded);
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, 'session.jsonl'), Buffer.from(records.map((record) => JSON.stringify(record)).join('\n') + '\n'));
}

function encodeSessionId(raw) {
	if (raw === '.') return '~002E';
	if (raw === '..') return '~002E~002E';
	let encoded = '';
	for (let i = 0; i < raw.length; i++) {
		const code = raw.charCodeAt(i), char = String.fromCharCode(code);
		encoded += char !== '~' && /^[A-Za-z0-9._-]$/.test(char) ? char : `~${code.toString(16).toUpperCase().padStart(4, '0')}`;
	}
	return encoded;
}

function versionedProjection(createdAt, seq, usage = {}) {
	const row = (val) => ({ ver: 1, seq, val });
	return {
		identity: { createdAt, cwd: '/tmp/fixture' },
		rows: {
			title: row('Fixture session'),
			sessionListMetadata: row({ blank: false, lastPromptAt: createdAt }),
			sessionStats: row({ turns: 0, steps: 0, llmMs: 0, toolMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 }),
			tokenUsage: row({ totals: { uncachedInputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, ...usage } }),
		},
	};
}

async function aggregate() {
	return StatsService.prototype.aggregate.call({});
}

test('missing logs use projection totals and report partial quality', async () => {
	const now = Date.parse('2026-08-17T10:00:00+08:00');
	fixture({ s1: projection(now, {
		stats: { turns: 2, steps: 3, llmMs: 1000, toolMs: 500 },
		usage: { uncachedInputTokens: 100, outputTokens: 20, cacheReadTokens: 300, cacheWriteTokens: 4 },
	}) });

	const result = await aggregate();
	const session = result.projects[0].sessions[0];
	expect(session.quality).toBe('partial');
	expect(session.stats).toMatchObject({ turns: 2, steps: 3, uncached: 100, output: 20, cacheRead: 300, cacheWrite: 4 });
	expect(session.slotUsage).toEqual([expect.objectContaining({ model: '(unknown)', uncached: 100, output: 20 })]);
	expect(result.meta.degraded).toBe(true);
	expect(result.meta.warnings.map((warning) => warning.code)).toEqual(expect.arrayContaining(['SESSION_LOG_MISSING', 'SESSION_USAGE_FALLBACK']));
	TYPERT.invocations[0].result.schema.parse(result);
});

test('legacy cache-only missing logs recover model routes from the persisted state shape', async () => {
	const now = Date.parse('2026-08-17T10:30:00+08:00');
	const slot = Math.floor(now / (30 * 60 * 1000));
	const route = {
		origin: null,
		parentSession: null,
		seedLength: null,
		current: { providerId: 'yi-api', model: 'gpt-5.6-luna', accountType: 'api', serviceTier: 'standard' },
		routes: {
			openai: { providerId: 'openai', model: 'gpt-5.6-sol', accountType: 'api', serviceTier: 'standard', slot, time: now + 100, uncached: 2000, output: 100, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
			yi: { providerId: 'yi-api', model: 'gpt-5.6-luna', accountType: 'api', serviceTier: 'standard', slot, time: now + 500, uncached: 100, output: 10, cacheRead: 0, cacheWrite: 0, reasoning: 0 }
		},
		samples: {}
	};
	fixture({ missingRoute: projection(now, {
		usage: { uncachedInputTokens: 2100, outputTokens: 110 },
		route
	}) });
	const result = await aggregate();
	const session = result.projects[0].sessions[0];
	expect(session.model).toBe('gpt-5.6-sol');
	expect(session.providerId).toBe('openai');
	expect(session.modelUsage).toHaveLength(2);
	expect(session.stats).toMatchObject({ uncached: 2100, output: 110 });
	expect(session.quality).toBe('partial');
	expect(result.meta.warnings).toEqual(expect.arrayContaining([
		expect.objectContaining({ code: 'SESSION_ROUTE_PROJECTION_FALLBACK', sessionId: 'missingRoute' }),
		expect.objectContaining({ code: 'SESSION_LOG_MISSING', sessionId: 'missingRoute' })
	]));
});

test('archived cache-only forks with route buckets are still excluded without a log', async () => {
	const now = Date.parse('2026-08-17T10:45:00+08:00');
	const slot = Math.floor(now / (30 * 60 * 1000));
	fixture({ orphanRoute: projection(now, {
		usage: { uncachedInputTokens: 20, outputTokens: 2 },
		route: {
			origin: 'subagent', parentSession: 'parent', seedLength: 3,
			current: { providerId: 'openai', model: 'gpt-5.6-luna', accountType: 'api', serviceTier: 'standard' },
			routes: {
				main: { providerId: 'openai', model: 'gpt-5.6-luna', accountType: 'api', serviceTier: 'standard', slot, time: now, uncached: 20, output: 2, cacheRead: 0, cacheWrite: 0, reasoning: 0 }
			},
			samples: {}
		}
	}) }, ['orphanRoute'], ['orphanRoute']);
	const result = await aggregate();
	expect(result.projects[0].sessions).toHaveLength(0);
	expect(result.projects[0].stats.uncached).toBe(0);
	expect(result.meta.warnings).toEqual(expect.arrayContaining([
		expect.objectContaining({ code: 'SESSION_ORPHAN_FORK_DISCARDED', sessionId: 'orphanRoute' })
	]));
});

test('invalid event timestamps and token values cannot inject NaN into RPC stats', async () => {
	const now = Date.parse('2026-08-17T10:00:00+08:00');
	const home = fixture({ s1: projection(now) });
	writeLog(home, 's1', [
		{ type: 'session', seq: 0, time: now },
		{ type: 'request/header', seq: 1, time: now + 10, data: { header: { config: { model: 'deepseek-v4-pro' } } } },
		{ type: 'step/start', seq: 2, data: { turn: 0, step: 0 } },
		{ type: 'tool/call', seq: 3, data: { callId: 'call-1' } },
		{ type: 'tool/result', seq: 4, time: now + 500, data: { message: { source: { callId: 'call-1' } } } },
		{ type: 'assistant/message', seq: 5, time: now + 1000, data: { turn: 0, step: 0, usage: { inputTokens: 'bad', outputTokens: -2, cacheReadTokens: 10 }, message: { source: { model: 'deepseek-v4-pro' } } } },
		{ type: 'step/end', seq: 6, time: now + 1200, data: { turn: 0, step: 0 } },
	]);

	const result = await aggregate();
	const session = result.projects[0].sessions[0];
	expect(session.stats).toMatchObject({ turns: 1, steps: 1, llmMs: 0, toolMs: 0, uncached: 0, output: 0, cacheRead: 10 });
	expect(Object.values(session.stats).every(Number.isFinite)).toBe(true);
	TYPERT.invocations[0].result.schema.parse(result);
});

test('fork seed events are excluded from usage totals', async () => {
	const now = Date.parse('2026-08-17T10:00:00+08:00');
	const home = fixture({ child: projection(now) });
	writeLog(home, 'child', [
		{ type: 'session', seq: 0, time: now, origin: 'subagent', parentSession: 'parent', seedLength: 3 },
		{ type: 'assistant/message', seq: 1, time: now + 100, data: { turn: 0, step: 0, usage: { inputTokens: 9999, outputTokens: 999 }, message: { source: { model: 'deepseek-v4-pro' } } } },
		{ type: 'request/header', seq: 3, time: now + 200, data: { header: { config: { model: 'deepseek-v4-flash' } } } },
		{ type: 'assistant/message', seq: 4, time: now + 300, data: { turn: 1, step: 0, usage: { inputTokens: 10, outputTokens: 2 }, message: { source: { model: 'deepseek-v4-flash' } } } },
		{ type: 'step/end', seq: 5, time: now + 400, data: { turn: 1, step: 0 } },
	]);

	const session = (await aggregate()).projects[0].sessions[0];
	expect(session.subagent).toBe(true);
	expect(session.stats).toMatchObject({ uncached: 10, output: 2 });
	expect(session.calls).toBe(1);
});

test('slot usage preserves MiniMax service and 512k context pricing tiers', async () => {
	const now = Date.parse('2026-08-17T10:00:00+08:00');
	const home = fixture({ s1: projection(now) });
	writeLog(home, 's1', [
		{ type: 'session', seq: 0, time: now },
		{ type: 'request/header', seq: 1, time: now + 10, data: { header: { config: { model: 'MiniMax-M3' } } } },
		{ type: 'assistant/message', seq: 2, time: now + 100, data: { turn: 0, step: 0, usage: { inputTokens: 1000, cacheReadTokens: 511000, outputTokens: 10 }, message: { source: { model: 'MiniMax-M3' } } } },
		{ type: 'request/header', seq: 3, time: now + 200, data: { header: { config: { model: 'MiniMax-M3', serviceTier: 'priority' } } } },
		{ type: 'assistant/message', seq: 4, time: now + 300, data: { turn: 1, step: 0, usage: { inputTokens: 1001, cacheReadTokens: 511000, outputTokens: 20 }, message: { source: { model: 'MiniMax-M3' } } } },
	]);

	const session = (await aggregate()).projects[0].sessions[0];
	expect(session.slotUsage).toHaveLength(2);
	expect(session.slotUsage).toEqual(expect.arrayContaining([
		expect.objectContaining({ serviceTier: 'standard', contextOver512k: false, uncached: 1000 }),
		expect.objectContaining({ serviceTier: 'priority', contextOver512k: true, uncached: 1001 }),
	]));
	TYPERT.invocations[0].result.schema.parse(await aggregate());
});

test('host aggregation estimates unknown API routes while keeping provider identity', async () => {
	const now = Date.parse('2026-08-17T10:00:00+08:00');
	const home = fixture({ s1: projection(now) });
	writeLog(home, 's1', [
		{ type: 'session', seq: 0, time: now },
		{ type: 'request/header', seq: 1, time: now + 10, data: { header: { config: { provider: 'deepseek-official', model: 'deepseek-v4-pro' } } } },
		{ type: 'assistant/message', seq: 2, time: now + 100, data: { turn: 0, step: 0, usage: { inputTokens: 1000, outputTokens: 100 }, message: { source: { provider: 'deepseek-official', model: 'deepseek-v4-pro' } } } },
		{ type: 'request/header', seq: 3, time: now + 200, data: { header: { config: { provider: 'nbdeepseek', model: 'deepseek-v4-pro' } } } },
		{ type: 'assistant/message', seq: 4, time: now + 300, data: { turn: 1, step: 0, usage: { inputTokens: 1000, outputTokens: 100 }, message: { source: { provider: 'nbdeepseek', model: 'deepseek-v4-pro' } } } },
		{ type: 'request/header', seq: 5, time: now + 400, data: { header: { config: { provider: 'custom-relay', model: 'deepseek-v4-pro' } } } },
		{ type: 'assistant/message', seq: 6, time: now + 500, data: { turn: 2, step: 0, usage: { inputTokens: 1000, outputTokens: 100 }, message: { source: { provider: 'custom-relay', model: 'deepseek-v4-pro' } } } },
	]);

	const result = await aggregate();
	const session = result.projects[0].sessions[0];
	expect(session.modelUsage).toHaveLength(3);
	expect(session.modelUsage.map((row) => row.providerId).sort()).toEqual(['custom-relay', 'deepseek-official', 'nbdeepseek']);
	expect(session.modelUsage.find((row) => row.providerId === 'custom-relay').cost).toMatchObject({ status: 'estimated', unpricedTokens: 0 });
	expect(session.cost.status).toBe('estimated');
	expect(session.cost.totals).toHaveLength(1);
	expect(session.cost.totals[0].currency).toBe('CNY');
	expect(session.cost.totals[0].amount).toBeCloseTo(0.0351, 10);
	expect(session.cost.totals[0].exactAmount).toBeCloseTo(0.0234, 10);
	expect(session.cost.totals[0].estimatedAmount).toBeCloseTo(0.0117, 10);
	expect(session.cost.unpricedTokens).toBe(0);
	expect(result.projects[0].cost.status).toBe('estimated');
	expect(result.cost.status).toBe('estimated');
	expect(result.meta.schemaVersion).toBe(2);
	TYPERT.invocations.find((invocation) => invocation.method === 'aggregate').result.schema.parse(result);
});

test('mixed priced and unsupported usage keeps only confirmed RMB in primary totals', async () => {
	const now = Date.parse('2026-08-17T12:00:00+08:00');
	const home = fixture({ mixed: projection(now) });
	writeLog(home, 'mixed', [
		{ type: 'session', seq: 0, time: now },
		{ type: 'request/header', seq: 1, time: now + 10, data: { header: { config: { provider: 'deepseek-official', model: 'deepseek-v4-flash' } } } },
		{ type: 'assistant/message', seq: 2, time: now + 100, data: { turn: 0, step: 0, usage: { inputTokens: 1000, outputTokens: 100 }, message: { source: { provider: 'deepseek-official', model: 'deepseek-v4-flash' } } } },
		{ type: 'request/header', seq: 3, time: now + 200, data: { header: { config: { provider: 'deepseek-official', model: 'future-model' } } } },
		{ type: 'assistant/message', seq: 4, time: now + 300, data: { turn: 1, step: 0, usage: { inputTokens: 2000, outputTokens: 200 }, message: { source: { provider: 'deepseek-official', model: 'future-model' } } } },
	]);
	const result = await aggregate();
	const session = result.projects[0].sessions[0];
	expect(session.cost.status).toBe('partial');
	expect(session.cost.totals).toHaveLength(1);
	expect(session.cost.totals[0].currency).toBe('CNY');
	expect(session.cost.totals[0].amount).toBeGreaterThan(0);
	expect(session.cost.unpricedTokens).toBe(2200);
	expect(session.cost.unknownRows).toBe(1);
	expect(result.projects[0].cost).toMatchObject({ status: 'partial', unpricedTokens: 2200, unknownRows: 1 });
	expect(result.cost).toMatchObject({ status: 'partial', unpricedTokens: 2200, unknownRows: 1 });
	TYPERT.invocations.find((invocation) => invocation.method === 'aggregate').result.schema.parse(result);
});

test('a truncated active tail keeps committed frames and reports partial quality', async () => {
	const now = Date.parse('2026-08-17T10:00:00+08:00');
	const home = fixture({ s1: projection(now) });
	writeLog(home, 's1', [
		{ type: 'session', seq: 0, time: now },
		{ type: 'step/end', seq: 1, time: now + 100, data: { turn: 0, step: 0 } },
	], Buffer.from([0x28, 0xb5]));

	const result = await aggregate();
	expect(result.projects[0].sessions[0].quality).toBe('partial');
	expect(result.projects[0].sessions[0].stats.turns).toBe(1);
	expect(result.meta.warnings.some((warning) => warning.code === 'SESSION_LOG_PARTIAL')).toBe(true);
});

test('over-budget legacy logs degrade explicitly while preserving projection totals and other sessions', async () => {
	const now = Date.parse('2026-09-08T10:00:00+08:00');
	const home = fixture({ huge: projection(now, { usage: { uncachedInputTokens: 42 } }), good: projection(now) });
	writePlainLog(home, 'huge', []);
	truncateSync(join(home, 'sessions', 'workspace', 'huge', 'session.jsonl'), LEGACY_LOG_LIMITS.fileBytes + 1);
	writeLog(home, 'good', [{ type: 'assistant/message', seq: 0, time: now,
		data: { turn: 0, step: 0, usage: { inputTokens: 7, outputTokens: 2 }, message: { source: { provider: 'deepseek', model: 'deepseek-v4-flash' } } } }]);
	const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
	try {
		const result = await aggregate();
		const byId = new Map(result.projects[0].sessions.map(row => [row.id, row]));
		expect(result.meta.degraded).toBe(true);
		expect(result.meta.warnings).toEqual(expect.arrayContaining([
			expect.objectContaining({ code: 'SESSION_LOG_BUDGET_EXCEEDED', sessionId: 'huge' })
		]));
		expect(byId.get('huge')).toMatchObject({ quality: 'partial', stats: { uncached: 42 } });
		expect(byId.get('good')).toMatchObject({ quality: 'exact', stats: { uncached: 7, output: 2 } });
		TYPERT.invocations.find((invocation) => invocation.method === 'aggregate').result.schema.parse(result);
	} finally { warn.mockRestore(); }
});

test('over-budget logs fall back to versioned projection totals without a log watermark', async () => {
	const now = Date.parse('2026-09-08T10:00:00+08:00');
	const home = fixture({ huge: versionedProjection(now, 3, { uncachedInputTokens: 42, outputTokens: 5 }) });
	writePlainLog(home, 'huge', []);
	truncateSync(join(home, 'sessions', 'workspace', 'huge', 'session.jsonl'), LEGACY_LOG_LIMITS.fileBytes + 1);
	const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
	try {
		const result = await aggregate();
		const session = result.projects[0].sessions[0];
		expect(session.quality).toBe('partial');
		expect(session.stats).toMatchObject({ uncached: 42, output: 5 });
		expect(result.meta.warnings).toEqual(expect.arrayContaining([
			expect.objectContaining({ code: 'SESSION_LOG_BUDGET_EXCEEDED', sessionId: 'huge' }),
			expect.objectContaining({ code: 'SESSION_USAGE_FALLBACK', sessionId: 'huge' }),
			expect.objectContaining({ code: 'SESSION_CACHE_WATERMARK_UNKNOWN', sessionId: 'huge' })
		]));
		TYPERT.invocations.find((invocation) => invocation.method === 'aggregate').result.schema.parse(result);
	} finally { warn.mockRestore(); }
});

test('over-budget forks retain lifecycle metadata and do not borrow inherited projection usage', async () => {
	const now = Date.parse('2026-09-08T10:00:00+08:00');
	const entry = projection(now, { usage: { uncachedInputTokens: 42, outputTokens: 5 } });
	entry.identity.parentSession = 'parent';
	entry.identity.seedLength = 3;
	const home = fixture({ child: entry });
	writePlainLog(home, 'child', []);
	truncateSync(join(home, 'sessions', 'workspace', 'child', 'session.jsonl'), LEGACY_LOG_LIMITS.fileBytes + 1);
	const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
	try {
		const result = await aggregate();
		const child = result.projects[0].sessions[0];
		expect(child).toMatchObject({ parentSession: 'parent', seedLength: 3, subagent: true, quality: 'partial' });
		expect(child.stats).toMatchObject({ uncached: 0, output: 0 });
		expect(result.meta.warnings).toEqual(expect.arrayContaining([
			expect.objectContaining({ code: 'SESSION_LOG_BUDGET_EXCEEDED', sessionId: 'child' })
		]));
		expect(result.meta.warnings.some((warning) => warning.code === 'SESSION_USAGE_FALLBACK' && warning.sessionId === 'child')).toBe(false);
		TYPERT.invocations.find((invocation) => invocation.method === 'aggregate').result.schema.parse(result);
	} finally { warn.mockRestore(); }
});

test('timeline merges overlapping sessions within one project', async () => {
	const now = Date.parse('2026-08-17T10:00:00+08:00');
	const home = fixture({ a: projection(now), b: projection(now + 120000) });
	writeLog(home, 'a', [
		{ type: 'session', seq: 0, time: now },
		{ type: 'turn/start', seq: 1, time: now, data: { turn: 1 } },
		{ type: 'turn/end', seq: 2, time: now + 300000, data: { turn: 1 } },
	]);
	writeLog(home, 'b', [
		{ type: 'session', seq: 0, time: now + 120000 },
		{ type: 'turn/start', seq: 1, time: now + 120000, data: { turn: 1 } },
		{ type: 'turn/end', seq: 2, time: now + 420000, data: { turn: 1 } },
	]);

	const result = await aggregate();
	expect(result.timeline.days[0].dayTotalMs).toBe(420000);
});

test('malformed storage shapes degrade the snapshot instead of crashing aggregate', async () => {
	const home = fixture({});
	writeFileSync(join(home, 'storages', 'workspace.json'), JSON.stringify({
		tables: { workspaces: { nullEntry: null, badIds: { title: 'Bad', path: '/tmp/bad', sessionIds: {} } } },
		global: { archivedSessionIds: {} },
	}));
	const result = await aggregate();
	expect(result.projects).toEqual([expect.objectContaining({ id: 'badIds', sessionCount: 0 })]);
	expect(result.meta.degraded).toBe(true);
	expect(result.meta.warnings.map((warning) => warning.code)).toEqual(expect.arrayContaining([
		'ARCHIVED_IDS_SHAPE_INVALID', 'WORKSPACE_ENTRY_INVALID', 'SESSION_IDS_SHAPE_INVALID',
	]));
	TYPERT.invocations.find((invocation) => invocation.method === 'aggregate').result.schema.parse(result);
});

test('missing storage tables degrade an otherwise valid JSON snapshot', async () => {
	const home = fixture({});
	writeFileSync(join(home, 'storages', 'workspace.json'), JSON.stringify({}));
	writeFileSync(join(home, 'storages', 'session_projcache.json'), JSON.stringify({}));
	const result = await aggregate();
	expect(result.projects).toEqual([]);
	expect(result.meta).toMatchObject({ degraded: true });
	expect(result.meta.warnings.map((warning) => warning.code)).toEqual(expect.arrayContaining([
		'WORKSPACE_SHAPE_INVALID', 'SESSION_TABLE_SHAPE_INVALID',
	]));
});

test('a session referenced by multiple workspaces is counted exactly once', async () => {
	const now = Date.parse('2026-08-17T10:00:00+08:00');
	const home = fixture({ same: projection(now, { usage: { uncachedInputTokens: 100 } }) });
	writeFileSync(join(home, 'storages', 'workspace.json'), JSON.stringify({
		tables: { workspaces: {
			a: { title: 'A', path: '/tmp/fixture', sessionIds: ['same'] },
			b: { title: 'B', path: '/tmp/other', sessionIds: ['same'] },
		} },
		global: { archivedSessionIds: [] },
	}));
	const result = await aggregate();
	expect(result.projects.map((project) => project.sessionCount)).toEqual([1, 0]);
	expect(result.projects.reduce((sum, project) => sum + project.stats.uncached, 0)).toBe(100);
	expect(result.meta.warnings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'SESSION_MULTIPLE_WORKSPACES', sessionId: 'same' })]));
});

test('empty logs, duplicate fallback seqs, and malformed timestamps report partial quality safely', async () => {
	const now = Date.parse('2026-08-17T10:00:00+08:00');
	const emptyHome = fixture({ empty: projection(now) });
	const emptyDir = join(emptyHome, 'sessions', 'workspace', 'empty');
	mkdirSync(emptyDir, { recursive: true });
	writeFileSync(join(emptyDir, 'session.jsonl.zstd'), Buffer.alloc(0));
	let result = await aggregate();
	expect(result.projects[0].sessions[0].quality).toBe('partial');
	expect(result.meta.warnings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'SESSION_LOG_PARTIAL' })]));

	const malformedHome = fixture({ malformed: projection(now) });
	writeLog(malformedHome, 'malformed', [
		{ type: 'session', seq: 0, time: now },
		{ type: 'request/header', seq: 1, time: now + 10, data: { header: { config: { model: 'deepseek-v4-pro' } } } },
		{ type: 'assistant/message', seq: 2, time: now + 100, data: { usage: { inputTokens: 10, outputTokens: 1 }, message: { source: { model: 'deepseek-v4-pro' } } } },
		{ type: 'assistant/message', seq: 2, time: now + 200, data: { usage: { inputTokens: 20, outputTokens: 2 }, message: { source: { model: 'deepseek-v4-pro' } } } },
		{ type: 'assistant/message', seq: 4, time: -1, data: { usage: { inputTokens: 999, outputTokens: 999 }, message: { source: { model: 'deepseek-v4-pro' } } } },
	]);
	result = await aggregate();
	const session = result.projects[0].sessions[0];
	expect(session).toMatchObject({ quality: 'partial', calls: 2, stats: { uncached: 30, output: 3 } });
	expect(session.slotUsage.every((row) => row.slot >= 0)).toBe(true);
	expect(session.slots.every((row) => row.slot >= 0)).toBe(true);
});

test('fork metadata is applied before inherited events even when the session row is later', async () => {
	const now = Date.parse('2026-08-17T10:00:00+08:00');
	const home = fixture({ child: projection(now) });
	writeLog(home, 'child', [
		{ type: 'assistant/message', seq: 1, time: now + 10, data: { turn: 0, step: 0, usage: { inputTokens: 999, outputTokens: 99 }, message: { source: { model: 'deepseek-v4-pro' } } } },
		{ type: 'session', seq: 0, time: now, origin: 'subagent', parentSession: 'parent', seedLength: 3 },
		{ type: 'request/header', seq: 3, time: now + 20, data: { header: { config: { model: 'deepseek-v4-flash' } } } },
		{ type: 'assistant/message', seq: 4, time: now + 30, data: { turn: 1, step: 0, usage: { inputTokens: 10, outputTokens: 2 }, message: { source: { model: 'deepseek-v4-flash' } } } },
	]);
	const session = (await aggregate()).projects[0].sessions[0];
	expect(session).toMatchObject({ subagent: true, calls: 1, stats: { uncached: 10, output: 2 } });
});

test('a valid fork containing only inherited events is not reported as a malformed empty log', async () => {
	const now = Date.parse('2026-08-17T10:00:00+08:00');
	const home = fixture({ child: projection(now) });
	writeLog(home, 'child', [
		{ type: 'session', seq: 0, time: now, origin: 'subagent', parentSession: 'parent', seedLength: 3 },
		{ type: 'assistant/message', seq: 1, time: now + 10, data: { turn: 0, step: 0, usage: { inputTokens: 999, outputTokens: 99 }, message: { source: { model: 'deepseek-v4-pro' } } } },
	]);
	const result = await aggregate();
	const session = result.projects[0].sessions[0];
	expect(session).toMatchObject({ subagent: true, calls: 0, quality: 'exact', stats: { uncached: 0, output: 0 } });
	expect(result.meta.warnings).not.toEqual(expect.arrayContaining([expect.objectContaining({ code: 'SESSION_LOG_PARTIAL' })]));
});

test('archived orphan forks with inherited-only projection usage are excluded from every aggregate', async () => {
	const orphanAt = Date.parse('2026-08-17T10:00:00+08:00');
	const keptAt = Date.parse('2026-08-18T10:00:00+08:00');
	const home = fixture({
		orphan: projection(orphanAt, {
			usage: { uncachedInputTokens: 4000, outputTokens: 500, cacheReadTokens: 8000 },
			stats: { turns: 20, steps: 30, llmMs: 1000, toolMs: 200 }
		}),
		kept: projection(keptAt),
	}, ['orphan', 'kept'], ['orphan', 'kept']);
	writeLog(home, 'orphan', [
		{ type: 'session', seq: 0, time: orphanAt, origin: 'subagent', parentSession: 'parent', seedLength: 3 },
		{ type: 'assistant/message', seq: 1, time: orphanAt + 100, data: { turn: 0, step: 0, usage: { inputTokens: 9999, outputTokens: 999 }, message: { source: { model: 'deepseek-v4-pro' } } } },
	]);
	writeLog(home, 'kept', [
		{ type: 'session', seq: 0, time: keptAt, origin: 'subagent', parentSession: 'parent', seedLength: 3 },
		{ type: 'assistant/message', seq: 1, time: keptAt + 100, data: { turn: 0, step: 0, usage: { inputTokens: 9999, outputTokens: 999 }, message: { source: { model: 'deepseek-v4-pro' } } } },
		{ type: 'request/header', seq: 3, time: keptAt + 200, data: { header: { config: { provider: 'deepseek-official', model: 'deepseek-v4-pro' } } } },
		{ type: 'assistant/message', seq: 4, time: keptAt + 300, data: { turn: 1, step: 0, usage: { inputTokens: 7, outputTokens: 2 }, message: { source: { model: 'deepseek-v4-pro' } } } },
		{ type: 'step/end', seq: 5, time: keptAt + 400, data: { turn: 1, step: 0 } },
	]);

	const result = await aggregate();
	const project = result.projects.find((candidate) => candidate.id === 'fixture');
	expect(project.sessionCount).toBe(1);
	expect(project.subagentCount).toBe(1);
	expect(project.sessions.map((session) => session.id)).toEqual(['kept']);
	expect(project.stats).toMatchObject({ uncached: 7, output: 2, cacheRead: 0, cacheWrite: 0 });
	expect(project.cost).toMatchObject({ status: 'exact', unpricedTokens: 0, unknownRows: 0 });
	expect(result.cost).toMatchObject({ status: 'exact', unpricedTokens: 0, unknownRows: 0 });
	expect(result.timeline.days.map((day) => day.date)).toEqual(['2026-08-18']);
	expect(result.meta.warnings).toEqual(expect.arrayContaining([
		expect.objectContaining({ code: 'SESSION_ORPHAN_FORK_DISCARDED', sessionId: 'orphan' })
	]));
	TYPERT.invocations.find((invocation) => invocation.method === 'aggregate').result.schema.parse(result);
});

test('special session ids use the official encoded path and cannot escape the sessions directory', async () => {
	const now = Date.parse('2026-08-17T10:00:00+08:00');
	const id = '../../outside';
	const home = fixture({ [id]: projection(now, { usage: { uncachedInputTokens: 5 } }) }, [id]);
	// A legacy raw join would resolve this candidate outside <home>/sessions.
	mkdirSync(join(home, 'outside'), { recursive: true });
	const escaped = zstdCompressSync(Buffer.from(JSON.stringify({ type: 'session', seq: 0, time: now }) + '\n'));
	writeFileSync(join(home, 'outside', 'session.jsonl.zstd'), escaped);
	writeLog(home, id, [
		{ type: 'session', seq: 0, time: now },
		{ type: 'assistant/message', seq: 1, time: now + 10, data: { turn: 0, step: 0, usage: { inputTokens: 9, outputTokens: 2 }, message: { source: { model: 'deepseek-v4-pro' } } } },
	]);
	const result = await aggregate();
	expect(result.projects[0].sessions[0].stats.uncached).toBe(9);
	expect(result.meta.warnings).not.toEqual(expect.arrayContaining([expect.objectContaining({ code: 'SESSION_LOG_MISSING', sessionId: id })]));
});

test('official plain JSONL logs and special encoded session ids are readable', async () => {
	const now = Date.parse('2026-08-17T10:00:00+08:00');
	const id = '会话~42';
	const home = fixture({ [id]: projection(now) });
	writePlainLog(home, id, [
		{ type: 'session', seq: 0, version: 0, time: now },
		{ type: 'assistant/message', seq: 1, time: now + 100, data: { turn: 0, step: 0, usage: { inputTokens: 12, outputTokens: 3 }, message: { source: { model: 'deepseek-v4-flash' } } } },
	]);
	const result = await aggregate();
	const session = result.projects[0].sessions[0];
	expect(session.id).toBe(id);
	expect(session.stats).toMatchObject({ uncached: 12, output: 3 });
	expect(session.quality).toBe('exact');
});

test('seq gaps, future format versions, and bad packed rows are degraded explicitly', async () => {
	const now = Date.parse('2026-08-17T10:00:00+08:00');
	const home = fixture({ gap: projection(now), future: projection(now), packed: projection(now) });
	writeLog(home, 'gap', [
		{ type: 'session', seq: 0, time: now },
		{ type: 'assistant/message', seq: 2, time: now + 100, data: { turn: 0, step: 0, usage: { inputTokens: 10, outputTokens: 1 } } },
	]);
	writeLog(home, 'future', [
		{ type: 'session', seq: 0, version: 99, time: now },
		{ type: 'assistant/message', seq: 1, time: now + 100, data: { turn: 0, step: 0, usage: { inputTokens: 1000, outputTokens: 100 } } },
	]);
	writeLog(home, 'packed', [
		{ type: 'session', seq: 0, time: now },
		{ type: 'text-chunks', seq0: 1, time0: now + 10, data: { turn: 0, step: 0, index: 0, dt: [], texts: ['a', 'b'] } },
	]);
	const result = await aggregate();
	const byId = new Map(result.projects[0].sessions.map((session) => [session.id, session]));
	expect(byId.get('gap').quality).toBe('partial');
	expect(byId.get('future').quality).toBe('partial');
	expect(byId.get('packed').quality).toBe('partial');
	expect(result.meta.warnings).toEqual(expect.arrayContaining([
		expect.objectContaining({ code: 'SESSION_SEQ_GAP', sessionId: 'gap' }),
		expect.objectContaining({ code: 'SESSION_FORMAT_VERSION_UNSUPPORTED', sessionId: 'future' }),
		expect.objectContaining({ code: 'SESSION_LOG_PARTIAL', sessionId: 'packed' }),
	]));
});

test('versioned projection rows are accepted only at the exact log watermark', async () => {
	const now = Date.parse('2026-08-17T10:00:00+08:00');
	const home = fixture({ stale: versionedProjection(now, 1), ahead: versionedProjection(now, 9) });
	writeLog(home, 'stale', [
		{ type: 'session', seq: 0, time: now },
		{ type: 'assistant/message', seq: 1, time: now + 100, data: { turn: 0, step: 0, usage: { inputTokens: 7, outputTokens: 2 } } },
		{ type: 'step/end', seq: 2, time: now + 200, data: { turn: 0, step: 0 } },
	]);
	writeLog(home, 'ahead', [
		{ type: 'session', seq: 0, time: now },
		{ type: 'assistant/message', seq: 1, time: now + 100, data: { turn: 0, step: 0, usage: { inputTokens: 5, outputTokens: 1 } } },
	]);
	const result = await aggregate();
	const warningCodes = result.meta.warnings.map((warning) => warning.code);
	expect(warningCodes).toContain('SESSION_CACHE_STALE');
	expect(warningCodes).toContain('SESSION_CACHE_AHEAD_OF_LOG');
	expect(result.projects[0].sessions.find((session) => session.id === 'stale').stats.uncached).toBe(7);
});

test('projection cache rejects a fork row from a different session lifecycle', async () => {
	const now = Date.parse('2026-08-17T10:00:00+08:00');
	const entry = projection(now);
	entry.identity.parentSession = 'old-parent';
	entry.identity.seedLength = 3;
	fixture({ child: entry });
	const home = process.env.DSH_HOME;
	writeLog(home, 'child', [
		{ type: 'session', seq: 0, time: now, parentSession: 'new-parent', seedLength: 4 },
		{ type: 'assistant/message', seq: 4, time: now + 100, data: { turn: 0, step: 0, usage: { inputTokens: 7, outputTokens: 2 }, message: { source: { model: 'deepseek-v4-flash' } } } },
	]);
	const result = await aggregate();
	const warning = result.meta.warnings.find((item) => item.code === 'SESSION_CACHE_LIFECYCLE_MISMATCH');
	expect(warning).toMatchObject({ sessionId: 'child' });
	expect(result.projects[0].sessions[0].stats).toMatchObject({ uncached: 7, output: 2 });
});

test('archived sessions without logs and cache-only tokens stay out of primary totals', async () => {
	const now = Date.parse('2026-08-17T10:00:00+08:00');
	fixture({ deleted: projection(now, { usage: { uncachedInputTokens: 1000, outputTokens: 100 } }) }, ['deleted'], ['deleted']);
	const result = await aggregate();
	expect(result.projects[0].sessions).toHaveLength(0);
	expect(result.projects[0].stats.uncached).toBe(0);
	expect(result.meta.warnings).toEqual(expect.arrayContaining([
		expect.objectContaining({ code: 'SESSION_ORPHAN_FORK_DISCARDED', sessionId: 'deleted' }),
	]));
});

test('primary model weighting includes cache-write tokens', async () => {
	const now = Date.parse('2026-08-17T10:00:00+08:00');
	const home = fixture({ s1: projection(now) });
	writeLog(home, 's1', [
		{ type: 'session', seq: 0, time: now },
		{ type: 'request/header', seq: 1, time: now + 10, data: { header: { config: { model: 'deepseek-v4-pro' } } } },
		{ type: 'assistant/message', seq: 2, time: now + 20, data: { turn: 0, step: 0, usage: { inputTokens: 2 }, message: { source: { model: 'deepseek-v4-pro' } } } },
		{ type: 'request/header', seq: 3, time: now + 30, data: { header: { config: { model: 'deepseek-v4-flash' } } } },
		{ type: 'assistant/message', seq: 4, time: now + 40, data: { turn: 1, step: 0, usage: { cacheWriteTokens: 100 }, message: { source: { model: 'deepseek-v4-flash' } } } },
	]);
	expect((await aggregate()).projects[0].sessions[0].model).toBe('deepseek-v4-flash');
});

test('host and remote RPC contracts require the same aggregate fields and force parameter', async () => {
	fixture({});
	const result = await aggregate();
	const hostAggregate = TYPERT.invocations.find((invocation) => invocation.method === 'aggregate');
	const remoteAggregate = TYPERT_REMOTE.descriptors.find((descriptor) => descriptor.method === 'aggregate');
	expect(hostAggregate.result.schema.parse(result)).toEqual(result);
	expect(remoteAggregate.result.schema.parse(result)).toEqual(result);
	const withoutSlotMinutes = { ...result, timeline: { days: result.timeline.days } };
	expect(() => hostAggregate.result.schema.parse(withoutSlotMinutes)).toThrow();
	expect(() => remoteAggregate.result.schema.parse(withoutSlotMinutes)).toThrow();

	const hostAccount = TYPERT.invocations.find((invocation) => invocation.method === 'account');
	const remoteAccount = TYPERT_REMOTE.descriptors.find((descriptor) => descriptor.method === 'account');
	expect(hostAccount.parameters).toHaveLength(1);
	expect(remoteAccount.parameters).toHaveLength(1);
	expect(hostAccount.parameters[0].codec.schema.parse(true)).toBe(true);
	expect(remoteAccount.parameters[0].codec.schema.parse(undefined)).toBeUndefined();
});

test('legacy balance accepts an exhausted account and bounds streamed responses', async () => {
	const result = await fetchDeepSeekBalance(credentials(), async () => balanceResponse([{ currency: 'CNY', total_balance: '0' }], false));
	expect(result.accounts[0]).toMatchObject({ status: 'ok', total: 0 });
	let cancelled = false;
	await expect(fetchDeepSeekBalance(credentials(), async (_url, init) => {
		expect(init.redirect).toBe('error');
		return new Response(new ReadableStream({
			pull(controller) { controller.enqueue(new Uint8Array(1024 * 1024 + 1)); },
			cancel() { cancelled = true; },
		}));
	})).rejects.toMatchObject({ code: 'invalid-response' });
	expect(cancelled).toBe(true);
});

test.each(['query', 'live'])('inherited-only fork ignores official token totals through %s', async (mode) => {
	const now = Date.parse('2026-09-17T02:00:00Z');
	fixture({ child: projection(now) });
	const header = { id: 'child', version: 2, createdAt: now, cwd: '/tmp/fixture', parentSession: 'parent', isSeeded: true, origin: 'subagent' };
	const events = [
		{ type: 'assistant/message', seq: 0, time: now, data: { turn: 0, step: 0, usage: { inputTokens: 9999, outputTokens: 1000 }, message: { source: { kind: 'model', provider: 'deepseek', model: 'deepseek-v4-flash' } } } },
		{ type: 'session/end-seed', seq: 1, time: now + 1, data: { inherited: true } },
	];
	const ctx = { sessionProjectionCache: { coldSnapshot(meta, count, log) { return { values: { tokenUsage: { uncachedInputTokens: 9999, outputTokens: 1000 }, sessionListMetadata: { blank: false } } }; } } };
	if (mode === 'query') ctx.sessionQuery = { readSession: async () => ({ session: header, inheritedEventCount: 1, events }) };
	else ctx.sessions = { get: () => ({ header, inheritedEventCount: 1, snapshotEvents: () => events }) };
	const result = await StatsService.prototype.aggregate.call({ ctx });
	const session = result.projects[0].sessions[0];
	expect(session).toMatchObject({ calls: 0, quality: 'exact', stats: { uncached: 0, output: 0 } });
	expect(session.slotUsage).toEqual([]);
	expect(result.meta.warnings.some(row => row.code === 'SESSION_USAGE_FALLBACK')).toBe(false);
});

test('revision cache reuses official reads and invalidates replacements, failures and live promotion', async () => {
	const now = Date.parse('2026-09-17T02:00:00Z');
	fixture({ cached: projection(now) });
	let revision = 'a', input = 10, failStat = false, live;
	const header = { id: 'cached', version: 3, createdAt: now, cwd: '/tmp/fixture', isSeeded: false };
	const events = () => [{ type: 'assistant/message', seq: 0, time: now, data: { turn: 0, step: 0, usage: { inputTokens: input, outputTokens: 2 }, message: { source: { provider: 'deepseek', model: 'deepseek-v4-flash' } } } }];
	const readSession = vi.fn(async () => ({ header, inheritedEventCount: 0, events: events() }));
	const owner = { ctx: {
		sessions: { get: () => live },
		sessionQuery: { readSession },
		sessionPersistence: { stat: async () => { if (failStat) throw new Error('fixture stat failed'); return { header, revision }; } },
	} };
	const read = () => StatsService.prototype.aggregate.call(owner);
	const first = await read();
	expect(readSession).toHaveBeenCalledTimes(1);
	first.projects[0].sessions[0].slotUsage[0].uncached = 999;
	const second = await read();
	expect(readSession).toHaveBeenCalledTimes(1);
	expect(second.projects[0].sessions[0].stats.uncached).toBe(10);
	revision = 'replacement-with-same-sequence'; input = 20;
	expect((await read()).projects[0].sessions[0].stats.uncached).toBe(20);
	expect(readSession).toHaveBeenCalledTimes(2);
	failStat = true; input = 30;
	const failedRevision = await read();
	expect(readSession).toHaveBeenCalledTimes(3);
	expect(failedRevision.projects[0].sessions[0].stats.uncached).toBe(30);
	expect(failedRevision.meta.warnings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'OFFICIAL_REVISION_FAILED' })]));
	failStat = false;
	await read();
	live = { header, inheritedEventCount: 0, snapshotEvents: events };
	input = 40;
	expect((await read()).projects[0].sessions[0].stats.uncached).toBe(40);
	expect(readSession).toHaveBeenCalledTimes(4);
});

function officialScanOwner(count) {
	const now = Date.parse('2026-09-17T02:00:00Z');
	const ids = Array.from({ length: count }, (_, index) => 'scan' + index);
	fixture(Object.fromEntries(ids.map((id) => [id, projection(now)])));
	const headerOf = (id) => ({ id, version: 3, createdAt: now, cwd: '/tmp/fixture', isSeeded: false });
	const readSession = vi.fn(async (id) => ({ header: headerOf(id), inheritedEventCount: 0, events: [{ type: 'assistant/message', seq: 0, time: now, data: { turn: 0, step: 0, usage: { inputTokens: 10, outputTokens: 2 }, message: { source: { provider: 'deepseek', model: 'deepseek-v4-flash' } } } }] }));
	// Without a live-session registry a query service may serve logs this
	// context cannot version, so the revision cache stays off.
	const owner = { ctx: {
		sessions: { get: () => undefined },
		sessionQuery: { readSession },
		sessionPersistence: { stat: async (id) => ({ header: headerOf(id), revision: 'r1' }) },
	} };
	return { readSession, read: () => StatsService.prototype.aggregate.call(owner) };
}

test('official reads stay cached for a working set larger than the old 128-entry cap', async () => {
	const { readSession, read } = officialScanOwner(150);
	const first = await read();
	expect(first.projects[0].sessions).toHaveLength(150);
	expect(readSession).toHaveBeenCalledTimes(150);
	await read();
	expect(readSession).toHaveBeenCalledTimes(150);
});

test('an official working set over the cache budget keeps a stable cached subset', async () => {
	const originalEntries = OFFICIAL_READ_LIMITS.entries;
	OFFICIAL_READ_LIMITS.entries = 50;
	try {
		const { readSession, read } = officialScanOwner(150);
		await read();
		expect(readSession).toHaveBeenCalledTimes(150);
		// A plain LRU would re-read all 150 sessions on every refresh.
		await read();
		expect(readSession).toHaveBeenCalledTimes(250);
		await read();
		expect(readSession).toHaveBeenCalledTimes(350);
	} finally { OFFICIAL_READ_LIMITS.entries = originalEntries; }
});

test('a revision changed during the official read is never cached', async () => {
	const now = Date.parse('2026-09-17T02:00:00Z');
	fixture({ cached: projection(now) });
	let revision = 0;
	const header = { id: 'cached', version: 3, createdAt: now, cwd: '/tmp/fixture' };
	const load = vi.fn(async () => { revision++; return { header, events: [] }; });
	const owner = { ctx: { sessionPersistence: { stat: async () => ({ header, revision: String(revision) }), load } } };
	await StatsService.prototype.aggregate.call(owner);
	await StatsService.prototype.aggregate.call(owner);
	expect(load).toHaveBeenCalledTimes(2);
});

test('incremental wire views match cold checkpoints across replacement, retry and route changes', () => {
	const definition = captureRouteProjection();
	const header = { id: 'view-cache', version: 3, createdAt: 1000 };
	let state = definition.init(header, 0);
	const snapshots = [];
	for (let i = 0; i < 80; i++) {
		const event = { type: 'assistant/message', seq: i, time: 1800000 * (i % 3 + 1), data: {
			turn: Math.floor(i / 3), step: 0,
			message: { source: { provider: i % 2 ? 'minimax' : 'deepseek', model: i % 2 ? 'MiniMax-M3' : 'deepseek-v4-flash' } },
			usage: { inputTokens: i % 4 ? 300000 : 600000, outputTokens: i + 1 },
		} };
		state = definition.apply(state, event);
		const view = definition.wire.viewSchema.parse(definition.wire.view(state));
		const cold = definition.stateSchema.parse(JSON.parse(JSON.stringify(state)));
		expect(definition.wire.view(cold)).toEqual(view);
		if (i % 9 === 0) snapshots.push([view, JSON.stringify(view)]);
		if (i % 7 === 0) state = definition.apply(state, { type: 'llm/retry-started', data: event.data });
	}
	for (const [view, json] of snapshots) {
		expect(JSON.stringify(view)).toBe(json);
		expect(() => { view.routes[0].uncached = 123; }).toThrow(TypeError);
	}
	const malformed = JSON.parse(JSON.stringify(state));
	malformed.routeTree = { invalid: {} };
	expect(() => definition.stateSchema.parse(malformed)).toThrow();
});

test('accepts session_projcache domain version 7 and tokenUsage row version 2', async () => {
	const home = mkdtempSync(join(tmpdir(), 'dsh-stats-test-'));
	createdHomes.push(home);
	mkdirSync(join(home, 'storages'), { recursive: true });
	writeFileSync(join(home, 'storages', 'workspace.json'), JSON.stringify({
		tables: { workspaces: { fixture: { title: 'Fixture', path: '/tmp/fixture', sessionIds: ['s1'] } } },
		global: { archivedSessionIds: [] },
	}));
	writeFileSync(join(home, 'storages', 'session_projcache.json'), JSON.stringify({
		unit: { version: 7 },
		tables: {
			sessions: {
				s1: {
					identity: { id: 's1', createdAt: 1000, cwd: '/tmp/fixture' },
					rows: {
						tokenUsage: { ver: 2, seq: 1, val: { totals: { uncachedInputTokens: 100, outputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0 } } },
						sessionStats: { ver: 1, seq: 1, val: { turns: 1, steps: 1, llmMs: 100, toolMs: 50, ttftMs: 20, ttftSteps: 1, decodeMs: 80, decodeTokens: 200 } }
					}
				}
			}
		}
	}));
	writeLog(home, 's1', [
		{ type: 'session', seq: 0, time: 1000, data: { id: 's1', createdAt: 1000, cwd: '/tmp/fixture' } },
		{ type: 'assistant/message', seq: 1, time: 2000, data: { turn: 0, step: 0, usage: { inputTokens: 100, outputTokens: 200 }, message: { source: { provider: 'deepseek', model: 'deepseek-chat' } } } }
	]);
	process.env.DSH_HOME = home;
	const result = await aggregate();
	expect(result.meta.warnings.some(w => w.code === 'SESSION_CACHE_DOMAIN_VERSION_UNSUPPORTED')).toBe(false);
	expect(result.meta.warnings.some(w => w.code === 'SESSION_CACHE_ROW_VERSION_UNSUPPORTED')).toBe(false);
	expect(result.projects[0].sessions[0].stats.uncached).toBe(100);
	expect(result.projects[0].sessions[0].stats.llmMs).toBe(100);
});

test('reads per-record session_projcache directory when single file is absent', async () => {
	const home = mkdtempSync(join(tmpdir(), 'dsh-stats-test-'));
	createdHomes.push(home);
	mkdirSync(join(home, 'storages', 'session_projcache', 'sessions'), { recursive: true });
	writeFileSync(join(home, 'storages', 'workspace.json'), JSON.stringify({
		tables: { workspaces: { fixture: { title: 'Fixture', path: '/tmp/fixture', sessionIds: ['s-per-record'] } } },
		global: { archivedSessionIds: [] },
	}));
	writeFileSync(join(home, 'storages', 'session_projcache', 'sessions', 's-per-record.json'), JSON.stringify({
		version: 7,
		record: {
			identity: { id: 's-per-record', createdAt: 5000, cwd: '/tmp/fixture' },
			rows: {
				tokenUsage: { ver: 2, seq: 1, val: { totals: { uncachedInputTokens: 500, outputTokens: 600, cacheReadTokens: 50, cacheWriteTokens: 0 } } },
				sessionStats: { ver: 1, seq: 1, val: { turns: 2, steps: 2, llmMs: 300, toolMs: 100, ttftMs: 50, ttftSteps: 2, decodeMs: 250, decodeTokens: 600 } }
			}
		}
	}));
	writeLog(home, 's-per-record', [
		{ type: 'session', seq: 0, time: 5000, data: { id: 's-per-record', createdAt: 5000, cwd: '/tmp/fixture' } },
		{ type: 'assistant/message', seq: 1, time: 6000, data: { turn: 0, step: 0, usage: { inputTokens: 500, outputTokens: 600 }, message: { source: { provider: 'deepseek', model: 'deepseek-chat' } } } }
	]);
	process.env.DSH_HOME = home;
	const result = await aggregate();
	expect(result.meta.warnings.some(w => w.code === 'SESSION_CACHE_READ_FAILED')).toBe(false);
	expect(result.projects[0].sessions[0].stats.uncached).toBe(500);
	expect(result.projects[0].sessions[0].stats.llmMs).toBe(300);
});

test('rc6-style coldSnapshot(id, signal) receives the session id, not a header object', async () => {
	const now = Date.parse('2026-09-08T10:00:00+08:00');
	fixture({ cold: projection(now) });
	const calls = [];
	const values = {
		sessionStats: { turns: 2, steps: 3, llmMs: 20, toolMs: 4, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 },
		tokenUsage: { totals: { uncachedInputTokens: 9, outputTokens: 2, cacheReadTokens: 6, cacheWriteTokens: 0 } },
	};
	const ctx = {
		workspaceRegistry: { list: () => [{ id: 'fixture', title: 'Fixture', path: '/tmp/fixture', sessionIds: ['cold'] }] },
		sessionQuery: { readSession: async () => { throw new Error('the log should not be read'); } },
		sessionProjectionCache: {
			coldSnapshot: async function (id, signal) {
				calls.push([id, signal]);
				return { asOfSeq: 1, values };
			},
		},
	};
	const result = await StatsService.prototype.aggregate.call({ ctx });
	expect(calls).toHaveLength(1);
	expect(calls[0][0]).toBe('cold');
	expect(calls[0][1]).toBeUndefined();
	expect(result.meta.warnings.some((warning) => /FAILED/.test(warning.code))).toBe(false);
	expect(result.projects[0].sessions[0].stats).toMatchObject({ turns: 2, steps: 3, uncached: 9, output: 2, cacheRead: 6 });
});

test('malformed statsRoute is ignored without failing projection values', () => {
	const warnings = [];
	const info = infoFromProjectionValues({
		statsRoute: { routeTree: { bad: {} }, current: { providerId: 'openai', model: null, accountType: 'api', serviceTier: 'standard' } },
		sessionStats: { turns: 2, steps: 3, llmMs: 0, toolMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 },
	}, { identity: { createdAt: 1, cwd: '/tmp/fixture' } }, warnings, 'bad-route');
	expect(info.usages).toEqual([]);
	expect(info.stats).toMatchObject({ turns: 2, steps: 3 });
	expect(warnings).toEqual(expect.arrayContaining([
		expect.objectContaining({ code: 'SESSION_CACHE_ROUTE_INVALID', sessionId: 'bad-route' }),
	]));
});

test('route projection ignores a negative seedLength instead of poisoning the view', () => {
	const definition = captureRouteProjection();
	const state = definition.apply(definition.init(), { type: 'session', seq: 0, time: 1, parentSession: 'parent', seedLength: -5 });
	expect(definition.view(state).seedLength).toBeNull();
});


test('versioned statsRoute v1 cache is normalized instead of rejected', async () => {
	const now = Date.parse('2026-08-17T12:30:00+08:00');
	const entry = versionedProjection(now, 1, { uncachedInputTokens: 100, outputTokens: 10 });
	entry.rows.statsRoute = { ver: 1, seq: 1, val: {
		origin: null, parentSession: null, seedLength: null,
		current: { providerId: 'openai', model: 'gpt-5.6-sol', accountType: 'api', serviceTier: 'standard' },
		routes: { r: { providerId: 'openai', model: 'gpt-5.6-sol', accountType: 'api', serviceTier: 'standard',
			slot: Math.floor(now / (30 * 60 * 1000)), time: now + 100, uncached: 100, output: 10, cacheRead: 0, cacheWrite: 0, reasoning: 0 } },
		samples: {}
	} };
	const home = fixture({ legacyRoute: entry });
	writeLog(home, 'legacyRoute', [
		{ type: 'session', seq: 0, time: now },
		{ type: 'assistant/message', seq: 1, time: now + 100, data: { turn: 0, step: 0, usage: { inputTokens: 100, outputTokens: 10 }, message: { source: { provider: 'openai', model: 'gpt-5.6-sol' } } } }
	]);
	const result = await aggregate();
	const session = result.projects[0].sessions[0];
	expect(result.meta.warnings.some(w => w.code === 'SESSION_CACHE_ROW_VERSION_UNSUPPORTED')).toBe(false);
	expect(session.model).toBe('gpt-5.6-sol');
	expect(session.stats).toMatchObject({ uncached: 100, output: 10 });
});

test('cache row warnings are grouped per session', async () => {
	const now = Date.parse('2026-08-17T12:45:00+08:00');
	const entry = versionedProjection(now, 0, { uncachedInputTokens: 10, outputTokens: 1 });
	for (let index = 0; index < 12; index++) entry.rows['extra' + index] = { ver: 1, seq: 0, val: {} };
	const home = fixture({ groupedStale: entry });
	writeLog(home, 'groupedStale', [
		{ type: 'session', seq: 0, time: now },
		{ type: 'assistant/message', seq: 1, time: now + 100, data: { turn: 0, step: 0, usage: { inputTokens: 10, outputTokens: 1 } } }
	]);
	const result = await aggregate();
	const stale = result.meta.warnings.filter(w => w.code === 'SESSION_CACHE_STALE');
	expect(stale).toHaveLength(1);
	expect(stale[0].message).toContain('occurrences');
	expect(result.meta.warnings.some(w => w.code === 'WARNINGS_TRUNCATED')).toBe(false);
	expect(result.meta.degraded).toBe(false);
});

test('legacy descriptor v2 host errors fall back to the legacy log', async () => {
	const now = Date.parse('2026-08-17T13:00:00+08:00');
	const home = fixture({ legacyDescriptor: versionedProjection(now, 1) });
	writeLog(home, 'legacyDescriptor', [
		{ type: 'session', seq: 0, time: now },
		{ type: 'assistant/message', seq: 1, time: now + 100, data: { turn: 0, step: 0, usage: { inputTokens: 7, outputTokens: 2 }, message: { source: { model: 'deepseek-v4-flash' } } } }
	]);
	const result = await StatsService.prototype.aggregate.call({ ctx: {
		workspaceRegistry: { list: () => [{ id: 'fixture', title: 'Fixture', path: '/tmp/fixture', sessionIds: ['legacyDescriptor'] }] },
		sessionQuery: { readSession: async () => { throw new Error('failed to read stored session: subagent/descriptor 6 uses unsupported descriptor version 2; source v0 artifact remains unchanged'); } }
	} });
	const session = result.projects[0].sessions[0];
	expect(session.stats).toMatchObject({ uncached: 7, output: 2 });
	expect(result.meta.warnings.map(w => w.code)).not.toContain('OFFICIAL_PERSISTENCE_FAILED');
	expect(result.meta.warnings.map(w => w.code)).toContain('OFFICIAL_LEGACY_DESCRIPTOR');
	expect(result.meta.degraded).toBe(false);
});

test('lifecycle-only sessions do not create timeline activity', async () => {
	const now = Date.parse('2026-10-16T15:11:37+08:00');
	const home = fixture({ lifecycle: projection(now) });
	writeLog(home, 'lifecycle', [
		{ type: 'session', seq: 0, time: now },
		{ type: 'permission/preset', seq: 1, time: now + 100, data: { preset: 'workspace-write' } },
		{ type: 'sandbox/mode', seq: 2, time: now + 200, data: { mode: 'workspace-write' } },
		{ type: 'approval/policy', seq: 3, time: now + 300, data: { policy: 'ask' } },
		{ type: 'request/header', seq: 4, time: now + 400, data: { header: { config: { model: 'deepseek-v4-pro' } } } },
		{ type: 'model/selection', seq: 5, time: now + 500, data: { provider: 'deepseek', model: 'deepseek-v4-pro' } },
		{ type: 'workspace/changes', seq: 6, time: now + 600, data: { turn: 1 } },
		{ type: 'session/end-seed', seq: 7, time: now + 600000, data: {} },
	]);
	const info = await sessionInfo(home, 'lifecycle');
	expect(info.times).toHaveLength(8);
	expect(info.activityTimes).toEqual([]);
	const result = await aggregate();
	expect(result.timeline.days).toEqual([]);
	expect(result.projects[0].sessions[0].slots).toEqual([]);
});

test('tool-only sessions still create timeline activity', async () => {
	const now = Date.parse('2026-08-17T10:00:00+08:00');
	const home = fixture({ tools: projection(now) });
	writeLog(home, 'tools', [
		{ type: 'session', seq: 0, time: now },
		{ type: 'turn/start', seq: 1, time: now + 1000, data: { turn: 1 } },
		{ type: 'step/start', seq: 2, time: now + 2000, data: { turn: 1, step: 1 } },
		{ type: 'tool/call', seq: 3, time: now + 3000, data: { turn: 1, step: 1, callId: 'call-1', name: 'bash', arguments: '{}' } },
		{ type: 'tool/result', seq: 4, time: now + 65000, data: { turn: 1, step: 1, message: { source: { callId: 'call-1' } } } },
		{ type: 'step/end', seq: 5, time: now + 66000, data: { turn: 1, step: 1 } },
		{ type: 'turn/end', seq: 6, time: now + 67000, data: { turn: 1 } },
	]);
	const info = await sessionInfo(home, 'tools');
	expect(info.activityTimes.length).toBeGreaterThan(0);
	const result = await aggregate();
	expect(result.timeline.days).toHaveLength(1);
	expect(result.timeline.days[0].dayTotalMs).toBeGreaterThan(0);
	expect(result.projects[0].sessions[0].slots.length).toBeGreaterThan(0);
});

test('prefers the larger legacy log over a compacted versioned log', async () => {
	const home = mkdtempSync(join(tmpdir(), 'dsh-stats-dual-log-'));
	createdHomes.push(home);
	const dir = join(home, 'sessions', 'workspace', encodeSessionId('dual-log'));
	mkdirSync(dir, { recursive: true });
	const full = [
		{ type: 'session', seq: 0, time: 1000 },
		{ type: 'assistant/message', seq: 1, time: 1100, data: { turn: 0, step: 0, usage: { inputTokens: 10, outputTokens: 2 } } },
		{ type: 'step/end', seq: 2, time: 1200, data: { turn: 0, step: 0 } }
	];
	const small = [{ type: 'session', seq: 0, time: 1000 }];
	writeFileSync(join(dir, 'session.jsonl.zstd'), zstdCompressSync(Buffer.from(full.map(JSON.stringify).join('\n') + '\n')));
	writeFileSync(join(dir, 'session.v3.jsonl.zstd'), zstdCompressSync(Buffer.from(small.map(JSON.stringify).join('\n') + '\n')));
	const info = await sessionInfo(home, 'dual-log');
	expect(info.lastSeq).toBe(2);
});

test('warning details are capped while degradation is preserved', async () => {
	const home = mkdtempSync(join(tmpdir(), 'dsh-stats-warnings-'));
	createdHomes.push(home);
	mkdirSync(join(home, 'storages'), { recursive: true });
	const workspaces = {};
	for (let index = 0; index < 205; index++) workspaces['w' + index] = { title: 42, path: '/tmp/w' + index, sessionIds: [] };
	writeFileSync(join(home, 'storages', 'workspace.json'), JSON.stringify({ tables: { workspaces }, global: { archivedSessionIds: [] } }));
	writeFileSync(join(home, 'storages', 'session_projcache.json'), JSON.stringify({ tables: { sessions: {} } }));
	process.env.DSH_HOME = home;
	const result = await StatsService.prototype.aggregate.call({ ctx: {} });
	expect(result.meta.warnings).toHaveLength(201);
	expect(result.meta.warnings[200]).toMatchObject({ code: 'WARNINGS_TRUNCATED' });
	expect(result.meta.degraded).toBe(true);
});

test('readJson accepts a UTF-8 BOM and scanZstdFrames skips skippable frames', () => {
	const home = mkdtempSync(join(tmpdir(), 'dsh-stats-json-'));
	createdHomes.push(home);
	const file = join(home, 'bom.json');
	writeFileSync(file, '\uFEFF{"ok":true}');
	expect(readJson(file)).toMatchObject({ ok: true, value: { ok: true } });

	const payload = Buffer.from('{"type":"session"}\n');
	const frame = zstdCompressSync(payload);
	const skip = Buffer.alloc(12);
	skip.writeUInt32LE(0x184D2A50, 0);
	skip.writeUInt32LE(4, 4);
	skip.write('test', 8);
	const scanned = scanZstdFrames(Buffer.concat([skip, frame]));
	expect(scanned.truncated).toBe(false);
	expect(scanned.frames).toHaveLength(1);
	expect(scanned.frames[0].start).toBe(12);
	expect(zstdDecompressSync(Buffer.concat([skip, frame]).subarray(scanned.frames[0].start, scanned.frames[0].end)).toString()).toBe(payload.toString());
});

test('readSessionProjcache reuses an unchanged snapshot briefly', () => {
	const home = mkdtempSync(join(tmpdir(), 'dsh-stats-projcache-'));
	createdHomes.push(home);
	mkdirSync(join(home, 'storages'), { recursive: true });
	writeFileSync(join(home, 'storages', 'session_projcache.json'), JSON.stringify({
		tables: { sessions: { s1: { identity: { id: 's1' }, rows: {} } } },
	}));
	const first = readSessionProjcache(home);
	const second = readSessionProjcache(home);
	expect(second).toBe(first);
	expect(second.value.tables.sessions.s1).toMatchObject({ identity: { id: 's1' } });
});

test('concurrent aggregate calls share one host read', async () => {
	const now = Date.parse('2026-09-08T10:00:00+08:00');
	fixture({ s1: projection(now) });
	let lists = 0;
	const service = {
		ctx: {
			workspaceRegistry: { list: () => [{ id: 'fixture', title: 'Fixture', path: '/tmp/fixture', sessionIds: ['s1'] }] },
			sessionQuery: {
				listSessions: async () => {
					lists++;
					await new Promise((resolve) => setTimeout(resolve, 20));
					return [{ header: { id: 's1', cwd: '/tmp/fixture', createdAt: now } }];
				},
			},
		},
	};
	const [first, second] = await Promise.all([
		StatsService.prototype.aggregate.call(service),
		StatsService.prototype.aggregate.call(service),
	]);
	expect(lists).toBe(1);
	expect(second).toBe(first);
});

test.each(['save', 'rollback'])('an in-flight aggregate retains its price snapshot across %s', async (action) => {
	const now = Date.parse('2026-10-17T12:00:00Z');
	const home = fixture({ s1: projection(now) });
	const header = { id: 's1', cwd: '/tmp/fixture', createdAt: now, version: 3 };
	let release, started;
	const gate = new Promise(resolve => { release = resolve; });
	const entered = new Promise(resolve => { started = resolve; });
	let lists = 0;
	const service = { ctx: {
		workspaceRegistry: { list: () => [{ id: 'fixture', path: '/tmp/fixture', sessionIds: ['s1'] }] },
		sessionQuery: {
			listSessions: async () => { lists++; started(); await gate; return [{ header }]; },
			readSession: async () => ({ header, events: [{ type: 'assistant/message', seq: 0, time: now, data: {
				turn: 0, step: 0, usage: { inputTokens: 1000000 }, message: { source: { provider: 'deepseek', model: 'deepseek-v4-flash' } }
			} }] }),
		}
	} };
	const store = pricingStore(service, home);
	const rule = { id: 'custom/price', providerId: 'deepseek', family: 'deepseek', canonical: 'deepseek-v4-flash', aliases: ['deepseek-v4-flash'],
		currency: 'CNY', sourceUrl: null, retrievedAt: '2026-10-17', confidence: 'estimated', reasoningIncludedInOutput: true,
		rates: { uncached: 100, cacheRead: 0, cacheWrite: 0, output: 0 } };
	let rollbackVersion;
	if (action === 'rollback') {
		const { publicKey, privateKey } = generateKeyPairSync('ed25519');
		store.publicKey = publicKey;
		const catalog = input => ({ ...pricing.BUILTIN, version: pricing.BUILTIN.version + input, rules: [
			{ ...rule, sourceUrl: 'https://example.com/prices', rates: { ...rule.rates, uncached: input } }
		] });
		const envelope = value => { const payload = JSON.stringify(value); return { payload, signature: sign(null, Buffer.from(payload), privateKey).toString('base64') }; };
		rollbackVersion = catalog(1).version;
		mkdirSync(store.dir, { recursive: true });
		writeFileSync(join(store.dir, 'catalog-' + rollbackVersion + '.json'), JSON.stringify(envelope(catalog(1))));
		store.fetch = async () => new Response(JSON.stringify(envelope(catalog(2))));
		expect((await store.refresh({ force: true })).error).toBeNull();
	}
	const before = store.status();
	const first = StatsService.prototype.aggregate.call(service);
	await entered;
	const duplicate = StatsService.prototype.aggregate.call(service);
	if (action === 'save') store.save({ revision: before.revision, autoUpdate: false, overrides: [rule] });
	else store.rollback(rollbackVersion, before.revision);
	const after = store.status();
	const changed = StatsService.prototype.aggregate.call(service);
	release();
	const [oldResult, sameResult, newResult] = await Promise.all([first, duplicate, changed]);
	expect(sameResult).toBe(oldResult);
	expect(newResult).not.toBe(oldResult);
	expect(lists).toBe(2);
	expect(oldResult.meta).toMatchObject({ pricingFingerprint: before.fingerprint, pricingVersion: before.version });
	expect(newResult.meta).toMatchObject({ pricingFingerprint: after.fingerprint, pricingVersion: after.version });
	expect(newResult.cost.totals[0].amount).toBe(action === 'save' ? 100 : 1);
	expect(oldResult.cost.totals[0].amount).not.toBe(newResult.cost.totals[0].amount);
	expect((await StatsService.prototype.aggregate.call(service)).cost).toEqual(newResult.cost);
});

test('unpriced usage during startup waits for the first-check gate', async () => {
	const home = mkdtempSync(join(tmpdir(), 'dsh-stats-test-'));
	createdHomes.push(home);
	process.env.DSH_HOME = home;
	const now = Date.parse('2026-10-27T12:00:00Z');
	const header = { id: 's1', cwd: '/tmp/fixture', createdAt: now, version: 3 };
	const service = {
		_pricingAuto: true,
		_pricingAutoAt: Date.now() + 20000,
		ctx: {
			workspaceRegistry: { list: () => [{ id: 'fixture', path: '/tmp/fixture', sessionIds: ['s1'] }] },
			sessionQuery: {
				listSessions: async () => [{ header }],
				readSession: async () => ({ header, events: [{ type: 'assistant/message', seq: 0, time: now, data: {
					turn: 0, step: 0, usage: { inputTokens: 1000000 }, message: { source: { provider: 'openai', model: 'gpt-9-unknown' } }
				} }] }),
			},
		},
	};
	const store = pricingStore(service, home);
	store.retryDelays = { auto: [], manual: [] };
	const fetchSpy = vi.fn(async () => new Response('{}', { status: 500 }));
	store.fetch = fetchSpy;

	const first = await StatsService.prototype.aggregate.call(service);
	expect(first.cost.unpricedTokens).toBeGreaterThan(0);
	await new Promise(resolve => setTimeout(resolve, 20));
	expect(fetchSpy).not.toHaveBeenCalled();

	service._pricingAutoAt = Date.now() - 1;
	await StatsService.prototype.aggregate.call(service);
	await vi.waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1));
});
