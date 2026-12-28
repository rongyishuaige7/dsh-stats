// Session logs: discovery, zstd decoding, projection state and derived session info.
import { createHash } from "node:crypto";
import { readdirSync, lstatSync, realpathSync } from "node:fs";
import { stat } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";
import { setImmediate as yieldToHost } from "node:timers/promises";
import pricing from "./pricing.cjs";
import routeData from "./route-data.cjs";
import { GAP_MS, MIN_INTERVAL_MS, PROJECTION_ROW_VERSIONS, isSupportedProjectionDomainVersion, isSupportedRowVersion, SLOT_MS, accountTypeOf, firstString, identityKey, nonNegativeNumber, objectRecord, projectionRouteRows, rawIdentity } from "./host-util.js";
import { LEGACY_LOG_LIMITS, LOG_BATCH_SIZE, logLimitError, readSessionRecords, readStable } from "./host-log.js";
import { emptyRaw, slotDurationsFromIntervals } from "./host-usage.js";

// 定位会话 JSONL 文件（sessions/<encoded-workspace>/<id>/session.jsonl.zstd）
let sessionsDirCache = { home: null, at: 0, dirs: [] };
const ACTIVITY_EVENT_TYPES = new Set([
	"turn/start", "turn/end", "step/start", "step/end",
	"assistant/message", "assistant/attempt", "assistant/chunk",
	"tool/call", "tool/result", "tool/ptc-dispatch-start", "tool/ptc-dispatch",
	"command/run", "command/done",
]);
function isActivityEvent(event) {
	return !!event && ACTIVITY_EVENT_TYPES.has(event.type);
}
// A decoded session cache is keyed by file path, but the lookup itself used to
// rescan every workspace directory on each aggregate. Cache the validated path
// (including misses) briefly so repeated refreshes stay O(1) per session.
const SESSION_PATH_TTL_MS = 5000;
const SESSION_PATH_LIMIT = 2000;
const sessionPathCache = new Map();
function rememberSessionFile(home, sessionId, file) {
	const key = home + "\u0000" + sessionId;
	sessionPathCache.set(key, { file, at: Date.now() });
	while (sessionPathCache.size > SESSION_PATH_LIMIT) sessionPathCache.delete(sessionPathCache.keys().next().value);
}
function sessionDirs(home) {
	const now = Date.now();
	if (sessionsDirCache.home !== home || now - sessionsDirCache.at > 5000) {
		try { sessionsDirCache = { home, at: now, dirs: readdirSync(join(home, "sessions")) }; }
		catch { sessionsDirCache = { home, at: now, dirs: [] }; }
	}
	return sessionsDirCache.dirs;
}
function findSessionFile(home, sessionId) {
	if (typeof sessionId !== "string" || !sessionId) return null;
	let root;
	try { root = realpathSync(join(home, "sessions")); } catch { rememberSessionFile(home, sessionId, null); return null; }
	const cacheKey = home + "\u0000" + sessionId;
	const cached = sessionPathCache.get(cacheKey);
	if (cached && Date.now() - cached.at < SESSION_PATH_TTL_MS) {
		if (cached.file === null) return null;
		try {
			const stat = lstatSync(cached.file);
			if (stat.isFile() && !stat.isSymbolicLink()) {
				const real = realpathSync(cached.file);
				const rel = relative(root, real);
				if (rel && rel !== ".." && !rel.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) && !isAbsolute(rel)) return real;
			}
		} catch { /* Replaced, removed or unsafe; rescan below. */ }
		sessionPathCache.delete(cacheKey);
	}
	const encodedId = encodeSegment(sessionId);
	// The current JSONL backend always uses encodeSegment(). A few rc6
	// installations wrote safe ids literally, so retain that compatibility path
	// only when the raw id itself cannot alter path resolution.
	const rawIdIsSafe = sessionId !== "." && sessionId !== ".." && !/[/\\\0]/.test(sessionId);
	let best = null;
	for (const enc of sessionDirs(home)) {
		const dirIds = rawIdIsSafe && encodedId !== sessionId ? [encodedId, sessionId] : [encodedId];
		for (const dirId of dirIds) for (const suffix of ["session.v4.jsonl.zstd", "session.v4.jsonl", "session.v3.jsonl.zstd", "session.v3.jsonl", "session.v2.jsonl.zstd", "session.v2.jsonl", "session.v1.jsonl.zstd", "session.v1.jsonl", "session.jsonl.zstd", "session.jsonl"]) {
			const cand = join(root, enc, dirId, suffix);
			try {
				const stat = lstatSync(cand);
				if (!stat.isFile() || stat.isSymbolicLink()) continue;
				const real = realpathSync(cand);
				const rel = relative(root, real);
				if (rel && rel !== ".." && !rel.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) && !isAbsolute(rel)) {
					// A migrated v3/v4 log can be a compacted prefix while the legacy
					// JSONL still holds the full history (and the projection cache still
					// references its watermark). Prefer the larger physical log instead
					// of blindly taking the newest suffix.
					if (!best || stat.size > best.size) best = { real, size: stat.size };
				}
			} catch { /* Missing or unsafe candidate. */ }
		}
	}
	if (best) {
		rememberSessionFile(home, sessionId, best.real);
		return best.real;
	}
	rememberSessionFile(home, sessionId, null);
	return null;
}

// Official JSONL persistence uses an injective UTF-16 path segment encoding.
// Keep this local fallback because the plugin must also load against a host
// that does not expose the persistence-jsonl helper package as a dependency.
function encodeSegment(raw) {
	if (raw.length === 0) throw new Error("cannot encode an empty path segment");
	if (raw === ".") return "~002E";
	if (raw === "..") return "~002E~002E";
	let out = "";
	for (let i = 0; i < raw.length; i++) {
		const code = raw.charCodeAt(i);
		const ch = String.fromCharCode(code);
		out += ch !== "~" && /^[A-Za-z0-9._-]$/.test(ch) ? ch : `~${code.toString(16).toUpperCase().padStart(4, "0")}`;
	}
	return out;
}

// Validate a packed chunk storage record without allocating synthetic event
// objects. Returns `{ members, count, endTime }` on success or throws on a
// corrupt/over-budget record (preserving exact expandStorageRecord semantics).
function validatePackedChunkRecord(record, remaining = Infinity, eventLimit = LEGACY_LOG_LIMITS.events) {
	const type = record.type;
	const exactKeys = (value, keys) => value && typeof value === "object" && !Array.isArray(value)
		&& Object.keys(value).length === keys.length && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key));
	const data = record.data;
	const envelopeKeys = ["type", "seq0", "time0", "data"];
	if (!exactKeys(record, envelopeKeys) || !Number.isSafeInteger(record.seq0) || record.seq0 < 0 || !Number.isSafeInteger(record.time0)) {
		throw new Error("corrupt session log: malformed packed chunk envelope");
	}
	if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("corrupt session log: malformed packed chunk data");
	const membersKey = type === "tool-call-chunks" ? "args" : "texts";
	const members = data[membersKey];
	if (Array.isArray(members) && members.length > remaining) throw logLimitError("expanded events", eventLimit);
	const keys = type === "tool-call-chunks"
		? (Object.prototype.hasOwnProperty.call(data, "name") ? ["turn", "step", "index", "id", "name", "dt", "args"] : ["turn", "step", "index", "id", "dt", "args"])
		: ["turn", "step", "index", "dt", "texts"];
	if (!exactKeys(data, keys) || !Number.isFinite(data.turn) || !Number.isFinite(data.step) || !Number.isFinite(data.index)) {
		throw new Error("corrupt session log: malformed packed chunk data");
	}
	if (!Array.isArray(members) || members.length === 0 || members.some((value) => typeof value !== "string")) throw new Error("corrupt session log: packed chunk members must be non-empty strings");
	if (!Array.isArray(data.dt) || data.dt.length !== members.length - 1 || data.dt.some((dt) => !Number.isSafeInteger(dt))) throw new Error("corrupt session log: invalid packed chunk offsets");
	if (type === "tool-call-chunks" && (typeof data.id !== "string" || (Object.prototype.hasOwnProperty.call(data, "name") && typeof data.name !== "string"))) throw new Error("corrupt session log: invalid packed tool call");
	if (!Number.isSafeInteger(record.seq0 + members.length - 1)) throw new Error("corrupt session log: packed chunk sequence overflow");
	let time = record.time0;
	for (const dt of data.dt) {
		time += dt;
		if (!Number.isSafeInteger(time)) throw new Error("corrupt session log: packed chunk time overflow");
	}
	return { members, count: members.length };
}

function isPackedChunkType(type) {
	return type === "text-chunks" || type === "reasoning-chunks" || type === "tool-call-chunks";
}

function* expandStorageRecord(record, remaining = Infinity, eventLimit = LEGACY_LOG_LIMITS.events) {
	if (!record || typeof record !== "object") { yield record; return; }
	if (remaining < 1) throw logLimitError("expanded events", eventLimit);
	const type = record.type;
	if (!isPackedChunkType(type)) { yield record; return; }
	const { members } = validatePackedChunkRecord(record, remaining, eventLimit);
	const data = record.data;
	let time = record.time0;
	for (let index = 0; index < members.length; index++) {
		const value = members[index];
		if (index > 0) time += data.dt[index - 1];
		let chunk;
		if (type === "text-chunks") chunk = { type: "text-delta", index: data.index, text: value };
		else if (type === "reasoning-chunks") chunk = { type: "reasoning-delta", index: data.index, text: value };
		else chunk = { type: "tool-call-delta", index: data.index, id: data.id, ...(data.name !== undefined ? { name: data.name } : {}), argumentsDelta: value };
		yield { type: "assistant/chunk", seq: record.seq0 + index, time, data: { turn: data.turn, step: data.step, chunk } };
	}
}

// A v0 log may contain a subagent descriptor version written by an older
// runtime. The current host migration rejects it before exposing events, but
// the legacy JSONL reader can still read the usage/stat events safely. Keep the
// host limitation informational instead of failing the whole session.
function isLegacyDescriptorError(error) {
	return /unsupported descriptor version 2/i.test(error?.message || String(error));
}

function contextService(ctx, name) {
	try {
		if (!ctx) return null;
		if (typeof ctx.get === "function") {
			const value = ctx.get(name);
			if (value !== undefined) return value;
		}
		if (typeof ctx.reflect?.get === "function") {
			const value = ctx.reflect.get(name, false);
			if (value !== undefined) return value;
		}
		return ctx[name] || null;
	} catch {
		return null;
	}
}

function normalizeProjectionUsage(value) {
	const totals = objectRecord(value?.totals) || value;
	if (!totals) return null;
	return {
		uncached: nonNegativeNumber(totals.uncachedInputTokens),
		output: nonNegativeNumber(totals.outputTokens),
		cacheRead: nonNegativeNumber(totals.cacheReadTokens),
		cacheWrite: nonNegativeNumber(totals.cacheWriteTokens),
		reasoning: 0
	};
}

function projectionCheckpoint(entry, sessionId, header, warnings, domainVersion) {
	const checkpoint = {};
	if (!objectRecord(entry)) return checkpoint;
	if (domainVersion !== undefined && !isSupportedProjectionDomainVersion(domainVersion)) {
		warnings.push({ code: "SESSION_CACHE_DOMAIN_VERSION_UNSUPPORTED", sessionId, message: `projection cache domain version ${String(domainVersion)} is not supported` });
		return checkpoint;
	}
	const identity = objectRecord(entry.identity);
	if (identity) {
		if (identity.id !== undefined && identity.id !== sessionId) {
			warnings.push({ code: "SESSION_CACHE_IDENTITY_MISMATCH", sessionId, message: "projection cache identity id did not match the requested session" });
			return checkpoint;
		}
		if (header?.id && identity.id && identity.id !== header.id) return checkpoint;
		if (header?.cwd !== undefined && identity.cwd !== undefined && identity.cwd !== header.cwd) {
			warnings.push({ code: "SESSION_CACHE_CWD_MISMATCH", sessionId, message: "projection cache cwd did not match the session header" });
			return checkpoint;
		}
		if (header?.createdAt !== undefined && identity.createdAt !== undefined && identity.createdAt !== header.createdAt) {
			warnings.push({ code: "SESSION_CACHE_CREATED_AT_MISMATCH", sessionId, message: "projection cache createdAt did not match the session header" });
			return checkpoint;
		}
		for (const key of ["parentSession", "seedLength"]) {
			if (header?.[key] !== undefined && identity[key] !== undefined && identity[key] !== header[key]) {
				warnings.push({ code: "SESSION_CACHE_LIFECYCLE_MISMATCH", sessionId, message: `projection cache ${key} did not match the session lifecycle` });
				return checkpoint;
			}
		}
	}
	const rows = objectRecord(entry.rows);
	if (!rows) return checkpoint;
	for (const [key, row] of Object.entries(rows)) {
		if (!objectRecord(row) || !Number.isSafeInteger(row.ver) || row.ver < 0 || !Number.isSafeInteger(row.seq) || row.seq < -1) {
			warnings.push({ code: "SESSION_CACHE_ROW_INVALID", sessionId, message: `projection row ${key} had invalid ver/seq and was ignored` });
			continue;
		}
		if (PROJECTION_ROW_VERSIONS[key] !== undefined && !isSupportedRowVersion(key, row.ver)) {
			warnings.push({ code: "SESSION_CACHE_ROW_VERSION_UNSUPPORTED", sessionId, message: `projection row ${key} version ${row.ver} is not supported` });
			continue;
		}
		if (key === "statsRoute") {
			const lifecycleMismatch = projectionLifecycleMismatch(row.val, entry?.identity, header);
			if (lifecycleMismatch) {
				warnings.push({ code: "SESSION_CACHE_LIFECYCLE_MISMATCH", sessionId, message: `projection cache ${lifecycleMismatch} did not match the session lifecycle` });
				continue;
			}
		}
		checkpoint[key] = { ver: row.ver, seq: row.seq, val: row.val };
	}
	return checkpoint;
}

function projectionLifecycleMismatch(route, ...expectedValues) {
	if (!objectRecord(route)) return null;
	for (const key of ["parentSession", "seedLength"]) {
		if (route[key] === undefined) continue;
		for (const expected of expectedValues) {
			if (!objectRecord(expected) || expected[key] === undefined) continue;
			if (route[key] !== expected[key]) return key;
		}
	}
	return null;
}

// The official token/session projections intentionally do not retain the
// provider route. Keep that attribution in a small first-party projection so a
// cold aggregate can use the official watermark without reopening the log.
function inheritedCount(header, count) {
	if (Number.isSafeInteger(count) && count >= 0) return count;
	if (Number.isSafeInteger(header?.inheritedEventCount) && header.inheritedEventCount >= 0) return header.inheritedEventCount;
	return header?.parentSession && Number.isSafeInteger(header.seedLength) && header.seedLength >= 0 ? header.seedLength : 0;
}

function routeProjectionState(header = null, count) {
	return {
		origin: firstString(header?.origin),
		parentSession: firstString(header?.parentSession),
		seedLength: Number.isSafeInteger(header?.seedLength) && header.seedLength >= 0 ? header.seedLength : null,
		inheritedEventCount: inheritedCount(header, count),
		current: { providerId: "unknown", model: null, accountType: "api", serviceTier: "standard" },
		routeTree: {},
		last: null,
		slotStats: {},
		intervals: [],
		openStep: null,
		pendingCalls: {},
		lastTurn: null
	};
}

function validateRouteSlotStat(row) {
	if (!objectRecord(row) || !Number.isSafeInteger(row.slot) || row.slot < 0) throw new TypeError("invalid statsRoute slotStat");
	for (const key of ["turns", "steps", "llmMs", "toolMs", "ttftMs", "ttftSteps", "decodeMs", "decodeTokens"]) {
		if (!Number.isFinite(row[key]) || row[key] < 0) throw new TypeError("invalid statsRoute slotStat field");
	}
}

function validateRouteInterval(pair) {
	if (!Array.isArray(pair) || pair.length !== 2 || !Number.isFinite(pair[0]) || !Number.isFinite(pair[1]) || pair[0] < 0 || pair[1] < pair[0]) {
		throw new TypeError("invalid statsRoute interval");
	}
}

function appendActivityTimestamp(intervals, t) {
	if (!Number.isFinite(t) || t < 0) return intervals;
	const list = Array.isArray(intervals) ? intervals : [];
	if (list.length === 0) return [[t, t]];
	const last = list[list.length - 1];
	if (t >= last[1]) {
		if (t - last[1] <= GAP_MS) {
			if (t === last[1]) return list;
			const next = list.slice();
			next[next.length - 1] = [last[0], t];
			return next;
		}
		return [...list, [t, t]];
	}
	// Out-of-order timestamp fallback: insert and re-merge spans within GAP_MS.
	const merged = [];
	const combined = [...list, [t, t]].sort((a, b) => a[0] - b[0]);
	for (const span of combined) {
		const prev = merged[merged.length - 1];
		if (prev && span[0] - prev[1] <= GAP_MS) prev[1] = Math.max(prev[1], span[1]);
		else merged.push([span[0], span[1]]);
	}
	return merged;
}

function addRouteSlotStat(slotStats, time, field, value) {
	if (!Number.isFinite(time) || time < 0 || !value) return slotStats;
	const slot = Math.floor(time / SLOT_MS);
	const key = String(slot);
	const base = slotStats && typeof slotStats === "object" ? slotStats : {};
	const cur = base[key] || { slot, turns: 0, steps: 0, llmMs: 0, toolMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 };
	return { ...base, [key]: { ...cur, [field]: cur[field] + value } };
}

function addRouteSlotInterval(slotStats, field, start, end) {
	if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return slotStats;
	const first = Math.floor(start / SLOT_MS);
	const last = Math.floor((end - 1) / SLOT_MS);
	if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || last - first > 4096) return slotStats;
	let next = slotStats && typeof slotStats === "object" ? { ...slotStats } : {};
	for (let slot = first; slot <= last; slot++) {
		const overlap = Math.min(end, (slot + 1) * SLOT_MS) - Math.max(start, slot * SLOT_MS);
		if (overlap <= 0) continue;
		const key = String(slot);
		const cur = next[key] || { slot, turns: 0, steps: 0, llmMs: 0, toolMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 };
		next[key] = { ...cur, [field]: cur[field] + overlap };
	}
	return next;
}

const validatedRouteRows = new WeakSet();
const validatedRouteViews = new WeakSet();

const validatedRouteStates = new WeakSet();
const ROUTE_SERVICE_TIERS = new Set(["standard", "priority", "batch", "flex", "unknown"]);

function validateRouteRow(row) {
	if (validatedRouteRows.has(row)) return;
	if (!objectRecord(row) || (row.model !== null && typeof row.model !== "string") || typeof row.providerId !== "string" || typeof row.accountType !== "string" || !ROUTE_SERVICE_TIERS.has(row.serviceTier) || !Number.isSafeInteger(row.slot) || row.slot < 0 || !Number.isFinite(row.time) || row.time < 0) throw new TypeError("invalid statsRoute row");
	for (const key of ["uncached", "output", "cacheRead", "cacheWrite", "reasoning", "contextTokens"]) if (!Number.isFinite(row[key]) || row[key] < 0) throw new TypeError("invalid statsRoute token count");
	if (!Number.isSafeInteger(row.count) || row.count < 1) throw new TypeError("invalid statsRoute request count");
	if (Object.isFrozen(row)) validatedRouteRows.add(row);
}

function validateRouteHeader(record) {
	if (!record || !objectRecord(record.current)) throw new TypeError("invalid statsRoute projection");
	if (record.origin !== null && typeof record.origin !== "string") throw new TypeError("invalid statsRoute origin");
	if (record.parentSession !== null && typeof record.parentSession !== "string") throw new TypeError("invalid statsRoute parentSession");
	if (record.seedLength !== null && (!Number.isSafeInteger(record.seedLength) || record.seedLength < 0)) throw new TypeError("invalid statsRoute seedLength");
	if (typeof record.current.providerId !== "string" || (record.current.model !== null && typeof record.current.model !== "string") || typeof record.current.accountType !== "string" || !ROUTE_SERVICE_TIERS.has(record.current.serviceTier)) throw new TypeError("invalid statsRoute current route");
}

function routeProjectionSchema(value) {
	if (validatedRouteViews.has(value)) return value;
	const record = objectRecord(value);
	if (!record || !Array.isArray(record.routes)) throw new TypeError("invalid statsRoute projection");
	validateRouteHeader(record);
	for (const row of record.routes) validateRouteRow(row);
	if (record.slotStats !== undefined) {
		if (!Array.isArray(record.slotStats)) throw new TypeError("invalid statsRoute slotStats");
		for (const row of record.slotStats) validateRouteSlotStat(row);
	}
	if (record.intervals !== undefined) {
		if (!Array.isArray(record.intervals)) throw new TypeError("invalid statsRoute intervals");
		for (const pair of record.intervals) validateRouteInterval(pair);
	}
	return value;
}

// rc2 persists the fold state separately from its client-visible wire view,
// while rc6 validates only the view. Keep one validator for both contracts so
// a malformed checkpoint cannot be accepted on either host generation, while
// avoiding cloning/freezing a throwaway wire view during state validation.
function routeProjectionStateSchema(value) {
	if (validatedRouteStates.has(value)) return value;
	const record = objectRecord(value);
	if (!record || !objectRecord(record.routeTree) || !Number.isSafeInteger(record.inheritedEventCount) || record.inheritedEventCount < 0) throw new TypeError("invalid statsRoute state");
	validateRouteHeader(record);
	for (const row of routeData.routeRows(record)) validateRouteRow(row);
	if (record.last !== null) {
		if (!objectRecord(record.last) || typeof record.last.key !== "string" || typeof record.last.routeKey !== "string") throw new TypeError("invalid statsRoute last sample");
		for (const field of ["uncached", "output", "cacheRead", "cacheWrite", "reasoning"]) {
			if (!Number.isFinite(record.last[field]) || record.last[field] < 0) throw new TypeError("invalid statsRoute last sample");
		}
	}
	if (record.slotStats !== undefined) {
		if (!objectRecord(record.slotStats)) throw new TypeError("invalid statsRoute slotStats state");
		for (const row of Object.values(record.slotStats)) validateRouteSlotStat(row);
	}
	if (record.intervals !== undefined) {
		if (!Array.isArray(record.intervals)) throw new TypeError("invalid statsRoute intervals state");
		for (const pair of record.intervals) validateRouteInterval(pair);
	}
	if (Object.isFrozen(value)) validatedRouteStates.add(value);
	return value;
}

// Legacy hosts may expose only the JSON projection cache. Validate the route
// row before using it, then let the same cold-value normalizer handle both the
// persisted state (`routes: {}`) and the client view (`routes: []`).
function routeProjectionValueFromEntry(entry, sessionId, header, warnings, domainVersion) {
	if (domainVersion !== undefined && !isSupportedProjectionDomainVersion(domainVersion)) return null;
	const row = entry?.rows?.statsRoute;
	if (!objectRecord(row) || !Object.prototype.hasOwnProperty.call(row, "val")) return null;
	const versioned = Object.prototype.hasOwnProperty.call(row, "ver") || Object.prototype.hasOwnProperty.call(row, "seq");
	if (versioned && (!Number.isSafeInteger(row.ver) || row.ver < 0 || !Number.isSafeInteger(row.seq) || row.seq < -1)) {
		warnings.push({ code: "SESSION_CACHE_ROW_INVALID", sessionId, message: "projection row statsRoute had invalid ver/seq and was ignored" });
		return null;
	}
	if (versioned && !isSupportedRowVersion("statsRoute", row.ver)) {
		warnings.push({ code: "SESSION_CACHE_ROW_VERSION_UNSUPPORTED", sessionId, message: `projection row statsRoute version ${String(row.ver)} is not supported` });
		return null;
	}
	const identity = objectRecord(entry?.identity);
	if (identity) {
		if (identity.id !== undefined && identity.id !== sessionId) {
			warnings.push({ code: "SESSION_CACHE_IDENTITY_MISMATCH", sessionId, message: "projection cache identity id did not match the requested session" });
			return null;
		}
		if (header?.id && identity.id && identity.id !== header.id) return null;
		if (header?.cwd !== undefined && identity.cwd !== undefined && identity.cwd !== header.cwd) {
			warnings.push({ code: "SESSION_CACHE_CWD_MISMATCH", sessionId, message: "projection cache cwd did not match the session header" });
			return null;
		}
		if (header?.createdAt !== undefined && identity.createdAt !== undefined && identity.createdAt !== header.createdAt) {
			warnings.push({ code: "SESSION_CACHE_CREATED_AT_MISMATCH", sessionId, message: "projection cache createdAt did not match the session header" });
			return null;
		}
	}
	const value = row.val;
	try {
		if (versioned && row.ver === 1) {
			// v1 persisted the wire view: a routes map plus samples. Normalize it
			// into the current route-row shape instead of discarding the cache.
			routeProjectionSchema({ ...value, routes: routeData.routeRows(value).map((row) => ({
				...row, contextTokens: row.contextTokens ?? row.uncached + row.cacheRead + row.cacheWrite, count: row.count ?? 1
			})) });
		} else if (objectRecord(value?.routeTree)) routeProjectionStateSchema(value);
		else if (!versioned) routeProjectionSchema({ ...value, routes: routeData.routeRows(value).map((row) => ({
			...row, contextTokens: row.contextTokens ?? row.uncached + row.cacheRead + row.cacheWrite, count: row.count ?? 1
		})) });
		else routeProjectionSchema(value);
	} catch {
		warnings.push({ code: "SESSION_CACHE_ROUTE_INVALID", sessionId, message: "projection row statsRoute was malformed and was ignored" });
		return null;
	}
	const lifecycleMismatch = projectionLifecycleMismatch(value, entry?.identity, header);
	if (lifecycleMismatch) {
		warnings.push({ code: "SESSION_CACHE_LIFECYCLE_MISMATCH", sessionId, message: `projection cache ${lifecycleMismatch} did not match the session lifecycle` });
		return null;
	}
	return value;
}

function routeProjectionRoute(config, current) {
	const requestedTier = firstString(config?.serviceTier, config?.service_tier);
	return {
		providerId: firstString(config?.provider, config?.providerId, config?.provider_id, current?.providerId) || "unknown",
		model: firstString(config?.model, current?.model),
		accountType: accountTypeOf(config, current?.accountType || "api"),
		serviceTier: pricing.normalizeServiceTier(requestedTier || current?.serviceTier)
	};
}

function routeProjectionUsage(event) {
	if (event?.type === "assistant/chunk" && event.data?.chunk?.type === "usage") return event.data.chunk.usage || {};
	if (event?.type === "assistant/message" && event.data?.usage !== undefined) return event.data.usage || {};
	if (event?.type !== "assistant/message" && event?.type !== "assistant/attempt") return null;
	const stream = event.data?.stream;
	if (!Array.isArray(stream)) return null;
	for (let i = stream.length - 1; i >= 0; i--) {
		if (stream[i]?.type === "chunk" && stream[i].chunk?.type === "usage") return stream[i].chunk.usage || {};
	}
	return null;
}

function routeProjectionApply(state, event) {
	if (!event || typeof event !== "object") return state;
	if (event.type === "session") {
		return { ...state, origin: firstString(event.origin, state.origin), parentSession: firstString(event.parentSession, state.parentSession),
			seedLength: Number.isSafeInteger(event.seedLength) && event.seedLength >= 0 ? event.seedLength : state.seedLength,
			inheritedEventCount: Math.max(state.inheritedEventCount, inheritedCount(event)) };
	}
	if (Number.isSafeInteger(event.seq) && event.seq < state.inheritedEventCount) return state;

	let slotStats = state.slotStats || {};
	let intervals = Array.isArray(state.intervals) ? state.intervals : [];
	let openStep = state.openStep || null;
	let pendingCalls = state.pendingCalls || {};
	let lastTurn = state.lastTurn ?? null;
	let changed = false;

	const t = event.time;
	if (isPackedChunkType(event.type)) {
		const data = event.data;
		const members = event.type === "tool-call-chunks" ? data?.args : data?.texts;
		const hasName = event.type === "tool-call-chunks" && data?.name !== undefined;
		if (Array.isArray(members) && Number.isFinite(event.time0) && event.time0 >= 0) {
			let ct = event.time0;
			const matchesOpen = !!(openStep && openStep.turn === data.turn && openStep.step === data.step);
			for (let idx = 0; idx < members.length; idx++) {
				if (idx > 0 && Array.isArray(data.dt)) ct += nonNegativeNumber(data.dt[idx - 1]);
				const evSeq = Number.isSafeInteger(event.seq0) ? event.seq0 + idx : null;
				if (evSeq !== null && evSeq < state.inheritedEventCount) continue;
				const nextIntervals = appendActivityTimestamp(intervals, ct);
				if (nextIntervals !== intervals) { intervals = nextIntervals; changed = true; }
				if (matchesOpen && openStep.firstTokenTime === null && (members[idx] !== "" || hasName)) {
					openStep = { ...openStep, firstTokenTime: ct };
					changed = true;
				}
			}
		}
		return changed ? { ...state, intervals, openStep } : state;
	}

	if (Number.isFinite(t) && t >= 0 && isActivityEvent(event)) {
		const nextIntervals = appendActivityTimestamp(intervals, t);
		if (nextIntervals !== intervals) { intervals = nextIntervals; changed = true; }
	}

	const key = Number.isSafeInteger(event.data?.turn) && Number.isSafeInteger(event.data?.step) ? event.data.turn + ":" + event.data.step : null;
	if (event.type === "llm/retry-started") {
		if (key !== null && state.last?.key === key) return { ...state, intervals, last: null };
		return changed ? { ...state, intervals } : state;
	}
	if (event.type === "request/header") {
		const header = event.data?.header;
		const config = header?.config;
		const current = routeProjectionRoute({ ...config, provider: firstString(config?.provider, config?.providerId, config?.provider_id, header?.provider) }, state.current);
		return { ...state, current, intervals };
	}

	const usage = routeProjectionUsage(event);
	if (event.type === "step/start") {
		openStep = Number.isFinite(t) && t >= 0 ? { turn: event.data?.turn, step: event.data?.step, startTime: t, firstTokenTime: null } : null;
		changed = true;
	} else if (event.type === "assistant/chunk") {
		if (openStep && openStep.turn === event.data?.turn && openStep.step === event.data?.step && openStep.firstTokenTime === null && Number.isFinite(t) && t >= 0 && isTokenDelta(event.data?.chunk)) {
			openStep = { ...openStep, firstTokenTime: t };
			changed = true;
		}
	} else if (event.type === "assistant/message" || event.type === "assistant/attempt") {
		if (openStep && openStep.turn === event.data?.turn && openStep.step === event.data?.step && openStep.firstTokenTime === null) {
			const ft = streamFirstTokenTime(event.data?.stream);
			if (ft !== null) { openStep = { ...openStep, firstTokenTime: ft }; changed = true; }
		}
		if (event.type === "assistant/message" && openStep && openStep.turn === event.data?.turn && openStep.step === event.data?.step && Number.isFinite(t) && t >= 0) {
			slotStats = addRouteSlotInterval(slotStats, "llmMs", openStep.startTime, t);
			if (openStep.firstTokenTime !== null) {
				const ttft = Math.max(0, openStep.firstTokenTime - openStep.startTime);
				slotStats = addRouteSlotStat(slotStats, openStep.firstTokenTime, "ttftMs", ttft);
				slotStats = addRouteSlotStat(slotStats, openStep.firstTokenTime, "ttftSteps", 1);
				const out = Number.isFinite(usage?.outputTokens) && usage.outputTokens >= 0 ? usage.outputTokens : null;
				if (out !== null) {
					slotStats = addRouteSlotInterval(slotStats, "decodeMs", openStep.firstTokenTime, t);
					slotStats = addRouteSlotStat(slotStats, t, "decodeTokens", out);
				}
			}
			openStep = null;
			changed = true;
		}
	} else if (event.type === "tool/call") {
		const callId = event.data?.callId;
		if (typeof callId === "string" && Number.isFinite(t) && t >= 0) {
			pendingCalls = { ...pendingCalls, [callId]: t };
			changed = true;
		}
	} else if (event.type === "tool/result") {
		const callId = event.data?.message?.source?.callId;
		if (typeof callId === "string" && Object.prototype.hasOwnProperty.call(pendingCalls, callId) && Number.isFinite(t) && t >= 0) {
			const start = pendingCalls[callId];
			slotStats = addRouteSlotInterval(slotStats, "toolMs", start, t);
			const nextCalls = { ...pendingCalls };
			delete nextCalls[callId];
			pendingCalls = nextCalls;
			changed = true;
		}
	} else if (event.type === "step/end") {
		if (Number.isFinite(t) && t >= 0) {
			slotStats = addRouteSlotStat(slotStats, t, "steps", 1);
			if (lastTurn !== event.data?.turn) {
				slotStats = addRouteSlotStat(slotStats, t, "turns", 1);
				lastTurn = event.data?.turn ?? null;
			}
		}
		openStep = null;
		changed = true;
	} else if (event.type === "turn/end") {
		if (Object.keys(pendingCalls).length > 0) {
			pendingCalls = {};
			changed = true;
		}
	}

	if (!usage || !Number.isFinite(t) || t < 0 || !Number.isSafeInteger(Math.floor(t / SLOT_MS))) {
		return changed ? { ...state, slotStats, intervals, openStep, pendingCalls, lastTurn } : state;
	}
	const source = event.data?.message?.source;
	const route = routeProjectionRoute(source, state.current);
	const sample = {
		uncached: nonNegativeNumber(usage.inputTokens), output: nonNegativeNumber(usage.outputTokens),
		cacheRead: nonNegativeNumber(usage.cacheReadTokens), cacheWrite: nonNegativeNumber(usage.cacheWriteTokens),
		reasoning: nonNegativeNumber(usage.reasoningTokens)
	};
	const contextTokens = sample.uncached + sample.cacheRead + sample.cacheWrite;
	const slot = Math.floor(t / SLOT_MS);
	const routeKey = JSON.stringify([route.providerId, route.model, route.accountType, route.serviceTier, slot, contextTokens, t]);
	const previous = key !== null && state.last?.key === key ? state.last : null;
	let routeTree = state.routeTree;
	if (previous) routeTree = routeData.updateRoute(routeTree, previous.routeKey, (row) => {
		if (!row || row.count <= 1) return null;
		const next = { ...row, count: row.count - 1 };
		for (const field of ["uncached", "output", "cacheRead", "cacheWrite", "reasoning"]) next[field] = Math.max(0, row[field] - previous[field]);
		return next;
	});
	routeTree = routeData.updateRoute(routeTree, routeKey, (row) => {
		const next = row ? { ...row, count: row.count + 1, time: Math.max(row.time, t) }
			: { ...route, slot, time: t, contextTokens, count: 1, uncached: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 };
		for (const field of ["uncached", "output", "cacheRead", "cacheWrite", "reasoning"]) next[field] += sample[field];
		return next;
	});
	return { ...state, current: route, routeTree, last: key === null ? null : { key, routeKey, ...sample }, slotStats, intervals, openStep, pendingCalls, lastTurn };
}

const routeViews = new WeakMap();
function routeProjectionView(state) {
	let cached = routeViews.get(state.routeTree);
	if (!cached || !Object.isFrozen(state.routeTree)) {
		const routes = routeData.routeRows(state).map((row) => Object.isFrozen(row) ? row : Object.freeze({ ...row }));
		cached = { routes: Object.freeze(routes), primary: routeData.primaryRoute(routes, null) };
		if (Object.isFrozen(state.routeTree)) routeViews.set(state.routeTree, cached);
	}
	const { routes } = cached;
	const primary = cached.primary || state.current;
	const hasTiming = objectRecord(state.slotStats) !== null || Array.isArray(state.intervals);
	const slotStats = hasTiming
		? Object.freeze(Object.values(state.slotStats || {}).map((row) => Object.freeze({ ...row })).sort((a, b) => a.slot - b.slot))
		: undefined;
	const intervals = hasTiming
		? Object.freeze((Array.isArray(state.intervals) ? state.intervals : []).map(([a, b]) => Object.freeze([a, Math.max(b, a + MIN_INTERVAL_MS)])))
		: undefined;
	const view = {
		origin: state.origin,
		parentSession: state.parentSession,
		seedLength: state.seedLength,
		inheritedEventCount: state.inheritedEventCount,
		current: Object.freeze({ providerId: primary.providerId, model: primary.model, accountType: primary.accountType, serviceTier: primary.serviceTier }),
		routes,
		...(slotStats !== undefined ? { slotStats } : {}),
		...(intervals !== undefined ? { intervals } : {})
	};
	routeProjectionSchema(view);
	Object.freeze(view);
	validatedRouteViews.add(view);
	return view;
}

// Only the projection units this plugin actually reads; passing this list to
// 0.3.0's getProjections / getProjectionsFromCache prevents DSH from lazily
// refolding dozens of unrelated host projections over every cold log. When the
// log events are already in hand (live or opened sessionData), routes are
// derived directly from the events so DSH does not need to refold `statsRoute`
// from seq 0 over CLI logs that were never checkpointed with this plugin.
const STATS_METADATA_PROJECTION_KEYS = Object.freeze([
	"sessionStats",
	"tokenUsage",
	"sessionListMetadata",
	"title"
]);
const STATS_PROJECTION_KEYS = Object.freeze([
	"statsRoute",
	...STATS_METADATA_PROJECTION_KEYS
]);
const PROJECTION_CACHE_AS_OF_SEQ = Symbol.for("dsh-stats.projectionCacheAsOfSeq");
const PROJECTION_CACHE_ZERO_CANDIDATE = Symbol.for("dsh-stats.projectionCacheZeroCandidate");

const STATS_ROUTE_PROJECTION = Object.freeze({
	key: "statsRoute",
	stateVersion: 4,
	schema: { parse: routeProjectionSchema },
	stateSchema: { parse: routeProjectionStateSchema },
	init: routeProjectionState,
	apply: routeProjectionApply,
	view: routeProjectionView,
	// Session summaries (DSH 0.2.2+ session list rows) carry only units without
	// `summary: false`. The route rows grow with every model call and only this
	// plugin's own reads need them, so keep them out of every list row.
	wire: { viewSchema: { parse: routeProjectionSchema }, view: routeProjectionView, summary: false }
});

function* deriveSessionInfoSteps(rawEvents, header = null, quality = {}, limits = null) {
	const events = [];
	let expandedCount = 0;
	let malformedRecords = 0;
	let work = 0;
	let firstHeader = null, seedMarker = null;
	if (limits && rawEvents?.length > limits.records) throw logLimitError("records", limits.records);
	for (const raw of Array.isArray(rawEvents) ? rawEvents : []) {
		if (++work % LOG_BATCH_SIZE === 0) yield;
		if (!objectRecord(raw)) {
			malformedRecords++;
			continue;
		}
		if (isPackedChunkType(raw.type)) {
			try {
				const { count } = validatePackedChunkRecord(raw, limits ? limits.events - expandedCount : Infinity, limits?.events);
				expandedCount += count;
				events.push(raw);
			} catch (error) {
				if (error.code === "SESSION_LOG_BUDGET_EXCEEDED") throw error;
				malformedRecords++;
			}
			continue;
		}
		if (limits && limits.events - expandedCount < 1) throw logLimitError("expanded events", limits.events);
		expandedCount++;
		events.push(raw);
		if (!firstHeader && raw.type === "session") firstHeader = raw;
		if (!seedMarker && raw.type === "session/end-seed" && raw.data?.inherited === true) seedMarker = raw;
	}
	header = header || firstHeader;
	// The end-seed marker itself is declared inherited (data.inherited === true),
	// so the inherited count is its sequence index plus one, not the index.
	const count = inheritedCount(header, quality.inheritedEventCount ?? (seedMarker ? seedMarker.seq + 1 : undefined));
	const unknownSeed = header?.isSeeded === true && quality.inheritedEventCount === undefined && !seedMarker && !Number.isSafeInteger(header.seedLength) && !Number.isSafeInteger(header.inheritedEventCount);
	const times = [];
	const activityTimes = [];
	let currentModel = null;
	let currentProvider = "unknown";
	let currentAccountType = "api";
	let currentServiceTier = "standard";
	let origin = firstString(header?.origin);
	let parentSession = firstString(header?.parentSession);
	let seedLength = Number.isSafeInteger(header?.seedLength) && header.seedLength >= 0 ? header.seedLength : null;
	let firstOwnSeq = count;
	const usageByStep = new Map();
	let lastUsage = null;
	const derived = emptyRaw();
	const slotStats = new Map();
	const addSlot = (time, field, value) => {
		if (!Number.isFinite(time) || !value) return;
		const slot = Math.floor(time / SLOT_MS);
		const row = slotStats.get(slot) || { slot, turns: 0, steps: 0, llmMs: 0, toolMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0 };
		row[field] += value;
		slotStats.set(slot, row);
	};
	let slotOperations = 0;
	const addInterval = function* (field, start, end) {
		if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return;
		const first = Math.floor(start / SLOT_MS), last = Math.floor((end - 1) / SLOT_MS);
		if (limits && (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || last - first + 1 > limits.slotOperations - slotOperations)) throw logLimitError("interval slots", limits.slotOperations);
		slotOperations += last - first + 1;
		for (let slot = first; slot <= last; slot++) {
			if (++work % LOG_BATCH_SIZE === 0) yield;
			const overlap = Math.min(end, (slot + 1) * SLOT_MS) - Math.max(start, slot * SLOT_MS);
			if (overlap > 0) addSlot(slot * SLOT_MS, field, overlap);
		}
	};
	let openStep = null;
	let lastTurn = null;
	const pendingCalls = new Map();
	let derivedEvents = 0;
	let lastSeq = -1;
	let expectedSeq = 0;
	let seqGap = false;
	for (const ev of events) {
		if (++work % LOG_BATCH_SIZE === 0) yield;
		if (ev && isPackedChunkType(ev.type)) {
			const data = ev.data;
			const members = ev.type === "tool-call-chunks" ? data.args : data.texts;
			const hasName = ev.type === "tool-call-chunks" && data.name !== undefined;
			const matchesOpenStep = !!(openStep && openStep.turn === data.turn && openStep.step === data.step);
			let time = ev.time0;
			for (let index = 0; index < members.length; index++) {
				if (index > 0) {
					time += data.dt[index - 1];
					if (++work % LOG_BATCH_SIZE === 0) yield;
				}
				const evSeq = ev.seq0 + index;
				if (evSeq !== expectedSeq) {
					if (!(evSeq === firstOwnSeq && expectedSeq < firstOwnSeq)) seqGap = true;
				}
				if (evSeq >= expectedSeq) expectedSeq = evSeq + 1;
				lastSeq = Math.max(lastSeq, evSeq);
				if (unknownSeed || evSeq < firstOwnSeq) continue;
				if (time < 0) { malformedRecords++; continue; }
				times.push(time);
				activityTimes.push(time);
				if (matchesOpenStep && openStep.firstTokenTime === null && (members[index] !== "" || hasName)) {
					openStep.firstTokenTime = time;
				}
			}
			continue;
		}
		const evSeq = ev?.seq;
		if (evSeq !== undefined && (!Number.isSafeInteger(evSeq) || evSeq < 0)) { malformedRecords++; continue; }
		if (Number.isSafeInteger(evSeq)) {
			if (evSeq !== expectedSeq) {
				// Fork logs may omit inherited seed rows in a compatibility fixture;
				// the first own row still establishes a valid post-seed boundary.
				if (!(evSeq === firstOwnSeq && expectedSeq < firstOwnSeq)) seqGap = true;
			}
			if (evSeq >= expectedSeq) expectedSeq = evSeq + 1;
			lastSeq = Math.max(lastSeq, evSeq);
		}
		if (unknownSeed || (evSeq !== undefined && evSeq < firstOwnSeq)) continue;
		const t = ev?.time;
		if (Object.prototype.hasOwnProperty.call(ev || {}, "time") && (!Number.isFinite(t) || t < 0)) { malformedRecords++; continue; }
		if (Number.isFinite(t)) {
			times.push(t);
			if (isActivityEvent(ev)) activityTimes.push(t);
		}
		if (!ev || typeof ev !== "object") continue;
		const usage = routeProjectionUsage(ev);
		const stepKey = Number.isSafeInteger(ev.data?.turn) && Number.isSafeInteger(ev.data?.step) ? ev.data.turn + ":" + ev.data.step : null;
		if (ev.type === "llm/retry-started" && lastUsage?.stepKey === stepKey) lastUsage = null;
		if (usage && Number.isFinite(t)) {
			if (stepKey === null) malformedRecords++;
			const source = ev.data?.message?.source;
			const route = routeProjectionRoute(source, { model: currentModel, providerId: currentProvider, accountType: currentAccountType, serviceTier: currentServiceTier });
			currentModel = route.model; currentProvider = route.providerId;
			currentAccountType = route.accountType; currentServiceTier = route.serviceTier;
			const key = stepKey !== null && lastUsage?.stepKey === stepKey ? lastUsage.key : usageByStep.size;
			usageByStep.set(key, { time: t, ...route,
				uncached: nonNegativeNumber(usage.inputTokens), output: nonNegativeNumber(usage.outputTokens),
				cacheRead: nonNegativeNumber(usage.cacheReadTokens), cacheWrite: nonNegativeNumber(usage.cacheWriteTokens), reasoning: nonNegativeNumber(usage.reasoningTokens) });
			lastUsage = stepKey === null ? null : { stepKey, key };
		}
		if (ev.type === "session") {
			if ((ev.origin != null && typeof ev.origin !== "string") || (ev.parentSession != null && typeof ev.parentSession !== "string")
				|| (ev.seedLength != null && (!Number.isSafeInteger(ev.seedLength) || ev.seedLength < 0))) malformedRecords++;
			origin = firstString(ev.origin, origin);
			parentSession = firstString(ev.parentSession, parentSession);
			seedLength = Number.isSafeInteger(ev.seedLength) && ev.seedLength >= 0 ? ev.seedLength : seedLength;
			firstOwnSeq = Math.max(firstOwnSeq, inheritedCount(ev));
		} else if (ev.type === "request/header") {
			const config = ev.data?.header?.config;
			if (config?.model) currentModel = config.model;
			const provider = firstString(config?.provider, config?.providerId, config?.provider_id, ev.data?.header?.provider);
			if (provider) currentProvider = provider;
			currentAccountType = accountTypeOf(config, currentAccountType);
			currentServiceTier = pricing.normalizeServiceTier(firstString(config?.serviceTier, config?.service_tier) || currentServiceTier);
		} else if (ev.type === "step/start") {
			openStep = Number.isFinite(t) ? { turn: ev.data?.turn, step: ev.data?.step, startTime: t, firstTokenTime: null } : null;
		} else if (ev.type === "assistant/chunk") {
			if (openStep && openStep.turn === ev.data?.turn && openStep.step === ev.data?.step && openStep.firstTokenTime === null && Number.isFinite(t) && isTokenDelta(ev.data?.chunk)) openStep.firstTokenTime = t;
		} else if (ev.type === "assistant/message" || ev.type === "assistant/attempt") {
			const u = usage;
			if (openStep && openStep.turn === ev.data?.turn && openStep.step === ev.data?.step && openStep.firstTokenTime === null) openStep.firstTokenTime = streamFirstTokenTime(ev.data?.stream);
			if (ev.type === "assistant/attempt") continue;
			if (openStep && openStep.turn === ev.data?.turn && openStep.step === ev.data?.step && Number.isFinite(t)) {
				const llm = Math.max(0, t - openStep.startTime); derived.llmMs += llm; yield* addInterval("llmMs", openStep.startTime, t);
				if (openStep.firstTokenTime !== null) {
					const ttft = Math.max(0, openStep.firstTokenTime - openStep.startTime); derived.ttftMs += ttft; derived.ttftSteps++; addSlot(openStep.firstTokenTime, "ttftMs", ttft); addSlot(openStep.firstTokenTime, "ttftSteps", 1);
					const out = Number.isFinite(u?.outputTokens) && u.outputTokens >= 0 ? u.outputTokens : null;
					if (out !== null) { const decode = Math.max(0, t - openStep.firstTokenTime); derived.decodeMs += decode; derived.decodeTokens += out; yield* addInterval("decodeMs", openStep.firstTokenTime, t); addSlot(t, "decodeTokens", out); }
				}
				derivedEvents++; openStep = null;
			}
		} else if (ev.type === "tool/call") {
			const callId = ev.data?.callId;
			if (typeof callId === "string" && Number.isFinite(t)) pendingCalls.set(callId, t);
		} else if (ev.type === "tool/result") {
			const callId = ev.data?.message?.source?.callId;
			if (typeof callId === "string" && pendingCalls.has(callId) && Number.isFinite(t)) { const start = pendingCalls.get(callId); const tool = Math.max(0, t - start); derived.toolMs += tool; yield* addInterval("toolMs", start, t); pendingCalls.delete(callId); derivedEvents++; }
		} else if (ev.type === "step/end") {
			derived.steps++; addSlot(t, "steps", 1); derivedEvents++;
			if (lastTurn !== ev.data?.turn) { derived.turns++; addSlot(t, "turns", 1); lastTurn = ev.data?.turn; }
			openStep = null;
		} else if (ev.type === "turn/end") pendingCalls.clear();
	}
	times.sort((a, b) => a - b);
	activityTimes.sort((a, b) => a - b);
	const modelTokens = new Map();
	for (const u of usageByStep.values()) {
		if (++work % LOG_BATCH_SIZE === 0) yield;
		const identity = rawIdentity(u.providerId, u.model, u.accountType, u.time);
		const key = identityKey(identity);
		const row = modelTokens.get(key) || { identity, weight: 0 };
		row.weight += (u.cacheRead || 0) + (u.cacheWrite || 0) + (u.output || 0) + (u.uncached || 0);
		modelTokens.set(key, row);
	}
	let primary = null, modelWeight = -1;
	for (const row of modelTokens.values()) {
		if (++work % LOG_BATCH_SIZE === 0) yield;
		if (row.weight > modelWeight) { modelWeight = row.weight; primary = row.identity; }
	}
	if (primary === null) primary = rawIdentity(currentProvider, currentModel, currentAccountType, times[times.length - 1]);
	return {
		times, activityTimes, lastTime: times.length ? times[times.length - 1] : null,
		model: primary.modelRaw === "(unknown)" ? null : primary.modelRaw,
		providerId: primary.providerId, accountType: primary.accountType,
		usages: [...usageByStep.values()], origin, parentSession, seedLength, inheritedEventCount: count,
		stats: derivedEvents ? derived : null, slotStats: [...slotStats.values()].sort((a, b) => a.slot - b.slot),
		partial: Boolean(quality.partial) || malformedRecords > 0 || events.length === 0 && !header || seqGap || unknownSeed || (header?.version !== undefined && ![0, 1, 2, 3, 4].includes(header.version)), stale: Boolean(quality.stale), missing: false, unavailable: false,
		malformedRecords, lastSeq, seqGap, unknownSeed, formatVersion: header?.version, futureVersion: header?.version !== undefined && ![0, 1, 2, 3, 4].includes(header.version),
		header: header || null
	};
}

function deriveSessionInfoFromEvents(rawEvents, header = null, quality = {}) {
	const steps = deriveSessionInfoSteps(rawEvents, header, quality);
	let step;
	while (!(step = steps.next()).done) { /* Official in-memory callers stay synchronous. */ }
	return step.value;
}

async function deriveSessionInfoAsync(rawEvents, header = null, quality = {}, limits = LEGACY_LOG_LIMITS) {
	const steps = deriveSessionInfoSteps(rawEvents, header, quality, limits);
	let step;
	while (!(step = steps.next()).done) await yieldToHost();
	return step.value;
}

// Every aggregate visits every session in the same order. A plain LRU smaller
// than that walk evicts each entry just before the next walk reaches it, so
// one session over the cap drops the hit rate to zero. Instead, only evict
// rows the previous walk did not touch (removed or archived sessions) and
// refuse a new row when the rest of the budget is in use: a working set over
// the budget keeps a stable cached subset and degrades gracefully.
function createScanCache(limits) {
	return { entries: new Map(), bytes: 0, generation: 0, limits };
}
function beginCacheScan(cache) {
	cache.generation += 1;
}
function touchCacheEntry(cache, key) {
	const entry = cache.entries.get(key);
	if (entry) entry.seenAt = cache.generation;
	return entry;
}
function forgetCacheEntry(cache, key) {
	const old = cache.entries.get(key);
	if (old) cache.bytes -= old.bytes;
	cache.entries.delete(key);
}
function admitCacheEntry(cache, key, entry) {
	forgetCacheEntry(cache, key);
	const { entries: maxEntries, bytes: maxBytes } = cache.limits;
	if (entry.bytes > maxBytes) return false;
	const over = () => cache.entries.size + 1 > maxEntries || cache.bytes + entry.bytes > maxBytes;
	if (over()) {
		for (const [oldKey, old] of cache.entries) {
			if (old.seenAt >= cache.generation - 1) continue;
			forgetCacheEntry(cache, oldKey);
			if (!over()) break;
		}
		if (over()) return false;
	}
	entry.seenAt = cache.generation;
	cache.entries.set(key, entry);
	cache.bytes += entry.bytes;
	return true;
}

// Cache normalized statistics, never raw conversation bodies. A persistence
// revision must be observed before and after the read; live/unversioned sources
// always use their authoritative services. Weak ownership follows StatsService.
// Tests may lower the limits to exercise eviction without huge fixtures.
const OFFICIAL_READ_LIMITS = { entries: 8192, bytes: 96 * 1024 * 1024 };
const officialReadCaches = new WeakMap();
function officialReadCache(owner) {
	let cache = officialReadCaches.get(owner);
	if (!cache) { cache = createScanCache(OFFICIAL_READ_LIMITS); officialReadCaches.set(owner, cache); }
	return cache;
}
function forgetOfficialRead(cache, id) {
	forgetCacheEntry(cache, id);
}
function rememberOfficialRead(cache, id, entry) {
	return admitCacheEntry(cache, id, entry);
}
function touchOfficialRead(cache, id) {
	touchCacheEntry(cache, id);
}
async function officialReadRevision(ctx, id, warnings) {
	const sessions = contextService(ctx, "sessions");
	if (sessions?.get?.(id)) return null;
	// A query-only service can prefer live logs invisible to this context.
	if (contextService(ctx, "sessionQuery") && typeof sessions?.get !== "function") return null;
	const persistence = contextService(ctx, "sessionPersistence");
	if (typeof persistence?.stat !== "function") return null;
	try {
		const observed = await persistence.stat(id);
		if (typeof observed?.revision !== "string" || !observed.revision || !objectRecord(observed.header)) return null;
		return JSON.stringify([observed.revision, observed.header]);
	} catch (error) {
		warnings.push({ code: "OFFICIAL_REVISION_FAILED", sessionId: id, message: error?.message || String(error) });
		return null;
	}
}

async function officialSessionSource(ctx, sessionId) {
	const normalize = (loaded, source, liveSession) => {
		if (!loaded || !Array.isArray(loaded.events)) return null;
		const header = loaded.header || loaded.meta || loaded.session;
		return { header, inheritedEventCount: inheritedCount(header, loaded.inheritedEventCount), events: loaded.events, source, liveSession };
	};
	const live = contextService(ctx, "sessions")?.get?.(sessionId);
	if (live) {
		// 0.2.3 deprecates the synchronous `snapshotEvents` in favour of the
		// awaitable `readEvents`, which captures the same range at call start.
		const events = typeof live.readEvents === "function" ? await live.readEvents()
			: typeof live.snapshotEvents === "function" ? live.snapshotEvents()
				// Older hosts expose the live log itself; copy it so later appends
				// cannot reach a derivation that yields between batches.
				: Array.isArray(live.events) ? live.events.slice() : live.events;
		if (Array.isArray(events)) return normalize({ header: live.header, inheritedEventCount: live.inheritedEventCount, events }, "live", live);
	}
	// 0.3.0 keeps projection state on session data. One read open yields the
	// balanced stored log, and getProjections an exact cut at its end, so the
	// projection values need no second read of the log.
	const sessionData = contextService(ctx, "sessionData");
	if (typeof contextService(ctx, "sessionProjections")?.getProjections === "function" && typeof sessionData?.open === "function") {
		const data = await sessionData.open(sessionId, { mode: "read" });
		try {
			const events = typeof data?.readEvents === "function" ? await data.readEvents() : null;
			const result = normalize({ header: data?.header, inheritedEventCount: data?.inheritedEventCount, events }, "sessionData");
			if (result) return { ...result, sessionData: data };
		} finally {
			if (typeof data?.close === "function") await data.close();
		}
	}
	const query = contextService(ctx, "sessionQuery");
	if (typeof query?.readSession === "function") {
		const result = normalize(await query.readSession(sessionId), "sessionQuery");
		if (result) return result;
	}
	const persistence = contextService(ctx, "sessionPersistence");
	for (const method of ["inspect", "load"]) if (typeof persistence?.[method] === "function") {
		const result = normalize(await persistence[method](sessionId), "sessionPersistence");
		if (result) return result;
	}
	if (typeof persistence?.open === "function") {
		const handle = await persistence.open(sessionId, "read");
		try {
			const loaded = await handle.read();
			return normalize({ ...loaded, header: handle.header, inheritedEventCount: handle.inheritedEventCount }, "sessionPersistence");
		} finally { await handle.close(); }
	}
	return null;
}

// One 0.3.0 projection cut over the data a cold source was read from. A unit
// whose transition threw reports only the prefix it accepted; drop it so the
// plugin's own derivation of the whole log answers for it instead.
function projectionCutValues(cut, source, warnings, sessionId) {
	const values = objectRecord(cut?.values);
	if (!values) return null;
	const logEnd = Array.isArray(source?.events) ? source.events.length - 1 : undefined;
	if (logEnd !== undefined && cut.asOfSeq !== undefined && cut.asOfSeq !== logEnd) {
		warnings.push({ code: "OFFICIAL_PROJECTION_WATERMARK_MISMATCH", sessionId, message: `official projection cut at seq ${String(cut.asOfSeq)} did not match the log end ${logEnd}` });
		return null;
	}
	const kept = {};
	for (const [key, value] of Object.entries(values)) {
		if (cut.meta?.[key]?.error === true) {
			warnings.push({ code: "OFFICIAL_PROJECTION_UNIT_STOPPED", sessionId, message: `official projection ${key} stopped before the log end and was ignored` });
			continue;
		}
		kept[key] = value;
	}
	return kept;
}

async function officialProjectionValues(ctx, source, entry, warnings, sessionId, domainVersion, options = null) {
	const projections = contextService(ctx, "sessionProjections");
	const projectionCache = contextService(ctx, "sessionProjectionCache");
	try {
		// Live sessions already have an authoritative in-memory projection cut;
		// never turn that read into a cold persistence round trip.
		// 0.3.0 renames `snapshot` to `getProjections` and keeps the old name as
		// a deprecated alias.
		const readCut = typeof projections?.getProjections === "function" ? projections.getProjections
			: typeof projections?.snapshot === "function" ? projections.snapshot : null;
		if (source?.source === "live" && source.liveSession && readCut) {
			return readCut.call(projections, source.liveSession, STATS_METADATA_PROJECTION_KEYS)?.values || null;
		}
		if (source?.sessionData && typeof projections?.getProjections === "function") {
			return projectionCutValues(projections.getProjections(source.sessionData, STATS_METADATA_PROJECTION_KEYS), source, warnings, sessionId);
		}
		// 0.3.0 zero-I/O cache read: serve already-checkpointed cold sessions
		// directly from the in-memory projection cache without opening or
		// decompressing their event logs. Only accept an unseeded cut that
		// carries a healthy, up-to-date statsRoute row: DSH's official
		// sessionStats folds inherited fork prefixes without excluding them
		// (unseeded subagents have `isSeeded: false` and 0 inherited events so
		// they are safe), and CLI sessions run without this plugin lack
		// statsRoute, so both fall through to sessionData.open once and are
		// then cached by revision.
		if (!source && typeof projections?.getProjectionsFromCache === "function") {
			const header = objectRecord(options?.header);
			const headerSeeded = (Number.isSafeInteger(header?.seedLength) && header.seedLength > 0)
				|| (Number.isSafeInteger(header?.inheritedEventCount) && header.inheritedEventCount > 0);
			if (header && typeof header.id === "string" && Number.isSafeInteger(header.version) && Number.isFinite(header.createdAt) && header.isSeeded === false && !headerSeeded) {
				const cut = projections.getProjectionsFromCache(header, STATS_PROJECTION_KEYS);
				const values = objectRecord(cut?.values);
				const meta = objectRecord(cut?.meta);
				const route = objectRecord(values?.statsRoute);
				const routeSeeded = (Number.isSafeInteger(route?.inheritedEventCount) && route.inheritedEventCount > 0)
					|| (Number.isSafeInteger(route?.seedLength) && route.seedLength > 0);
				const routeSeq = meta?.statsRoute?.seq;
				const routeStopped = meta?.statsRoute?.error === true;
				const routeBehind = Number.isSafeInteger(routeSeq) && ["tokenUsage", "sessionStats"].some((key) => {
					const otherSeq = meta?.[key]?.seq;
					return Number.isSafeInteger(otherSeq) && otherSeq > routeSeq;
				});
				const staleExternalWrite = options?.skipCacheSeq !== undefined && cut?.asOfSeq === options.skipCacheSeq;
				const zeroUsageCandidate = !route && values && !staleExternalWrite && (() => {
					if (meta?.tokenUsage?.error === true || meta?.sessionStats?.error === true) return false;
					const usage = normalizeProjectionUsage(values.tokenUsage);
					const stats = objectRecord(values.sessionStats);
					if (!usage || !stats) return false;
					const totalTokens = usage.uncached + usage.output + usage.cacheRead + usage.cacheWrite;
					return totalTokens === 0
						&& nonNegativeNumber(stats.turns) === 0
						&& nonNegativeNumber(stats.steps) === 0
						&& nonNegativeNumber(stats.llmMs) === 0
						&& nonNegativeNumber(stats.toolMs) === 0;
				})();
				if (values && ((route && !routeSeeded && !routeStopped && !routeBehind && !staleExternalWrite) || zeroUsageCandidate)) {
					const lifecycleMismatch = route ? projectionLifecycleMismatch(route, entry?.identity, header) : null;
					if (lifecycleMismatch) {
						warnings.push({ code: "SESSION_CACHE_LIFECYCLE_MISMATCH", sessionId, message: `official projection snapshot ${lifecycleMismatch} did not match the session lifecycle` });
					} else {
						const kept = {};
						for (const [key, value] of Object.entries(values)) {
							if (meta?.[key]?.error === true) continue;
							kept[key] = value;
						}
						if (cut?.asOfSeq !== undefined) Object.defineProperty(kept, PROJECTION_CACHE_AS_OF_SEQ, { value: cut.asOfSeq, enumerable: false });
						const fastWatermark = projectionRecordWatermark(projectionCache, header);
						Object.defineProperty(kept, PROJECTION_CACHE_WATERMARK, { value: fastWatermark ?? cutSignatureFromCut(cut), enumerable: false });
						if (zeroUsageCandidate) Object.defineProperty(kept, PROJECTION_CACHE_ZERO_CANDIDATE, { value: true, enumerable: false });
						return kept;
					}
				}
			}
		}
		// The shipped projection-cache service owns the cache identity, version,
		// watermark and stale-log recovery rules. Prefer its cold-read ladder when
		// available; the explicit restore path below is retained for rc6/partial
		// hosts that expose the registry but not the cache service.
		// `coldSnapshot(id, signal)` (arity 2, rc6) and
		// `coldSnapshot(header, inheritedCount, events)` (arity 3, newer hosts)
		// are not interchangeable. Only the arity-3 form needs the observation;
		// the arity-2 form must receive the session id, never a header object.
		const coldSnapshotNeedsSource = projectionCache?.coldSnapshot?.length >= 3;
		if (projectionCache && typeof projectionCache.coldSnapshot === "function" && (!coldSnapshotNeedsSource || source)) {
			try {
				const snapshot = coldSnapshotNeedsSource
					? await projectionCache.coldSnapshot(source.header, source.inheritedEventCount, source.events)
					: await projectionCache.coldSnapshot(sessionId);
				const snapshotSeq = snapshot?.asOfSeq;
				const snapshotDomain = snapshot?.domain ?? snapshot?.unit;
				const snapshotVersion = snapshot?.version;
				const snapshotIdentity = objectRecord(snapshot?.identity);
				const expectedIdentity = objectRecord(entry?.identity) || objectRecord(source?.header);
				const lifecycleMismatch = projectionLifecycleMismatch(snapshot?.values?.statsRoute, entry?.identity, source?.header);
				const identityMismatch = snapshotIdentity && expectedIdentity &&
					(snapshotIdentity.id !== undefined && expectedIdentity.id !== undefined && snapshotIdentity.id !== expectedIdentity.id
						|| snapshotIdentity.createdAt !== undefined && expectedIdentity.createdAt !== undefined && snapshotIdentity.createdAt !== expectedIdentity.createdAt
						|| snapshotIdentity.cwd !== undefined && expectedIdentity.cwd !== undefined && snapshotIdentity.cwd !== expectedIdentity.cwd);
				if (snapshotDomain !== undefined && snapshotDomain !== "session_projcache") {
					warnings.push({ code: "SESSION_CACHE_DOMAIN_MISMATCH", sessionId, message: "official projection snapshot belonged to a different domain" });
				} else if (identityMismatch) {
					warnings.push({ code: "SESSION_CACHE_IDENTITY_MISMATCH", sessionId, message: "official projection snapshot identity did not match the requested lifecycle" });
				} else if (lifecycleMismatch) {
					warnings.push({ code: "SESSION_CACHE_LIFECYCLE_MISMATCH", sessionId, message: `official projection snapshot ${lifecycleMismatch} did not match the session lifecycle` });
				} else if (snapshotVersion !== undefined && !isSupportedProjectionDomainVersion(snapshotVersion)) {
					warnings.push({ code: "SESSION_CACHE_DOMAIN_VERSION_UNSUPPORTED", sessionId, message: `official projection snapshot version ${String(snapshotVersion)} is not supported` });
				} else if (snapshotSeq !== undefined && (!Number.isSafeInteger(snapshotSeq) || snapshotSeq < -1)) {
					warnings.push({ code: "SESSION_CACHE_WATERMARK_INVALID", sessionId, message: "official projection snapshot watermark was invalid" });
				} else if (snapshot?.values && typeof snapshot.values === "object" && !Array.isArray(snapshot.values)) {
					warnings.push({ code: "OFFICIAL_PROJECTION_CACHE_USED", sessionId, message: "projection values loaded through sessionProjectionCache coldSnapshot" });
					return snapshot.values;
				}
			} catch (error) {
				const message = error?.message || String(error);
				warnings.push({ code: isLegacyDescriptorError(error) ? "OFFICIAL_LEGACY_DESCRIPTOR" : "OFFICIAL_PROJECTION_CACHE_FAILED", sessionId, message });
			}
		}
		if (!projections) return null;
		const persistence = contextService(ctx, "sessionPersistence");
		if (persistence && typeof persistence.readFrom === "function" && typeof projections.restore === "function" && typeof projections.restoreFloor === "function") {
			const checkpoint = projectionCheckpoint(entry, sessionId, source?.header, warnings, domainVersion);
			const floor = projections.restoreFloor(checkpoint);
			if (floor !== undefined) {
				let suffix;
				try { suffix = await persistence.readFrom(sessionId, floor); }
				catch (error) {
					warnings.push({ code: "OFFICIAL_PROJECTION_FAILED", sessionId, message: error?.message || String(error) });
				}
				if (suffix && Array.isArray(suffix.events)) {
					const header = source?.header || suffix.header || suffix.meta || suffix.session || entry?.identity;
					const restored = projections.restore(checkpoint, suffix.events, floor, header, inheritedCount(header, suffix.inheritedEventCount ?? source?.inheritedEventCount));
					return restored?.snapshot?.values || null;
				}
			}
		}
		if (typeof projections.restore === "function" && source?.events) {
			const checkpoint = projectionCheckpoint(entry, sessionId, source.header, warnings, domainVersion);
			const restored = projections.restore(checkpoint, source.events, 0, source.header, source.inheritedEventCount);
			return restored?.snapshot?.values || null;
		}
	} catch (error) {
		warnings.push({ code: "OFFICIAL_PROJECTION_FAILED", sessionId, message: error?.message || String(error) });
	}
	return null;
}

const BEIJING_OFFSET_MS = 8 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

function spansMultipleBeijingDays(times) {
	if (!Array.isArray(times) || times.length < 2) return false;
	let firstDay = null;
	for (const ts of times) {
		if (!Number.isFinite(ts) || ts < 0) continue;
		const day = Math.floor((ts + BEIJING_OFFSET_MS) / DAY_MS);
		if (firstDay === null) firstDay = day;
		else if (day !== firstDay) return true;
	}
	return false;
}

const PROJECTION_CACHE_WATERMARK = Symbol.for("dsh-stats.projectionCacheWatermark");

// True O(1) zero-decode watermark over DSH's in-memory sessionProjectionCache
// checkpoint rows (reads only {ver, seq} per projection key without triggering
// schema validation, view reconstruction or route traversal).
function projectionRecordWatermark(projectionCache, header) {
	if (typeof projectionCache?.recordFor !== "function") return null;
	const h = objectRecord(header);
	if (!h || typeof h.id !== "string" || !Number.isFinite(h.createdAt)) return null;
	let record;
	try {
		// DSH 0.3+ matches the full checkpoint identity; older hosts read only
		// createdAt and cwd. A header does not carry a fork's inherited cut, so a
		// seeded session simply misses here.
		record = projectionCache.recordFor(h.id, {
			formatVersion: h.version,
			createdAt: h.createdAt,
			...(h.cwd !== undefined ? { cwd: h.cwd } : {}),
			isSeeded: h.isSeeded === true,
			inheritedEventCount: Number.isSafeInteger(h.inheritedEventCount) ? h.inheritedEventCount : 0
		});
	} catch {
		return null;
	}
	// A miss says nothing about the rows, so it must not become a signature.
	if (!record || !objectRecord(record.rows)) return null;
	const parts = ["R"];
	for (const key of STATS_PROJECTION_KEYS) {
		const row = objectRecord(record.rows[key]);
		parts.push(row ? `${row.ver ?? ""}:${row.seq ?? ""}` : "-");
	}
	return parts.join("|");
}

function cutSignatureFromCut(cut) {
	if (!cut || typeof cut !== "object") return "C:none";
	const values = objectRecord(cut.values);
	const meta = objectRecord(cut.meta);
	const metaParts = STATS_PROJECTION_KEYS.map((key) => {
		const m = objectRecord(meta?.[key]);
		return m ? `${m.seq ?? ""}/${m.stateVersion ?? ""}/${m.registered === false ? 0 : 1}/${m.error ? 1 : 0}` : "-";
	});
	const usage = normalizeProjectionUsage(values?.tokenUsage);
	const usagePart = usage ? `${usage.uncached},${usage.output},${usage.cacheRead},${usage.cacheWrite}` : "-";
	const stats = objectRecord(values?.sessionStats);
	const statsPart = stats
		? `${nonNegativeNumber(stats.turns)},${nonNegativeNumber(stats.steps)},${nonNegativeNumber(stats.llmMs)},${nonNegativeNumber(stats.toolMs)},${nonNegativeNumber(stats.ttftMs)},${nonNegativeNumber(stats.decodeMs)},${nonNegativeNumber(stats.decodeTokens)}`
		: "-";
	const listMeta = objectRecord(values?.sessionListMetadata);
	const metaValPart = JSON.stringify([
		values?.title ?? null,
		listMeta?.lastPromptAt ?? null,
		listMeta?.blank ?? null,
		listMeta?.archived ?? null,
		listMeta?.model ?? null,
		listMeta?.providerId ?? null
	]);
	const route = objectRecord(values?.statsRoute);
	let routeDigest = "-";
	if (route) {
		const hash = createHash("sha1");
		hash.update(JSON.stringify(route.current || null));
		const routes = Array.isArray(route.routes) ? route.routes : [];
		hash.update(`|${routes.length}|${Array.isArray(route.intervals) ? route.intervals.length : -1}|${Array.isArray(route.slotStats) ? route.slotStats.length : -1}`);
		for (const r of routes) {
			if (!r || typeof r !== "object") continue;
			hash.update(`|${r.providerId ?? ""},${r.model ?? ""},${r.accountType ?? ""},${r.serviceTier ?? ""},${r.slot ?? ""},${r.count ?? 1},${nonNegativeNumber(r.uncached)},${nonNegativeNumber(r.output)},${nonNegativeNumber(r.cacheRead)},${nonNegativeNumber(r.cacheWrite)},${nonNegativeNumber(r.reasoning)}`);
		}
		routeDigest = hash.digest("hex").slice(0, 16);
	}
	return `C:${cut.asOfSeq ?? ""}|${metaParts.join(";")}|${usagePart}|${statsPart}|${routeDigest}|${metaValPart}`;
}

// Prefer the O(1) zero-decode recordFor watermark whenever DSH exposes
// sessionProjectionCache.recordFor; fall back to full cutSignatureFromCut only
// on hosts/tests that expose getProjectionsFromCache without recordFor.
function projectionCacheCutSignature(projections, header, projectionCache = null) {
	const fast = projectionRecordWatermark(projectionCache, header);
	if (fast !== null) return fast;
	if (typeof projections?.getProjectionsFromCache !== "function") {
		// Hosts with only the cold ladder replay the log to its end, so the log
		// revision already covers a session that has no matching record.
		return typeof projectionCache?.recordFor === "function" ? "R:none" : null;
	}
	const h = objectRecord(header);
	if (!h || typeof h.id !== "string" || !Number.isSafeInteger(h.version) || !Number.isFinite(h.createdAt) || h.isSeeded !== false) return null;
	const headerSeeded = (Number.isSafeInteger(h.seedLength) && h.seedLength > 0)
		|| (Number.isSafeInteger(h.inheritedEventCount) && h.inheritedEventCount > 0);
	if (headerSeeded) return null;
	let cut;
	try {
		cut = projections.getProjectionsFromCache(h, STATS_PROJECTION_KEYS);
	} catch {
		return null;
	}
	return cutSignatureFromCut(cut);
}

// A cold projection snapshot can be sufficient for an archived/missing log.
// Keep that path explicit so the host never has to synchronously scan files
// merely to recover token totals from the official cache service.
function infoFromProjectionValues(values, entry, warnings = null, sessionId = null) {
	const metadata = objectRecord(values?.sessionListMetadata) || objectRecord(entry?.rows?.sessionListMetadata?.val) || {};
	const identity = objectRecord(entry?.identity) || {};
	const createdAt = Number.isFinite(identity.createdAt) && identity.createdAt >= 0 ? identity.createdAt : null;
	const lastPromptAt = Number.isFinite(metadata.lastPromptAt) && metadata.lastPromptAt >= 0 ? metadata.lastPromptAt : null;
	const routeProjection = objectRecord(values?.statsRoute);
	// A malformed route projection must never fail the whole aggregate: keep the
	// session metadata and token totals, drop only the model attribution.
	let routeRows = [];
	if (routeProjection) {
		try {
			routeRows = projectionRouteRows(routeProjection);
		} catch (error) {
			if (warnings) warnings.push({
				code: "SESSION_CACHE_ROUTE_INVALID",
				...(sessionId ? { sessionId } : {}),
				message: error?.message || String(error)
			});
		}
	}
	const routeTimes = routeRows.map((row) => row.time).filter((value) => Number.isFinite(value) && value >= 0);
	const uniqueSortedTimes = (items) => {
		const uniq = new Set();
		for (const value of items) if (value !== null) uniq.add(value);
		return Array.from(uniq).sort((a, b) => a - b);
	};
	const times = uniqueSortedTimes([createdAt, lastPromptAt, ...routeTimes]);
	const activityTimes = uniqueSortedTimes([lastPromptAt, ...routeTimes]);
	const usages = routeRows.map((row) => ({
		time: row.time,
		model: row.model,
		providerId: firstString(row.providerId) || "unknown",
		accountType: accountTypeOf(row, "api"),
		serviceTier: pricing.normalizeServiceTier(row.serviceTier),
		contextTokens: Number.isFinite(row.contextTokens) ? row.contextTokens : undefined,
		count: Number.isSafeInteger(row.count) && row.count > 0 ? row.count : 1,
		pricingIncomplete: !Number.isFinite(row.contextTokens) || !Number.isSafeInteger(row.count) || row.count > 1,
		uncached: nonNegativeNumber(row.uncached),
		output: nonNegativeNumber(row.output),
		cacheRead: nonNegativeNumber(row.cacheRead),
		cacheWrite: nonNegativeNumber(row.cacheWrite),
		reasoning: nonNegativeNumber(row.reasoning)
	}));
	// `current` in a persisted state is the most recently observed route, not
	// necessarily the route carrying the most tokens. Derive the primary
	// identity from all buckets so multi-model cold sessions remain billable and
	// are displayed under the same model as the event-based path.
	const routeSlotStats = Array.isArray(routeProjection?.slotStats)
		? routeProjection.slotStats.map((row) => ({ ...row })).sort((a, b) => a.slot - b.slot)
		: null;
	const routeIntervals = Array.isArray(routeProjection?.intervals)
		? routeProjection.intervals.map(([a, b]) => [a, b])
		: null;
	const hasExactTiming = routeSlotStats !== null && routeIntervals !== null;
	const current = routeData.primaryRoute(usages, objectRecord(routeProjection?.current) || {});
	return {
		times, activityTimes,
		lastTime: times.length ? times.at(-1) : null,
		model: firstString(current.model, metadata.model, identity.model),
		providerId: firstString(current.providerId, metadata.providerId, identity.providerId) || "unknown",
		accountType: firstString(current.accountType, metadata.accountType, identity.accountType) || "api",
		usages,
		origin: firstString(routeProjection?.origin, metadata.origin, identity.origin),
		parentSession: firstString(routeProjection?.parentSession, metadata.parentSession, identity.parentSession),
		seedLength: Number.isSafeInteger(routeProjection?.seedLength) && routeProjection.seedLength >= 0 ? routeProjection.seedLength : Number.isSafeInteger(metadata.seedLength) && metadata.seedLength >= 0 ? metadata.seedLength : null,
		stats: objectRecord(values?.sessionStats),
		slotStats: routeSlotStats || [],
		...(hasExactTiming ? { precomputedIntervals: routeIntervals, precomputedSlots: slotDurationsFromIntervals(routeIntervals), hasExactTiming: true } : {}),
		partial: true,
		cacheOnly: true,
		stale: false,
		missing: false,
		unavailable: false,
		seqGap: false,
		futureVersion: false,
		lastSeq: -1
	};
}

function isTokenDelta(chunk) {
	if (!chunk || typeof chunk !== "object") return false;
	if (chunk.type === "text-delta" || chunk.type === "reasoning-delta") return typeof chunk.text === "string" && chunk.text !== "";
	return chunk.type === "tool-call-delta" && (typeof chunk.argumentsDelta === "string" && chunk.argumentsDelta !== "" || chunk.name !== undefined);
}

function streamFirstTokenTime(stream) {
	for (const record of Array.isArray(stream) ? stream : []) {
		if (record?.type === "chunk") {
			if (Number.isFinite(record.time) && isTokenDelta(record.chunk)) return record.time;
		} else if (["text-chunks", "reasoning-chunks", "tool-call-chunks"].includes(record?.type)) {
			let time = record.time0;
			const fragments = record.type === "tool-call-chunks" ? record.args : record.texts;
			for (let i = 0; i < (Array.isArray(fragments) ? fragments.length : 0); i++) {
				if (i > 0) time += record.dt?.[i - 1];
				if (Number.isFinite(time) && (fragments[i] !== "" || record.name !== undefined)) return time;
			}
		}
	}
	return null;
}

// 解码一个会话：返回时间戳、模型、按 (turn,step) 去重的 usage 样本和逐槽统计。
// seedLength fork 边界：fork 子代理日志前 N 条是父继承上下文，seq < seedLength 的事件丢弃。
// 读取使用 stat/read/stat 稳定快照，并只消费完整 zstd frame；活跃尾部会标记 partial。
// Bound retained arrays by an estimated byte size rather than array counts:
// timestamps (8 B), usage samples (200 B) and slot rows (200 B) have very
// different costs. Keep the budget larger than a typical working set; the
// scan-aware policy above handles a working set that is still larger.
// Tests may lower the limits to exercise eviction without huge fixtures.
const SESSION_CACHE_LIMITS = { entries: 4096, bytes: 32 * 1024 * 1024 };
const sessionInfoCache = createScanCache(SESSION_CACHE_LIMITS); // filePath -> { mtimeMs, ctimeMs, size, ino, info }
function sessionInfoBytes(info) {
	return 256 + (info.times?.length || 0) * 8 + (info.activityTimes?.length || 0) * 8 + (info.usages?.length || 0) * 200 + (info.slotStats?.length || 0) * 200 + (info.header ? 512 : 0);
}
function forgetSessionInfo(file) {
	forgetCacheEntry(sessionInfoCache, file);
}
// Called once at the start of each aggregate walk (not for price previews,
// which overlap a regular walk and would age its rows twice).
function beginSessionScans(officialCache) {
	beginCacheScan(sessionInfoCache);
	if (officialCache) beginCacheScan(officialCache);
}
async function sessionInfo(home, sessionId) {
	const file = findSessionFile(home, sessionId);
	if (!file) return { times: [], lastTime: null, model: null, providerId: "unknown", accountType: "api", usages: [], origin: null, parentSession: null, seedLength: null, stats: null, slotStats: [], partial: false, stale: false, missing: true, seqGap: false, futureVersion: false, header: null };
	const cached = sessionInfoCache.entries.get(file);
	let snapshot;
	try {
		const observed = await stat(file);
		if (cached?.stable && ["mtimeMs", "ctimeMs", "size", "ino"].every((key) => cached[key] === observed[key])) {
			// Another asynchronous read may have evicted or replaced this entry
			// while stat was pending. Do not resurrect it outside the budget.
			if (sessionInfoCache.entries.get(file) === cached) touchCacheEntry(sessionInfoCache, file);
			return cached.info;
		}
		snapshot = await readStable(file);
	} catch (error) {
		if (error.code === "SESSION_LOG_BUDGET_EXCEEDED") { forgetSessionInfo(file); throw error; }
		if (cached) return { ...cached.info, stale: true, readError: error.message };
		throw error;
	}
	const { mtimeMs, ctimeMs, size, ino } = snapshot;
	let info;
	try {
		const decoded = await readSessionRecords(file, snapshot);
		info = await deriveSessionInfoAsync(decoded.records, null, { partial: decoded.truncated || !snapshot.stable });
	} catch (error) {
		// A file that grew over budget must not keep serving its smaller cached
		// statistics: the next aggregate already has to degrade this session.
		if (error.code === "SESSION_LOG_BUDGET_EXCEEDED") forgetSessionInfo(file);
		throw error;
	}
	admitCacheEntry(sessionInfoCache, file, { mtimeMs, ctimeMs, size, ino, stable: snapshot.stable, info, bytes: sessionInfoBytes(info) });
	return info;
}

export { OFFICIAL_READ_LIMITS, PROJECTION_CACHE_ZERO_CANDIDATE, SESSION_CACHE_LIMITS, STATS_METADATA_PROJECTION_KEYS, STATS_PROJECTION_KEYS, STATS_ROUTE_PROJECTION, beginSessionScans, contextService, deriveSessionInfoAsync, deriveSessionInfoFromEvents, forgetOfficialRead, infoFromProjectionValues, isLegacyDescriptorError, normalizeProjectionUsage, officialProjectionValues, officialReadCache, officialReadRevision, officialSessionSource, projectionCacheCutSignature, projectionCheckpoint, projectionRecordWatermark, rememberOfficialRead, routeProjectionValueFromEntry, sessionInfo, sessionInfoBytes, spansMultipleBeijingDays, touchOfficialRead };
