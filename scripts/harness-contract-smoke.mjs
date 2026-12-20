import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Point at an isolated npm installation of one Harness version.
const harnessRoot = process.env.DSH_HARNESS_ROOT;
assert(harnessRoot, 'DSH_HARNESS_ROOT must name an isolated Harness installation');
const requireHarness = createRequire(join(resolve(harnessRoot), 'package.json'));
const upstream = name => import(requireHarness.resolve('@deepseek-ai/' + name));
// Packages that only exist in some releases resolve to null elsewhere.
const optionalUpstream = async name => {
  try { return await upstream(name); }
  catch (error) { if (error?.code === 'MODULE_NOT_FOUND') return null; throw error; }
};
const version = requireHarness('@deepseek-ai/dsh-session/package.json').version;
// harness-versions.json lists fully verified releases; the scheduled Harness
// watch sets DSH_CONTRACT_ALLOW_UNLISTED=1 to probe new npm dist-tags.
const verified = JSON.parse(readFileSync(new URL('./harness-versions.json', import.meta.url), 'utf8'));
assert(verified.includes(version) || process.env.DSH_CONTRACT_ALLOW_UNLISTED === '1', 'unlisted contract fixture version: ' + version);
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const scratch = mkdtempSync(join(tmpdir(), 'dsh-stats-contract-'));
const previousHome = process.env.DSH_HOME;
process.env.DSH_HOME = join(scratch, 'home');
symlinkSync(join(resolve(harnessRoot), 'node_modules'), join(scratch, 'node_modules'), 'dir');
copyFileSync(join(root, 'lib/index.js'), join(scratch, 'stats.mjs'));
copyFileSync(join(root, 'lib/typert.host.js'), join(scratch, 'typert.mjs'));
const { StatsService } = await import(pathToFileURL(join(scratch, 'stats.mjs')));
const { TYPERT } = await import(pathToFileURL(join(scratch, 'typert.mjs')));
const { Context } = await upstream('cordis');
const sessionModule = await upstream('dsh-session');
// 0.2.3 split dsh-session: dsh-session-store owns ctx.sessions and the Session
// class, dsh-session-data-persisted owns ctx.sessionData over persistence.
const sessionStoreModule = await optionalUpstream('dsh-session-store');
const sessionDataModule = await optionalUpstream('dsh-session-data-persisted');
const ctx = new Context();
const handles = [];
const report = { version, format: sessionModule.SESSION_FORMAT_VERSION, checks: [] };
// Each release's own loader decides whether the host face registers (0.1.7 added codec.create()).
(await upstream('dsh-typert-loader')).validateTypertManifest('@rongyi7/dsh-stats', TYPERT);
report.checks.push('TYPERT manifest accepted by the published typert-loader');

function eventLog(input, turn, seqOffset = 0) {
  const time = Date.parse('2026-09-08T02:00:00Z') + turn * 10_000;
  const usage = { inputTokens: input, outputTokens: 1000 };
  const message = { id: 'assistant-' + turn, role: 'assistant', content: [{ type: 'text', text: 'fixture' }],
    source: { kind: 'model', provider: 'minimax', model: 'MiniMax-M3' } };
  const rows = [
    ['turn/start', { turn }],
    ['user/message', { id: 'user-' + turn, role: 'user', content: [{ type: 'text', text: 'fixture' }], source: { kind: 'user' } }],
    ['step/start', { turn, step: 1 }],
    ['assistant/message', { turn, step: 1, message, ...(report.format >= 2 ? {
      stream: [
        { type: 'text-chunks', time0: time + 250, index: 0, dt: [], texts: ['fixture'] },
        { type: 'chunk', time: time + 290, chunk: { type: 'usage', usage } },
        { type: 'chunk', time: time + 300, chunk: { type: 'finish', reason: { kind: 'stop' } } },
      ],
    } : { usage }) }],
    ['step/end', { turn, step: 1 }],
    ['turn/end', { turn, reason: { kind: 'completed' } }],
  ];
  return rows.map(([type, data], index) => ({ type, data, seq: seqOffset + index, time: time + index * 100,
    ...(['user/message', 'assistant/message'].includes(type) ? { surfaceOp: 'append' } : {}) }));
}

async function persist(header, events, inheritedEventCount = 0) {
  const persistence = ctx.sessionPersistence;
  if (typeof persistence.open === 'function') {
    const writer = await persistence.create(header, { inheritedEventCount });
    handles.push(writer);
    await writer.append(events);
    await writer.flush();
    const reader = await persistence.open(header.id, 'read');
    handles.push(reader);
    return { ...(await reader.read()), meta: reader.header, inheritedEventCount: reader.inheritedEventCount };
  }
  await persistence.create(header, inheritedEventCount);
  await persistence.append(header.id, events);
  return persistence.inspect(header.id);
}

// Published packages changed between Harness releases: some export the plugin
// as `default`, others expose the object with `apply` directly. Accept both
// shapes without weakening the real-module contract.
const pluginOf = async name => {
  const module = await upstream(name);
  return module.default || module;
};
try {
  await ctx.plugin(await pluginOf('dsh-storage'));
  await ctx.plugin(await pluginOf('dsh-storage-json'), { root: join(scratch, 'storage') });
  await ctx.plugin(await pluginOf('dsh-storage-domain'), { backend: 'json' });
  await ctx.plugin((sessionStoreModule || sessionModule).default);
  await ctx.plugin(await pluginOf('dsh-session-projection'));
  await ctx.plugin(await pluginOf('dsh-token-meter'));
  await ctx.plugin(await pluginOf('dsh-session-stats'));
  const sessionRoot = join(process.env.DSH_HOME, 'sessions');
  mkdirSync(sessionRoot, { recursive: true });
  await ctx.plugin(await pluginOf('dsh-session-persistence-jsonl'), { root: sessionRoot, compression: 'none' });
  await ctx.plugin(await pluginOf('dsh-session-projection-cache'), { writeEveryEvents: 100, writeIntervalMs: 60_000 });
  if (sessionDataModule) await ctx.plugin(sessionDataModule.default || sessionDataModule);
  await ctx.plugin(StatsService);

  const inherited = eventLog(9999, 1);
  const marker = { type: 'session/end-seed', seq: inherited.length, time: inherited.at(-1).time + 1, data: { inherited: true } };
  const events = [...inherited, marker, ...eventLog(300000, 2, inherited.length + 1), ...eventLog(300000, 3, inherited.length + 7)];
  const header = { version: report.format, id: 'contract-fork', createdAt: inherited[0].time,
    cwd: join(scratch, 'workspace'), isSeeded: true, parentSession: 'contract-parent', delegationDepth: 1 };
  const observation = await persist(header, events, inherited.length);
  assert.equal(observation.inheritedEventCount, inherited.length);
  assert.deepEqual(observation.events, events);
  report.checks.push('official JSONL write/read through published persistence API');

  const assertForkValues = values => {
    const routes = values.statsRoute.routes;
    assert.equal(routes.reduce((sum, row) => sum + row.uncached, 0), 600000);
    assert.equal(routes.reduce((sum, row) => sum + row.count, 0), 2);
    assert(routes.every(row => row.contextTokens === 300000));
    assert.equal(values.tokenUsage.uncachedInputTokens, 609999);
  };
  // Full projection values of the fork, used again once the cache is written.
  let foldedValues;
  if (typeof ctx.sessionProjections.restore === 'function') {
    const restored = ctx.sessionProjections.restore({}, observation.events, 0, observation.meta, observation.inheritedEventCount);
    assertForkValues(restored.snapshot.values);
    const cached = ctx.sessionProjectionCache.coldSnapshot(observation.meta, observation.inheritedEventCount, observation.events);
    assert.deepEqual(cached.values.statsRoute, restored.snapshot.values.statsRoute);
    const repeated = ctx.sessionProjectionCache.coldSnapshot(observation.meta, observation.inheritedEventCount, observation.events);
    assert.deepEqual(repeated.values.statsRoute, cached.values.statsRoute);
    const checkpoint = JSON.parse(JSON.stringify(restored.checkpoint));
    const suffix = ctx.sessionProjections.restore(checkpoint, [], events.length, observation.meta, observation.inheritedEventCount);
    assert.deepEqual(suffix.snapshot.values.statsRoute, restored.snapshot.values.statsRoute);
    report.checks.push('real projection init/restore/checkpoint/coldSnapshot with fork exclusion');
  } else {
    // 0.3.0 removed restore/checkpoint/coldSnapshot. Projection state lives in
    // sessionData state cells: a read open folds them over the stored log, and
    // getProjections reads one consistent cut of that data.
    const data = await ctx.sessionData.open(header.id, { mode: 'read' });
    handles.push(data);
    const cut = ctx.sessionProjections.getProjections(data);
    assert.equal(cut.error, undefined);
    assert.equal(cut.asOfSeq, events.length - 1);
    assertForkValues(cut.values);
    assert.deepEqual(ctx.sessionProjections.getProjections(data).values.statsRoute, cut.values.statsRoute);
    // Nothing has checkpointed the fork yet, so the zero-I/O read serves nothing.
    assert.equal(ctx.sessionProjections.getProjectionsFromCache(observation.meta), undefined);
    foldedValues = cut.values;
    report.checks.push('real projection getProjections over a sessionData read open with fork exclusion');
  }
  // 0.2.2 session list rows carry only summary keys; the per-call route rows
  // must stay out of them while full snapshots above still include them.
  if (typeof ctx.sessionProjections.summaryKeys === 'function') {
    const summaryKeys = ctx.sessionProjections.summaryKeys();
    assert(summaryKeys.has('tokenUsage') && !summaryKeys.has('statsRoute'), 'statsRoute must stay out of session summaries');
    report.checks.push('statsRoute excluded from session summary keys');
  }

  await persist({ version: report.format, id: 'contract-unassigned', createdAt: header.createdAt, cwd: header.cwd, isSeeded: false }, eventLog(7, 1));

  // Keep workspace membership deterministic; persistence, cache, projections and
  // the plugin service itself are the actual published implementations.
  // 0.3.0 reads stored logs through sessionData.open, which reaches the real
  // persistence service directly, so count its opens too.
  let persistenceReads = 0;
  const counted = (service, methods) => new Proxy(service, { get(target, key) {
    const value = target[key];
    if (typeof value !== 'function') return value;
    return (...args) => {
      if (methods.includes(key)) persistenceReads++;
      return value.apply(target, args);
    };
  } });
  const service = { ctx: {
    workspaceRegistry: { list: () => [{ id: 'contract', path: header.cwd, sessionIds: [header.id] }] },
    sessionPersistence: counted(ctx.sessionPersistence, ['open', 'inspect', 'load', 'readFrom']),
    sessionProjections: ctx.sessionProjections,
    sessionProjectionCache: ctx.sessionProjectionCache,
    ...(sessionDataModule ? { sessionData: counted(ctx.sessionData, ['open']) } : {}),
  } };
  const result = await StatsService.prototype.aggregate.call(service);
  TYPERT.invocations.find(row => row.method === 'aggregate').result.schema.parse(result);
  const sessions = result.projects.flatMap(project => project.sessions);
  assert(sessions.some(session => session.id === 'contract-unassigned'), 'persistence listing must retain sessions without workspace membership');
  const session = sessions.find(session => session.id === header.id);
  assert.equal(session.calls, 2);
  assert.equal(session.stats.uncached, 600000);
  assert.equal(session.stats.output, 2000);
  assert(Math.abs(session.cost.totals[0].amount - 1.2768) < 1e-8);
  assert(!result.meta.warnings.some(row => /FAILED|INVALID|UNSUPPORTED/.test(row.code)), JSON.stringify(result.meta.warnings));
  if (foldedValues) {
    assert(result.meta.warnings.some(row => row.code === 'OFFICIAL_SOURCE_USED' && row.sessionId === header.id && /sessionData/.test(row.message)),
      'the 0.3.0 cold read must go through sessionData: ' + JSON.stringify(result.meta.warnings));
  }
  report.checks.push('StatsService aggregate + shared wire schema: 2 calls, 600000 input, CNY 1.2768');
  const firstReadOpens = persistenceReads;
  persistenceReads = 0;
  const unchanged = await StatsService.prototype.aggregate.call(service);
  assert.deepEqual(unchanged.projects, result.projects);
  if (typeof ctx.sessionPersistence.stat === 'function') {
    assert(firstReadOpens > 0, 'the first aggregate must have opened the stored logs');
    assert.equal(persistenceReads, 0, 'unchanged official revisions must avoid reopening event logs');
    report.repeatedReads = { firstReadOpens, secondReadOpens: persistenceReads };
    report.checks.push('unchanged backend revisions reuse normalized statistics without reopening logs');
  }
  let live, liveData;
  if (typeof sessionModule.Session?.fromRestore === 'function') {
    const detached = JSON.parse(JSON.stringify(observation));
    live = sessionModule.Session.fromRestore(header.id, detached.events, detached.meta, detached.inheritedEventCount, 'detached');
  } else {
    // Restoring appends an end-seed marker, so the session data must be writable;
    // release the fixture's own writer and readers first.
    for (const handle of handles.splice(0).reverse()) await handle.close();
    liveData = await ctx.sessionData.open(header.id, { mode: 'write' });
    handles.push(liveData);
    live = sessionStoreModule.Session.fromData(liveData, { mode: 'restore' });
  }
  const liveResult = await StatsService.prototype.aggregate.call({ ctx: { ...service.ctx, sessions: { get: id => id === header.id ? live : undefined } } });
  const liveSession = liveResult.projects.flatMap(project => project.sessions).find(row => row.id === header.id);
  assert.deepEqual(liveSession.cost, session.cost);
  assert.equal(liveSession.calls, session.calls);
  assert.deepEqual(liveSession.stats, session.stats);
  report.checks.push(`real Session ${typeof live.readEvents === 'function' ? 'readEvents' : 'snapshotEvents'} agrees with cold aggregate`);
  if (foldedValues) {
    // 0.3.0 checkpoint: the cache stores the live states, the zero-I/O read
    // serves them by header, and a later read open seeds its fold from them.
    await liveData.flush();
    await ctx.sessionProjectionCache.write(live);
    const fromCache = ctx.sessionProjections.getProjectionsFromCache(observation.meta);
    assert(fromCache, 'the written checkpoint must serve the zero-I/O read');
    assert.deepEqual(fromCache.values.statsRoute, foldedValues.statsRoute);
    assert.deepEqual(fromCache.values.tokenUsage, foldedValues.tokenUsage);
    await liveData.close();
    const reopened = await ctx.sessionData.open(header.id, { mode: 'read' });
    assert(ctx.sessionProjectionCache.checkpointRowsFor(reopened), 'a read open must accept the checkpoint rows');
    assert.deepEqual(ctx.sessionProjections.getProjections(reopened).values.statsRoute, foldedValues.statsRoute);
    const seeded = await StatsService.prototype.aggregate.call(service);
    const seededSession = seeded.projects.flatMap(project => project.sessions).find(row => row.id === header.id);
    assert.deepEqual(seededSession.cost, session.cost);
    assert.equal(seededSession.calls, session.calls);
    assert.deepEqual(seededSession.stats, session.stats);
    report.checks.push('projection cache write, getProjectionsFromCache and a seeded read open agree with the cold aggregate');
  }
  // The DeepSeek sign-in balance tells the Platform which DSH version asks. The
  // plugin reads it from the host's Typert protocol package, resolved the way
  // the installed plugin resolves it.
  const accountClients = [];
  const signIn = { ctx: { settings: { describe: () => [] }, deepseekAccount: {
    getState: async () => ({ status: 'credential-stored', links: { usageUrl: 'https://platform.deepseek.com/usage', topUpUrl: 'https://platform.deepseek.com/top_up' }, attempt: null }),
    getBalance: async (client) => { accountClients.push(client); return { status: 'ready', value: [{ currency: 'CNY', balance: '1.00' }], bonusWallets: [] }; },
  } } };
  const signedIn = await StatsService.prototype.account.call(signIn, true);
  TYPERT.invocations.find(row => row.method === 'account').result.schema.parse(signedIn);
  assert.equal(signedIn.accounts.find(row => row.id === 'deepseek-account')?.status, 'ok');
  const protocolVersion = requireHarness('@deepseek-ai/dsh-typert-protocol/package.json').version;
  assert.notEqual(protocolVersion, '0.0.0');
  assert.equal(accountClients[0]?.version, protocolVersion, 'the sign-in read must carry the Harness version');
  report.checks.push('DeepSeek sign-in balance read carries Harness version ' + protocolVersion);
  // Harness boot provides its home resolver as the root `dshHomePath` service;
  // the plugin keeps its files under that home, read through this release's cordis.
  const homePaths = await optionalUpstream('dsh-home-paths');
  if (typeof homePaths?.dshHomePath === 'function') {
    const hostHome = join(scratch, 'host-home');
    const homeCtx = new Context();
    homeCtx.provide('dshHomePath', (...segments) => join(hostHome, ...segments));
    try {
      await StatsService.prototype.alerts.call({ ctx: homeCtx }, { action: 'set', id: 'deepseek-official', alert: { amount: 20, currency: 'CNY' } });
    } finally {
      await homeCtx.fiber.dispose();
    }
    assert(existsSync(join(hostHome, 'plugins', 'dsh-stats', 'balance-alerts.json')), 'alert lines follow the host dshHomePath');
    assert(!existsSync(join(process.env.DSH_HOME, 'plugins', 'dsh-stats', 'balance-alerts.json')), 'alert lines stay out of $DSH_HOME when the host home differs');
    report.checks.push('alert lines follow the host dshHomePath service');
  }
  report.status = 'passed';
  console.log(JSON.stringify(report, null, 2));
} finally {
  for (const handle of handles.reverse()) await handle.close();
  await ctx.fiber.dispose();
  if (previousHome === undefined) delete process.env.DSH_HOME;
  else process.env.DSH_HOME = previousHome;
  rmSync(scratch, { recursive: true, force: true });
}
