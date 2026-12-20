// Panel side of the host alert store: one read per balance-tab visit, the
// one-time handover of lines an earlier version kept in this browser, and
// edits. The panel owns the React state; this module decides what to ask the
// host and which answer may update the lines.
const { alertEntries, alertsFromEntries } = require("./balance-alerts.cjs");

/**
 * @param store - `(request) => Promise<{ revision, entries } | null>`; null is a
 *   host without the store.
 * @param hooks.readLocal - the lines kept in this browser (normalized map).
 * @param hooks.saveLocal - keep a map in this browser.
 * @param hooks.clearLocal - forget the lines kept in this browser.
 * @param hooks.onHostLines - show the host's lines; null falls back to this browser's.
 */
function createAlertSync(store, hooks) {
	let seq = 0;
	let load = null;
	// Whether the host has answered with its lines; the lines on screen may be an
	// edit still on its way, so they cannot tell.
	let answered = false;

	// Only the newest request may update the lines; an older answer arriving late is dropped.
	function request(body) {
		const mine = ++seq;
		return store(body).then(function(result) {
			if (result) answered = true;
			if (result && mine === seq) hooks.onHostLines(alertsFromEntries(result.entries));
			return result;
		});
	}

	// This visit's read. Lines kept in this browser are handed over first; the
	// host keeps its own line for an account that has one, and never revives a
	// line cleared there.
	function visit() {
		const local = hooks.readLocal();
		const handover = Object.keys(local).length > 0;
		const current = request(handover ? { action: "merge", entries: alertEntries(local) } : { action: "get" }).then(function(result) {
			if (result && handover) hooks.clearLocal();
			return result;
		}, function(error) {
			// A failed read is retried by the next edit or visit, not reused.
			if (load === current) load = null;
			throw error;
		});
		load = current;
		return current;
	}

	/**
	 * Set or clear (`value` null) one account's line.
	 * @param shown.host - the host's lines on screen, or null before it answered;
	 *   restored when the host can neither save nor answer.
	 * @param shown.lines - the lines on screen.
	 * @returns "host" or "local" by where the line was kept; rejects when the
	 *   host could not save it, once the lines on screen show what the host
	 *   kept (or the edit is undone because it cannot answer).
	 */
	function edit(id, value, shown) {
		const next = Object.assign({}, shown.lines);
		if (value) next[id] = value; else delete next[id];
		// An answer already on its way predates this edit.
		seq++;
		hooks.onHostLines(next);
		// Before the host has answered, the edit waits for that answer instead of
		// landing in this browser, where the next handover would let the host's
		// older line win.
		const keepLocally = function() {
			// A host without the store: this browser keeps the lines, as before.
			hooks.onHostLines(null);
			hooks.saveLocal(next);
			return "local";
		};
		const ready = answered ? Promise.resolve(true) : (load || visit());
		return ready.then(function(loaded) {
			if (!loaded) return keepLocally();
			return request({ action: "set", id: id, alert: value || null }).then(function(result) {
				return result ? "host" : keepLocally();
			});
		}).catch(function(error) {
			const retry = request({ action: "get" });
			const mine = seq;
			return retry.then(function() { throw error; }, function() {
				if (seq === mine) hooks.onHostLines(shown.host);
				throw error;
			});
		});
	}

	return { visit: visit, edit: edit };
}

module.exports = { createAlertSync };
