// Asynchronous IndexedDB snapshot cache for instant first paint on panel open.
// Fails soft in environments without IndexedDB (tests, SSR, private mode) and
// never blocks the live RPC refresh path.

var DB_NAME = "dsh-stats-cache";
var DB_VERSION = 1;
var STORE_NAME = "snapshots";
var SNAPSHOT_KEY = "aggregate-v2";
var EXPECTED_SCHEMA_VERSION = 2;
var MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
var IDB_TIMEOUT_MS = 500;

function idbOf(customIdb) {
	if (customIdb !== undefined) return customIdb;
	try {
		return typeof indexedDB !== "undefined" ? indexedDB : null;
	} catch {
		return null;
	}
}

function openSnapshotDb(idb) {
	return new Promise(function(resolve) {
		if (!idb || typeof idb.open !== "function") { resolve(null); return; }
		var settled = false;
		var done = function(db) {
			if (settled) {
				if (db && typeof db.close === "function") try { db.close(); } catch {}
				return;
			}
			settled = true;
			clearTimeout(timer);
			resolve(db);
		};
		var timer = setTimeout(function() { done(null); }, IDB_TIMEOUT_MS);
		try {
			var req = idb.open(DB_NAME, DB_VERSION);
			req.onupgradeneeded = function() {
				try {
					var db = req.result;
					if (db && !db.objectStoreNames.contains(STORE_NAME)) db.createObjectStore(STORE_NAME);
				} catch {}
			};
			req.onsuccess = function() { done(req.result || null); };
			req.onerror = function() { done(null); };
			req.onblocked = function() { done(null); };
		} catch {
			done(null);
		}
	});
}

function validAggregateShape(data) {
	if (!data || typeof data !== "object") return false;
	if (!Array.isArray(data.projects)) return false;
	if (!data.meta || typeof data.meta !== "object") return false;
	if (data.meta.source !== "host" || data.meta.schemaVersion !== EXPECTED_SCHEMA_VERSION) return false;
	if (!data.timeline || typeof data.timeline !== "object" || !Array.isArray(data.timeline.days)) return false;
	if (!data.cost || typeof data.cost !== "object" || !Array.isArray(data.cost.totals)) return false;
	return true;
}

function validCachedAggregate(record, now) {
	if (!record || typeof record !== "object") return null;
	var savedAt = record.savedAt;
	if (!Number.isFinite(savedAt) || now - savedAt > MAX_AGE_MS || savedAt - now > 60 * 60 * 1000) return null;
	return validAggregateShape(record.data) ? record.data : null;
}

// Fast structural fingerprint ignoring meta.generatedAt so periodic 60s
// refreshes skip redundant multi-MB IndexedDB writes when nothing changed.
function aggregateSnapshotFingerprint(data) {
	if (!validAggregateShape(data)) return null;
	var meta = data.meta;
	var cost = data.cost;
	var costParts = cost.totals.map(function(t) {
		return t ? (t.currency || "") + ":" + (t.amount ?? "") + ":" + (t.exactAmount ?? "") + ":" + (t.estimatedAmount ?? "") : "";
	}).join(",");
	var days = data.timeline.days;
	var dayMsTotal = 0;
	for (var i = 0; i < days.length; i++) dayMsTotal += days[i]?.dayTotalMs || 0;
	var lastDay = days.length ? days[days.length - 1] : null;
	var projParts = new Array(data.projects.length);
	for (var p = 0; p < data.projects.length; p++) {
		var proj = data.projects[p] || {};
		var st = proj.stats || {};
		var sessions = Array.isArray(proj.sessions) ? proj.sessions : [];
		var sessParts = new Array(sessions.length);
		for (var s = 0; s < sessions.length; s++) {
			var sess = sessions[s] || {};
			var ss = sess.stats || {};
			sessParts[s] = [
				sess.id || "",
				sess.updatedAt ?? "",
				sess.calls ?? "",
				sess.archived ? 1 : 0,
				sess.blank ? 1 : 0,
				sess.title ?? "",
				ss.uncached ?? "",
				ss.output ?? "",
				ss.cacheRead ?? "",
				ss.cacheWrite ?? ""
			].join(":");
		}
		projParts[p] = [
			proj.id || "",
			proj.name || "",
			proj.sessionCount ?? "",
			proj.lastActiveAt ?? "",
			st.turns ?? "",
			st.steps ?? "",
			st.uncached ?? "",
			st.output ?? "",
			st.cacheRead ?? "",
			st.cacheWrite ?? "",
			sessParts.join(";")
		].join("|");
	}
	return [
		meta.schemaVersion,
		meta.pricingVersion ?? "",
		meta.pricingFingerprint ?? "",
		meta.degraded ? 1 : 0,
		Array.isArray(meta.warnings) ? meta.warnings.length : 0,
		cost.status || "",
		cost.unpricedTokens ?? "",
		cost.unknownRows ?? "",
		costParts,
		data.timeline.slotMinutes ?? "",
		days.length,
		dayMsTotal,
		lastDay ? (lastDay.date + ":" + lastDay.dayTotalMs) : "",
		projParts.join("#")
	].join("\u0000");
}

function readAggregateSnapshot(options) {
	var idb = idbOf(options && options.indexedDB);
	var now = options && typeof options.now === "function" ? options.now() : Date.now();
	if (!idb) return Promise.resolve(null);
	return openSnapshotDb(idb).then(function(db) {
		if (!db) return null;
		return new Promise(function(resolve) {
			var settled = false;
			var finish = function(value) {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				try { db.close(); } catch {}
				resolve(value);
			};
			var timer = setTimeout(function() { finish(null); }, IDB_TIMEOUT_MS);
			try {
				var tx = db.transaction(STORE_NAME, "readonly");
				var req = tx.objectStore(STORE_NAME).get(SNAPSHOT_KEY);
				req.onsuccess = function() { finish(validCachedAggregate(req.result, now)); };
				req.onerror = function() { finish(null); };
				tx.onabort = function() { finish(null); };
			} catch {
				finish(null);
			}
		});
	});
}

function writeAggregateSnapshot(data, options) {
	var idb = idbOf(options && options.indexedDB);
	var now = options && typeof options.now === "function" ? options.now() : Date.now();
	if (!idb || !validAggregateShape(data)) return Promise.resolve(false);
	return openSnapshotDb(idb).then(function(db) {
		if (!db) return false;
		return new Promise(function(resolve) {
			var settled = false;
			var finish = function(ok) {
				if (settled) return;
				settled = true;
				clearTimeout(timer);
				try { db.close(); } catch {}
				resolve(ok);
			};
			var timer = setTimeout(function() { finish(false); }, IDB_TIMEOUT_MS);
			try {
				var tx = db.transaction(STORE_NAME, "readwrite");
				tx.objectStore(STORE_NAME).put({ savedAt: now, data: data }, SNAPSHOT_KEY);
				tx.oncomplete = function() { finish(true); };
				tx.onerror = function() { finish(false); };
				tx.onabort = function() { finish(false); };
			} catch {
				finish(false);
			}
		});
	});
}

module.exports = {
	DB_NAME,
	STORE_NAME,
	SNAPSHOT_KEY,
	EXPECTED_SCHEMA_VERSION,
	MAX_AGE_MS,
	aggregateSnapshotFingerprint,
	readAggregateSnapshot,
	writeAggregateSnapshot
};
