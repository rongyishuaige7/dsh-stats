// Sidebar glance: what the trigger can show while the panel is closed.
// It never queries anything. The balance part is the panel's last balance
// read, kept with its time; the peak part comes from the bundled price
// calendar. No timer refreshes either.
let pricing = require("./pricing.cjs");
const { SLOT_MS, fmtBalanceAmount, fmtSyncClock, identityForUsage } = require("./client-format.cjs");
const { alertFor, accountRunway } = require("./client-balance-model.cjs");

const GLANCE_KINDS = ["out", "low", "runway", "lt1"];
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
function glanceRow(account, alerts, spend) {
	if (!isRecord(account) || account.mode !== "balance" || !isRecord(account.balance)) return null;
	const balance = account.balance;
	if (balance.unlimited === true || !isFiniteNumber(balance.remaining) || typeof balance.currency !== "string" || !balance.currency) return null;
	let kind = null, days = null;
	if (balance.remaining <= 0) kind = "out";
	else {
		const alert = alertFor(account, alerts);
		if (alert && balance.remaining < alert.amount) kind = "low";
		else {
			const runway = accountRunway(account, spend);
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

function balanceGlance(data, alerts, spend) {
	if (!isRecord(data) || !Array.isArray(data.accounts) || !isFiniteNumber(data.generatedAt)) return null;
	const rows = data.accounts.map(function(account) { return glanceRow(account, alerts, spend); }).filter(Boolean);
	return normalizeGlance({ at: data.generatedAt, rows: rows });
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
	const tone = rows.some(function(row) { return row.kind === "out"; }) ? "danger"
		: rows.some(function(row) { return row.kind !== null; }) ? "warn" : "ok";
	return { at: value.at, tone: tone, rows: rows };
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

// The quick view under the trigger: the last read with its time, one row per
// balance, and the DeepSeek peak state when a DeepSeek wallet is listed.
// `named` puts the entry's name in the title, for the icon-only rail where the
// quick view replaces the plain "Usage" tooltip.
// Times are Beijing time, like the rest of the panel and the DeepSeek price
// calendar. Outside UTC+8 the read time and the peak boundary say so;
// `offsetMinutes` (east of UTC) overrides the local zone.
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
	if (glance.rows.some(function(row) { return row.family === "deepseek"; })) {
		const peak = peakStatus(now);
		if (peak) rows.push([t("glance.peak"), peak.until == null
			? t(peak.peak ? "glance.peakNow" : "glance.offPeakNow")
			: fill(t((peak.peak ? "glance.peakUntil" : "glance.offPeakUntil") + (labelled ? "Beijing" : "")), [fmtSyncClock(peak.until, now)])]);
	}
	const titleKey = options && options.named ? "glance.titleNamed" : "glance.title";
	const at = fmtSyncClock(glance.at, now);
	return { title: fill(t(titleKey), [labelled ? fill(t("glance.beijing"), [at]) : at]), rows: rows };
}

module.exports = { balanceGlance, createGlanceStore, glanceView, normalizeGlance, peakStatus };
