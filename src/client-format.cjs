// Formatting and CNY cost helpers shared by the panel views.
let pricing = require("./pricing.cjs");
var BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
var MAX_VISIBLE_PROJECTS = 7;
// Stable placeholder while the panel is closed and no host data has arrived.
var EMPTY_VIEW = { projects: [], timeline: { days: [] }, remote: false };

// ------------------------------------------------------------------
// 格式化
// ------------------------------------------------------------------
var TOKEN_UNITS = [["K", 1e3], ["M", 1e6], ["B", 1e9]];
// A value that rounds to 1000 moves up a unit, so 999,960 reads 1M, not 1000K.
function fmtTokens(n) {
	if (n == null || !Number.isFinite(n)) return "—";
	if (n < 999.5) return String(Math.round(n));
	var scaled = (v) => (v >= 100 ? Math.round(v) : Math.round(v * 10) / 10);
	for (var i = 0; i < TOKEN_UNITS.length; i++) {
		var value = scaled(n / TOKEN_UNITS[i][1]);
		if (value < 1000 || i === TOKEN_UNITS.length - 1) return value + TOKEN_UNITS[i][0];
	}
}
// One rule for every duration column: whole seconds under a minute, seconds
// dropped from 10 minutes on, so values in one column line up.
function fmtDuration(ms) {
	if (ms == null || !Number.isFinite(ms) || ms <= 0) return "—";
	var whole = Math.max(1, Math.round(ms / 1000));
	if (whole < 60) return `${whole}s`;
	var h = Math.floor(whole / 3600);
	var m = Math.floor((whole % 3600) / 60);
	var sec = whole % 60;
	if (h > 0) return `${h}h${m}m`;
	if (m >= 10) return `${m}m`;
	return `${m}m${sec}s`;
}
// Latency (time to first token) keeps a tenth of a second: 2.1s and 2.4s differ.
function fmtLatency(ms) {
	if (ms == null || !Number.isFinite(ms) || ms <= 0) return "—";
	if (ms < 60000) return `${Math.round(ms / 100) / 10}s`;
	return fmtDuration(ms);
}
function fmtClock(ms) {
	if (ms == null || !Number.isFinite(ms)) return "—";
	var d = new Date(ms + BEIJING_OFFSET_MS);
	return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}
// Same Beijing day as now: HH:MM only; otherwise the full date.
function fmtSyncClock(ms, now) {
	var full = fmtClock(ms);
	if (full === "—") return full;
	return full.slice(0, 10) === fmtClock(now == null ? Date.now() : now).slice(0, 10) ? full.slice(11) : full;
}
function pad(n) { return String(n).padStart(2, "0"); }
function fmtTps(tps) { return tps == null || !Number.isFinite(tps) ? "—" : String(tps >= 100 ? Math.round(tps) : Number(tps.toFixed(1))); }
function fmtPct(p) { return p == null || !Number.isFinite(p) ? "—" : `${Number(p.toFixed(1))}%`; }
function fmtSharePct(pct) {
	if (pct == null || !Number.isFinite(pct) || pct <= 0) return "0%";
	return pct < 0.1 ? "<0.1%" : pct.toFixed(1) + "%";
}
function fmtN(n) { return n == null || !Number.isFinite(n) ? "—" : n.toLocaleString("en-US"); }
function sessionCounts(sessions) {
	var c = { main: 0, subagent: 0 };
	(sessions || []).forEach(function (s) {
		if (s.subagent) c.subagent++;
		else c.main++;
	});
	return c;
}
function addCounts(a, b) { a.main += b.main; a.subagent += b.subagent; return a; }
// 紧凑格式：仅主对话 → "3"；有子对话 → "1+9"。
function fmtSessionCounts(c) {
	if (c.subagent > 0) return `${fmtN(c.main)}+${fmtN(c.subagent)}`;
	return fmtN(c.main);
}
function esc(s) {
	return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// 宿主与客户端共用同一份 Provider-scoped 计价内核。
// 纯客户端旧数据缺少 Provider 字段时保留 unknown，由计价内核按唯一
// 官方模型匹配给出 estimated，而不是把模型前缀当成官方路由。
// 所有消费展示统一为人民币；转换函数对已经是 CNY 的宿主数据幂等。
var summarizeCosts = pricing.summarizeCostsCny;
var mergeCostSummaries = pricing.mergeCostSummariesCny;
var convertCostToCny = pricing.convertCostToCny;
var convertCostSummaryToCny = pricing.convertCostSummaryToCny;
function identityForUsage(usage, fallbackModel, fallbackProvider, fallbackAccountType) {
	var model = usage?.modelRaw || usage?.model || fallbackModel || "(unknown)";
	var hasProvider = usage && Object.prototype.hasOwnProperty.call(usage, "providerId");
	var providerId = hasProvider ? usage.providerId : fallbackProvider;
	return pricing.normalizeIdentity(providerId || "unknown", model, usage?.accountType || fallbackAccountType || "api", Number.isFinite(usage?.slot) ? usage.slot * 1800000 : Date.now());
}
function costOf(stats, price) {
	var miss = stats.uncached * price.miss / 1e6;
	var write = stats.cacheWrite * (price.write == null ? price.miss : price.write) / 1e6;
	var hit = stats.cacheRead * price.hit / 1e6;
	var out = stats.output * price.out / 1e6;
	return miss + write + hit + out;
}
// Two decimals with thousands separators (1,348.50); four decimals keep sub-cent costs visible.
function fmtRmbAmount(value) {
	if (value <= 0) return "0";
	if (value >= 0.01) return value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
	return value.toFixed(4);
}
function fmtCost(rmb) {
	if (rmb == null || !Number.isFinite(rmb)) return "—";
	return "¥" + fmtRmbAmount(rmb);
}
function fmtCurrencyAmount(value, currency) {
	if (value == null || !Number.isFinite(value)) return "—";
	if (currency !== "CNY") return "—";
	return "¥" + fmtRmbAmount(value);
}
// options.mark === false drops the partial "*" (CostText draws its own).
function fmtCostSummary(summary, t, options) {
	if (!summary || !Array.isArray(summary.totals)) return "—";
	var display = convertCostSummaryToCny(summary);
	if (!display || !Array.isArray(display.totals)) return "—";
	if (display.totals.length === 0) return display.status === "free" ? "¥0" : display.status === "subscription" ? (t ? t("tr.channel.subscription") : "订阅套餐") : t ? t("pricing.pending") : "待计价";
	// 主汇总只展示已纳入统计的 CNY 金额。未计价会话及其原因通过
	// meta.warnings/详情呈现，避免在金额旁混入“？”造成误导。
	var mark = display.status === "partial" && !(options && options.mark === false) ? "*" : "";
	return display.totals.map(function(total) { return fmtCurrencyAmount(total.amount, total.currency); }).join(" + ") + mark;
}
// True when fmtCostSummary would append "*": an amount exists but part of the usage has no price.
function costIsPartial(summary) {
	if (!summary || !Array.isArray(summary.totals)) return false;
	var display = convertCostSummaryToCny(summary);
	return !!display && Array.isArray(display.totals) && display.totals.length > 0 && display.status === "partial";
}
// Export file names carry the window they cover: one day, one month, the last N days, or everything up to today.
function exportFileName(scope, ext) {
	var s = scope || {};
	var rangePart = s.range === "month" ? "monthly" : s.range ? "last" + s.range + "d" : "all";
	var part = s.date || s.month || [rangePart, s.today].filter(Boolean).join("-");
	return "dsh-usage-" + part + "." + ext;
}
function fmtBalanceAmount(value, currency) {
	if (value == null || !Number.isFinite(value)) return "—";
	// B13: always two decimals, with thousands separators, so 1234.5 reads 1,234.50.
	var amount = value.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
	if (currency === "CNY") return "¥" + amount;
	if (currency === "USD") return "$" + amount;
	return amount + " " + currency;
}
var SLOT_MS = 30 * 60 * 1000;
function usageCostDetail(usage, fallbackModel, fallbackProvider, fallbackAccountType) {
	if (usage?.cost && typeof usage.cost === "object") return convertCostToCny(usage.cost);
	var identity = identityForUsage(usage, fallbackModel, fallbackProvider, fallbackAccountType);
	return convertCostToCny(pricing.priceUsage(usage || {}, identity));
}
function usageCost(usage, fallbackModel, fallbackProvider, fallbackAccountType) {
	return usageCostDetail(usage, fallbackModel, fallbackProvider, fallbackAccountType).amount;
}
// Cache savings: how much more the cache-hit input would have cost at the
// uncached rate. Both quotes go through the same rule at the same moment, so
// peak hours and context tiers match. Subscription and free usage save
// nothing; a row that cannot be priced in full is counted as pending instead
// of guessed.
function usageCacheSaving(usage, fallbackModel, fallbackProvider, fallbackAccountType) {
	var read = usage && Number.isFinite(usage.cacheRead) && usage.cacheRead > 0 ? usage.cacheRead : 0;
	if (!read) return null;
	var hostCost = usage && usage.cost && typeof usage.cost === "object" ? usage.cost : null;
	if (hostCost) {
		var hostActual = convertCostToCny(hostCost);
		if (!hostActual || hostActual.status === "subscription" || hostActual.status === "free") return null;
		if (hostActual.pricing && Number.isFinite(hostActual.pricing.cacheSavingAmount)) {
			if (!fullyPriced(hostActual)) return { amount: 0, tokens: 0, pending: read };
			return { amount: Math.max(0, hostActual.pricing.cacheSavingAmount), tokens: read, pending: 0 };
		}
		// Never re-quote a custom host override against the bundled built-in catalog.
		if (hostCost.pricing && hostCost.pricing.basis === "custom") {
			return fullyPriced(hostActual) ? { amount: 0, tokens: read, pending: 0 } : { amount: 0, tokens: 0, pending: read };
		}
	}
	var identity = identityForUsage(usage, fallbackModel, fallbackProvider, fallbackAccountType);
	var reuseHostActual = !!(hostCost && hostCost.pricing && hostCost.pricing.catalogVersion === pricing.catalog.version && hostCost.pricing.basis !== "custom");
	var actual = reuseHostActual ? convertCostToCny(hostCost) : convertCostToCny(pricing.priceUsage(usage, identity));
	if (!actual || actual.status === "subscription" || actual.status === "free") return null;
	var uncached = Number.isFinite(usage.uncached) && usage.uncached > 0 ? usage.uncached : 0;
	var miss = convertCostToCny(pricing.priceUsage({ ...usage, uncached: uncached + read, cacheRead: 0 }, identity));
	if (!fullyPriced(actual) || !fullyPriced(miss)) return { amount: 0, tokens: 0, pending: read };
	return { amount: Math.max(0, miss.amount - actual.amount), tokens: read, pending: 0 };
}
function fullyPriced(cost) {
	return !!cost && (cost.status === "exact" || cost.status === "estimated") && cost.currency === "CNY"
		&& Number.isFinite(cost.amount) && !(cost.unpricedTokens > 0);
}
// Per-session savings by Beijing day, so a page can sum any set of days.
const sessionSavingCache = new WeakMap();
function sessionCacheSavings(s) {
	var cached = sessionSavingCache.get(s);
	if (cached) return cached;
	var byDay = new Map();
	var rows = Array.isArray(s.slotUsage) && s.slotUsage.length ? s.slotUsage : sessionExportUsages(s);
	rows.forEach(function(usage) {
		if (!usage || !Number.isFinite(usage.slot)) return;
		var saving = usageCacheSaving(usage, s.modelRaw || s.model, s.providerId, s.accountType);
		if (!saving) return;
		var day = new Date(usage.slot * SLOT_MS + BEIJING_OFFSET_MS).toISOString().slice(0, 10);
		var bucket = byDay.get(day);
		if (!bucket) { bucket = { amount: 0, tokens: 0, pending: 0 }; byDay.set(day, bucket); }
		bucket.amount += saving.amount; bucket.tokens += saving.tokens; bucket.pending += saving.pending;
	});
	sessionSavingCache.set(s, byDay);
	return byDay;
}
// Savings of a set of sessions; `days` (Beijing "YYYY-MM-DD" keys) limits the sum.
function cacheSavings(sessions, days) {
	var only = days ? new Set(days) : null;
	var total = { amount: 0, tokens: 0, pending: 0 };
	(Array.isArray(sessions) ? sessions : []).forEach(function(s) {
		if (!s) return;
		sessionCacheSavings(s).forEach(function(bucket, day) {
			if (only && !only.has(day)) return;
			total.amount += bucket.amount; total.tokens += bucket.tokens; total.pending += bucket.pending;
		});
	});
	return total;
}
// Peak-rate facts of one usage row for the day timeline: null when its price
// has no peak/off-peak split (or it is not priced in full), else whether the
// peak half applied, its CNY amount and what it would cost off-peak. A host
// cost recorded before quotes carried the split is re-quoted for it.
function usagePeakDetail(usage, detail, fallbackModel, fallbackProvider, fallbackAccountType) {
	if (!detail || detail.currency !== "CNY" || !Number.isFinite(detail.amount) || detail.unpricedTokens > 0) return null;
	var meta = detail.pricing || {};
	var native = Number.isFinite(meta.nativeAmount) ? meta.nativeAmount : detail.amount;
	if (!meta.timeOfUse && meta.basis !== "custom" && usage && usage.cost) {
		var quote = pricing.priceUsage(usage, identityForUsage(usage, fallbackModel, fallbackProvider, fallbackAccountType));
		meta = (quote && quote.pricing) || {};
		native = quote ? quote.amount : null;
	}
	if (meta.timeOfUse !== "peak" && meta.timeOfUse !== "offPeak") return null;
	var peak = meta.timeOfUse === "peak";
	var ratio = peak && Number.isFinite(meta.offPeakAmount) && native > 0 ? meta.offPeakAmount / native : 1;
	return { peak: peak, amount: detail.amount, offPeakAmount: peak ? detail.amount * ratio : detail.amount, providerFamily: detail.providerFamily || null };
}
// Which half-hours of a Beijing day the sample row's price rule bills at the
// peak rate: 48 booleans, all false on weekends and holidays.
function peakSlotsOfDay(usage, baseSlot, fallbackModel, fallbackProvider, fallbackAccountType) {
	var slots = [];
	for (var index = 0; index < 48; index++) {
		var probe = { ...usage, cost: undefined, time: undefined, slot: baseSlot + index, uncached: 1, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0 };
		var quote = pricing.priceUsage(probe, identityForUsage(probe, fallbackModel, fallbackProvider, fallbackAccountType));
		slots.push(!!(quote && quote.pricing && quote.pricing.timeOfUse === "peak"));
	}
	return slots;
}
function projectSessions(projects) {
	var sessions = [];
	(Array.isArray(projects) ? projects : []).forEach(function(project) {
		((project && project.sessions) || []).forEach(function(session) { sessions.push(session); });
	});
	return sessions;
}
// A session/project summary is derived from immutable view objects but is read
// many times (summary cards, sorting, cards, CSV). Cache per object identity.
const sessionCostCache = new WeakMap();
const projectCostCache = new WeakMap();
function sessionCostSummary(s) {
	const cached = sessionCostCache.get(s);
	if (cached) return cached;
	let summary;
	if (s.slotUsage && s.slotUsage.length) {
		summary = summarizeCosts(s.slotUsage.map(function(usage) {
			return usageCostDetail(usage, s.modelRaw || s.model, s.providerId, s.accountType);
		}));
	} else if (s.cost && Array.isArray(s.cost.totals)) {
		summary = convertCostSummaryToCny(s.cost);
	} else {
		summary = summarizeCosts(sessionExportUsages(s).map(function(usage) {
			return usageCostDetail(usage, s.modelRaw || s.model, s.providerId, s.accountType);
		}));
	}
	sessionCostCache.set(s, summary);
	return summary;
}
// 数值返回值仅保留给旧接口/测试；新 UI 与兼容路径都使用 CNY summary。
function sessionCost(s) {
	var summary = sessionCostSummary(s);
	return (summary.status === "exact" || summary.status === "estimated") && summary.totals.length === 1 ? summary.totals[0].amount : null;
}
function projectCostSummary(p) {
	const cached = projectCostCache.get(p);
	if (cached) return cached;
	const summary = mergeCostSummaries((p.sessions || []).map(sessionCostSummary));
	projectCostCache.set(p, summary);
	return summary;
}
function sessionExportUsages(session) {
	if (Array.isArray(session?.slotUsage) && session.slotUsage.length) return session.slotUsage;
	var stats = session?.stats || {};
	var usage = {
		model: session?.modelRaw || session?.model || "(unknown)",
		slot: Math.floor((session?.updatedAt || session?.createdAt || Date.now()) / SLOT_MS),
		serviceTier: "standard",
		contextTokens: null,
		pricingIncomplete: true,
		uncached: stats.uncached != null ? stats.uncached : Math.max(0, (stats.inputTokens || 0) - (stats.cacheRead || 0) - (stats.cacheWrite || 0)),
		cacheRead: stats.cacheRead || 0,
		cacheWrite: stats.cacheWrite || 0,
		output: stats.output != null ? stats.output : (stats.outputTokens || 0),
		reasoning: stats.reasoning || 0
	};
	if (Object.prototype.hasOwnProperty.call(session || {}, "providerId")) usage.providerId = session.providerId;
	if (session?.accountType) usage.accountType = session.accountType;
	return [usage];
}

module.exports = { BEIJING_OFFSET_MS, EMPTY_VIEW, MAX_VISIBLE_PROJECTS, SLOT_MS, addCounts, cacheSavings, costIsPartial, costOf, esc, exportFileName, fmtBalanceAmount, fmtClock, fmtCost, fmtCostSummary, fmtDuration, fmtLatency, fmtN, fmtPct, fmtSessionCounts, fmtSharePct, fmtSyncClock, fmtTokens, fmtTps, identityForUsage, mergeCostSummaries, pad, projectCostSummary, projectSessions, sessionCost, sessionCostSummary, sessionCounts, sessionExportUsages, summarizeCosts, usageCacheSaving, usageCost, usageCostDetail, usagePeakDetail, peakSlotsOfDay };
