// 余额约可用天数：近 7 天按 provider 的原币种费用，以及显示条件。
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { providerSpend, dayStartMs } = require('../src/client-data.cjs');
const { accountRunway } = require('../src/client-balance-model.cjs');
const { AccountRow } = require('../src/client-balance.cjs');
const { zh, en } = require('../src/client-locale.cjs');

const SLOT_MS = 1800000;
const TODAY = '2026-10-21';
const t = key => zh[key] ?? key;
const text = html => html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

function day(offset) {
	return new Date(Date.parse(TODAY + 'T00:00:00Z') - offset * 864e5).toISOString().slice(0, 10);
}

function row(date, cost, extra = {}) {
	return { slot: dayStartMs(date) / SLOT_MS + 20, uncached: 1000, output: 100, cacheRead: 0, cacheWrite: 0, reasoning: 0, cost, ...extra };
}

const cny = amount => ({ status: 'exact', amount, currency: 'CNY', unpricedTokens: 0 });
const usd = amount => ({ status: 'exact', amount, currency: 'USD', unpricedTokens: 0 });

function projects(sessions) {
	return [{ id: 'p', name: 'P', sessions }];
}

function session(providerId, slotUsage, extra = {}) {
	return { id: providerId + '-' + slotUsage.length, providerId, model: 'deepseek-v4-flash', updatedAt: dayStartMs(TODAY), stats: { inputTokens: 1000, outputTokens: 100 }, slotUsage, ...extra };
}

function account(overrides = {}) {
	return {
		id: 'deepseek-official', displayName: 'DeepSeek', providerFamily: 'deepseek', mode: 'balance', adapter: 'deepseek-balance',
		status: 'ok', stale: false, balance: { currency: 'CNY', remaining: 70, toppedUp: 70, granted: null, used: null, total: null, unlimited: false },
		windows: [], ...overrides,
	};
}

test('providerSpend sums native costs and token days of the last 7 days by provider', () => {
	const spend = providerSpend(projects([
		session('deepseek-official', [row(day(0), cny(5)), row(day(6), cny(3)), row(day(7), cny(100))]),
		session('openrouter', [row(day(1), usd(0.5)), row(day(2), usd(0.25), { providerId: 'OpenRouter' })]),
		session('moonshotai-cn', [row(day(1), { status: 'unpriced', amount: null, currency: null, unpricedTokens: 1100 })]),
		session('kimi', [], { updatedAt: dayStartMs(day(2)) }),
	]), TODAY, 7);
	const ds = spend.get('deepseek-official');
	expect(ds.amounts).toEqual({ CNY: 8 });
	expect([...ds.days].sort()).toEqual([day(6), day(0)]);
	expect(spend.get('openrouter').amounts).toEqual({ USD: 0.75 });
	expect(spend.get('moonshotai-cn').unpricedTokens).toBe(1100);
	expect(spend.get('kimi').incomplete).toBe(true);
});

function spendFor(providerId, entries) {
	return providerSpend(projects([session(providerId, entries)]), TODAY, 7);
}

test('accountRunway divides the balance by the 7-day daily average', () => {
	// ¥21 over 7 days = ¥3/day; ¥70 lasts 23.3 days.
	const spend = spendFor('deepseek-official', [row(day(0), cny(7)), row(day(2), cny(7)), row(day(4), cny(7))]);
	expect(accountRunway(account(), spend)).toEqual({ days: 70 / 3, whole: 23, kind: 'days', warn: false, total: 21, perDay: 3, currency: 'CNY' });
	// DeepSeek usage may carry the provider id "deepseek".
	expect(accountRunway(account(), spendFor('deepseek', [row(day(0), cny(7)), row(day(2), cny(7)), row(day(4), cny(7))])).whole).toBe(23);
	expect(accountRunway(account({ balance: { ...account().balance, remaining: 6 } }), spend)).toMatchObject({ whole: 2, warn: true });
	expect(accountRunway(account({ balance: { ...account().balance, remaining: 2 } }), spend)).toMatchObject({ kind: 'lt1', warn: true });
	expect(accountRunway(account({ balance: { ...account().balance, remaining: 300 } }), spend)).toMatchObject({ kind: 'cap', warn: false });
});

test('the DeepSeek wallet counts API-key and sign-in spend, whichever row lists it', () => {
	// ¥7 by API key and ¥14 by sign-in on three days: ¥21 over 7 days from one wallet.
	const spend = providerSpend(projects([
		session('deepseek-official', [row(day(0), cny(7))]),
		session('deepseek-account', [row(day(2), cny(7)), row(day(4), cny(7))]),
		session('openrouter', [row(day(1), cny(50))]),
	]), TODAY, 7);
	const byKey = accountRunway(account(), spend);
	expect(byKey).toMatchObject({ total: 21, perDay: 3, whole: 23 });
	const signIn = account({ id: 'deepseek-account', adapter: 'deepseek-account' });
	expect(accountRunway(signIn, spend)).toEqual(byKey);
	// Sign-in usage alone is enough for the sign-in row.
	expect(accountRunway(signIn, spendFor('deepseek-account', [row(day(0), cny(7)), row(day(2), cny(7)), row(day(4), cny(7))])).whole).toBe(23);
});

test('OpenRouter compares dollars with dollars', () => {
	const spend = spendFor('openrouter', [row(day(0), usd(1)), row(day(1), usd(1)), row(day(3), usd(1.2))]);
	const openrouter = account({ id: 'openrouter', displayName: 'OpenRouter', adapter: 'openrouter-balance', balance: { currency: 'USD', remaining: 1.9, unlimited: false } });
	expect(accountRunway(openrouter, spend)).toMatchObject({ whole: 4, total: 3.2, currency: 'USD', warn: false });
});

test('accountRunway stays hidden when the estimate would rest on too little or unpriced data', () => {
	const three = [row(day(0), cny(7)), row(day(2), cny(7)), row(day(4), cny(7))];
	expect(accountRunway(account(), spendFor('deepseek-official', three.slice(0, 2)))).toBe(null);
	expect(accountRunway(account(), spendFor('deepseek-official', [...three, row(day(1), { status: 'partial', amount: 1, currency: 'CNY', unpricedTokens: 50 })]))).toBe(null);
	expect(accountRunway(account(), spendFor('deepseek-official', [...three.slice(0, 2), row(day(1), usd(1))]))).toBe(null);
	expect(accountRunway(account(), spendFor('openrouter', three))).toBe(null);
	expect(accountRunway(account({ stale: true }), spendFor('deepseek-official', three))).toBe(null);
	expect(accountRunway(account({ balance: { ...account().balance, remaining: 0 } }), spendFor('deepseek-official', three))).toBe(null);
	expect(accountRunway(account({ balance: { ...account().balance, unlimited: true } }), spendFor('deepseek-official', three))).toBe(null);
	expect(accountRunway(account({ mode: 'subscription' }), spendFor('deepseek-official', three))).toBe(null);
	expect(accountRunway(account(), null)).toBe(null);
	const coarse = providerSpend(projects([session('deepseek-official', three), session('deepseek-official', [], { updatedAt: dayStartMs(day(1)) })]), TODAY, 7);
	expect(accountRunway(account(), coarse)).toBe(null);
});

function render(acc, spend, dictionary = zh) {
	return renderToStaticMarkup(React.createElement('ul', null, React.createElement(AccountRow, {
		account: acc, alerts: {}, spend, onAlertChange() {}, now: Date.parse(TODAY + 'T12:00:00+08:00'), t: key => dictionary[key] ?? key,
	})));
}

test('the balance row ends with the runway and explains it on hover', () => {
	const spend = spendFor('deepseek-official', [row(day(0), cny(7)), row(day(2), cny(7)), row(day(4), cny(7))]);
	const html = render(account(), spend);
	expect(html).toContain('<span class="dss-bal-runway" tabindex="0">约可用 23 天</span>');
	expect(text(html)).toContain('¥70.00 充值 ¥70.00 · 约可用 23 天');

	const low = render(account({ balance: { ...account().balance, remaining: 6 } }), spend);
	expect(low).toContain('<span class="dss-bal-runway is-warn" tabindex="0">约可用 2 天</span>');

	expect(render(account(), null)).not.toContain('dss-bal-runway');
	expect(render(account(), spend, en)).toContain('About 23 days left');
});
