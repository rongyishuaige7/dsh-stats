/*
 * Monthly budget soft cap, persisted under $DSH_HOME/plugins/dsh-stats/ so
 * desktop and Web profiles sharing a DSH home stay in sync.
 *
 * Every call re-reads the file so concurrent host processes stay consistent.
 * Missing, oversized or corrupt files read as no budget; the next save replaces them.
 */

import { readFileSync, writeFileSync, mkdirSync, renameSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import budgetModel from "./monthly-budget.cjs";

const { validBudget } = budgetModel;
const MAX_FILE_BYTES = 16 * 1024;

function budgetDir(home) {
	return join(home, "plugins", "dsh-stats");
}

function readState(home) {
	const file = join(budgetDir(home), "monthly-budget.json");
	try {
		if (statSync(file).size > MAX_FILE_BYTES) return { revision: 0, budget: null, cleared: false };
		const value = JSON.parse(readFileSync(file, "utf8"));
		const revision = Number.isSafeInteger(value?.revision) && value.revision >= 0 ? value.revision : 0;
		const budget = validBudget(value?.budget);
		const cleared = !budget && value?.cleared === true;
		return { revision, budget, cleared };
	} catch {
		return { revision: 0, budget: null, cleared: false };
	}
}

function writeState(home, state) {
	const dir = budgetDir(home);
	mkdirSync(dir, { recursive: true });
	const file = join(dir, "monthly-budget.json");
	const temp = file + "." + randomUUID() + ".tmp";
	const body = { version: 1, revision: state.revision, budget: state.budget };
	if (state.cleared) body.cleared = true;
	writeFileSync(temp, JSON.stringify(body) + "\n", { mode: 0o600, flag: "wx" });
	try { renameSync(temp, file); } finally { try { unlinkSync(temp); } catch {} }
}

function view(state) {
	return { revision: state.revision, budget: state.budget };
}

/**
 * get: current monthly budget or null.
 * set: replace or clear (`budget: null`) the monthly budget.
 * merge: one-time handover of a browser-local budget; a budget already on the
 *   host or explicitly cleared on the host always wins.
 */
function monthlyBudget(home, request = { action: "get" }) {
	const state = readState(home);
	if (request.action === "get") return view(state);
	if (request.action === "set") {
		if (request.budget != null) {
			const next = validBudget(request.budget);
			if (!next) throw new Error("budget-entry-invalid");
			const updated = { revision: state.revision + 1, budget: next, cleared: false };
			writeState(home, updated);
			return view(updated);
		}
		const updated = { revision: state.revision + 1, budget: null, cleared: true };
		writeState(home, updated);
		return view(updated);
	}
	if (request.action === "merge") {
		if (state.budget || state.cleared) return view(state);
		const candidate = validBudget(request.budget);
		if (!candidate) return view(state);
		const updated = { revision: state.revision + 1, budget: candidate, cleared: false };
		writeState(home, updated);
		return view(updated);
	}
	throw new Error("budget-action-invalid");
}

export { monthlyBudget };
