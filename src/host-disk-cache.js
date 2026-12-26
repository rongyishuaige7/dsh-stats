// Persistent revision-indexed derived session cache on disk.
// Stores only compact, post-derivation summaries (no raw conversation bodies or
// raw event timestamp arrays) keyed by real filesystem revision tokens so cold
// restarts avoid re-decompressing unchanged CLI, fork and historical logs.

import { readFileSync } from "node:fs";
import { mkdir, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { objectRecord } from "./host-util.js";

const DISK_CACHE_VERSION = 1;
const DISK_CACHE_FILENAME = "dsh-stats-sessions.v1.json";
const MAX_DISK_CACHE_BYTES = 48 * 1024 * 1024;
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
	if (!Array.isArray(entry.warnings)) return false;
	return true;
}

function loadDiskCache(home) {
	if (typeof home !== "string" || !home) return new Map();
	const file = diskCachePath(home);
	let raw;
	try {
		raw = readFileSync(file, "utf8");
	} catch {
		return new Map();
	}
	if (!raw || raw.length > MAX_DISK_CACHE_BYTES) return new Map();
	let parsed;
	try {
		parsed = JSON.parse(raw);
	} catch {
		return new Map();
	}
	if (!objectRecord(parsed) || parsed.version !== DISK_CACHE_VERSION || !objectRecord(parsed.entries)) return new Map();
	const entries = new Map();
	for (const [sessionId, entry] of Object.entries(parsed.entries)) {
		if (!sessionId || !validDiskEntry(entry)) continue;
		entries.set(sessionId, entry);
	}
	return entries;
}

const pendingWrites = new Map();

async function writeDiskCacheAtomic(home, payload) {
	const file = diskCachePath(home);
	const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2, 8)}.tmp`;
	const json = JSON.stringify(payload);
	if (json.length > MAX_DISK_CACHE_BYTES) return false;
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

// Coalesce disk flushes per home directory so concurrent or rapid refreshes
// never race on the cache file and never block StatsService.aggregate().
function scheduleDiskCacheSave(home, snapshotEntries) {
	if (typeof home !== "string" || !home || !snapshotEntries || snapshotEntries.size === 0) return;
	const state = pendingWrites.get(home) || { running: false, next: null };
	state.next = snapshotEntries;
	pendingWrites.set(home, state);
	if (state.running) return;
	state.running = true;
	const drain = async () => {
		try {
			while (state.next) {
				const entries = state.next;
				state.next = null;
				const serializable = Object.create(null);
				for (const [id, entry] of entries) serializable[id] = entry;
				await writeDiskCacheAtomic(home, { version: DISK_CACHE_VERSION, entries: serializable });
			}
		} catch {
			// Disk cache is purely an accelerator; never fail host aggregation.
		} finally {
			state.running = false;
			if (!state.next && pendingWrites.get(home) === state) pendingWrites.delete(home);
		}
	};
	const timer = setTimeout(() => { void drain(); }, 0);
	timer.unref?.();
}

export {
	DISK_CACHE_VERSION,
	MAX_DISK_CACHE_BYTES,
	compactCachedInfo,
	compactInfoBytes,
	diskCachePath,
	isRealFileRevision,
	loadDiskCache,
	scheduleDiskCacheSave,
	writeDiskCacheAtomic
};
