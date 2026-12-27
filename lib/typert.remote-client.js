var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __commonJS = (cb, mod) => function __require() {
  try {
    return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
  } catch (e) {
    throw mod = 0, e;
  }
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// src/pricing-validation.cjs
var require_pricing_validation = __commonJS({
  "src/pricing-validation.cjs"(exports, module) {
    var MAX_CATALOG_BYTES = 8 * 1024 * 1024;
    var MAX_OVERRIDES_BYTES = 1 * 1024 * 1024;
    var MAX_ENVELOPE_BYTES = 2 * MAX_CATALOG_BYTES + 1024;
    var MAX_CACHE_BYTES = MAX_ENVELOPE_BYTES + 1024;
    function utf8ByteLength(value) {
      return new TextEncoder().encode(value).byteLength;
    }
    function snapshotJson(value, limit, label) {
      const json = JSON.stringify(value);
      check(utf8ByteLength(json) <= limit, label + " bytes");
      return json;
    }
    var FIELDS = ["uncached", "cacheRead", "cacheWrite", "output"];
    var TIERS = ["standard", "priority", "batch", "flex"];
    var RULE_KEYS = /* @__PURE__ */ new Set(["id", "family", "canonical", "aliases", "currency", "sourceUrl", "retrievedAt", "rates", "reasoningIncludedInOutput", "confidence", "legacy", "offPeak", "peak", "contextTiers", "contextThreshold", "serviceTiers", "tierMultipliers", "effectiveFrom", "effectiveTo", "observedFrom", "providerId", "accountType", "cacheWriteDurationUnknown", "cacheStorageUnknown", "cacheWritePriceUnknown", "note", "timeOfUse"]);
    function check(ok, label) {
      if (!ok) throw new TypeError("Invalid pricing: " + label);
    }
    function record(value) {
      return value !== null && typeof value === "object" && !Array.isArray(value);
    }
    function text(value, limit = 250) {
      return typeof value === "string" && value.length > 0 && value.length <= limit && !/[\x00-\x1f]/.test(value);
    }
    function timestamp(value) {
      return typeof value === "string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value) && Number.isFinite(Date.parse(value));
    }
    function source(value) {
      try {
        const u = new URL(value);
        return u.protocol === "https:" && !u.username && !u.password && !u.search && !u.hash;
      } catch {
        return false;
      }
    }
    function rates(value) {
      check(record(value) && Object.keys(value).length === 4, "rates");
      for (const k of FIELDS) check(value[k] === null || Number.isFinite(value[k]) && value[k] >= 0 && value[k] <= 1e7, k);
    }
    function tiers(value) {
      check(record(value) && Object.keys(value).length === 2, "context tiers");
      rates(value.short);
      rates(value.long);
    }
    function rule(value, custom) {
      check(record(value) && Object.keys(value).every((k) => RULE_KEYS.has(k)), "rule fields");
      for (const k of ["id", "family", "canonical"]) check(text(value[k]), k);
      check(["CNY", "USD"].includes(value.currency), "currency");
      check(["exact", "estimated"].includes(value.confidence), "confidence");
      check(value.sourceUrl === null && custom || source(value.sourceUrl), "source URL");
      check(typeof value.retrievedAt === "string" && /^\d{4}-\d\d-\d\d$/.test(value.retrievedAt) && Number.isFinite(Date.parse(value.retrievedAt)), "retrieved date");
      check(Array.isArray(value.aliases) && value.aliases.length > 0 && value.aliases.length <= 30 && value.aliases.every((a) => text(a) && a === a.toLowerCase()) && value.aliases.includes(value.canonical.toLowerCase()), "aliases");
      check(value.reasoningIncludedInOutput === true, "reasoning billing semantics");
      if (custom || value.providerId !== void 0) check(text(value.providerId), "provider ID");
      if (value.accountType !== void 0) check(["api", "relay", "local"].includes(value.accountType), "account type");
      for (const k of ["effectiveFrom", "effectiveTo", "observedFrom"]) if (value[k] !== void 0) check(timestamp(value[k]), k);
      if (value.effectiveFrom && value.effectiveTo) check(Date.parse(value.effectiveFrom) < Date.parse(value.effectiveTo), "effective interval");
      for (const k of ["cacheWriteDurationUnknown", "cacheStorageUnknown", "cacheWritePriceUnknown"]) if (value[k] !== void 0) check(typeof value[k] === "boolean", k);
      if (value.note !== void 0) check(text(value.note, 1e3), "note");
      const modes = [value.rates != null, value.legacy != null, value.contextTiers != null, value.serviceTiers != null, value.timeOfUse != null].filter(Boolean).length;
      check(modes === 1, "one rate mode required");
      if (value.timeOfUse) {
        const t = value.timeOfUse, c = t.calendar;
        check(value.family === "deepseek" && record(t) && Object.keys(t).every((k) => ["peak", "offPeak", "calendar"].includes(k)), "time of use");
        rates(t.peak);
        rates(t.offPeak);
        const day = (v) => typeof v === "string" && /^\d{4}-\d\d-\d\d$/.test(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;
        check(record(c) && Object.keys(c).every((k) => ["from", "to", "holidays", "sourceUrl"].includes(k)) && day(c.from) && day(c.to) && c.from <= c.to && source(c.sourceUrl), "calendar");
        check(Array.isArray(c.holidays) && c.holidays.length <= 1e3 && new Set(c.holidays).size === c.holidays.length && c.holidays.every((d) => day(d) && d >= c.from && d <= c.to), "calendar holidays");
      }
      if (value.rates != null) rates(value.rates);
      if (value.legacy) {
        check(value.family === "deepseek", "legacy family");
        rates(value.legacy);
        rates(value.peak);
        rates(value.offPeak);
      }
      if (value.contextTiers) {
        tiers(value.contextTiers);
        check(Number.isSafeInteger(value.contextThreshold) && value.contextThreshold > 0, "context threshold");
      }
      if (value.serviceTiers) {
        check(record(value.serviceTiers) && Object.keys(value.serviceTiers).every((k) => TIERS.includes(k)), "service tiers");
        for (const v of Object.values(value.serviceTiers)) tiers(v);
      }
      if (value.tierMultipliers !== void 0) {
        check(record(value.tierMultipliers) && Object.keys(value.tierMultipliers).every((k) => TIERS.includes(k)), "multipliers");
        for (const v of Object.values(value.tierMultipliers)) check(Number.isFinite(v) && v > 0 && v <= 100, "multiplier");
      }
    }
    function freeze(value) {
      if (value && typeof value === "object" && !Object.isFrozen(value)) {
        Object.values(value).forEach(freeze);
        Object.freeze(value);
      }
      return value;
    }
    function rules(values, custom) {
      check(Array.isArray(values) && values.length <= (custom ? 500 : 2e4) && (custom || values.length > 0), "rule count");
      const ids = /* @__PURE__ */ new Set(), aliases = /* @__PURE__ */ new Map();
      for (const value of values) {
        rule(value, custom);
        check(!ids.has(value.id), "duplicate rule ID");
        ids.add(value.id);
        for (const alias of value.aliases) {
          const key = JSON.stringify([value.providerId || "family:" + value.family, alias]);
          const spans = aliases.get(key) || [];
          const from = value.effectiveFrom ? Date.parse(value.effectiveFrom) : -Infinity, to = value.effectiveTo ? Date.parse(value.effectiveTo) : Infinity;
          check(!spans.some(([a, b, account]) => from < b && a < to && (!account || !value.accountType || account === value.accountType)), "overlapping rules: " + alias);
          spans.push([from, to, value.accountType]);
          aliases.set(key, spans);
        }
      }
    }
    var validated = /* @__PURE__ */ new WeakSet();
    function validateCatalog(input) {
      if (validated.has(input)) return input;
      check(record(input) && Object.keys(input).every((k) => ["schemaVersion", "version", "publishedAt", "rules", "fx"].includes(k)), "catalog fields");
      check([1, 2].includes(input.schemaVersion) && Number.isSafeInteger(input.version) && input.version > 0 && timestamp(input.publishedAt), "catalog version");
      rules(input.rules, false);
      check(input.schemaVersion >= 2 || input.rules.every((r) => !r.timeOfUse), "time of use requires schema 2");
      check(Array.isArray(input.fx) && input.fx.length > 0 && input.fx.length <= 1e4, "FX entries");
      let previous = -Infinity;
      for (const fx of input.fx) {
        check(record(fx) && Object.keys(fx).every((k) => ["date", "usdCny", "sourceUrl"].includes(k)), "FX fields");
        const time = Date.parse(fx.date);
        check(/^\d{4}-\d\d-\d\d$/.test(fx.date) && Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === fx.date && time > previous, "FX date order");
        check(Number.isFinite(fx.usdCny) && fx.usdCny > 0 && fx.usdCny <= 100 && typeof fx.sourceUrl === "string" && (() => {
          try {
            const url = new URL(fx.sourceUrl);
            return url.protocol === "https:" && !url.username && !url.password && !url.hash;
          } catch {
            return false;
          }
        })(), "FX rate");
        previous = time;
      }
      const result = freeze(JSON.parse(snapshotJson(input, MAX_CATALOG_BYTES, "catalog")));
      validated.add(result);
      return result;
    }
    function validateOverrides(input) {
      rules(input, true);
      return freeze(JSON.parse(snapshotJson(input, MAX_OVERRIDES_BYTES, "overrides")));
    }
    module.exports = { MAX_CATALOG_BYTES, MAX_OVERRIDES_BYTES, MAX_ENVELOPE_BYTES, MAX_CACHE_BYTES, utf8ByteLength, validateCatalog, validateOverrides };
  }
});

// src/balance-alerts.cjs
var require_balance_alerts = __commonJS({
  "src/balance-alerts.cjs"(exports, module) {
    var ALERT_MAX = 1e9;
    var ALERT_LIMIT = 64;
    var ALERT_ID_MAX = 128;
    var ALERT_CURRENCY_MAX = 8;
    var ALERTS_FULL = "alerts-full";
    function isRecord(value) {
      return !!value && typeof value === "object" && !Array.isArray(value);
    }
    function validAlertId(id) {
      if (typeof id !== "string" || id.trim() === "" || id.length > ALERT_ID_MAX) return false;
      return id !== "__proto__" && id !== "constructor" && id !== "prototype";
    }
    function validAlert(id, entry) {
      if (!validAlertId(id)) return null;
      if (!isRecord(entry)) return null;
      const amount = entry.amount, currency = entry.currency;
      if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0 || amount > ALERT_MAX) return null;
      if (typeof currency !== "string" || currency.trim() === "" || currency.length > ALERT_CURRENCY_MAX) return null;
      return { amount, currency };
    }
    function normalizeBalanceAlerts(value) {
      const out = {};
      if (!isRecord(value)) return out;
      Object.keys(value).slice(0, ALERT_LIMIT).forEach(function(id) {
        const alert = validAlert(id, value[id]);
        if (alert) out[id] = alert;
      });
      return out;
    }
    function alertEntries(alerts) {
      const normalized = normalizeBalanceAlerts(alerts);
      return Object.keys(normalized).sort().map(function(id) {
        return { id, amount: normalized[id].amount, currency: normalized[id].currency };
      });
    }
    function alertsFromEntries(entries) {
      const out = {};
      (Array.isArray(entries) ? entries : []).slice(0, ALERT_LIMIT).forEach(function(entry) {
        const alert = validAlert(entry && entry.id, entry);
        if (alert) out[entry.id] = alert;
      });
      return out;
    }
    function alertsFull(error) {
      return !!error && (error.message === ALERTS_FULL || error.code === ALERTS_FULL);
    }
    module.exports = { ALERT_MAX, ALERT_LIMIT, ALERTS_FULL, alertsFull, ALERT_ID_MAX, ALERT_CURRENCY_MAX, validAlertId, validAlert, normalizeBalanceAlerts, alertEntries, alertsFromEntries };
  }
});

// src/monthly-budget.cjs
var require_monthly_budget = __commonJS({
  "src/monthly-budget.cjs"(exports, module) {
    var BUDGET_MAX = 1e9;
    var BUDGET_CURRENCY = "CNY";
    var BUDGET_WARN_RATIO = 0.85;
    function isRecord(value) {
      return !!value && typeof value === "object" && !Array.isArray(value);
    }
    function validBudget(value) {
      if (!isRecord(value)) return null;
      const amount = value.amount;
      const currency = value.currency;
      if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0 || amount > BUDGET_MAX) return null;
      if (currency !== BUDGET_CURRENCY) return null;
      const rounded = Math.round(amount * 100) / 100;
      if (!(rounded > 0) || rounded > BUDGET_MAX) return null;
      return { amount: rounded, currency: BUDGET_CURRENCY };
    }
    function normalizeMonthlyBudget(value) {
      return validBudget(value);
    }
    function validateBudgetAmount(raw) {
      const text = typeof raw === "string" ? raw : raw == null ? "" : String(raw);
      const cleaned = text.replace(/[\s,，]/g, "");
      if (!cleaned) return { kind: "empty" };
      if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return { kind: "invalid" };
      const amount = Number(cleaned);
      if (!(amount > 0) || amount > BUDGET_MAX) return { kind: "invalid" };
      return { kind: "ok", amount: Math.round(amount * 100) / 100 };
    }
    function confirmedCny(summary) {
      if (!summary || !Array.isArray(summary.totals)) return 0;
      return summary.totals.reduce(function(sum, row) {
        return row && row.currency === BUDGET_CURRENCY && Number.isFinite(row.amount) ? sum + row.amount : sum;
      }, 0);
    }
    function budgetProgress(costSummary, budget) {
      const normalized = validBudget(budget);
      if (!normalized) return null;
      const spent = Math.max(0, confirmedCny(costSummary));
      const limit = normalized.amount;
      const ratio = spent / limit;
      const pct = Math.round(ratio * 100);
      const partial = !!(costSummary && (costSummary.status === "partial" || costSummary.unpricedTokens > 0));
      return {
        spent,
        limit,
        currency: normalized.currency,
        ratio,
        pct,
        barPct: Math.min(100, ratio * 100),
        remaining: Math.max(0, limit - spent),
        over: Math.max(0, spent - limit),
        tone: ratio >= 1 ? "danger" : ratio >= BUDGET_WARN_RATIO ? "warn" : "ok",
        partial
      };
    }
    module.exports = {
      BUDGET_MAX,
      BUDGET_CURRENCY,
      BUDGET_WARN_RATIO,
      validBudget,
      normalizeMonthlyBudget,
      validateBudgetAmount,
      budgetProgress
    };
  }
});

// src/rpc-schemas.cjs
var require_rpc_schemas = __commonJS({
  "src/rpc-schemas.cjs"(exports, module) {
    var { MAX_CATALOG_BYTES, MAX_OVERRIDES_BYTES, utf8ByteLength } = require_pricing_validation();
    var { ALERT_MAX, ALERT_LIMIT, ALERT_ID_MAX, ALERT_CURRENCY_MAX } = require_balance_alerts();
    var { BUDGET_MAX } = require_monthly_budget();
    module.exports = function createRpcSchemas2(z2) {
      const payloadString = (limit) => z2.string().max(limit).refine((value) => utf8ByteLength(value) <= limit, "UTF-8 payload is too large");
      const _balanceAccount$schema = z2.object({
        provider: z2.literal("deepseek"),
        name: z2.string(),
        status: z2.enum(["ok", "stale", "unconfigured", "error"]),
        currency: z2.string(),
        total: z2.number().nonnegative().nullable(),
        toppedUp: z2.number().nonnegative().nullable(),
        granted: z2.number().nonnegative().nullable(),
        fetchedAt: z2.number().nonnegative().nullable(),
        topUpUrl: z2.string().url(),
        errorCode: z2.string().nullable()
      }).strict();
      const _balanceResult$schema2 = z2.object({
        generatedAt: z2.number().nonnegative(),
        accounts: z2.array(_balanceAccount$schema),
        warnings: z2.array(z2.object({ code: z2.string(), message: z2.string() }).strict())
      }).strict();
      const _providerStatus$schema = z2.enum(["pending", "ok", "not-configured", "unauthorized", "rate-limited", "unavailable", "invalid-response", "blocked", "unsupported"]);
      const _provider$schema = z2.object({
        id: z2.string(),
        displayName: z2.string(),
        providerFamily: z2.string(),
        accountMode: z2.enum(["balance", "subscription", "unsupported"]),
        adapter: z2.string().nullable(),
        configured: z2.boolean(),
        status: _providerStatus$schema,
        fetchedAt: z2.number().nonnegative().nullable()
      }).strict();
      const _providersResult$schema2 = z2.object({ generatedAt: z2.number().nonnegative(), hostScope: z2.string().optional(), providers: z2.array(_provider$schema) }).strict();
      const _balanceView$schema = z2.object({
        currency: z2.string(),
        remaining: z2.number().nonnegative(),
        used: z2.number().nonnegative().nullable(),
        total: z2.number().nonnegative().nullable(),
        toppedUp: z2.number().nonnegative().nullable(),
        granted: z2.number().nonnegative().nullable(),
        unlimited: z2.boolean()
      }).strict();
      const _quotaWindow$schema = z2.object({
        kind: z2.string(),
        usedPercent: z2.number().min(0).max(100),
        remainingPercent: z2.number().min(0).max(100),
        resetsAt: z2.number().nonnegative().nullable()
      }).strict();
      const _account$schema = z2.object({
        id: z2.string(),
        displayName: z2.string(),
        providerFamily: z2.string(),
        mode: z2.enum(["balance", "subscription", "unsupported"]),
        adapter: z2.string().nullable(),
        status: z2.enum(["ok", "not-configured", "unauthorized", "rate-limited", "unavailable", "invalid-response", "blocked", "unsupported"]),
        stale: z2.boolean(),
        fetchedAt: z2.number().nonnegative(),
        lastSuccessAt: z2.number().nonnegative().nullable(),
        errorCode: z2.string().nullable(),
        missingCredential: z2.string().nullable(),
        actionUrl: z2.string().url().nullable(),
        balance: _balanceView$schema.nullable(),
        plan: z2.string().nullable(),
        windows: z2.array(_quotaWindow$schema),
        walletRoutes: z2.array(z2.string()).optional()
      }).strict();
      const _accountResult$schema2 = z2.object({
        generatedAt: z2.number().nonnegative(),
        accounts: z2.array(_account$schema),
        warnings: z2.array(z2.object({ providerId: z2.string(), code: z2.string(), message: z2.string() }).strict())
      }).strict();
      const _accountForce$schema2 = z2.boolean().optional();
      const _alertValue$shape = { amount: z2.number().positive().max(ALERT_MAX), currency: z2.string().min(1).max(ALERT_CURRENCY_MAX) };
      const _alertEntry$schema = z2.object({ id: z2.string().min(1).max(ALERT_ID_MAX), ..._alertValue$shape }).strict();
      const alertsRequestSchema2 = z2.object({
        action: z2.enum(["get", "set", "merge"]),
        id: z2.string().min(1).max(ALERT_ID_MAX).optional(),
        alert: z2.object(_alertValue$shape).strict().nullable().optional(),
        entries: z2.array(_alertEntry$schema).max(ALERT_LIMIT).optional()
      }).strict().optional();
      const alertsResultSchema2 = z2.object({ revision: z2.number().int().nonnegative(), entries: z2.array(_alertEntry$schema).max(ALERT_LIMIT) }).strict();
      const _budgetValue$schema = z2.object({ amount: z2.number().positive().max(BUDGET_MAX), currency: z2.literal("CNY") }).strict();
      const budgetRequestSchema2 = z2.object({
        action: z2.enum(["get", "set", "merge"]),
        budget: _budgetValue$schema.nullable().optional()
      }).strict().optional();
      const budgetResultSchema2 = z2.object({ revision: z2.number().int().nonnegative(), budget: _budgetValue$schema.nullable() }).strict();
      const pricingRequestSchema2 = z2.object({ action: z2.enum(["status", "refresh", "preview", "save", "rollback"]), fingerprint: z2.string().max(64).optional(), revision: z2.number().int().nonnegative().optional(), version: z2.number().int().positive().optional(), autoUpdate: z2.boolean().optional(), overridesJson: payloadString(MAX_OVERRIDES_BYTES).optional() }).strict().optional();
      const pricingResultSchema2 = z2.object({ version: z2.number().int().positive(), publishedAt: z2.string(), fingerprint: z2.string(), lastCheckAt: z2.number().nullable(), lastSuccessAt: z2.number().nullable(), error: z2.string().nullable(), errorDetail: z2.string().max(200).nullable().optional(), errorAt: z2.number().nullable().optional(), attempts: z2.number().int().nonnegative().optional(), consecutiveFailures: z2.number().int().nonnegative().optional(), nextCheckAt: z2.number().nullable().optional(), checkSource: z2.enum(["primary", "mirror"]).nullable().optional(), revision: z2.number().int().nonnegative(), autoUpdate: z2.boolean(), pinnedVersion: z2.number().nullable(), catalogJson: payloadString(MAX_CATALOG_BYTES), overridesJson: payloadString(MAX_OVERRIDES_BYTES), history: z2.array(z2.number().int().positive()), previewJson: z2.string().optional() }).strict();
      const COST_SUMMARY_STATUSES = /* @__PURE__ */ new Set(["exact", "estimated", "free", "subscription", "partial", "unsupported"]);
      const COST_STATUSES = /* @__PURE__ */ new Set(["exact", "estimated", "free", "subscription", "unsupported", "ambiguous", "partial"]);
      const SERVICE_TIERS = /* @__PURE__ */ new Set(["standard", "priority", "batch", "flex", "unknown"]);
      const QUALITY_VALUES = /* @__PURE__ */ new Set(["exact", "partial", "stale"]);
      const PRICING_BASES = /* @__PURE__ */ new Set(["custom", "reference", "provider"]);
      const TIME_OF_USE_VALUES = /* @__PURE__ */ new Set(["peak", "offPeak"]);
      const VALID_URL_CACHE = /* @__PURE__ */ new Set();
      function isPlainObj(v) {
        return typeof v === "object" && v !== null && !Array.isArray(v);
      }
      function isNum(v) {
        return typeof v === "number" && Number.isFinite(v);
      }
      function isNonNeg(v) {
        return typeof v === "number" && Number.isFinite(v) && v >= 0;
      }
      function isPos(v) {
        return typeof v === "number" && Number.isFinite(v) && v > 0;
      }
      function isNonNegInt(v) {
        return typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
      }
      function isPosInt(v) {
        return typeof v === "number" && Number.isSafeInteger(v) && v > 0;
      }
      function isStr(v) {
        return typeof v === "string";
      }
      function isBool(v) {
        return typeof v === "boolean";
      }
      function isValidUrl(v) {
        if (typeof v !== "string" || !v) return false;
        if (VALID_URL_CACHE.has(v)) return true;
        try {
          new URL(v);
          if (VALID_URL_CACHE.size < 256) VALID_URL_CACHE.add(v);
          return true;
        } catch {
          return false;
        }
      }
      function hasOwn(obj, key) {
        return Object.prototype.hasOwnProperty.call(obj, key);
      }
      function ownKeyCount(obj) {
        let n = 0;
        for (const key in obj) if (hasOwn(obj, key)) n++;
        return n;
      }
      function checkStrict(obj, allowed, path) {
        let extra = null;
        for (const key in obj) {
          if (hasOwn(obj, key) && !allowed.has(key)) {
            extra = key;
            break;
          }
        }
        return extra === null ? null : { path, message: 'Unrecognized key: "' + extra + '"' };
      }
      function issue(path, message) {
        return { path, message };
      }
      const STATS_KEYS = /* @__PURE__ */ new Set(["turns", "steps", "llmMs", "toolMs", "ttftMs", "ttftSteps", "decodeMs", "decodeTokens", "uncached", "output", "cacheRead", "cacheWrite", "reasoning"]);
      function checkStats(v, path) {
        if (!isPlainObj(v)) return issue(path, "Expected object");
        let count = 0;
        for (const key of STATS_KEYS) {
          if (!hasOwn(v, key) || !isNonNeg(v[key])) return issue(path.concat(key), "Expected non-negative number");
          count++;
        }
        if (ownKeyCount(v) !== count) return checkStrict(v, STATS_KEYS, path);
        return null;
      }
      const COST_TOTAL_PRICING_KEYS = /* @__PURE__ */ new Set(["pricedAt"]);
      const COST_TOTAL_KEYS = /* @__PURE__ */ new Set(["currency", "amount", "exactAmount", "estimatedAmount", "pricing"]);
      function checkCostTotal(v, path) {
        if (!isPlainObj(v)) return issue(path, "Expected object");
        if (!hasOwn(v, "currency") || !isStr(v.currency)) return issue(path.concat("currency"), "Expected string");
        if (!hasOwn(v, "amount") || !isNonNeg(v.amount)) return issue(path.concat("amount"), "Expected non-negative number");
        if (!hasOwn(v, "exactAmount") || !isNonNeg(v.exactAmount)) return issue(path.concat("exactAmount"), "Expected non-negative number");
        if (!hasOwn(v, "estimatedAmount") || !isNonNeg(v.estimatedAmount)) return issue(path.concat("estimatedAmount"), "Expected non-negative number");
        let count = 4;
        if (hasOwn(v, "pricing")) {
          count++;
          if (v.pricing !== void 0) {
            if (!isPlainObj(v.pricing)) return issue(path.concat("pricing"), "Expected object");
            if (!hasOwn(v.pricing, "pricedAt") || !isNonNeg(v.pricing.pricedAt)) return issue(path.concat("pricing", "pricedAt"), "Expected non-negative number");
            if (ownKeyCount(v.pricing) !== 1) return checkStrict(v.pricing, COST_TOTAL_PRICING_KEYS, path.concat("pricing"));
          }
        }
        if (ownKeyCount(v) !== count) return checkStrict(v, COST_TOTAL_KEYS, path);
        return null;
      }
      const COST_SUMMARY_KEYS = /* @__PURE__ */ new Set(["status", "totals", "unpricedTokens", "unknownRows"]);
      function checkCostSummary(v, path) {
        if (!isPlainObj(v)) return issue(path, "Expected object");
        if (!hasOwn(v, "status") || !COST_SUMMARY_STATUSES.has(v.status)) return issue(path.concat("status"), "Invalid cost summary status");
        if (!hasOwn(v, "totals") || !Array.isArray(v.totals)) return issue(path.concat("totals"), "Expected array");
        for (let i = 0; i < v.totals.length; i++) {
          const err = checkCostTotal(v.totals[i], path.concat("totals", i));
          if (err) return err;
        }
        if (!hasOwn(v, "unpricedTokens") || !isNonNeg(v.unpricedTokens)) return issue(path.concat("unpricedTokens"), "Expected non-negative number");
        if (!hasOwn(v, "unknownRows") || !isNonNegInt(v.unknownRows)) return issue(path.concat("unknownRows"), "Expected non-negative integer");
        if (ownKeyCount(v) !== 4) return checkStrict(v, COST_SUMMARY_KEYS, path);
        return null;
      }
      const COST_PRICING_KEYS = /* @__PURE__ */ new Set(["catalogVersion", "ruleRevision", "pricedAt", "basis", "historicalEstimate", "calendarEstimate", "timeOfUse", "offPeakAmount", "cacheSavingAmount", "nativeAmount", "nativeCurrency", "fxRate", "fxDate", "fxSource"]);
      function checkCostPricing(v, path) {
        if (!isPlainObj(v)) return issue(path, "Expected object");
        for (const key in v) {
          if (!hasOwn(v, key)) continue;
          if (!COST_PRICING_KEYS.has(key)) return issue(path, 'Unrecognized key: "' + key + '"');
          const val = v[key];
          if (val === void 0) continue;
          if (key === "catalogVersion" && !isPosInt(val)) return issue(path.concat(key), "Expected positive integer");
          else if ((key === "ruleRevision" || key === "nativeCurrency" || key === "fxDate" || key === "fxSource") && !isStr(val)) return issue(path.concat(key), "Expected string");
          else if ((key === "pricedAt" || key === "offPeakAmount" || key === "cacheSavingAmount" || key === "nativeAmount") && !isNonNeg(val)) return issue(path.concat(key), "Expected non-negative number");
          else if (key === "fxRate" && !isPos(val)) return issue(path.concat(key), "Expected positive number");
          else if (key === "basis" && !PRICING_BASES.has(val)) return issue(path.concat(key), "Invalid pricing basis");
          else if (key === "timeOfUse" && !TIME_OF_USE_VALUES.has(val)) return issue(path.concat(key), "Invalid timeOfUse");
          else if ((key === "historicalEstimate" || key === "calendarEstimate") && !isBool(val)) return issue(path.concat(key), "Expected boolean");
        }
        return null;
      }
      const COST_KEYS = /* @__PURE__ */ new Set(["status", "amount", "currency", "exactAmount", "estimatedAmount", "unpricedTokens", "ruleId", "sourceUrl", "retrievedAt", "providerId", "providerFamily", "modelCanonical", "pricing"]);
      function checkCost(v, path) {
        if (!isPlainObj(v)) return issue(path, "Expected object");
        if (!hasOwn(v, "status") || !COST_STATUSES.has(v.status)) return issue(path.concat("status"), "Invalid cost status");
        if (!hasOwn(v, "amount") || v.amount !== null && !isNonNeg(v.amount)) return issue(path.concat("amount"), "Expected non-negative number or null");
        if (!hasOwn(v, "currency") || v.currency !== null && !isStr(v.currency)) return issue(path.concat("currency"), "Expected string or null");
        if (!hasOwn(v, "exactAmount") || !isNonNeg(v.exactAmount)) return issue(path.concat("exactAmount"), "Expected non-negative number");
        if (!hasOwn(v, "estimatedAmount") || !isNonNeg(v.estimatedAmount)) return issue(path.concat("estimatedAmount"), "Expected non-negative number");
        if (!hasOwn(v, "unpricedTokens") || !isNonNeg(v.unpricedTokens)) return issue(path.concat("unpricedTokens"), "Expected non-negative number");
        if (!hasOwn(v, "ruleId") || v.ruleId !== null && !isStr(v.ruleId)) return issue(path.concat("ruleId"), "Expected string or null");
        if (!hasOwn(v, "sourceUrl") || v.sourceUrl !== null && !isValidUrl(v.sourceUrl)) return issue(path.concat("sourceUrl"), "Expected valid URL or null");
        if (!hasOwn(v, "retrievedAt") || v.retrievedAt !== null && !isStr(v.retrievedAt)) return issue(path.concat("retrievedAt"), "Expected string or null");
        if (!hasOwn(v, "providerId") || !isStr(v.providerId)) return issue(path.concat("providerId"), "Expected string");
        if (!hasOwn(v, "providerFamily") || !isStr(v.providerFamily)) return issue(path.concat("providerFamily"), "Expected string");
        if (!hasOwn(v, "modelCanonical") || !isStr(v.modelCanonical)) return issue(path.concat("modelCanonical"), "Expected string");
        let count = 12;
        if (hasOwn(v, "pricing")) {
          count++;
          if (v.pricing !== void 0) {
            const err = checkCostPricing(v.pricing, path.concat("pricing"));
            if (err) return err;
          }
        }
        if (ownKeyCount(v) !== count) return checkStrict(v, COST_KEYS, path);
        return null;
      }
      const MODEL_USAGE_KEYS = /* @__PURE__ */ new Set(["model", "providerId", "providerFamily", "modelRaw", "modelCanonical", "accountType", "uncached", "output", "cacheRead", "cacheWrite", "reasoning", "cost"]);
      const LEGACY_IDENTITY_KEYS = ["providerId", "providerFamily", "modelRaw", "modelCanonical", "accountType"];
      function checkModelUsage(v, path, legacy) {
        if (!isPlainObj(v)) return issue(path, "Expected object");
        if (!hasOwn(v, "model") || !isStr(v.model)) return issue(path.concat("model"), "Expected string");
        let count = 1;
        for (const key of LEGACY_IDENTITY_KEYS) {
          if (hasOwn(v, key)) {
            count++;
            if (!(legacy && v[key] === void 0) && !isStr(v[key])) return issue(path.concat(key), "Expected string");
          } else if (!legacy) return issue(path.concat(key), "Expected string");
        }
        for (const key of ["uncached", "output", "cacheRead", "cacheWrite", "reasoning"]) {
          if (!hasOwn(v, key) || !isNonNeg(v[key])) return issue(path.concat(key), "Expected non-negative number");
          count++;
        }
        if (hasOwn(v, "cost")) {
          count++;
          if (!(legacy && v.cost === void 0)) {
            const err = checkCostSummary(v.cost, path.concat("cost"));
            if (err) return err;
          }
        } else if (!legacy) return issue(path.concat("cost"), "Expected object");
        if (ownKeyCount(v) !== count) return checkStrict(v, MODEL_USAGE_KEYS, path);
        return null;
      }
      const SLOT_KEYS = /* @__PURE__ */ new Set(["slot", "ms"]);
      function checkSlot(v, path) {
        if (!isPlainObj(v)) return issue(path, "Expected object");
        if (!hasOwn(v, "slot") || !isNonNegInt(v.slot)) return issue(path.concat("slot"), "Expected non-negative integer");
        if (!hasOwn(v, "ms") || !isNonNeg(v.ms)) return issue(path.concat("ms"), "Expected non-negative number");
        if (ownKeyCount(v) !== 2) return checkStrict(v, SLOT_KEYS, path);
        return null;
      }
      const SLOT_STAT_KEYS = /* @__PURE__ */ new Set(["slot", "turns", "steps", "llmMs", "toolMs", "ttftMs", "ttftSteps", "decodeMs", "decodeTokens"]);
      function checkSlotStat(v, path) {
        if (!isPlainObj(v)) return issue(path, "Expected object");
        if (!hasOwn(v, "slot") || !isNonNegInt(v.slot)) return issue(path.concat("slot"), "Expected non-negative integer");
        let count = 1;
        for (const key of ["turns", "steps", "llmMs", "toolMs", "ttftMs", "ttftSteps", "decodeMs", "decodeTokens"]) {
          if (!hasOwn(v, key) || !isNonNeg(v[key])) return issue(path.concat(key), "Expected non-negative number");
          count++;
        }
        if (ownKeyCount(v) !== count) return checkStrict(v, SLOT_STAT_KEYS, path);
        return null;
      }
      const USAGE_KEYS = /* @__PURE__ */ new Set(["model", "providerId", "providerFamily", "modelRaw", "modelCanonical", "accountType", "serviceTier", "contextTokens", "contextOver512k", "slot", "time", "calls", "uncached", "output", "cacheRead", "cacheWrite", "reasoning", "cost"]);
      function checkUsage(v, path, legacy) {
        if (!isPlainObj(v)) return issue(path, "Expected object");
        if (!hasOwn(v, "model") || !isStr(v.model)) return issue(path.concat("model"), "Expected string");
        let count = 1;
        for (const key of LEGACY_IDENTITY_KEYS) {
          if (hasOwn(v, key)) {
            count++;
            if (!(legacy && v[key] === void 0) && !isStr(v[key])) return issue(path.concat(key), "Expected string");
          } else if (!legacy) return issue(path.concat(key), "Expected string");
        }
        if (!hasOwn(v, "serviceTier") || !SERVICE_TIERS.has(v.serviceTier)) return issue(path.concat("serviceTier"), "Invalid serviceTier");
        count++;
        if (hasOwn(v, "contextTokens")) {
          count++;
          if (!(legacy && v.contextTokens === void 0) && !isNonNeg(v.contextTokens)) return issue(path.concat("contextTokens"), "Expected non-negative number");
        } else if (!legacy) return issue(path.concat("contextTokens"), "Expected non-negative number");
        if (!hasOwn(v, "contextOver512k") || !isBool(v.contextOver512k)) return issue(path.concat("contextOver512k"), "Expected boolean");
        if (!hasOwn(v, "slot") || !isNonNegInt(v.slot)) return issue(path.concat("slot"), "Expected non-negative integer");
        count += 2;
        if (hasOwn(v, "time")) {
          count++;
          if (v.time !== void 0 && !isNonNeg(v.time)) return issue(path.concat("time"), "Expected non-negative number");
        }
        if (hasOwn(v, "calls")) {
          count++;
          if (v.calls !== void 0 && !isPosInt(v.calls)) return issue(path.concat("calls"), "Expected positive integer");
        }
        for (const key of ["uncached", "output", "cacheRead", "cacheWrite", "reasoning"]) {
          if (!hasOwn(v, key) || !isNonNeg(v[key])) return issue(path.concat(key), "Expected non-negative number");
          count++;
        }
        if (hasOwn(v, "cost")) {
          count++;
          if (!(legacy && v.cost === void 0)) {
            const err = checkCost(v.cost, path.concat("cost"));
            if (err) return err;
          }
        } else if (!legacy) return issue(path.concat("cost"), "Expected object");
        if (ownKeyCount(v) !== count) return checkStrict(v, USAGE_KEYS, path);
        return null;
      }
      const SESSION_KEYS = /* @__PURE__ */ new Set(["id", "title", "updatedAt", "createdAt", "model", "providerId", "providerFamily", "modelRaw", "modelCanonical", "accountType", "modelUsage", "cost", "archived", "blank", "subagent", "origin", "parentSession", "seedLength", "calls", "stats", "durMs", "slots", "slotStats", "slotUsage", "quality", "cwd"]);
      function checkSession(v, path, legacy) {
        if (!isPlainObj(v)) return issue(path, "Expected object");
        if (!hasOwn(v, "id") || !isStr(v.id)) return issue(path.concat("id"), "Expected string");
        if (!hasOwn(v, "title") || v.title !== null && !isStr(v.title)) return issue(path.concat("title"), "Expected string or null");
        if (!hasOwn(v, "updatedAt") || v.updatedAt !== null && !isNum(v.updatedAt)) return issue(path.concat("updatedAt"), "Expected number or null");
        if (!hasOwn(v, "createdAt") || v.createdAt !== null && !isNum(v.createdAt)) return issue(path.concat("createdAt"), "Expected number or null");
        if (!hasOwn(v, "model") || v.model !== null && !isStr(v.model)) return issue(path.concat("model"), "Expected string or null");
        let count = 5;
        for (const key of LEGACY_IDENTITY_KEYS) {
          if (hasOwn(v, key)) {
            count++;
            if (!(legacy && v[key] === void 0) && !isStr(v[key])) return issue(path.concat(key), "Expected string");
          } else if (!legacy) return issue(path.concat(key), "Expected string");
        }
        if (!hasOwn(v, "modelUsage") || !Array.isArray(v.modelUsage)) return issue(path.concat("modelUsage"), "Expected array");
        for (let i = 0; i < v.modelUsage.length; i++) {
          const err = checkModelUsage(v.modelUsage[i], path.concat("modelUsage", i), legacy);
          if (err) return err;
        }
        count++;
        if (hasOwn(v, "cost")) {
          count++;
          if (!(legacy && v.cost === void 0)) {
            const err = checkCostSummary(v.cost, path.concat("cost"));
            if (err) return err;
          }
        } else if (!legacy) return issue(path.concat("cost"), "Expected object");
        if (!hasOwn(v, "archived") || !isBool(v.archived)) return issue(path.concat("archived"), "Expected boolean");
        if (!hasOwn(v, "blank") || !isBool(v.blank)) return issue(path.concat("blank"), "Expected boolean");
        if (!hasOwn(v, "subagent") || !isBool(v.subagent)) return issue(path.concat("subagent"), "Expected boolean");
        if (!hasOwn(v, "origin") || v.origin !== null && !isStr(v.origin)) return issue(path.concat("origin"), "Expected string or null");
        if (!hasOwn(v, "parentSession") || v.parentSession !== null && !isStr(v.parentSession)) return issue(path.concat("parentSession"), "Expected string or null");
        if (!hasOwn(v, "seedLength") || v.seedLength !== null && !isNum(v.seedLength)) return issue(path.concat("seedLength"), "Expected number or null");
        if (!hasOwn(v, "calls") || !isNonNegInt(v.calls)) return issue(path.concat("calls"), "Expected non-negative integer");
        const statsErr = hasOwn(v, "stats") ? checkStats(v.stats, path.concat("stats")) : issue(path.concat("stats"), "Expected object");
        if (statsErr) return statsErr;
        if (!hasOwn(v, "durMs") || !isNonNeg(v.durMs)) return issue(path.concat("durMs"), "Expected non-negative number");
        if (!hasOwn(v, "slots") || !Array.isArray(v.slots)) return issue(path.concat("slots"), "Expected array");
        for (let i = 0; i < v.slots.length; i++) {
          const err = checkSlot(v.slots[i], path.concat("slots", i));
          if (err) return err;
        }
        if (!hasOwn(v, "slotStats") || !Array.isArray(v.slotStats)) return issue(path.concat("slotStats"), "Expected array");
        for (let i = 0; i < v.slotStats.length; i++) {
          const err = checkSlotStat(v.slotStats[i], path.concat("slotStats", i));
          if (err) return err;
        }
        if (!hasOwn(v, "slotUsage") || !Array.isArray(v.slotUsage)) return issue(path.concat("slotUsage"), "Expected array");
        for (let i = 0; i < v.slotUsage.length; i++) {
          const err = checkUsage(v.slotUsage[i], path.concat("slotUsage", i), legacy);
          if (err) return err;
        }
        if (!hasOwn(v, "quality") || !QUALITY_VALUES.has(v.quality)) return issue(path.concat("quality"), "Invalid quality");
        if (!hasOwn(v, "cwd") || v.cwd !== null && !isStr(v.cwd)) return issue(path.concat("cwd"), "Expected string or null");
        count += 14;
        if (ownKeyCount(v) !== count) return checkStrict(v, SESSION_KEYS, path);
        return null;
      }
      const PROJECT_KEYS = /* @__PURE__ */ new Set(["id", "name", "path", "sessionCount", "subagentCount", "lastActiveAt", "stats", "cost", "sessions"]);
      function checkProject(v, path, legacy) {
        if (!isPlainObj(v)) return issue(path, "Expected object");
        if (!hasOwn(v, "id") || !isStr(v.id)) return issue(path.concat("id"), "Expected string");
        if (!hasOwn(v, "name") || !isStr(v.name)) return issue(path.concat("name"), "Expected string");
        if (!hasOwn(v, "path") || !isStr(v.path)) return issue(path.concat("path"), "Expected string");
        if (!hasOwn(v, "sessionCount") || !isNonNegInt(v.sessionCount)) return issue(path.concat("sessionCount"), "Expected non-negative integer");
        if (!hasOwn(v, "subagentCount") || !isNonNegInt(v.subagentCount)) return issue(path.concat("subagentCount"), "Expected non-negative integer");
        if (!hasOwn(v, "lastActiveAt") || v.lastActiveAt !== null && !isNum(v.lastActiveAt)) return issue(path.concat("lastActiveAt"), "Expected number or null");
        const statsErr = hasOwn(v, "stats") ? checkStats(v.stats, path.concat("stats")) : issue(path.concat("stats"), "Expected object");
        if (statsErr) return statsErr;
        let count = 7;
        if (hasOwn(v, "cost")) {
          count++;
          if (!(legacy && v.cost === void 0)) {
            const err = checkCostSummary(v.cost, path.concat("cost"));
            if (err) return err;
          }
        } else if (!legacy) return issue(path.concat("cost"), "Expected object");
        if (!hasOwn(v, "sessions") || !Array.isArray(v.sessions)) return issue(path.concat("sessions"), "Expected array");
        for (let i = 0; i < v.sessions.length; i++) {
          const err = checkSession(v.sessions[i], path.concat("sessions", i), legacy);
          if (err) return err;
        }
        count++;
        if (ownKeyCount(v) !== count) return checkStrict(v, PROJECT_KEYS, path);
        return null;
      }
      const SLOT_BLOCK_KEYS = /* @__PURE__ */ new Set(["slot", "projectId", "name", "colorIndex", "ms"]);
      const TIMELINE_DAY_KEYS = /* @__PURE__ */ new Set(["date", "dayTotalMs", "slotBlocks"]);
      const TIMELINE_KEYS = /* @__PURE__ */ new Set(["slotMinutes", "days"]);
      function checkTimeline(v, path) {
        if (!isPlainObj(v)) return issue(path, "Expected object");
        if (!hasOwn(v, "slotMinutes") || !isPosInt(v.slotMinutes)) return issue(path.concat("slotMinutes"), "Expected positive integer");
        if (!hasOwn(v, "days") || !Array.isArray(v.days)) return issue(path.concat("days"), "Expected array");
        for (let i = 0; i < v.days.length; i++) {
          const day = v.days[i];
          const dp = path.concat("days", i);
          if (!isPlainObj(day)) return issue(dp, "Expected object");
          if (!hasOwn(day, "date") || !isStr(day.date)) return issue(dp.concat("date"), "Expected string");
          if (!hasOwn(day, "dayTotalMs") || !isNonNeg(day.dayTotalMs)) return issue(dp.concat("dayTotalMs"), "Expected non-negative number");
          if (!hasOwn(day, "slotBlocks") || !Array.isArray(day.slotBlocks)) return issue(dp.concat("slotBlocks"), "Expected array");
          for (let j = 0; j < day.slotBlocks.length; j++) {
            const b = day.slotBlocks[j];
            const bp = dp.concat("slotBlocks", j);
            if (!isPlainObj(b)) return issue(bp, "Expected object");
            if (!hasOwn(b, "slot") || !isNonNegInt(b.slot)) return issue(bp.concat("slot"), "Expected non-negative integer");
            if (!hasOwn(b, "projectId") || !isStr(b.projectId)) return issue(bp.concat("projectId"), "Expected string");
            if (!hasOwn(b, "name") || !isStr(b.name)) return issue(bp.concat("name"), "Expected string");
            if (!hasOwn(b, "colorIndex") || !isNonNegInt(b.colorIndex)) return issue(bp.concat("colorIndex"), "Expected non-negative integer");
            if (!hasOwn(b, "ms") || !isNonNeg(b.ms)) return issue(bp.concat("ms"), "Expected non-negative number");
            if (ownKeyCount(b) !== 5) return checkStrict(b, SLOT_BLOCK_KEYS, bp);
          }
          if (ownKeyCount(day) !== 3) return checkStrict(day, TIMELINE_DAY_KEYS, dp);
        }
        if (ownKeyCount(v) !== 2) return checkStrict(v, TIMELINE_KEYS, path);
        return null;
      }
      const WARNING_KEYS = /* @__PURE__ */ new Set(["code", "message", "sessionId"]);
      const META_KEYS = /* @__PURE__ */ new Set(["schemaVersion", "source", "hostScope", "pricingVersion", "pricingFingerprint", "generatedAt", "degraded", "warnings"]);
      function checkMeta(v, path, legacy) {
        if (!isPlainObj(v)) return issue(path, "Expected object");
        let count = 0;
        if (hasOwn(v, "schemaVersion")) {
          count++;
          if (legacy) {
            if (v.schemaVersion !== void 0 && v.schemaVersion !== 1) return issue(path.concat("schemaVersion"), "Invalid schemaVersion");
          } else if (v.schemaVersion !== 2) {
            return issue(path.concat("schemaVersion"), "Expected literal 2");
          }
        } else if (!legacy) {
          return issue(path.concat("schemaVersion"), "Expected literal 2");
        }
        if (!hasOwn(v, "source") || v.source !== "host") return issue(path.concat("source"), 'Expected literal "host"');
        count++;
        if (hasOwn(v, "hostScope")) {
          count++;
          if (v.hostScope !== void 0 && !isStr(v.hostScope)) return issue(path.concat("hostScope"), "Expected string");
        }
        if (hasOwn(v, "pricingVersion")) {
          count++;
          if (v.pricingVersion !== void 0 && !isPosInt(v.pricingVersion)) return issue(path.concat("pricingVersion"), "Expected positive integer");
        }
        if (hasOwn(v, "pricingFingerprint")) {
          count++;
          if (v.pricingFingerprint !== void 0 && !isStr(v.pricingFingerprint)) return issue(path.concat("pricingFingerprint"), "Expected string");
        }
        if (!hasOwn(v, "generatedAt") || !isNonNeg(v.generatedAt)) return issue(path.concat("generatedAt"), "Expected non-negative number");
        if (!hasOwn(v, "degraded") || !isBool(v.degraded)) return issue(path.concat("degraded"), "Expected boolean");
        if (!hasOwn(v, "warnings") || !Array.isArray(v.warnings)) return issue(path.concat("warnings"), "Expected array");
        count += 3;
        for (let i = 0; i < v.warnings.length; i++) {
          const w = v.warnings[i];
          const wp = path.concat("warnings", i);
          if (!isPlainObj(w)) return issue(wp, "Expected object");
          if (!hasOwn(w, "code") || !isStr(w.code)) return issue(wp.concat("code"), "Expected string");
          if (!hasOwn(w, "message") || !isStr(w.message)) return issue(wp.concat("message"), "Expected string");
          let wc = 2;
          if (hasOwn(w, "sessionId")) {
            wc++;
            if (w.sessionId !== void 0 && !isStr(w.sessionId)) return issue(wp.concat("sessionId"), "Expected string");
          }
          if (ownKeyCount(w) !== wc) return checkStrict(w, WARNING_KEYS, wp);
        }
        if (ownKeyCount(v) !== count) return checkStrict(v, META_KEYS, path);
        return null;
      }
      const RESULT_KEYS = /* @__PURE__ */ new Set(["projects", "cost", "timeline", "meta"]);
      function checkAggregatePayload(v, legacy) {
        if (!isPlainObj(v)) return issue([], "Expected object");
        if (!hasOwn(v, "projects") || !Array.isArray(v.projects)) return issue(["projects"], "Expected array");
        for (let i = 0; i < v.projects.length; i++) {
          const err = checkProject(v.projects[i], ["projects", i], legacy);
          if (err) return err;
        }
        let count = 1;
        if (hasOwn(v, "cost")) {
          count++;
          if (!(legacy && v.cost === void 0)) {
            const err = checkCostSummary(v.cost, ["cost"]);
            if (err) return err;
          }
        } else if (!legacy) return issue(["cost"], "Expected object");
        const tlErr = hasOwn(v, "timeline") ? checkTimeline(v.timeline, ["timeline"]) : issue(["timeline"], "Expected object");
        if (tlErr) return tlErr;
        const metaErr = hasOwn(v, "meta") ? checkMeta(v.meta, ["meta"], legacy) : issue(["meta"], "Expected object");
        if (metaErr) return metaErr;
        count += 2;
        if (ownKeyCount(v) !== count) return checkStrict(v, RESULT_KEYS, []);
        return null;
      }
      function formatIssue(err) {
        const path = err.path.map((key, i) => typeof key === "number" ? "[" + key + "]" : (i ? "." : "") + key).join("");
        return (path || "RPC result") + ": " + err.message;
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
      const aggregateSchema = typeof z2.any !== "function" ? void 0 : z2.any().check((ctx) => {
        const err = checkAggregatePayload(ctx.value, false);
        if (err) ctx.issues.push({ code: "custom", input: ctx.value, path: err.path, message: formatIssue(err) });
      });
      function validate(schema, value) {
        const result = schema.safeParse(value);
        if (!result.success) {
          const issue2 = result.error.issues[0];
          const path = issue2.path.map((key, i) => typeof key === "number" ? "[" + key + "]" : (i ? "." : "") + key).join("");
          throw new TypeError((path || "RPC result") + ": " + issue2.message);
        }
        return value;
      }
      function parseAggregateResult(value) {
        return validate(value?.meta?.schemaVersion === void 0 || value?.meta?.schemaVersion === 1 ? fastAggregateLegacy : fastAggregateV2, value);
      }
      const parseBalanceResult = (value) => validate(_balanceResult$schema2, value);
      const parseAccountResult = (value) => validate(_accountResult$schema2, value);
      const parseProvidersResult = (value) => validate(_providersResult$schema2, value);
      return {
        pricingRequestSchema: pricingRequestSchema2,
        pricingResultSchema: pricingResultSchema2,
        parsePricingResult: (value) => validate(pricingResultSchema2, value),
        aggregateSchema,
        balanceSchema: _balanceResult$schema2,
        accountSchema: _accountResult$schema2,
        providersSchema: _providersResult$schema2,
        forceSchema: _accountForce$schema2,
        alertsRequestSchema: alertsRequestSchema2,
        alertsResultSchema: alertsResultSchema2,
        parseAlertsResult: (value) => validate(alertsResultSchema2, value),
        budgetRequestSchema: budgetRequestSchema2,
        budgetResultSchema: budgetResultSchema2,
        parseBudgetResult: (value) => validate(budgetResultSchema2, value),
        parseAggregateResult,
        parseBalanceResult,
        parseAccountResult,
        parseProvidersResult
      };
    };
  }
});

// src/typert-remote-client.js
var import_rpc_schemas = __toESM(require_rpc_schemas(), 1);
import { z } from "zod";
var schemas = (0, import_rpc_schemas.default)(z);
var { pricingRequestSchema, pricingResultSchema, alertsRequestSchema, alertsResultSchema, budgetRequestSchema, budgetResultSchema, aggregateSchema: _result$schema, balanceSchema: _balanceResult$schema, accountSchema: _accountResult$schema, providersSchema: _providersResult$schema, forceSchema: _accountForce$schema } = schemas;
var TYPERT_REMOTE = {
  package: "@rongyi7/dsh-stats",
  descriptors: [
    {
      id: "@rongyi7/dsh-stats#stats/aggregate",
      service: "stats",
      namespace: "stats",
      method: "aggregate",
      invocation: { kind: "direct" },
      parameters: [],
      result: {
        mode: "strict",
        typeSymbol: "@rongyi7/dsh-stats#stats/aggregate:result",
        schema: _result$schema
      },
      sourceLocation: { "file": "packages/stats/src/index.ts", "line": 1, "column": 1 }
    },
    {
      id: "@rongyi7/dsh-stats#stats/current",
      service: "stats",
      namespace: "stats",
      method: "current",
      invocation: { kind: "direct" },
      parameters: [],
      result: {
        mode: "strict",
        typeSymbol: "@rongyi7/dsh-stats#stats/current:result",
        schema: _balanceResult$schema
      },
      sourceLocation: { "file": "packages/stats/src/index.ts", "line": 1, "column": 1 }
    },
    {
      id: "@rongyi7/dsh-stats#stats/providers",
      service: "stats",
      namespace: "stats",
      method: "providers",
      invocation: { kind: "direct" },
      parameters: [],
      result: { mode: "strict", typeSymbol: "@rongyi7/dsh-stats#stats/providers:result", schema: _providersResult$schema },
      sourceLocation: { "file": "packages/stats/src/index.ts", "line": 1, "column": 1 }
    },
    {
      id: "@rongyi7/dsh-stats#stats/account",
      service: "stats",
      namespace: "stats",
      method: "account",
      invocation: { kind: "direct" },
      parameters: [{
        name: "force",
        wire: "force",
        source: "json",
        codec: { mode: "strict", typeSymbol: "@rongyi7/dsh-stats#stats/account:force", schema: _accountForce$schema }
      }],
      result: { mode: "strict", typeSymbol: "@rongyi7/dsh-stats#stats/account:result", schema: _accountResult$schema },
      sourceLocation: { "file": "packages/stats/src/index.ts", "line": 1, "column": 1 }
    },
    {
      id: "@rongyi7/dsh-stats#stats/pricing",
      service: "stats",
      namespace: "stats",
      method: "pricing",
      invocation: { kind: "direct" },
      parameters: [{ name: "request", wire: "request", source: "json", codec: { mode: "strict", typeSymbol: "@rongyi7/dsh-stats#stats/pricing:request", schema: pricingRequestSchema } }],
      result: { mode: "strict", typeSymbol: "@rongyi7/dsh-stats#stats/pricing:result", schema: pricingResultSchema },
      sourceLocation: { file: "src/index.js", line: 1, column: 1 }
    },
    {
      id: "@rongyi7/dsh-stats#stats/alerts",
      service: "stats",
      namespace: "stats",
      method: "alerts",
      invocation: { kind: "direct" },
      parameters: [{ name: "request", wire: "request", source: "json", codec: { mode: "strict", typeSymbol: "@rongyi7/dsh-stats#stats/alerts:request", schema: alertsRequestSchema } }],
      result: { mode: "strict", typeSymbol: "@rongyi7/dsh-stats#stats/alerts:result", schema: alertsResultSchema },
      sourceLocation: { file: "src/index.js", line: 1, column: 1 }
    },
    {
      id: "@rongyi7/dsh-stats#stats/budget",
      service: "stats",
      namespace: "stats",
      method: "budget",
      invocation: { kind: "direct" },
      parameters: [{ name: "request", wire: "request", source: "json", codec: { mode: "strict", typeSymbol: "@rongyi7/dsh-stats#stats/budget:request", schema: budgetRequestSchema } }],
      result: { mode: "strict", typeSymbol: "@rongyi7/dsh-stats#stats/budget:result", schema: budgetResultSchema },
      sourceLocation: { file: "src/index.js", line: 1, column: 1 }
    }
  ]
};
for (const row of TYPERT_REMOTE.descriptors) {
  for (const codec of [row.result, ...row.parameters.map((p) => p.codec)]) {
    if (codec?.mode === "strict" && typeof codec.create !== "function") codec.create = () => codec.schema;
  }
}
var typert_remote_client_default = TYPERT_REMOTE;
export {
  TYPERT_REMOTE,
  typert_remote_client_default as default
};
