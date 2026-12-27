// Persistent revision-indexed derived session cache on disk.
// Stores only compact, post-derivation summaries (no raw conversation bodies or
// raw event timestamp arrays) keyed by real filesystem revision tokens so cold
// restarts avoid re-decompressing unchanged CLI, fork and historical logs.

import { readFileSync } from "node:fs";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { objectRecord } from "./host-util.js";

const DISK_CACHE_VERSION = 1;
const DISK_CACHE_DERIVATION_VERSION = 1;
const DISK_CACHE_FILENAME = "dsh-stats-sessions.v1.json";
const MAX_DISK_CACHE_BYTES = 48 * 1024 * 1024;
const DISK_CACHE_DEBOUNCE_MS = 120;
// Match DSH JSONL persistence revisions: `dev:ino:size:mtimeNs:ctimeNs` with
// optional `:corpusDigest` for historical v0..v3 logs. Synthetic test tokens
// such as "r1" or "rev-1" never match, keeping unit-test mocks isolated.
const REAL_FILE_REVISION_RE = /^\d+:\d+:\d+:\d+:\d+(?::[0-9a-f]+)?$/;

function diskCachePath(home) {
	return join(home, "cache", DISK_CACHE_FILENAME);
}

function isRealFileRevision(revision) {
	return typeof revision === "string" && REAL_FILE_REVISION_RE.test(revision);
}

// Strip bulky raw event-timestamp arrays once slot durations and activity
// intervals are computed, shrinking both in-memory and on-disk cache entries
// by an order of magnitude for long coding sessions.
function compactCachedInfo(info, slots, intervals) {
	if (!objectRecord(info)) return info;
	return {
		...info,
		times: [],
		activityTimes: [],
		precomputedSlots: Array.isArray(slots) ? slots : [],
		precomputedIntervals: Array.isArray(intervals) ? intervals : []
	};
}

function compactInfoBytes(info) {
	if (!objectRecord(info)) return 256;
	return 256
		+ (info.times?.length || 0) * 8
		+ (info.activityTimes?.length || 0) * 8
		+ (info.precomputedSlots?.length || 0) * 24
		+ (info.precomputedIntervals?.length || 0) * 24
		+ (info.usages?.length || 0) * 200
		+ (info.slotStats?.length || 0) * 200
		+ (info.header ? 512 : 0);
}

function validDiskEntry(entry) {
	if (!objectRecord(entry)) return false;
	if (typeof entry.revision !== "string" || !entry.revision) return false;
	if (typeof entry.metadataKey !== "string") return false;
	if (!objectRecord(entry.value) || !objectRecord(entry.value.info)) return false;
	if (!Array.isArray(entry.value.info.usages)) return false;
	if (!Array.isArray(entry.warnings)) return false;
	return true;
}

function parseDiskCacheRaw(raw) {
	if (typeof raw !== "string" || !raw) return new Map();
	if (Buffer.byteLength(raw, "utf8") > MAX_DISK_CACHE_BYTES) return new Map();
	let parsed;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return new Map();
	}
	if (!objectRecord(parsed) || parsed.version !== DISK_CACHE_VERSION || !objectRecord(parsed.entries)) return new Map();
	if (parsed.derivationVersion !== undefined && parsed.derivationVersion !== DISK_CACHE_DERIVATION_VERSION) return new Map();
	const entries = new Map();
	for (const [sessionId, entry] of Object.entries(parsed.entries)) {
		if (!sessionId || !validDiskEntry(entry)) continue;
		entries.set(sessionId, entry);
	}
	return entries;
}

function loadDiskCache(home) {
	if (typeof home !== "string" || !home) return new Map();
	let raw;
	try {
		raw = readFileSync(diskCachePath(home), "utf8");
	} catch {
		return new Map();
	}
	return parseDiskCacheRaw(raw);
}

const inflightReads = new Map();

async function loadDiskCacheAsync(home) {
	if (typeof home !== "string" || !home) return new Map();
	const existing = inflightReads.get(home);
	if (existing) return existing;
	const promise = (async () => {
		let raw;
		try {
			raw = await readFile(diskCachePath(home), "utf8");
		} catch {
			return new Map();
		}
		return parseDiskCacheRaw(raw);
	})();
	inflightReads.set(home, promise);
	try {
		return await promise;
	} finally {
		if (inflightReads.get(home) === promise) inflightReads.delete(home);
	}
}

function entryRecency(entry) {
	const info = entry?.value?.info;
	if (!objectRecord(info)) return 0;
	const candidates = [info.lastTime, info.header?.updatedAt, info.header?.lastPromptAt, info.header?.createdAt];
	let best = 0;
	for (const ts of candidates) {
		if (Number.isFinite(ts) && ts > best) best = ts;
	}
	return best;
}

// Serialize each session cache entry at most once, then accumulate UTF-8 bytes
// in descending recency order so trimming under maxBytes never re-stringifies.
function serializeEntriesWithinBudget(entries, maxBytes = MAX_DISK_CACHE_BYTES) {
	const prefix = `{"version":${DISK_CACHE_VERSION},"derivationVersion":${DISK_CACHE_DERIVATION_VERSION},"entries":{`;
	const suffix = "}}";
	const wrapperBytes = Buffer.byteLength(prefix, "utf8") + Buffer.byteLength(suffix, "utf8");
	if (wrapperBytes > maxBytes) return null;
	const items = [];
	let totalBytes = wrapperBytes;
	for (const [id, entry] of entries) {
		const chunk = JSON.stringify(String(id)) + ":" + JSON.stringify(entry);
		const bytes = Buffer.byteLength(chunk, "utf8");
		totalBytes += (items.length ? 1 : 0) + bytes;
		items.push({ recency: entryRecency(entry), chunk, bytes });
	}
	if (totalBytes <= maxBytes) {
		return prefix + items.map((item) => item.chunk).join(",") + suffix;
	}
	// Keep the most recently active sessions first.
	items.sort((a, b) => b.recency - a.recency);
	const kept = [];
	let usedBytes = wrapperBytes;
	for (const item of items) {
		const nextBytes = usedBytes + (kept.length ? 1 : 0) + item.bytes;
		if (nextBytes > maxBytes) continue;
		kept.push(item.chunk);
		usedBytes = nextBytes;
	}
	return prefix + kept.join(",") + suffix;
}

// Per-home serialized write queue + debounced scheduler so explicit writes and
// scheduled flushes never race or overwrite newer payloads out of order.
const homeWriteStates = new Map();

function getWriteState(home) {
	let state = homeWriteStates.get(home);
	if (!state) {
		state = { timer: null, pendingEntries: null, pendingMaxBytes: MAX_DISK_CACHE_BYTES, chain: Promise.resolve(), generation: 0 };
		homeWriteStates.set(home, state);
	}
	return state;
}

function maybePruneWriteState(home, state) {
	if (!state.timer && !state.pendingEntries && homeWriteStates.get(home) === state) {
		homeWriteStates.delete(home);
	}
}

async function writeJsonAtomic(home, json, maxBytes = MAX_DISK_CACHE_BYTES) {
	if (typeof json !== "string" || Buffer.byteLength(json, "utf8") > maxBytes) return false;
	const file = diskCachePath(home);
	const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}.tmp`;
	await mkdir(dirname(file), { recursive: true });
	try {
		await writeFile(tmp, json, { mode: 0o600 });
		await rename(tmp, file);
		return true;
	} catch {
		await unlink(tmp).catch(() => {});
		return false;
	}
}

function enqueueHomeWrite(home, state, task) {
	const run = state.chain.then(task, task);
	const settled = run.then(() => {}, () => {});
	state.chain = settled;
	settled.finally(() => {
		if (state.chain === settled) maybePruneWriteState(home, state);
	});
	return run;
}

function writeDiskCacheAtomic(home, payload, options = null) {
	if (typeof home !== "string" || !home) return Promise.resolve(false);
	const maxBytes = Number.isFinite(options?.maxBytes) && options.maxBytes > 0 ? options.maxBytes : MAX_DISK_CACHE_BYTES;
	const state = getWriteState(home);
	// Supersede any queued debounced save so an older aggregate flush cannot
	// overwrite this explicit write after it finishes.
	state.generation += 1;
	if (state.timer) {
		clearTimeout(state.timer);
		state.timer = null;
	}
	state.pendingEntries = null;
	const json = JSON.stringify(payload);
	return enqueueHomeWrite(home, state, () => writeJsonAtomic(home, json, maxBytes));
}

function drainScheduledSave(home, state, expectedGeneration) {
	if (state.generation !== expectedGeneration || !state.pendingEntries) {
		maybePruneWriteState(home, state);
		return null;
	}
	const entries = state.pendingEntries;
	const maxBytes = state.pendingMaxBytes;
	state.pendingEntries = null;
	return enqueueHomeWrite(home, state, async () => {
		try {
			const json = serializeEntriesWithinBudget(entries, maxBytes);
			if (json !== null) await writeJsonAtomic(home, json, maxBytes);
		} catch {
			// Disk cache is purely an accelerator; never fail host aggregation.
		}
	});
}

// Debounce and serialize disk flushes per home directory so rapid refreshes
// coalesce cleanly, never race on the cache file, and never block aggregate().
function scheduleDiskCacheSave(home, snapshotEntries, options = null) {
	if (typeof home !== "string" || !home || !snapshotEntries) return;
	const debounceMs = Number.isFinite(options?.debounceMs) && options.debounceMs >= 0 ? options.debounceMs : DISK_CACHE_DEBOUNCE_MS;
	const maxBytes = Number.isFinite(options?.maxBytes) && options.maxBytes > 0 ? options.maxBytes : MAX_DISK_CACHE_BYTES;
	const state = getWriteState(home);
	state.pendingEntries = snapshotEntries;
	state.pendingMaxBytes = maxBytes;
	if (state.timer) clearTimeout(state.timer);
	const gen = state.generation;
	const timer = setTimeout(() => {
		if (state.timer === timer) state.timer = null;
		void drainScheduledSave(home, state, gen);
	}, debounceMs);
	timer.unref?.();
	state.timer = timer;
}

async function flushDiskCache(home) {
	if (typeof home !== "string" || !home) return;
	const state = homeWriteStates.get(home);
	if (!state) return;
	if (state.timer) {
		clearTimeout(state.timer);
		state.timer = null;
	}
	if (state.pendingEntries) {
		drainScheduledSave(home, state, state.generation);
	}
	await state.chain;
}

function cancelDiskCacheSave(home) {
	if (typeof home !== "string" || !home) return;
	const state = homeWriteStates.get(home);
	if (!state) return;
	state.generation += 1;
	if (state.timer) {
		clearTimeout(state.timer);
		state.timer = null;
	}
	state.pendingEntries = null;
	maybePruneWriteState(home, state);
}

export {
	DISK_CACHE_DEBOUNCE_MS,
	DISK_CACHE_DERIVATION_VERSION,
	DISK_CACHE_VERSION,
	MAX_DISK_CACHE_BYTES,
	cancelDiskCacheSave,
	compactCachedInfo,
	compactInfoBytes,
	diskCachePath,
	flushDiskCache,
	isRealFileRevision,
	loadDiskCache,
	loadDiskCacheAsync,
	scheduleDiskCacheSave,
	serializeEntriesWithinBudget,
	writeDiskCacheAtomic
};
