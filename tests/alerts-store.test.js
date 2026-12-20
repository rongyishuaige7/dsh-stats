import { mkdtempSync, mkdirSync, readFileSync, statSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { balanceAlerts } from '../src/alerts-store.js';
import { TYPERT } from '../src/typert-host.js';
import { alertEntries, alertsFromEntries } from '../src/balance-alerts.cjs';
import { StatsService } from '../src/index.js';

const { alertsRemote } = require('../src/client-remote.cjs');
const homes = [];
function home() {
	const dir = mkdtempSync(join(tmpdir(), 'dss-alerts-'));
	homes.push(dir);
	return dir;
}
const previousDshHome = process.env.DSH_HOME;
afterEach(() => {
	if (previousDshHome === undefined) delete process.env.DSH_HOME;
	else process.env.DSH_HOME = previousDshHome;
	while (homes.length) rmSync(homes.pop(), { recursive: true, force: true });
});
const file = (dir) => join(dir, 'plugins', 'dsh-stats', 'balance-alerts.json');
const rpc = TYPERT.invocations.find((row) => row.method === 'alerts');

test('a new home has no alert lines', () => {
	expect(balanceAlerts(home())).toEqual({ revision: 0, entries: [] });
	expect(balanceAlerts(home(), { action: 'get' })).toEqual({ revision: 0, entries: [] });
});

test('set saves and clears one line per account, and every host process reads the file again', () => {
	const dir = home();
	expect(balanceAlerts(dir, { action: 'set', id: 'openrouter', alert: { amount: 5, currency: 'USD' } })).toEqual({ revision: 1, entries: [{ id: 'openrouter', amount: 5, currency: 'USD' }] });
	const saved = balanceAlerts(dir, { action: 'set', id: 'deepseek-official', alert: { amount: 200, currency: 'CNY' } });
	expect(saved).toEqual({ revision: 2, entries: [{ id: 'deepseek-official', amount: 200, currency: 'CNY' }, { id: 'openrouter', amount: 5, currency: 'USD' }] });
	expect(statSync(file(dir)).mode & 0o777).toBe(0o600);
	expect(JSON.parse(readFileSync(file(dir), 'utf8'))).toEqual({ version: 1, ...saved });
	// Another profile's host wrote the file: the next read sees it.
	writeFileSync(file(dir), JSON.stringify({ version: 1, revision: 9, entries: [{ id: 'kimi', amount: 1, currency: 'CNY' }] }));
	expect(balanceAlerts(dir, { action: 'set', id: 'kimi', alert: null })).toEqual({ revision: 10, entries: [] });
	rpc.result.schema.parse(balanceAlerts(dir));
});

test('merge hands browser lines over once; lines already on the host win', () => {
	const dir = home();
	balanceAlerts(dir, { action: 'set', id: 'deepseek-official', alert: { amount: 200, currency: 'CNY' } });
	const merged = balanceAlerts(dir, { action: 'merge', entries: [{ id: 'deepseek-official', amount: 1, currency: 'CNY' }, { id: 'openrouter', amount: 5, currency: 'USD' }] });
	expect(merged).toEqual({ revision: 2, entries: [{ id: 'deepseek-official', amount: 200, currency: 'CNY' }, { id: 'openrouter', amount: 5, currency: 'USD' }] });
	// Nothing new: no write, no revision bump.
	expect(balanceAlerts(dir, { action: 'merge', entries: [{ id: 'openrouter', amount: 9, currency: 'USD' }] }).revision).toBe(2);
});

test('a line cleared on the host is not brought back by a browser that still keeps it', () => {
	const dir = home();
	// Web hands its lines over, then clears one.
	balanceAlerts(dir, { action: 'merge', entries: [{ id: 'deepseek-official', amount: 200, currency: 'CNY' }, { id: 'openrouter', amount: 5, currency: 'USD' }] });
	balanceAlerts(dir, { action: 'set', id: 'deepseek-official', alert: null });
	expect(JSON.parse(readFileSync(file(dir), 'utf8')).cleared).toEqual(['deepseek-official']);
	// The desktop app upgrades later and hands over its own old copy.
	const merged = balanceAlerts(dir, { action: 'merge', entries: [{ id: 'deepseek-official', amount: 200, currency: 'CNY' }, { id: 'kimi', amount: 1, currency: 'CNY' }] });
	expect(merged.entries.map((entry) => entry.id)).toEqual(['kimi', 'openrouter']);
	// Setting the line again lifts the mark; the RPC result never carries it.
	const again = balanceAlerts(dir, { action: 'set', id: 'deepseek-official', alert: { amount: 50, currency: 'CNY' } });
	expect(again.entries.map((entry) => entry.id)).toEqual(['deepseek-official', 'kimi', 'openrouter']);
	expect(Object.keys(again)).toEqual(['revision', 'entries']);
	expect(JSON.parse(readFileSync(file(dir), 'utf8')).cleared).toBeUndefined();
	rpc.result.schema.parse(again);
});

test('the cleared marks keep the newest 64 and drop malformed ids', () => {
	const dir = home();
	for (let i = 0; i < 70; i++) balanceAlerts(dir, { action: 'set', id: 'acct-' + i, alert: null });
	const cleared = JSON.parse(readFileSync(file(dir), 'utf8')).cleared;
	expect(cleared).toHaveLength(64);
	expect(cleared[0]).toBe('acct-6');
	expect(cleared.at(-1)).toBe('acct-69');
	writeFileSync(file(dir), JSON.stringify({ version: 1, revision: 1, entries: [], cleared: ['ok', 'ok', '', 7, '__proto__', 'x'.repeat(129)] }));
	balanceAlerts(dir, { action: 'set', id: 'other', alert: null });
	expect(JSON.parse(readFileSync(file(dir), 'utf8')).cleared).toEqual(['ok', 'other']);
	expect(() => balanceAlerts(dir, { action: 'set', id: '__proto__', alert: null })).toThrow('alerts-entry-invalid');
});

test('invalid lines and actions are rejected without touching the file', () => {
	const dir = home();
	for (const alert of [{ amount: 0, currency: 'CNY' }, { amount: 1e9 + 1, currency: 'CNY' }, { amount: 5, currency: '' }, { amount: '5', currency: 'CNY' }]) {
		expect(() => balanceAlerts(dir, { action: 'set', id: 'x', alert })).toThrow('alerts-entry-invalid');
	}
	expect(() => balanceAlerts(dir, { action: 'set', id: '__proto__', alert: { amount: 5, currency: 'CNY' } })).toThrow('alerts-entry-invalid');
	expect(() => balanceAlerts(dir, { action: 'set', alert: null })).toThrow('alerts-entry-invalid');
	expect(() => balanceAlerts(dir, { action: 'drop' })).toThrow('alerts-action-invalid');
	expect(() => statSync(file(dir))).toThrow();
	// The RPC boundary refuses the same shapes before they reach the store.
	const request = rpc.parameters[0].codec.schema;
	expect(request.safeParse({ action: 'set', id: 'x', alert: { amount: -1, currency: 'CNY' } }).success).toBe(false);
	expect(request.safeParse({ action: 'set', id: 'x', alert: { amount: 5, currency: 'CNY', extra: true } }).success).toBe(false);
	expect(request.safeParse({ action: 'merge', entries: Array.from({ length: 65 }, (_, i) => ({ id: 'a' + i, amount: 1, currency: 'CNY' })) }).success).toBe(false);
	expect(request.safeParse(undefined).success).toBe(true);
});

test('a damaged or oversized file reads as no lines and the next save replaces it', () => {
	const dir = home();
	mkdirSync(join(dir, 'plugins', 'dsh-stats'), { recursive: true });
	writeFileSync(file(dir), '{not json');
	expect(balanceAlerts(dir)).toEqual({ revision: 0, entries: [] });
	writeFileSync(file(dir), JSON.stringify({ revision: 3, entries: [{ id: 'ok', amount: 2, currency: 'CNY' }, { id: 'bad', amount: -1, currency: 'CNY' }, null] }));
	expect(balanceAlerts(dir)).toEqual({ revision: 3, entries: [{ id: 'ok', amount: 2, currency: 'CNY' }] });
	writeFileSync(file(dir), 'x'.repeat(64 * 1024 + 1));
	expect(balanceAlerts(dir)).toEqual({ revision: 0, entries: [] });
	expect(balanceAlerts(dir, { action: 'set', id: 'ok', alert: { amount: 3, currency: 'CNY' } }).entries).toEqual([{ id: 'ok', amount: 3, currency: 'CNY' }]);
});

test('the store holds at most 64 lines', () => {
	const dir = home();
	const entries = Array.from({ length: 64 }, (_, i) => ({ id: 'acct-' + String(i).padStart(2, '0'), amount: 1, currency: 'CNY' }));
	expect(balanceAlerts(dir, { action: 'merge', entries }).entries).toHaveLength(64);
	expect(() => balanceAlerts(dir, { action: 'set', id: 'one-more', alert: { amount: 1, currency: 'CNY' } })).toThrow('alerts-full');
	expect(balanceAlerts(dir, { action: 'set', id: 'acct-00', alert: { amount: 2, currency: 'CNY' } }).entries[0]).toEqual({ id: 'acct-00', amount: 2, currency: 'CNY' });
});

test('entry lists and alert maps convert both ways', () => {
	const map = { b: { amount: 2, currency: 'USD' }, a: { amount: 1, currency: 'CNY' } };
	expect(alertEntries(map)).toEqual([{ id: 'a', amount: 1, currency: 'CNY' }, { id: 'b', amount: 2, currency: 'USD' }]);
	expect(alertsFromEntries(alertEntries(map))).toEqual(map);
	expect(alertsFromEntries([{ id: 'x', amount: 0, currency: 'CNY' }, 'junk', null])).toEqual({});
	expect(Object.getPrototypeOf(alertsFromEntries(JSON.parse('[{"id":"__proto__","amount":1,"currency":"CNY"}]')))).toBe(Object.prototype);
});

test('the alerts RPC is optional on older hosts and propagates other failures', async () => {
	expect(await alertsRemote({}, { action: 'get' })).toBeNull();
	const missing = { code: 'gateway/method-unavailable', message: 'old host' };
	expect(await alertsRemote({ alerts: async () => ({ ok: false, error: missing }) }, { action: 'get' })).toBeNull();
	const error = { code: 'gateway/internal', message: 'disk full' };
	await expect(alertsRemote({ alerts: async () => ({ ok: false, error }) }, { action: 'get' })).rejects.toBe(error);
	const value = { revision: 1, entries: [{ id: 'a', amount: 1, currency: 'CNY' }] };
	const calls = [];
	expect(await alertsRemote({ alerts: async (request) => { calls.push(request); return { ok: true, value }; } }, { action: 'get' })).toEqual(value);
	expect(calls).toEqual([{ action: 'get' }]);
	await expect(alertsRemote({ alerts: async () => ({ ok: true, value: { revision: -1, entries: [] } }) }, { action: 'get' })).rejects.toThrow('revision');
});

test('account ids that name Object.prototype members are ordinary lines', () => {
	const dir = home();
	expect(balanceAlerts(dir, { action: 'merge', entries: [{ id: 'toString', amount: 1, currency: 'CNY' }] }).entries).toEqual([{ id: 'toString', amount: 1, currency: 'CNY' }]);
	expect(balanceAlerts(dir, { action: 'set', id: 'hasOwnProperty', alert: { amount: 2, currency: 'CNY' } }).entries).toHaveLength(2);
});

test('the stats service keeps alert lines under the DSH home shared by desktop and Web', async () => {
	const dir = home();
	process.env.DSH_HOME = dir;
	const service = Object.create(StatsService.prototype);
	expect(await service.alerts()).toEqual({ revision: 0, entries: [] });
	await service.alerts({ action: 'set', id: 'deepseek-account', alert: { amount: 30, currency: 'CNY' } });
	expect(JSON.parse(readFileSync(file(dir), 'utf8')).entries).toEqual([{ id: 'deepseek-account', amount: 30, currency: 'CNY' }]);
});
