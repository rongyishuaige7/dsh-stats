// 缓存省下的钱：命中缓存的输入按未命中价计要多付多少，按天汇总后显示在 Token 卡和项目详情。
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const pricing = require('../src/pricing.cjs');
const { cacheSavings, fmtCost, identityForUsage, usageCacheSaving } = require('../src/client-format.cjs');
const { dayStartMs } = require('../src/client-data.cjs');
const { CacheSaved, OverviewKpis, ProjectDetailMeta } = require('../src/client-overview.cjs');
const { TrendsKpis } = require('../src/client-trends.cjs');
const { zh, en } = require('../src/client-locale.cjs');

const SLOT_MS = 1800000;
const t = key => zh[key] ?? key;
const text = html => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

function row(day, extra = {}) {
	return {
		slot: dayStartMs(day) / SLOT_MS + 30, providerId: 'deepseek', model: 'deepseek-v4-flash', serviceTier: 'standard',
		uncached: 20000, cacheRead: 1000000, cacheWrite: 0, output: 5000, reasoning: 0, ...extra,
	};
}

// The expected saving, priced the long way: every input token at the uncached rate, minus the actual quote.
function expected(usage) {
	const identity = identityForUsage(usage);
	const actual = pricing.convertCostToCny(pricing.priceUsage(usage, identity));
	const miss = pricing.convertCostToCny(pricing.priceUsage({ ...usage, uncached: usage.uncached + usage.cacheRead, cacheRead: 0 }, identity));
	return miss.amount - actual.amount;
}

test('a priced row saves the gap between the uncached and the cache-hit price', () => {
	const usage = row('2026-10-21');
	const saving = usageCacheSaving(usage);
	expect(saving.tokens).toBe(1000000);
	expect(saving.pending).toBe(0);
	expect(saving.amount).toBeGreaterThan(0);
	expect(saving.amount).toBeCloseTo(expected(usage), 10);
	// USD list prices are converted to CNY the same way the cost is.
	const anthropic = row('2026-10-21', { providerId: 'anthropic', model: 'claude-sonnet-4-5' });
	expect(usageCacheSaving(anthropic).amount).toBeCloseTo(expected(anthropic), 10);
});

test('nothing to save without cache hits, on a subscription or on free usage; unpriced rows are pending', () => {
	expect(usageCacheSaving(row('2026-10-21', { cacheRead: 0 }))).toBe(null);
	expect(usageCacheSaving(row('2026-10-21', { accountType: 'subscription' }))).toBe(null);
	expect(usageCacheSaving(row('2026-10-21', { accountType: 'free' }))).toBe(null);
	expect(usageCacheSaving(row('2026-10-21', { providerId: 'unknown-relay', model: 'mystery-model' }))).toEqual({ amount: 0, tokens: 0, pending: 1000000 });
});

test('cacheSavings sums sessions and can keep to given days', () => {
	const a = { id: 'a', model: 'deepseek-v4-flash', providerId: 'deepseek', slotUsage: [row('2026-10-20'), row('2026-10-21')] };
	const b = { id: 'b', model: 'mystery-model', providerId: 'unknown-relay', slotUsage: [row('2026-10-21', { providerId: 'unknown-relay', model: 'mystery-model', cacheRead: 300 })] };
	const one = usageCacheSaving(row('2026-10-21')).amount;
	const all = cacheSavings([a, b]);
	expect(all.amount).toBeCloseTo(2 * one, 10);
	expect(all).toMatchObject({ tokens: 2000000, pending: 300 });
	expect(cacheSavings([a, b], ['2026-10-21'])).toMatchObject({ tokens: 1000000, pending: 300 });
	expect(cacheSavings([a], ['2026-10-19'])).toEqual({ amount: 0, tokens: 0, pending: 0 });
	// A session without slot rows is priced from its totals on its last day, like its cost.
	const coarse = { id: 'c', model: 'deepseek-v4-flash', providerId: 'deepseek', updatedAt: dayStartMs('2026-10-21') + 3600000, stats: { inputTokens: 1020000, cacheRead: 1000000, outputTokens: 5000 } };
	expect(cacheSavings([coarse], ['2026-10-21']).tokens).toBe(1000000);
	expect(cacheSavings([coarse], ['2026-10-21']).amount).toBeGreaterThan(0);
});

const cost = amount => ({ status: 'exact', totals: [{ currency: 'CNY', amount, exactAmount: amount, estimatedAmount: 0 }], unpricedTokens: 0, unknownRows: 0 });
const saving = { amount: 12.345, tokens: 6.2e6, pending: 0 };

function overview(props) {
	const totals = { cost: cost(120), input: 1000, cacheRead: 900, output: 100, main: 3, subagent: 0, llmMs: 0, toolMs: 0 };
	return renderToStaticMarkup(React.createElement(OverviewKpis, { totals, previous: null, activeDays: 1, dayMode: true, prevDate: null, pending: null, onPending() {}, t, ...props }));
}

test('the Token card follows the hit rate with the saving and explains it on hover', () => {
	const html = overview({ saving });
	expect(html).toContain('命中 90%<span class="dss-saved" tabindex="0">省 ¥12.35</span>');
	expect(overview({ saving: { amount: 0, tokens: 0, pending: 5 } })).not.toContain('dss-saved');
	expect(overview({ saving: null })).not.toContain('dss-saved');

	const trends = renderToStaticMarkup(React.createElement(TrendsKpis, {
		totals: { cost: cost(120), input: 1000, cacheRead: 900, output: 100, days: 7, activeDays: 3 },
		previous: null, range: 7, activeDays: 3, models: [], metric: 'cost', pending: null, saving, onOpenPricing() {}, t,
	}));
	expect(trends).toContain('<span class="dss-saved" tabindex="0">省 ¥12.35</span>');
});

test('the hover text states the basis and leaves pending usage out', () => {
	let tipHtml = null;
	const shown = [];
	globalThis.document = {
		getElementById: () => null,
		createElement: () => ({ classList: { add() {}, remove() {} }, style: {}, getBoundingClientRect: () => ({ width: 0, height: 0 }) }),
		body: { appendChild(el) { shown.push(el); } },
	};
	globalThis.window = { innerWidth: 1000, innerHeight: 800 };
	try {
		const node = CacheSaved({ saving: { ...saving, pending: 10 }, t });
		node.props.onMouseEnter({ type: 'mouseenter', clientX: 0, clientY: 0 });
		tipHtml = shown[0].innerHTML;
	} finally {
		delete globalThis.document;
		delete globalThis.window;
	}
	expect(text(tipHtml)).toBe('命中缓存的 6.2M 输入 Token，按未命中价计要多付 ¥12.35。按用量发生时的价格估算，待计价的用量不算在内。');
	const english = renderToStaticMarkup(React.createElement(CacheSaved, { saving, t: key => en[key] ?? key }));
	expect(english).toContain('Saved ¥12.35');
});

test('the project detail shows its own saving right after the cache hit', () => {
	const sessions = [{ id: 'a', model: 'deepseek-v4-flash', providerId: 'deepseek', stats: {}, slotUsage: [row('2026-10-21')] }];
	const html = renderToStaticMarkup(React.createElement(ProjectDetailMeta, { project: { id: 'p', stats: { cacheHitPct: 98 }, sessions }, t }));
	const amount = fmtCost(usageCacheSaving(row('2026-10-21')).amount);
	expect(text(html)).toMatch(new RegExp('^缓存命中 98% 缓存省 ' + amount.replace('.', '\\.') + ' 轮 / 步'));
	expect(html).toContain('<b class="dss-saved-amount" tabindex="0">' + amount + '</b>');
	const none = renderToStaticMarkup(React.createElement(ProjectDetailMeta, { project: { id: 'p', stats: { cacheHitPct: 0 }, sessions: [] }, t }));
	expect(none).not.toContain('缓存省');
});
