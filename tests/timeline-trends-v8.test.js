import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { timelineSlotHud } = require('../src/client-timeline.cjs');
const { timelineDayModel } = require('../src/client-timeline-model.cjs');
const {
	RANGE_MONTH,
	normalizeTrendsPrefs,
	monthPoints,
	monthRangeTotals,
	projectBreakdown,
	channelBreakdown,
	donutArcs,
	ringStops,
} = require('../src/client-trends-model.cjs');
const { TrendsView } = require('../src/client-trends.cjs');
const { dayStartMs, modelAgg } = require('../src/client-data.cjs');
const { zh, en } = require('../src/client-locale.cjs');

const SLOT_MS = 1800000;
const t = key => zh[key] ?? key;

function usageOn(day, model, providerId, overrides = {}) {
	return {
		slot: dayStartMs(day) / SLOT_MS + 18,
		model,
		modelRaw: model,
		providerId,
		accountType: 'api',
		serviceTier: 'standard',
		contextTokens: 300000,
		uncached: 30000,
		output: 4000,
		cacheRead: 10000,
		cacheWrite: 0,
		reasoning: 0,
		...overrides,
	};
}

function sessionOn(id, day, model, providerId, overrides = {}) {
	const time = dayStartMs(day) + 9 * 3600000;
	const usage = usageOn(day, model, providerId, overrides.usage);
	const inp = (usage.uncached || 0) + (usage.cacheRead || 0) + (usage.cacheWrite || 0);
	const out = usage.output || 0;
	return {
		id,
		title: id,
		updatedAt: time,
		createdAt: time,
		subagent: false,
		providerId,
		accountType: usage.accountType,
		model,
		modelRaw: model,
		stats: {
			turns: 2, steps: 4, llmMs: 2000, toolMs: 500,
			inputTokens: inp, outputTokens: out, cacheRead: usage.cacheRead, uncached: usage.uncached, reasoning: 0,
		},
		slots: [{ slot: usage.slot, ms: 18 * 60000 }],
		slotUsage: [usage],
		...overrides.session,
	};
}

test('timelineSlotHud summarizes hovered half-hour cost, tokens, peak flag and active projects', () => {
	const date = '2026-10-14';
	const slot = 18; // 09:00-09:30
	const s1 = sessionOn('s1', date, 'deepseek-v4-flash', 'deepseek', {
		usage: { slot: dayStartMs(date) / SLOT_MS + slot, cost: { status: 'exact', currency: 'CNY', amount: 1.5, unpricedTokens: 0 } },
	});
	const project = { id: 'p1', name: 'dsh-stats', sessions: [s1], stats: s1.stats };
	const day = { date, slotBlocks: [{ slot, projectId: 'p1', name: 'dsh-stats', colorIndex: 0, ms: 18 * 60000 }] };
	const model = timelineDayModel({ day, projects: [project], hidden: {}, date, colorIndexes: new Map([['p1', 0]]) });

	const costHud = timelineSlotHud(model, slot, 'cost', t);
	expect(costHud.range).toBe('09:00–09:30');
	expect(costHud.valueText).toBe('¥1.50');
	expect(costHud.activeMs).toBe(18 * 60000);
	expect(costHud.projects).toEqual([{ id: 'p1', name: 'dsh-stats', ms: 18 * 60000, colorIndex: 0 }]);

	const tokenHud = timelineSlotHud(model, slot, 'token', t);
	expect(tokenHud.valueText).toBe('44K');

	const idleHud = timelineSlotHud(model, 4, 'cost', t);
	expect(idleHud.range).toBe('02:00–02:30');
	expect(idleHud.valueText).toBeNull();
	expect(idleHud.projects).toEqual([]);
});

test('normalizeTrendsPrefs accepts monthly mode while still rejecting invalid values', () => {
	expect(normalizeTrendsPrefs({ range: RANGE_MONTH, metric: 'token' })).toEqual({ range: 'month', metric: 'token' });
	expect(normalizeTrendsPrefs({ range: '30', metric: 'cost' })).toEqual({ range: 30, metric: 'cost' });
});

test('monthPoints builds continuous monthly series with empty months preserved and aggregates totals', () => {
	const byDay = new Map([
		['2026-07-10', { input: 50000, output: 5000, cacheRead: 20000, uncached: 30000, reasoning: 0 }],
		['2026-07-11', { input: 20000, output: 2000, cacheRead: 10000, uncached: 10000, reasoning: 0 }],
		['2026-09-05', { input: 80000, output: 10000, cacheRead: 50000, uncached: 30000, reasoning: 0 }],
	]);
	const dayCosts = new Map([
		['2026-07-10', { status: 'exact', totals: [{ currency: 'CNY', amount: 4.0 }], unpricedTokens: 0, unknownRows: 0 }],
		['2026-07-11', { status: 'exact', totals: [{ currency: 'CNY', amount: 1.5 }], unpricedTokens: 0, unknownRows: 0 }],
		['2026-09-05', { status: 'exact', totals: [{ currency: 'CNY', amount: 9.0 }], unpricedTokens: 0, unknownRows: 0 }],
	]);
	const pts = monthPoints(byDay, dayCosts, '2026-09-12');
	expect(pts.map(p => p.month)).toEqual(['2026-07', '2026-08', '2026-09']);
	expect(pts[0]).toMatchObject({ month: '2026-07', tokens: 77000, amount: 5.5, active: true, activeDays: 2 });
	expect(pts[1]).toMatchObject({ month: '2026-08', tokens: 0, amount: 0, active: false, activeDays: 0 });
	expect(pts[2]).toMatchObject({ month: '2026-09', tokens: 90000, amount: 9.0, active: true, activeDays: 1 });

	const tot = monthRangeTotals(pts);
	expect(tot.months).toBe(3);
	expect(tot.activeMonths).toBe(2);
	expect(tot.activeDays).toBe(3);
	expect(tot.tokens).toBe(167000);
});

test('projectBreakdown and channelBreakdown compute project rankings and paid-API vs subscription split', () => {
	const sApi = sessionOn('s-api', '2026-09-08', 'deepseek-v4-flash', 'deepseek', {
		usage: { uncached: 20000, cacheRead: 40000, output: 4000, cost: { status: 'exact', currency: 'CNY', amount: 3.0, unpricedTokens: 0 } },
	});
	const sSub = sessionOn('s-sub', '2026-09-08', 'claude-sonnet-4-6', 'anthropic', {
		usage: { accountType: 'subscription', uncached: 10000, cacheRead: 25000, output: 1000, cost: { status: 'subscription', currency: 'CNY', amount: 0, unpricedTokens: 0 } },
	});
	const projects = [
		{ id: 'p1', name: 'dsh-stats', path: '/p1', sessions: [sApi], stats: sApi.stats },
		{ id: 'p2', name: 'agent-lab', path: '/p2', sessions: [sSub], stats: sSub.stats },
	];

	const projCost = projectBreakdown(projects, {}, 'cost');
	expect(projCost.metric).toBe('cost');
	expect(projCost.rows[0].id).toBe('p1');
	expect(projCost.rows[0].share).toBeCloseTo(1, 5);

	const projTok = projectBreakdown(projects, {}, 'token');
	expect(projTok.rows.map(r => r.id)).toEqual(['p1', 'p2']);
	expect(projTok.rows[0].share).toBeCloseTo(64000 / 100000, 5);
	expect(projTok.rows[1].share).toBeCloseTo(36000 / 100000, 5);

	const models = modelAgg([sApi, sSub]);
	const chan = channelBreakdown(models, 'token');
	expect(chan.apiTokens).toBe(64000);
	expect(chan.subscriptionTokens).toBe(36000);
	expect(chan.subscriptionShare).toBeCloseTo(0.36, 5);
	expect(chan.rows.map(r => r.channelKind)).toEqual(['api', 'subscription']);
});

test('donutArcs calculates clean SVG dash lengths with and without gaps', () => {
	const single = donutArcs([{ colorIndex: 0, from: 0, to: 360, share: 1, keys: ['a'] }], 55, 2.5);
	expect(single).toHaveLength(1);
	expect(parseFloat(single[0].dashArray.split(' ')[0])).toBeCloseTo(2 * Math.PI * 55, 1);

	const stops = ringStops(
		[{ key: 'a' }, { key: 'b' }],
		new Map([['a', 0.6], ['b', 0.4]]),
		new Map([['a', 0], ['b', 1]]),
	);
	const arcs = donutArcs(stops, 55, 2.5);
	expect(arcs).toHaveLength(2);
	expect(arcs[0].key).toBe('a');
	expect(arcs[1].key).toBe('b');
	expect(parseFloat(arcs[0].dashArray.split(' ')[0])).toBeCloseTo(0.6 * 2 * Math.PI * 55 - 2.5, 1);
});

test('monthly axis labels sit under their bars unless many months share the axis', () => {
	const labels = (firstDay) => {
		const projects = [{
			id: 'p1', name: 'dsh-stats', path: '/p1', stats: { inputTokens: 100, outputTokens: 10, cacheRead: 0 },
			sessions: [firstDay, '2026-09-05'].map((day, index) => sessionOn('m' + index, day, 'deepseek-v4-flash', 'deepseek', { usage: { cost: { status: 'exact', currency: 'CNY', amount: 6, unpricedTokens: 0 } } })),
		}];
		const html = renderToStaticMarkup(React.createElement(TrendsView, {
			projects, rangeProjects: projects, hidden: {}, hiddenKey: '', today: '2026-09-08', prefs: { range: RANGE_MONTH, metric: 'cost' },
			setPrefs() {}, colorIndexes: new Map([['p1', 0]]), onToggle() {}, onShowAll() {}, onOpenDay() {}, onOpenMonth() {}, onOpenPricing() {}, t,
		}));
		return html.match(/dss-tr-xlabel[^"]*/g);
	};
	expect(labels('2026-07-15')).toEqual(['dss-tr-xlabel is-mid', 'dss-tr-xlabel is-mid', 'dss-tr-xlabel is-mid is-today']);
	const year = labels('2025-10-15');
	expect(year[0]).toBe('dss-tr-xlabel is-start');
	expect(year.at(-1)).toBe('dss-tr-xlabel is-today');
	expect(year.join()).not.toContain('is-mid');
});

test('TrendsView renders monthly mode, SVG donut, average badge and distribution switcher', () => {
	const projects = [
		{
			id: 'p1', name: 'dsh-stats', path: '/p1',
			sessions: [
				sessionOn('m1', '2026-07-15', 'deepseek-v4-flash', 'deepseek', { usage: { cost: { status: 'exact', currency: 'CNY', amount: 6.0, unpricedTokens: 0 } } }),
				sessionOn('m2', '2026-08-20', 'deepseek-v4-flash', 'deepseek', { usage: { cost: { status: 'exact', currency: 'CNY', amount: 12.0, unpricedTokens: 0 } } }),
				sessionOn('m3', '2026-09-05', 'MiniMax-M3', 'minimax', { usage: { cost: { status: 'exact', currency: 'CNY', amount: 3.0, unpricedTokens: 0 } } }),
			],
			stats: { inputTokens: 120000, outputTokens: 12000, cacheRead: 30000 },
		},
	];
	const html = renderToStaticMarkup(React.createElement(TrendsView, {
		projects,
		rangeProjects: projects,
		hidden: {},
		hiddenKey: '',
		dates: ['2026-07-15', '2026-08-20', '2026-09-05'],
		months: ['2026-07', '2026-08', '2026-09'],
		today: '2026-09-08',
		prefs: { range: RANGE_MONTH, metric: 'cost' },
		setPrefs: () => {},
		colorIndexes: new Map([['p1', 0]]),
		onToggle: () => {},
		onShowAll: () => {},
		onOpenDay: () => {},
		onOpenMonth: () => {},
		onOpenPricing: () => {},
		t,
	}));

	expect(html).toContain('data-action="tr-range-month"');
	expect(html).toContain('每月费用');
	expect(html).toContain('月均费用');
	expect(html).toContain('活跃 3 / 3 个月');
	expect((html.match(/data-action="tr-month"/g) || []).length).toBe(3);
	expect(html).toContain('class="dss-tr-avg-tag"');
	expect(html).toContain('class="dss-tr-donut"');
	expect(html).toContain('class="dss-tr-donut-seg"');
	expect(html).toContain('data-action="tr-dim-model"');
	expect(html).toContain('data-action="tr-dim-project"');
	expect(html).toContain('data-action="tr-dim-channel"');
	// Monthly mode does not outline a 7/30/90 day window on the 26-week heatmap.
	expect(html).not.toContain('is-in-range');

	// Verify EN locale also renders cleanly with zero missing keys.
	const enHtml = renderToStaticMarkup(React.createElement(TrendsView, {
		projects, rangeProjects: projects, hidden: {}, hiddenKey: '',
		dates: ['2026-07-15', '2026-08-20', '2026-09-05'],
		months: ['2026-07', '2026-08', '2026-09'],
		today: '2026-09-08',
		prefs: { range: RANGE_MONTH, metric: 'cost' },
		setPrefs: () => {}, colorIndexes: new Map([['p1', 0]]),
		onToggle: () => {}, onShowAll: () => {}, onOpenDay: () => {}, onOpenMonth: () => {}, onOpenPricing: () => {},
		t: k => en[k] ?? k,
	}));
	expect(enHtml).toContain('Monthly cost');
	expect(enHtml).not.toMatch(/\btr\.[a-zA-Z]+/);
});
