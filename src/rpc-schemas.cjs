// The host imports zod as ESM; the browser bundles it. Keep the schema
// definitions independent of module-loading semantics in both artifacts.
const { MAX_CATALOG_BYTES, MAX_OVERRIDES_BYTES, utf8ByteLength } = require('./pricing-validation.cjs');
const { ALERT_MAX, ALERT_LIMIT, ALERT_ID_MAX, ALERT_CURRENCY_MAX } = require('./balance-alerts.cjs');
const { BUDGET_MAX } = require('./monthly-budget.cjs');
module.exports = function createRpcSchemas(z) {
const payloadString = limit => z.string().max(limit).refine(value => utf8ByteLength(value) <= limit, 'UTF-8 payload is too large');

// Aggregate payload validation uses the hand-written fast strict validator below;
// the smaller RPC endpoints keep concise Zod schemas.
const _balanceAccount$schema = z.object({
  provider: z.literal('deepseek'), name: z.string(), status: z.enum(['ok', 'stale', 'unconfigured', 'error']),
  currency: z.string(), total: z.number().nonnegative().nullable(), toppedUp: z.number().nonnegative().nullable(),
  granted: z.number().nonnegative().nullable(), fetchedAt: z.number().nonnegative().nullable(),
  topUpUrl: z.string().url(), errorCode: z.string().nullable(),
}).strict()
const _balanceResult$schema = z.object({
  generatedAt: z.number().nonnegative(), accounts: z.array(_balanceAccount$schema),
  warnings: z.array(z.object({ code: z.string(), message: z.string() }).strict()),
}).strict()
const _providerStatus$schema = z.enum(['pending', 'ok', 'not-configured', 'unauthorized', 'rate-limited', 'unavailable', 'invalid-response', 'blocked', 'unsupported'])
const _provider$schema = z.object({
  id: z.string(), displayName: z.string(), providerFamily: z.string(), accountMode: z.enum(['balance', 'subscription', 'unsupported']),
  adapter: z.string().nullable(), configured: z.boolean(), status: _providerStatus$schema, fetchedAt: z.number().nonnegative().nullable(),
}).strict()
const _providersResult$schema = z.object({ generatedAt: z.number().nonnegative(), hostScope: z.string().optional(), providers: z.array(_provider$schema) }).strict()
const _balanceView$schema = z.object({
  currency: z.string(), remaining: z.number().nonnegative(), used: z.number().nonnegative().nullable(), total: z.number().nonnegative().nullable(),
  toppedUp: z.number().nonnegative().nullable(), granted: z.number().nonnegative().nullable(), unlimited: z.boolean(),
}).strict()
const _quotaWindow$schema = z.object({
  kind: z.string(), usedPercent: z.number().min(0).max(100), remainingPercent: z.number().min(0).max(100), resetsAt: z.number().nonnegative().nullable(),
}).strict()
const _account$schema = z.object({
  id: z.string(), displayName: z.string(), providerFamily: z.string(), mode: z.enum(['balance', 'subscription', 'unsupported']), adapter: z.string().nullable(),
  status: z.enum(['ok', 'not-configured', 'unauthorized', 'rate-limited', 'unavailable', 'invalid-response', 'blocked', 'unsupported']),
  stale: z.boolean(), fetchedAt: z.number().nonnegative(), lastSuccessAt: z.number().nonnegative().nullable(), errorCode: z.string().nullable(),
  missingCredential: z.string().nullable(), actionUrl: z.string().url().nullable(), balance: _balanceView$schema.nullable(), plan: z.string().nullable(), windows: z.array(_quotaWindow$schema),
  walletRoutes: z.array(z.string()).optional(),
}).strict()
const _accountResult$schema = z.object({
  generatedAt: z.number().nonnegative(), accounts: z.array(_account$schema),
  warnings: z.array(z.object({ providerId: z.string(), code: z.string(), message: z.string() }).strict()),
}).strict()
const _accountForce$schema = z.boolean().optional()
// Alert lines travel as a sorted entry list; balance-alerts.cjs owns the limits.
const _alertValue$shape = { amount: z.number().positive().max(ALERT_MAX), currency: z.string().min(1).max(ALERT_CURRENCY_MAX) }
const _alertEntry$schema = z.object({ id: z.string().min(1).max(ALERT_ID_MAX), ..._alertValue$shape }).strict()
const alertsRequestSchema = z.object({
  action: z.enum(['get', 'set', 'merge']), id: z.string().min(1).max(ALERT_ID_MAX).optional(),
  alert: z.object(_alertValue$shape).strict().nullable().optional(), entries: z.array(_alertEntry$schema).max(ALERT_LIMIT).optional(),
}).strict().optional()
const alertsResultSchema = z.object({ revision: z.number().int().nonnegative(), entries: z.array(_alertEntry$schema).max(ALERT_LIMIT) }).strict()
const _budgetValue$schema = z.object({ amount: z.number().positive().max(BUDGET_MAX), currency: z.literal('CNY') }).strict()
const budgetRequestSchema = z.object({
  action: z.enum(['get', 'set', 'merge']),
  budget: _budgetValue$schema.nullable().optional(),
}).strict().optional()
const budgetResultSchema = z.object({ revision: z.number().int().nonnegative(), budget: _budgetValue$schema.nullable() }).strict()
const pricingRequestSchema = z.object({ action: z.enum(['status', 'refresh', 'preview', 'save', 'rollback']), fingerprint: z.string().max(64).optional(), revision: z.number().int().nonnegative().optional(), version: z.number().int().positive().optional(), autoUpdate: z.boolean().optional(), overridesJson: payloadString(MAX_OVERRIDES_BYTES).optional() }).strict().optional();
const pricingResultSchema = z.object({ version: z.number().int().positive(), publishedAt: z.string(), fingerprint: z.string(), lastCheckAt: z.number().nullable(), lastSuccessAt: z.number().nullable(), error: z.string().nullable(), errorDetail: z.string().max(200).nullable().optional(), errorAt: z.number().nullable().optional(), attempts: z.number().int().nonnegative().optional(), consecutiveFailures: z.number().int().nonnegative().optional(), nextCheckAt: z.number().nullable().optional(), checkSource: z.enum(['primary', 'mirror']).nullable().optional(), revision: z.number().int().nonnegative(), autoUpdate: z.boolean(), pinnedVersion: z.number().nullable(), catalogJson: payloadString(MAX_CATALOG_BYTES), overridesJson: payloadString(MAX_OVERRIDES_BYTES), history: z.array(z.number().int().positive()), previewJson: z.string().optional() }).strict();



// Fast strict structural validator for stats/aggregate payloads.
// Keeps identical strict field, type, range, enum and URL checks as Zod while
// avoiding per-row schema allocation across thousands of sessions and slots.
const COST_SUMMARY_STATUSES = new Set(['exact', 'estimated', 'free', 'subscription', 'partial', 'unsupported']);
const COST_STATUSES = new Set(['exact', 'estimated', 'free', 'subscription', 'unsupported', 'ambiguous', 'partial']);
const SERVICE_TIERS = new Set(['standard', 'priority', 'batch', 'flex', 'unknown']);
const QUALITY_VALUES = new Set(['exact', 'partial', 'stale']);
const PRICING_BASES = new Set(['custom', 'reference', 'provider']);
const TIME_OF_USE_VALUES = new Set(['peak', 'offPeak']);
const VALID_URL_CACHE = new Set();

function isPlainObj(v) { return typeof v === 'object' && v !== null && !Array.isArray(v); }
function isNum(v) { return typeof v === 'number' && Number.isFinite(v); }
function isNonNeg(v) { return typeof v === 'number' && Number.isFinite(v) && v >= 0; }
function isPos(v) { return typeof v === 'number' && Number.isFinite(v) && v > 0; }
function isNonNegInt(v) { return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0; }
function isPosInt(v) { return typeof v === 'number' && Number.isSafeInteger(v) && v > 0; }
function isStr(v) { return typeof v === 'string'; }
function isBool(v) { return typeof v === 'boolean'; }
function isValidUrl(v) {
  if (typeof v !== 'string' || !v) return false;
  if (VALID_URL_CACHE.has(v)) return true;
  try {
    new URL(v);
    if (VALID_URL_CACHE.size < 256) VALID_URL_CACHE.add(v);
    return true;
  } catch {
    return false;
  }
}
function hasOwn(obj, key) { return Object.prototype.hasOwnProperty.call(obj, key); }
function ownKeyCount(obj) {
  let n = 0;
  for (const key in obj) if (hasOwn(obj, key)) n++;
  return n;
}
function checkStrict(obj, allowed, path) {
  let extra = null;
  for (const key in obj) {
    if (hasOwn(obj, key) && !allowed.has(key)) { extra = key; break; }
  }
  return extra === null ? null : { path, message: 'Unrecognized key: "' + extra + '"' };
}
function issue(path, message) { return { path, message }; }

const STATS_KEYS = new Set(['turns', 'steps', 'llmMs', 'toolMs', 'ttftMs', 'ttftSteps', 'decodeMs', 'decodeTokens', 'uncached', 'output', 'cacheRead', 'cacheWrite', 'reasoning']);
function checkStats(v, path) {
  if (!isPlainObj(v)) return issue(path, 'Expected object');
  let count = 0;
  for (const key of STATS_KEYS) {
    if (!hasOwn(v, key) || !isNonNeg(v[key])) return issue(path.concat(key), 'Expected non-negative number');
    count++;
  }
  if (ownKeyCount(v) !== count) return checkStrict(v, STATS_KEYS, path);
  return null;
}

const COST_TOTAL_PRICING_KEYS = new Set(['pricedAt']);
const COST_TOTAL_KEYS = new Set(['currency', 'amount', 'exactAmount', 'estimatedAmount', 'pricing']);
function checkCostTotal(v, path) {
  if (!isPlainObj(v)) return issue(path, 'Expected object');
  if (!hasOwn(v, 'currency') || !isStr(v.currency)) return issue(path.concat('currency'), 'Expected string');
  if (!hasOwn(v, 'amount') || !isNonNeg(v.amount)) return issue(path.concat('amount'), 'Expected non-negative number');
  if (!hasOwn(v, 'exactAmount') || !isNonNeg(v.exactAmount)) return issue(path.concat('exactAmount'), 'Expected non-negative number');
  if (!hasOwn(v, 'estimatedAmount') || !isNonNeg(v.estimatedAmount)) return issue(path.concat('estimatedAmount'), 'Expected non-negative number');
  let count = 4;
  if (hasOwn(v, 'pricing')) {
    count++;
    if (v.pricing !== undefined) {
      if (!isPlainObj(v.pricing)) return issue(path.concat('pricing'), 'Expected object');
      if (!hasOwn(v.pricing, 'pricedAt') || !isNonNeg(v.pricing.pricedAt)) return issue(path.concat('pricing', 'pricedAt'), 'Expected non-negative number');
      if (ownKeyCount(v.pricing) !== 1) return checkStrict(v.pricing, COST_TOTAL_PRICING_KEYS, path.concat('pricing'));
    }
  }
  if (ownKeyCount(v) !== count) return checkStrict(v, COST_TOTAL_KEYS, path);
  return null;
}

const COST_SUMMARY_KEYS = new Set(['status', 'totals', 'unpricedTokens', 'unknownRows']);
function checkCostSummary(v, path) {
  if (!isPlainObj(v)) return issue(path, 'Expected object');
  if (!hasOwn(v, 'status') || !COST_SUMMARY_STATUSES.has(v.status)) return issue(path.concat('status'), 'Invalid cost summary status');
  if (!hasOwn(v, 'totals') || !Array.isArray(v.totals)) return issue(path.concat('totals'), 'Expected array');
  for (let i = 0; i < v.totals.length; i++) {
    const err = checkCostTotal(v.totals[i], path.concat('totals', i));
    if (err) return err;
  }
  if (!hasOwn(v, 'unpricedTokens') || !isNonNeg(v.unpricedTokens)) return issue(path.concat('unpricedTokens'), 'Expected non-negative number');
  if (!hasOwn(v, 'unknownRows') || !isNonNegInt(v.unknownRows)) return issue(path.concat('unknownRows'), 'Expected non-negative integer');
  if (ownKeyCount(v) !== 4) return checkStrict(v, COST_SUMMARY_KEYS, path);
  return null;
}

const COST_PRICING_KEYS = new Set(['catalogVersion', 'ruleRevision', 'pricedAt', 'basis', 'historicalEstimate', 'calendarEstimate', 'timeOfUse', 'offPeakAmount', 'cacheSavingAmount', 'nativeAmount', 'nativeCurrency', 'fxRate', 'fxDate', 'fxSource']);
function checkCostPricing(v, path) {
  if (!isPlainObj(v)) return issue(path, 'Expected object');
  for (const key in v) {
    if (!hasOwn(v, key)) continue;
    if (!COST_PRICING_KEYS.has(key)) return issue(path, 'Unrecognized key: "' + key + '"');
    const val = v[key];
    if (val === undefined) continue;
    if (key === 'catalogVersion' && !isPosInt(val)) return issue(path.concat(key), 'Expected positive integer');
    else if ((key === 'ruleRevision' || key === 'nativeCurrency' || key === 'fxDate' || key === 'fxSource') && !isStr(val)) return issue(path.concat(key), 'Expected string');
    else if ((key === 'pricedAt' || key === 'offPeakAmount' || key === 'cacheSavingAmount' || key === 'nativeAmount') && !isNonNeg(val)) return issue(path.concat(key), 'Expected non-negative number');
    else if (key === 'fxRate' && !isPos(val)) return issue(path.concat(key), 'Expected positive number');
    else if (key === 'basis' && !PRICING_BASES.has(val)) return issue(path.concat(key), 'Invalid pricing basis');
    else if (key === 'timeOfUse' && !TIME_OF_USE_VALUES.has(val)) return issue(path.concat(key), 'Invalid timeOfUse');
    else if ((key === 'historicalEstimate' || key === 'calendarEstimate') && !isBool(val)) return issue(path.concat(key), 'Expected boolean');
  }
  return null;
}

const COST_KEYS = new Set(['status', 'amount', 'currency', 'exactAmount', 'estimatedAmount', 'unpricedTokens', 'ruleId', 'sourceUrl', 'retrievedAt', 'providerId', 'providerFamily', 'modelCanonical', 'pricing']);
function checkCost(v, path) {
  if (!isPlainObj(v)) return issue(path, 'Expected object');
  if (!hasOwn(v, 'status') || !COST_STATUSES.has(v.status)) return issue(path.concat('status'), 'Invalid cost status');
  if (!hasOwn(v, 'amount') || (v.amount !== null && !isNonNeg(v.amount))) return issue(path.concat('amount'), 'Expected non-negative number or null');
  if (!hasOwn(v, 'currency') || (v.currency !== null && !isStr(v.currency))) return issue(path.concat('currency'), 'Expected string or null');
  if (!hasOwn(v, 'exactAmount') || !isNonNeg(v.exactAmount)) return issue(path.concat('exactAmount'), 'Expected non-negative number');
  if (!hasOwn(v, 'estimatedAmount') || !isNonNeg(v.estimatedAmount)) return issue(path.concat('estimatedAmount'), 'Expected non-negative number');
  if (!hasOwn(v, 'unpricedTokens') || !isNonNeg(v.unpricedTokens)) return issue(path.concat('unpricedTokens'), 'Expected non-negative number');
  if (!hasOwn(v, 'ruleId') || (v.ruleId !== null && !isStr(v.ruleId))) return issue(path.concat('ruleId'), 'Expected string or null');
  if (!hasOwn(v, 'sourceUrl') || (v.sourceUrl !== null && !isValidUrl(v.sourceUrl))) return issue(path.concat('sourceUrl'), 'Expected valid URL or null');
  if (!hasOwn(v, 'retrievedAt') || (v.retrievedAt !== null && !isStr(v.retrievedAt))) return issue(path.concat('retrievedAt'), 'Expected string or null');
  if (!hasOwn(v, 'providerId') || !isStr(v.providerId)) return issue(path.concat('providerId'), 'Expected string');
  if (!hasOwn(v, 'providerFamily') || !isStr(v.providerFamily)) return issue(path.concat('providerFamily'), 'Expected string');
  if (!hasOwn(v, 'modelCanonical') || !isStr(v.modelCanonical)) return issue(path.concat('modelCanonical'), 'Expected string');
  let count = 12;
  if (hasOwn(v, 'pricing')) {
    count++;
    if (v.pricing !== undefined) {
      const err = checkCostPricing(v.pricing, path.concat('pricing'));
      if (err) return err;
    }
  }
  if (ownKeyCount(v) !== count) return checkStrict(v, COST_KEYS, path);
  return null;
}

const MODEL_USAGE_KEYS = new Set(['model', 'providerId', 'providerFamily', 'modelRaw', 'modelCanonical', 'accountType', 'uncached', 'output', 'cacheRead', 'cacheWrite', 'reasoning', 'cost']);
const LEGACY_IDENTITY_KEYS = ['providerId', 'providerFamily', 'modelRaw', 'modelCanonical', 'accountType'];
function checkModelUsage(v, path, legacy) {
  if (!isPlainObj(v)) return issue(path, 'Expected object');
  if (!hasOwn(v, 'model') || !isStr(v.model)) return issue(path.concat('model'), 'Expected string');
  let count = 1;
  for (const key of LEGACY_IDENTITY_KEYS) {
    if (hasOwn(v, key)) {
      count++;
      if (!(legacy && v[key] === undefined) && !isStr(v[key])) return issue(path.concat(key), 'Expected string');
    } else if (!legacy) return issue(path.concat(key), 'Expected string');
  }
  for (const key of ['uncached', 'output', 'cacheRead', 'cacheWrite', 'reasoning']) {
    if (!hasOwn(v, key) || !isNonNeg(v[key])) return issue(path.concat(key), 'Expected non-negative number');
    count++;
  }
  if (hasOwn(v, 'cost')) {
    count++;
    if (!(legacy && v.cost === undefined)) {
      const err = checkCostSummary(v.cost, path.concat('cost'));
      if (err) return err;
    }
  } else if (!legacy) return issue(path.concat('cost'), 'Expected object');
  if (ownKeyCount(v) !== count) return checkStrict(v, MODEL_USAGE_KEYS, path);
  return null;
}

const SLOT_KEYS = new Set(['slot', 'ms']);
function checkSlot(v, path) {
  if (!isPlainObj(v)) return issue(path, 'Expected object');
  if (!hasOwn(v, 'slot') || !isNonNegInt(v.slot)) return issue(path.concat('slot'), 'Expected non-negative integer');
  if (!hasOwn(v, 'ms') || !isNonNeg(v.ms)) return issue(path.concat('ms'), 'Expected non-negative number');
  if (ownKeyCount(v) !== 2) return checkStrict(v, SLOT_KEYS, path);
  return null;
}

const SLOT_STAT_KEYS = new Set(['slot', 'turns', 'steps', 'llmMs', 'toolMs', 'ttftMs', 'ttftSteps', 'decodeMs', 'decodeTokens']);
function checkSlotStat(v, path) {
  if (!isPlainObj(v)) return issue(path, 'Expected object');
  if (!hasOwn(v, 'slot') || !isNonNegInt(v.slot)) return issue(path.concat('slot'), 'Expected non-negative integer');
  let count = 1;
  for (const key of ['turns', 'steps', 'llmMs', 'toolMs', 'ttftMs', 'ttftSteps', 'decodeMs', 'decodeTokens']) {
    if (!hasOwn(v, key) || !isNonNeg(v[key])) return issue(path.concat(key), 'Expected non-negative number');
    count++;
  }
  if (ownKeyCount(v) !== count) return checkStrict(v, SLOT_STAT_KEYS, path);
  return null;
}

const USAGE_KEYS = new Set(['model', 'providerId', 'providerFamily', 'modelRaw', 'modelCanonical', 'accountType', 'serviceTier', 'contextTokens', 'contextOver512k', 'slot', 'time', 'calls', 'uncached', 'output', 'cacheRead', 'cacheWrite', 'reasoning', 'cost']);
function checkUsage(v, path, legacy) {
  if (!isPlainObj(v)) return issue(path, 'Expected object');
  if (!hasOwn(v, 'model') || !isStr(v.model)) return issue(path.concat('model'), 'Expected string');
  let count = 1;
  for (const key of LEGACY_IDENTITY_KEYS) {
    if (hasOwn(v, key)) {
      count++;
      if (!(legacy && v[key] === undefined) && !isStr(v[key])) return issue(path.concat(key), 'Expected string');
    } else if (!legacy) return issue(path.concat(key), 'Expected string');
  }
  if (!hasOwn(v, 'serviceTier') || !SERVICE_TIERS.has(v.serviceTier)) return issue(path.concat('serviceTier'), 'Invalid serviceTier');
  count++;
  if (hasOwn(v, 'contextTokens')) {
    count++;
    if (!(legacy && v.contextTokens === undefined) && !isNonNeg(v.contextTokens)) return issue(path.concat('contextTokens'), 'Expected non-negative number');
  } else if (!legacy) return issue(path.concat('contextTokens'), 'Expected non-negative number');
  if (!hasOwn(v, 'contextOver512k') || !isBool(v.contextOver512k)) return issue(path.concat('contextOver512k'), 'Expected boolean');
  if (!hasOwn(v, 'slot') || !isNonNegInt(v.slot)) return issue(path.concat('slot'), 'Expected non-negative integer');
  count += 2;
  if (hasOwn(v, 'time')) {
    count++;
    if (v.time !== undefined && !isNonNeg(v.time)) return issue(path.concat('time'), 'Expected non-negative number');
  }
  if (hasOwn(v, 'calls')) {
    count++;
    if (v.calls !== undefined && !isPosInt(v.calls)) return issue(path.concat('calls'), 'Expected positive integer');
  }
  for (const key of ['uncached', 'output', 'cacheRead', 'cacheWrite', 'reasoning']) {
    if (!hasOwn(v, key) || !isNonNeg(v[key])) return issue(path.concat(key), 'Expected non-negative number');
    count++;
  }
  if (hasOwn(v, 'cost')) {
    count++;
    if (!(legacy && v.cost === undefined)) {
      const err = checkCost(v.cost, path.concat('cost'));
      if (err) return err;
    }
  } else if (!legacy) return issue(path.concat('cost'), 'Expected object');
  if (ownKeyCount(v) !== count) return checkStrict(v, USAGE_KEYS, path);
  return null;
}

const SESSION_KEYS = new Set(['id', 'title', 'updatedAt', 'createdAt', 'model', 'providerId', 'providerFamily', 'modelRaw', 'modelCanonical', 'accountType', 'modelUsage', 'cost', 'archived', 'blank', 'subagent', 'origin', 'parentSession', 'seedLength', 'calls', 'stats', 'durMs', 'slots', 'slotStats', 'slotUsage', 'quality', 'cwd']);
function checkSession(v, path, legacy) {
  if (!isPlainObj(v)) return issue(path, 'Expected object');
  if (!hasOwn(v, 'id') || !isStr(v.id)) return issue(path.concat('id'), 'Expected string');
  if (!hasOwn(v, 'title') || (v.title !== null && !isStr(v.title))) return issue(path.concat('title'), 'Expected string or null');
  if (!hasOwn(v, 'updatedAt') || (v.updatedAt !== null && !isNum(v.updatedAt))) return issue(path.concat('updatedAt'), 'Expected number or null');
  if (!hasOwn(v, 'createdAt') || (v.createdAt !== null && !isNum(v.createdAt))) return issue(path.concat('createdAt'), 'Expected number or null');
  if (!hasOwn(v, 'model') || (v.model !== null && !isStr(v.model))) return issue(path.concat('model'), 'Expected string or null');
  let count = 5;
  for (const key of LEGACY_IDENTITY_KEYS) {
    if (hasOwn(v, key)) {
      count++;
      if (!(legacy && v[key] === undefined) && !isStr(v[key])) return issue(path.concat(key), 'Expected string');
    } else if (!legacy) return issue(path.concat(key), 'Expected string');
  }
  if (!hasOwn(v, 'modelUsage') || !Array.isArray(v.modelUsage)) return issue(path.concat('modelUsage'), 'Expected array');
  for (let i = 0; i < v.modelUsage.length; i++) {
    const err = checkModelUsage(v.modelUsage[i], path.concat('modelUsage', i), legacy);
    if (err) return err;
  }
  count++;
  if (hasOwn(v, 'cost')) {
    count++;
    if (!(legacy && v.cost === undefined)) {
      const err = checkCostSummary(v.cost, path.concat('cost'));
      if (err) return err;
    }
  } else if (!legacy) return issue(path.concat('cost'), 'Expected object');
  if (!hasOwn(v, 'archived') || !isBool(v.archived)) return issue(path.concat('archived'), 'Expected boolean');
  if (!hasOwn(v, 'blank') || !isBool(v.blank)) return issue(path.concat('blank'), 'Expected boolean');
  if (!hasOwn(v, 'subagent') || !isBool(v.subagent)) return issue(path.concat('subagent'), 'Expected boolean');
  if (!hasOwn(v, 'origin') || (v.origin !== null && !isStr(v.origin))) return issue(path.concat('origin'), 'Expected string or null');
  if (!hasOwn(v, 'parentSession') || (v.parentSession !== null && !isStr(v.parentSession))) return issue(path.concat('parentSession'), 'Expected string or null');
  if (!hasOwn(v, 'seedLength') || (v.seedLength !== null && !isNum(v.seedLength))) return issue(path.concat('seedLength'), 'Expected number or null');
  if (!hasOwn(v, 'calls') || !isNonNegInt(v.calls)) return issue(path.concat('calls'), 'Expected non-negative integer');
  const statsErr = hasOwn(v, 'stats') ? checkStats(v.stats, path.concat('stats')) : issue(path.concat('stats'), 'Expected object');
  if (statsErr) return statsErr;
  if (!hasOwn(v, 'durMs') || !isNonNeg(v.durMs)) return issue(path.concat('durMs'), 'Expected non-negative number');
  if (!hasOwn(v, 'slots') || !Array.isArray(v.slots)) return issue(path.concat('slots'), 'Expected array');
  for (let i = 0; i < v.slots.length; i++) {
    const err = checkSlot(v.slots[i], path.concat('slots', i));
    if (err) return err;
  }
  if (!hasOwn(v, 'slotStats') || !Array.isArray(v.slotStats)) return issue(path.concat('slotStats'), 'Expected array');
  for (let i = 0; i < v.slotStats.length; i++) {
    const err = checkSlotStat(v.slotStats[i], path.concat('slotStats', i));
    if (err) return err;
  }
  if (!hasOwn(v, 'slotUsage') || !Array.isArray(v.slotUsage)) return issue(path.concat('slotUsage'), 'Expected array');
  for (let i = 0; i < v.slotUsage.length; i++) {
    const err = checkUsage(v.slotUsage[i], path.concat('slotUsage', i), legacy);
    if (err) return err;
  }
  if (!hasOwn(v, 'quality') || !QUALITY_VALUES.has(v.quality)) return issue(path.concat('quality'), 'Invalid quality');
  if (!hasOwn(v, 'cwd') || (v.cwd !== null && !isStr(v.cwd))) return issue(path.concat('cwd'), 'Expected string or null');
  count += 14;
  if (ownKeyCount(v) !== count) return checkStrict(v, SESSION_KEYS, path);
  return null;
}

const PROJECT_KEYS = new Set(['id', 'name', 'path', 'sessionCount', 'subagentCount', 'lastActiveAt', 'stats', 'cost', 'sessions']);
function checkProject(v, path, legacy) {
  if (!isPlainObj(v)) return issue(path, 'Expected object');
  if (!hasOwn(v, 'id') || !isStr(v.id)) return issue(path.concat('id'), 'Expected string');
  if (!hasOwn(v, 'name') || !isStr(v.name)) return issue(path.concat('name'), 'Expected string');
  if (!hasOwn(v, 'path') || !isStr(v.path)) return issue(path.concat('path'), 'Expected string');
  if (!hasOwn(v, 'sessionCount') || !isNonNegInt(v.sessionCount)) return issue(path.concat('sessionCount'), 'Expected non-negative integer');
  if (!hasOwn(v, 'subagentCount') || !isNonNegInt(v.subagentCount)) return issue(path.concat('subagentCount'), 'Expected non-negative integer');
  if (!hasOwn(v, 'lastActiveAt') || (v.lastActiveAt !== null && !isNum(v.lastActiveAt))) return issue(path.concat('lastActiveAt'), 'Expected number or null');
  const statsErr = hasOwn(v, 'stats') ? checkStats(v.stats, path.concat('stats')) : issue(path.concat('stats'), 'Expected object');
  if (statsErr) return statsErr;
  let count = 7;
  if (hasOwn(v, 'cost')) {
    count++;
    if (!(legacy && v.cost === undefined)) {
      const err = checkCostSummary(v.cost, path.concat('cost'));
      if (err) return err;
    }
  } else if (!legacy) return issue(path.concat('cost'), 'Expected object');
  if (!hasOwn(v, 'sessions') || !Array.isArray(v.sessions)) return issue(path.concat('sessions'), 'Expected array');
  for (let i = 0; i < v.sessions.length; i++) {
    const err = checkSession(v.sessions[i], path.concat('sessions', i), legacy);
    if (err) return err;
  }
  count++;
  if (ownKeyCount(v) !== count) return checkStrict(v, PROJECT_KEYS, path);
  return null;
}

const SLOT_BLOCK_KEYS = new Set(['slot', 'projectId', 'name', 'colorIndex', 'ms']);
const TIMELINE_DAY_KEYS = new Set(['date', 'dayTotalMs', 'slotBlocks']);
const TIMELINE_KEYS = new Set(['slotMinutes', 'days']);
function checkTimeline(v, path) {
  if (!isPlainObj(v)) return issue(path, 'Expected object');
  if (!hasOwn(v, 'slotMinutes') || !isPosInt(v.slotMinutes)) return issue(path.concat('slotMinutes'), 'Expected positive integer');
  if (!hasOwn(v, 'days') || !Array.isArray(v.days)) return issue(path.concat('days'), 'Expected array');
  for (let i = 0; i < v.days.length; i++) {
    const day = v.days[i];
    const dp = path.concat('days', i);
    if (!isPlainObj(day)) return issue(dp, 'Expected object');
    if (!hasOwn(day, 'date') || !isStr(day.date)) return issue(dp.concat('date'), 'Expected string');
    if (!hasOwn(day, 'dayTotalMs') || !isNonNeg(day.dayTotalMs)) return issue(dp.concat('dayTotalMs'), 'Expected non-negative number');
    if (!hasOwn(day, 'slotBlocks') || !Array.isArray(day.slotBlocks)) return issue(dp.concat('slotBlocks'), 'Expected array');
    for (let j = 0; j < day.slotBlocks.length; j++) {
      const b = day.slotBlocks[j];
      const bp = dp.concat('slotBlocks', j);
      if (!isPlainObj(b)) return issue(bp, 'Expected object');
      if (!hasOwn(b, 'slot') || !isNonNegInt(b.slot)) return issue(bp.concat('slot'), 'Expected non-negative integer');
      if (!hasOwn(b, 'projectId') || !isStr(b.projectId)) return issue(bp.concat('projectId'), 'Expected string');
      if (!hasOwn(b, 'name') || !isStr(b.name)) return issue(bp.concat('name'), 'Expected string');
      if (!hasOwn(b, 'colorIndex') || !isNonNegInt(b.colorIndex)) return issue(bp.concat('colorIndex'), 'Expected non-negative integer');
      if (!hasOwn(b, 'ms') || !isNonNeg(b.ms)) return issue(bp.concat('ms'), 'Expected non-negative number');
      if (ownKeyCount(b) !== 5) return checkStrict(b, SLOT_BLOCK_KEYS, bp);
    }
    if (ownKeyCount(day) !== 3) return checkStrict(day, TIMELINE_DAY_KEYS, dp);
  }
  if (ownKeyCount(v) !== 2) return checkStrict(v, TIMELINE_KEYS, path);
  return null;
}

const WARNING_KEYS = new Set(['code', 'message', 'sessionId']);
const META_KEYS = new Set(['schemaVersion', 'source', 'hostScope', 'pricingVersion', 'pricingFingerprint', 'generatedAt', 'degraded', 'warnings']);
function checkMeta(v, path, legacy) {
  if (!isPlainObj(v)) return issue(path, 'Expected object');
  let count = 0;
  if (hasOwn(v, 'schemaVersion')) {
    count++;
    if (legacy) {
      if (v.schemaVersion !== undefined && v.schemaVersion !== 1) return issue(path.concat('schemaVersion'), 'Invalid schemaVersion');
    } else if (v.schemaVersion !== 2) {
      return issue(path.concat('schemaVersion'), 'Expected literal 2');
    }
  } else if (!legacy) {
    return issue(path.concat('schemaVersion'), 'Expected literal 2');
  }
  if (!hasOwn(v, 'source') || v.source !== 'host') return issue(path.concat('source'), 'Expected literal "host"');
  count++;
  if (hasOwn(v, 'hostScope')) {
    count++;
    if (v.hostScope !== undefined && !isStr(v.hostScope)) return issue(path.concat('hostScope'), 'Expected string');
  }
  if (hasOwn(v, 'pricingVersion')) {
    count++;
    if (v.pricingVersion !== undefined && !isPosInt(v.pricingVersion)) return issue(path.concat('pricingVersion'), 'Expected positive integer');
  }
  if (hasOwn(v, 'pricingFingerprint')) {
    count++;
    if (v.pricingFingerprint !== undefined && !isStr(v.pricingFingerprint)) return issue(path.concat('pricingFingerprint'), 'Expected string');
  }
  if (!hasOwn(v, 'generatedAt') || !isNonNeg(v.generatedAt)) return issue(path.concat('generatedAt'), 'Expected non-negative number');
  if (!hasOwn(v, 'degraded') || !isBool(v.degraded)) return issue(path.concat('degraded'), 'Expected boolean');
  if (!hasOwn(v, 'warnings') || !Array.isArray(v.warnings)) return issue(path.concat('warnings'), 'Expected array');
  count += 3;
  for (let i = 0; i < v.warnings.length; i++) {
    const w = v.warnings[i];
    const wp = path.concat('warnings', i);
    if (!isPlainObj(w)) return issue(wp, 'Expected object');
    if (!hasOwn(w, 'code') || !isStr(w.code)) return issue(wp.concat('code'), 'Expected string');
    if (!hasOwn(w, 'message') || !isStr(w.message)) return issue(wp.concat('message'), 'Expected string');
    let wc = 2;
    if (hasOwn(w, 'sessionId')) {
      wc++;
      if (w.sessionId !== undefined && !isStr(w.sessionId)) return issue(wp.concat('sessionId'), 'Expected string');
    }
    if (ownKeyCount(w) !== wc) return checkStrict(w, WARNING_KEYS, wp);
  }
  if (ownKeyCount(v) !== count) return checkStrict(v, META_KEYS, path);
  return null;
}

const RESULT_KEYS = new Set(['projects', 'cost', 'timeline', 'meta']);
function checkAggregatePayload(v, legacy) {
  if (!isPlainObj(v)) return issue([], 'Expected object');
  if (!hasOwn(v, 'projects') || !Array.isArray(v.projects)) return issue(['projects'], 'Expected array');
  for (let i = 0; i < v.projects.length; i++) {
    const err = checkProject(v.projects[i], ['projects', i], legacy);
    if (err) return err;
  }
  let count = 1;
  if (hasOwn(v, 'cost')) {
    count++;
    if (!(legacy && v.cost === undefined)) {
      const err = checkCostSummary(v.cost, ['cost']);
      if (err) return err;
    }
  } else if (!legacy) return issue(['cost'], 'Expected object');
  const tlErr = hasOwn(v, 'timeline') ? checkTimeline(v.timeline, ['timeline']) : issue(['timeline'], 'Expected object');
  if (tlErr) return tlErr;
  const metaErr = hasOwn(v, 'meta') ? checkMeta(v.meta, ['meta'], legacy) : issue(['meta'], 'Expected object');
  if (metaErr) return metaErr;
  count += 2;
  if (ownKeyCount(v) !== count) return checkStrict(v, RESULT_KEYS, []);
  return null;
}

function formatIssue(err) {
  const path = err.path.map((key, i) => typeof key === 'number' ? '[' + key + ']' : (i ? '.' : '') + key).join('');
  return (path || 'RPC result') + ': ' + err.message;
}

function createFastAggregateSchema(legacy) {
  const safeParse = (value) => {
    const err = checkAggregatePayload(value, legacy);
    if (err) return { success: false, error: { issues: [err] } };
    return { success: true, data: value };
  };
  return {
    safeParse,
    parse(value) {
      const err = checkAggregatePayload(value, legacy);
      if (err) throw new TypeError(formatIssue(err));
      return value;
    }
  };
}

const fastAggregateV2 = createFastAggregateSchema(false);
const fastAggregateLegacy = createFastAggregateSchema(true);

// Typert loaders before Harness 0.1.7 only register result codecs that are real
// Zod v4 schemas, so the manifests get the fast validator inside one. The browser
// bundle passes a Zod subset without `any` and only uses parseAggregateResult.
const aggregateSchema = typeof z.any !== 'function' ? undefined : z.any().check((ctx) => {
  const err = checkAggregatePayload(ctx.value, false);
  if (err) ctx.issues.push({ code: 'custom', input: ctx.value, path: err.path, message: formatIssue(err) });
});

function validate(schema, value) {
  const result = schema.safeParse(value);
  if (!result.success) {
    const issue = result.error.issues[0];
    const path = issue.path.map((key, i) => typeof key === 'number' ? '[' + key + ']' : (i ? '.' : '') + key).join('');
    throw new TypeError((path || 'RPC result') + ': ' + issue.message);
  }
  return value;
}

function parseAggregateResult(value) {
  return validate(value?.meta?.schemaVersion === undefined || value?.meta?.schemaVersion === 1 ? fastAggregateLegacy : fastAggregateV2, value);
}
const parseBalanceResult = value => validate(_balanceResult$schema, value);
const parseAccountResult = value => validate(_accountResult$schema, value);
const parseProvidersResult = value => validate(_providersResult$schema, value);

return {
  pricingRequestSchema, pricingResultSchema, parsePricingResult: value => validate(pricingResultSchema, value),
  aggregateSchema, balanceSchema: _balanceResult$schema,
  accountSchema: _accountResult$schema, providersSchema: _providersResult$schema, forceSchema: _accountForce$schema,
  alertsRequestSchema, alertsResultSchema, parseAlertsResult: value => validate(alertsResultSchema, value),
  budgetRequestSchema, budgetResultSchema, parseBudgetResult: value => validate(budgetResultSchema, value),
  parseAggregateResult, parseBalanceResult, parseAccountResult, parseProvidersResult
};
};
