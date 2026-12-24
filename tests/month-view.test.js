// 按月视图：月窗口裁剪、上月对比口径、导航切换和时间线的月份边界。
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { applyMonth, dayStartMs } = require('../src/client-data.cjs');
const { activityMonths, monthComparison } = require('../src/client-overview-model.cjs');
const { OverviewKpis, OverviewTools, monthLabel } = require('../src/client-overview.cjs');
const { TimelineRange } = require('../src/client-timeline.cjs');
const { timelineRangeModel } = require('../src/client-timeline-model.cjs');
const { zh, en } = require('../src/client-locale.cjs');

const SLOT_MS = 1800000;
const tZh = key => zh[key] ?? key;
const tEn = key => en[key] ?? key;
const text = html => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

function withNow(iso, run) {
	const original = Date.now;
	Date.now = () => Date.parse(iso);
	try { return run(); } finally { Date.now = original; }
}

function usage(date, offset, uncached) {
	return { slot: dayStartMs(date) / SLOT_MS + offset, uncached, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 };
}

function project(slotUsage) {
	const session = {
		id: 's', title: 's', subagent: false, model: 'unknown-model', updatedAt: dayStartMs('2026-11-20'),
		stats: { turns: 1, steps: 1, llmMs: 0, toolMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0, uncached: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 },
		slotUsage,
	};
	return { id: 'p', name: 'P', path: '/p', stats: {}, sessions: [session] };
}

const inputOf = projects => projects.reduce((sum, p) => sum + (p.stats.inputTokens || 0), 0);

test('applyMonth cuts on Beijing month boundaries and can stop after N days', () => {
	const projects = [project([
		usage('2026-10-31', 47, 100), // 10-31 23:30
		usage('2026-11-01', 0, 20), // 11-01 00:00
		usage('2026-11-14', 10, 3),
		usage('2026-11-15', 10, 4000),
	])];
	expect(inputOf(applyMonth(projects, '2026-10'))).toBe(100);
	expect(inputOf(applyMonth(projects, '2026-11'))).toBe(4023);
	expect(inputOf(applyMonth(projects, '2026-11', 14))).toBe(23);
	expect(applyMonth(projects, '2026-12')).toEqual([]);
	expect(applyMonth(projects, '2026-13')).toBe(projects);
	expect(applyMonth(projects, null)).toBe(projects);
});

test('activityMonths lists each month once, oldest first', () => {
	expect(activityMonths(['2026-10-31', '2026-09-02', '2026-10-01', 'bad', null])).toEqual(['2026-09', '2026-10']);
	expect(activityMonths(undefined)).toEqual([]);
});

test('monthComparison uses the same days for the current month and the whole month otherwise', () => {
	expect(monthComparison('2026-12', '2026-12-14')).toEqual({
		month: '2026-12', previous: '2026-11', toDate: true, days: 14,
		from: '2026-12-01', to: '2026-12-14', prevFrom: '2026-11-01', prevTo: '2026-11-14',
	});
	expect(monthComparison('2026-03', '2026-03-31')).toMatchObject({ previous: '2026-02', days: 28, prevTo: '2026-02-28' });
	expect(monthComparison('2026-01', '2026-01-05')).toMatchObject({ previous: '2025-12', days: 5 });
	expect(monthComparison('2026-11', '2026-12-14')).toEqual({ month: '2026-11', previous: '2026-10', toDate: false, days: null });
	expect(monthComparison('2026-1', '2026-12-14')).toBe(null);
});

test('monthLabel follows the locale', () => {
	expect(monthLabel('2026-10', tZh)).toBe('2026年10月');
	expect(monthLabel('2026-10', tEn)).toBe('Oct 2026');
	expect(monthLabel(null, tZh)).toBe('—');
});

const DATES = ['2026-09-28', '2026-10-05', '2026-10-21', '2026-11-03'];
const MONTHS = ['2026-09', '2026-10', '2026-11'];

function tools(nav, extra = {}) {
	return OverviewTools({
		nav, setNav: extra.setNav || (() => {}), dates: DATES, months: MONTHS,
		effectiveDate: extra.effectiveDate ?? null, effectiveMonth: extra.effectiveMonth ?? null,
		projects: [], hidden: {}, onToggle() {}, onShowAll() {}, colorIndexes: new Map(),
		showMode: true, showFilter: false, t: tZh,
	});
}

function findAction(node, action) {
	if (!node || typeof node !== 'object') return null;
	if (node.props && node.props['data-action'] === action) return node;
	const children = node.props ? node.props.children : undefined;
	for (const child of Array.isArray(children) ? children : [children]) {
		const found = findAction(child, action);
		if (found) return found;
	}
	return null;
}

test('OverviewTools shows 按日 / 按月 / 全部 and the month navigation', () => {
	withNow('2026-11-20T12:00:00+08:00', () => {
		const current = renderToStaticMarkup(tools({ mode: 'month', date: null, month: '2026-11' }, { effectiveMonth: '2026-11' }));
		expect(text(current)).toContain('按日 按月 全部');
		expect(current).toContain('<button type="button" class="on" aria-pressed="true" data-action="mode-month">按月</button>');
		expect(text(current)).toContain('2026年11月 本月');
		expect(current).toMatch(/data-action="month-next" disabled=""/);
		expect(current).not.toMatch(/data-action="month-prev" disabled=""/);
		expect(current).toContain('aria-label="上个月"');

		const first = renderToStaticMarkup(tools({ mode: 'month', date: null, month: '2026-09' }, { effectiveMonth: '2026-09' }));
		expect(text(first)).toContain('2026年9月');
		expect(first).not.toContain('class="dss-today"');
		expect(first).toContain('data-action="month-current"');
		expect(first).toMatch(/data-action="month-prev" disabled=""/);
	});
});

test('OverviewTools keeps the day and the month in step when switching modes', () => {
	const calls = [];
	const setNav = next => calls.push(next);

	// 按日 → 按月 opens the month of the day being viewed.
	findAction(tools({ mode: 'day', date: '2026-10-05', month: '2026-09' }, { setNav, effectiveDate: '2026-10-05' }), 'mode-month').props.onClick();
	expect(calls.pop()).toEqual({ mode: 'month', date: '2026-10-05', month: '2026-10' });

	// 按月 → 按日 lands on the last active day of that month when the saved day is elsewhere.
	findAction(tools({ mode: 'month', date: '2026-11-03', month: '2026-10' }, { setNav, effectiveMonth: '2026-10' }), 'mode-day').props.onClick();
	expect(calls.pop()).toEqual({ mode: 'day', date: '2026-10-21', month: '2026-10' });

	// ... and keeps the saved day when it is in that month.
	findAction(tools({ mode: 'month', date: '2026-10-05', month: '2026-10' }, { setNav, effectiveMonth: '2026-10' }), 'mode-day').props.onClick();
	expect(calls.pop()).toEqual({ mode: 'day', date: '2026-10-05', month: '2026-10' });

	// 全部 → 按月 returns to the last month viewed.
	findAction(tools({ mode: 'all', date: '2026-11-03', month: '2026-09' }, { setNav }), 'mode-month').props.onClick();
	expect(calls.pop()).toEqual({ mode: 'month', date: '2026-11-03', month: '2026-09' });

	findAction(tools({ mode: 'month', date: null, month: '2026-10' }, { setNav, effectiveMonth: '2026-10' }), 'month-prev').props.onClick();
	expect(calls.pop()).toEqual({ mode: 'month', date: null, month: '2026-09' });
	// 全部 remembers only a day being viewed, so 全部 → 按日 returns to it.
	findAction(tools({ mode: 'month', date: '2026-10-05', month: '2026-10' }, { setNav, effectiveMonth: '2026-10' }), 'mode-all').props.onClick();
	expect(calls.pop()).toEqual({ mode: 'all', date: null, month: '2026-10' });
	findAction(tools({ mode: 'day', date: '2026-10-05', month: '2026-09' }, { setNav, effectiveDate: '2026-10-05' }), 'mode-all').props.onClick();
	expect(calls.pop()).toEqual({ mode: 'all', date: '2026-10-05', month: '2026-09' });
});

const cost = amount => ({ status: 'exact', totals: [{ currency: 'CNY', amount, exactAmount: amount, estimatedAmount: 0 }], unpricedTokens: 0, unknownRows: 0 });

function kpis(props) {
	const totals = { cost: cost(120), input: 1000, cacheRead: 900, output: 100, main: 3, subagent: 0, llmMs: 0, toolMs: 0 };
	return renderToStaticMarkup(React.createElement(OverviewKpis, {
		totals, previous: cost(100), activeDays: 10, dayMode: false, pending: null, onPending() {}, t: tZh, ...props,
	}));
}

test('month cost card compares with last month, then shows active days and the daily average', () => {
	const toDate = kpis({ monthCompare: monthComparison('2026-12', '2026-12-14') });
	expect(toDate).toContain('<span class="dss-kpi-delta" title="12-01 至 12-14 对比 11-01 至 11-14">较上月同期 ↑20%</span>');
	expect(text(toDate)).toContain('较上月同期 ↑20% 10 个活跃日 日均 ¥12.00');

	const full = kpis({ monthCompare: monthComparison('2026-11', '2026-12-14'), previous: cost(150) });
	expect(full).toContain('<span class="dss-kpi-delta" title="整月对比 10月">较上月 ↓20%</span>');

	// No spend last month: no comparison, the rest stays.
	const none = kpis({ monthCompare: monthComparison('2026-11', '2026-12-14'), previous: null });
	expect(none).not.toContain('dss-kpi-delta');
	expect(text(none)).toContain('10 个活跃日');

	// 全部 has no comparison.
	expect(kpis({ monthCompare: null })).not.toContain('dss-kpi-delta');
});

function block(date, slot, ms) {
	return { slot, projectId: 'p', name: 'P', colorIndex: 0, ms };
}

const RANGE_DAYS = [
	{ date: '2026-09-29', slotBlocks: [block('2026-09-29', 10, SLOT_MS)] },
	{ date: '2026-10-02', slotBlocks: [block('2026-10-02', 10, SLOT_MS)] },
	{ date: '2026-10-03', slotBlocks: [block('2026-10-03', 12, 10 * 60000)] },
];

test('timelineRangeModel limits rows and summary to the given month on one page', () => {
	const model = timelineRangeModel({
		days: RANGE_DAYS, hidden: {}, today: '2026-10-20', page: 0, activeOnly: false, columns: 48,
		tokenDays: new Set(['2026-09-29', '2026-10-02']), from: '2026-10-01', to: '2026-10-31', pageDays: 31,
	});
	expect(model.pageCount).toBe(1);
	expect(model.rows.map(row => row.date)).toEqual(Array.from({ length: 20 }, (_, i) => '2026-10-' + String(20 - i).padStart(2, '0')));
	expect(model.summary).toMatchObject({ from: '2026-10-01', to: '2026-10-20', spanDays: 20, activeDays: 1, total: SLOT_MS + 10 * 60000, streak: 1 });
	expect(model.rows.find(row => row.date === '2026-10-03').toolOnly).toBe(true);

	const past = timelineRangeModel({ days: RANGE_DAYS, hidden: {}, today: '2026-10-20', page: 0, activeOnly: false, columns: 48, from: '2026-09-01', to: '2026-09-30', pageDays: 31 });
	// History starts on 09-29, so September counts from there.
	expect(past.summary).toMatchObject({ from: '2026-09-29', to: '2026-09-30', spanDays: 2, activeDays: 1 });

	const all = timelineRangeModel({ days: RANGE_DAYS, hidden: {}, today: '2026-10-20', page: 0, activeOnly: false, columns: 48 });
	expect(all.summary).toMatchObject({ from: '2026-09-29', spanDays: 22 });
	expect(all.rows).toHaveLength(22);
});

test('TimelineRange renders a month with data-mode="month"', () => {
	withNow('2026-10-20T12:00:00+08:00', () => {
		const html = renderToStaticMarkup(React.createElement(TimelineRange, {
			timeline: { days: RANGE_DAYS }, month: '2026-10', hidden: {}, hiddenKey: '', colorIndexes: new Map([['p', 0]]), allProjects: [],
			prefs: { axis: 'focus', metric: 'cost', color: 'level', activeOnly: false }, setPrefs() {}, onSelectDate() {}, onJump() {}, t: tZh,
		}));
		expect(html).toContain('data-mode="month"');
		expect(html).not.toContain('data-date="2026-09-29"');
		expect(html).toContain('data-date="2026-10-01"');
		expect(text(html)).toContain('范围 10-01 至 10-20');
		expect(html).not.toContain('dss-tl-pager');
	});
});
