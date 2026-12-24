// Sidebar glance: what the trigger can show while the panel is closed.
// It never queries anything. The balance part is the panel's last balance
// read, kept with its time; the peak part comes from the bundled price
// calendar. No timer refreshes either.
let pricing = require("./pricing.cjs");
const { SLOT_MS, fmtBalanceAmount, fmtCost, fmtSyncClock, identityForUsage } = require("./client-format.cjs");
const { localDayKey } = require("./client-data.cjs");
const { alertFor, accountRunway, fmtQuotaPercent, quotaLevel } = require("./client-balance-model.cjs");

const GLANCE_KINDS = ["out", "low", "runway", "lt1"];
const GLANCE_QUOTA_KINDS = ["quotaOut", "quotaDanger", "quotaWarn"];
// Long holidays push the next peak half-hour up to about nine days out.
const PEAK_LOOKAHEAD_SLOTS = 48 * 10;

function isRecord(value) {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

function isFiniteNumber(value) {
	return typeof value === "number" && Number.isFinite(value);
}

// One row per readable, limited balance. `kind` names the reason the trigger
// shows its dot: used up, below the alert line, or under 3 days left. A stale
// row is the last successful read of an account whose refresh failed; it keeps
// that read's verdict and says when it was taken.
function glanceRow(account, alerts, spend, spendFallback) {
	if (!isRecord(account) || account.mode !== "balance" || !isRecord(account.balance)) return null;
	const balance = account.balance;
	if (balance.unlimited === true || !isFiniteNumber(balance.remaining) || typeof balance.currency !== "string" || !balance.currency) return null;
	let kind = null, days = null;
	if (balance.remaining <= 0) kind = "out";
	else {
		const alert = alertFor(account, alerts);
		if (alert && balance.remaining < alert.amount) kind = "low";
		else {
			const runway = accountRunway(account, spend, spendFallback);
			if (runway && runway.warn) { kind = runway.kind === "lt1" ? "lt1" : "runway"; days = runway.whole; }
		}
	}
	const stale = account.stale === true;
	return {
		id: String(account.id || ""),
		name: String(account.displayName || account.id || ""),
		family: String(account.providerFamily || "unknown"),
		currency: balance.currency.toUpperCase(),
		remaining: balance.remaining,
		kind: kind,
		days: days,
		stale: stale,
		staleAt: stale && isFiniteNumber(account.lastSuccessAt) ? account.lastSuccessAt : null
	};
}

// Tight subscription quotas (<20% remaining) also drive the sidebar dot and quick view.
function glanceQuotaRow(account) {
	if (!isRecord(account) || account.mode !== "subscription" || !Array.isArray(account.windows)) return null;
	let tight = null;
	account.windows.forEach(function(win) {
		if (!isRecord(win) || !isFiniteNumber(win.remainingPercent)) return;
		if (!tight || win.remainingPercent < tight.remainingPercent) tight = win;
	});
	if (!tight || quotaLevel(tight.remainingPercent) === "ok") return null;
	const kind = tight.remainingPercent <= 0 ? "quotaOut"
		: quotaLevel(tight.remainingPercent) === "danger" ? "quotaDanger" : "quotaWarn";
	return {
		id: String(account.id || ""),
		name: String(account.displayName || account.id || ""),
		windowKind: String(tight.kind || ""),
		remainingPercent: tight.remainingPercent,
		kind: kind,
		resetsAt: isFiniteNumber(tight.resetsAt) ? tight.resetsAt : null
	};
}

function normalizeTodaySpend(value) {
	if (!isRecord(value)) return null;
	if (typeof value.date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value.date)) return null;
	if (!isFiniteNumber(value.amount) || value.amount < 0) return null;
	return { date: value.date, amount: value.amount, partial: value.partial === true };
}

function balanceGlance(data, alerts, spend, options) {
	if (!isRecord(data) || !Array.isArray(data.accounts) || !isFiniteNumber(data.generatedAt)) return null;
	const opts = isRecord(options) ? options : {};
	const rows = data.accounts.map(function(account) { return glanceRow(account, alerts, spend, opts.spendFallback); }).filter(Boolean);
	const quotas = data.accounts.map(glanceQuotaRow).filter(Boolean);
	const raw = { at: data.generatedAt, rows: rows };
	if (quotas.length) raw.quotas = quotas;
	if (opts.todaySpend) raw.today = opts.todaySpend;
	return normalizeGlance(raw);
}

// Also the gate for the copy kept in localStorage: anything malformed is dropped.
function normalizeGlance(value) {
	if (!isRecord(value) || !isFiniteNumber(value.at) || !Array.isArray(value.rows)) return null;
	const rows = value.rows.filter(function(row) {
		return isRecord(row) && typeof row.id === "string" && typeof row.name === "string" && typeof row.family === "string"
			&& typeof row.currency === "string" && isFiniteNumber(row.remaining)
			&& (row.kind === null || GLANCE_KINDS.indexOf(row.kind) >= 0)
			&& (row.days === null || isFiniteNumber(row.days))
			// Copies kept before stale rows were marked have neither field.
			&& (row.stale === undefined || typeof row.stale === "boolean")
			&& (row.staleAt === undefined || row.staleAt === null || isFiniteNumber(row.staleAt));
	}).map(function(row) {
		const stale = row.stale === true;
		return { id: row.id, name: row.name, family: row.family, currency: row.currency, remaining: row.remaining, kind: row.kind, days: row.days, stale: stale, staleAt: stale && isFiniteNumber(row.staleAt) ? row.staleAt : null };
	});
	const quotas = Array.isArray(value.quotas) ? value.quotas.filter(function(q) {
		return isRecord(q) && typeof q.id === "string" && typeof q.name === "string" && typeof q.windowKind === "string"
			&& isFiniteNumber(q.remainingPercent) && GLANCE_QUOTA_KINDS.indexOf(q.kind) >= 0
			&& (q.resetsAt === undefined || q.resetsAt === null || isFiniteNumber(q.resetsAt));
	}).map(function(q) {
		return { id: q.id, name: q.name, windowKind: q.windowKind, remainingPercent: q.remainingPercent, kind: q.kind, resetsAt: isFiniteNumber(q.resetsAt) ? q.resetsAt : null };
	}) : [];
	const today = normalizeTodaySpend(value.today);
	const danger = rows.some(function(row) { return row.kind === "out"; })
		|| quotas.some(function(q) { return q.kind === "quotaOut" || q.kind === "quotaDanger"; });
	const warn = rows.some(function(row) { return row.kind !== null; })
		|| quotas.some(function(q) { return q.kind === "quotaWarn"; });
	const tone = danger ? "danger" : warn ? "warn" : "ok";
	const out = { at: value.at, tone: tone, rows: rows };
	if (quotas.length) out.quotas = quotas;
	if (today) out.today = today;
	return out;
}

// Merge today's synced spend snapshot into an existing glance (or create a light
// today-only snapshot if no balance snapshot has been loaded yet). Zero extra RPC.
function withTodaySpend(glance, todaySpend, now) {
	const today = normalizeTodaySpend(todaySpend);
	if (!today) return glance || null;
	if (glance) {
		return normalizeGlance({ ...glance, today: today });
	}
	if (!(today.amount > 0) && !today.partial) return null;
	return normalizeGlance({ at: isFiniteNumber(now) ? now : Date.now(), rows: [], today: today });
}

function createGlanceStore(initial) {
	let state = normalizeGlance(initial);
	const listeners = new Set();
	return {
		getSnapshot: function() { return state; },
		subscribe: function(fn) { listeners.add(fn); return function() { listeners.delete(fn); }; },
		set: function(next) { state = normalizeGlance(next); listeners.forEach(function(fn) { fn(); }); }
	};
}

// The DeepSeek peak calendar, probed through the same quote path as the
// timeline. Returns null when the catalog has no peak pricing.
function peakAt(rule, slot) {
	const usage = { modelRaw: rule.canonical, providerId: "deepseek-official", accountType: "api", slot: slot, uncached: 1, cacheRead: 0, cacheWrite: 0, output: 0, reasoning: 0 };
	const quote = pricing.priceUsage(usage, identityForUsage(usage));
	const tou = quote && quote.pricing ? quote.pricing.timeOfUse : null;
	return tou === "peak" ? true : tou === "offPeak" ? false : null;
}

function peakStatus(now) {
	const rule = (pricing.RULES || []).find(function(candidate) { return candidate.timeOfUse && candidate.family === "deepseek"; });
	if (!rule || !isFiniteNumber(now)) return null;
	const slot = Math.floor(now / SLOT_MS);
	const peak = peakAt(rule, slot);
	if (peak === null) return null;
	for (let offset = 1; offset <= PEAK_LOOKAHEAD_SLOTS; offset++) {
		if (peakAt(rule, slot + offset) !== peak) return { peak: peak, until: (slot + offset) * SLOT_MS };
	}
	return { peak: peak, until: null };
}

function fill(template, values) {
	let index = 0;
	return String(template).replace(/%[sd]/g, function() { return String(values[index++]); });
}

function windowLabel(kind, t) {
	const key = "balance.window." + kind;
	const label = t(key);
	return !label || label === key ? kind : label;
}

// The quick view under the trigger: the last read with its time, one row per
// balance, tight subscription quotas, DeepSeek peak state, and today's synced spend.
const BEIJING_OFFSET_MINUTES = 8 * 60;
function glanceView(glance, t, now, options) {
	if (!glance) return null;
	const offset = options && isFiniteNumber(options.offsetMinutes) ? options.offsetMinutes : -new Date(now).getTimezoneOffset();
	const labelled = offset !== BEIJING_OFFSET_MINUTES;
	const rows = glance.rows.map(function(row) {
		const kindNote = row.kind === "out" ? t("balance.chip.balanceOut")
			: row.kind === "low" ? t("balance.chip.balanceLow")
				: row.kind === "lt1" ? t("balance.runway.lt1")
					: row.kind === "runway" ? fill(t("balance.runway.days"), [row.days]) : null;
		const staleNote = !row.stale ? null
			: row.staleAt != null ? fill(t("balance.reason.stale"), [fmtSyncClock(row.staleAt, now)]) : t("balance.chip.stale");
		const notes = [kindNote, staleNote].filter(Boolean);
		return [row.name, [fmtBalanceAmount(row.remaining, row.currency)].concat(notes).join(" · ")];
	});
	const quotas = Array.isArray(glance.quotas) ? glance.quotas : [];
	quotas.forEach(function(q) {
		const pct = fmtQuotaPercent(q.remainingPercent).text;
		const wName = windowLabel(q.windowKind, t);
		const remText = fill(t("balance.kpi.tightestValue"), [pct]);
		const chipText = t("balance.chip." + q.kind);
		rows.push([q.name, [wName + " " + remText, chipText].join(" · ")]);
	});
	if (glance.rows.some(function(row) { return row.family === "deepseek"; })) {
		const peak = peakStatus(now);
		if (peak) rows.push([t("glance.peak"), peak.until == null
			? t(peak.peak ? "glance.peakNow" : "glance.offPeakNow")
			: fill(t((peak.peak ? "glance.peakUntil" : "glance.offPeakUntil") + (labelled ? "Beijing" : "")), [fmtSyncClock(peak.until, now)])]);
	}
	const today = glance.today;
	if (today && isFiniteNumber(now) && today.date === localDayKey(now)) {
		rows.push([t("glance.today"), fmtCost(today.amount) + (today.partial ? "*" : "")]);
	}
	const todayOnly = !glance.rows.length && !quotas.length && !!today;
	const titleKey = todayOnly
		? (options && options.named ? "glance.todayTitleNamed" : "glance.todayTitle")
		: (options && options.named ? "glance.titleNamed" : "glance.title");
	const at = fmtSyncClock(glance.at, now);
	return { title: fill(t(titleKey), [labelled ? fill(t("glance.beijing"), [at]) : at]), rows: rows };
}

module.exports = { balanceGlance, createGlanceStore, glanceView, normalizeGlance, peakStatus, withTodaySpend };
