import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { TrendsView, ModelSection } = require('../src/client-trends.cjs');
const { applyRange, dayStartMs } = require('../src/client-data.cjs');
const { zh, en } = require('../src/client-locale.cjs');

const SLOT_MS = 1800000;
const TODAY = '2026-09-08';
const DATES = ['2026-09-02', '2026-09-03', '2026-09-04', '2026-09-05', '2026-09-06', '2026-09-07', '2026-09-08'];

function usageOn(day, model, providerId, overrides = {}) {
	return {
		slot: dayStartMs(day) / SLOT_MS + 4,
		model, modelRaw: model, providerId, accountType: 'api', serviceTier: 'standard', contextTokens: 300000,
		uncached: 30000, output: 4000, cacheRead: 10000, cacheWrite: 0, reasoning: 0,
		...overrides,
	};
}

function sessionOn(id, day, model, providerId, overrides = {}) {
	const time = dayStartMs(day) + 3600000;
	return {
		id, title: id, updatedAt: time, createdAt: time, subagent: false,
		stats: { turns: 1, steps: 1, llmMs: 1000, toolMs: 0, inputTokens: 40000, outputTokens: 4000, cacheRead: 10000, uncached: 30000, reasoning: 0 },
		slotUsage: [usageOn(day, model, providerId, overrides.usage)],
		...overrides.session,
	};
}

function projectFixture() {
	return [
		{
			id: 'client-dashboard', name: 'client-dashboard', path: '/w/client',
			sessions: DATES.map((day, index) => sessionOn('cd-' + index, day, 'deepseek-v4-flash', 'deepseek')),
			stats: { inputTokens: DATES.length * 40000, outputTokens: DATES.length * 4000 },
		},
		{
			id: 'api-service', name: 'api-service', path: '/w/api',
			sessions: DATES.map((day, index) => sessionOn('api-' + index, day, 'MiniMax-M3', 'minimax')),
			stats: { inputTokens: DATES.length * 40000, outputTokens: DATES.length * 4000 },
		},
	];
}

function makeT(lang) {
	const dictionary = lang === 'en' ? en : zh;
	return (key) => (Object.prototype.hasOwnProperty.call(dictionary, key) ? dictionary[key] : key);
}

function render(props = {}) {
	const lang = props.lang === 'en' ? 'en' : 'zh';
	const today = props.today || TODAY;
	const projects = props.projects || projectFixture();
	const prefs = props.prefs || { range: 30, metric: 'cost' };
	return renderToStaticMarkup(React.createElement(TrendsView, {
		projects,
		rangeProjects: props.rangeProjects || applyRange(projects, today, prefs.range),
		hidden: props.hidden || {},
		hiddenKey: Object.keys(props.hidden || {}).filter((id) => props.hidden[id]).sort().join('\u0000'),
		dates: props.dates || DATES,
		today,
		prefs,
		setPrefs: () => {},
		colorIndexes: new Map(projects.map((project, index) => [project.id, index])),
		onToggle: () => {},
		onShowAll: () => {},
		onOpenDay: () => {},
		onOpenPricing: () => {},
		t: makeT(lang),
	}));
}

test('renders the summary strip and one bar per active day', () => {
	const html = render();
	expect(html).toContain('class="dss-tr-kpis"');
	expect(html).not.toContain('dss-kpis');
	expect(html).toContain('class="dss-tools dss-tr-tools"');
	const bars = (html.match(/data-action="tr-day"/g) || []).length;
	expect(bars).toBe(DATES.length);
	expect(html).toContain('dss-tr-daily');
	expect(html).toContain('每日费用');
	expect(html).toContain('近 30 天');
	expect(html).toContain('08-10 至 09-08');
	expect((html.match(/data-action="tr-range-/g) || []).length).toBe(4);
	expect((html.match(/data-action="tr-metric-/g) || []).length).toBe(2);
});

test('all history without tokens shows only the empty state', () => {
	const projects = [{ id: 'empty', name: 'empty', path: '/empty', sessions: [], stats: {} }];
	const html = render({ projects, rangeProjects: [] });
	expect(html).toContain('dss-empty');
	expect(html).not.toContain('dss-tr-tools');
	expect(html).not.toContain('dss-tr-kpis');
});

test('all range projects hidden shows the show-all action', () => {
	const html = render({ hidden: { 'client-dashboard': true, 'api-service': true } });
	expect(html).toContain('所有项目都已隐藏');
	expect(html).toContain('data-action="tr-show-all"');
	expect(html).toContain('dss-tr-tools');
	expect(html).not.toContain('dss-tr-kpis');
});

test('an empty range points at the smallest larger range with tokens', () => {
	const html = render({ today: '2026-09-28', prefs: { range: 7, metric: 'cost' } });
	expect(html).toContain('近 7 天没有 Token 消耗');
	expect(html).toContain('data-action="tr-empty-range"');
	expect(html).toContain('看近 30 天');
	expect(html).not.toContain('dss-tr-kpis');
	// 空范围仍然渲染 26 周热力图。
	expect(html).toContain('dss-tr-heat');
});

test('renders the 26-week heatmap and the streak stats', () => {
	const html = render();
	expect((html.match(/class="dss-tr-cell/g) || []).length).toBe(177);
	expect((html.match(/data-action="tr-heat-day"/g) || []).length).toBe(DATES.length);
	expect(html).toContain('活动热力图');
	expect(html).toContain('固定近 26 周 · 按费用');
	expect(html).toContain('活跃天数');
	expect(html).toContain('当前连续');
	expect(html).toContain('最长连续');
	expect(html).toContain('7 / 177 天');
	expect(html).toContain('7 天');
	expect(html).toContain('截至今天');
	expect(html).toContain('09-02 至 09-08');
	expect(html).toContain('4月');
	expect(html).toContain('9月');
	expect((html.match(/class="dss-tr-cell is-today/g) || []).length).toBe(1);
});

test('the heatmap outlines the selected range and totals each weekday beside the grid', () => {
	const html = render({ prefs: { range: 7, metric: 'cost' } });
	expect((html.match(/is-in-range/g) || []).length).toBe(7);
	expect(html).toContain('当前选中的近 7 天');
	// 2026-09-02（周三）是范围第一天：上、左、右三边。
	expect(html).toMatch(/data-date="2026-09-02"[^>]*>(?:(?!<\/button>).)*<span class="dss-tr-in-range is-t is-l is-r" aria-hidden="true"><\/span>/);
	// 说明收进 ⓘ，图例里不再常驻。
	expect(html).toContain('id="dss-tr-heat-tip"');
	expect(html).not.toContain('dss-tr-legend-grp is-hint');
	// 按星期合计：7 行，和网格的 7 行对齐；夹具只在 09-02 至 09-08 有数据，每个星期各一天。
	expect((html.match(/class="dss-tr-wk"/g) || []).length).toBe(7);
	expect(html).toContain('按星期合计');
	expect(html).toMatch(/aria-label="按星期合计：周一 ¥[\d.]+，周二 ¥[\d.]+，周三/);
	const wide = render({ prefs: { range: 30, metric: 'token' } });
	expect((wide.match(/is-in-range/g) || []).length).toBe(30);
	expect(wide).toContain('当前选中的近 30 天');
	expect(wide).toContain('固定近 26 周 · 按 Token');
});

test('the daily chart keeps its legend and moves the click hint into an info tip', () => {
	const html = render();
	expect(html).toContain('id="dss-tr-daily-tip"');
	expect(html).toContain('每根柱 = 1 天。点柱子查看当天总览。');
	expect(html).toContain('虚线 = 活跃日的日均');
	expect(html).not.toContain('is-hint');
});

test('partial pricing marks the cost and offers the pending chip', () => {
	const projects = [{
		id: 'mixed', name: 'mixed', path: '/mixed',
		sessions: [
			sessionOn('priced', TODAY, 'deepseek-v4-flash', 'deepseek'),
			sessionOn('unpriced', TODAY, 'fixture-unpriced', 'unknown-provider', { usage: { uncached: 1000, output: 0, cacheRead: 0 } }),
		],
		stats: { inputTokens: 41000, outputTokens: 4000 },
	}];
	const html = render({ projects });
	const cost = html.match(/<div class="dss-kpi-v dss-cost">([^<]*)<\/div>/);
	expect(cost).not.toBeNull();
	// The pending chip next to the total already says part of it is unpriced.
	expect(cost[1].endsWith('*')).toBe(false);
	expect(html).toContain('data-action="pricing-pending"');
	// Amounts without a chip keep the "*" and explain it.
	expect(html).toContain('<span class="dss-cost-mark" role="img" aria-label="部分用量还没有价格，没算进这个金额" tabindex="0">*</span>');
	// 模型表里未计价的模型也有自己的紧凑 chip。
	expect(html.slice(html.indexOf('<tbody>'))).toContain('data-action="pricing-pending"');
});

test('renders the model ring and a sortable table inside a bounded scroll card', () => {
	const html = render();
	expect((html.match(/class="dss-tr-mrow"/g) || []).length).toBe(2);
	expect(html).toContain('class="dss-tr-mcard"');
	expect(html).toContain('class="dss-tr-mscroll"');
	expect(html).toMatch(/<div class="dss-tr-mcard"><div class="dss-tr-mscroll"[^>]*><table class="dss-tr-mtable">/);
	expect(html).toMatch(/<th [^>]*class="c-cost"[^>]*aria-sort="descending"/);
	expect(html).toContain('class="dss-tr-ring"');
	expect(html).toContain('role="img"');
	expect(html).toContain('模型费用占比');
	// LLM 列和它的脚注已删除；环图中心写模型数，标题行不再重复。
	expect(html).not.toContain('c-llm');
	expect(html).not.toContain('dss-tr-foot');
	expect(html).toContain('<div class="dss-tr-ring-hole"><b>2 个模型</b><span>近 30 天</span></div>');
	expect(html).toContain('<span class="dss-tr-sec-note">近 30 天 · 按费用占比</span>');
	expect(html).not.toContain('dss-model-');
	expect(html).not.toContain('dss-section');
	expect(html).not.toContain('dss-ring');
});

test('a partially priced model row shows the amount without "*" next to its pending chip', () => {
	const key = 'deepseek\u0000deepseek-v4-pro\u0000api';
	const row = {
		key, model: 'deepseek-v4-pro', modelRaw: 'deepseek-v4-pro', providerId: 'deepseek', accountType: 'api',
		sessions: 2, input: 1000, output: 100, cacheRead: 0, llmMs: 1000, displayName: 'deepseek · deepseek-v4-pro',
		costSummary: { status: 'partial', totals: [{ currency: 'CNY', amount: 1.5, exactAmount: 1, estimatedAmount: 0 }], unpricedTokens: 200, unknownRows: 0 },
	};
	const html = renderToStaticMarkup(React.createElement(ModelSection, {
		models: [row],
		modelColors: new Map([[key, 0]]),
		metric: 'cost',
		range: 30,
		totals: { tokens: 1100, cost: row.costSummary },
		sort: { key: 'cost', dir: -1 },
		onSort: () => {},
		onSortNarrow: () => {},
		onOpenPricing: () => {},
		t: makeT('zh'),
	}));
	const cost = html.match(/<span class="dss-cost-amt">([^<]*)<\/span>/);
	expect(cost).not.toBeNull();
	expect(cost[1]).toBe('¥1.50');
	expect(html).not.toContain('dss-cost-mark');
	expect(html).toContain('data-action="pricing-pending"');
	expect(html).toContain('待计价');
	expect(html).toContain('data-model-key="deepseek|deepseek-v4-pro|api"');
});

test('a fully unpriced model row keeps only the chip and says pending once', () => {
	const key = 'deepseek\u0000fixture-unpriced\u0000api';
	const row = {
		key, model: 'fixture-unpriced', modelRaw: 'fixture-unpriced', providerId: 'deepseek', accountType: 'api',
		sessions: 1, input: 1000, output: 100, cacheRead: 0, llmMs: 1000, displayName: 'deepseek · fixture-unpriced',
		costSummary: { status: 'pending', totals: [], unpricedTokens: 1100, unknownRows: 0 },
	};
	const html = renderToStaticMarkup(React.createElement(ModelSection, {
		models: [row],
		modelColors: new Map([[key, 0]]),
		metric: 'cost',
		range: 30,
		totals: { tokens: 1100, cost: row.costSummary },
		sort: { key: 'cost', dir: -1 },
		onSort: () => {},
		onSortNarrow: () => {},
		onOpenPricing: () => {},
		t: makeT('zh'),
	}));
	const cell = html.match(/<td class="c-cost">([\s\S]*?)<\/td>/);
	expect(cell).not.toBeNull();
	expect(cell[1]).toContain('data-action="pricing-pending"');
	expect(cell[1]).not.toContain('dss-cost-amt');
	// 只数文本节点：chip 的 title 属性里也有同一个词。
	expect(cell[1].split('>待计价<').length - 1).toBe(1);
});

test('both locales render every key and expose the same tr.* key set', () => {
	const zhHtml = render({ lang: 'zh' });
	const enHtml = render({ lang: 'en' });
	for (const html of [zhHtml, enHtml]) {
		expect(html).not.toContain('tr.');
		expect(html).not.toContain('trends.');
	}
	expect(enHtml).toContain('Daily cost');
	expect(enHtml).toContain('Top model');
	const keys = (dictionary) => Object.keys(dictionary).filter((key) => key.startsWith('tr.')).sort();
	expect(keys(en)).toEqual(keys(zh));
});
