// Panel side of the host monthly-budget store: one read per panel session,
// one-time handover of any browser-local budget, optimistic edits with rollback
// on real failures, and localStorage fallback for hosts without stats/budget.
const { normalizeMonthlyBudget } = require("./monthly-budget.cjs");

function createBudgetSync(store, hooks) {
	let seq = 0;
	let load = null;
	let answered = false;

	function request(body) {
		const mine = ++seq;
		return store(body).then(function(result) {
			if (result) answered = true;
			if (result && mine === seq) hooks.onHostBudget(normalizeMonthlyBudget(result.budget));
			return result;
		});
	}

	function visit() {
		const local = normalizeMonthlyBudget(hooks.readLocal());
		const handover = local != null;
		const current = request(handover ? { action: "merge", budget: local } : { action: "get" }).then(function(result) {
			if (result && handover) hooks.clearLocal();
			return result;
		}, function(error) {
			if (load === current) load = null;
			throw error;
		});
		load = current;
		return current;
	}

	function edit(value, shown) {
		const next = normalizeMonthlyBudget(value);
		const switchesPresence = Boolean(shown && shown.value) !== Boolean(next);
		seq++;
		// Only apply optimistic state when the budget card stays in the same
		// Popover branch (set -> set). Toggling null <-> set switches between
		// two different triggers in OverviewKpis, which would unmount an open
		// BudgetForm before an error could be shown on failure.
		if (!switchesPresence) hooks.onHostBudget(next);
		const keepLocally = function() {
			hooks.onHostBudget(undefined);
			hooks.saveLocal(next);
			return "local";
		};
		const ready = answered ? Promise.resolve(true) : (load || visit());
		return ready.then(function(loaded) {
			if (!loaded) return keepLocally();
			return request({ action: "set", budget: next }).then(function(result) {
				return result ? "host" : keepLocally();
			});
		}).catch(function(error) {
			if (switchesPresence) throw error;
			const retry = request({ action: "get" });
			const mine = seq;
			return retry.then(function() { throw error; }, function() {
				if (seq === mine) hooks.onHostBudget(shown.host);
				throw error;
			});
		});
	}

	return { visit: visit, edit: edit };
}

module.exports = { createBudgetSync };
