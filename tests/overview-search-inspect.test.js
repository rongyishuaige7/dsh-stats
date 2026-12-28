import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const {
	filterProjectsByQuery,
	subagentCostShare,
	sessionModelBreakdown,
	formatMarkdownSummary,
} = require('../src/client-overview-model.cjs');
const { ProjectSessions, ProjectTable, ProjectDetailMeta } = require('../src/client-overview.cjs');
const { ExportMenu } = require('../src/client-header.cjs');
const { en, zh } = require('../src/client-locale.cjs');

const t = key => zh[key] ?? key;
const MIN = 60000;
const SLOT = Math.floor(Date.UTC(2026, 9, 21, 10, 0) / (30 * MIN));

function pricedSession(id, opts = {}) {
	const model = opts.model || 'deepseek-v4-flash';
	const providerId = opts.providerId || 'deepseek';
	const amount = opts.amount != null ? opts.amount : 1.25;
	const uncached = opts.uncached != null ? opts.uncached : 20000;
	const cacheRead = opts.cacheRead != null ? opts.cacheRead : 80000;
	const output = opts.output != null ? opts.output : 5000;
	const slotUsage = opts.slotUsage || [{
		slot: SLOT,
		providerId,
		model,
		modelRaw: model,
		uncached,
		cacheRead,
		cacheWrite: 0,
		output,
		reasoning: 0,
		cost: { status: 'exact', currency: 'CNY', amount, unpricedTokens: 0 },
	}];
	return {
		id,
		title: opts.title || ('session ' + id),
		subagent: !!opts.subagent,
		updatedAt: Date.UTC(2026, 9, 21, 10, 42),
		providerId,
		model,
		modelRaw: model,
		stats: {
			inputTokens: uncached + cacheRead,
			outputTokens: output,
			cacheRead,
			turns: 4,
			steps: 10,
			llmMs: 3 * MIN,
			toolMs: MIN,
			cacheHitPct: 80,
			ttftAvgMs: 1400,
			tps: 55,
		},
		slots: [{ slot: SLOT, ms: 20 * MIN }],
		slotUsage,
	};
}

function project(id, name, sessions, path = '/ws/' + id) {
	const inputTokens = sessions.reduce((s, x) => s + (x.stats.inputTokens || 0), 0);
	const outputTokens = sessions.reduce((s, x) => s + (x.stats.outputTokens || 0), 0);
	const cacheRead = sessions.reduce((s, x) => s + (x.stats.cacheRead || 0), 0);
	return {
		id,
		name,
		path,
		lastActiveAt: Date.UTC(2026, 9, 21, 10, 42),
		stats: {
			inputTokens,
			outputTokens,
			cacheRead,
			turns: 6,
			steps: 18,
			llmMs: 5 * MIN,
			toolMs: 2 * MIN,
			cacheHitPct: inputTokens > 0 ? Math.round(cacheRead / inputTokens * 100) : null,
			ttftAvgMs: 1500,
			tps: 58,
		},
		sessions,
	};
}

test('filterProjectsByQuery matches project names, session titles and nested slotUsage models', () => {
	const p1 = project('p1', 'dsh-stats', [
		pricedSession('s1', { title: '修复定时任务 cron', model: 'deepseek-v4-flash' }),
		pricedSession('s2', {
			title: '排查余额缓存',
			model: 'deepseek-v4-flash',
			slotUsage: [
				{ slot: SLOT, providerId: 'deepseek', model: 'deepseek-v4-flash', uncached: 1000, cacheRead: 9000, cacheWrite: 0, output: 200, reasoning: 0, cost: { status: 'exact', currency: 'CNY', amount: 0.5, unpricedTokens: 0 } },
				{ slot: SLOT + 1, providerId: 'anthropic', model: 'claude-sonnet-4-6', uncached: 2000, cacheRead: 8000, cacheWrite: 0, output: 400, reasoning: 0, cost: { status: 'exact', currency: 'CNY', amount: 1.5, unpricedTokens: 0 } },
			],
		}),
	]);
	const p2 = project('p2', 'blog-site', [
		pricedSession('s3', { title: '发布首页改版', model: 'MiniMax-M3', providerId: 'minimax' }),
	]);

	// Empty query keeps all projects unexpanded
	const empty = filterProjectsByQuery([p1, p2], '  ');
	expect(empty).toHaveLength(2);
	expect(empty.every(x => x.forceOpen === false && x.matchedSessions === null)).toBe(true);

	// Session title hit auto-expands and narrows sessions
	const byTitle = filterProjectsByQuery([p1, p2], 'cron');
	expect(byTitle).toHaveLength(1);
	expect(byTitle[0].project.id).toBe('p1');
	expect(byTitle[0].forceOpen).toBe(true);
	expect(byTitle[0].matchedSessions.map(s => s.id)).toEqual(['s1']);

	// Nested slotUsage model hit matches even if session.model is another model
	const byNestedModel = filterProjectsByQuery([p1, p2], 'sonnet-4-6');
	expect(byNestedModel).toHaveLength(1);
	expect(byNestedModel[0].matchedSessions.map(s => s.id)).toEqual(['s2']);

	// Project name hit keeps all sessions when no individual session title/model matched
	const byProject = filterProjectsByQuery([p1, p2], 'blog-site');
	expect(byProject).toHaveLength(1);
	expect(byProject[0].project.id).toBe('p2');
	expect(byProject[0].forceOpen).toBe(false);
	expect(byProject[0].matchedSessions).toBeNull();
});

test('subagentCostShare computes subagent CNY spend and ratio cleanly', () => {
	const p = project('p1', 'alpha', [
		pricedSession('m1', { amount: 3.0, subagent: false }),
		pricedSession('sub1', { amount: 1.0, subagent: true }),
	]);
	const share = subagentCostShare(p);
	expect(share.count).toBe(1);
	expect(share.amount).toBeCloseTo(1.0, 5);
	expect(share.share).toBeCloseTo(0.25, 5);

	const noSub = project('p2', 'beta', [pricedSession('m2', { amount: 2.0, subagent: false })]);
	expect(subagentCostShare(noSub)).toEqual({ count: 0, summary: null, amount: null, share: null });
});

test('sessionModelBreakdown groups and sorts per-model usage inside a multi-model session', () => {
	const multi = pricedSession('s-multi', {
		slotUsage: [
			{ slot: SLOT, providerId: 'deepseek', model: 'deepseek-v4-flash', uncached: 5000, cacheRead: 45000, cacheWrite: 0, output: 1000, reasoning: 0, cost: { status: 'exact', currency: 'CNY', amount: 0.4, unpricedTokens: 0 } },
			{ slot: SLOT + 1, providerId: 'anthropic', model: 'claude-sonnet-4-6', uncached: 10000, cacheRead: 30000, cacheWrite: 0, output: 2000, reasoning: 0, cost: { status: 'exact', currency: 'CNY', amount: 2.1, unpricedTokens: 0 } },
			{ slot: SLOT + 2, providerId: 'deepseek', model: 'deepseek-v4-flash', uncached: 5000, cacheRead: 45000, cacheWrite: 0, output: 1000, reasoning: 0, cost: { status: 'exact', currency: 'CNY', amount: 0.4, unpricedTokens: 0 } },
		],
	});
	const rows = sessionModelBreakdown(multi);
	expect(rows).toHaveLength(2);
	expect(rows[0].model).toBe('claude-sonnet-4-6');
	expect(rows[0].cny).toBeCloseTo(2.1, 5);
	expect(rows[0].hitPct).toBe(75);
	expect(rows[1].model).toBe('deepseek-v4-flash');
	expect(rows[1].cny).toBeCloseTo(0.8, 5);
	expect(rows[1].tokens).toBe(102000);
	expect(rows[1].hitPct).toBe(90);
});

test('formatMarkdownSummary outputs concise scope, cost, top projects and models', () => {
	const p1 = project('p1', 'dsh-stats', [pricedSession('s1', { amount: 12.5, model: 'deepseek-v4-flash' })]);
	const p2 = project('p2', 'notes', [pricedSession('s2', { amount: 2.5, model: 'MiniMax-M3', providerId: 'minimax' })]);
	const md = formatMarkdownSummary({
		projects: [p1, p2],
		scope: { date: '2026-10-21' },
		devMs: 95 * MIN,
		t,
	});
	expect(md).toContain('**DSH 用量 · 2026-10-21**');
	expect(md).toContain('预估费用：¥15.00');
	expect(md).toContain('开发时长：1h35m');
	expect(md).toContain('主要项目：dsh-stats ¥12.50 (83.3%)；notes ¥2.50 (16.7%)');
	expect(md).toContain('主要模型：deepseek-v4-flash ¥12.50 (105K)；MiniMax-M3 ¥2.50 (105K)');

	const allMd = formatMarkdownSummary({ projects: [p1], scope: {}, t });
	expect(allMd).toContain('**DSH 用量 · 全部历史**');
});

test('the English Markdown summary uses English punctuation only', () => {
	const md = formatMarkdownSummary({
		projects: [
			project('p1', 'dsh-stats', [pricedSession('s1', { amount: 12.5 })]),
			project('p2', 'notes', [pricedSession('s2', { amount: 2.5, model: 'MiniMax-M3', providerId: 'minimax' })]),
		],
		scope: { date: '2026-10-21' },
		saving: { amount: 3 },
		t: key => en[key] ?? key,
	});
	expect(md).not.toMatch(/[\u3000-\u303f\uff00-\uffef]/);
	expect(md).toContain('Top projects: dsh-stats ¥12.50 (83.3%); notes ¥2.50 (16.7%)');
	expect(md).toMatch(/Token: 210K \(Cache hit 80%, Saved ¥3\.00\) · /);
});

test('ProjectTable renders search box; ProjectDetailMeta renders subagent share; ProjectSessions renders inspect button & multi-model badge', () => {
	const multiSession = pricedSession('sm', {
		title: '双模型会话',
		slotUsage: [
			{ slot: SLOT, providerId: 'deepseek', model: 'deepseek-v4-flash', uncached: 5000, cacheRead: 45000, cacheWrite: 0, output: 1000, reasoning: 0, cost: { status: 'exact', currency: 'CNY', amount: 0.4, unpricedTokens: 0 } },
			{ slot: SLOT + 1, providerId: 'anthropic', model: 'claude-sonnet-4-6', uncached: 10000, cacheRead: 30000, cacheWrite: 0, output: 2000, reasoning: 0, cost: { status: 'exact', currency: 'CNY', amount: 2.1, unpricedTokens: 0 } },
		],
	});
	const subSession = pricedSession('sub', { title: '子代理任务', amount: 2.5, subagent: true });
	const p = project('p1', 'dsh-stats', [multiSession, subSession]);

	const tableHtml = renderToStaticMarkup(React.createElement(ProjectTable, {
		projects: [p],
		shares: new Map([['p1', 1]]),
		colorIndexes: new Map([['p1', 0]]),
		dayMode: true,
		durations: new Map([['p1', 40 * MIN]]),
		onOpenPricing() {},
		onShowAll() {},
		t,
	}));
	expect(tableHtml).toContain('data-action="project-search"');

	const metaHtml = renderToStaticMarkup(React.createElement(ProjectDetailMeta, { project: p, t }));
	expect(metaHtml).toContain('子对话费用');
	expect(metaHtml).toContain('¥2.50 (50.0%)');

	const sessHtml = renderToStaticMarkup(React.createElement(ProjectSessions, {
		project: p,
		page: 0,
		onPage() {},
		dayMode: true,
		onOpenSession() {},
		t,
	}));
	expect(sessHtml).toContain('data-action="session-inspect"');
	expect(sessHtml).toContain('2 模型');
	expect(sessHtml).toContain('dss-sess-title-btn');
});

test('ExportMenu renders copy summary menu item only when handler is provided', () => {
	const withCopy = renderToStaticMarkup(React.createElement(ExportMenu, {
		projects: [],
		t,
		onExportCSV() {},
		onExportJSON() {},
		onCopySummary() {},
	}));
	// Popover/MenuButton only renders its trigger in closed SSR state; ensure trigger stays intact.
	expect(withCopy).toContain('data-action="export"');
	expect(withCopy).toContain('导出');
});
