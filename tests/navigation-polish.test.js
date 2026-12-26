import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { OverviewTools, OverviewKpis, visibleDurationMs } = require('../src/client-overview.cjs');
const { ModelList } = require('../src/pricing-panel.cjs');
const { catalogGroups, selectModelGroups } = require('../src/pricing-view.cjs');
const { __test } = require('../src/client.cjs');
const { zh, en } = require('../src/client-locale.cjs');

const tZh = key => zh[key] ?? key;
const tEn = key => en[key] ?? key;
const MIN = 60000;

test('OverviewKpis promotes development duration to the 4th card when devMs is supplied', () => {
	const totals = {
		cost: { status: 'exact', totals: [{ currency: 'CNY', amount: 42.5, exactAmount: 42.5, estimatedAmount: 0 }], unpricedTokens: 0 },
		input: 100000, cacheRead: 95000, output: 2000, main: 3, subagent: 1, llmMs: 12 * MIN, toolMs: 4 * MIN
	};
	const html = renderToStaticMarkup(React.createElement(OverviewKpis, {
		totals, devMs: 35 * MIN, dayMode: true, t: tZh
	}));
	expect(html).toContain('>开发时长<');
	expect(html).toContain('>35m<');
	expect(html).toContain('LLM 12m · 工具 4m');
	// Legacy callers omitting devMs still render the LLM time card.
	const legacy = renderToStaticMarkup(React.createElement(OverviewKpis, {
		totals, dayMode: true, t: tZh
	}));
	expect(legacy).toContain('>LLM 时长<');
	expect(legacy).toContain('工具 4m');
});

test('visibleDurationMs sums only unhidden projects and ignores prototype properties', () => {
	const map = new Map([['a', 10 * MIN], ['b', 20 * MIN], ['toString', 5 * MIN]]);
	expect(visibleDurationMs(map, {})).toBe(35 * MIN);
	expect(visibleDurationMs(map, { b: true })).toBe(15 * MIN);
	expect(visibleDurationMs(null, {})).toBeNull();
});

test('OverviewTools renders clickable date/month pickers and jump-to-latest button on historical views', () => {
	const dates = ['2026-10-19', '2026-10-20', '2026-10-21'];
	const months = ['2026-09', '2026-10'];
	const pastDay = renderToStaticMarkup(React.createElement(OverviewTools, {
		nav: { mode: 'day', date: '2026-10-19', month: '2026-10' },
		setNav() {}, dates, effectiveDate: '2026-10-19', months, effectiveMonth: null,
		showMode: true, showFilter: false, t: tZh
	}));
	expect(pastDay).toContain('data-action="date-picker"');
	expect(pastDay).toContain('data-action="date-today"');

	const latestDay = renderToStaticMarkup(React.createElement(OverviewTools, {
		nav: { mode: 'day', date: '2026-10-21', month: '2026-10' },
		setNav() {}, dates, effectiveDate: '2026-10-21', months, effectiveMonth: null,
		showMode: true, showFilter: false, t: tZh
	}));
	expect(latestDay).toContain('data-action="date-picker"');
	expect(latestDay).not.toContain('data-action="date-today"');

	const pastMonth = renderToStaticMarkup(React.createElement(OverviewTools, {
		nav: { mode: 'month', date: '2026-10-21', month: '2026-09' },
		setNav() {}, dates, effectiveDate: null, months, effectiveMonth: '2026-09',
		showMode: true, showFilter: false, t: tEn
	}));
	expect(pastMonth).toContain('data-action="month-picker"');
	expect(pastMonth).toContain('data-action="month-current"');
});

test('panelShortcutAction handles 1-4 tabs, [/] date steps, t/T today and r/R refresh safely', () => {
	const act = __test.panelShortcutAction;
	const base = { layerSize: 0, drawerOpen: false, tab: 'overview', refreshing: false };
	expect(act({ key: '1' }, base)).toEqual({ kind: 'tab', tab: 'overview' });
	expect(act({ key: '4' }, base)).toEqual({ kind: 'tab', tab: 'balance' });
	expect(act({ key: '[' }, base)).toEqual({ kind: 'step', delta: -1 });
	expect(act({ key: ']' }, { ...base, tab: 'timeline' })).toEqual({ kind: 'step', delta: 1 });
	expect(act({ key: '[' }, { ...base, tab: 'trends' })).toBeNull();
	expect(act({ key: 't' }, base)).toEqual({ kind: 'today' });
	expect(act({ key: 'R' }, base)).toEqual({ kind: 'refresh' });
	expect(act({ key: 'r' }, { ...base, refreshing: true })).toBeNull();
	// Guards: modifier keys, open popover/drawer, or input focus suppress shortcuts.
	expect(act({ key: '1', metaKey: true }, base)).toBeNull();
	expect(act({ key: '2', ctrlKey: true }, base)).toBeNull();
	expect(act({ key: '2' }, { ...base, layerSize: 1 })).toBeNull();
	expect(act({ key: '2' }, { ...base, drawerOpen: true })).toBeNull();
	expect(act({ key: 'r', target: { tagName: 'INPUT' } }, base)).toBeNull();
	expect(act({ key: '1', target: { tagName: 'DIV', isContentEditable: true } }, base)).toBeNull();
});

test('ModelList places search input and scope toggle inside compact filterbar', () => {
	const groups = catalogGroups({ rules: [{
		id: 'r1', providerId: 'deepseek', family: 'deepseek', canonical: 'deepseek-v4-flash', aliases: ['deepseek-v4-flash'],
		currency: 'CNY', sourceUrl: 'https://example.com', retrievedAt: '2026-10-01', confidence: 'exact', reasoningIncludedInOutput: true,
		rates: { uncached: 1, cacheRead: 0.1, cacheWrite: 1, output: 4 }
	}] }, new Set(), Date.parse('2026-10-17T00:00:00Z'));
	const html = renderToStaticMarkup(React.createElement(ModelList, {
		selection: selectModelGroups(groups, { scope: 'all', page: 0, pageSize: 25 }),
		scope: 'all', search: '', t: tZh, hasUsed: false,
		onScope() {}, onSearch() {}, onPage() {}, onOpen() {}, onClearSearch() {}, onShowAll() {},
		listRef: React.createRef(), titleRef: React.createRef(), notice: ''
	}));
	expect(html).toContain('class="dss-price-filterbar"');
});

test('StatsPanel portals overlay via useDocumentPortal when open and falls back cleanly', () => {
	const { StatsPanel } = __test;
	const baseProps = {
		useStatsOpen: sel => sel({ open: true }),
		useBalanceGlance: sel => sel(null),
		useSessions: sel => sel({ items: [] }),
		useWorkspaces: sel => sel({ items: [] }),
		onClose() {},
		t: tZh
	};
	const Portal = ({ children }) => React.createElement('div', { 'data-test-portal': '1' }, children);
	let portalCalls = 0;
	const withPortal = renderToStaticMarkup(React.createElement(StatsPanel, {
		...baseProps,
		useDocumentPortal: () => { portalCalls++; return Portal; }
	}));
	expect(portalCalls).toBe(1);
	expect(withPortal).toContain('data-test-portal="1"');
	expect(withPortal).toContain('class="dss-overlay"');

	const closedHtml = renderToStaticMarkup(React.createElement(StatsPanel, {
		...baseProps,
		useStatsOpen: sel => sel({ open: false }),
		useDocumentPortal: () => Portal
	}));
	expect(closedHtml).toBe('');

	const withoutPortal = renderToStaticMarkup(React.createElement(StatsPanel, baseProps));
	expect(withoutPortal).not.toContain('data-test-portal');
	expect(withoutPortal).toContain('class="dss-overlay"');
});
