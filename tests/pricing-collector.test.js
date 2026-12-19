import { parseOpenAI, parseAnthropic, parseGoogle, openRouterRule, appendObservedRule, collect, deepSeekObservation } from '../scripts/collect-pricing.mjs';
import pricing from '../src/pricing.cjs';
import { draftRule, blankDraft, ruleDraft, missingModels, fmtBeijing } from '../src/pricing-panel.cjs';
const at = '2026-09-18T00:00:00.000Z';
const deepSeekHtml = '<article><table><tr><td>deepseek-flash 缓存 高峰 2</td></tr></table></article>';
const deepSeekBaseline = deepSeekObservation(deepSeekHtml);
const model = (id = 'vendor/new-model') => ({ id, architecture: { output_modalities: ['text'] }, pricing: { prompt: '0.000001', completion: '0.000002', input_cache_read: '0', request: '0' } });
const anthropicMd = `## Model pricing
| Model | Base input tokens | 5m cache writes | 1h cache writes | Cache hits and refreshes | Output tokens |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Claude Opus 5 | $5 / MTok | $6.25 / MTok | $10 / MTok | $0.50 / MTok | $25 / MTok |
## Prompt caching`;
const googleHtml = `<h2 id="gemini-3.8-flash">Gemini 3.8 Flash</h2>
<table class="pricing-table"><tr><td>Input price</td><td>Free</td><td>$0.75</td></tr><tr><td>Output price (including thinking tokens)</td><td>Free</td><td>$3.75</td></tr><tr><td>Context caching price</td><td>Free</td><td>$0.075</td></tr></table>
<h2 id="gemini-next">Gemini Next</h2>`;
const openaiHeader = '| Model | Short context input | Short context output | Short context cached input | Short context 30m write | Short context 12h write | Long context input | Long context output | Long context cached input | Long context 30m write | Long context 12h write |';
const openaiDoc = (frontier, legacy = []) => ['### Standard pricing data', openaiHeader,
  '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |', ...frontier,
  ...(legacy.length ? ['', '| Model | Input | Output | Cached input |', '| --- | --- | --- | --- |', ...legacy] : []),
  '### Batch pricing data'].join('\n');
const source = async url => url.includes('openrouter') ? { data: Array.from({ length: 10 }, (_, i) => model('vendor/new-' + i)) }
  : url.includes('deepseek') ? deepSeekHtml : url.includes('claude.com') ? anthropicMd : url.includes('google') ? googleHtml : markdown;
const markdown = openaiDoc([
  '| gpt-6-astra | $10 | $50 | $1 | $12.5 | $25 | $20 | $75 | $2 | $25 | $50 |',
  '| gpt-new | $1 | $2 | - | - | - | - | - | - | - | - |',
  '| gpt-other | $1 | $2 | $0 | - | - | - | - | - | - | - |'
]);

test('official parser distinguishes missing and free rates, and fails closed on changed markup', () => {
  expect(parseOpenAI(markdown)[1].short.cacheRead).toBeNull();
  expect(parseOpenAI(markdown)[2].short.cacheRead).toBe(0);
  expect(() => parseOpenAI('changed markup')).toThrow();
  expect(() => parseOpenAI(markdown.replace('$10', 'contact sales'))).toThrow();
});

test('official parser maps long-context annotations and honours the unknown cache-write convention', async () => {
  const annotated = openaiDoc([
    '| gpt-6-astra | $10 | $50 | $1 | $12.5 | $25 | $20 | $75 | $2 | $25 | $50 |',
    '| gpt-5.4 (<272K context length) | $2.50 | $15.00 | $0.25 | - | - | $5.00 | $22.50 | $0.50 | - | - |'
  ], [
    '| gpt-5.4-mini | $0.75 | $4.50 | $0.075 |',
    '| gpt-4o (legacy tier) | $1 | - | - |'
  ]);
  const rows = parseOpenAI(annotated);
  expect(rows.map(r => r.model)).toEqual(['gpt-6-astra', 'gpt-5.4', 'gpt-5.4-mini']);
  expect(rows[1]).toMatchObject({ threshold: 272000, long: { output: 22.5, cacheWrite: null } });
  // The 4-column legacy table has no cache-write column at all.
  expect(rows[2]).toMatchObject({ short: { uncached: 0.75, cacheRead: 0.075, cacheWrite: null, output: 4.5 }, long: null });
  const fetchSource = async url => url.includes('openrouter') ? { data: Array.from({ length: 10 }, (_, i) => model('vendor/new-' + i)) } : url.includes('deepseek') ? deepSeekHtml : url.includes('claude.com') ? anthropicMd : url.includes('google') ? googleHtml : annotated;
  // Reviewed rules estimate unpublished cache writes at the input price: not a change.
  const reviewed = await collect({ fetchSource, at, deepSeekBaseline });
  expect(reviewed.report.candidates.filter(c => c.source.includes('openai'))).toEqual([]);
  // A differing long-context rate is still proposed for review.
  const stale = structuredClone(pricing.BUILTIN);
  stale.rules.find(r => r.family === 'openai' && r.canonical === 'gpt-5.4' && !r.effectiveTo).contextTiers.long.output = 30;
  const changed = await collect({ fetchSource, at, baseCatalog: stale, deepSeekBaseline });
  expect(changed.report.candidates.filter(c => c.source.includes('openai')).map(c => c.model)).toEqual(['gpt-5.4']);
  expect(changed.report.autoPublished.map(r => r.canonical)).not.toContain('gpt-5.4');
});

test('official parser maps the reordered 11-column table by header, not by position', () => {
  const reordered = `### Standard pricing data
| Model | Short context output | Short context input | Short context 30m write | Short context 12h write | Short context cached input | Long context output | Long context input | Long context 30m write | Long context cached input |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| gpt-6-astra | $50 | $10 | $12.5 | $25 | $1 | $75 | $20 | $25 | $2 |
| gpt-a | $2 | $1 | $2.5 | $5 | $0.1 | $3 | $4 | $5 | $0.2 |
| gpt-b | $4 | $2 | $5 | $10 | $0.2 | $6 | $8 | $10 | $0.4 |
### Batch pricing data`;
  // Same numbers as the catalog: only the 30m write is the cacheWrite rate, and
  // the column order must not shift any price into the wrong slot.
  expect(parseOpenAI(reordered)[0]).toMatchObject({
    short: { uncached: 10, cacheRead: 1, cacheWrite: 12.5, output: 50 },
    long: { uncached: 20, cacheRead: 2, cacheWrite: 25, output: 75 }
  });
  // A table without a recognizable header fails closed instead of guessing.
  expect(() => parseOpenAI('### Standard pricing data\n| gpt-a | $1 | $2 |\n### Batch pricing data')).toThrow();
});

test('official parser reads only the Standard section when Fast and Ultrafast tables follow it', () => {
  const standard = openaiDoc(['| gpt-6-astra | $10 | $50 | $1 | $12.5 | $25 | $20 | $75 | $2 | $25 | $50 |',
    '| gpt-a | $1 | $2 | $0.1 | $1.25 | $2.5 | $2 | $3 | $0.2 | $2.5 | $5 |', '| gpt-b | $2 | $4 | $0.2 | $2.5 | $5 | $4 | $6 | $0.4 | $5 | $10 |'],
    ['| gpt-4o | $2.50 | $10.00 | $1.25 |']).replace('### Batch pricing data', '');
  // The 2026-12 page: Fast (2x) and Ultrafast (3x) tables for the same models sit before Batch.
  const money = value => '$' + value;
  const tier = (name, x) => ['', name === 'Fast' ? 'Fast' : 'Ultrafast', '', '### ' + name + ' pricing data', '', openaiHeader,
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    '| gpt-6-astra | ' + [10, 50, 1, 12.5, 25, 20, 75, 2, 25, 50].map(v => money(v * x)).join(' | ') + ' |', '',
    '| Model | Input | Output | Cached input |', '| --- | --- | --- | --- |', '| gpt-4o | ' + [2.5, 10, 1.25].map(v => money(v * x)).join(' | ') + ' |', ''].join('\n');
  const rows = parseOpenAI(standard + tier('Fast', 2) + tier('Ultrafast', 3) + '\n### Batch pricing data\n\n#### Batch\n');
  expect(rows.map(row => row.model)).toEqual(['gpt-6-astra', 'gpt-a', 'gpt-b', 'gpt-4o']);
  expect(rows[0].short).toEqual({ uncached: 10, cacheRead: 1, cacheWrite: 12.5, output: 50 });
  expect(rows[3].short).toEqual({ uncached: 2.5, cacheRead: 1.25, cacheWrite: null, output: 10 });
});

test('structured collector scopes models to OpenRouter and rejects unsupported billing dimensions', () => {
  const rule = openRouterRule(model(), at);
  expect(rule).toMatchObject({ family: 'openrouter', rates: { uncached: 1, output: 2, cacheRead: 0, cacheWrite: null } });
  expect(openRouterRule({ ...model(), pricing: { ...model().pricing, image: '1' } }, at)).toBeNull();
  expect(openRouterRule({ ...model(), architecture: { output_modalities: ['text', 'image'] } }, at)).toBeNull();
  expect(openRouterRule({ ...model(), pricing: { prompt: null, completion: '1' } }, at)).toBeNull();
});

test('observed changes preserve historical prices and ignore property order', () => {
  const catalog = structuredClone(pricing.BUILTIN);
  const first = openRouterRule(model(), at);
  expect(appendObservedRule(catalog, first, at)).toBe(true);
  const reversed = { ...first, rates: Object.fromEntries(Object.entries(first.rates).reverse()) };
  expect(appendObservedRule(catalog, reversed, at)).toBe(false);
  const nextAt = '2026-09-19T00:00:00.000Z';
  const next = openRouterRule({ ...model(), pricing: { ...model().pricing, prompt: '0.000002' } }, nextAt);
  expect(appendObservedRule(catalog, next, nextAt)).toBe(true);
  const engine = pricing.createPricing(catalog);
  const usage = { providerId: 'openrouter', model: model().id, uncached: 1000000 };
  expect(engine.priceUsage({ ...usage, time: Date.parse(nextAt) - 1 }).amount).toBe(1);
  expect(engine.priceUsage({ ...usage, time: Date.parse(nextAt) }).amount).toBe(2);
  expect(engine.priceUsage({ ...usage, providerId: 'other-provider' }).amount).toBeNull();
});

test('collection separates reviewed official candidates and publishes only validated structured rows', async () => {
  const fetchSource = source;
  const result = await collect({ fetchSource, at, deepSeekBaseline });
  expect(result.report.failures).toEqual([]);
  expect(result.report.changes).toBe(12);
  expect(result.report.autoPublished.map(r => r.canonical).sort()).toEqual(['gpt-new', 'gpt-other']);
  expect(result.report.candidates).toEqual([]);
  for (const model of ['gpt-new', 'gpt-other']) expect(result.catalog.rules.find(r => r.canonical === model)?.note).toMatch(/^\[provisional\]/);
  expect(result.catalog.version).toBe(pricing.BUILTIN.version + 1);
  const repeat = await collect({ fetchSource, at, baseCatalog: result.catalog, deepSeekBaseline });
  expect(repeat.report.changes).toBe(0);
  const failed = await collect({ fetchSource: async () => { throw new Error('offline'); }, at });
  expect(failed.report.failures).toHaveLength(5);
  expect(failed.catalog).toEqual(pricing.BUILTIN);
});

test('official Anthropic and Google adapters auto-publish new models as provisional', async () => {
  const anthropicNew = anthropicMd.replace('| Claude Opus 5 |', '| Claude New 6 |').replace('$5 / MTok | $6.25 / MTok | $10 / MTok | $0.50 / MTok | $25 / MTok', '$3 / MTok | $3.75 / MTok | $6 / MTok | $0.30 / MTok | $15 / MTok');
  const googleNew = googleHtml.replace('gemini-3.8-flash', 'gemini-new').replace('Gemini 3.8 Flash', 'Gemini Next').replace('$0.75', '$1').replace('$3.75', '$5').replace('$0.075', '$0.10');
  const fetchSource = async url => url.includes('openrouter') ? { data: Array.from({ length: 10 }, (_, i) => model('vendor/new-' + i)) }
    : url.includes('deepseek') ? deepSeekHtml : url.includes('claude.com') ? anthropicNew : url.includes('google') ? googleNew : markdown;
  const result = await collect({ fetchSource, at, deepSeekBaseline });
  expect(result.report.failures).toEqual([]);
  expect(parseAnthropic(anthropicNew)).toEqual([{ model: 'claude-new-6', display: 'Claude New 6', rates: { uncached: 3, cacheWrite: 3.75, cacheRead: 0.3, output: 15 }, cacheWrite1h: 6 }]);
  expect(parseGoogle(googleNew)).toEqual([
    { model: 'gemini-new', display: 'Gemini Next', rates: { uncached: 1, cacheWrite: 1, cacheRead: 0.1, output: 5 } }
  ]);
  const anthropicRule = result.report.autoPublished.find(r => r.canonical === 'claude-new-6');
  const googleRule = result.report.autoPublished.find(r => r.canonical === 'gemini-new');
  expect(anthropicRule).toMatchObject({ confidence: 'estimated', note: expect.stringMatching(/^\[provisional\]/), rates: { uncached: 3, cacheWrite: 3.75, cacheRead: 0.3, output: 15 } });
  expect(googleRule).toMatchObject({ confidence: 'estimated', note: expect.stringMatching(/^\[provisional\]/), rates: { uncached: 1, cacheWrite: 1, cacheRead: 0.1, output: 5 } });
  expect(result.catalog.rules.some(r => r.canonical === 'claude-new-6' || r.canonical === 'gemini-new')).toBe(true);
  const engine = pricing.createPricing(result.catalog);
  expect(engine.priceUsage({ providerId: 'anthropic', model: 'claude-new-6', time: Date.parse(at), uncached: 1000000, output: 1000000 })).toMatchObject({ status: 'estimated' });
  expect(() => parseAnthropic('changed')).toThrow();
  expect(() => parseGoogle('<html></html>')).toThrow();
});

test('auto provisional policy skips retired and non-text models', async () => {
  const retiredAnthropic = anthropicMd.replace('| Claude Opus 5 |', '| Claude Retired 1 (retired, except legacy deployments) |');
  const nonTextGoogle = googleHtml + '<h2 id="gemini-image-1">Gemini Image 1</h2><table class="pricing-table"><tr><td>Input price</td><td>Free</td><td>$1</td></tr><tr><td>Output price</td><td>Free</td><td>$2</td></tr></table>';
  const fetchSource = async url => url.includes('openrouter') ? { data: Array.from({ length: 10 }, (_, i) => model('vendor/new-' + i)) }
    : url.includes('deepseek') ? deepSeekHtml : url.includes('claude.com') ? retiredAnthropic : url.includes('google') ? nonTextGoogle : markdown;
  const result = await collect({ fetchSource, at, deepSeekBaseline });
  expect(result.report.failures).toEqual([]);
  expect(result.report.autoPublished.map(r => r.canonical)).not.toContain('claude-retired-1');
  expect(result.report.autoPublished.map(r => r.canonical)).not.toContain('gemini-image-1');
  expect(result.report.candidates.find(c => c.model === 'claude-retired-1')).toMatchObject({ reason: 'Missing official model coverage' });
  expect(result.report.candidates.find(c => c.model === 'gemini-image-1')).toBeUndefined();
  expect(parseAnthropic(retiredAnthropic)[0]).toMatchObject({ model: 'claude-retired-1', restricted: true });
});

test('Anthropic display names drop availability notes with nested parentheses', () => {
  const nested = anthropicMd.replace('| Claude Opus 5 |', '| Claude Opus 4.1 ([retired, except on Claude Models on Google Cloud (Google managed) and Bedrock](https://example.test/deprecations)) |');
  expect(parseAnthropic(nested)[0]).toMatchObject({ model: 'claude-opus-4-1', display: 'Claude Opus 4.1', restricted: true });
});

const markdocCell = lines => lines.map((line, i) => (i ? '  ' : '  * ') + line).join('\n');
const markdocSection = (id, title, cells, { tabs = true } = {}) => {
  const rows = [['Feature', 'Free Tier', 'Paid Tier, per 1M tokens in USD'], ...cells]
    .map(row => row.map(cell => markdocCell([].concat(cell))).join('\n')).join('\n\n  ---\n\n');
  const table = `  {% table %}\n${rows}\n  {% /table %}`;
  const batch = `  {% table %}\n  * Feature\n  * Free Tier\n  * Paid Tier\n\n  ---\n\n  * Input price\n  * Not available\n  * $0.01\n  {% /table %}`;
  return `## ${title}  {% id="${id}" %}\n\n*[\`${id}\`](/docs/models/${id})*\n\n`
    + (tabs ? `{% tabs %}\n  {% tab title="Standard" %}\n${table}\n  {% /tab %}\n\n  {% tab title="Batch" %}\n${batch}\n  {% /tab %}\n{% /tabs %}\n` : table + '\n');
};
const googleMarkdoc = [
  '# Gemini Developer API pricing\n',
  markdocSection('gemini-3.8-flash', 'Gemini 3.8 Flash', [
    ['Input price', 'Free of charge', ['$0.75 through December 31, 2026.', '$1.50 starting January 1, 2027.']],
    ['Output price (including thinking tokens)', 'Free of charge', ['$3.75 through December 31, 2026.', '$7.50 starting January 1, 2027.']],
    ['Context caching price', 'Free of charge', ['$0.075 through December 31, 2026.', '$0.15 starting January 1, 2027.',
      '$0.50 / 1,000,000 tokens per hour (storage price) through December 31, 2026.', '$1.00 / 1,000,000 tokens per hour (storage price) starting January 1, 2027.']],
    ['Grounding with Google Search{% sup %}*{% /sup %}', 'Not available', 'then $14 per 1,000 requests']
  ]),
  '## Genie 4  {% id="genie-4" %}\n\n{% table %}\n* Input price\n* Free\n* $9\n{% /table %}\n',
  markdocSection('gemini-next-pro', 'Gemini Next Pro', [
    ['Input price', 'Not available', ['$2.00, prompts <= 200k tokens', '$4.00, prompts > 200k tokens']],
    ['Output price (including thinking tokens)', 'Not available', ['$12.00, prompts <= 200k tokens', '$18.00, prompts > 200k']]
  ]),
  markdocSection('gemini-next-flash', 'Gemini Next Flash', [
    ['Input price', 'Free of charge', '$1.00'],
    ['Output price (including thinking tokens)', 'Free of charge', '$5.00'],
    ['Context caching price', 'Free of charge', ['$0.10', 'Implicit caching only (explicit caching is not supported).']]
  ], { tabs: false }),
  '## Pricing for tools  {% id="pricing-for-tools" %}\n'
].join('\n');

test('Google adapter parses the Markdoc page, scheduled changes and context tiers', () => {
  expect(parseGoogle(googleMarkdoc)).toEqual([
    { model: 'gemini-3.8-flash', display: 'Gemini 3.8 Flash', rates: { uncached: 0.75, cacheWrite: 0.75, cacheRead: 0.075, output: 3.75 },
      scheduled: [{ effectiveFrom: '2027-01-01T00:00:00.000Z', rates: { uncached: 1.5, cacheWrite: 1.5, cacheRead: 0.15, output: 7.5 } }] },
    { model: 'gemini-next-pro', display: 'Gemini Next Pro', rates: { uncached: 2, cacheWrite: 2, cacheRead: null, output: 12 }, tiered: true },
    { model: 'gemini-next-flash', display: 'Gemini Next Flash', rates: { uncached: 1, cacheWrite: 1, cacheRead: 0.1, output: 5 } }
  ]);
  const scheduledHtml = googleHtml.replace('<td>$0.75</td>', '<td>$0.75 through December 31, 2026.<br>$1.50 starting January 1, 2027.</td>');
  expect(parseGoogle(scheduledHtml)[0].scheduled).toEqual([{ effectiveFrom: '2027-01-01T00:00:00.000Z', rates: { uncached: 1.5, cacheWrite: 1.5, cacheRead: 0.075, output: 3.75 } }]);
  expect(() => parseGoogle('## Gemini X  {% id="gemini-x" %}\n\nNo table yet.')).toThrow('Google pricing table incomplete');
});

// The Markdown page served since 2026-12: `{#id}` anchors, a bare tier line
// before each HTML table, <th> cells in body rows and unescaped `<=` / `>`.
const htmlCell = (tag, lines) => `<${tag}>\n\n${[].concat(lines).join('   \n')}\n\n</${tag}>`;
const htmlTable = rows => '<table>\n<thead>\n<tr>\n' + ['Feature', 'Free Tier', 'Paid Tier, per 1M tokens in USD'].map(cell => htmlCell('th', cell)).join('\n')
  + '\n</tr>\n</thead>\n<tbody>\n' + rows.map((row, i) => '<tr>\n' + row.map(cell => htmlCell(i ? 'td' : 'th', cell)).join('\n') + '\n</tr>').join('\n') + '\n</tbody>\n</table>';
const markdownSection = (id, title, rows, tiers = ['Standard', 'Batch']) => `## ${title} {#${id}}\n\n*[\`${id}\`](/docs/models/${id})*\n\nAbout the model.\n\n`
  + (tiers.length ? tiers.map(tier => `${tier}\n\n${htmlTable(tier === 'Standard' ? rows : [['Input price', 'Not available', '$0.01'], ['Output price', 'Not available', '$0.02']])}`).join('\n\n') : htmlTable(rows)) + '\n';
const googleMarkdown = [
  '> ## AI Agent Context\n> - Full documentation index: https://aistudio.google.com/llms.txt\n\n# Gemini Developer API pricing\n',
  markdownSection('gemini-3.8-flash', 'Gemini 3.8 Flash', [
    ['Input price', 'Free of charge', ['$0.75 through December 31, 2026.', '$1.50 starting January 1, 2027.']],
    ['Output price (including thinking tokens)', 'Free of charge', ['$3.75 through December 31, 2026.', '$7.50 starting January 1, 2027.']],
    ['Context caching price', 'Free of charge', ['$0.075 through December 31, 2026.', '$0.15 starting January 1, 2027.',
      '$0.50 / 1,000,000 tokens per hour (storage price) through December 31, 2026.', '$1.00 / 1,000,000 tokens per hour (storage price) starting January 1, 2027.']],
    ['Grounding with Google Search', 'Not available', 'then $14 per 1,000 requests (subject to a [daily cap](/docs/pricing#pricing-for-tools))']
  ], ['Standard', 'Batch', 'Flex', 'Priority']),
  '## Genie 4 {#genie-4}\n\n' + htmlTable([['Input price', 'Free', '$9'], ['Output price', 'Free', '$9']]) + '\n',
  markdownSection('gemini-next-pro', 'Gemini Next Pro', [
    ['Input price', 'Not available', ['$2.00, prompts <= 200k tokens', '$4.00, prompts > 200k tokens']],
    ['Output price (including thinking tokens)', 'Not available', ['$12.00, prompts <= 200k tokens', '$18.00, prompts > 200k']],
    ['Context caching price', 'Not available', ['$0.20, prompts <= 200k tokens', '$0.40, prompts > 200k', '$4.50 / 1,000,000 tokens per hour (storage price)']]
  ]) + '\n### How billing works {#next-billing}\n\nBilled per token.\n',
  markdownSection('gemini-next-flash', 'Gemini Next Flash', [
    ['Input price', 'Free of charge', '$1.00'],
    ['Output price (including thinking tokens)', 'Free of charge', '$5.00'],
    ['Context caching price', 'Free of charge', ['$0.10', 'Implicit caching only (explicit caching is not supported).']]
  ], []),
  // Only a Batch table: no Standard price to monitor.
  markdownSection('gemini-batch-only', 'Gemini Batch Only', [], ['Batch']),
  '## Pricing for tools {#pricing-for-tools}\n'
].join('\n');

test('Google adapter parses the Markdown page: Standard tables, scheduled changes and context tiers', () => {
  expect(parseGoogle(googleMarkdown)).toEqual([
    { model: 'gemini-3.8-flash', display: 'Gemini 3.8 Flash', rates: { uncached: 0.75, cacheWrite: 0.75, cacheRead: 0.075, output: 3.75 },
      scheduled: [{ effectiveFrom: '2027-01-01T00:00:00.000Z', rates: { uncached: 1.5, cacheWrite: 1.5, cacheRead: 0.15, output: 7.5 } }] },
    { model: 'gemini-next-pro', display: 'Gemini Next Pro', rates: { uncached: 2, cacheWrite: 2, cacheRead: 0.2, output: 12 }, tiered: true },
    { model: 'gemini-next-flash', display: 'Gemini Next Flash', rates: { uncached: 1, cacheWrite: 1, cacheRead: 0.1, output: 5 } }
  ]);
  expect(() => parseGoogle('## Gemini X {#gemini-x}\n\nNo table yet.')).toThrow('Google pricing table incomplete');
  expect(() => parseGoogle('# Gemini Developer API pricing\n\n## Overview {#overview}\n')).toThrow('Google pricing page changed');
});

test.each([['Markdoc', googleMarkdoc], ['Markdown', googleMarkdown]])('Google scheduled changes and context tiers stay in review until a reviewed rule covers them (%s page)', { timeout: 20000 }, async (_, googlePage) => {
  const fetchSource = async url => url.includes('openrouter') ? { data: Array.from({ length: 10 }, (_, i) => model('vendor/new-' + i)) }
    : url.includes('deepseek') ? deepSeekHtml : url.includes('claude.com') ? anthropicMd : url.includes('google') ? googlePage : markdown;
  // Independent of the bundled catalog: start from gemini-3.8-flash without its 2027 rule.
  const base = structuredClone(pricing.BUILTIN);
  base.rules = base.rules.filter(r => !(r.canonical === 'gemini-3.8-flash' && r.effectiveFrom));
  const result = await collect({ fetchSource, at, deepSeekBaseline, baseCatalog: base });
  expect(result.report.failures).toEqual([]);
  const google = result.report.candidates.filter(c => c.source === 'https://aistudio.google.com/docs/pricing');
  expect(google.map(c => [c.model, c.reason])).toEqual([
    ['gemini-3.8-flash', 'Review scheduled official price change'],
    ['gemini-next-pro', 'Review context tiers before auto-publishing']
  ]);
  expect(google[0]).toMatchObject({ effectiveFrom: '2027-01-01T00:00:00.000Z', rates: { uncached: 1.5, cacheRead: 0.15, output: 7.5 } });
  expect(result.report.autoPublished.map(r => r.canonical)).toContain('gemini-next-flash');
  expect(result.report.autoPublished.map(r => r.canonical)).not.toContain('gemini-next-pro');

  const reviewed = structuredClone(base);
  const current = reviewed.rules.find(r => r.canonical === 'gemini-3.8-flash');
  current.effectiveTo = '2027-01-01T00:00:00Z';
  reviewed.rules.push({ ...structuredClone(current), id: 'google/gemini-3.8-flash@2027-01-01', effectiveFrom: '2027-01-01T00:00:00Z',
    rates: { uncached: 1.5, cacheWrite: 1.5, cacheRead: 0.15, output: 7.5 } });
  delete reviewed.rules.at(-1).effectiveTo;
  const covered = await collect({ fetchSource, at, deepSeekBaseline, baseCatalog: reviewed });
  expect(covered.report.candidates.find(c => c.model === 'gemini-3.8-flash')).toBeUndefined();
});

test('custom price times are Beijing time regardless of the host timezone', () => {
  const draft = { ...blankDraft('yi-api', 'gpt-6-astra'), uncached: '1', output: '2', from: '2026-09-17T08:00', to: '2026-10-01T00:00' };
  const rule = draftRule(draft, [], new Date(at));
  expect(rule.effectiveFrom).toBe('2026-09-17T00:00:00.000Z');
  expect(rule.effectiveTo).toBe('2026-09-30T16:00:00.000Z');
  expect(ruleDraft(rule).from).toBe('2026-09-17T08:00');
  expect(ruleDraft(rule).to).toBe('2026-10-01T00:00');
  expect(fmtBeijing('2026-09-17T00:00:00.000Z')).toBe('2026-09-17 08:00');
  // status.lastSuccessAt is a millisecond number; invalid values render empty instead of throwing.
  expect(fmtBeijing(Date.parse('2026-09-17T00:00:00.000Z'))).toBe('2026-09-17 08:00');
  expect(fmtBeijing(NaN)).toBe('');
  expect(fmtBeijing('not-a-time')).toBe('');
  expect(() => draftRule({ ...draft, from: 'not-a-time' }, [])).toThrow();
});

test('custom price editor round-trips context tiers and keeps blanks distinct from zero', () => {
  const draft = { ...blankDraft('yi-api', 'gpt-6-astra'), uncached: '1', output: '2', cacheRead: '0', threshold: '272000', longUncached: '2', longOutput: '3', priority: '2', from: '2026-09-17T08:00' };
  const rule = draftRule(draft, [], new Date(at));
  expect(rule.contextTiers.short.cacheWrite).toBeNull();
  expect(rule.contextTiers.short.cacheRead).toBe(0);
  expect(ruleDraft(rule)).toEqual(draft);
  expect(() => draftRule({ ...draft, uncached: '-1' }, [])).toThrow();
  expect(missingModels([{ sessions: [{ slotUsage: [{ providerId: 'x', model: 'y', cost: { status: 'partial', unpricedTokens: 12 } }, { cost: { status: 'subscription', unpricedTokens: 20 } }] }] }])).toEqual([{ provider: 'x', model: 'y', tokens: 12 }]);
});


test('DeepSeek monitoring reports changed rates and uncovered models without publishing them', async () => {
  const fetchSource = async url => url.includes('deepseek') ? deepSeekHtml.replace('deepseek-flash', 'deepseek-new').replace('高峰 2', '高峰 3') : url.includes('openrouter') ? { data: Array.from({ length: 10 }, (_, i) => model('vendor/new-' + i)) } : url.includes('claude.com') ? anthropicMd : url.includes('google') ? googleHtml : markdown;
  const result = await collect({ fetchSource, at, deepSeekBaseline });
  expect(result.report.failures).toEqual([]);
  const candidates = result.report.candidates.filter(c => c.source.includes('deepseek'));
  expect(candidates).toHaveLength(2);
  expect(candidates[1].model).toBe('deepseek-new');
  expect(result.catalog.rules.some(r => r.canonical === 'deepseek-new')).toBe(false);
  expect(() => deepSeekObservation('<article>captcha</article>')).toThrow();
});
