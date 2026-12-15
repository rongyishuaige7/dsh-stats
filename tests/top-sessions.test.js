// 趋势页「费用最高的会话」：范围内裁剪后的会话按当前指标排前 5，标题打开对话。
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { applyRange, dayStartMs } = require('../src/client-data.cjs');
const { topSessions, amountOf } = require('../src/client-trends-model.cjs');
const { TopSessions, TrendsView } = require('../src/client-trends.cjs');
const { zh, en } = require('../src/client-locale.cjs');

const SLOT_MS = 1800000;
const TODAY = '2026-10-21';
const t = key => zh[key] ?? key;
const text = html => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

function day(offset) {
	return new Date(Date.parse(TODAY + 'T00:00:00Z') - offset * 864e5).toISOString().slice(0, 10);
}

const cny = amount => ({ status: 'exact', amount, currency: 'CNY', exactAmount: amount, estimatedAmount: 0, unpricedTokens: 0 });

// One usage row per entry: [day offset, CNY cost, tokens].
function session(id, entries, extra = {}) {
	const slotUsage = entries.map(([offset, amount, tokens]) => ({
		slot: dayStartMs(day(offset)) / SLOT_MS + 20, uncached: tokens - 100, output: 100, cacheRead: 0, cacheWrite: 0, reasoning: 0, cost: cny(amount),
	}));
	const input = slotUsage.reduce((sum, row) => sum + row.uncached, 0);
	const output = slotUsage.reduce((sum, row) => sum + row.output, 0);
	return {
		id, title: 'session ' + id, model: 'deepseek-v4-flash', providerId: 'deepseek', updatedAt: dayStartMs(day(0)),
		stats: { inputTokens: input, outputTokens: output, uncached: input, output },
		slotUsage, slots: slotUsage.map(row => ({ slot: row.slot, ms: 20 * 60000 })), ...extra,
	};
}

function project(id, name, sessions) {
	const sum = key => sessions.reduce((total, s) => total + s.stats[key], 0);
	return { id, name, path: '/w/' + id, sessions, stats: { inputTokens: sum('inputTokens'), outputTokens: sum('outputTokens') } };
}

function fixture() {
	return [
		project('api', 'api-service', [
			session('a', [[0, 4, 1000], [1, 3, 1000]]),
			session('b', [[2, 9, 500]]),
			// Old usage falls outside a 7-day range and must not count.
			session('c', [[1, 1, 9000], [20, 50, 1000]]),
		]),
		project('docs', 'docs-site', [
			session('d', [[3, 2, 3000]]),
			session('e', [[4, 0.5, 200]]),
			session('f', [[5, 6, 100]]),
		]),
		project('kimi', 'kimi-trial', [session('g', [[0, 8, 400]])]),
	];
}

test('topSessions ranks the range-clipped sessions by cost, or by tokens on the Token metric', () => {
	const range = applyRange(fixture(), TODAY, 7);
	const byCost = topSessions(range, {}, 'cost');
	expect(byCost.count).toBe(7);
	expect(byCost.rows.map(row => row.session.id)).toEqual(['b', 'g', 'a', 'f', 'd']);
	expect(byCost.rows[2]).toMatchObject({ amount: 7, tokens: 2000, date: day(0) });
	expect(byCost.rows[0].project.id).toBe('api');
	// c keeps only its in-range day: ¥1, not ¥51.
	expect(topSessions(range, {}, 'cost', 10).rows.find(row => row.session.id === 'c').amount).toBe(1);

	expect(topSessions(range, {}, 'token').rows.map(row => row.session.id)).toEqual(['c', 'd', 'a', 'b', 'g']);
	// Hidden projects drop out of both the list and the count.
	const hidden = topSessions(range, { kimi: true }, 'cost');
	expect(hidden.count).toBe(6);
	expect(hidden.rows.map(row => row.session.id)).not.toContain('g');
});

function renderTop(props) {
	const range = applyRange(fixture(), TODAY, 7);
	const metric = props.metric || 'cost';
	const top = props.top || topSessions(range, props.hidden || {}, metric);
	// The range totals: 15.2K tokens and ¥33.5.
	const totals = { tokens: 15200, cost: { status: 'exact', totals: [{ currency: 'CNY', amount: 33.5 }], unpricedTokens: 0 } };
	return renderToStaticMarkup(React.createElement(TopSessions, {
		top, metric, range: 7, totals, colorIndexes: new Map([['api', 0], ['docs', 1], ['kimi', 2]]), onOpenSession() {}, t: props.t || t,
	}));
}

test('the section names the range, the session count and the top five share', () => {
	const html = renderTop({});
	expect(html).toContain('<h3>费用最高的会话</h3>');
	// ¥(9 + 8 + 7 + 6 + 2) of ¥33.5.
	expect(html).toContain('<span class="dss-tr-sec-note">近 7 天 7 个会话 · 前 5 个占 95.5%</span>');
	expect(text(html)).toContain('会话 模型 时长 Token 预估费用 占近 7 天');
	expect(html).toContain('<button type="button" class="dss-tr-top-title" data-action="tr-open-session" title="打开对话: session b" aria-label="打开对话: session b">session b</button>');
	expect(text(html)).toContain('api-service · ' + day(2).slice(5) + ' 周一');
	expect(html).toContain('<td class="c-meta">api-service · ' + day(2).slice(5) + ' · 500</td>');
	expect(html).toContain('<span class="dss-share-pct">26.9%</span>');

	const tokens = renderTop({ metric: 'token' });
	expect(tokens).toContain('<h3>Token 最多的会话</h3>');
	expect(tokens).toContain('前 5 个占 98.0%');
	expect(tokens).toContain('<span class="dss-share-pct">59.2%</span>');
	expect(renderTop({ t: key => en[key] ?? key })).toContain('Last 7 days · 7 sessions · top 5 make up 95.5%');
});

test('with five or fewer sessions the note just counts them, and nothing priced shows nothing', () => {
	const few = topSessions(applyRange(fixture().slice(2), TODAY, 7), {}, 'cost');
	expect(renderTop({ top: few })).toContain('<span class="dss-tr-sec-note">近 7 天 1 个会话</span>');
	expect(renderTop({ top: { count: 3, rows: [] } })).toBe('');
});

test('the title opens the conversation', () => {
	const opened = [];
	const range = applyRange(fixture(), TODAY, 7);
	const top = topSessions(range, {}, 'cost');
	const tree = TopSessions({ top, metric: 'cost', range: 7, totals: { tokens: 1, cost: { totals: [{ currency: 'CNY', amount: 33.5 }] } }, colorIndexes: new Map(), onOpenSession: s => opened.push(s.id), t });
	const find = (node, predicate) => {
		if (!node || typeof node !== 'object') return null;
		if (predicate(node)) return node;
		const kids = [].concat(node.props?.children ?? []);
		for (const kid of kids) { const hit = find(kid, predicate); if (hit) return hit; }
		return null;
	};
	const button = find(tree, node => node.props?.['data-action'] === 'tr-open-session');
	button.props.onClick();
	expect(opened).toEqual(['b']);
	expect(amountOf(top.rows[0].cost)).toBe(9);
});

test('the trends page ends with the section', () => {
	const projects = fixture();
	const html = renderToStaticMarkup(React.createElement(TrendsView, {
		projects, rangeProjects: applyRange(projects, TODAY, 7), hidden: {}, hiddenKey: '', dates: [day(5), day(4), day(3), day(2), day(1), day(0)],
		today: TODAY, prefs: { range: 7, metric: 'cost' }, setPrefs() {}, colorIndexes: new Map(), onToggle() {}, onShowAll() {}, onOpenDay() {}, onOpenPricing() {}, onOpenSession() {}, t,
	}));
	expect(html).toContain('dss-tr-top');
	expect(html.lastIndexOf('dss-tr-models')).toBeLessThan(html.indexOf('dss-tr-top'));
});
