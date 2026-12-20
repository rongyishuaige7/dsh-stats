// Balance alert lines: one amount per account id, compared in the account's
// currency. Shared by the host store and the panel, so both accept the same
// entries.
const ALERT_MAX = 1e9;
const ALERT_LIMIT = 64;
const ALERT_ID_MAX = 128;
const ALERT_CURRENCY_MAX = 8;
// The host store's refusal when it already keeps ALERT_LIMIT lines. Host
// errors reach the panel as a gateway error carrying this message.
const ALERTS_FULL = "alerts-full";

function isRecord(value) {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

function validAlertId(id) {
	if (typeof id !== "string" || id.trim() === "" || id.length > ALERT_ID_MAX) return false;
	// Keep the result a plain data object; never let a stored key touch the prototype.
	return id !== "__proto__" && id !== "constructor" && id !== "prototype";
}

function validAlert(id, entry) {
	if (!validAlertId(id)) return null;
	if (!isRecord(entry)) return null;
	const amount = entry.amount, currency = entry.currency;
	if (typeof amount !== "number" || !Number.isFinite(amount) || amount <= 0 || amount > ALERT_MAX) return null;
	if (typeof currency !== "string" || currency.trim() === "" || currency.length > ALERT_CURRENCY_MAX) return null;
	return { amount: amount, currency: currency };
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

// The wire form is a sorted entry list, so the RPC schema needs no record type.
function alertEntries(alerts) {
	const normalized = normalizeBalanceAlerts(alerts);
	return Object.keys(normalized).sort().map(function(id) {
		return { id: id, amount: normalized[id].amount, currency: normalized[id].currency };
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
