// Panel side of the host alert store: visits, handover and edits made before or after the host answers.
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { balanceAlerts } from '../src/alerts-store.js';

const require = createRequire(import.meta.url);
const { createAlertSync } = require('../src/client-alert-sync.cjs');
const { ALERT_LIMIT, alertsFull } = require('../src/balance-alerts.cjs');

const homes = [];
afterEach(() => { while (homes.length) rmSync(homes.pop(), { recursive: true, force: true }); });

// A host store backed by the real file store; `hold` keeps answers until released.
function hostStore() {
	const dir = mkdtempSync(join(tmpdir(), 'dss-alert-sync-'));
	homes.push(dir);
	const held = [];
	const host = {
		dir, calls: [], hold: false, fail: null,
		store(request) {
			host.calls.push(request.action);
			const answer = () => {
				if ([].concat(host.fail).includes(request.action)) return Promise.reject(new Error('alerts-failed'));
				return Promise.resolve(balanceAlerts(dir, request));
			};
			if (!host.hold) return answer();
			return new Promise((resolve, reject) => held.push(() => answer().then(resolve, reject)));
		},
		release() { host.hold = false; while (held.length) held.shift()(); },
	};
	return host;
}

// The browser side: localStorage and the lines on screen.
function browser(local = {}) {
	const page = { local: { ...local }, host: null, shown: [] };
	page.hooks = {
		readLocal: () => ({ ...page.local }),
		saveLocal: (next) => { page.local = { ...next }; },
		clearLocal: () => { page.local = {}; },
		onHostLines: (lines) => { page.host = lines; page.shown.push(lines); },
	};
	page.lines = () => page.host || page.local;
	page.view = () => ({ host: page.host, lines: page.lines() });
	return page;
}

const cny = (amount) => ({ amount, currency: 'CNY' });

test('a visit hands browser lines over once and shows the host lines', async () => {
	const host = hostStore();
	balanceAlerts(host.dir, { action: 'set', id: 'deepseek-official', alert: cny(200) });
	const page = browser({ 'deepseek-official': cny(1), openrouter: cny(5) });
	const sync = createAlertSync(host.store, page.hooks);
	await sync.visit();
	expect(page.local).toEqual({});
	expect(page.host).toEqual({ 'deepseek-official': cny(200), openrouter: cny(5) });
	await sync.visit();
	expect(host.calls).toEqual(['merge', 'get']);
});

test('an edit made before the host answers waits for it and lands on the host', async () => {
	const host = hostStore();
	balanceAlerts(host.dir, { action: 'set', id: 'deepseek-official', alert: cny(200) });
	const page = browser({ 'deepseek-official': cny(200) });
	const sync = createAlertSync(host.store, page.hooks);
	host.hold = true;
	const visit = sync.visit();
	// The user lowers the line while the visit's read is still out.
	const saved = sync.edit('deepseek-official', cny(50), page.view());
	expect(page.lines()).toEqual({ 'deepseek-official': cny(50) });
	host.release();
	await visit;
	await expect(saved).resolves.toBe('host');
	expect(host.calls).toEqual(['merge', 'set']);
	// The late visit answer (still 200) never replaced the edit on screen.
	expect(page.shown.some((lines) => lines?.['deepseek-official']?.amount === 200)).toBe(false);
	expect(page.host).toEqual({ 'deepseek-official': cny(50) });
	expect(balanceAlerts(host.dir).entries).toEqual([{ id: 'deepseek-official', amount: 50, currency: 'CNY' }]);
	expect(page.local).toEqual({});
});

test('after a failed read, an edit reads the host again before saving', async () => {
	const host = hostStore();
	const page = browser({ openrouter: cny(5) });
	const sync = createAlertSync(host.store, page.hooks);
	host.fail = 'merge';
	await expect(sync.visit()).rejects.toThrow('alerts-failed');
	expect(page.host).toBeNull();
	host.fail = null;
	await expect(sync.edit('deepseek-official', cny(30), page.view())).resolves.toBe('host');
	expect(host.calls).toEqual(['merge', 'merge', 'set']);
	expect(balanceAlerts(host.dir).entries.map((entry) => entry.id)).toEqual(['deepseek-official', 'openrouter']);
	expect(page.local).toEqual({});
});

test('a host without the store keeps lines in this browser', async () => {
	const page = browser({ openrouter: cny(5) });
	const sync = createAlertSync(async () => null, page.hooks);
	expect(await sync.visit()).toBeNull();
	expect(page.host).toBeNull();
	await expect(sync.edit('deepseek-official', cny(30), page.view())).resolves.toBe('local');
	expect(page.host).toBeNull();
	expect(page.local).toEqual({ openrouter: cny(5), 'deepseek-official': cny(30) });
	await expect(sync.edit('openrouter', null, page.view())).resolves.toBe('local');
	expect(page.local).toEqual({ 'deepseek-official': cny(30) });
});

test('a failed save shows what the host kept, or undoes the edit when the host cannot answer', async () => {
	const host = hostStore();
	balanceAlerts(host.dir, { action: 'set', id: 'deepseek-official', alert: cny(200) });
	const page = browser();
	const sync = createAlertSync(host.store, page.hooks);
	await sync.visit();
	host.fail = 'set';
	// The refusal arrives once the host's line is back on screen, so the
	// popover's message and the restored line show together.
	await expect(sync.edit('deepseek-official', cny(50), page.view())).rejects.toThrow('alerts-failed');
	expect(page.host).toEqual({ 'deepseek-official': cny(200) });

	// The host can neither save nor answer: the edit is undone on screen.
	host.fail = ['set', 'get'];
	const clearing = sync.edit('deepseek-official', null, page.view());
	expect(page.host).toEqual({});
	await expect(clearing).rejects.toThrow('alerts-failed');
	expect(page.host).toEqual({ 'deepseek-official': cny(200) });
	expect(host.calls.slice(-2)).toEqual(['set', 'get']);
});

test('a second edit before an old host answers still stays in this browser', async () => {
	let release;
	const gate = new Promise((resolve) => { release = resolve; });
	const page = browser();
	const sync = createAlertSync(() => gate.then(() => null), page.hooks);
	const visit = sync.visit();
	const first = sync.edit('deepseek-official', cny(30), page.view());
	// The first edit is on screen already; the host has not answered yet.
	const second = sync.edit('openrouter', cny(5), page.view());
	release();
	await visit;
	await expect(first).resolves.toBe('local');
	await expect(second).resolves.toBe('local');
	expect(page.local).toEqual({ 'deepseek-official': cny(30), openrouter: cny(5) });
	expect(page.host).toBeNull();
});

test('a full host store refuses a new line with a code the panel can name', async () => {
	const host = hostStore();
	for (let index = 0; index < ALERT_LIMIT; index++) balanceAlerts(host.dir, { action: 'set', id: 'route-' + index, alert: cny(1) });
	const page = browser();
	const sync = createAlertSync(host.store, page.hooks);
	await sync.visit();
	const refusal = await sync.edit('deepseek-official', cny(50), page.view()).catch((error) => error);
	// The host's message survives the gateway, which wraps it as gateway/internal.
	expect(alertsFull(refusal)).toBe(true);
	expect(alertsFull({ code: 'gateway/internal', message: refusal.message })).toBe(true);
	expect(alertsFull(new Error('alerts-failed'))).toBe(false);
	expect(alertsFull(null)).toBe(false);
	expect(page.host['deepseek-official']).toBeUndefined();
	// Changing a line the host already keeps still works.
	await expect(sync.edit('route-0', cny(2), page.view())).resolves.toBe('host');
});
