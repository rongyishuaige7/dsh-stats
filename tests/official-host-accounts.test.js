import { accountSpec, collectAccounts } from '../src/accounts.js';
import balanceModel from '../src/client-balance-model.cjs';

const { accountRunway } = balanceModel;

// PR #1 (Joxos): a custom route id is only a name. When its base URL is an
// official API host, that host is where the key is sent, so read the balance there.
function route(id, fields = {}) {
	return accountSpec({ id, source: 'pi-ai', apiKeyRef: 'MY_KEY', ...fields });
}

function host({ official = { apiKeyEnv: 'DEEPSEEK_API_KEY' }, providers = {}, secrets, signIn = null }) {
	const requests = [];
	const ctx = {
		settings: { get: (name) => name === 'llm-deepseek' ? official : name === 'llm-pi-ai' ? { providers } : null },
		credentials: { resolve: async (ref) => secrets[ref] ? { value: secrets[ref] } : null },
	};
	if (signIn) ctx.deepseekAccount = signIn;
	const balances = { 'Bearer key-a': '10.00', 'Bearer key-b': '20.00' };
	const fetch = async (url, init) => {
		const authorization = init.headers.authorization || init.headers.Authorization;
		requests.push([url, authorization]);
		const body = url.endsWith('/user/balance')
			? { is_available: true, balance_infos: [{ currency: 'CNY', total_balance: balances[authorization], topped_up_balance: balances[authorization], granted_balance: '0.00' }] }
			: {};
		const status = url.endsWith('/user/balance') ? 200 : 404;
		return { ok: status === 200, status, headers: { get: () => null }, json: async () => body };
	};
	return { requests, collect: () => collectAccounts({}, ctx, { deps: { fetch, dshVersion: async () => '0.3.0-rc.4' } }) };
}

test('a custom route on an official host reads that host\'s balance with its own key', () => {
	for (const baseURL of ['https://api.deepseek.com', 'https://api.deepseek.com/v1', 'https://API.DeepSeek.com/anthropic/']) {
		expect(route('my-deepseek', { baseURL }), baseURL).toMatchObject({
			id: 'my-deepseek', providerFamily: 'deepseek', adapter: 'deepseek-balance', mode: 'balance', apiKeyRef: 'MY_KEY',
			actionUrl: 'https://platform.deepseek.com/top_up',
		});
	}
	expect(route('work-kimi', { baseURL: 'https://api.moonshot.cn/v1' })).toMatchObject({
		providerFamily: 'moonshot', adapter: 'moonshot-balance', mode: 'balance', apiKeyRef: 'MY_KEY',
	});
});

test('only the exact official HTTPS host counts, never the route name', () => {
	for (const baseURL of [
		'https://relay.example.test/v1', 'https://api.deepseek.com.example.test', 'https://api-deepseek.com',
		'https://example.test/api.deepseek.com', 'https://api.deepseek.com:8443',
	]) {
		expect(route('my-deepseek', { baseURL }), baseURL).toMatchObject({ providerFamily: 'unknown', adapter: 'generic-usage', baseURL });
	}
	for (const baseURL of ['http://api.deepseek.com', 'https://user:pass@api.deepseek.com', 'not a url', null]) {
		expect(route('my-deepseek', { baseURL }), String(baseURL)).toMatchObject({ adapter: null, mode: 'unsupported' });
	}
	// A DeepSeek-family id on a relay keeps the relay's own usage endpoint.
	expect(route('nbdeepseek', { baseURL: 'https://relay.example.test' })).toMatchObject({ adapter: 'generic-usage', baseURL: 'https://relay.example.test' });
	// Without a base URL nothing says where the key belongs, so it is not sent anywhere.
	expect(route('deepseek-modlens')).toMatchObject({ adapter: null, mode: 'unsupported' });
});

test('an official host never borrows the default key and leaves explicit settings alone', () => {
	const baseURL = 'https://api.deepseek.com';
	expect(route('my-deepseek', { baseURL, apiKeyRef: null })).toMatchObject({ adapter: null, apiKeyRef: null });
	expect(route('my-deepseek', { baseURL, accountUsage: { request: { url: '{{baseUrl}}/usage' } } })).toMatchObject({ adapter: 'generic-usage' });
	expect(route('my-deepseek', { baseURL, accountType: 'subscription' })).toMatchObject({ adapter: null, mode: 'unsupported' });
	// These need another key or depend on the plan, so the host alone does not decide.
	for (const other of ['https://openrouter.ai/api/v1', 'https://api.kimi.com/coding/v1', 'https://api.z.ai/api/paas/v4', 'https://api.moonshot.ai/v1']) {
		expect(route('custom', { baseURL: other }), other).toMatchObject({ providerFamily: 'unknown', adapter: 'generic-usage' });
	}
});

test('two DeepSeek keys are read separately, each with its own credential', async () => {
	const { collect, requests } = host({
		providers: { 'my-deepseek': { apiKeyEnv: 'KEY_B', baseURL: 'https://api.deepseek.com' } },
		secrets: { DEEPSEEK_API_KEY: 'key-a', KEY_B: 'key-b' },
	});
	const { accounts } = await collect();
	expect(accounts.map((account) => [account.id, account.status, account.balance?.remaining])).toEqual([
		['deepseek-official', 'ok', 10], ['my-deepseek', 'ok', 20],
	]);
	expect(requests.sort()).toEqual([
		['https://api.deepseek.com/user/balance', 'Bearer key-a'], ['https://api.deepseek.com/user/balance', 'Bearer key-b'],
	]);
	expect(JSON.stringify(accounts)).not.toMatch(/key-a|key-b/);
});

test('routes that share one key list its wallet once', async () => {
	const { collect } = host({
		providers: {
			'same-key': { apiKeyEnv: 'DEEPSEEK_API_KEY', baseURL: 'https://api.deepseek.com' },
			'first-b': { apiKeyEnv: 'KEY_B', baseURL: 'https://api.deepseek.com/v1' },
			'second-b': { apiKeyEnv: 'KEY_B', baseURL: 'https://api.deepseek.com/anthropic' },
		},
		secrets: { DEEPSEEK_API_KEY: 'key-a', KEY_B: 'key-b' },
	});
	const { accounts } = await collect();
	expect(accounts.filter((account) => account.balance).map((account) => account.id)).toEqual(['deepseek-official', 'first-b']);
});

test('a second DeepSeek key does not hide the DeepSeek sign-in', async () => {
	const signIn = {
		getState: async () => ({ status: 'credential-stored', links: {} }),
		getBalance: async () => ({ status: 'ready', balance: {} }),
	};
	const providers = { 'my-deepseek': { apiKeyEnv: 'KEY_B', baseURL: 'https://api.deepseek.com' } };
	const ids = async (options) => (await host({ providers, signIn, ...options }).collect()).accounts.map((account) => account.id);
	expect(await ids({ secrets: { KEY_B: 'key-b' } })).toContain('deepseek-account');
	// The built-in route's key still stands in for the sign-in.
	expect(await ids({ secrets: { DEEPSEEK_API_KEY: 'key-a', KEY_B: 'key-b' } })).not.toContain('deepseek-account');
});

test('days left count the spend of the account\'s own route', () => {
	const perDay = (amount) => ({ amounts: { CNY: amount * 7 }, unpricedTokens: 0, days: new Set(['a', 'b', 'c']), incomplete: false });
	const spend = new Map([['deepseek-official', perDay(100)], ['deepseek', perDay(5)], ['my-deepseek', perDay(1)]]);
	const wallet = (id) => ({ id, mode: 'balance', adapter: 'deepseek-balance', status: 'ok', balance: { currency: 'CNY', remaining: 50, unlimited: false } });
	expect(accountRunway(wallet('my-deepseek'), spend)).toMatchObject({ days: 50, perDay: 1 });
	expect(accountRunway(wallet('deepseek-official'), spend)).toMatchObject({ perDay: 105 });
	// An older host reports one row per currency under the official id.
	expect(accountRunway(wallet('deepseek-official-cny'), spend)).toMatchObject({ perDay: 105 });
});
