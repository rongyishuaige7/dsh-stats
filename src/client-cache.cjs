// Asynchronous IndexedDB snapshot cache for instant first paint on panel open.
// Fails soft in environments without IndexedDB (tests, SSR, private mode) and
// never blocks the live RPC refresh path.

var DB_NAME = "dsh-stats-cache";
var DB_VERSION = 1;
var STORE_NAME = "snapshots";
var SNAPSHOT_KEY = "aggregate-v2";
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

function validCachedAggregate(record, now) {
	if (!record || typeof record !== "object") return null;
	var savedAt = record.savedAt;
	if (!Number.isFinite(savedAt) || now - savedAt > MAX_AGE_MS || savedAt - now > 60 * 60 * 1000) return null;
	var data = record.data;
	if (!data || typeof data !== "object" || !Array.isArray(data.projects) || data.meta?.source !== "host") return null;
	return data;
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
	if (!idb || !data || typeof data !== "object" || !Array.isArray(data.projects)) return Promise.resolve(false);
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
	MAX_AGE_MS,
	readAggregateSnapshot,
	writeAggregateSnapshot
};
