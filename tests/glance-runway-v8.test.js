import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { balanceGlance, glanceView, normalizeGlance, withTodaySpend } = require('../src/client-glance.cjs');
const { accountRunway } = require('../src/client-balance-model.cjs');
const { AccountRow } = require('../src/client-balance.cjs');
const { providerSpend, dayStartMs } = require('../src/client-data.cjs');
const { zh, en } = require('../src/client-locale.cjs');

const SLOT_MS = 1800000;
const TODAY = '2026-10-21';
const NOW = Date.parse('2026-10-21T10:00:00+08:00');
const BEIJING = { offsetMinutes: 480 };
const t = key => zh[key] ?? key;
const tEn = key => en[key] ?? key;

function day(offset) {
	return new Date(Date.parse(TODAY + 'T00:00:00Z') - offset * 864e5).toISOString().slice(0, 10);
}

function usageRow(date, amount, currency = 'CNY') {
	return {
		slot: dayStartMs(date) / SLOT_MS + 20,
		uncached: 1000, output: 100, cacheRead: 0, cacheWrite: 0, reasoning: 0,
		cost: { status: 'exact', amount, currency, unpricedTokens: 0 },
	};
}

function balAccount(overrides = {}) {
	return {
		id: 'deepseek-official', displayName: 'DeepSeek', providerFamily: 'deepseek', mode: 'balance', adapter: 'deepseek-balance',
		status: 'ok', stale: false, fetchedAt: NOW, lastSuccessAt: NOW, errorCode: null, missingCredential: null, actionUrl: null,
		balance: { currency: 'CNY', remaining: 60, used: null, total: null, toppedUp: null, granted: null, unlimited: false },
		plan: null, windows: [], ...overrides,
	};
}

function subAccount(id, name, remainingPercent, windowKind = 'weekly') {
	return {
		id, displayName: name, providerFamily: 'anthropic', mode: 'subscription', adapter: 'sub',
		status: 'ok', stale: false, fetchedAt: NOW, lastSuccessAt: NOW, balance: null, plan: 'Pro',
		windows: [{ kind: windowKind, usedPercent: 100 - remainingPercent, remainingPercent, resetsAt: NOW + 3600000 }],
	};
}

test('balanceGlance promotes tight subscription quotas to warn/danger and renders them in glanceView', () => {
	const data = {
		generatedAt: NOW,
		accounts: [
			balAccount(),
			subAccount('healthy', 'Healthy Sub', 85),
			subAccount('tight-warn', 'MiniMax Coding', 14, 'session'),
			subAccount('tight-danger', 'Kimi Coding', 3.4, 'weekly'),
		],
	};
	const glance = balanceGlance(data, {}, null, { todaySpend: { date: TODAY, amount: 18.6, partial: false } });
	expect(glance.tone).toBe('danger');
	expect(glance.quotas).toHaveLength(2);
	expect(glance.quotas.map(q => [q.id, q.kind])).toEqual([
		['tight-warn', 'quotaWarn'],
		['tight-danger', 'quotaDanger'],
	]);
	expect(glance.today).toEqual({ date: TODAY, amount: 18.6, partial: false });

	const view = glanceView(glance, t, NOW, BEIJING);
	expect(view.rows).toContainEqual(['MiniMax Coding', '本时段 剩余 14% · 额度紧张']);
	expect(view.rows).toContainEqual(['Kimi Coding', '本周 剩余 3.4% · 额度将用完']);
	expect(view.rows).toContainEqual(['今日预估', '¥18.60']);

	// Yesterday's spend snapshot is NOT shown on the next Beijing day.
	const nextDayView = glanceView(glance, t, NOW + 86400000, BEIJING);
	expect(nextDayView.rows.some(r => r[0] === '今日预估')).toBe(false);
});

test('withTodaySpend attaches today spend to existing glance or builds a lightweight today-only glance', () => {
	const fresh = withTodaySpend(null, { date: TODAY, amount: 9.2, partial: true }, NOW);
	expect(fresh.tone).toBe('ok');
	expect(fresh.rows).toEqual([]);
	expect(fresh.today).toEqual({ date: TODAY, amount: 9.2, partial: true });

	const view = glanceView(fresh, t, NOW, BEIJING);
	expect(view.title).toBe('今日用量 · 10:00');
	expect(view.rows).toEqual([['今日预估', '¥9.20*']]);

	const viewNamed = glanceView(fresh, tEn, NOW, { named: true, ...BEIJING });
	expect(viewNamed.title).toBe('Usage · Today 10:00');
	expect(viewNamed.rows).toEqual([["Today's est.", '¥9.20*']]);

	// Malformed quotas/today in storage are safely stripped by normalizeGlance.
	const bad = normalizeGlance({ at: NOW, rows: [], quotas: [{ id: 'x', kind: 'invalid' }], today: { date: 'bad', amount: -1 } });
	expect(bad).toEqual({ at: NOW, tone: 'ok', rows: [] });
});

test('accountRunway falls back to 30-day average when 7-day active days < 3 and labels the basis honestly', () => {
	// Only 1 active day in last 7 days (day 1), plus 3 active days earlier in last 30 days (days 10, 15, 20).
	// Total 30d spend = ¥60 -> ¥2/day; remaining ¥60 -> 30 days (windowDays: 30).
	const sessions = [{
		id: 's1', providerId: 'deepseek-official', model: 'deepseek-v4-flash', updatedAt: dayStartMs(TODAY),
		stats: { inputTokens: 4000, outputTokens: 400 },
		slotUsage: [
			usageRow(day(1), 15),
			usageRow(day(10), 15),
			usageRow(day(15), 15),
			usageRow(day(20), 15),
		],
	}];
	const spend7 = providerSpend([{ id: 'p', name: 'P', sessions }], TODAY, 7);
	const spend30 = providerSpend([{ id: 'p', name: 'P', sessions }], TODAY, 30);

	// 7-day alone returns null (<3 active days).
	expect(accountRunway(balAccount(), spend7)).toBeNull();
	// With 30-day fallback returns windowDays: 30.
	const rw = accountRunway(balAccount(), spend7, spend30);
	expect(rw).toEqual({
		days: 30,
		whole: 30,
		kind: 'days',
		warn: false,
		total: 60,
		perDay: 2,
		currency: 'CNY',
		windowDays: 30,
	});

	// Rendered row explicitly labels the 30-day basis in both ZH and EN.
	const zhHtml = renderToStaticMarkup(React.createElement('ul', null, React.createElement(AccountRow, {
		account: balAccount(), alerts: {}, spend: spend7, spendFallback: spend30, onAlertChange() {}, now: NOW, t,
	})));
	expect(zhHtml).toContain('约可用 30 天（近 30 天口径）');

	const enHtml = renderToStaticMarkup(React.createElement('ul', null, React.createElement(AccountRow, {
		account: balAccount(), alerts: {}, spend: spend7, spendFallback: spend30, onAlertChange() {}, now: NOW, t: tEn,
	})));
	expect(enHtml).toContain('About 30 days left (30d basis)');

	// If even 30 days has <3 active days, stay hidden (never fabricate).
	const sparseSessions = [{
		id: 's2', providerId: 'deepseek-official', model: 'deepseek-v4-flash', updatedAt: dayStartMs(TODAY),
		stats: { inputTokens: 2000, outputTokens: 200 },
		slotUsage: [usageRow(day(1), 10), usageRow(day(20), 10)],
	}];
	const sparse7 = providerSpend([{ id: 'p', name: 'P', sessions: sparseSessions }], TODAY, 7);
	const sparse30 = providerSpend([{ id: 'p', name: 'P', sessions: sparseSessions }], TODAY, 30);
	expect(accountRunway(balAccount(), sparse7, sparse30)).toBeNull();
});
