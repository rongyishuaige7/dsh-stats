// Monthly spend budget soft cap (CNY): shared validation, normalization and
// progress calculation used by both the host store and the panel.
const BUDGET_MAX = 1e9;
const BUDGET_CURRENCY = "CNY";
const BUDGET_WARN_RATIO = 0.85;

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

// Strip whitespace and ASCII/full-width commas, then require a plain decimal
// with at most two fraction digits in (0, 1e9].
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
		spent: spent,
		limit: limit,
		currency: normalized.currency,
		ratio: ratio,
		pct: pct,
		barPct: Math.min(100, ratio * 100),
		remaining: Math.max(0, limit - spent),
		over: Math.max(0, spent - limit),
		tone: ratio >= 1 ? "danger" : ratio >= BUDGET_WARN_RATIO ? "warn" : "ok",
		partial: partial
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
