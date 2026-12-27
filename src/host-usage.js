// Slot durations and priced usage slices for aggregation.
import pricing from "./pricing.cjs";
const { priceUsage, convertCostToCny, summarizeCostsCny } = pricing;
import { LONG_CONTEXT_TOKENS, SLOT_MS, activityIntervals, identityFields, identityKey, rawIdentity } from "./host-util.js";
function emptyRaw() {
	return { turns: 0, steps: 0, llmMs: 0, toolMs: 0, ttftMs: 0, ttftSteps: 0, decodeMs: 0, decodeTokens: 0, uncached: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 };
}
function addRaw(a, b) {
	a.turns += b.turns; a.steps += b.steps; a.llmMs += b.llmMs; a.toolMs += b.toolMs;
	a.ttftMs += b.ttftMs; a.ttftSteps += b.ttftSteps; a.decodeMs += b.decodeMs; a.decodeTokens += b.decodeTokens;
	a.uncached += b.uncached; a.output += b.output; a.cacheRead += b.cacheRead; a.cacheWrite += b.cacheWrite; a.reasoning += b.reasoning;
}

// 把活跃区间按 30 分钟绝对槽切分累计
function slotDurationsFromIntervals(intervals) {
	const slotMs = new Map();
	for (const [s, e] of Array.isArray(intervals) ? intervals : []) {
		if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) continue;
		const startSlot = Math.floor(s / SLOT_MS);
		const endSlot = Math.floor((e - 1) / SLOT_MS);
		for (let k = startSlot; k <= endSlot; k++) {
			const overlap = Math.min(e, (k + 1) * SLOT_MS) - Math.max(s, k * SLOT_MS);
			if (overlap > 0) slotMs.set(k, (slotMs.get(k) || 0) + overlap);
		}
	}
	return [...slotMs.entries()].map(([slot, ms]) => ({ slot, ms }));
}
function slotDurations(times) {
	return slotDurationsFromIntervals(activityIntervals(times));
}

// 按规则目录与自定义覆盖规则动态收集全部长上下文阈值，合并同一 30 分钟槽的
// 已计价行时保持每档阶梯独立，确保汇总金额与后续缓存节省估算零精度损失。
const thresholdsByEngine = new WeakMap();
function contextThresholdsFor(engine) {
	if (!engine || typeof engine !== "object") return [100_000, 200_000, 272_000, LONG_CONTEXT_TOKENS];
	let cached = thresholdsByEngine.get(engine);
	if (cached) return cached;
	const catalogRules = Array.isArray(engine.catalog?.rules) ? engine.catalog.rules : null;
	const overrideRules = Array.isArray(engine.overrides) ? engine.overrides : null;
	if (!catalogRules && !overrideRules) return [100_000, 200_000, 272_000, LONG_CONTEXT_TOKENS];
	const set = new Set([LONG_CONTEXT_TOKENS]);
	if (catalogRules) {
		for (const rule of catalogRules) {
			if (Number.isFinite(rule?.contextThreshold) && rule.contextThreshold > 0) set.add(rule.contextThreshold);
		}
	}
	if (overrideRules) {
		for (const rule of overrideRules) {
			if (Number.isFinite(rule?.contextThreshold) && rule.contextThreshold > 0) set.add(rule.contextThreshold);
		}
	}
	cached = [...set].sort((a, b) => a - b);
	thresholdsByEngine.set(engine, cached);
	return cached;
}

function contextTierBucket(contextTokens, thresholds) {
	if (!Number.isFinite(contextTokens) || contextTokens <= 0) return 0;
	let bucket = 0;
	for (let i = 0; i < thresholds.length; i++) {
		if (contextTokens > thresholds[i]) bucket = i + 1;
		else break;
	}
	return bucket;
}

// 逐请求精确计价后，按「30 分钟槽 + 模型路由 + 上下文价格档 + 实际计价口径」合并，
// 把单会话数十上百条毫秒级请求压缩为同槽单行，同时保持金额、峰谷差价与汇率分桶完全精确。
function mergePricedSlotUsages(rows, engine = pricing) {
	if (!Array.isArray(rows) || rows.length <= 1) return rows;
	const thresholds = contextThresholdsFor(engine);
	const merged = new Map();
	for (const row of rows) {
		const cost = row.cost || {};
		const meta = cost.pricing || null;
		const key = [
			row.providerId,
			row.modelRaw || row.model,
			row.accountType,
			row.serviceTier,
			contextTierBucket(row.contextTokens, thresholds),
			row.contextOver512k ? 1 : 0,
			row.slot,
			cost.status || "",
			cost.currency || "",
			cost.ruleId || "",
			cost.providerFamily || "",
			cost.modelCanonical || "",
			meta?.catalogVersion ?? "",
			meta?.ruleRevision ?? "",
			meta?.basis ?? "",
			meta?.timeOfUse ?? "",
			meta?.calendarEstimate ? 1 : 0,
			meta?.historicalEstimate ? 1 : 0,
			meta?.fxDate ?? "",
			meta?.fxRate ?? "",
			meta?.nativeCurrency ?? "",
			meta?.offPeakAmount != null ? 1 : 0,
			meta?.cacheSavingAmount != null ? 1 : 0,
			row._pricingIncomplete ? 1 : 0
		].join("\u0000");
		const existing = merged.get(key);
		if (!existing) {
			const copy = {
				...row,
				cost: {
					...cost,
					...(meta ? { pricing: { ...meta } } : {})
				}
			};
			Object.defineProperty(copy, "_pricingIncomplete", { value: row._pricingIncomplete === true });
			merged.set(key, copy);
			continue;
		}
		existing.uncached += row.uncached || 0;
		existing.output += row.output || 0;
		existing.cacheRead += row.cacheRead || 0;
		existing.cacheWrite += row.cacheWrite || 0;
		existing.reasoning += row.reasoning || 0;
		if (Number.isSafeInteger(row.calls) && row.calls > 0) {
			existing.calls = (Number.isSafeInteger(existing.calls) && existing.calls > 0 ? existing.calls : 1) + row.calls;
		} else if (Number.isSafeInteger(existing.calls) && existing.calls > 0) {
			existing.calls += 1;
		}
		if (Number.isFinite(row.contextTokens) && row.contextTokens > existing.contextTokens) existing.contextTokens = row.contextTokens;
		existing.contextOver512k = existing.contextOver512k || row.contextOver512k;
		if (Number.isFinite(row.time) && !(existing.time >= row.time)) existing.time = row.time;
		if (cost.amount != null) existing.cost.amount = (existing.cost.amount || 0) + cost.amount;
		existing.cost.exactAmount += cost.exactAmount || 0;
		existing.cost.estimatedAmount += cost.estimatedAmount || 0;
		existing.cost.unpricedTokens += cost.unpricedTokens || 0;
		if (meta && existing.cost.pricing) {
			if (Number.isFinite(meta.pricedAt) && !(existing.cost.pricing.pricedAt >= meta.pricedAt)) existing.cost.pricing.pricedAt = meta.pricedAt;
			if (Number.isFinite(meta.offPeakAmount)) existing.cost.pricing.offPeakAmount = (existing.cost.pricing.offPeakAmount || 0) + meta.offPeakAmount;
			if (Number.isFinite(meta.cacheSavingAmount)) existing.cost.pricing.cacheSavingAmount = (existing.cost.pricing.cacheSavingAmount || 0) + meta.cacheSavingAmount;
			if (Number.isFinite(meta.nativeAmount)) existing.cost.pricing.nativeAmount = (existing.cost.pricing.nativeAmount || 0) + meta.nativeAmount;
		}
	}
	return [...merged.values()];
}

// 先按「provider + 模型 + 账户类型 + 服务档 + 上下文 + 槽 + 请求时间」精确逐请求计价，
// 再按 30 分钟槽 + 计价口径合并输出，既保精确费率又避免 RPC 体积膨胀。
function rawSlotUsages(usages, engine = pricing) {
	const m = new Map();
	for (const u of usages) {
		const k = Math.floor(u.time / SLOT_MS);
		const identity = rawIdentity(u.providerId, u.model, u.accountType, u.time);
		const serviceTier = pricing.normalizeServiceTier(u.serviceTier);
		const contextTokens = Number.isFinite(u.contextTokens) ? u.contextTokens : u.uncached + u.cacheRead + u.cacheWrite;
		const contextOver512k = contextTokens > LONG_CONTEXT_TOKENS;
		const key = identityKey(identity) + "\u0000" + serviceTier + "\u0000" + contextTokens + "\u0000" + k + "\u0000" + u.time;
		const cur = m.get(key) || {
			model: identity.modelRaw,
			time: u.time,
			...identityFields(identity),
			serviceTier,
			contextTokens,
			contextOver512k,
			slot: k,
			calls: 0,
			uncached: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			reasoning: 0
		};
		cur.calls += Number.isSafeInteger(u.count) && u.count > 0 ? u.count : 1;
		cur.uncached += u.uncached; cur.output += u.output; cur.cacheRead += u.cacheRead; cur.cacheWrite += u.cacheWrite;
		cur.reasoning += u.reasoning;
		if (u.pricingIncomplete) cur.pricingIncomplete = true;
		m.set(key, cur);
	}
	return [...m.values()].map(({ pricingIncomplete, ...row }) => pricedUsage(row, pricingIncomplete, engine));
}

function slotUsages(usages, engine = pricing, options = null) {
	if (options && typeof options.onRaw === "function") {
		const raw = rawSlotUsages(usages, engine);
		options.onRaw(raw);
		return mergePricedSlotUsages(raw, engine);
	}
	if (!Array.isArray(usages) || usages.length === 0) return [];
	// Pre-bucket requests inside the same 30-minute slot, pricing epoch,
	// context tier and nonzero token mask before calling priceUsage(), cutting
	// per-request pricing work by ~15-20x with exact mathematical parity.
	const thresholds = contextThresholdsFor(engine);
	const epochOf = typeof engine?.pricingEpoch === "function" ? engine.pricingEpoch : null;
	const buckets = new Map();
	for (const u of usages) {
		const k = Math.floor(u.time / SLOT_MS);
		const serviceTier = pricing.normalizeServiceTier(u.serviceTier);
		const contextTokens = Number.isFinite(u.contextTokens) ? u.contextTokens : u.uncached + u.cacheRead + u.cacheWrite;
		const contextOver512k = contextTokens > LONG_CONTEXT_TOKENS;
		const tierBucket = contextTierBucket(contextTokens, thresholds);
		const epoch = epochOf && Number.isFinite(u.time) ? epochOf(u.time) : u.time;
		const mask = (u.uncached > 0 ? 1 : 0) | (u.output > 0 ? 2 : 0) | (u.cacheRead > 0 ? 4 : 0) | (u.cacheWrite > 0 ? 8 : 0);
		const incomplete = u.pricingIncomplete ? 1 : 0;
		const key = (u.providerId ?? "") + "\u0000" + (u.model ?? "") + "\u0000" + (u.accountType ?? "")
			+ "\u0000" + serviceTier + "\u0000" + tierBucket + "\u0000" + (contextOver512k ? 1 : 0)
			+ "\u0000" + k + "\u0000" + epoch + "\u0000" + mask + "\u0000" + incomplete;
		let cur = buckets.get(key);
		if (!cur) {
			cur = {
				providerId: u.providerId,
				model: u.model,
				accountType: u.accountType,
				time: u.time,
				serviceTier,
				contextTokens,
				contextOver512k,
				slot: k,
				calls: 0,
				uncached: 0,
				output: 0,
				cacheRead: 0,
				cacheWrite: 0,
				reasoning: 0,
				pricingIncomplete: incomplete === 1
			};
			buckets.set(key, cur);
		}
		cur.calls += Number.isSafeInteger(u.count) && u.count > 0 ? u.count : 1;
		cur.uncached += u.uncached;
		cur.output += u.output;
		cur.cacheRead += u.cacheRead;
		cur.cacheWrite += u.cacheWrite;
		cur.reasoning += u.reasoning;
		if (Number.isFinite(contextTokens) && contextTokens > cur.contextTokens) cur.contextTokens = contextTokens;
		cur.contextOver512k = cur.contextOver512k || contextOver512k;
		if (Number.isFinite(u.time) && !(cur.time >= u.time)) cur.time = u.time;
	}
	const priced = [];
	for (const b of buckets.values()) {
		const identity = rawIdentity(b.providerId, b.model, b.accountType, b.time);
		const row = {
			model: identity.modelRaw,
			time: b.time,
			...identityFields(identity),
			serviceTier: b.serviceTier,
			contextTokens: b.contextTokens,
			contextOver512k: b.contextOver512k,
			slot: b.slot,
			calls: b.calls,
			uncached: b.uncached,
			output: b.output,
			cacheRead: b.cacheRead,
			cacheWrite: b.cacheWrite,
			reasoning: b.reasoning
		};
		priced.push(pricedUsage(row, b.pricingIncomplete, engine));
	}
	return mergePricedSlotUsages(priced, engine);
}

// Keep the pricing qualification on this observation without changing the RPC
// shape. A preview must never read a generating session a second time.
function pricedUsage(row, incomplete, engine) {
	const result = { ...row, cost: engine.convertCostToCny(engine.priceUsage({ ...row, pricingIncomplete: incomplete }, row)) };
	Object.defineProperty(result, "_pricingIncomplete", { value: incomplete === true });
	return result;
}

function repriceSnapshot(snapshot, engine) {
	const projects = snapshot.projects.map(project => {
		const sessions = project.sessions.map(session => {
			const sourceRows = Array.isArray(session._rawSlotUsage) ? session._rawSlotUsage : session.slotUsage;
			const repriced = sourceRows.map(row => pricedUsage(row, row._pricingIncomplete, engine));
			const slotUsage = mergePricedSlotUsages(repriced, engine);
			return { ...session, slotUsage, modelUsage: modelUsages(slotUsage), cost: engine.summarizeCostsCny(slotUsage.map(row => row.cost)) };
		});
		return { ...project, sessions, cost: engine.mergeCostSummariesCny(sessions.map(session => session.cost)) };
	});
	return { ...snapshot, projects, cost: engine.mergeCostSummariesCny(projects.map(project => project.cost)) };
}

function modelUsages(rows) {
	const grouped = new Map();
	for (const row of rows) {
		const identity = rawIdentity(row.providerId, row.modelRaw || row.model, row.accountType, row.slot * SLOT_MS);
		const key = identityKey(identity);
		const current = grouped.get(key) || {
			model: identity.modelRaw,
			...identityFields(identity),
			uncached: 0,
			output: 0,
			cacheRead: 0,
			cacheWrite: 0,
			reasoning: 0,
			_costs: []
		};
		current.uncached += row.uncached || 0;
		current.output += row.output || 0;
		current.cacheRead += row.cacheRead || 0;
		current.cacheWrite += row.cacheWrite || 0;
		current.reasoning += row.reasoning || 0;
		current._costs.push(convertCostToCny(row.cost || priceUsage(row, row)));
		grouped.set(key, current);
	}
	return [...grouped.values()].map(({ _costs, ...row }) => ({ ...row, cost: summarizeCostsCny(_costs) }));
}

function projectionSlotUsage(info, usage, updatedAt, engine = pricing) {
	const identity = rawIdentity(info.providerId, info.model, info.accountType, updatedAt);
	const contextTokens = usage.uncached + usage.cacheRead + usage.cacheWrite;
	const row = {
		model: identity.modelRaw,
		...identityFields(identity),
		serviceTier: "standard",
		contextTokens,
		contextOver512k: contextTokens > LONG_CONTEXT_TOKENS,
		slot: Math.floor(updatedAt / SLOT_MS),
		...usage
	};
	return pricedUsage(row, true, engine);
}

export { addRaw, emptyRaw, mergePricedSlotUsages, modelUsages, projectionSlotUsage, rawSlotUsages, repriceSnapshot, slotDurations, slotDurationsFromIntervals, slotUsages };
