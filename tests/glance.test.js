import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { balanceGlance, createGlanceStore, glanceView, normalizeGlance, peakStatus } = require('../src/client-glance.cjs');
const { zh, en } = require('../src/client-locale.cjs');
const { StatsTrigger } = require('../src/client.cjs').__test;

const NOW = Date.parse('2026-12-21T10:00:00+08:00'); // Monday, peak hours
const t = (key) => zh[key] ?? key;

function account(overrides = {}) {
	return {
		id: 'deepseek-official', displayName: 'DeepSeek', providerFamily: 'deepseek', mode: 'balance', adapter: 'deepseek-balance',
		status: 'ok', stale: false, fetchedAt: NOW, lastSuccessAt: NOW, errorCode: null, missingCredential: null, actionUrl: null,
		balance: { currency: 'CNY', remaining: 25, used: null, total: null, toppedUp: null, granted: null, unlimited: false },
		plan: null, windows: [], ...overrides,
	};
}
const balance = (fields) => ({ currency: 'CNY', remaining: 25, used: null, total: null, toppedUp: null, granted: null, unlimited: false, ...fields });
// 70 CNY over the last 7 days: 10 a day, so 25 lasts 2.5 days.
const spend = new Map([['deepseek-official', { amounts: { CNY: 70 }, unpricedTokens: 0, days: new Set(['a', 'b', 'c']), incomplete: false }]]);

test('the glance keeps readable balances and names why the trigger shows a dot', () => {
	const data = { generatedAt: NOW, accounts: [
		account(),
		account({ id: 'openrouter', displayName: 'OpenRouter', providerFamily: 'openrouter', balance: balance({ currency: 'USD', remaining: 3 }) }),
		account({ id: 'moonshotai-cn', displayName: 'Moonshot', providerFamily: 'moonshot', balance: balance({ remaining: 0 }) }),
		account({ id: 'kimi-coding', mode: 'subscription', balance: null }),
		account({ id: 'unlimited', balance: balance({ unlimited: true }) }),
		account({ id: 'unread', status: 'unauthorized', balance: null }),
	] };
	const glance = balanceGlance(data, { openrouter: { amount: 5, currency: 'USD' } }, spend);
	expect(glance).toEqual({ at: NOW, tone: 'danger', rows: [
		{ id: 'deepseek-official', name: 'DeepSeek', family: 'deepseek', currency: 'CNY', remaining: 25, kind: 'runway', days: 2 },
		{ id: 'openrouter', name: 'OpenRouter', family: 'openrouter', currency: 'USD', remaining: 3, kind: 'low', days: null },
		{ id: 'moonshotai-cn', name: 'Moonshot', family: 'moonshot', currency: 'CNY', remaining: 0, kind: 'out', days: null },
	] });
	expect(balanceGlance({ generatedAt: NOW, accounts: [account()] }, {}, null).tone).toBe('ok');
	expect(balanceGlance({ generatedAt: NOW, accounts: [account()] }, {}, spend).tone).toBe('warn');
	expect(balanceGlance(null, {}, spend)).toBeNull();
	expect(balanceGlance({ accounts: [] }, {}, spend)).toBeNull();
});

test('a stored glance is checked before the trigger trusts it', () => {
	expect(normalizeGlance(null)).toBeNull();
	expect(normalizeGlance({ at: 'x', rows: [] })).toBeNull();
	const stored = { at: NOW, tone: 'danger', rows: [
		{ id: 'a', name: 'A', family: 'deepseek', currency: 'CNY', remaining: 1, kind: 'bogus', days: null },
		{ id: 'b', name: 'B', family: 'deepseek', currency: 'CNY', remaining: '1', kind: null, days: null },
		{ id: 'c', name: 'C', family: 'deepseek', currency: 'CNY', remaining: 1, kind: null, days: null, extra: true },
	] };
	// The tone is recomputed from the rows that survive, never read from storage.
	expect(normalizeGlance(stored)).toEqual({ at: NOW, tone: 'ok', rows: [{ id: 'c', name: 'C', family: 'deepseek', currency: 'CNY', remaining: 1, kind: null, days: null }] });
	const store = createGlanceStore(stored);
	const seen = [];
	store.subscribe(() => seen.push(store.getSnapshot().tone));
	store.set({ at: NOW, rows: [{ id: 'x', name: 'X', family: 'zai', currency: 'CNY', remaining: 0, kind: 'out', days: null }] });
	expect(seen).toEqual(['danger']);
});

test('the DeepSeek peak state follows the bundled calendar, weekends and holidays', () => {
	expect(peakStatus(NOW)).toEqual({ peak: true, until: Date.parse('2026-12-21T12:00:00+08:00') });
	expect(peakStatus(Date.parse('2026-12-21T12:30:00+08:00'))).toEqual({ peak: false, until: Date.parse('2026-12-21T14:00:00+08:00') });
	expect(peakStatus(Date.parse('2026-12-19T10:00:00+08:00'))).toEqual({ peak: false, until: Date.parse('2026-12-21T09:00:00+08:00') });
	expect(peakStatus(Date.parse('2026-10-01T10:00:00+08:00'))).toEqual({ peak: false, until: Date.parse('2026-10-08T09:00:00+08:00') });
	expect(peakStatus(NaN)).toBeNull();
});

test('the quick view lists the last read with its time and adds the peak state for DeepSeek wallets', () => {
	const glance = balanceGlance({ generatedAt: NOW - 3600000, accounts: [account(), account({ id: 'openrouter', displayName: 'OpenRouter', providerFamily: 'openrouter', balance: balance({ currency: 'USD', remaining: 3 }) })] }, {}, spend);
	expect(glanceView(glance, t, NOW)).toEqual({ title: '余额 · 09:00', rows: [
		['DeepSeek', '¥25.00 · 约可用 2 天'],
		['OpenRouter', '$3.00'],
		['DeepSeek 价格', '高峰价至 12:00'],
	] });
	const other = balanceGlance({ generatedAt: NOW, accounts: [account({ providerFamily: 'openrouter', balance: balance({ remaining: 0 }) })] }, {}, null);
	expect(glanceView(other, (key) => en[key] ?? key, NOW + 86400000)).toEqual({ title: 'Balances · 2026-12-21 10:00', rows: [['DeepSeek', '¥0.00 · Balance used up']] });
	expect(glanceView(null, t, NOW)).toBeNull();
});

test('the trigger shows a dot and says so only when the last read needs attention', () => {
	const render = (glance) => renderToStaticMarkup(React.createElement(StatsTrigger, {
		wide: true, t, onOpen: () => {}, useStatsOpen: () => null, useBalanceGlance: (select) => select(glance),
	}));
	const quiet = render(null);
	expect(quiet).toContain('title="用量"');
	expect(quiet).toContain('aria-label="用量"');
	expect(quiet).not.toContain('dss-trigger-dot');
	const fine = render(normalizeGlance({ at: NOW, rows: [{ id: 'a', name: 'A', family: 'deepseek', currency: 'CNY', remaining: 9, kind: null, days: null }] }));
	expect(fine).not.toContain('dss-trigger-dot');
	expect(fine).not.toContain('title=');
	const low = render(normalizeGlance({ at: NOW, rows: [{ id: 'a', name: 'A', family: 'deepseek', currency: 'CNY', remaining: 1, kind: 'low', days: null }] }));
	expect(low).toContain('<i class="dss-trigger-dot is-warn" aria-hidden="true"></i>');
	expect(low).toContain('aria-label="用量，有账户需要关注"');
	const out = render(normalizeGlance({ at: NOW, rows: [{ id: 'a', name: 'A', family: 'deepseek', currency: 'CNY', remaining: 0, kind: 'out', days: null }] }));
	expect(out).toContain('dss-trigger-dot is-danger');
	// Hosts without the glance hook still render the plain trigger.
	expect(renderToStaticMarkup(React.createElement(StatsTrigger, { wide: false, t, onOpen: () => {} }))).toContain('aria-label="用量"');
});
