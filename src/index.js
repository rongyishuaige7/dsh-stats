// 宿主半体 — StatsService：读 DSH 落盘数据（workspace.json + session_projcache.json
// + session.jsonl.zstd），聚合项目级统计 + 精确 30 分钟时间线 + 每会话模型 + 每槽 token。
// 通过 Typert Remote 暴露 stats/aggregate 给浏览器端。
//
// 宿主优先使用 workspace/session persistence、projection 和 query 服务；
// 只有旧 rc6 宿主未注入这些能力时，才回退到本地 JSONL 解码器。

import { Remote, TypertRemoteService } from "@deepseek-ai/dsh-typert-protocol";
import { createHash } from "node:crypto";
import { stat as statFile } from "node:fs/promises";
import { join } from "node:path";
import pricing from "./pricing.cjs";
import { pricingStore } from "./pricing-store.js";
import { balanceAlerts } from "./alerts-store.js";
import { monthlyBudget } from "./budget-store.js";
import { collectAccounts, providerViews } from "./accounts.js";
const { summarizeCostsCny, mergeCostSummariesCny } = pricing;
import { isSupportedProjectionDomainVersion, SLOT_MINUTES, SLOT_MS, STATS_SCHEMA_VERSION, activityIntervals, basename, credentialsService, dshHome, firstString, identityFields, localDayKey, minutesOfDay, nonNegativeNumber, objectRecord, rawIdentity, readJson, readSessionProjcache } from "./host-util.js";
const MAX_WARNINGS = 200;
const SESSION_PROCESS_CONCURRENCY = 12;
const PROJECTION_CACHE_AS_OF_SEQ = Symbol.for("dsh-stats.projectionCacheAsOfSeq");
const PROJECTION_CACHE_WATERMARK = Symbol.for("dsh-stats.projectionCacheWatermark");
const JSONL_FILE_REVISION_RE = /^\d+:\d+:\d+:\d+:\d+$/;
function formatJsonlFileRevision(identity) {
	return `${identity.dev}:${identity.ino}:${identity.size}:${identity.mtimeNs}:${identity.ctimeNs}`;
}
function officialRevisionKey(revision, header) {
	if (typeof revision !== "string" || !revision || !objectRecord(header)) return null;
	return JSON.stringify([revision, header]);
}
function hostScopeOf(home) {
	return typeof home === "string" && home
		? createHash("sha256").update(home).digest("hex").slice(0, 16)
		: undefined;
}
// Coalesce concurrent full aggregations for the same service instance, and
// reuse the completed aggregate snapshot when workspace state, pricing and
// every session's revision/live watermark are unchanged.
const aggregateInflight = new WeakMap();
const aggregateSnapshotCache = new WeakMap();
const projectionChangeGen = new WeakMap();
const diskCacheHydrated = new WeakMap();
const diskCacheHasPersisted = new WeakMap();

// Keep the RPC payload bounded and stable: diagnostics are grouped by
// code/session/message, and only the first MAX_WARNINGS details are returned.
// The full list still drives `degraded`, so truncation never hides a real
// degradation.
function finalizeWarnings(warnings) {
	const unique = [];
	const seen = new Set();
	for (const warning of warnings) {
		const key = [warning.code, warning.sessionId || "", warning.message].join("\u0000");
		if (seen.has(key)) continue;
		seen.add(key);
		unique.push(warning);
	}
	// Official-source notices are informational, not data-quality warnings.
	// Keep them for diagnostics, but do not let them consume the detail budget
	// or hide the actionable cache/log problems behind a truncation notice.
	const informational = [];
	const actionable = [];
	const grouped = new Map();
	for (const warning of unique) {
		if (/^OFFICIAL_.*_USED$/.test(warning.code) || warning.code === "OFFICIAL_LEGACY_DESCRIPTOR") { informational.push(warning); continue; }
		const cacheRow = warning.code === "SESSION_CACHE_STALE" || warning.code === "SESSION_CACHE_AHEAD_OF_LOG" ||
			warning.code === "SESSION_CACHE_ROW_VERSION_UNSUPPORTED" || warning.code === "SESSION_CACHE_ROW_INVALID";
		if (!cacheRow) { actionable.push(warning); continue; }
		const key = [warning.code, warning.sessionId || ""].join("\u0000");
		const existing = grouped.get(key);
		if (existing) { existing.count += 1; continue; }
		const copy = { ...warning, count: 1 };
		grouped.set(key, copy);
		actionable.push(copy);
	}
	for (const warning of actionable) {
		if (warning.count > 1) warning.message = `${warning.message} (${warning.count} occurrences)`;
		delete warning.count;
	}
	// A cache that is merely behind the log is expected: the log is authoritative
	// and complete. An archived fork with no own usage has nothing attributable
	// to display. Keep both visible in diagnostics, but do not mark the whole
	// view as degraded or consume the actionable warning budget.
	const informationalCodes = new Set(["SESSION_CACHE_STALE", "SESSION_ORPHAN_FORK_DISCARDED"]);
	const actionableFinal = actionable.filter((warning) => !informationalCodes.has(warning.code));
	const informationalFinal = informational.concat(actionable.filter((warning) => informationalCodes.has(warning.code)));
	const truncated = actionableFinal.length > MAX_WARNINGS;
	const output = truncated ? actionableFinal.slice(0, MAX_WARNINGS) : actionableFinal.slice();
	if (truncated) output.push({ code: "WARNINGS_TRUNCATED", message: `${actionableFinal.length - MAX_WARNINGS} additional warnings were omitted` });
	output.push(...informationalFinal);
	return { warnings: output, unique: actionableFinal };
}
import { BALANCE_CACHE_MS, balanceErrorCode, balanceState, fetchDeepSeekBalance, normalizeBalanceInfo, staleBalancePayload, unavailableBalancePayload } from "./host-balance.js";
import { cancelDiskCacheSave, compactCachedInfo, compactInfoBytes, isRealFileRevision, loadDiskCacheAsync, scheduleDiskCacheSave } from "./host-disk-cache.js";
import { PROJECTION_CACHE_ZERO_CANDIDATE, STATS_ROUTE_PROJECTION, beginSessionScans, contextService, deriveSessionInfoAsync, forgetOfficialRead, infoFromProjectionValues, isLegacyDescriptorError, normalizeProjectionUsage, officialProjectionValues, officialReadCache, officialReadRevision, officialSessionSource, projectionCacheCutSignature, projectionCheckpoint, rememberOfficialRead, routeProjectionValueFromEntry, sessionInfo, sessionInfoBytes, spansMultipleBeijingDays, touchOfficialRead } from "./host-sessions.js";
import { addRaw, emptyRaw, modelUsages, projectionSlotUsage, repriceSnapshot, slotDurations, slotUsages } from "./host-usage.js";
// ES decorators 运行时（与官方编译产物一致）
var __runInitializers = function (thisArg, initializers, value) {
	var useValue = arguments.length > 2;
	for (var i = 0; i < initializers.length; i++) value = useValue ? initializers[i].call(thisArg, value) : initializers[i].call(thisArg);
	return useValue ? value : void 0;
};
var __esDecorate = function (ctor, descriptorIn, decorators, contextIn, initializers, extraInitializers) {
	function accept(f) {
		if (f !== void 0 && typeof f !== "function") throw new TypeError("Function expected");
		return f;
	}
	var kind = contextIn.kind, key = kind === "getter" ? "get" : kind === "setter" ? "set" : "value";
	var target = !descriptorIn && ctor ? contextIn["static"] ? ctor : ctor.prototype : null;
	var descriptor = descriptorIn || (target ? Object.getOwnPropertyDescriptor(target, contextIn.name) : {});
	var _, done = false;
	for (var i = decorators.length - 1; i >= 0; i--) {
		var context = {};
		for (var p in contextIn) context[p] = p === "access" ? {} : contextIn[p];
		for (var p in contextIn.access) context.access[p] = contextIn.access[p];
		context.addInitializer = function (f) {
			if (done) throw new TypeError("Cannot add initializers after decoration has completed");
			extraInitializers.push(accept(f || null));
		};
		var result = (0, decorators[i])(kind === "accessor" ? { get: descriptor.get, set: descriptor.set } : descriptor[key], context);
		if (kind === "accessor") {
			if (result === void 0) continue;
			if (result === null || typeof result !== "object") throw new TypeError("Object expected");
			if (_ = accept(result.get)) descriptor.get = _;
			if (_ = accept(result.set)) descriptor.set = _;
			if (_ = accept(result.init)) initializers.unshift(_);
		} else if (_ = accept(result)) if (kind === "field") initializers.unshift(_);
		else descriptor[key] = _;
	}
	if (target) Object.defineProperty(target, contextIn.name, descriptor);
	done = true;
};
let StatsService = (() => {
	let _classSuper = TypertRemoteService;
	let _instanceExtraInitializers = [];
	let _aggregate_decorators;
	let _current_decorators;
	let _providers_decorators;
	let _account_decorators;
	let _pricing_decorators;
	let _alerts_decorators;
	let _budget_decorators;
	return class StatsService extends _classSuper {
		static {
			const _metadata = typeof Symbol === "function" && Symbol.metadata ? Object.create(_classSuper[Symbol.metadata] ?? null) : void 0;
			_aggregate_decorators = [Remote("aggregate")];
			_current_decorators = [Remote("current")];
			_providers_decorators = [Remote("providers")];
			_account_decorators = [Remote("account")];
			_pricing_decorators = [Remote("pricing")];
			_alerts_decorators = [Remote("alerts")];
			_budget_decorators = [Remote("budget")];
			__esDecorate(this, null, _aggregate_decorators, {
				kind: "method",
				name: "aggregate",
				static: false,
				private: false,
				access: { has: (obj) => "aggregate" in obj, get: (obj) => obj.aggregate },
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _current_decorators, {
				kind: "method",
				name: "current",
				static: false,
				private: false,
				access: { has: (obj) => "current" in obj, get: (obj) => obj.current },
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _providers_decorators, {
				kind: "method",
				name: "providers",
				static: false,
				private: false,
				access: { has: (obj) => "providers" in obj, get: (obj) => obj.providers },
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _account_decorators, {
				kind: "method",
				name: "account",
				static: false,
				private: false,
				access: { has: (obj) => "account" in obj, get: (obj) => obj.account },
				metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _pricing_decorators, {
				kind: "method", name: "pricing", static: false, private: false,
				access: { has: obj => "pricing" in obj, get: obj => obj.pricing }, metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _alerts_decorators, {
				kind: "method", name: "alerts", static: false, private: false,
				access: { has: obj => "alerts" in obj, get: obj => obj.alerts }, metadata: _metadata
			}, null, _instanceExtraInitializers);
			__esDecorate(this, null, _budget_decorators, {
				kind: "method", name: "budget", static: false, private: false,
				access: { has: obj => "budget" in obj, get: obj => obj.budget }, metadata: _metadata
			}, null, _instanceExtraInitializers);
			if (_metadata) Object.defineProperty(this, Symbol.metadata, { enumerable: true, configurable: true, writable: true, value: _metadata });
		}
		constructor(ctx) {
			super(ctx, "stats");
			// 触发 @Remote 装饰器 initializer，把 aggregate 标记注册到 Typert（mark 幂等）。
			__runInitializers(this, _instanceExtraInitializers);
			if (typeof ctx?.effect === "function") ctx.effect(() => {
				const store = pricingStore(this, dshHome(ctx));
				this._pricingAuto = true;
				// The app's network stack is still warming up right after launch; wait a
				// little so the first check is not wasted on a cold resolver. Every
				// automatic entry point (this timer, the minute tick and the unpriced
				// usage path) shares the gate; a manual check still runs immediately.
				const delay = 15000 + Math.floor(Math.random() * 10000);
				this._pricingAutoAt = Date.now() + delay;
				const first = setTimeout(() => { void store.refresh(); }, delay); first.unref?.();
				// The store decides whether a check is due (hourly, or sooner after a
				// failure); the timer only gives it a chance to notice.
				const timer = setInterval(() => { void store.refresh(); }, 60000); timer.unref?.();
				return () => { this._pricingAuto = false; this._pricingAutoAt = 0; clearTimeout(first); clearInterval(timer); store.close(); };
			}, "dsh-stats: pricing updates");
			// Warm the revision cache and aggregate snapshot shortly after startup.
			// During Cordis startup, sessionPersistence/sessionQuery/sessionProjections
			// often mount after StatsService constructs, so trigger from both
			// sessionProjections readiness and a short bounded readiness poll.
			let prewarmTriggered = false;
			const hasOfficialServices = () => !!(
				contextService(ctx, "sessionPersistence")
				|| contextService(ctx, "sessionQuery")
				|| contextService(ctx, "sessionProjectionCache")
			);
			const triggerPrewarm = () => {
				if (prewarmTriggered || !hasOfficialServices()) return false;
				prewarmTriggered = true;
				void this.aggregate().catch(() => {});
				return true;
			};
			// Register the route projection only when the host exposes the official
			// registry. The registration is scoped to this service's Cordis fiber and
			// is therefore removed automatically when the plugin unloads.
			if (ctx && typeof ctx.inject === "function") {
				ctx.inject(["sessionProjections"], (projectionCtx) => {
					const registry = projectionCtx?.sessionProjections;
					if (registry && typeof registry.register === "function") {
						// A duplicate/foreign statsRoute registration must not
						// disable the remaining statistics RPCs.
						const warn = (error) => console.warn("[dsh-stats] statsRoute projection registration failed:", error?.message || error);
						try {
							// DSH 0.2.2+ returns an awaitable disposer and rejects
							// asynchronously; older hosts throw synchronously. Their
							// effect disposers are awaitable too, and awaiting them
							// only waits for setup, so observing either is safe.
							const registration = registry.register(STATS_ROUTE_PROJECTION);
							if (registration && typeof registration.then === "function") registration.then(undefined, warn);
						} catch (error) {
							warn(error);
						}
					}
					if (registry && typeof registry.onChanged === "function") {
						try {
							registry.onChanged((session) => {
								const sid = typeof session === "string" ? session : session?.id ?? session?.header?.id ?? null;
								projectionChangeGen.set(this, (projectionChangeGen.get(this) || 0) + 1);
								aggregateSnapshotCache.delete(this);
								if (sid) forgetOfficialRead(officialReadCache(this), sid);
							});
						} catch {
							// Optional optimization hook; polling watermark fallback remains active.
						}
					}
					if (typeof projectionCtx?.effect === "function") {
						projectionCtx.effect(() => {
							const warm = setTimeout(() => { triggerPrewarm(); }, 1500);
							warm.unref?.();
							return () => { clearTimeout(warm); };
						}, "dsh-stats: projection-ready pre-warm");
					}
				});
			}
			if (typeof ctx?.effect === "function") {
				ctx.effect(() => {
					let attempts = 0;
					let warm = null;
					const tick = () => {
						warm = null;
						if (triggerPrewarm()) return;
						if (++attempts < 8) {
							warm = setTimeout(tick, 1500);
							warm.unref?.();
						}
					};
					warm = setTimeout(tick, 1500);
					warm.unref?.();
					return () => {
						if (warm !== null) clearTimeout(warm);
						cancelDiskCacheSave(dshHome(ctx));
					};
				}, "dsh-stats: startup pre-warm");
			}
		}

		async aggregate(overridePricing) {
				const home = dshHome(this.ctx);
				const priceStore = pricingStore(this, home);
				const priceEngine = overridePricing || priceStore.snapshot();
				const pricingFingerprint = priceStore.fingerprint;
				const flightKey = home + "\u0000" + pricingFingerprint;
				let flights = aggregateInflight.get(this);
				if (!overridePricing && flights?.has(flightKey)) return flights.get(flightKey);
				const run = async () => {
			const warnings = [];
			const hostCtx = this.ctx || {};
			const workspaceRegistry = contextService(hostCtx, "workspaceRegistry");
			const persistence = contextService(hostCtx, "sessionPersistence");
			const sessionQuery = contextService(hostCtx, "sessionQuery");
			const sessionProjections = contextService(hostCtx, "sessionProjections");
			const projectionCache = contextService(hostCtx, "sessionProjectionCache");
			const sessionData = contextService(hostCtx, "sessionData");
			const readCache = officialReadCache(this);
			const readServices = [persistence, sessionQuery, sessionProjections, projectionCache, sessionData];
			if (!overridePricing) beginSessionScans(readCache);
			// Hydrate the revision-indexed read cache from disk once per host boot
			// when official persistence is mounted. Only real filesystem stat
			// revisions are persisted, keeping mock unit tests isolated.
			if (!overridePricing && persistence && diskCacheHydrated.get(readCache) !== home) {
				const diskEntries = await loadDiskCacheAsync(home);
				if (diskCacheHydrated.get(readCache) !== home) {
					diskCacheHydrated.set(readCache, home);
					if (diskEntries.size > 0) diskCacheHasPersisted.set(readCache, true);
					for (const [sessionId, diskEntry] of diskEntries) {
						if (readCache.entries.has(sessionId)) continue;
						const info = diskEntry.value?.info;
						const cachedValues = diskEntry.value?.officialValues ?? null;
						rememberOfficialRead(readCache, sessionId, {
							revision: diskEntry.revision,
							metadataKey: diskEntry.metadataKey,
							services: readServices,
							cacheOnly: diskEntry.cacheOnly === true,
							cacheAsOfSeq: diskEntry.cacheAsOfSeq,
							diskPersistable: true,
							bytes: compactInfoBytes(info) + (JSON.stringify(cachedValues) || "").length + 512,
							warnings: diskEntry.warnings.map((row) => ({ ...row })),
							value: diskEntry.value
						});
					}
				}
			}
			const officialWorkspaceAvailable = typeof workspaceRegistry?.list === "function";
			// 0.3.0 removed the cold ladder: a sessionData read open folds the
			// projections over the stored log instead (see officialSessionSource).
			const officialProjectionAvailable = typeof projectionCache?.coldSnapshot === "function"
				|| typeof sessionProjections?.restoreFloor === "function" && typeof persistence?.readFrom === "function"
				|| typeof sessionProjections?.getProjections === "function" && typeof sessionData?.open === "function";

			// Official registries own storage-domain consistency and incremental reads.
			// Only use the JSON files when the host does not expose those services (rc6
			// compatibility and older installations).
			let wsRead = { ok: false, value: null, error: null };
			let sessionsRead = { ok: false, value: null, error: null };
			let wsJson = null;
			if (!officialWorkspaceAvailable) {
				wsRead = readJson(join(home, "storages", "workspace.json"));
				if (!wsRead.ok) warnings.push({ code: "WORKSPACE_READ_FAILED", message: wsRead.error?.message || "workspace storage read failed" });
				wsJson = wsRead.value;
			}
			if (!officialProjectionAvailable) {
				sessionsRead = readSessionProjcache(home);
				if (!sessionsRead.ok) warnings.push({ code: "SESSION_CACHE_READ_FAILED", message: sessionsRead.error?.message || "session projection cache read failed" });
			}
			if (officialWorkspaceAvailable) {
				try {
					const records = Object.create(null);
					for (const entity of workspaceRegistry.list()) {
						if (!entity || typeof entity.id !== "string") continue;
						records[entity.id] = { title: typeof entity.title === "string" ? entity.title : "", path: typeof entity.path === "string" ? entity.path : "", sessionIds: Array.isArray(entity.sessionIds) ? [...entity.sessionIds] : [] };
					}
					wsJson = { tables: { workspaces: records }, global: { archivedSessionIds: Array.isArray(workspaceRegistry.archivedSessionIds) ? [...workspaceRegistry.archivedSessionIds] : [] } };
				} catch (error) {
					warnings.push({ code: "OFFICIAL_WORKSPACE_FAILED", message: error?.message || String(error) });
				}
			}
			if (!wsJson) {
				wsRead = readJson(join(home, "storages", "workspace.json"));
				if (!wsRead.ok) warnings.push({ code: "WORKSPACE_READ_FAILED", message: wsRead.error?.message || "workspace storage read failed" });
				wsJson = wsRead.value;
			}
			const rawWorkspaces = wsJson?.tables?.workspaces;
			const workspaces = objectRecord(rawWorkspaces) || {};
			if (wsRead.ok && !objectRecord(rawWorkspaces)) warnings.push({ code: "WORKSPACE_SHAPE_INVALID", message: "workspace table was missing or not an object; invalid entries were ignored" });
			const rawArchivedIds = wsJson?.global?.archivedSessionIds;
			if (wsRead.ok && rawArchivedIds !== undefined && !Array.isArray(rawArchivedIds)) warnings.push({ code: "ARCHIVED_IDS_SHAPE_INVALID", message: "archivedSessionIds was not an array; the value was ignored" });
			const archivedSet = new Set((Array.isArray(rawArchivedIds) ? rawArchivedIds : []).filter((id) => typeof id === "string" && id));
			const rawSessionsTable = sessionsRead.value?.tables?.sessions;
			// Use a null-prototype table: a session id such as `__proto__` must be
			// an ordinary key, never an assignment to Object.prototype.
			const sessionsTable = Object.assign(Object.create(null), objectRecord(rawSessionsTable) || {});
			const projectionDomainVersion = sessionsRead.value?.unit?.version;
			if (projectionDomainVersion !== undefined && !isSupportedProjectionDomainVersion(projectionDomainVersion)) warnings.push({ code: "SESSION_CACHE_DOMAIN_VERSION_UNSUPPORTED", message: `projection cache domain version ${String(projectionDomainVersion)} is not supported` });
			if (sessionsRead.ok && !objectRecord(rawSessionsTable)) warnings.push({ code: "SESSION_TABLE_SHAPE_INVALID", message: "session projection table was missing or not an object; the value was ignored" });
			let persistedHeaders = [];
			const persistedHeadersById = new Map();
			const persistedSnapshotsById = new Map();
			const sessionsService = contextService(hostCtx, "sessions");
			const canUsePersistedRevision = !sessionQuery || typeof sessionsService?.get === "function";
			let sessionListResolved = false;
			// When both persistence.list() and sessions.list() exist (DSH 0.3.0),
			// combine them directly in a single pass instead of letting
			// sessionQuery.listSessions() scan all project directories and then
			// calling persistence.list() a second time for revisions.
			if (persistence && typeof persistence.list === "function" && sessionsService && typeof sessionsService.list === "function") {
				try {
					const records = await persistence.list();
					for (const record of Array.isArray(records) ? records : []) {
						const header = record?.header || record;
						if (!header || typeof header.id !== "string") continue;
						persistedHeadersById.set(header.id, header);
						if (objectRecord(record) && typeof record.revision === "string" && record.revision && objectRecord(record.header)) {
							persistedSnapshotsById.set(header.id, record);
						}
					}
					for (const live of sessionsService.list() || []) {
						if (live?.header && typeof live.header.id === "string") persistedHeadersById.set(live.header.id, live.header);
					}
					persistedHeaders = [...persistedHeadersById.values()];
					sessionListResolved = true;
				} catch (error) {
					if (!sessionQuery || typeof sessionQuery.listSessions !== "function") {
						warnings.push({ code: "OFFICIAL_SESSION_LIST_FAILED", message: error?.message || String(error) });
					}
				}
			}
			// session-query owns the live-preferred logical corpus and delegates the
			// persisted listing to the official persistence seam. Prefer it when
			// sessions.list() is absent or direct listing failed.
			if (!sessionListResolved && sessionQuery && typeof sessionQuery.listSessions === "function") {
				try {
					const records = await sessionQuery.listSessions();
					persistedHeaders = records.map((record) => record?.header).filter((header) => header && typeof header.id === "string");
					for (const header of persistedHeaders) persistedHeadersById.set(header.id, header);
					sessionListResolved = true;
				} catch (error) {
					warnings.push({ code: "OFFICIAL_SESSION_LIST_FAILED", message: error?.message || String(error) });
				}
			}
			if (!sessionListResolved && persistence && typeof persistence.list === "function") {
				try {
					const records = await persistence.list();
					for (const record of Array.isArray(records) ? records : []) {
						const header = record?.header || record;
						if (!header || typeof header.id !== "string") continue;
						persistedHeaders.push(header);
						persistedHeadersById.set(header.id, header);
						if (objectRecord(record) && typeof record.revision === "string" && record.revision && objectRecord(record.header)) {
							persistedSnapshotsById.set(header.id, record);
						}
					}
				} catch (error) {
					warnings.push({ code: "OFFICIAL_SESSION_LIST_FAILED", message: error?.message || String(error) });
				}
			} else if (sessionListResolved && persistedSnapshotsById.size === 0 && canUsePersistedRevision && persistence && typeof persistence.list === "function") {
				// One batch persistence.list() supplies every cold session's revision
				// (and JSONL path) in O(N) instead of calling persistence.stat(id)
				// per session, which rescans every project directory (O(N * P)).
				try {
					const records = await persistence.list();
					for (const record of Array.isArray(records) ? records : []) {
						if (!objectRecord(record) || typeof record.revision !== "string" || !record.revision || !objectRecord(record.header) || typeof record.header.id !== "string") continue;
						persistedSnapshotsById.set(record.header.id, record);
						if (!persistedHeadersById.has(record.header.id)) persistedHeadersById.set(record.header.id, record.header);
					}
				} catch { /* Fall back to per-session officialReadRevision below. */ }
			}
			for (const header of persistedHeaders) if (header?.id && !sessionsTable[header.id]) {
				sessionsTable[header.id] = { identity: { id: header.id, createdAt: header.createdAt, cwd: header.cwd, parentSession: header.parentSession, seedLength: header.seedLength } };
			}
			const seen = new Set();

			const workspaceEntries = [];
			for (const [wsId, ws] of Object.entries(workspaces)) {
				if (!objectRecord(ws)) {
					warnings.push({ code: "WORKSPACE_ENTRY_INVALID", message: `workspace ${wsId} was not an object and was ignored` });
					continue;
				}
				const rawSessionIds = ws.sessionIds;
				if (rawSessionIds !== undefined && !Array.isArray(rawSessionIds)) warnings.push({ code: "SESSION_IDS_SHAPE_INVALID", message: `workspace ${wsId} sessionIds was not an array; the value was ignored` });
				const sessionIds = [];
				const localIds = new Set();
				for (const id of Array.isArray(rawSessionIds) ? rawSessionIds : []) {
					if (typeof id !== "string" || !id) {
						warnings.push({ code: "SESSION_ID_INVALID", message: `workspace ${wsId} contained an invalid session id` });
						continue;
					}
					if (localIds.has(id)) {
						warnings.push({ code: "SESSION_ID_DUPLICATE", sessionId: id, message: `session ${id} appeared more than once in workspace ${wsId}` });
						continue;
					}
					localIds.add(id);
					sessionIds.push(id);
				}
				const title = typeof ws.title === "string" ? ws.title : "";
				const path = typeof ws.path === "string" ? ws.path : "";
				if (ws.title !== undefined && typeof ws.title !== "string") warnings.push({ code: "WORKSPACE_METADATA_INVALID", message: `workspace ${wsId} title was not a string` });
				if (ws.path !== undefined && typeof ws.path !== "string") warnings.push({ code: "WORKSPACE_METADATA_INVALID", message: `workspace ${wsId} path was not a string` });
				workspaceEntries.push({ wsId, ws: { title, path }, sessionIds });
			}

			const memberships = new Map();
			for (const entry of workspaceEntries) for (const sessionId of entry.sessionIds) {
				const owners = memberships.get(sessionId) || [];
				owners.push(entry);
				memberships.set(sessionId, owners);
			}
			const ownerBySession = new Map();
			for (const [sessionId, owners] of memberships) {
				const cwd = sessionsTable[sessionId]?.identity?.cwd;
				const owner = owners.find((entry) => typeof cwd === "string" && cwd && entry.ws.path === cwd) || owners[0];
				ownerBySession.set(sessionId, owner.wsId);
				if (owners.length > 1) warnings.push({ code: "SESSION_MULTIPLE_WORKSPACES", sessionId, message: `session ${sessionId} belonged to multiple workspaces and was counted only in ${owner.wsId}` });
			}

			let diskCacheDirty = false;
			let allSessionsAdmittedToReadCache = true;
			// 处理一个会话：容错（坏日志不拖垮整体），返回会话记录或 null
			const processSession = async (sessionId, cwdFallback) => {
				seen.add(sessionId);
				const entry = sessionsTable[sessionId];
				let statsRow = objectRecord(entry?.rows?.sessionStats?.val);
				let usageTotals = objectRecord(entry?.rows?.tokenUsage?.val?.totals);
				const rawTitle = entry?.rows?.title?.val;
				let title = typeof rawTitle === "string" ? rawTitle : null;
				let meta = objectRecord(entry?.rows?.sessionListMetadata?.val) || {};
				const rawCreatedAt = entry?.identity?.createdAt;
				let rawLastPromptAt = meta.lastPromptAt;
				let createdAt = Number.isFinite(rawCreatedAt) && rawCreatedAt >= 0 ? rawCreatedAt : null;
				let lastPromptAt = Number.isFinite(rawLastPromptAt) && rawLastPromptAt >= 0 ? rawLastPromptAt : null;
				let info;
				let officialSource = null;
				let officialValues = null;
				let cacheOnly = false;
				let liveSession;
				try {
					liveSession = sessionsService?.get?.(sessionId);
				} catch (error) {
					warnings.push({ code: "OFFICIAL_LIVE_SESSION_FAILED", sessionId, message: error?.message || String(error) });
				}
				const persistedSnapshot = !liveSession && canUsePersistedRevision ? persistedSnapshotsById.get(sessionId) : null;
				const listedRevision = persistedSnapshot ? officialRevisionKey(persistedSnapshot.revision, persistedSnapshot.header) : null;
				let revision = listedRevision;
				if (revision === null) {
					try {
						revision = await officialReadRevision(hostCtx, sessionId, warnings);
					} catch (error) {
						warnings.push({ code: "OFFICIAL_REVISION_FAILED", sessionId, message: error?.message || String(error) });
					}
				}
				const metadataKey = JSON.stringify([projectionDomainVersion, entry?.identity]);
				const persistedHeader = persistedHeadersById.get(sessionId) || null;
				const cachedRead = readCache.entries.get(sessionId);
				const cacheProjectionStillFresh = !cachedRead?.cacheOnly || (!cachedRead.zeroUsageUnverified && (() => {
					if (typeof projectionCache?.recordFor !== "function" && typeof sessionProjections?.getProjectionsFromCache !== "function") return true;
					const currentWatermark = projectionCacheCutSignature(sessionProjections, persistedHeader, projectionCache);
					return currentWatermark !== null && currentWatermark === cachedRead.cacheWatermark;
				})());
				const reuseRead = revision !== null && cachedRead?.revision === revision && cachedRead.metadataKey === metadataKey &&
					cacheProjectionStillFresh &&
					readServices.every((service, index) => service === cachedRead.services[index]);
				let activeCacheEntry = null;
				if (reuseRead) {
					// `value` is a deep snapshot taken when it was cached and is never
					// mutated by the aggregation path; reuse it instead of cloning it
					// again on every refresh.
					touchOfficialRead(readCache, sessionId);
					activeCacheEntry = cachedRead;
					({ info, officialSource, officialValues, cacheOnly = false } = cachedRead.value);
					warnings.push(...cachedRead.warnings);
				} else {
					const staleCacheSeq = revision !== null && cachedRead?.cacheOnly && cachedRead.revision !== revision
						? cachedRead.cacheAsOfSeq
						: undefined;
					forgetOfficialRead(readCache, sessionId);
					// Isolate per-session read warnings so concurrent workers never mix
					// another session's warning into this session's cacheability check.
					const readWarnings = [];
					// Let the official cache service answer first. Its cold ladder uses the
					// stored watermark and only replays the log suffix when necessary.
					if (!liveSession && officialProjectionAvailable) {
						try {
							officialValues = await officialProjectionValues(
								hostCtx, null, entry, readWarnings, sessionId, projectionDomainVersion,
								{ header: persistedHeader, skipCacheSeq: staleCacheSeq }
							);
						} catch (error) {
							readWarnings.push({ code: "OFFICIAL_PROJECTION_FAILED", sessionId, message: error?.message || String(error) });
						}
					}
					const routeProjectionAvailable = objectRecord(officialValues?.statsRoute) !== null;
					const projectionValuesAvailable = objectRecord(officialValues) !== null && (
						objectRecord(officialValues?.sessionStats) !== null
						|| objectRecord(officialValues?.tokenUsage) !== null
						|| routeProjectionAvailable
					);
					const projectionInfo = !liveSession && projectionValuesAvailable
						? infoFromProjectionValues(officialValues, entry, readWarnings, sessionId)
						: null;
					const projectionHasActivity = projectionInfo !== null && (
						projectionInfo.usages.length > 0
						|| nonNegativeNumber(officialValues?.sessionStats?.llmMs) + nonNegativeNumber(officialValues?.sessionStats?.toolMs) > 0
						|| nonNegativeNumber(officialValues?.sessionStats?.turns) > 0
					);
					const crossDayNeedsFullLog = projectionInfo !== null
						&& !projectionInfo.hasExactTiming
						&& projectionHasActivity
						&& spansMultipleBeijingDays(projectionInfo.times);
					const canReadFullLog = typeof sessionData?.open === "function";
					if (projectionInfo !== null && !(crossDayNeedsFullLog && canReadFullLog)) {
						// Official projection values are already cut at one validated
						// watermark. Use them directly for single-day cold sessions or
						// v4 projections that already retain exact slotStats/intervals;
						// legacy cross-Beijing-day sessions without per-slot durations
						// fall through to one authoritative log read, or stay partial.
						info = { ...projectionInfo, partial: crossDayNeedsFullLog };
						if (objectRecord(officialValues?.sessionStats)) statsRow = officialValues.sessionStats;
						const officialUsage = normalizeProjectionUsage(officialValues?.tokenUsage);
						if (officialUsage) usageTotals = {
							uncachedInputTokens: officialUsage.uncached, outputTokens: officialUsage.output,
							cacheReadTokens: officialUsage.cacheRead, cacheWriteTokens: officialUsage.cacheWrite
						};
						cacheOnly = true;
						readWarnings.push({ code: routeProjectionAvailable ? "OFFICIAL_ROUTE_PROJECTION_USED" : "OFFICIAL_PROJECTION_VALUES_USED", sessionId, message: routeProjectionAvailable ? "model route and token buckets came from the official projection cache" : "session statistics and token usage came from the official projection cache" });
					} else {
						const savedOfficialValues = officialValues;
						try {
							officialSource = await officialSessionSource(hostCtx, sessionId);
							if (officialSource) {
								// In-memory official events carry no legacy log budget (null limits),
								// but a long session still yields to the host between batches.
								info = await deriveSessionInfoAsync(officialSource.events, officialSource.header, { inheritedEventCount: officialSource.inheritedEventCount }, null);
								if (crossDayNeedsFullLog) officialValues = null;
								if (!officialValues) officialValues = await officialProjectionValues(hostCtx, officialSource, entry, readWarnings, sessionId, projectionDomainVersion);
								if (objectRecord(officialValues?.sessionStats)) statsRow = officialValues.sessionStats;
								const officialUsage = normalizeProjectionUsage(officialValues?.tokenUsage);
								if (officialUsage) usageTotals = {
									uncachedInputTokens: officialUsage.uncached, outputTokens: officialUsage.output,
									cacheReadTokens: officialUsage.cacheRead, cacheWriteTokens: officialUsage.cacheWrite
								};
							}
						} catch (error) {
							const message = error?.message || String(error);
							readWarnings.push({ code: isLegacyDescriptorError(error) ? "OFFICIAL_LEGACY_DESCRIPTOR" : "OFFICIAL_PERSISTENCE_FAILED", sessionId, message });
							if (officialSource && !info) {
								const fallbackParent = firstString(entry?.identity?.parentSession);
								const fallbackSeed = Number.isSafeInteger(entry?.identity?.seedLength) && entry.identity.seedLength >= 0 ? entry.identity.seedLength : null;
								info = {
									times: [], lastTime: null, model: null, providerId: "unknown", accountType: "api", usages: [], slotStats: [],
									origin: firstString(entry?.identity?.origin) ?? (fallbackParent ? "subagent" : null),
									activityTimes: [],
									parentSession: fallbackParent, seedLength: fallbackSeed, inheritedEventCount: 0,
									stats: null, partial: false, stale: false, missing: false, unavailable: true
								};
							}
						}
						// If opening the full log for a cross-day cold session failed or
						// returned nothing, fall back to the already-validated projection
						// tokens and costs instead of dropping them to zero; keep partial:true
						// so the missing per-day duration split remains explicitly marked.
						if (crossDayNeedsFullLog && !info && projectionInfo) {
							officialValues = savedOfficialValues;
							info = { ...projectionInfo, partial: true };
							if (objectRecord(officialValues?.sessionStats)) statsRow = officialValues.sessionStats;
							const officialUsage = normalizeProjectionUsage(officialValues?.tokenUsage);
							if (officialUsage) usageTotals = {
								uncachedInputTokens: officialUsage.uncached, outputTokens: officialUsage.output,
								cacheReadTokens: officialUsage.cacheRead, cacheWriteTokens: officialUsage.cacheWrite
							};
							cacheOnly = true;
						}
					}
					if (revision !== null && (officialSource || cacheOnly) && info && !info.partial && !info.stale &&
						readWarnings.every(row => row.code.startsWith("OFFICIAL_") && row.code.endsWith("_USED"))) {
						let afterRevision = null;
						if (cacheOnly) {
							// Zero-I/O cache reads did not perform an async log read; the
							// listed revision is already the authoritative observation.
							afterRevision = revision;
						} else if (listedRevision !== null && persistedSnapshot?.formatStatus === "current" &&
							persistedSnapshot?.location?.kind === "jsonl" && typeof persistedSnapshot.location.path === "string" &&
							JSONL_FILE_REVISION_RE.test(persistedSnapshot.revision)) {
							// Verify the opened JSONL file did not change during the read
							// with one direct stat() instead of rescanning all project dirs.
							try {
								const observed = await statFile(persistedSnapshot.location.path, { bigint: true });
								if (formatJsonlFileRevision(observed) === persistedSnapshot.revision) afterRevision = revision;
							} catch {
								afterRevision = null;
							}
						} else {
							try {
								afterRevision = await officialReadRevision(hostCtx, sessionId, readWarnings);
							} catch (error) {
								readWarnings.push({ code: "OFFICIAL_REVISION_FAILED", sessionId, message: error?.message || String(error) });
							}
						}
						// Keep only the metadata/summary projection fields read after
						// cache reuse; `statsRoute` is already normalized into `info`.
						const cachedValues = officialValues && {
							sessionStats: officialValues.sessionStats, tokenUsage: officialValues.tokenUsage,
							sessionListMetadata: officialValues.sessionListMetadata,
							title: officialValues.title
						};
						if (afterRevision === revision) {
							const computedSlots = info.precomputedSlots ?? slotDurations(info.activityTimes ?? info.times);
							const computedIntervals = info.precomputedIntervals ?? activityIntervals(info.activityTimes ?? info.times);
							const compactInfo = compactCachedInfo(info, computedSlots, computedIntervals);
							// Persist only authoritative log reads to disk: cacheOnly entries
							// come from DSH's own in-memory projection cache and may lag behind
							// a newly finished log, so persisting them risks locking stale/zero
							// counts across restarts.
							const diskPersistable = Boolean(!cacheOnly && persistedSnapshot && isRealFileRevision(persistedSnapshot.revision));
							const zeroUsageUnverified = Boolean(cacheOnly && officialValues?.[PROJECTION_CACHE_ZERO_CANDIDATE] === true);
							const cacheWatermark = cacheOnly ? (officialValues?.[PROJECTION_CACHE_WATERMARK] ?? projectionCacheCutSignature(sessionProjections, persistedHeader, projectionCache)) : null;
							const admitted = rememberOfficialRead(readCache, sessionId, {
								revision, metadataKey, services: readServices,
								cacheOnly,
								zeroUsageUnverified,
								cacheAsOfSeq: officialValues?.[PROJECTION_CACHE_AS_OF_SEQ],
								cacheWatermark,
								diskPersistable,
								bytes: compactInfoBytes(compactInfo) + (JSON.stringify(cachedValues) || "").length + 512,
								warnings: readWarnings.map(row => ({ ...row })),
								value: structuredClone({ info: compactInfo, officialValues: cachedValues, cacheOnly, officialSource: officialSource ? {
									header: officialSource.header, source: officialSource.source, inheritedEventCount: officialSource.inheritedEventCount
								} : null })
							});
							if (admitted) {
								activeCacheEntry = readCache.entries.get(sessionId) || null;
								if (diskPersistable) diskCacheDirty = true;
							} else {
								allSessionsAdmittedToReadCache = false;
							}
						} else {
							allSessionsAdmittedToReadCache = false;
						}
					} else if (!(liveSession && Number.isSafeInteger(liveSession.seq) && officialSource && info && !info.partial && !info.stale &&
						readWarnings.every(row => row.code.startsWith("OFFICIAL_") && row.code.endsWith("_USED")))) {
						allSessionsAdmittedToReadCache = false;
					}
					warnings.push(...readWarnings);
				}
				if (officialSource && !info) {
					const fallbackParent = firstString(entry?.identity?.parentSession);
					const fallbackSeed = Number.isSafeInteger(entry?.identity?.seedLength) && entry.identity.seedLength >= 0 ? entry.identity.seedLength : null;
					info = {
						times: [], lastTime: null, model: null, providerId: "unknown", accountType: "api", usages: [], slotStats: [],
						origin: firstString(entry?.identity?.origin) ?? (fallbackParent ? "subagent" : null),
						activityTimes: [],
						parentSession: fallbackParent, seedLength: fallbackSeed, inheritedEventCount: 0,
						stats: null, partial: false, stale: false, missing: false, unavailable: true
					};
					warnings.push({ code: "OFFICIAL_SESSION_DERIVE_EMPTY", sessionId, message: "official session events produced no derivable statistics; session was marked partial" });
				}
				if (!info && !officialSource && officialValues) {
					info = infoFromProjectionValues(officialValues, entry, warnings, sessionId);
					if (objectRecord(officialValues.sessionStats)) statsRow = officialValues.sessionStats;
					const officialUsage = normalizeProjectionUsage(officialValues.tokenUsage);
					if (officialUsage) usageTotals = {
						uncachedInputTokens: officialUsage.uncached, outputTokens: officialUsage.output,
						cacheReadTokens: officialUsage.cacheRead, cacheWriteTokens: officialUsage.cacheWrite
					};
				}
				if (!officialSource && !officialValues) try {
					// Retain fairness between cached sessions as well as within the
					// bounded asynchronous legacy reader/replay.
					await new Promise((resolve) => setImmediate(resolve));
					info = await sessionInfo(home, sessionId);
				} catch (err) {
					const message = err?.message || String(err);
					const budgetExceeded = err?.code === "SESSION_LOG_BUDGET_EXCEEDED";
					console.warn(`[dsh-stats] 会话 ${sessionId} 日志解码失败（使用 projection cache）:`, message);
					warnings.push({ code: budgetExceeded ? err.code : "SESSION_DECODE_FAILED", sessionId, message });
					// Recover lifecycle metadata that does not depend on reading the
					// bounded log. Without it a fork over budget would be treated as a
					// root session and could borrow its parent's seed usage.
					const fallbackParent = firstString(entry?.identity?.parentSession);
					const fallbackSeed = Number.isSafeInteger(entry?.identity?.seedLength) && entry.identity.seedLength >= 0 ? entry.identity.seedLength : null;
					info = {
						times: [], lastTime: null, model: null, providerId: "unknown", accountType: "api", usages: [], slotStats: [],
						origin: firstString(entry?.identity?.origin) ?? (fallbackParent ? "subagent" : null),
						activityTimes: [],
						parentSession: fallbackParent, seedLength: fallbackSeed, inheritedEventCount: 0,
						stats: null, partial: false, stale: false, missing: false, unavailable: true,
						// A budget failure cannot provide a log watermark, but the
						// projection cache is still an explicit, partial fallback.
						// Other decode failures keep the previous conservative behavior.
						...(budgetExceeded ? { lastSeq: -1, projectionOnly: true } : {})
					};
				}
				if (entry && info && info.lastSeq >= 0) {
					const rows = objectRecord(entry.rows);
					const versioned = (row) => objectRecord(row) && (Object.prototype.hasOwnProperty.call(row, "ver") || Object.prototype.hasOwnProperty.call(row, "seq"));
					if (versioned(rows?.sessionListMetadata) && rows.sessionListMetadata.seq !== info.lastSeq) {
						meta = {};
						lastPromptAt = null;
						rawLastPromptAt = null;
					}
					if (versioned(rows?.title) && rows.title.seq !== info.lastSeq) title = null;
				}
				if (officialValues) {
					if (objectRecord(officialValues.sessionStats)) statsRow = officialValues.sessionStats;
					const officialUsage = normalizeProjectionUsage(officialValues.tokenUsage);
					if (officialUsage) usageTotals = { uncachedInputTokens: officialUsage.uncached, outputTokens: officialUsage.output,
						cacheReadTokens: officialUsage.cacheRead, cacheWriteTokens: officialUsage.cacheWrite };
					if (officialValues.title === null || typeof officialValues.title === "string") title = officialValues.title;
					meta = objectRecord(officialValues.sessionListMetadata) || meta;
					if (Number.isFinite(meta.lastPromptAt) && meta.lastPromptAt >= 0) lastPromptAt = meta.lastPromptAt;
				}
				const sourceHeader = officialSource?.header || info?.header || null;
				// On rc6/older hosts the official projection service may be absent,
				// leaving only the persisted cache row. Recover its route buckets for
				// missing logs, but retain the missing/partial markers and never treat
				// an archived fork as attributable without its own log.
				if (!officialSource && !officialValues && info?.missing && entry && info.usages.length === 0) {
					const routeValue = routeProjectionValueFromEntry(entry, sessionId, sourceHeader, warnings, projectionDomainVersion);
					if (routeValue) {
						const routeInfo = infoFromProjectionValues({ statsRoute: routeValue }, entry, warnings, sessionId);
						info = {
							...routeInfo,
							missing: true,
							stale: info.stale,
							unavailable: info.unavailable,
							seqGap: info.seqGap,
							futureVersion: info.futureVersion,
							unknownSeed: info.unknownSeed,
							lastSeq: info.lastSeq,
							header: info.header
						};
						warnings.push({ code: "SESSION_ROUTE_PROJECTION_FALLBACK", sessionId, message: "model routes came from the persisted projection cache because the session log was missing" });
					}
				}
				if (createdAt === null && Number.isFinite(sourceHeader?.createdAt) && sourceHeader.createdAt >= 0) createdAt = sourceHeader.createdAt;
				if (lastPromptAt === null && Number.isFinite(sourceHeader?.lastPromptAt) && sourceHeader.lastPromptAt >= 0) lastPromptAt = sourceHeader.lastPromptAt;
				const cwd = firstString(entry?.identity?.cwd, sourceHeader?.cwd, cwdFallback);
				const projectionInvalid = (rawTitle !== undefined && rawTitle !== null && typeof rawTitle !== "string")
					|| (rawCreatedAt !== undefined && rawCreatedAt !== null && createdAt === null)
					|| (rawLastPromptAt !== undefined && rawLastPromptAt !== null && lastPromptAt === null)
					|| (entry?.identity?.cwd !== undefined && entry?.identity?.cwd !== null && typeof entry.identity.cwd !== "string");
				const archived = archivedSet.has(sessionId);
				if (["sessionPersistence", "sessionQuery", "sessionData"].includes(officialSource?.source)) warnings.push({ code: "OFFICIAL_SOURCE_USED", sessionId, message: `session events loaded through ${officialSource.source}` });
				if (!officialSource && entry && !cacheOnly) {
					const checkpoint = projectionCheckpoint(entry, sessionId, sourceHeader, warnings, projectionDomainVersion);
					const rawRows = objectRecord(entry.rows);
					const hasVersionedRows = rawRows && Object.values(rawRows).some((row) => objectRecord(row) && (Object.prototype.hasOwnProperty.call(row, "ver") || Object.prototype.hasOwnProperty.call(row, "seq")));
					if (Object.keys(checkpoint).length > 0) {
						// A versioned cache is authoritative only at the exact observed log
						// watermark. Never combine a stale row with a newer log prefix.
						statsRow = null;
						usageTotals = null;
						for (const row of Object.values(checkpoint)) if (info.lastSeq >= 0 && row.seq > info.lastSeq) {
							warnings.push({ code: "SESSION_CACHE_AHEAD_OF_LOG", sessionId, message: "projection cache watermark was ahead of the session log and was ignored" });
							break;
						}
						for (const [key, row] of Object.entries(checkpoint)) if (info.lastSeq >= 0 && row.seq !== info.lastSeq) {
							warnings.push({ code: "SESSION_CACHE_STALE", sessionId, message: `projection row ${key} was at seq ${row.seq}, log ended at seq ${info.lastSeq}` });
						}
						const checkedStats = checkpoint.sessionStats;
						const checkedUsage = checkpoint.tokenUsage;
						if (checkedStats && (info.lastSeq < 0 || checkedStats.seq === info.lastSeq)) statsRow = objectRecord(checkedStats.val) || statsRow;
						if (checkedUsage && (info.lastSeq < 0 || checkedUsage.seq === info.lastSeq)) usageTotals = objectRecord(checkedUsage.val?.totals) || usageTotals;
					} else if (hasVersionedRows) {
						// A versioned cache that failed validation must never fall back to
						// its unvalidated value. Legacy rows without ver/seq remain readable
						// for rc6 fixtures and are handled by the compatibility path above.
						statsRow = null;
						usageTotals = null;
					}
				}
				if (info.seqGap || info.futureVersion || info.unknownSeed) {
					// A discontinuous or unknown-format log cannot establish a safe
					// watermark. Keep the session visible as partial, but exclude all
					// untrusted cache-derived usage from the primary totals.
					statsRow = null;
					usageTotals = null;
				}
				if (info.seqGap) warnings.push({ code: "SESSION_SEQ_GAP", sessionId, message: "session log sequence had a gap; cache values were not trusted" });
				if (info.unknownSeed) warnings.push({ code: "SESSION_SEED_BOUNDARY_UNKNOWN", sessionId, message: "inherited event boundary could not be recovered; unattributable usage was excluded" });
				if (info.futureVersion) warnings.push({ code: "SESSION_FORMAT_VERSION_UNSUPPORTED", sessionId, message: `session log format version ${String(info.formatVersion ?? sourceHeader?.version ?? "unknown")} is newer than this plugin` });
				// token 口径统一走日志 usages（已按 seedLength 过滤 fork 继承、按 turn:step 去重），
				// 与 slotUsage / 趋势页 / 成本完全一致。不用 projcache usageTotals：它把 fork
				// 子代理继承的父上下文 cacheRead 也计入了，导致总览页与趋势页不一致。
				let totalUncached = 0, totalOutput = 0, totalCacheRead = 0, totalCacheWrite = 0, totalReasoning = 0;
				for (const u of info.usages) {
					totalUncached += u.uncached || 0;
					totalOutput += u.output || 0;
					totalCacheRead += u.cacheRead || 0;
					totalCacheWrite += u.cacheWrite || 0;
					totalReasoning += u.reasoning || 0;
				}
				const projectionUsage = {
					uncached: nonNegativeNumber(usageTotals?.uncachedInputTokens),
					output: nonNegativeNumber(usageTotals?.outputTokens),
					cacheRead: nonNegativeNumber(usageTotals?.cacheReadTokens),
					cacheWrite: nonNegativeNumber(usageTotals?.cacheWriteTokens),
					reasoning: 0
				};
				const projectionTokens = projectionUsage.uncached + projectionUsage.output + projectionUsage.cacheRead + projectionUsage.cacheWrite;
				const effectiveParentSession = info.parentSession ?? firstString(entry?.identity?.parentSession, meta?.parentSession);
				const inheritedUsage = effectiveParentSession !== null || info.inheritedEventCount > 0 || info.seedLength > 0;
				// A complete log establishes an authoritative zero. Missing fork logs
				// cannot establish ownership of the official seed-inclusive totals.
				const usedProjectionUsage = info.usages.length === 0 && projectionTokens > 0 && !inheritedUsage &&
					(info.missing || info.unavailable || info.partial || info.cacheOnly);
				// 已归档且没有自身 usage 的 fork，其 projection token 只是父会话继承快照。
				// 这通常是已删除/不可恢复的 fork，无法可靠归属，整条记录从统计中舍弃。
				const cacheOnlyArchived = archived && info.missing && info.usages.length === 0 && usedProjectionUsage;
				const cacheOnlyFork = archived && effectiveParentSession !== null && info.missing && info.cacheOnly;
				if (cacheOnlyFork || (archived && effectiveParentSession !== null && info.usages.length === 0 && projectionTokens > 0) || cacheOnlyArchived) {
					warnings.push({ code: "SESSION_ORPHAN_FORK_DISCARDED", sessionId, message: "archived fork had no own usage; inherited projection tokens were excluded from statistics" });
					return null;
				}
				if (info.missing) warnings.push({ code: "SESSION_LOG_MISSING", sessionId, message: "session log was not found; projection cache was used where available" });
				if (info.partial) warnings.push({ code: "SESSION_LOG_PARTIAL", sessionId, message: "session log was incomplete or malformed; only valid committed records were used" });
				if (info.stale) warnings.push({ code: "SESSION_LOG_STALE", sessionId, message: info.readError || "cached session snapshot was used" });
				if (projectionInvalid) warnings.push({ code: "SESSION_METADATA_INVALID", sessionId, message: "invalid projection metadata was ignored" });
				if (usedProjectionUsage) {
					totalUncached = projectionUsage.uncached; totalOutput = projectionUsage.output;
					totalCacheRead = projectionUsage.cacheRead; totalCacheWrite = projectionUsage.cacheWrite;
					warnings.push({ code: "SESSION_USAGE_FALLBACK", sessionId, message: "token usage came from the projection cache and may include inherited fork context" });
					if (info.projectionOnly) warnings.push({ code: "SESSION_CACHE_WATERMARK_UNKNOWN", sessionId, message: "session log exceeded its budget; projection totals were used without a verified log watermark" });
				}
				const eventStats = info.stats || statsRow || {};
				const raw = {
					turns: nonNegativeNumber(eventStats.turns), steps: nonNegativeNumber(eventStats.steps),
					llmMs: nonNegativeNumber(eventStats.llmMs), toolMs: nonNegativeNumber(eventStats.toolMs),
					ttftMs: nonNegativeNumber(eventStats.ttftMs), ttftSteps: nonNegativeNumber(eventStats.ttftSteps),
					decodeMs: nonNegativeNumber(eventStats.decodeMs), decodeTokens: nonNegativeNumber(eventStats.decodeTokens),
					uncached: totalUncached, output: totalOutput,
					cacheRead: totalCacheRead, cacheWrite: totalCacheWrite,
					reasoning: totalReasoning
				};
				const updatedTimes = [info.lastTime, lastPromptAt, createdAt]
					.filter((value) => Number.isFinite(value) && value >= 0);
				const updatedAt = updatedTimes.length > 0 ? Math.max(...updatedTimes) : null;
				const derivedKey = !overridePricing
					? pricingFingerprint + "\u0000" + (usedProjectionUsage ? JSON.stringify([updatedAt, projectionUsage]) : "u")
					: null;
				const cachedDerived = activeCacheEntry && derivedKey !== null && activeCacheEntry.derived?.key === derivedKey
					? activeCacheEntry.derived
					: null;
				let rawPerSlot = null;
				let perSlotUsage;
				if (cachedDerived) {
					perSlotUsage = cachedDerived.perSlotUsage;
				} else if (usedProjectionUsage && updatedAt !== null) {
					perSlotUsage = [projectionSlotUsage(info, projectionUsage, updatedAt, priceEngine)];
				} else if (overridePricing) {
					perSlotUsage = slotUsages(info.usages, priceEngine, { onRaw: (rows) => { rawPerSlot = rows; } });
				} else {
					perSlotUsage = slotUsages(info.usages, priceEngine);
				}
				const modelUsage = cachedDerived ? cachedDerived.modelUsage : modelUsages(perSlotUsage);
				const primaryIdentity = rawIdentity(info.providerId, info.model, info.accountType, updatedAt);
				const sessionCost = cachedDerived ? cachedDerived.sessionCost : summarizeCostsCny(perSlotUsage.map((row) => row.cost));
				const slots = cachedDerived ? cachedDerived.slots : (info.precomputedSlots ?? slotDurations(info.activityTimes ?? info.times));
				const intervals = cachedDerived ? cachedDerived.intervals : (info.precomputedIntervals ?? activityIntervals(info.activityTimes ?? info.times));
				if (activeCacheEntry && derivedKey !== null && !cachedDerived) {
					activeCacheEntry.derived = { key: derivedKey, perSlotUsage, modelUsage, sessionCost, slots, intervals };
				}
				const session = {
					id: sessionId,
					title: title ?? null,
					updatedAt,
					createdAt,
					model: info.model ?? null,
					...identityFields(primaryIdentity),
					modelUsage,
					cost: sessionCost,
					archived,
					blank: meta?.blank === true,
					subagent: info.origin === "subagent",
					origin: info.origin ?? null,
						parentSession: effectiveParentSession ?? null,
					seedLength: info.seedLength ?? null,
					calls: info.usages.reduce((sum, usage) => sum + (usage.count ?? 1), 0),
					stats: raw,
					durMs: raw.llmMs + raw.toolMs,
					slots,
					slotStats: info.slotStats || [],
					slotUsage: perSlotUsage,
						quality: info.stale ? "stale" : (info.partial || info.missing || info.unavailable || usedProjectionUsage || projectionInvalid) ? "partial" : "exact",
					cwd
				};
				Object.defineProperty(session, "_intervals", { value: intervals, enumerable: false });
				if (rawPerSlot) Object.defineProperty(session, "_rawSlotUsage", { value: rawPerSlot, enumerable: false });
				return session;
			};
				const processTasks = async (tasks, limit = SESSION_PROCESS_CONCURRENCY) => {
					const results = new Array(tasks.length);
					let cursor = 0;
					const worker = async () => {
						for (;;) {
							const index = cursor++;
							if (index >= tasks.length) return;
							const task = tasks[index];
							results[index] = await processSession(task.sessionId, task.cwdFallback);
						}
					};
					const workers = Math.min(Math.max(1, limit), tasks.length);
					await Promise.all(Array.from({ length: workers }, () => worker()));
					return results;
				};

				// Collect all owned and stray session tasks up front so small
				// workspaces share the same bounded worker pool instead of
				// serializing one workspace at a time.
				const tasks = [];
				const workspaceSlices = [];
				for (const { wsId, ws, sessionIds } of workspaceEntries) {
					const start = tasks.length;
					for (const sessionId of sessionIds) {
						if (ownerBySession.get(sessionId) !== wsId) continue;
						seen.add(sessionId);
						tasks.push({ sessionId, cwdFallback: ws.path });
					}
					workspaceSlices.push({ wsId, ws, start, end: tasks.length });
				}
				const strayStart = tasks.length;
				for (const sessionId of Object.keys(sessionsTable)) {
					if (seen.has(sessionId)) continue;
					seen.add(sessionId);
					tasks.push({ sessionId, cwdFallback: null });
				}

				// When every session has a verified persisted revision (or live seq)
				// and pricing/workspaces/archived state match the previous completed
				// snapshot, skip re-processing all sessions and return immediately.
				let snapshotCanStore = false;
				let snapshotTaskRevisions = null;
				let snapshotPersistedIndices = null;
				const tableMetaKey = (id) => {
					const row = sessionsTable[id];
					return JSON.stringify([
						projectionDomainVersion,
						row?.identity,
						row?.rows?.title,
						row?.rows?.sessionListMetadata,
						row?.rows?.sessionStats?.seq,
						row?.rows?.tokenUsage?.seq
					]);
				};
				const buildSnapshotSignature = (revs) => JSON.stringify([
					home,
					pricingFingerprint,
					projectionDomainVersion ?? null,
					projectionChangeGen.get(this) || 0,
					new Date().getTimezoneOffset(),
					workspaceEntries.map((w) => [w.wsId, w.ws.title, w.ws.path, w.sessionIds]),
					[...archivedSet].sort(),
					revs
				]);
				if (!overridePricing && warnings.length === 0 && canUsePersistedRevision && tasks.length > 0 && persistedSnapshotsById.size > 0) {
					let cacheable = true;
					let lookupAllowed = true;
					const taskRevisions = new Array(tasks.length);
					const persistedIndices = [];
					for (let i = 0; i < tasks.length; i++) {
						const id = tasks[i].sessionId;
						let live;
						try { live = sessionsService?.get?.(id); } catch { cacheable = false; break; }
						if (live) {
							if (!Number.isSafeInteger(live.seq)) { cacheable = false; break; }
							let liveProjValues = null;
							const readLiveCut = typeof sessionProjections?.getProjections === "function" ? sessionProjections.getProjections
								: typeof sessionProjections?.snapshot === "function" ? sessionProjections.snapshot : null;
							if (readLiveCut) {
								try {
									const cut = readLiveCut.call(sessionProjections, live, ["title", "sessionListMetadata"]);
									liveProjValues = cut?.values ? [cut.values.title ?? null, cut.values.sessionListMetadata ?? null] : null;
								} catch {
									cacheable = false;
									break;
								}
							}
							taskRevisions[i] = JSON.stringify([
								"L", id, live.seq,
								live.header?.updatedAt ?? null,
								live.header?.lastPromptAt ?? null,
								live.header?.title ?? null,
								live.header?.cwd ?? null,
								liveProjValues,
								tableMetaKey(id)
							]);
						} else {
							const snap = persistedSnapshotsById.get(id);
							const rev = snap ? officialRevisionKey(snap.revision, snap.header) : null;
							if (!rev) { cacheable = false; break; }
							const metaKey = tableMetaKey(id);
							persistedIndices.push({ index: i, id, rev, metaKey });
							const cachedEntry = readCache.entries.get(id);
							let projWatermark = "";
							if (cachedEntry?.cacheOnly) {
								if (cachedEntry.zeroUsageUnverified) {
									lookupAllowed = false;
								} else if (typeof projectionCache?.recordFor === "function" || typeof sessionProjections?.getProjectionsFromCache === "function") {
									const sig = projectionCacheCutSignature(sessionProjections, snap.header, projectionCache);
									if (sig === null || sig !== cachedEntry.cacheWatermark) {
										lookupAllowed = false;
									} else {
										projWatermark = sig;
									}
								}
							}
							taskRevisions[i] = `P:${id}:${rev}:${projWatermark}:${metaKey}`;
						}
					}
					if (cacheable) {
						snapshotCanStore = true;
						snapshotTaskRevisions = taskRevisions;
						snapshotPersistedIndices = persistedIndices;
						if (lookupAllowed) {
							const lookupSignature = buildSnapshotSignature(taskRevisions);
							const cachedSnap = aggregateSnapshotCache.get(this);
							if (cachedSnap && cachedSnap.signature === lookupSignature &&
								readServices.every((service, index) => service === cachedSnap.services[index]) &&
								tasks.every((task) => sessionsService?.get?.(task.sessionId) || readCache.entries.has(task.sessionId))) {
								for (const task of tasks) touchOfficialRead(readCache, task.sessionId);
								if (cachedSnap.result.cost.unpricedTokens > 0 && this._pricingAuto && Date.now() >= (this._pricingAutoAt || 0)) {
									void priceStore.refresh({ unknown: true });
								}
								return {
									...cachedSnap.result,
									meta: { ...cachedSnap.result.meta, generatedAt: Date.now() }
								};
							}
						}
					}
				}
				if (!overridePricing) aggregateSnapshotCache.delete(this);

				const processed = await processTasks(tasks);

				const projects = [];
				for (const { wsId, ws, start, end } of workspaceSlices) {
				const sessions = [];
				const agg = emptyRaw();
				let lastActiveAt = null;
				let subagentCount = 0;

					for (let index = start; index < end; index++) {
						const s = processed[index];
						if (!s || s.blank) continue;
					addRaw(agg, s.stats);
					sessions.push(s);
					if (s.subagent) subagentCount++;
					if (s.updatedAt != null && (lastActiveAt == null || s.updatedAt > lastActiveAt)) lastActiveAt = s.updatedAt;
				}

				sessions.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
				projects.push({
					id: wsId,
					name: ws.title || basename(ws.path) || "?",
					path: ws.path || "",
					sessionCount: sessions.length,
					subagentCount,
					lastActiveAt,
					stats: agg,
					cost: mergeCostSummariesCny(sessions.map((session) => session.cost)),
					sessions
				});
			}

			// 未归入任何工作区的会话：按 cwd 分组兜底（与客户端近似模式一致）；
				// cwd 与已有项目路径相同时合并进去，避免出现两个同名项目。
				const strayByCwd = new Map();
				for (let index = strayStart; index < processed.length; index++) {
					const s = processed[index];
					if (!s || s.blank) continue;
				const cwd = s.cwd || "(uncategorized)";
				if (!strayByCwd.has(cwd)) strayByCwd.set(cwd, []);
				strayByCwd.get(cwd).push(s);
			}
			const projectByPath = new Map();
			for (const p of projects) if (p.path && !projectByPath.has(p.path)) projectByPath.set(p.path, p);
			strayByCwd.forEach((sessions, cwd) => {
				const existing = projectByPath.get(cwd);
				const target = existing ?? {
					id: "cwd-" + cwd,
					name: cwd === "(uncategorized)" ? cwd : basename(cwd) || "?",
					path: cwd,
					sessionCount: 0,
					subagentCount: 0,
					lastActiveAt: null,
					stats: emptyRaw(),
					sessions: []
				};
				if (!existing) {
					projects.push(target);
					if (cwd) projectByPath.set(cwd, target);
				}
				sessions.forEach((s) => {
					target.sessions.push(s);
					if (s.subagent) target.subagentCount++;
					addRaw(target.stats, s.stats);
					if (s.updatedAt != null && (target.lastActiveAt == null || s.updatedAt > target.lastActiveAt)) target.lastActiveAt = s.updatedAt;
				});
				target.sessionCount = target.sessions.length;
				target.sessions.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
				target.cost = mergeCostSummariesCny(target.sessions.map((session) => session.cost));
			});
			projects.sort((a, b) => (b.lastActiveAt || 0) - (a.lastActiveAt || 0));
			const cost = mergeCostSummariesCny(projects.map((project) => project.cost));
			// Automatic checks share the startup gate: an early aggregate with unpriced
			// usage must not download before the first-check delay has elapsed.
			if (!overridePricing && cost.unpricedTokens > 0 && this._pricingAuto && Date.now() >= (this._pricingAutoAt || 0)) void priceStore.refresh({ unknown: true });

			const projectIndex = new Map();
			// Colors are assigned by stable project id order, not by activity order:
			// a project becoming active must not recolor every other project.
			[...projects].sort((a, b) => String(a.id).localeCompare(String(b.id))).forEach((p, i) => projectIndex.set(p.id, i));

			// 时间线：先合并同项目并发会话区间，再按槽切分，避免父/子代理重叠计时。
			const daysMap = new Map();
			for (const p of projects) {
				const intervals = p.sessions.flatMap((s) => s._intervals || []).sort((a, b) => a[0] - b[0]);
				const merged = [];
				for (const interval of intervals) {
					const last = merged[merged.length - 1];
					if (last && interval[0] <= last[1]) last[1] = Math.max(last[1], interval[1]);
					else merged.push([...interval]);
				}
				const projectSlots = new Map();
				for (const [start, end] of merged) {
					let cursor = start;
					while (cursor < end) {
						const date = localDayKey(cursor);
						const slotOfDay = Math.floor(minutesOfDay(cursor) / SLOT_MINUTES);
						let lo = cursor, hi = Math.min(end, cursor + SLOT_MS);
						while (hi - lo > 1) {
							const mid = Math.floor((lo + hi) / 2);
							if (localDayKey(mid) === date && Math.floor(minutesOfDay(mid) / SLOT_MINUTES) === slotOfDay) lo = mid;
							else hi = mid;
						}
						const key = date + "\u0000" + slotOfDay;
						projectSlots.set(key, (projectSlots.get(key) || 0) + hi - cursor);
						cursor = hi;
					}
				}
				for (const [key, ms] of projectSlots) {
					const [date, slotOfDayText] = key.split("\u0000");
					const slotOfDay = Number(slotOfDayText);
					let day = daysMap.get(date);
					if (!day) { day = { date, dayTotalMs: 0, slotBlocks: [] }; daysMap.set(date, day); }
					day.dayTotalMs += ms;
					day.slotBlocks.push({ slot: slotOfDay, projectId: p.id, name: p.name, colorIndex: projectIndex.get(p.id), ms });
				}
			}
			const days = [...daysMap.values()].sort((a, b) => (a.date < b.date ? -1 : 1));
			days.forEach((d) => d.slotBlocks.sort((a, b) => a.slot - b.slot));

			const warningSummary = finalizeWarnings(warnings);
			const hostScope = hostScopeOf(home);
			const result = {
				projects,
				cost,
				timeline: { slotMinutes: SLOT_MINUTES, days },
					meta: { schemaVersion: STATS_SCHEMA_VERSION, source: "host", ...(hostScope ? { hostScope } : {}), generatedAt: Date.now(), pricingVersion: priceEngine.catalog.version, pricingFingerprint, degraded: warningSummary.unique.some((warning) => !/^OFFICIAL_.*_USED$/.test(warning.code)), warnings: warningSummary.warnings }
			};
			if (!overridePricing && snapshotCanStore && allSessionsAdmittedToReadCache && !result.meta.degraded) {
				let storeable = true;
				for (const item of snapshotPersistedIndices) {
					const entry = readCache.entries.get(item.id);
					let projWatermark = "";
					if (entry?.cacheOnly) {
						if (entry.zeroUsageUnverified || typeof entry.cacheWatermark !== "string") { storeable = false; break; }
						projWatermark = entry.cacheWatermark;
					}
					snapshotTaskRevisions[item.index] = `P:${item.id}:${item.rev}:${projWatermark}:${item.metaKey}`;
				}
				if (storeable) {
					aggregateSnapshotCache.set(this, { signature: buildSnapshotSignature(snapshotTaskRevisions), services: readServices, result });
				}
			}
			if (!overridePricing && persistence) {
				// Prune deleted sessions from the revision cache so removed
				// sessions are also garbage-collected from the disk cache even
				// when no remaining session changed.
				const deletedIds = [];
				for (const [id, entry] of readCache.entries) {
					if (entry.diskPersistable && !seen.has(id)) deletedIds.push(id);
				}
				if (deletedIds.length > 0) {
					for (const id of deletedIds) forgetOfficialRead(readCache, id);
					diskCacheDirty = true;
				}
				if (diskCacheDirty) {
					const diskEntries = new Map();
					for (const [id, entry] of readCache.entries) {
						if (!entry.diskPersistable || !seen.has(id)) continue;
						diskEntries.set(id, {
							revision: entry.revision,
							metadataKey: entry.metadataKey,
							cacheOnly: entry.cacheOnly === true,
							cacheAsOfSeq: entry.cacheAsOfSeq,
							warnings: entry.warnings,
							value: entry.value
						});
					}
					if (diskEntries.size > 0 || diskCacheHasPersisted.get(readCache) === true) {
						diskCacheHasPersisted.set(readCache, diskEntries.size > 0);
						scheduleDiskCacheSave(home, diskEntries);
					}
				}
			}
			return result;
			};
				if (overridePricing) return run();
				const promise = run();
				if (!flights) { flights = new Map(); aggregateInflight.set(this, flights); }
				flights.set(flightKey, promise);
				try { return await promise; } finally {
					flights.delete(flightKey);
					if (!flights.size) aggregateInflight.delete(this);
				}
		}

		async pricing(request = { action: "status" }) {
			const store = pricingStore(this, dshHome(this.ctx));
			if (request.action === "refresh") return store.refresh({ force: true });
			if (request.action === "rollback") return store.rollback(request.version, request.revision);
			if (request.action === "preview" || request.action === "save") {
				const overrides = JSON.parse(request.overridesJson);
				if (request.action === "save") return store.save({ revision: request.revision, autoUpdate: request.autoUpdate, overrides, fingerprint: request.fingerprint });
				const engine = store.snapshot(), fingerprint = store.fingerprint;
				const before = await this.aggregate(engine);
				const after = repriceSnapshot(before, pricing.createPricing(engine.catalog, overrides));
				if (store.status().fingerprint !== fingerprint) throw new Error("pricing-settings-conflict");
				const changed = [];
				const old = new Map(before.projects.flatMap(p => p.sessions).map(s => [s.id, s]));
				for (const session of after.projects.flatMap(p => p.sessions)) {
					const previous = old.get(session.id);
					if (previous && JSON.stringify(previous.cost) !== JSON.stringify(session.cost)) changed.push({ sessionId: session.id, updatedAt: session.updatedAt, before: previous.cost, after: session.cost });
				}
				return { ...store.status(), previewJson: JSON.stringify({ changed, before: before.cost, after: after.cost }) };
			}
			if (request.action !== "status") throw new Error("pricing-action-invalid");
			return store.status();
		}

		async providers() {
			const res = await providerViews(this, this.ctx || {});
			const hostScope = hostScopeOf(dshHome(this.ctx));
			return hostScope ? { ...res, hostScope } : res;
		}

		async account(force = false) {
			return collectAccounts(this, this.ctx || {}, { force: force === true });
		}

		async alerts(request = { action: "get" }) {
			return balanceAlerts(dshHome(this.ctx), request);
		}

		async budget(request = { action: "get" }) {
			return monthlyBudget(dshHome(this.ctx), request);
		}

		async current() {
			const state = balanceState(this);
			const now = Date.now();
			// A cached timestamp from the future (clock step back) cannot establish
			// freshness: the negative age would otherwise keep the cache alive forever.
			if (state.cache && now >= state.cache.at && now - state.cache.at < BALANCE_CACHE_MS) return state.cache.payload;
			if (state.inflight) return state.inflight;
			state.inflight = (async () => {
				try {
					const payload = await fetchDeepSeekBalance(credentialsService(this.ctx), globalThis.fetch, Date.now());
					state.cache = { at: Date.now(), payload };
					return payload;
				} catch (error) {
					const code = balanceErrorCode(error);
					if (code === "no-api-key") return unavailableBalancePayload(Date.now(), "unconfigured", code);
					if (state.cache?.payload) return staleBalancePayload(state.cache.payload, Date.now(), error);
					return unavailableBalancePayload(Date.now(), "error", code);
				} finally {
					state.inflight = null;
				}
			})();
			return state.inflight;
		}
	};
})();
export { StatsService, StatsService as default, fetchDeepSeekBalance, normalizeBalanceInfo };
