import { collectAccounts, providerViews } from '../src/accounts.js';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { walletTotals, dshVersion, versionOf } from '../src/deepseek-account.js';

// The DSH packages ship in lockstep; the plugin reads the host's version from the Typert protocol package.
const HOST_VERSION = JSON.parse(readFileSync(createRequire(import.meta.url).resolve('@deepseek-ai/dsh-typert-protocol/package.json'), 'utf8')).version;

const NOW = Date.parse('2026-12-20T10:00:00+08:00');
const LINKS = { usageUrl: 'https://platform.deepseek.com/usage', topUpUrl: 'https://platform.deepseek.com/top_up' };

function accountService({ status = 'credential-stored', balance } = {}) {
	const service = {
		status,
		getState: vi.fn(async () => ({ status: service.status, links: LINKS, attempt: null })),
		getBalance: vi.fn(async () => balance === undefined
			? { status: 'ready', value: [{ currency: 'CNY', balance: '80.50' }, { currency: 'USD', balance: '1.00' }], bonusWallets: [{ currency: 'CNY', balance: '10' }] }
			: balance),
	};
	return service;
}

// Sign-in only: no API-key module is configured.
function signInContext(service, extra = {}) {
	return { settings: { describe: () => [] }, deepseekAccount: service, ...extra };
}

function deps(now = NOW) {
	return { now: () => now, fetch: vi.fn() };
}

test('a stored DeepSeek sign-in is read through the host account service', async () => {
	const service = accountService();
	const result = await collectAccounts({}, signInContext(service), { deps: deps() });
	expect(result.accounts).toHaveLength(1);
	expect(result.accounts[0]).toMatchObject({
		id: 'deepseek-account', displayName: 'DeepSeek', providerFamily: 'deepseek', mode: 'balance', adapter: 'deepseek-account',
		status: 'ok', stale: false, lastSuccessAt: NOW, errorCode: null, missingCredential: null, actionUrl: LINKS.topUpUrl,
		balance: { currency: 'CNY', remaining: 90.5, toppedUp: 80.5, granted: 10, used: null, total: null, unlimited: false },
	});
	expect(service.getBalance).toHaveBeenCalledTimes(1);
	const client = service.getBalance.mock.calls[0][0];
	expect(client).toEqual({ version: HOST_VERSION, locale: 'zh-CN', timezoneOffsetSeconds: -new Date(NOW).getTimezoneOffset() * 60 });
	expect(HOST_VERSION).not.toBe('0.0.0');
	expect(result.warnings).toEqual([]);
});

test('no service, a signed-out service or a broken service lists no sign-in row', async () => {
	expect((await collectAccounts({}, signInContext(undefined), { deps: deps() })).accounts).toEqual([]);
	const signedOut = accountService({ status: 'signed-out' });
	expect((await collectAccounts({}, signInContext(signedOut), { deps: deps() })).accounts).toEqual([]);
	expect(signedOut.getBalance).not.toHaveBeenCalled();
	expect((await collectAccounts({}, signInContext({ getState: () => ({ status: 'credential-stored' }) }), { deps: deps() })).accounts).toEqual([]);
	// Cordis throws for services that are neither injected nor provided.
	const settings = { describe: () => [] };
	const ctx = new Proxy({ settings }, { get: (target, prop) => {
		if (prop in target) return target[prop];
		throw new Error(`cannot get property "${String(prop)}" without inject`);
	} });
	expect((await collectAccounts({}, ctx, { deps: deps() })).accounts).toEqual([]);
});

test('a configured DeepSeek API key wins and the shared wallet is listed once', async () => {
	const service = accountService();
	const ctx = {
		settings: { describe: () => [{ ns: 'llm-deepseek', value: { apiKeyEnv: 'DEEPSEEK_API_KEY' } }] },
		configEditor: { entries: () => [{ options: { id: 'llm-deepseek', name: '@deepseek-ai/dsh-llm-deepseek-api-key' } }] },
		credentials: { resolve: async () => ({ value: 'secret-test-value' }) },
		deepseekAccount: service,
	};
	const fetch = vi.fn(async () => ({ ok: true, status: 200, headers: { get: () => null },
		json: async () => ({ balance_infos: [{ currency: 'CNY', total_balance: '5', topped_up_balance: '5', granted_balance: '0' }] }) }));
	const result = await collectAccounts({}, ctx, { deps: { now: () => NOW, fetch } });
	expect(result.accounts.map((account) => account.id)).toEqual(['deepseek-official']);
	expect(service.getBalance).not.toHaveBeenCalled();
	// Without the key, the sign-in fills in.
	ctx.credentials = { resolve: async () => null };
	const signedIn = await collectAccounts({}, ctx, { deps: { now: () => NOW, fetch } });
	expect(signedIn.accounts.map((account) => [account.id, account.status])).toEqual([['deepseek-official', 'not-configured'], ['deepseek-account', 'ok']]);
});

test('sign-in reads share the five-minute cache and the force flag', async () => {
	const owner = {};
	const service = accountService();
	await collectAccounts(owner, signInContext(service), { deps: deps(NOW) });
	await collectAccounts(owner, signInContext(service), { deps: deps(NOW + 60_000) });
	expect(service.getBalance).toHaveBeenCalledTimes(1);
	await collectAccounts(owner, signInContext(service), { deps: deps(NOW + 120_000), force: true });
	expect(service.getBalance).toHaveBeenCalledTimes(2);
	await collectAccounts(owner, signInContext(service), { deps: deps(NOW + 120_000 + 5 * 60_000) });
	expect(service.getBalance).toHaveBeenCalledTimes(3);
});

test('signing out drops the cached balance, so the next sign-in is read fresh', async () => {
	const owner = {};
	const service = accountService();
	await collectAccounts(owner, signInContext(service), { deps: deps(NOW) });
	service.status = 'signed-out';
	expect((await collectAccounts(owner, signInContext(service), { deps: deps(NOW + 1000) })).accounts).toEqual([]);
	service.status = 'credential-stored';
	await collectAccounts(owner, signInContext(service), { deps: deps(NOW + 2000) });
	expect(service.getBalance).toHaveBeenCalledTimes(2);
});

test('failed and interrupted reads map to account statuses, keeping the last snapshot', async () => {
	const owner = {};
	const service = accountService();
	await collectAccounts(owner, signInContext(service), { deps: deps(NOW) });
	service.getBalance.mockResolvedValueOnce({ status: 'failed' });
	const failed = (await collectAccounts(owner, signInContext(service), { deps: deps(NOW + 1000), force: true })).accounts[0];
	expect(failed).toMatchObject({ status: 'unavailable', stale: true, errorCode: 'account-balance-failed', lastSuccessAt: NOW, balance: { remaining: 90.5 } });

	const fresh = accountService();
	fresh.getBalance.mockRejectedValueOnce(new Error('network'));
	expect((await collectAccounts({}, signInContext(fresh), { deps: deps() })).accounts[0]).toMatchObject({ status: 'unavailable', errorCode: 'account-service-failed', balance: null });

	// null: the grant changed during the read (still stored) or it expired (signed out).
	const changed = accountService({ balance: null });
	expect((await collectAccounts({}, signInContext(changed), { deps: deps() })).accounts[0]).toMatchObject({ status: 'unavailable', errorCode: 'account-changed' });
	const expired = accountService({ balance: null });
	expired.getBalance.mockImplementationOnce(async () => { expired.status = 'signed-out'; return null; });
	const result = await collectAccounts({}, signInContext(expired), { deps: deps() });
	expect(result.accounts[0]).toMatchObject({ status: 'unauthorized', errorCode: 'signed-out' });
	expect(result.warnings).toEqual([{ providerId: 'deepseek-account', code: 'SIGNED_OUT', message: 'credential is invalid or lacks permission' }]);
});

test('wallet totals sum per currency, prefer CNY and never go below zero', async () => {
	expect(walletTotals({ value: [{ currency: 'USD', balance: '2' }], bonusWallets: [{ currency: 'USD', balance: '0.5' }] })).toEqual({ currency: 'USD', toppedUp: 2, granted: 0.5 });
	expect(walletTotals({ value: [{ currency: 'CNY', balance: '1' }, { currency: 'CNY', balance: '2.25' }], bonusWallets: [] })).toEqual({ currency: 'CNY', toppedUp: 3.25, granted: 0 });
	expect(walletTotals({ value: [{ currency: 'EUR', balance: '9' }, { currency: 'CNY', balance: 'n/a' }], bonusWallets: [] })).toBeNull();

	const overdrawn = accountService({ balance: { status: 'ready', value: [{ currency: 'CNY', balance: '-5' }], bonusWallets: [{ currency: 'CNY', balance: '3' }] } });
	const row = (await collectAccounts({}, signInContext(overdrawn), { deps: deps() })).accounts[0];
	expect(row.balance).toMatchObject({ currency: 'CNY', remaining: 0, toppedUp: null, granted: 3 });

	const empty = accountService({ balance: { status: 'ready', value: [], bonusWallets: [] } });
	expect((await collectAccounts({}, signInContext(empty), { deps: deps() })).accounts[0]).toMatchObject({ status: 'invalid-response', errorCode: 'balance-unavailable' });
});

test('an unreadable sign-in record still lists the row, and the balance read reports it', async () => {
	const service = accountService();
	service.getState.mockRejectedValue(new Error('storage'));
	service.getBalance.mockRejectedValue(new Error('storage'));
	const row = (await collectAccounts({}, signInContext(service), { deps: deps() })).accounts[0];
	expect(row).toMatchObject({ id: 'deepseek-account', status: 'unavailable', actionUrl: null });
});

test('the provider list shows the sign-in as configured', async () => {
	const owner = {};
	const service = accountService();
	expect((await providerViews(owner, signInContext(service))).providers).toEqual([
		{ id: 'deepseek-account', displayName: 'DeepSeek', providerFamily: 'deepseek', accountMode: 'balance', adapter: 'deepseek-account', configured: true, status: 'pending', fetchedAt: null },
	]);
	await collectAccounts(owner, signInContext(service), { deps: deps() });
	expect((await providerViews(owner, signInContext(service))).providers[0]).toMatchObject({ status: 'ok', fetchedAt: NOW });
	expect(service.getBalance).toHaveBeenCalledTimes(1);
});

test('the Platform sees the host DSH version, or 0.0.0 when it cannot be read', async () => {
	expect(await dshVersion()).toBe(HOST_VERSION);
	expect(versionOf({ default: { version: '0.3.0-rc.4' } })).toBe('0.3.0-rc.4');
	expect(versionOf({ version: '0.2.2' })).toBe('0.2.2');
	for (const manifest of [null, {}, { version: 3 }, { version: 'latest' }, { version: '1.2' }, { version: '1.2.3\nx' }]) expect(versionOf(manifest)).toBe('0.0.0');
	const service = accountService();
	await collectAccounts({}, signInContext(service), { deps: { ...deps(), dshVersion: async () => '0.0.0' } });
	expect(service.getBalance.mock.calls[0][0].version).toBe('0.0.0');
});
