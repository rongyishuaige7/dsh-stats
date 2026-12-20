/*
 * Balance alert lines, kept on the host so every profile that shares the DSH
 * home (desktop and Web) sees the same lines.
 *
 * Every call reads the file again: another host process may have written it.
 * A missing or unreadable file reads as no alerts; the next write replaces it.
 */

import { readFileSync, writeFileSync, mkdirSync, renameSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import alerts from "./balance-alerts.cjs";

const { alertEntries, alertsFromEntries, validAlert, ALERT_LIMIT } = alerts;
const MAX_FILE_BYTES = 64 * 1024;

function alertsDir(home) {
	return join(home, "plugins", "dsh-stats");
}

function readState(home) {
	const file = join(alertsDir(home), "balance-alerts.json");
	try {
		if (statSync(file).size > MAX_FILE_BYTES) return { revision: 0, alerts: {} };
		const value = JSON.parse(readFileSync(file, "utf8"));
		const revision = Number.isSafeInteger(value?.revision) && value.revision >= 0 ? value.revision : 0;
		return { revision, alerts: alertsFromEntries(value?.entries) };
	} catch {
		return { revision: 0, alerts: {} };
	}
}

function writeState(home, state) {
	const dir = alertsDir(home);
	mkdirSync(dir, { recursive: true });
	const file = join(dir, "balance-alerts.json");
	const temp = file + "." + randomUUID() + ".tmp";
	writeFileSync(temp, JSON.stringify({ version: 1, revision: state.revision, entries: alertEntries(state.alerts) }) + "\n", { mode: 0o600, flag: "wx" });
	try { renameSync(temp, file); } finally { try { unlinkSync(temp); } catch {} }
}

function view(state) {
	return { revision: state.revision, entries: alertEntries(state.alerts) };
}

/**
 * get: the stored lines.
 * set: replace or clear (`alert: null`) one account's line.
 * merge: add lines for accounts that have none yet. A browser that kept its
 *   lines locally hands them over once; lines already on the host win.
 */
function balanceAlerts(home, request = { action: "get" }) {
	const state = readState(home);
	if (request.action === "get") return view(state);
	if (request.action === "set") {
		if (typeof request.id !== "string" || !request.id) throw new Error("alerts-entry-invalid");
		const next = { ...state.alerts };
		if (request.alert) {
			const alert = validAlert(request.id, request.alert);
			if (!alert) throw new Error("alerts-entry-invalid");
			if (!Object.hasOwn(next, request.id) && Object.keys(next).length >= ALERT_LIMIT) throw new Error("alerts-full");
			next[request.id] = alert;
		} else {
			delete next[request.id];
		}
		const updated = { revision: state.revision + 1, alerts: next };
		writeState(home, updated);
		return view(updated);
	}
	if (request.action === "merge") {
		const next = { ...state.alerts };
		let added = 0;
		for (const [id, alert] of Object.entries(alertsFromEntries(request.entries))) {
			if (Object.hasOwn(next, id) || Object.keys(next).length >= ALERT_LIMIT) continue;
			next[id] = alert;
			added++;
		}
		if (!added) return view(state);
		const updated = { revision: state.revision + 1, alerts: next };
		writeState(home, updated);
		return view(updated);
	}
	throw new Error("alerts-action-invalid");
}

export { balanceAlerts };
