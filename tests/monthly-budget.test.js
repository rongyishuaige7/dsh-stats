import { createRequire } from 'node:module';
import { mkdtempSync, mkdirSync, readFileSync, statSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { monthlyBudget } from '../src/budget-store.js';
import { TYPERT } from '../src/typert-host.js';
import { StatsService } from '../src/index.js';

const require = createRequire(import.meta.url);
const React = require('react');
const { renderToStaticMarkup } = require('react-dom/server');
const { budgetProgress, normalizeMonthlyBudget, validateBudgetAmount } = require('../src/monthly-budget.cjs');
const { createBudgetSync } = require('../src/client-budget-sync.cjs');
const { budgetRemote } = require('../src/client-remote.cjs');
const { OverviewKpis } = require('../src/client-overview.cjs');
const { zh, en } = require('../src/client-locale.cjs');

const homes = [];
function home() {
	const dir = mkdtempSync(join(tmpdir(), 'dss-budget-'));
	homes.push(dir);
	return dir;
}
const previousDshHome = process.env.DSH_HOME;
afterEach(() => {
	if (previousDshHome === undefined) delete process.env.DSH_HOME;
	else process.env.DSH_HOME = previousDshHome;
	while (homes.length) rmSync(homes.pop(), { recursive: true, force: true });
});

const file = dir => join(dir, 'plugins', 'dsh-stats', 'monthly-budget.json');
const rpc = TYPERT.invocations.find(row => row.method === 'budget');

test('budget validation, normalization and progress tones work cleanly', () => {
	expect(validateBudgetAmount('')).toEqual({ kind: 'empty' });
	expect(validateBudgetAmount('  500,000.5 ')).toEqual({ kind: 'ok', amount: 500000.5 });
	expect(validateBudgetAmount('0')).toEqual({ kind: 'invalid' });
	expect(validateBudgetAmount('12.345')).toEqual({ kind: 'invalid' });
	expect(normalizeMonthlyBudget({ amount: 300, currency: 'CNY' })).toEqual({ amount: 300, currency: 'CNY' });
	expect(normalizeMonthlyBudget({ amount: 300, currency: 'USD' })).toBeNull();

	const summary = (amount, status = 'exact', unpricedTokens = 0) => ({
		status, totals: [{ currency: 'CNY', amount }], unpricedTokens, unknownRows: 0,
	});
	expect(budgetProgress(summary(200), null)).toBeNull();
	expect(budgetProgress(summary(200), { amount: 500, currency: 'CNY' })).toMatchObject({
		spent: 200, limit: 500, pct: 40, barPct: 40, tone: 'ok', over: 0, partial: false,
	});
	expect(budgetProgress(summary(450), { amount: 500, currency: 'CNY' })).toMatchObject({
		pct: 90, tone: 'warn', over: 0,
	});
	expect(budgetProgress(summary(620, 'partial', 1000), { amount: 500, currency: 'CNY' })).toMatchObject({
		pct: 124, barPct: 100, tone: 'danger', over: 120, partial: true,
	});
});

test('host budget store persists atomically, honours cleared state on merge, and validates input', () => {
	const dir = home();
	expect(monthlyBudget(dir)).toEqual({ revision: 0, budget: null });

	const saved = monthlyBudget(dir, { action: 'set', budget: { amount: 800, currency: 'CNY' } });
	expect(saved).toEqual({ revision: 1, budget: { amount: 800, currency: 'CNY' } });
	expect(statSync(file(dir)).mode & 0o777).toBe(0o600);
	rpc.result.schema.parse(saved);

	// Merge never overwrites an existing host budget.
	expect(monthlyBudget(dir, { action: 'merge', budget: { amount: 200, currency: 'CNY' } })).toEqual(saved);

	// Clearing marks cleared:true so an older browser handover cannot resurrect it.
	const cleared = monthlyBudget(dir, { action: 'set', budget: null });
	expect(cleared).toEqual({ revision: 2, budget: null });
	expect(JSON.parse(readFileSync(file(dir), 'utf8')).cleared).toBe(true);
	expect(monthlyBudget(dir, { action: 'merge', budget: { amount: 200, currency: 'CNY' } })).toEqual(cleared);

	// Invalid payloads & corrupt files.
	expect(() => monthlyBudget(dir, { action: 'set', budget: { amount: -1, currency: 'CNY' } })).toThrow('budget-entry-invalid');
	expect(() => monthlyBudget(dir, { action: 'drop' })).toThrow('budget-action-invalid');
	mkdirSync(join(dir, 'plugins', 'dsh-stats'), { recursive: true });
	writeFileSync(file(dir), '{broken');
	expect(monthlyBudget(dir)).toEqual({ revision: 0, budget: null });
});

test('StatsService.budget and budgetRemote handle both modern and legacy hosts', async () => {
	const dir = home();
	process.env.DSH_HOME = dir;
	const service = Object.create(StatsService.prototype);
	expect(await service.budget()).toEqual({ revision: 0, budget: null });
	expect(await service.budget({ action: 'set', budget: { amount: 600, currency: 'CNY' } })).toEqual({ revision: 1, budget: { amount: 600, currency: 'CNY' } });

	expect(await budgetRemote({}, { action: 'get' })).toBeNull();
	expect(await budgetRemote({ budget: async () => ({ ok: false, error: { code: 'gateway/method-unavailable' } }) }, { action: 'get' })).toBeNull();
	const boom = { code: 'gateway/internal', message: 'disk full' };
	await expect(budgetRemote({ budget: async () => ({ ok: false, error: boom }) }, { action: 'get' })).rejects.toBe(boom);
});

test('createBudgetSync hands over local budget once and falls back to browser storage on older hosts', async () => {
	const dir = home();
	let local = { amount: 400, currency: 'CNY' };
	let hostVal = undefined;
	const sync = createBudgetSync(req => Promise.resolve(monthlyBudget(dir, req)), {
		readLocal: () => local,
		saveLocal: v => { local = v; },
		clearLocal: () => { local = null; },
		onHostBudget: v => { hostVal = v; },
	});
	await sync.visit();
	expect(local).toBeNull();
	expect(hostVal).toEqual({ amount: 400, currency: 'CNY' });
	await expect(sync.edit({ amount: 900, currency: 'CNY' }, { host: hostVal, value: hostVal })).resolves.toBe('host');
	expect(monthlyBudget(dir).budget).toEqual({ amount: 900, currency: 'CNY' });

	// Older host returning null falls back cleanly to browser localStorage.
	let fallbackLocal = null;
	let fallbackHost = undefined;
	const fallbackSync = createBudgetSync(() => Promise.resolve(null), {
		readLocal: () => fallbackLocal,
		saveLocal: v => { fallbackLocal = v; },
		clearLocal: () => { fallbackLocal = null; },
		onHostBudget: v => { fallbackHost = v; },
	});
	await fallbackSync.visit();
	await expect(fallbackSync.edit({ amount: 350, currency: 'CNY' }, { host: fallbackHost, value: fallbackLocal })).resolves.toBe('local');
	expect(fallbackLocal).toEqual({ amount: 350, currency: 'CNY' });
});

test('OverviewKpis renders subtle budget button/progress bar only in month mode', () => {
	const totals = {
		main: 4, subagent: 0, llmMs: 60000, toolMs: 10000,
		input: 100000, output: 10000, cacheRead: 80000,
		cost: { status: 'exact', totals: [{ currency: 'CNY', amount: 460 }], unpricedTokens: 0, unknownRows: 0 },
	};
	const monthCompare = { month: '2026-10', previous: '2026-09', toDate: true, days: 21, from: '2026-10-01', to: '2026-10-21', prevFrom: '2026-09-01', prevTo: '2026-09-21' };
	const t = k => zh[k] ?? k;

	// Day mode never shows budget UI.
	const dayHtml = renderToStaticMarkup(React.createElement(OverviewKpis, {
		totals, dayMode: true, devMs: 70000, budget: { amount: 500, currency: 'CNY' }, onBudgetChange() {}, t,
	}));
	expect(dayHtml).not.toContain('budget-edit');

	// Month mode without budget shows quiet "设置预算" link.
	const unsetHtml = renderToStaticMarkup(React.createElement(OverviewKpis, {
		totals, dayMode: false, monthCompare, activeDays: 10, devMs: 70000, budget: null, onBudgetChange() {}, t,
	}));
	expect(unsetHtml).toContain('data-action="budget-edit"');
	expect(unsetHtml).toContain('设置预算');
	expect(unsetHtml).not.toContain('dss-budget-bar');

	// Month mode at 92% shows warn progress bar.
	const warnHtml = renderToStaticMarkup(React.createElement(OverviewKpis, {
		totals, dayMode: false, monthCompare, activeDays: 10, devMs: 70000, budget: { amount: 500, currency: 'CNY' }, onBudgetChange() {}, t,
	}));
	expect(warnHtml).toContain('月预算 ¥500.00 · 已用 92%');
	expect(warnHtml).toContain('class="dss-budget-bar is-warn"');

	// Month mode over budget shows danger bar + overage in EN too.
	const overHtml = renderToStaticMarkup(React.createElement(OverviewKpis, {
		totals, dayMode: false, monthCompare, activeDays: 10, devMs: 70000, budget: { amount: 400, currency: 'CNY' }, onBudgetChange() {}, t: k => en[k] ?? k,
	}));
	expect(overHtml).toContain('Budget ¥400.00 · over by ¥60.00');
	expect(overHtml).toContain('class="dss-budget-bar is-danger"');
});
