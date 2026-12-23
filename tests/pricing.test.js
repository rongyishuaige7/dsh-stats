import pricing from '../src/pricing.cjs';

const {
	normalizeIdentity, priceUsage, summarizeCosts, mergeCostSummaries,
	convertCostToCny, convertCostSummaryToCny, summarizeCostsCny, mergeCostSummariesCny,
	DISPLAY_CURRENCY, USD_CNY_RATE,
} = pricing;
const slot = Math.floor(Date.parse('2026-08-17T10:00:00+08:00') / 1800000);

test('V4.1 Flash uses verified prices, Beijing boundaries, holidays and weekends', () => {
 const quote = date => priceUsage({ model: 'deepseek-flash', providerId: 'deepseek', time: Date.parse(date + '+08:00'), uncached: 1000000, cacheRead: 1000000, output: 1000000 });
 for (const time of ['08:59:59', '12:00:00', '13:59:59', '18:00:00']) expect(quote('2026-09-28T' + time).amount).toBe(5.02);
 for (const time of ['09:00:00', '11:59:59', '14:00:00', '17:59:59']) expect(quote('2026-09-28T' + time)).toMatchObject({ status: 'exact', amount: 10.04 });
 for (const day of ['2026-09-26', '2026-09-27', '2026-10-01', '2026-10-05', '2026-10-07', '2026-10-10']) expect(quote(day + 'T10:00:00').amount).toBe(5.02);
 expect(quote('2026-09-25T17:59:00').amount).toBe(5.02);
 // 2027 holidays follow 国办发明电〔2026〕10号; make-up workdays fall on weekends and stay off-peak.
 for (const day of ['2027-01-01', '2027-02-08', '2027-02-12', '2027-04-05', '2027-05-04', '2027-06-09', '2027-09-15', '2027-10-07', '2027-01-31', '2027-05-08', '2027-10-09'])
  expect(quote(day + 'T10:00:00')).toMatchObject({ status: 'exact', amount: 5.02 });
 for (const day of ['2027-01-04', '2027-02-04', '2027-02-15', '2027-10-08']) expect(quote(day + 'T10:00:00')).toMatchObject({ status: 'exact', amount: 10.04 });
 expect(quote('2028-01-04T10:00:00')).toMatchObject({ status: 'estimated', pricing: { calendarEstimate: true } });
 expect(quote('2026-09-10T11:59:59')).toMatchObject({ status: 'estimated', pricing: { historicalEstimate: true } });
 expect(quote('2026-09-14T10:00:00')).toMatchObject({ status: 'exact', amount: 10.04, pricing: { historicalEstimate: false } });
});

test('V4.1 Flash prices apply to the old Flash names from 2026-09-10 12:00 Beijing time', () => {
 // https://api-docs.deepseek.com/zh-cn/news/news260910 states the start time.
 const quote = (date, model = 'deepseek-v4-flash') => priceUsage({ model, providerId: 'deepseek', time: Date.parse(date + '+08:00'), uncached: 1000000, cacheRead: 1000000, output: 1000000 });
 expect(quote('2026-09-10T11:59:59')).toMatchObject({ status: 'exact', amount: 12.1, ruleId: 'deepseek/deepseek-v4-flash@2026-08-18' });
 expect(quote('2026-09-10T12:00:00')).toMatchObject({ status: 'exact', amount: 5.02, ruleId: 'deepseek/deepseek-v4-flash@2026-09-25' });
 for (const model of ['deepseek-flash', 'deepseek-v4-flash', 'deepseek-v4-flash-vision-exp', 'deepseek-v4.1-flash']) {
  expect(quote('2026-09-10T14:00:00', model), model).toMatchObject({ status: 'exact', amount: 10.04 });
  expect(quote('2026-09-12T10:00:00', model), model).toMatchObject({ status: 'exact', amount: 5.02 });
  expect(quote('2026-09-25T10:00:00', model), model).toMatchObject({ status: 'exact', amount: 5.02 });
 }
 // The Pro prices did not change on that day.
 expect(quote('2026-09-14T10:00:00', 'deepseek-v4-pro')).toMatchObject({ status: 'exact', amount: 36.3, ruleId: 'deepseek/deepseek-v4-pro@2026-08-18' });
});

test('new aliases retain old historical rules and subscription semantics', () => {
 const cut = Date.parse(pricing.BUILTIN.rules.find(r => r.canonical === 'deepseek-v4-flash' && r.timeOfUse).effectiveFrom);
 const row = { model: 'deepseek-v4-flash', providerId: 'deepseek', uncached: 1000000, output: 1000 };
 expect(priceUsage({ ...row, time: cut - 1 }).ruleId).not.toBe(priceUsage({ ...row, time: cut }).ruleId);
 for (const model of ['deepseek-flash', 'deepseek-v4-flash', 'deepseek-v4-flash-vision-exp']) {
  expect(priceUsage({ ...row, model, time: cut })).toMatchObject({ status: 'exact', amount: 1.004 });
  expect(priceUsage({ ...row, model, time: cut, accountType: 'subscription' }).status).toBe('subscription');
 }
 expect(priceUsage({ ...row, model: 'deepseek-v4-pro', time: cut }).amount).toBeCloseTo(4.5135);
});

test('time-of-use catalogs require schema 2 and reject invalid calendars', () => {
 const catalog = structuredClone(pricing.BUILTIN);
 expect(() => pricing.validateCatalog({ ...catalog, schemaVersion: 1 })).toThrow('schema 2');
 const rule = catalog.rules.find(r => r.timeOfUse);
 rule.timeOfUse.calendar.holidays.push('2026-02-30');
 expect(() => pricing.validateCatalog(catalog)).toThrow('calendar');
});

test('Astra prices each request at the 272K boundary and applies service tiers', () => {
	const base = usage({ model: 'gpt-6-astra', providerId: 'yi-api', uncached: 1000, cacheRead: 2000, cacheWrite: 100, output: 100, contextTokens: 272000 });
	const short = priceUsage(base);
	expect(short).toMatchObject({ status: 'estimated', currency: 'USD', amount: 0.01825, unpricedTokens: 0 });
	expect(priceUsage({ ...base, contextTokens: 272001 }).amount).toBeCloseTo(0.034);
	for (const [serviceTier, multiple] of [['standard', 1], ['fast', 2], ['priority', 2], ['batch', 0.5], ['flex', 0.5]]) {
		expect(priceUsage({ ...base, serviceTier }).amount).toBeCloseTo(short.amount * multiple);
	}
	expect(priceUsage({ ...base, serviceTier: 'future-tier' })).toMatchObject({ status: 'unsupported', amount: null });
});

test('Astra historical reference pricing is not presented as a verified historical bill', () => {
	const old = priceUsage(usage({ model: 'gpt-6-astra', providerId: 'openai' }));
	expect(old.status).toBe('estimated');
	expect(old.retrievedAt).toBe('2026-09-17');
});

function usage(overrides = {}) {
	return {
		slot,
		model: 'deepseek-v4-pro',
		providerId: 'deepseek-official',
		accountType: 'api',
		uncached: 1000,
		output: 100,
		cacheRead: 0,
		cacheWrite: 0,
		reasoning: 0,
		...overrides,
	};
}

test('trusted DeepSeek aliases keep distinct route ids while using the official family', () => {
	const official = normalizeIdentity('deepseek-official', 'deepseek-v4-pro', 'api', slot * 1800000);
	const nbdeepseek = normalizeIdentity('nbdeepseek', 'deepseek-v4-pro', 'api', slot * 1800000);
	const modlens = normalizeIdentity('deepseek-modlens', 'deepseek-v4-flash', 'api', slot * 1800000);
	const relay = normalizeIdentity('custom-relay', 'deepseek-v4-pro', 'api', slot * 1800000);

	expect(official).toMatchObject({ providerFamily: 'deepseek', modelCanonical: 'deepseek-v4-pro' });
	expect(nbdeepseek).toMatchObject({ providerFamily: 'deepseek', modelCanonical: 'deepseek-v4-pro' });
	expect(modlens).toMatchObject({ providerFamily: 'deepseek', modelCanonical: 'deepseek-v4-flash' });
	expect(relay).toMatchObject({ providerFamily: 'unknown', modelCanonical: 'deepseek-v4-pro' });
	expect(new Set([official.providerId, nbdeepseek.providerId, modlens.providerId])).toHaveProperty('size', 3);
});

test('trusted aliases stay exact while unknown API routes use a marked estimate', () => {
	const nbdeepseek = priceUsage(usage({ providerId: 'nbdeepseek' }));
	const modlens = priceUsage(usage({ providerId: 'deepseek-modlens', model: 'deepseek-v4-flash' }));
	const relay = priceUsage(usage({ providerId: 'custom-relay' }));
	const unknown = priceUsage(usage({ providerId: 'unknown' }));
	const official = priceUsage(usage());

	expect(official).toMatchObject({ status: 'exact', currency: 'CNY' });
	expect(nbdeepseek).toMatchObject({ status: 'exact', currency: 'CNY', amount: official.amount });
	expect(modlens).toMatchObject({ status: 'exact', currency: 'CNY' });
	expect(relay).toMatchObject({
		status: 'estimated', amount: official.amount, currency: 'CNY', exactAmount: 0,
		estimatedAmount: official.amount, unpricedTokens: 0, providerId: 'custom-relay', providerFamily: 'unknown',
	});
	expect(unknown).toMatchObject({ status: 'estimated', amount: official.amount, providerId: 'unknown', providerFamily: 'unknown' });
});

test('a unique official model fallback preserves the original provider and source rule', () => {
	const official = priceUsage(usage({ providerId: 'openai', model: 'gpt-5.6-luna' }));
	const estimate = priceUsage(usage({ providerId: 'yi-api', model: 'gpt-5.6-luna' }));

	expect(estimate).toMatchObject({
		status: 'estimated', amount: official.amount, currency: 'USD', providerId: 'yi-api', providerFamily: 'unknown',
		modelCanonical: 'gpt-5.6-luna', exactAmount: 0, estimatedAmount: official.amount, unpricedTokens: 0,
		ruleId: 'openai/gpt-5.6-luna@2026-08-26', sourceUrl: 'https://developers.openai.com/api/docs/pricing',
	});
});

test('OpenAI fallback uses the current standard Sol prices and official aliases', () => {
	const short = priceUsage(usage({ providerId: 'yi-api', model: 'gpt-5.6-sol', uncached: 100_000, output: 0, contextTokens: 100_000 }));
	const long = priceUsage(usage({ providerId: 'yi-api', model: 'daybreak-blue-latest', uncached: 273_000, output: 0, contextTokens: 273_000 }));

	expect(short).toMatchObject({ status: 'estimated', amount: 100_000 * 4 / 1_000_000, currency: 'USD', retrievedAt: '2026-08-26' });
	expect(long).toMatchObject({ status: 'estimated', amount: 273_000 * 8 / 1_000_000, currency: 'USD', retrievedAt: '2026-08-26' });
});

test('explicit relay, local, subscription, and unknown models never inherit the fallback', () => {
	for (const accountType of ['relay', 'local']) {
		const result = priceUsage(usage({ providerId: 'yi-api', accountType }));
		expect(result).toMatchObject({ status: 'unsupported', amount: null, currency: null, unpricedTokens: 1100 });
	}
	const unknownModel = priceUsage(usage({ providerId: 'yi-api', model: 'future-model' }));
	const subscription = priceUsage(usage({ providerId: 'yi-api', model: 'gpt-5.6-luna', accountType: 'token-plan' }));
	expect(unknownModel).toMatchObject({ status: 'unsupported', amount: null, currency: null, unpricedTokens: 1100 });
	expect(subscription).toMatchObject({ status: 'subscription', amount: null, currency: null, unpricedTokens: 1100 });
});

test('known and estimated costs make an estimated summary without unknown tokens', () => {
	const official = priceUsage(usage());
	const relay = priceUsage(usage({ providerId: 'custom-relay', model: 'deepseek-v4-flash' }));
	const summary = summarizeCosts([official, relay]);

	expect(summary.status).toBe('estimated');
	expect(summary.totals).toEqual([expect.objectContaining({
		currency: 'CNY', amount: official.amount + relay.amount, exactAmount: official.amount, estimatedAmount: relay.amount,
	})]);
	expect(summary.unpricedTokens).toBe(0);
	expect(summary.unknownRows).toBe(0);
});

test('zero-token estimated metadata does not downgrade an exact summary', () => {
	const exact = priceUsage(usage());
	const metadataOnly = priceUsage(usage({ providerId: 'yi-api', model: 'gpt-5.6-luna', uncached: 0, output: 0 }));
	const summary = summarizeCosts([exact, metadataOnly]);

	expect(metadataOnly).toMatchObject({ status: 'estimated', amount: 0, estimatedAmount: 0, unpricedTokens: 0 });
	expect(summary.status).toBe('exact');
	expect(summary.totals).toHaveLength(2);
});

test('native pricing summaries preserve source currencies before display conversion', () => {
	const cny = priceUsage(usage());
	const usd = priceUsage(usage({ providerId: 'openai', model: 'gpt-5.6-terra' }));
	const summary = mergeCostSummaries([summarizeCosts([cny]), summarizeCosts([usd])]);

	expect(summary.status).toBe('exact');
	expect(summary.totals.map((row) => row.currency)).toEqual(['CNY', 'USD']);
	expect(summary.totals.find((row) => row.currency === 'CNY').amount).toBe(cny.amount);
	expect(summary.totals.find((row) => row.currency === 'USD').amount).toBe(usd.amount);
});

test('display pricing converts USD to one RMB total and is idempotent', () => {
	const cny = priceUsage(usage());
	const usd = priceUsage(usage({ providerId: 'openai', model: 'gpt-5.6-terra' }));
	const convertedRow = convertCostToCny(usd);
	const convertedAgain = convertCostToCny(convertedRow);
	const summary = mergeCostSummariesCny([summarizeCosts([cny]), summarizeCosts([usd])]);
	const directSummary = summarizeCostsCny([cny, usd]);

	expect(convertedRow).toMatchObject({
		status: 'estimated', currency: DISPLAY_CURRENCY, amount: usd.amount * USD_CNY_RATE,
		exactAmount: 0, estimatedAmount: usd.amount * USD_CNY_RATE,
	});
	expect(convertedAgain).toEqual(convertedRow);
	expect(summary.totals).toHaveLength(1);
	expect(summary.totals[0]).toMatchObject({
		currency: DISPLAY_CURRENCY,
		amount: cny.amount + usd.amount * USD_CNY_RATE,
		exactAmount: cny.amount,
		estimatedAmount: usd.amount * USD_CNY_RATE,
	});
	expect(summary.status).toBe('estimated');
	expect(directSummary).toEqual(summary);
});

test('display conversion keeps unknown currency visible as an incomplete total', () => {
	const summary = convertCostSummaryToCny({
		status: 'exact',
		totals: [{ currency: 'EUR', amount: 1, exactAmount: 1, estimatedAmount: 0 }],
		unpricedTokens: 0,
		unknownRows: 0,
	});

	expect(summary).toMatchObject({ status: 'unsupported', totals: [], unknownRows: 1 });
});

test('display conversion normalizes legacy currency casing and preserves incomplete status', () => {
	const cny = convertCostToCny({ currency: 'cny', amount: 1, exactAmount: 1, estimatedAmount: 0 });
	const legacy = convertCostSummaryToCny({
		status: 'exact',
		totals: [{ currency: 'CNY', amount: 1, exactAmount: 1, estimatedAmount: 0 }],
		unpricedTokens: 5,
		unknownRows: 1,
	});

	expect(cny).toMatchObject({ currency: 'CNY', amount: 1 });
	expect(legacy).toMatchObject({ status: 'partial', totals: [{ currency: 'CNY', amount: 1 }], unpricedTokens: 5, unknownRows: 1 });
});

test('subscription usage is reported as unpriced instead of pretending to be API spend', () => {
	const result = priceUsage(usage({ providerId: 'minimax-cn', model: 'MiniMax-M3', accountType: 'token-plan' }));
	expect(result).toMatchObject({ status: 'subscription', amount: null, currency: null, unpricedTokens: 1100 });
});

test.each(['coding-plan', 'coding_plan', 'subscription-plan'])('%s is normalized as subscription usage', (accountType) => {
	const result = priceUsage(usage({ accountType }));
	expect(result).toMatchObject({ status: 'subscription', amount: null, currency: null, unpricedTokens: 1100 });
});

test('unknown account types never inherit official API pricing', () => {
	const result = priceUsage(usage({ accountType: 'future-plan' }));
	expect(result).toMatchObject({ status: 'unsupported', amount: null, currency: null, unpricedTokens: 1100 });
});

test('free usage remains free after summary and merge', () => {
	const row = priceUsage(usage({ accountType: 'free' }));
	const summary = summarizeCosts([row]);
	const merged = mergeCostSummaries([summary]);
	expect(row).toMatchObject({ status: 'free', amount: 0, currency: 'CNY' });
	expect(summary).toMatchObject({ status: 'free', totals: [{ currency: 'CNY', amount: 0 }] });
	expect(merged).toMatchObject({ status: 'free', totals: [{ currency: 'CNY', amount: 0 }] });
});

test('currency-less free usage mixed with unpriced usage is partial, not free', () => {
	const free = priceUsage(usage({ providerId: 'custom-relay', model: 'future-free-model', accountType: 'free' }));
	const unpriced = priceUsage(usage({ providerId: 'custom-relay', model: 'future-paid-model' }));
	const summary = summarizeCosts([free, unpriced]);

	expect(free).toMatchObject({ status: 'free', amount: 0, currency: null, unpricedTokens: 0 });
	expect(summary).toMatchObject({ status: 'partial', totals: [], unpricedTokens: 1100, unknownRows: 1 });
});

test('unknown proxy provider with gemini-3.8-flash and reasoning suffixes is priced via estimated fallback', () => {
	for (const suffix of ['', '-high', '-medium', '-low', '-none', '-thinking', '-thought', '-thinking-high']) {
		const res = priceUsage({
			providerId: 'cpa',
			model: 'gemini-3.8-flash' + suffix,
			time: Date.parse('2026-10-17T12:00:00Z'),
			uncached: 1000000,
			cacheRead: 1000000,
			output: 1000000,
		});
		expect(res).toMatchObject({
			status: 'estimated',
			currency: 'USD',
			modelCanonical: 'gemini-3.8-flash',
			unpricedTokens: 0,
		});
		expect(res.amount).toBeCloseTo(4.575);
	}
});

test('anthropic dated model aliases with reasoning suffixes match and price accurately', () => {
	for (const suffix of ['', '-thinking', '-high', '-thinking-high']) {
		const res = priceUsage({
			providerId: 'cpa',
			model: 'claude-sonnet-5-20260301' + suffix,
			time: Date.parse('2026-10-17T12:00:00Z'),
			uncached: 1000000,
			output: 1000000,
		});
		expect(res).toMatchObject({
			status: 'estimated',
			currency: 'USD',
			modelCanonical: 'claude-sonnet-5',
			unpricedTokens: 0,
		});
		// rates: uncached 2.0, output 10.0 => 12.0
		expect(res.amount).toBeCloseTo(12.0);
	}
});

test('literal thinking models win over their differently priced base, including added effort suffixes', () => {
	for (const prefix of ['', 'us:', 'cn:', 'us:hk:']) for (const suffix of ['', '-high']) {
		const model = prefix + 'moonshotai/kimi-k2-thinking' + suffix;
		const result = priceUsage({ providerId: 'openrouter', model, time: Date.parse('2026-10-17T12:00:00Z'), uncached: 1000000, output: 1000000 });
		expect(result).toMatchObject({ status: 'estimated', modelCanonical: 'moonshotai/kimi-k2-thinking', unpricedTokens: 0 });
		expect(result.amount).toBeCloseTo(3.1);
	}
});

test('route normalization preserves custom literal variants before effort fallback', () => {
	const rules = ['demo', 'demo-high', 'demo-max', 'demo-thinking'].map((model, i) => ({
		id: model, providerId: 'proxy', family: 'unknown', canonical: model, aliases: [model], currency: 'CNY',
		rates: { uncached: i + 1, cacheRead: 0, cacheWrite: 0, output: 0 }, sourceUrl: null,
		retrievedAt: '2026-10-17', confidence: 'estimated', reasoningIncludedInOutput: true,
	}));
	const engine = pricing.createPricing(pricing.BUILTIN, rules);
	for (const rule of rules) for (const suffix of ['', '-low-high']) {
		const model = 'us:' + rule.canonical + suffix;
		const quote = engine.priceUsage({ providerId: 'proxy', model, time: Date.parse('2026-10-17T12:00:00Z'), uncached: 1000000 });
		expect(quote, model).toMatchObject({ ruleId: rule.id, amount: rule.rates.uncached });
		expect(engine.ruleMatchesModel(rule, model), model).toBe(true);
	}
});

test('custom literal variants retain precedence and date/account isolation', () => {
	const rule = (model, input, extra = {}) => ({ id: model + input, providerId: 'proxy', family: 'unknown', canonical: model, aliases: [model], currency: 'CNY',
		rates: { uncached: input, cacheRead: 0, cacheWrite: input, output: input * 2 }, sourceUrl: null, retrievedAt: '2026-10-17', confidence: 'estimated', reasoningIncludedInOutput: true, ...extra });
	const cut = Date.parse('2026-10-17T12:00:00Z');
	const engine = pricing.createPricing(pricing.BUILTIN, [rule('demo', 1), rule('demo-high', 10, { accountType: 'api', effectiveTo: new Date(cut).toISOString() }),
		rule('demo-high', 20, { accountType: 'api', effectiveFrom: new Date(cut).toISOString() })]);
	const quote = (time, accountType = 'api') => engine.priceUsage({ providerId: 'proxy', model: 'demo-high', time, accountType, uncached: 1000000, output: 1000000 });
	expect(quote(cut - 1).amount).toBe(30);
	expect(quote(cut).amount).toBe(60);
	expect(quote(cut, 'relay').amount).toBe(3);
});

test('every active catalog alias has an unambiguous identity before and after an effort suffix', () => {
	const at = Date.parse('2026-10-17T12:00:00Z');
	for (const rule of pricing.RULES) {
		if (rule.effectiveFrom && at < Date.parse(rule.effectiveFrom) || rule.effectiveTo && at >= Date.parse(rule.effectiveTo)) continue;
		for (const alias of rule.aliases) for (const model of [alias, alias + '-thinking-high', 'us:' + alias, 'us:' + alias + '-thinking-high']) {
			const identity = normalizeIdentity(rule.providerId || rule.family, model, rule.accountType || 'api', at);
			expect(identity.ambiguous, model).toBe(false);
			if (model === alias || model === 'us:' + alias) expect(identity.modelCanonical, model).toBe(rule.canonical);
			else expect(identity.modelCanonical, model).not.toBe(model);
		}
	}
});

test('Gemini rule expiry is explicit and independent of the test runner clock', () => {
	// gemini-3.7-flash ends without a successor (gemini-3.8-flash now has one).
	const rule = pricing.RULES.find(r => r.canonical === 'gemini-3.7-flash');
	const end = Date.parse(rule.effectiveTo);
	const row = { providerId: 'google', model: rule.canonical, uncached: 1000000, output: 1000000 };
	expect(priceUsage({ ...row, time: end - 1 }).amount).not.toBeNull();
	expect(priceUsage({ ...row, time: end })).toMatchObject({ status: 'unsupported', amount: null });
});

test('route/region prefixes and reasoning suffixes on deepseek-v4.1 models price via estimated fallback', () => {
	const prefixes = ['', 'cn:', 'hk:', 'us:', 'intl:'];
	const suffixes = ['', '-high', '-medium', '-low', '-max', '-thinking', '-thought', '-thinking-high'];
	for (const prefix of prefixes) {
		for (const suffix of suffixes) {
			const res = priceUsage({
				providerId: 'workbuddy',
				model: prefix + 'deepseek-v4.1-flash' + suffix,
				time: Date.parse('2026-10-17T12:00:00Z'),
				uncached: 1000000,
				output: 1000000,
			});
			expect(res).toMatchObject({
				status: 'estimated',
				currency: 'CNY',
				modelCanonical: 'deepseek-v4-flash',
				ruleId: 'deepseek/deepseek-v4-flash@2026-09-25',
				unpricedTokens: 0,
			});
		}
	}
});

test('longest-known alias fallback prices region suffixes as estimates', () => {
	const at = Date.parse('2026-10-17T12:00:00Z');
	const row = { providerId: 'workbuddy', time: at, uncached: 1000000, output: 1000000 };
	const plain = priceUsage({ ...row, model: 'global:deepseek-v4.1-flash' });
	const sg = priceUsage({ ...row, model: 'global:deepseek-v4.1-flash-sg' });
	expect(plain).toMatchObject({ status: 'estimated', ruleId: 'deepseek/deepseek-v4-flash@2026-09-25' });
	expect(sg).toMatchObject({
		status: 'estimated',
		currency: 'CNY',
		modelCanonical: 'deepseek-v4-flash',
		ruleId: 'deepseek/deepseek-v4-flash@2026-09-25',
		unpricedTokens: 0,
	});
	expect(sg.amount).toBeCloseTo(plain.amount);

	// A longer known model must win over its shorter prefix: mini, not gpt-5.4.
	const mini = priceUsage({ ...row, model: 'gpt-5.4-mini' });
	const miniSg = priceUsage({ ...row, model: 'gpt-5.4-mini-sg' });
	expect(miniSg).toMatchObject({ status: 'estimated', modelCanonical: 'gpt-5.4-mini', ruleId: mini.ruleId, unpricedTokens: 0 });
	expect(miniSg.amount).toBeCloseTo(mini.amount);
	expect(miniSg.amount).not.toBeCloseTo(priceUsage({ ...row, model: 'gpt-5.4' }).amount);

	// Official providers use the same longest-name fallback, but still estimate.
	const official = priceUsage({ providerId: 'deepseek', model: 'deepseek-v4.1-flash-sg', time: at, uncached: 1000000, output: 1000000 });
	expect(official).toMatchObject({ status: 'estimated', modelCanonical: 'deepseek-v4-flash', unpricedTokens: 0 });
});

test('longest-known alias fallback refuses price-bearing suffixes instead of guessing', () => {
	const at = Date.parse('2026-10-17T12:00:00Z');
	const row = { providerId: 'workbuddy', time: at, uncached: 1000000, output: 1000000 };
	for (const model of ['gpt-5.4-vision', 'gpt-5.4:batch', 'gpt-5.4:free']) {
		const result = priceUsage({ ...row, model });
		expect(result, model).toMatchObject({ status: 'unsupported', amount: null, unpricedTokens: 2000000 });
	}
	// Do not match a known name embedded after an arbitrary vendor prefix.
	expect(priceUsage({ ...row, model: 'vendor-gpt-5.4' }).status).toBe('unsupported');
});

test('official deepseek provider resolves deepseek-v4.1 and slash aliases with exact status', () => {
	for (const model of ['deepseek-v4.1-flash', 'deepseek/deepseek-v4.1-flash', 'deepseek/deepseek-v4-flash']) {
		const res = priceUsage({
			providerId: 'deepseek',
			model,
			time: Date.parse('2026-10-17T12:00:00Z'),
			uncached: 1000000,
			output: 1000000,
		});
		expect(res).toMatchObject({
			status: 'exact',
			currency: 'CNY',
			modelCanonical: 'deepseek-v4-flash',
			ruleId: 'deepseek/deepseek-v4-flash@2026-09-25',
			unpricedTokens: 0,
		});
	}

	for (const model of ['deepseek-v4.1-pro', 'deepseek/deepseek-v4.1-pro', 'deepseek/deepseek-v4-pro']) {
		const res = priceUsage({
			providerId: 'deepseek',
			model,
			time: Date.parse('2026-10-17T12:00:00Z'),
			uncached: 1000000,
			output: 1000000,
		});
		expect(res).toMatchObject({
			status: 'exact',
			currency: 'CNY',
			modelCanonical: 'deepseek-v4-pro',
			ruleId: 'deepseek/deepseek-v4-pro@2026-09-25',
			unpricedTokens: 0,
		});
	}
});

test('deepseek-v4.1-flash respects historical interval split across the V4.1 cutover', () => {
	const past = priceUsage({
		providerId: 'workbuddy',
		model: 'cn:deepseek-v4.1-flash',
		time: Date.parse('2026-09-01T12:00:00Z'),
		uncached: 1000000,
		output: 1000000,
	});
	expect(past).toMatchObject({
		status: 'estimated',
		ruleId: 'deepseek/deepseek-v4-flash@2026-08-18',
		modelCanonical: 'deepseek-v4-flash',
		unpricedTokens: 0,
	});

	const present = priceUsage({
		providerId: 'workbuddy',
		model: 'cn:deepseek-v4.1-flash',
		time: Date.parse('2026-10-17T12:00:00Z'),
		uncached: 1000000,
		output: 1000000,
	});
	expect(present).toMatchObject({
		status: 'estimated',
		ruleId: 'deepseek/deepseek-v4-flash@2026-09-25',
		modelCanonical: 'deepseek-v4-flash',
		unpricedTokens: 0,
	});
});

test('ruleMatchesModel supports route prefixes and compound suffixes', () => {
	const rule = pricing.RULES.find(r => r.id === 'deepseek/deepseek-v4-flash@2026-09-25');
	expect(pricing.ruleMatchesModel(rule, 'cn:deepseek-v4.1-flash')).toBe(true);
	expect(pricing.ruleMatchesModel(rule, 'hk:deepseek-v4.1-flash-high')).toBe(true);
	expect(pricing.ruleMatchesModel(rule, 'us:deepseek-v4-flash-thinking-high')).toBe(true);
	expect(pricing.ruleMatchesModel(rule, 'deepseek/deepseek-v4.1-flash')).toBe(true);
	expect(pricing.ruleMatchesModel(rule, 'cn:deepseek-v4.1-pro')).toBe(false);
});

test('official GPT-6.1 Sol, Opus 5.5 and Gemini 4 Argon rules', () => {
	const at = Date.parse('2026-10-18T12:00:00Z');
	const tokens = { uncached: 1000000, cacheRead: 1000000, cacheWrite: 1000000, output: 1000000 };

	const gpt = priceUsage({ providerId: 'openai', model: 'gpt-6.1-sol', time: at, contextTokens: 1000, ...tokens });
	expect(gpt).toMatchObject({ status: 'exact', currency: 'USD', modelCanonical: 'gpt-6.1-sol', ruleId: 'openai/gpt-6.1-sol@2026-10-18', unpricedTokens: 0 });
	expect(gpt.amount).toBeCloseTo(14.6);
	expect(priceUsage({ providerId: 'openai', model: 'gpt-6.1-sol', time: at, contextTokens: 272001, ...tokens }).amount).toBeCloseTo(24.2);
	expect(priceUsage({ providerId: 'openai', model: 'gpt-6.1-sol', time: at, contextTokens: 1000, serviceTier: 'fast', ...tokens }).amount).toBeCloseTo(29.2);
	expect(priceUsage({ providerId: 'openai', model: 'gpt-6.1-sol', time: at, contextTokens: 1000, serviceTier: 'batch', ...tokens }).amount).toBeCloseTo(7.3);

	const claude = priceUsage({ providerId: 'anthropic', model: 'claude-opus-5-5', time: at, ...tokens });
	expect(claude).toMatchObject({ status: 'exact', currency: 'USD', modelCanonical: 'claude-opus-5-5', ruleId: 'anthropic/claude-opus-5-5@2026-10-18', unpricedTokens: 0 });
	expect(claude.amount).toBeCloseTo(29.2);
	expect(priceUsage({ providerId: 'anthropic', model: 'claude-opus-5.5', time: at, ...tokens }).ruleId).toBe(claude.ruleId);
	expect(priceUsage({ providerId: 'anthropic', model: 'claude-opus-5-5', time: at, serviceTier: 'fast', ...tokens }).amount).toBeCloseTo(58.4);
	expect(priceUsage({ providerId: 'anthropic', model: 'claude-opus-5-5', time: at, serviceTier: 'batch', ...tokens }).amount).toBeCloseTo(14.6);

	const gemini = priceUsage({ providerId: 'google', model: 'gemini-4-argon', time: at, ...tokens });
	expect(gemini).toMatchObject({ status: 'exact', currency: 'USD', modelCanonical: 'gemini-4-argon', ruleId: 'google/gemini-4-argon@2026-10-18', unpricedTokens: 0 });
	expect(gemini.amount).toBeCloseTo(14.1);
	expect(priceUsage({ providerId: 'google', model: 'gemini-4-argon', time: at, serviceTier: 'priority', ...tokens }).amount).toBeCloseTo(25.38);
	expect(priceUsage({ providerId: 'google', model: 'gemini-4-argon', time: at, serviceTier: 'batch', ...tokens }).amount).toBeCloseTo(7.05);

	const dec = Date.parse('2026-12-01T00:00:00Z');
	expect(priceUsage({ providerId: 'google', model: 'gemini-4-argon', time: dec, ...tokens })).toMatchObject({ status: 'exact', amount: 28.2, ruleId: 'google/gemini-4-argon@2026-12-01' });
	expect(priceUsage({ providerId: 'google', model: 'gemini-4-argon', time: dec, serviceTier: 'priority', ...tokens }).amount).toBeCloseTo(50.76);
	expect(priceUsage({ providerId: 'google', model: 'gemini-4-argon', time: dec, serviceTier: 'batch', ...tokens }).amount).toBeCloseTo(14.1);
});

test('provider-scoped catalog rules take precedence over family rules', () => {
	const base = structuredClone(pricing.BUILTIN);
	const common = {
		family: 'openai', canonical: 'gpt-test', aliases: ['gpt-test'], currency: 'USD',
		sourceUrl: 'https://example.com/pricing', retrievedAt: '2026-09-17', confidence: 'exact',
		reasoningIncludedInOutput: true, rates: { uncached: 1, cacheRead: 0.1, cacheWrite: 2, output: 3 },
	};
	const catalog = {
		...base,
		version: base.version + 1,
		publishedAt: new Date().toISOString(),
		rules: [
			...base.rules,
			{ id: 'test/openai-family', ...common },
			{ id: 'test/openai-provider', providerId: 'openai', ...common },
		],
	};
	const engine = pricing.createPricing(catalog);
	const quote = engine.priceUsage({ providerId: 'openai', model: 'gpt-test', time: Date.now(), uncached: 1000000, output: 0, cacheRead: 0, cacheWrite: 0 });
	expect(quote).toMatchObject({ status: 'exact', ruleId: 'test/openai-provider' });
});

test('custom provider rules are matched case-insensitively', () => {
	const engine = pricing.createPricing(pricing.BUILTIN, [{
		id: 'custom/case', providerId: 'Yi-API', family: 'unknown', canonical: 'case-model', aliases: ['case-model'],
		currency: 'CNY', sourceUrl: null, retrievedAt: '2026-09-17', confidence: 'estimated',
		reasoningIncludedInOutput: true, rates: { uncached: 1, cacheRead: 0, cacheWrite: null, output: 2 },
	}]);
	const quote = engine.priceUsage({ providerId: 'yi-api', model: 'case-model', time: Date.now(), uncached: 1000000, output: 0, cacheRead: 0, cacheWrite: 0 });
	expect(quote).toMatchObject({ status: 'estimated', ruleId: 'custom/case' });
});

test('pricing payload limits are shared by host and browser', () => {
	expect(pricing.MAX_CATALOG_BYTES).toBe(8 * 1024 * 1024);
	expect(pricing.MAX_OVERRIDES_BYTES).toBe(1024 * 1024);
});

test('legacy peak rates exclude Beijing weekends', () => {
	const engine = pricing.createPricing({
		schemaVersion: 2,
		version: 1,
		publishedAt: '2026-01-01T00:00:00Z',
		rules: [{
			id: 'legacy/deepseek', family: 'deepseek', canonical: 'legacy-model', aliases: ['legacy-model'],
			currency: 'CNY', sourceUrl: 'https://example.com/pricing', retrievedAt: '2026-01-01',
			confidence: 'exact', reasoningIncludedInOutput: true,
			legacy: { uncached: 1, cacheRead: 0, cacheWrite: 0, output: 2 },
			peak: { uncached: 2, cacheRead: 0, cacheWrite: 0, output: 4 },
			offPeak: { uncached: 1, cacheRead: 0, cacheWrite: 0, output: 2 },
		}],
		fx: [{ date: '2026-01-01', usdCny: 7, sourceUrl: 'https://example.com/fx' }],
	});
	const quote = (day) => engine.priceUsage({
		model: 'legacy-model', providerId: 'deepseek', time: Date.parse(day + 'T10:00:00+08:00'), uncached: 1000000, output: 0,
	});
	expect(quote('2026-08-21').amount).toBe(2); // Friday peak
	expect(quote('2026-08-24').amount).toBe(2); // Monday peak
	expect(quote('2026-08-22').amount).toBe(1); // Saturday
	expect(quote('2026-08-23').amount).toBe(1); // Sunday
	expect(quote('2026-08-14').amount).toBe(1); // before the 2026-08-17 change: flat legacy rate
});

test('a currency-less free row does not turn a priced summary into free', () => {
	const free = priceUsage(usage({ providerId: 'custom-relay', model: 'future-free-model', accountType: 'free' }));
	const priced = priceUsage(usage({ providerId: 'deepseek-official', model: 'deepseek-v4-pro', accountType: 'api' }));
	const summary = summarizeCosts([free, priced]);

	expect(free).toMatchObject({ status: 'free', currency: null });
	expect(priced.status).toBe('exact');
	expect(summary.status).toBe('exact');
	expect(summary.totals[0].amount).toBeGreaterThan(0);
	expect(summarizeCosts([free]).status).toBe('free');
});

test('summary-to-CNY conversion keeps the usage-day FX snapshot', () => {
	const engine = pricing.createPricing({
		schemaVersion: 2,
		version: 1,
		publishedAt: '2026-01-01T00:00:00Z',
		rules: [{
			id: 'usd-openai-test', family: 'openai', canonical: 'gpt-test', aliases: ['gpt-test'],
			currency: 'USD', sourceUrl: 'https://example.com/pricing', retrievedAt: '2026-01-01',
			confidence: 'exact', reasoningIncludedInOutput: true, providerId: 'openai',
			rates: { uncached: 1, cacheRead: 0, cacheWrite: 0, output: 2 },
		}],
		fx: [
			{ date: '2026-01-01', usdCny: 7, sourceUrl: 'https://example.com/fx' },
			{ date: '2026-08-18', usdCny: 8, sourceUrl: 'https://example.com/fx' },
		],
	});
	const at = Date.parse('2026-01-05T12:00:00Z');
	const cost = engine.priceUsage(
		{ time: at, uncached: 1000000, output: 0 },
		{ providerId: 'openai', modelRaw: 'gpt-test', accountType: 'api' },
	);

	expect(cost).toMatchObject({ status: 'exact', currency: 'USD', amount: 1 });
	expect(engine.summarizeCosts([cost]).totals[0].pricing).toEqual({ pricedAt: at });
	expect(engine.summarizeCostsCny([cost]).totals[0].amount).toBeCloseTo(7);
	expect(engine.mergeCostSummariesCny([engine.summarizeCosts([cost])]).totals[0].amount).toBeCloseTo(7);
});

test('an out-of-range pricedAt falls back to the newest FX snapshot', () => {
	const converted = convertCostToCny({ currency: 'USD', amount: 1, pricing: { pricedAt: 1e18 } });
	expect(converted.currency).toBe('CNY');
	expect(converted.amount).toBeCloseTo(USD_CNY_RATE);
});

test('a null totals row counts as a conversion failure instead of throwing', () => {
	const converted = convertCostSummaryToCny({
		status: 'exact',
		totals: [null, { currency: 'CNY', amount: 5, exactAmount: 5, estimatedAmount: 0 }],
		unpricedTokens: 0,
		unknownRows: 0,
	});
	expect(converted.totals).toEqual([{ currency: 'CNY', amount: 5, exactAmount: 5, estimatedAmount: 0 }]);
	expect(converted.unknownRows).toBe(1);
});

test('2026-12-10 review: context tiers, scheduled successors and retired models', () => {
	const M = 1000000;
	const quote = (providerId, model, iso, tokens, serviceTier) => priceUsage({ providerId, model, time: Date.parse(iso), serviceTier, ...tokens });
	// Claude Haiku 5.5 bills the whole request at the long tier above 100K input tokens, cache reads included.
	expect(quote('anthropic', 'claude-haiku-5-5', '2026-12-10T00:00:00Z', { uncached: 50000, output: M })).toMatchObject({ status: 'exact', amount: 0.505 });
	expect(quote('anthropic', 'claude-haiku-5-5', '2026-12-10T00:00:00Z', { uncached: 60000, cacheRead: 60000, output: M }).amount).toBeCloseTo(0.03 + 0.003 + 2.5, 9);
	expect(quote('anthropic', 'claude-opus-4-1-20250805', '2026-05-01T00:00:00Z', { uncached: M, output: M })).toMatchObject({ status: 'exact', amount: 90 });
	expect(quote('anthropic', 'claude-mythos-5-2', '2026-12-10T00:00:00Z', { uncached: M, output: M }, 'priority').amount).toBe(96);
	expect(quote('anthropic', 'claude-fable-5.2', '2026-12-10T14:00:00Z', { uncached: M, output: M }, 'batch')).toMatchObject({ status: 'exact', amount: 24 });
	// Gemini Flash prices double from 2027-01-01 with no gap at the boundary.
	expect(quote('google', 'gemini-3.8-flash', '2026-12-31T23:59:59.999Z', { uncached: M, output: M }).amount).toBe(4.5);
	expect(quote('google', 'gemini-3.8-flash', '2027-01-01T00:00:00Z', { uncached: M, output: M }).amount).toBe(9);
	expect(quote('google', 'gemini-3.6-flash', '2027-03-01T00:00:00Z', { uncached: M, output: M }, 'priority').amount).toBeCloseTo(16.2, 9);
	// gpt-5.6-sol repriced at its first observation; GPT-6.2 has no Flex tier.
	expect(quote('openai', 'gpt-5.6-sol', '2026-12-01T10:00:00Z', { uncached: 100000, output: M }).amount).toBeCloseTo(20.4, 9);
	expect(quote('openai', 'gpt-5.6-sol', '2026-12-02T10:00:00Z', { uncached: 100000, output: M }).amount).toBeCloseTo(30.5, 9);
	expect(quote('openai', 'gpt-6.2-astra', '2026-12-10T00:00:00Z', { uncached: 300000, output: M }).amount).toBeCloseTo(64.8, 9);
	expect(quote('openai', 'gpt-6.2-sol', '2026-12-10T00:00:00Z', { uncached: M, output: M }, 'flex').status).toBe('unsupported');
});

test('2026-12-19 review: GPT-6.3 Astra, Gemini Helium and endpoint-matched OpenRouter prices', () => {
	const M = 1000000;
	const quote = (providerId, model, iso, tokens, serviceTier) => priceUsage({ providerId, model, time: Date.parse(iso), serviceTier, ...tokens });
	// GPT-6.3 Astra: short 8/0.4/10/40 up to 272K input tokens, the whole request at 16/0.8/20/60 above; Fast 2x, Batch 0.5, no Flex.
	expect(quote('openai', 'gpt-6.3-astra', '2026-12-19T00:00:00Z', { uncached: 200000, cacheRead: 72000, output: M })).toMatchObject({ status: 'exact', amount: 1.6 + 0.0288 + 40 });
	expect(quote('openai', 'gpt-6.3-astra', '2026-12-19T00:00:00Z', { uncached: 300000, output: M }).amount).toBeCloseTo(64.8, 9);
	expect(quote('openai', 'gpt-6.3-astra', '2026-12-19T00:00:00Z', { uncached: M, output: M }, 'priority').amount).toBeCloseTo(152, 9);
	expect(quote('openai', 'gpt-6.3-astra', '2026-12-19T00:00:00Z', { uncached: 100000, output: M }, 'batch').amount).toBeCloseTo(20.4, 9);
	expect(quote('openai', 'gpt-6.3-astra', '2026-12-19T00:00:00Z', { uncached: M, output: M }, 'flex').status).toBe('unsupported');
	// The first collector report that listed it, not the review date.
	expect(quote('openai', 'gpt-6.3-astra', '2026-12-12T00:00:00Z', { uncached: M, output: M }).status).toBe('estimated');
	// Gemini Helium is reviewed: exact, with Batch/Flex 0.5 and Priority 1.8.
	expect(quote('google', 'gemini-helium', '2026-12-20T00:00:00Z', { uncached: M, cacheRead: M, output: M })).toMatchObject({ status: 'exact', amount: 1.5 + 0.075 + 7.5 });
	expect(quote('google', 'gemini-helium', '2026-12-20T00:00:00Z', { uncached: M, output: M }, 'priority').amount).toBeCloseTo(16.2, 9);
	expect(quote('google', 'gemini-helium', '2026-12-20T00:00:00Z', { uncached: M, output: M }, 'flex').amount).toBeCloseTo(4.5, 9);
	// OpenRouter: the new quote matches the live DeepInfra endpoint, including the :batch route.
	expect(quote('openrouter', 'openai/gpt-oss-120b', '2026-12-20T00:00:00Z', { uncached: M, cacheRead: M, output: M }).amount).toBeCloseTo(0.037 + 0.0185 + 0.17, 9);
	expect(quote('openrouter', 'openai/gpt-oss-120b:batch', '2026-12-20T00:00:00Z', { uncached: M, output: M }).amount).toBeCloseTo(0.0296 + 0.136, 9);
});
