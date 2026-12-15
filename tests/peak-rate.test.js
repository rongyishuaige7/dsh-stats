// 时间线高峰价时段：分时计价的模型在当天的高峰价时段铺底色，汇总高峰价花费和挪到其他时段能省多少。
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const pricing = require('../src/pricing.cjs');
const { fmtCost, identityForUsage, peakSlotsOfDay, usageCostDetail, usagePeakDetail } = require('../src/client-format.cjs');
const { dayStartMs } = require('../src/client-data.cjs');
const { timelineDayModel } = require('../src/client-timeline-model.cjs');
const { TimelineDay } = require('../src/client-timeline.cjs');
const { zh, en } = require('../src/client-locale.cjs');

const SLOT_MS = 1800000;
// A Wednesday; 10-01 is a weekday public holiday and 10-17 a Saturday.
const DATE = '2026-10-14';
const t = key => zh[key] ?? key;
const text = html => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
// Weekday peak hours 09:00–12:00 and 14:00–18:00 as half-hour slots.
const PEAK_RUNS = [[18, 24], [28, 36]];

function row(date, slot, extra = {}) {
	return {
		slot: dayStartMs(date) / SLOT_MS + slot, providerId: 'deepseek', model: 'deepseek-v4-flash', serviceTier: 'standard',
		uncached: 20000, cacheRead: 1000000, cacheWrite: 0, output: 5000, reasoning: 0, ...extra,
	};
}

function quote(usage) {
	return pricing.priceUsage(usage, identityForUsage(usage));
}

test('a peak quote says so and carries what the same usage costs off-peak', () => {
	const peak = quote(row(DATE, 20));
	expect(peak.pricing.timeOfUse).toBe('peak');
	expect(peak.pricing.offPeakAmount).toBeGreaterThan(0);
	expect(peak.pricing.offPeakAmount).toBeCloseTo(quote(row(DATE, 26)).amount, 10);

	for (const usage of [row(DATE, 26), row('2026-10-17', 20), row('2026-10-01', 20)]) {
		expect(quote(usage).pricing.timeOfUse).toBe('offPeak');
		expect(quote(usage).pricing).not.toHaveProperty('offPeakAmount');
	}
	// The August price split peak hours by the weekday clock too, but only from 08-17.
	expect(quote(row('2026-09-01', 20)).pricing).toMatchObject({ timeOfUse: 'peak' });
	expect(quote(row('2026-08-10', 20)).pricing).not.toHaveProperty('timeOfUse');
	expect(quote(row(DATE, 20, { providerId: 'anthropic', model: 'claude-sonnet-4-5' })).pricing).not.toHaveProperty('timeOfUse');
});

test('usagePeakDetail reads the split from the cost, or re-quotes a host cost recorded without it', () => {
	const usage = row(DATE, 20);
	const local = usagePeakDetail(usage, usageCostDetail(usage));
	expect(local).toMatchObject({ peak: true, providerFamily: 'deepseek' });
	expect(local.offPeakAmount).toBeCloseTo(local.amount / 2, 10);

	const { timeOfUse, offPeakAmount, ...older } = quote(usage).pricing;
	const host = { ...usage, cost: { ...quote(usage), pricing: older } };
	expect(usagePeakDetail(host, usageCostDetail(host))).toEqual(local);

	expect(usagePeakDetail(row(DATE, 26), usageCostDetail(row(DATE, 26)))).toMatchObject({ peak: false });
	expect(usagePeakDetail(row('2026-08-10', 20), usageCostDetail(row('2026-08-10', 20)))).toBe(null);
	const claude = row(DATE, 20, { providerId: 'anthropic', model: 'claude-sonnet-4-5' });
	expect(usagePeakDetail(claude, usageCostDetail(claude))).toBe(null);
	expect(usagePeakDetail(usage, { ...usageCostDetail(usage), unpricedTokens: 5 })).toBe(null);
});

test('peakSlotsOfDay marks weekday peak hours only', () => {
	const runs = slots => slots.reduce((list, on, slot) => {
		if (!on) return list;
		const last = list[list.length - 1];
		if (last && last[1] === slot) last[1] = slot + 1; else list.push([slot, slot + 1]);
		return list;
	}, []);
	const sample = row(DATE, 0);
	expect(runs(peakSlotsOfDay(sample, dayStartMs(DATE) / SLOT_MS))).toEqual(PEAK_RUNS);
	expect(peakSlotsOfDay(sample, dayStartMs('2026-10-17') / SLOT_MS).some(Boolean)).toBe(false);
	expect(peakSlotsOfDay(sample, dayStartMs('2026-10-01') / SLOT_MS).some(Boolean)).toBe(false);
});

function project(date, sessions) {
	return { id: 'p', name: 'Project P', path: '/p', stats: {}, sessions };
}

function session(id, date, slots, extra = {}) {
	return {
		id, title: 'Session ' + id, subagent: false, model: 'deepseek-v4-flash', providerId: 'deepseek', stats: {},
		slots: slots.map(slot => ({ slot: dayStartMs(date) / SLOT_MS + slot, ms: 20 * 60000 })),
		slotUsage: slots.map(slot => row(date, slot, extra)),
	};
}

// The host's per-day activity blocks for the sessions' slots.
function dayOf(date, sessions) {
	const base = dayStartMs(date) / SLOT_MS;
	const slots = [...new Set(sessions.flatMap(s => s.slots.map(row => row.slot - base)))];
	return { date, slotBlocks: slots.map(slot => ({ slot, projectId: 'p', name: 'Project P', colorIndex: 0, ms: 20 * 60000 })) };
}

function dayModel(date, sessions) {
	return timelineDayModel({ day: dayOf(date, sessions), projects: [project(date, sessions)], hidden: {}, date, colorIndexes: new Map([['p', 0]]) });
}

test('the day model shades the peak hours and sums what was billed in them', () => {
	const model = dayModel(DATE, [session('a', DATE, [20, 26]), session('b', DATE, [20, 30])]);
	const one = usageCostDetail(row(DATE, 20)).amount;
	expect(model.peak.family).toBe('deepseek');
	expect(model.peak.runs).toEqual(PEAK_RUNS);
	expect(model.peak.slots[20]).toBeCloseTo(2 * one, 10);
	expect(model.peak.slots[30]).toBeCloseTo(one, 10);
	expect(model.peak.slots[26]).toBe(0);
	expect(model.peak.amount).toBeCloseTo(3 * one, 10);
	expect(model.peak.offPeakAmount).toBeCloseTo(1.5 * one, 10);

	// Weekends and holidays have no peak hours; days without a split price have no peak part.
	expect(dayModel('2026-10-17', [session('a', '2026-10-17', [20])]).peak).toMatchObject({ runs: [], amount: 0 });
	expect(dayModel('2026-10-01', [session('a', '2026-10-01', [20])]).peak).toMatchObject({ runs: [], amount: 0 });
	const claude = session('c', DATE, [20], { providerId: 'anthropic', model: 'claude-sonnet-4-5' });
	expect(dayModel(DATE, [{ ...claude, model: 'claude-sonnet-4-5', providerId: 'anthropic' }]).peak).toBe(null);
});

const PREFS = { axis: 'full', metric: 'cost', color: 'level', activeOnly: false };

function render(date, sessions, props = {}) {
	const dictionary = props.lang === 'en' ? en : zh;
	const amount = sessions.flatMap(s => s.slotUsage).reduce((total, usage) => total + usageCostDetail(usage).amount, 0);
	return renderToStaticMarkup(React.createElement(TimelineDay, {
		timeline: { days: [dayOf(date, sessions)] },
		date,
		projects: [project(date, sessions)],
		hidden: {},
		hiddenKey: '',
		colorIndexes: new Map([['p', 0]]),
		dayCost: { status: 'exact', totals: [{ currency: 'CNY', amount, exactAmount: amount, estimatedAmount: 0 }], unpricedTokens: 0, unknownRows: 0 },
		dayTokens: 1,
		prefs: PREFS,
		setPrefs() {},
		onOpenSession() {},
		onShowAll() {},
		remote: true,
		t: key => dictionary[key] ?? key,
		...props,
	}));
}

test('the day view shades the peak hours, names them in the legend and sums the peak spend', () => {
	const html = render(DATE, [session('a', DATE, [20, 26])]);
	expect(html.match(/class="dss-tl-pk"/g)).toHaveLength(2);
	expect(html).toContain('<span class="dss-tl-pk" style="left:37.500%;width:12.500%"></span>');
	expect(html).toContain('<span class="dss-tl-pk-key"><i class="dss-tl-pk-sw"></i>DeepSeek 高峰价</span>');
	const peak = usageCostDetail(row(DATE, 20)).amount;
	const total = peak + usageCostDetail(row(DATE, 26)).amount;
	const sum = html.match(/<span class="dss-tl-sum-peak">.*?<\/b>/)[0];
	expect(text(sum)).toBe('高峰价时段 ' + fmtCost(peak) + ' · ' + Math.round(peak / total * 100) + '%');
	expect(html).toContain('id="dss-tl-peak-tip"');

	const english = render(DATE, [session('a', DATE, [20])], { lang: 'en' });
	expect(english).toContain('DeepSeek peak rate');
	expect(english).toContain('Peak-rate hours');
});

test('off-peak-only days keep the shading but skip the summary; weekends show neither', () => {
	const offPeak = render(DATE, [session('a', DATE, [26])]);
	expect(offPeak).toContain('dss-tl-pk-key');
	expect(offPeak).not.toContain('dss-tl-sum-peak');
	const weekend = render('2026-10-17', [session('a', '2026-10-17', [20])]);
	expect(weekend).not.toContain('dss-tl-pk');
	expect(weekend).not.toContain('dss-tl-sum-peak');
});

test('the info tip spells out the hours, the multiple and what moving would save', () => {
	const html = render(DATE, [session('a', DATE, [20, 30])]);
	const amount = dayModel(DATE, [session('a', DATE, [20, 30])]).peak.amount;
	const tip = html.match(/<span class="dss-info-tip" role="tooltip" id="dss-tl-peak-tip">([^<]*)<\/span>/)[1];
	expect(tip).toBe('DeepSeek 工作日 09:00–12:00、14:00–18:00 按高峰价计费，是其他时段的 2 倍；周末和法定节假日全天按平时价。当天这部分用量放到其他时段约少花 ' + fmtCost(amount / 2) + '。');
	const english = render(DATE, [session('a', DATE, [20])], { lang: 'en' }).match(/id="dss-tl-peak-tip">([^<]*)</)[1];
	expect(english).toMatch(/^DeepSeek bills weekdays 09:00–12:00, 14:00–18:00 at the peak rate, 2 times the other hours; .* about ¥[\d.]+ less\.$/);
});
