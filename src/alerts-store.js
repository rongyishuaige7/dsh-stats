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

const { alertEntries, alertsFromEntries, validAlert, validAlertId, ALERT_LIMIT, ALERTS_FULL } = alerts;
const MAX_FILE_BYTES = 64 * 1024;

function alertsDir(home) {
	return join(home, "plugins", "dsh-stats");
}

// Accounts whose line was cleared on the host, newest last. A browser that
// still keeps an old copy of such a line must not bring it back on handover.
function clearedIds(value) {
	const ids = (Array.isArray(value) ? value : []).filter(validAlertId);
	return [...new Set(ids)].slice(-ALERT_LIMIT);
}

function readState(home) {
	const file = join(alertsDir(home), "balance-alerts.json");
	try {
		if (statSync(file).size > MAX_FILE_BYTES) return { revision: 0, alerts: {}, cleared: [] };
		const value = JSON.parse(readFileSync(file, "utf8"));
		const revision = Number.isSafeInteger(value?.revision) && value.revision >= 0 ? value.revision : 0;
		return { revision, alerts: alertsFromEntries(value?.entries), cleared: clearedIds(value?.cleared) };
	} catch {
		return { revision: 0, alerts: {}, cleared: [] };
	}
}

function writeState(home, state) {
	const dir = alertsDir(home);
	mkdirSync(dir, { recursive: true });
	const file = join(dir, "balance-alerts.json");
	const temp = file + "." + randomUUID() + ".tmp";
	const body = { version: 1, revision: state.revision, entries: alertEntries(state.alerts) };
	if (state.cleared.length) body.cleared = state.cleared;
	writeFileSync(temp, JSON.stringify(body) + "\n", { mode: 0o600, flag: "wx" });
	try { renameSync(temp, file); } finally { try { unlinkSync(temp); } catch {} }
}

function view(state) {
	return { revision: state.revision, entries: alertEntries(state.alerts) };
}

/**
 * get: the stored lines.
 * set: replace or clear (`alert: null`) one account's line.
 * merge: add lines for accounts that have none yet. A browser that kept its
 *   lines locally hands them over once; lines already on the host win, and a
 *   line cleared on the host stays cleared.
 */
function balanceAlerts(home, request = { action: "get" }) {
	const state = readState(home);
	if (request.action === "get") return view(state);
	if (request.action === "set") {
		if (typeof request.id !== "string" || !request.id) throw new Error("alerts-entry-invalid");
		const next = { ...state.alerts };
		const cleared = state.cleared.filter((id) => id !== request.id);
		if (request.alert) {
			const alert = validAlert(request.id, request.alert);
			if (!alert) throw new Error("alerts-entry-invalid");
			if (!Object.hasOwn(next, request.id) && Object.keys(next).length >= ALERT_LIMIT) throw new Error(ALERTS_FULL);
			next[request.id] = alert;
		} else {
			if (!validAlertId(request.id)) throw new Error("alerts-entry-invalid");
			delete next[request.id];
			cleared.push(request.id);
		}
		const updated = { revision: state.revision + 1, alerts: next, cleared: cleared.slice(-ALERT_LIMIT) };
		writeState(home, updated);
		return view(updated);
	}
	if (request.action === "merge") {
		const next = { ...state.alerts };
		const cleared = new Set(state.cleared);
		let added = 0;
		for (const [id, alert] of Object.entries(alertsFromEntries(request.entries))) {
			if (Object.hasOwn(next, id) || cleared.has(id) || Object.keys(next).length >= ALERT_LIMIT) continue;
			next[id] = alert;
			added++;
		}
		if (!added) return view(state);
		const updated = { revision: state.revision + 1, alerts: next, cleared: state.cleared };
		writeState(home, updated);
		return view(updated);
	}
	throw new Error("alerts-action-invalid");
}

export { balanceAlerts };
