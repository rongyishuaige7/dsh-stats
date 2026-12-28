/*
 * Provider account registry.
 *
 * Secrets are resolved through the Harness credentials service and never leave
 * this module. Only documented, provider-owned HTTPS endpoints are queried.
 */

import { createHash } from "node:crypto";
import pricing from "./pricing.cjs";
import { DEEPSEEK_ACCOUNT_ID, DEEPSEEK_ACCOUNT_ADAPTER, usableService, readAccountState, dshVersion, accountClient, walletTotals } from "./deepseek-account.js";

const serviceIds = new WeakMap();
let nextServiceId = 1;
function serviceInstanceId(service) {
	if (!service || (typeof service !== "object" && typeof service !== "function")) return 0;
	let id = serviceIds.get(service);
	if (!id) { id = nextServiceId++; serviceIds.set(service, id); }
	return id;
}

function secretFingerprint(secret) {
	if (typeof secret !== "string" || !secret) return "none";
	return createHash("sha256").update(secret).digest("hex").slice(0, 16);
}

const { normalizeAccountType, providerFamilyOf } = pricing;
const CACHE_MS = 5 * 60 * 1000;
// Failed reads expire sooner. The cache signature describes the provider
// config, not the credential value, so a fixed key or a provider that has
// recovered should not wait out the full success TTL.
const ERROR_CACHE_MS = 30 * 1000;
const REQUEST_TIMEOUT_MS = 15 * 1000;
const MAX_RESPONSE_BYTES = 1024 * 1024;

const STATUS_MESSAGES = {
	"not-configured": "credential is not configured",
	unauthorized: "credential is invalid or lacks permission",
	"rate-limited": "provider rate limit reached",
	unavailable: "provider account service is unavailable",
	"invalid-response": "provider returned an invalid account response",
	blocked: "provider account endpoint was blocked by the safety policy",
	unsupported: "provider has no supported public account endpoint"
};

const DEFAULTS = {
	deepseek: { apiKeyRef: "DEEPSEEK_API_KEY", baseURL: "https://api.deepseek.com", actionUrl: "https://platform.deepseek.com/top_up" },
	openrouter: { apiKeyRef: "OPENROUTER_MANAGEMENT_KEY", baseURL: "https://openrouter.ai", actionUrl: "https://openrouter.ai/credits" },
	moonshot: { apiKeyRef: "MOONSHOT_API_KEY", baseURL: "https://api.moonshot.cn", actionUrl: "https://platform.moonshot.cn/console/account" },
	zai: { apiKeyRef: "ZAI_API_KEY", baseURL: "https://api.z.ai", actionUrl: "https://z.ai/manage-apikey/apikey-list" },
	kimi: { apiKeyRef: "KIMI_API_KEY", baseURL: "https://api.kimi.com", actionUrl: "https://www.kimi.com/code/console" },
	minimax: { apiKeyRef: "MINIMAX_API_KEY", baseURL: "https://www.minimax.io", actionUrl: "https://platform.minimaxi.com/console/usage" }
};

// Official API hosts whose balance endpoint accepts the inference key itself.
// A custom route on one of them already sends its key there, whatever the route
// is called. Hosts that need another key (OpenRouter) or depend on the plan
// (Kimi For Coding, Z.ai) are left out.
const OFFICIAL_WALLET_HOSTS = new Map([
	["api.deepseek.com", { family: "deepseek", adapter: "deepseek-balance" }],
	["api.moonshot.cn", { family: "moonshot", adapter: "moonshot-balance" }]
]);

// cc-switch's common account script is intentionally represented as a
// declarative request plus a local extractor. The built-in template places the
// key only in the Authorization header; explicitly configured templates may
// opt into other header/body fields. The response is reduced to the fields the
// account schema exposes, so provider-specific usage details never cross RPC.
function defaultUsageExtractor(response) {
	const remaining = response?.remaining ?? response?.quota?.remaining ?? response?.balance;
	const unit = response?.unit ?? response?.quota?.unit ?? "USD";
	return {
		isValid: response?.is_active ?? response?.isValid ?? true,
		remaining,
		unit,
		total: response?.total ?? response?.quota?.total,
		used: response?.used ?? response?.quota?.used
	};
}

const DEFAULT_GENERIC_USAGE_TEMPLATE = Object.freeze({
	request: Object.freeze({
		url: "{{baseUrl}}/v1/usage",
		method: "GET",
		headers: Object.freeze({ Authorization: "Bearer {{apiKey}}" })
	}),
	extractor: defaultUsageExtractor
});

function firstNonEmpty(...values) {
	for (const value of values) {
		const hit = nonEmpty(value);
		if (hit) return hit;
	}
	return null;
}

function objectRecord(value) {
	return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}

function profileBaseURL(profile) {
	return firstNonEmpty(profile?.baseURL, profile?.baseUrl, profile?.base_url);
}

function profileApiKeyRef(profile) {
	return firstNonEmpty(profile?.apiKeyEnv, profile?.apiKeyRef, profile?.api_key_env, profile?.api_key_ref);
}

function profileAccountApiKeyRef(profile) {
	return firstNonEmpty(profile?.accountApiKeyEnv, profile?.accountApiKeyRef, profile?.account_api_key_env, profile?.account_api_key_ref);
}

function profileUsageTemplate(profile) {
	for (const key of ["accountUsage", "account_usage", "usageTemplate", "usage_template"]) {
		if (Object.prototype.hasOwnProperty.call(profile || {}, key)) {
			const value = objectRecord(profile[key]);
			return value;
		}
	}
	return null;
}

function validTemplateBase(baseURL) {
	try {
		const url = new URL(baseURL);
		return url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash;
	} catch {
		return false;
	}
}

function officialWallet(baseURL) {
	if (!validTemplateBase(baseURL)) return null;
	const url = new URL(baseURL);
	return url.port ? null : OFFICIAL_WALLET_HOSTS.get(url.hostname) || null;
}

function defaultUsageTemplateFor(baseURL) {
	// OpenAI settings commonly include `/v1` in baseURL. Keep the default
	// endpoint at exactly `/v1/usage` instead of producing `/v1/v1/usage`.
	let url;
	try { url = new URL(baseURL); } catch { return DEFAULT_GENERIC_USAGE_TEMPLATE; }
	const path = url.pathname.replace(/\/+$/, "");
	if (!/\/v1$/i.test(path)) return DEFAULT_GENERIC_USAGE_TEMPLATE;
	return Object.freeze({
		request: Object.freeze({
			url: "{{baseUrl}}/usage",
			method: "GET",
			headers: Object.freeze({ Authorization: "Bearer {{apiKey}}" })
		}),
		extractor: defaultUsageExtractor
	});
}

class AccountError extends Error {
	constructor(status, code = status) {
		super(STATUS_MESSAGES[status] || "provider account query failed");
		this.name = "AccountError";
		this.status = status;
		this.code = code;
	}
}

function nonEmpty(value) {
	return typeof value === "string" && value.trim() ? value.trim() : null;
}

function numberOrNull(value) {
	if (typeof value === "number" && Number.isFinite(value)) return value;
	if (typeof value === "string" && value.trim()) {
		const parsed = Number(value);
		if (Number.isFinite(parsed)) return parsed;
	}
	return null;
}

function nonNegativeOrNull(value) {
	const parsed = numberOrNull(value);
	return parsed !== null && parsed >= 0 ? parsed : null;
}

function clampPercent(value) {
	const parsed = numberOrNull(value);
	return parsed === null ? null : Math.round(Math.max(0, Math.min(100, parsed)) * 10) / 10;
}

function timestampOrNull(value) {
	if (value === null || value === undefined || value === "") return null;
	const numeric = numberOrNull(value);
	const parsed = numeric !== null
		? new Date(numeric < 20_000_000_000 ? numeric * 1000 : numeric)
		: new Date(String(value));
	return Number.isNaN(parsed.getTime()) ? null : parsed.getTime();
}

function serviceFrom(ctx, name) {
	try {
		return ctx?.reflect?.get?.(name, false) || ctx?.get?.(name) || ctx?.[name] || null;
	} catch {
		// Cordis throws for services that are neither injected nor provided
		// (configEditor before Harness 0.1.7): treat them as absent.
		try { return ctx?.[name] || null; } catch { return null; }
	}
}

async function providerSettings(ctx) {
	const settings = serviceFrom(ctx, "settings");
	if (typeof settings?.describe === "function") {
		let descriptors, entries;
		try {
			descriptors = await settings.describe({ redactSecrets: true });
			const editor = serviceFrom(ctx, "configEditor");
			entries = typeof editor?.entries === "function" ? await editor.entries() : [];
		} catch { throw new Error("provider-settings-unavailable"); }
		if (!Array.isArray(descriptors) || !Array.isArray(entries)) throw new Error("provider-settings-invalid");
		const modules = new Map([["llm-deepseek", "deepseek"], ["llm-pi-ai", "pi"]]);
		for (const entry of entries) {
			const id = entry?.options?.id;
			if (typeof id !== "string") throw new Error("provider-settings-invalid");
			// Entry ids are user-editable. Resolve ownership from module metadata,
			// without reading configuration layers or unredacted credentials.
			modules.delete(id);
			if (entry.disabled || entry.options.disabled) continue;
			// Harness 0.1.7 renamed the API-key module; its account-login sibling
			// (dsh-llm-deepseek-account) has no API key for the balance endpoint.
			if (entry.options.name === "@deepseek-ai/dsh-llm-deepseek" || entry.options.name === "@deepseek-ai/dsh-llm-deepseek-api-key") modules.set(id, "deepseek");
			if (entry.options.name === "@deepseek-ai/dsh-llm-pi-ai") modules.set(id, "pi");
		}
		const result = { deepseek: [], pi: [] }, seen = new Set();
		for (const descriptor of descriptors) {
			if (!descriptor || typeof descriptor.ns !== "string" || seen.has(descriptor.ns)) throw new Error("provider-settings-invalid");
			seen.add(descriptor.ns);
			const family = modules.get(descriptor.ns);
			if (!family) continue;
			if (!objectRecord(descriptor.value)) throw new Error("provider-settings-invalid");
			result[family].push(descriptor.value);
		}
		// DeepSeek exposes one fixed provider id: do not silently choose an account.
		if (result.deepseek.length > 1) throw new Error("provider-settings-conflict");
		return result;
	}
	if (!settings) return { deepseek: [{}], pi: [] };
	if (typeof settings.get !== "function") throw new Error("provider-settings-unsupported");
	try {
		return { deepseek: [await settings.get("llm-deepseek") || {}], pi: [await settings.get("llm-pi-ai")].filter(Boolean) };
	} catch { throw new Error("provider-settings-unavailable"); }
}

function displayName(id, configured) {
	return nonEmpty(configured) || ({
		"deepseek-official": "DeepSeek",
		openrouter: "OpenRouter",
		moonshotai: "Moonshot",
		"moonshotai-cn": "Moonshot",
		kimi: "Kimi",
		"kimi-coding": "Kimi For Coding",
		zai: "Z.ai",
		"zai-coding-cn": "Z.ai Coding Plan",
		minimax: "MiniMax",
		"minimax-cn": "MiniMax"
	}[id] || id);
}

/** Enumerate connection metadata from Harness settings without resolving keys. */
async function configuredProviders(ctx) {
	const configs = await providerSettings(ctx);
	const providers = configs.deepseek.map((deepseek) => ({
		id: "deepseek-official",
		displayName: "DeepSeek",
		apiKeyRef: profileApiKeyRef(deepseek),
		accountApiKeyRef: profileAccountApiKeyRef(deepseek),
		baseURL: profileBaseURL(deepseek) || DEFAULTS.deepseek.baseURL,
		accountType: nonEmpty(deepseek?.accountType) || "api",
		accountUsage: profileUsageTemplate(deepseek),
		source: "deepseek"
	}));
	for (const pi of configs.pi) {
	if (pi && typeof pi === "object" && pi.providers && typeof pi.providers === "object") {
		for (const [id, profile] of Object.entries(pi.providers)) {
			if (!profile || typeof profile !== "object" || !nonEmpty(id)) continue;
			providers.push({
				id,
				displayName: displayName(id, profile.displayName),
				apiKeyRef: profileApiKeyRef(profile),
				accountApiKeyRef: profileAccountApiKeyRef(profile),
				baseURL: profileBaseURL(profile),
				accountType: nonEmpty(profile.accountType) || nonEmpty(profile.billingMode),
				accountUsage: profileUsageTemplate(profile),
				api: firstNonEmpty(profile.api, profile.protocol),
				source: "pi-ai"
			});
		}
	}
	}
	const unique = new Map();
	for (const provider of providers) {
		if (unique.has(provider.id)) throw new Error("provider-settings-conflict");
		unique.set(provider.id, provider);
	}
	return [...unique.values()];
}

const hostMatchedSpecs = new WeakSet();

function accountSpec(provider, { matchHost = true } = {}) {
	const id = String(provider.id || "unknown").toLowerCase();
	let family = providerFamilyOf(id);
	const configuredAccountType = nonEmpty(provider.accountType);
	const accountType = normalizeAccountType(configuredAccountType || (family === "minimax" ? "token-plan" : "api"));
	const subscription = accountType === "subscription" || accountType === "token-plan";
	const configuredBaseURL = firstNonEmpty(provider.baseURL, provider.baseUrl, provider.base_url);
	const configuredApiKeyRef = firstNonEmpty(provider.apiKeyRef, provider.apiKeyEnv, provider.api_key_ref, provider.api_key_env);
	const configuredAccountApiKeyRef = firstNonEmpty(provider.accountApiKeyRef, provider.accountApiKeyEnv, provider.account_api_key_ref, provider.account_api_key_env);
	let adapter = null, mode = "unsupported", defaults = null, matchedByHost = false;
	const usageTemplate = objectRecord(provider.accountUsage);
	if (usageTemplate?.request && typeof usageTemplate.request === "object") {
		adapter = "generic-usage";
		mode = "balance";
	} else if (id === "deepseek" || id === "deepseek-official") { adapter = "deepseek-balance"; mode = "balance"; defaults = DEFAULTS.deepseek; }
	else if (id === "openrouter") { adapter = "openrouter-balance"; mode = "balance"; defaults = DEFAULTS.openrouter; }
	else if (["moonshotai", "moonshotai-cn", "kimi", "kimi-api"].includes(id) && !subscription) { adapter = "moonshot-balance"; mode = "balance"; defaults = DEFAULTS.moonshot; }
	else if (["kimi-coding", "kimi-for-coding"].includes(id) || family === "moonshot" && subscription) { adapter = "kimi-token-plan"; mode = "subscription"; defaults = DEFAULTS.kimi; }
	else if (["zai-coding-cn", "zai-coding"].includes(id) || family === "zai" && subscription) { adapter = "zai-token-plan"; mode = "subscription"; defaults = DEFAULTS.zai; }
	else if (family === "zai") { adapter = "zai-balance"; mode = "balance"; defaults = DEFAULTS.zai; }
	else if (family === "minimax") {
		defaults = DEFAULTS.minimax;
		if (subscription) { adapter = "minimax-token-plan"; mode = "subscription"; }
	}
	// A configurable pi-ai route has no fixed provider family in the pricing
	// catalog. When it exposes an HTTPS endpoint and a credential reference,
	// use the same read-only `/v1/usage` contract as cc-switch. Specialized
	// first-party adapters above keep their precedence, and subscriptions stay
	// on their quota-specific paths. An official API host has its own balance
	// endpoint instead; the route's own key is required, never the default one.
	const customRoute = provider.source === "pi-ai" || family === "unknown";
	const hasCredentialRef = firstNonEmpty(configuredApiKeyRef, configuredAccountApiKeyRef, usageTemplate?.apiKeyRef, usageTemplate?.apiKeyEnv);
	if (!adapter && !subscription && customRoute && validTemplateBase(configuredBaseURL) && hasCredentialRef) {
		const wallet = matchHost ? officialWallet(configuredBaseURL) : null;
		adapter = wallet?.adapter || "generic-usage";
		mode = "balance";
		if (wallet) {
			matchedByHost = true;
			family = wallet.family;
			defaults = DEFAULTS[family];
		}
	}
	// OpenRouter's credits endpoint requires a Management Key. Keep its
	// account-specific reference separate from the normal inference API key.
	const templateKeyRef = nonEmpty(usageTemplate?.apiKeyRef) || nonEmpty(usageTemplate?.apiKeyEnv);
	const apiKeyRef = adapter === "openrouter-balance"
		? configuredAccountApiKeyRef || DEFAULTS.openrouter.apiKeyRef
		: templateKeyRef || configuredAccountApiKeyRef || configuredApiKeyRef || defaults?.apiKeyRef || null;
	const result = {
		id: provider.id,
		displayName: displayName(provider.id, provider.displayName),
		providerFamily: family,
		adapter,
		mode,
		apiKeyRef,
		baseURL: configuredBaseURL || firstNonEmpty(usageTemplate?.baseURL) || defaults?.baseURL || null,
		actionUrl: defaults?.actionUrl || null,
		accountType,
		usageTemplate: adapter === "generic-usage"
			? (usageTemplate?.request ? usageTemplate : defaultUsageTemplateFor(configuredBaseURL))
			: usageTemplate
	};
	if (matchedByHost) hostMatchedSpecs.add(result);
	return result;
}

/**
 * Specs for all configured providers. Official-host wallet deduplication happens
 * after credential resolution so routes sharing the same secret key under
 * different env var names collapse into one wallet with merged spend routes.
 */
function providerSpecs(providers) {
	return providers.map((provider) => accountSpec(provider));
}

function allowedUrl(baseURL, path, allowedHosts) {
	let base;
	try { base = new URL(baseURL); } catch { throw new AccountError("blocked", "invalid-url"); }
	if (base.protocol !== "https:" || base.username || base.password || !allowedHosts.includes(base.hostname.toLowerCase())) {
		throw new AccountError("blocked", "endpoint-not-allowed");
	}
	return new URL(path, base.origin).href;
}

function httpStatus(status) {
	if (status === 401 || status === 403) return "unauthorized";
	if (status === 429) return "rate-limited";
	if (status === 404 || status === 405) return "unsupported";
	return status >= 500 ? "unavailable" : "invalid-response";
}

export async function responseJson(response, signal) {
	const declared = numberOrNull(response?.headers?.get?.("content-length"));
	if (declared !== null && declared > MAX_RESPONSE_BYTES) {
		void response?.body?.cancel?.().catch(() => {});
		throw new AccountError("invalid-response", "response-too-large");
	}
	if (typeof response?.body?.getReader === "function") {
		const reader = response.body.getReader();
		const cancel = () => { void reader.cancel().catch(() => {}); };
		const decoder = new TextDecoder();
		let size = 0, text = "";
		signal?.addEventListener("abort", cancel, { once: true });
		try {
			for (;;) {
				if (signal?.aborted) throw new AccountError("unavailable", "timeout");
				const { done, value } = await reader.read();
				if (signal?.aborted) throw new AccountError("unavailable", "timeout");
				if (done) break;
				size += value.byteLength;
				if (size > MAX_RESPONSE_BYTES) {
					cancel();
					throw new AccountError("invalid-response", "response-too-large");
				}
				text += decoder.decode(value, { stream: true });
			}
			text += decoder.decode();
		} catch (error) {
			if (signal?.aborted) throw new AccountError("unavailable", "timeout");
			if (error instanceof AccountError) throw error;
			throw new AccountError("unavailable", "transport-failed");
		} finally {
			signal?.removeEventListener("abort", cancel);
			reader.releaseLock();
		}
		try { return JSON.parse(text); } catch { throw new AccountError("invalid-response", "invalid-json"); }
	}
	// Compatibility with injected fetch implementations that have no stream.
	if (typeof response?.arrayBuffer === "function") {
		let bytes;
		try {
			bytes = new Uint8Array(await response.arrayBuffer());
		} catch {
			throw new AccountError("unavailable", "transport-failed");
		}
		if (bytes.byteLength > MAX_RESPONSE_BYTES) throw new AccountError("invalid-response", "response-too-large");
		try { return JSON.parse(new TextDecoder().decode(bytes)); } catch { throw new AccountError("invalid-response", "invalid-json"); }
	}
	try { return await response.json(); } catch { throw new AccountError("invalid-response", "invalid-json"); }
}

async function requestJson(url, headers, deps) {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), deps.timeoutMs || REQUEST_TIMEOUT_MS);
	try {
		let response;
		try {
			response = await (deps.fetch || globalThis.fetch)(url, {
				method: "GET",
				headers: { accept: "application/json", ...headers },
				redirect: "error",
				signal: controller.signal
			});
		} catch (error) {
			if (controller.signal.aborted || error?.name === "AbortError" || error?.name === "TimeoutError") throw new AccountError("unavailable", "timeout");
			throw new AccountError("unavailable", "transport-failed");
		}
		if (!response?.ok) throw new AccountError(httpStatus(Number(response?.status)), `http-${response?.status || 0}`);
		return await responseJson(response, controller.signal);
	} finally {
		clearTimeout(timer);
	}
}

function interpolateTemplate(value, variables) {
	if (typeof value === "string") return value.replace(/\{\{(baseUrl|apiKey)\}\}/g, (_match, key) => variables[key]);
	if (Array.isArray(value)) return value.map((item) => interpolateTemplate(item, variables));
	if (value && typeof value === "object") {
		const result = {};
		for (const [key, item] of Object.entries(value)) result[key] = interpolateTemplate(item, variables);
		return result;
	}
	return value;
}

function templateUrl(baseURL, configuredUrl) {
	let base;
	try { base = new URL(baseURL); } catch { throw new AccountError("blocked", "invalid-url"); }
	if (base.protocol !== "https:" || base.username || base.password || base.search || base.hash) throw new AccountError("blocked", "endpoint-not-allowed");
	if (typeof configuredUrl !== "string" || !configuredUrl.trim()) throw new AccountError("invalid-response", "usage-request-missing");
	if (/\{\{apiKey\}\}/.test(configuredUrl)) throw new AccountError("blocked", "credential-in-url");
	const expanded = configuredUrl.replace(/\{\{baseUrl\}\}/g, base.toString().replace(/\/$/, ""));
	let target;
	try { target = new URL(expanded, base); } catch { throw new AccountError("blocked", "invalid-url"); }
	if (target.protocol !== "https:" || target.origin !== base.origin || target.username || target.password) {
		throw new AccountError("blocked", "endpoint-not-allowed");
	}
	return target.href;
}

async function requestTemplate(template, spec, key, deps) {
	const request = template?.request;
	if (!request || typeof request !== "object") throw new AccountError("invalid-response", "usage-request-missing");
	const method = String(request.method || "GET").toUpperCase();
	if (method !== "GET" && method !== "POST") throw new AccountError("blocked", "method-not-allowed");
	const url = templateUrl(spec.baseURL, request.url);
	const variables = { baseUrl: spec.baseURL.replace(/\/$/, ""), apiKey: key };
	const headers = interpolateTemplate(request.headers && typeof request.headers === "object" ? request.headers : {}, variables);
	const bodyValue = request.body === undefined ? undefined : interpolateTemplate(request.body, variables);
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), deps.timeoutMs || REQUEST_TIMEOUT_MS);
	try {
		let response;
		try {
			const init = { method, headers: { accept: "application/json", ...headers }, redirect: "error", signal: controller.signal };
			if (bodyValue !== undefined && method !== "GET") {
				init.body = typeof bodyValue === "string" ? bodyValue : JSON.stringify(bodyValue);
				if (!Object.keys(init.headers).some((name) => name.toLowerCase() === "content-type")) init.headers["content-type"] = "application/json";
			}
			response = await (deps.fetch || globalThis.fetch)(url, init);
		} catch (error) {
			if (controller.signal.aborted || error?.name === "AbortError" || error?.name === "TimeoutError") throw new AccountError("unavailable", "timeout");
			throw new AccountError("unavailable", "transport-failed");
		}
		if (!response?.ok) throw new AccountError(httpStatus(Number(response?.status)), `http-${response?.status || 0}`);
		return await responseJson(response, controller.signal);
	} finally {
		clearTimeout(timer);
	}
}

function pathValue(value, path) {
	if (typeof path !== "string" || !path.trim()) return undefined;
	return path.split(".").filter(Boolean).reduce((current, key) => current == null ? undefined : current[key], value);
}

function extractorValue(body, descriptor) {
	if (Array.isArray(descriptor)) {
		for (const path of descriptor) {
			const value = pathValue(body, path);
			if (value !== undefined && value !== null) return value;
		}
		return undefined;
	}
	return pathValue(body, descriptor);
}

function genericUsageView(template, body) {
	let extracted;
	try {
		if (typeof template?.extractor === "function") extracted = template.extractor(body);
		else if (template?.extractor && typeof template.extractor === "object") {
			extracted = {};
			for (const [key, path] of Object.entries(template.extractor)) extracted[key] = extractorValue(body, path);
		} else extracted = body;
	} catch (error) {
		if (error instanceof AccountError) throw error;
		throw new AccountError("invalid-response", "extractor-failed");
	}
	if (!extracted || typeof extracted !== "object" || Array.isArray(extracted)) throw new AccountError("invalid-response", "invalid-usage-extractor");
	const source = body && typeof body === "object" && !Array.isArray(body) ? body : null;
	const isValid = extracted.isValid ?? source?.is_active ?? source?.isValid;
	if (isValid === false) throw new AccountError("invalid-response", "provider-invalid");
	const quota = extracted.quota && typeof extracted.quota === "object" ? extracted.quota : null;
	const sourceQuota = source?.quota && typeof source.quota === "object" ? source.quota : null;
	const remaining = extracted.remaining ?? quota?.remaining ?? extracted.balance
		?? source?.remaining ?? sourceQuota?.remaining ?? source?.balance;
	const unit = extracted.unit ?? quota?.unit ?? source?.unit ?? sourceQuota?.unit ?? "USD";
	const total = extracted.total ?? quota?.total ?? source?.total ?? sourceQuota?.total;
	const used = extracted.used ?? quota?.used ?? source?.used ?? sourceQuota?.used;
	return balanceView(unit, remaining, { total, used, toppedUp: extracted.toppedUp, granted: extracted.granted, unlimited: extracted.unlimited === true });
}

async function resolveCredential(credentials, ref) {
	if (!ref || !credentials || typeof credentials.resolve !== "function") return "";
	let hit;
	try {
		hit = await credentials.resolve(ref);
	} catch {
		throw new AccountError("unavailable", "credential-unavailable");
	}
	return nonEmpty(typeof hit === "string" ? hit : hit?.value) || "";
}

async function hasCredential(credentials, ref) {
	try {
		return !!(await resolveCredential(credentials, ref));
	} catch {
		return false;
	}
}

function emptyAccount(spec, status, now, code = status) {
	return {
		id: spec.id,
		displayName: spec.displayName,
		providerFamily: spec.providerFamily,
		mode: spec.mode,
		adapter: spec.adapter,
		status,
		stale: false,
		fetchedAt: now,
		lastSuccessAt: null,
		errorCode: status === "ok" ? null : code,
		missingCredential: status === "not-configured" ? spec.apiKeyRef : null,
		actionUrl: spec.actionUrl,
		balance: null,
		plan: null,
		windows: []
	};
}

function balanceView(currency, remaining, fields = {}) {
	if (!nonEmpty(currency) || nonNegativeOrNull(remaining) === null) throw new AccountError("invalid-response");
	return {
		currency: String(currency).toUpperCase(),
		remaining: nonNegativeOrNull(remaining),
		used: nonNegativeOrNull(fields.used),
		total: nonNegativeOrNull(fields.total),
		toppedUp: nonNegativeOrNull(fields.toppedUp),
		granted: nonNegativeOrNull(fields.granted),
		unlimited: fields.unlimited === true
	};
}

function windowView(kind, used, remaining, reset) {
	let usedPercent = clampPercent(used), remainingPercent = clampPercent(remaining);
	if (usedPercent === null && remainingPercent !== null) usedPercent = Math.round((100 - remainingPercent) * 10) / 10;
	if (remainingPercent === null && usedPercent !== null) remainingPercent = Math.round((100 - usedPercent) * 10) / 10;
	if (usedPercent === null || remainingPercent === null) return null;
	return { kind, usedPercent, remainingPercent, resetsAt: timestampOrNull(reset) };
}

function limitWindow(value, kind) {
	if (!value || typeof value !== "object") return null;
	const total = nonNegativeOrNull(value.limit ?? value.total);
	const remaining = nonNegativeOrNull(value.remaining);
	if (total === null || remaining === null || total <= 0) return null;
	return windowView(kind, (total - remaining) / total * 100, remaining / total * 100, value.resetTime ?? value.reset_time ?? value.resetsAt);
}

function parseMiniMax(body, now) {
	const code = numberOrNull(body?.base_resp?.status_code ?? body?.baseResp?.statusCode);
	if (code !== null && code !== 0) return [];
	const remains = Array.isArray(body?.model_remains) ? body.model_remains : Array.isArray(body?.data?.model_remains) ? body.data.model_remains : [];
	const row = remains.find((entry) => String(entry?.model_name ?? entry?.modelName ?? "").toLowerCase() === "general")
		|| remains.find((entry) => /^(minimax-m|coding-plan)/i.test(String(entry?.model_name ?? entry?.modelName ?? "")));
	if (!row) return [];
	const percentage = (prefix, camel) => {
		const remaining = clampPercent(row[`${prefix}_remaining_percent`] ?? row[`${camel}RemainingPercent`]);
		if (remaining !== null) return remaining;
		const total = nonNegativeOrNull(row[`${prefix}_total_count`] ?? row[`${camel}TotalCount`]);
		const used = nonNegativeOrNull(row[`${prefix}_usage_count`] ?? row[`${camel}UsageCount`]);
		if (total !== null && total > 0 && used !== null) return clampPercent((1 - used / total) * 100);
		const status = numberOrNull(row[`${prefix}_status`] ?? row[`${camel}Status`]);
		if (status === 2) return 0;
		if (status === 3) return 100;
		return null;
	};
	const sessionRemaining = percentage("current_interval", "currentInterval");
	const weeklyRemaining = percentage("current_weekly", "currentWeekly");
	const durationReset = (value) => nonNegativeOrNull(value) === null ? null : now + Number(value);
	return [
		sessionRemaining === null ? null : windowView("session", 100 - sessionRemaining, sessionRemaining, row.current_interval_end_time ?? row.currentIntervalEndTime ?? durationReset(row.remains_time ?? row.remainsTime)),
		weeklyRemaining === null ? null : windowView("weekly", 100 - weeklyRemaining, weeklyRemaining, row.current_weekly_end_time ?? row.currentWeeklyEndTime ?? durationReset(row.weekly_remains_time ?? row.weeklyRemainsTime))
	].filter(Boolean);
}

function zaiWindowMinutes(limit) {
	const unit = numberOrNull(limit?.unit);
	const count = numberOrNull(limit?.number);
	if (unit === null || count === null || count <= 0) return null;
	if (unit === 5) return count;
	if (unit === 3) return count * 60;
	if (unit === 1) return count * 24 * 60;
	if (unit === 6) return count * 7 * 24 * 60;
	return null;
}

function zaiUsedPercent(limit) {
	const total = nonNegativeOrNull(limit?.usage);
	const remaining = nonNegativeOrNull(limit?.remaining);
	const current = nonNegativeOrNull(limit?.currentValue ?? limit?.current_value);
	if (total !== null && total > 0) {
		const used = remaining === null ? current : current === null ? total - remaining : Math.max(total - remaining, current);
		if (used !== null) return clampPercent(Math.max(0, Math.min(total, used)) / total * 100);
	}
	return clampPercent(limit?.percentage ?? limit?.usedPercent ?? limit?.used_percent);
}

function displayPlan(value) {
	return String(value ?? "").trim().replace(/[_-]+/g, " ").replace(/\s+/g, " ").replace(/\bglm\b/gi, "GLM").replace(/\b\w/g, (char) => char.toUpperCase());
}

function zaiPlan(quota, subscription) {
	const row = Array.isArray(subscription?.data) ? subscription.data.find((entry) => entry && typeof entry === "object") : null;
	for (const source of [row, quota?.data]) {
		for (const key of ["product_name", "productName", "plan_name", "planName", "package_name", "packageName", "plan_type", "planType", "level"]) {
			const value = displayPlan(source?.[key]);
			if (value) return value;
		}
	}
	return "GLM Coding Plan";
}

function zaiWindow(limit, kind, fallbackReset = null) {
	const used = zaiUsedPercent(limit);
	return used === null ? null : windowView(kind, used, 100 - used, limit?.nextResetTime ?? limit?.next_reset_time ?? fallbackReset);
}

async function queryBalance(spec, key, deps, now) {
	let url, body, balance;
	if (spec.adapter === "generic-usage") {
		body = await requestTemplate(spec.usageTemplate, spec, key, deps);
		balance = genericUsageView(spec.usageTemplate, body);
	} else if (spec.adapter === "deepseek-balance") {
		url = allowedUrl(spec.baseURL, "/user/balance", ["api.deepseek.com"]);
		body = await requestJson(url, { authorization: `Bearer ${key}` }, deps);
		const infos = Array.isArray(body?.balance_infos) ? body.balance_infos : [];
		if (!infos.length) throw new AccountError("invalid-response", "balance-unavailable");
		const info = infos.find((entry) => String(entry?.currency).toUpperCase() === "CNY") || infos[0];
		balance = balanceView(info?.currency, info?.total_balance, { toppedUp: info?.topped_up_balance, granted: info?.granted_balance });
	} else if (spec.adapter === "openrouter-balance") {
		url = allowedUrl(DEFAULTS.openrouter.baseURL, "/api/v1/credits", ["openrouter.ai"]);
		body = await requestJson(url, { authorization: `Bearer ${key}` }, deps);
		const total = nonNegativeOrNull(body?.data?.total_credits), used = nonNegativeOrNull(body?.data?.total_usage);
		if (total === null || used === null) throw new AccountError("invalid-response");
		balance = balanceView("USD", Math.max(0, total - used), { total, used });
	} else if (spec.adapter === "moonshot-balance") {
		url = allowedUrl(spec.baseURL || DEFAULTS.moonshot.baseURL, "/v1/users/me/balance", ["api.moonshot.cn", "api.moonshot.ai"]);
		body = await requestJson(url, { authorization: `Bearer ${key}` }, deps);
		balance = balanceView(body?.data?.currency || "CNY", body?.data?.available_balance, { toppedUp: body?.data?.cash_balance, granted: body?.data?.voucher_balance });
	} else {
		url = allowedUrl(spec.baseURL || DEFAULTS.zai.baseURL, "/api/paas/v4/balance", ["api.z.ai", "open.bigmodel.cn"]);
		body = await requestJson(url, { authorization: `Bearer ${key}` }, deps);
		balance = balanceView(body?.data?.currency || "USD", body?.data?.available_balance ?? body?.data?.total_balance, { total: body?.data?.total_balance });
	}
	return { ...emptyAccount(spec, "ok", now, null), balance, lastSuccessAt: now };
}

async function querySubscription(spec, key, deps, now) {
	let plan = spec.displayName, windows = [];
	if (spec.adapter === "kimi-token-plan") {
		const url = allowedUrl(spec.baseURL || DEFAULTS.kimi.baseURL, "/coding/v1/usages", ["api.kimi.com"]);
		const body = await requestJson(url, { authorization: `Bearer ${key}` }, deps);
		const data = body?.data ?? body;
		const limits = Array.isArray(data?.limits) ? data.limits : [];
		const session = limits.map((entry) => limitWindow(entry?.detail ?? entry, "session")).find(Boolean) || null;
		const weekly = limitWindow(data?.usage, "weekly");
		windows = [session, weekly].filter(Boolean);
		plan = nonEmpty(data?.plan ?? data?.planName) || "Kimi For Coding";
	} else if (spec.adapter === "zai-token-plan") {
		const cn = String(spec.id).includes("cn") || String(spec.baseURL).includes("bigmodel.cn");
		const host = cn ? "https://open.bigmodel.cn" : "https://api.z.ai";
		const headers = { authorization: key };
		const body = await requestJson(host + "/api/monitor/usage/quota/limit", headers, deps);
		let subscription = null;
		try { subscription = await requestJson(host + "/api/biz/subscription/list", headers, deps); } catch { /* Optional plan/reset metadata. */ }
		const limits = Array.isArray(body?.data?.limits) ? body.data.limits : [];
		const tokenLimits = limits
			.filter((row) => ["TOKENS_LIMIT", "CREDIT_LIMIT"].includes(String(row?.type ?? row?.limit_type).toUpperCase()) && zaiUsedPercent(row) !== null)
			.sort((a, b) => (zaiWindowMinutes(a) ?? Number.MAX_SAFE_INTEGER) - (zaiWindowMinutes(b) ?? Number.MAX_SAFE_INTEGER));
		const first = tokenLimits[0] || null;
		const session = tokenLimits.length >= 2 ? first : zaiWindowMinutes(first) !== null && zaiWindowMinutes(first) <= 360 ? first : null;
		const weekly = tokenLimits.length >= 2 ? tokenLimits[tokenLimits.length - 1] : session === null ? first : null;
		windows = [session ? zaiWindow(session, "session") : null, weekly ? zaiWindow(weekly, "weekly") : null].filter(Boolean);
		const timeLimit = limits.find((row) => String(row?.type ?? row?.limit_type).toUpperCase() === "TIME_LIMIT");
		const subscriptionRow = Array.isArray(subscription?.data) ? subscription.data[0] : null;
		const renewAt = subscriptionRow?.next_renew_time ?? subscriptionRow?.nextRenewTime ?? null;
		const billing = zaiWindow(timeLimit, "billing", renewAt);
		if (billing) windows.push(billing);
		plan = zaiPlan(body, subscription);
	} else {
		const cn = String(spec.id).includes("cn") || String(spec.baseURL).includes("minimaxi.com");
		const hosts = cn
			? ["https://www.minimaxi.com/v1/token_plan/remains", "https://api.minimaxi.com/v1/token_plan/remains", "https://api.minimaxi.com/v1/api/openplatform/coding_plan/remains"]
			: ["https://www.minimax.io/v1/token_plan/remains", "https://api.minimax.io/v1/token_plan/remains", "https://api.minimax.io/v1/api/openplatform/coding_plan/remains"];
		let lastError = null;
		for (let index = 0; index < hosts.length; index++) {
			try {
				const body = await requestJson(hosts[index], { authorization: `Bearer ${key}` }, deps);
				const parsed = parseMiniMax(body, now);
				if (parsed.length) {
					windows = parsed;
					lastError = null;
					break;
				}
				lastError = new AccountError("invalid-response", "quota-windows-missing");
				if (index === hosts.length - 1) throw lastError;
			} catch (error) {
				lastError = error;
				if (index === hosts.length - 1 || !["unsupported", "invalid-response"].includes(error?.status)) throw error;
			}
		}
		if (lastError) throw lastError;
		plan = "MiniMax Coding Plan";
	}
	if (!windows.length) throw new AccountError("invalid-response", "quota-windows-missing");
	return { ...emptyAccount(spec, "ok", now, null), plan, windows, lastSuccessAt: now };
}

function deepseekAccountSpec(topUpUrl) {
	return {
		id: DEEPSEEK_ACCOUNT_ID,
		displayName: "DeepSeek",
		providerFamily: "deepseek",
		adapter: DEEPSEEK_ACCOUNT_ADAPTER,
		mode: "balance",
		apiKeyRef: null,
		baseURL: null,
		actionUrl: topUpUrl,
		accountType: "api",
		usageTemplate: null
	};
}

async function queryDeepSeekAccount(spec, service, now, version) {
	let read;
	try {
		read = await service.getBalance(accountClient(now, await version()));
	} catch {
		return emptyAccount(spec, "unavailable", now, "account-service-failed");
	}
	if (read === null) {
		// Signed out, or the grant changed during the read. Only a stored
		// sign-in that survived the read is worth retrying.
		const latest = await readAccountState(service);
		return latest ? emptyAccount(spec, "unavailable", now, "account-changed") : emptyAccount(spec, "unauthorized", now, "signed-out");
	}
	if (read?.status !== "ready") return emptyAccount(spec, "unavailable", now, "account-balance-failed");
	const wallet = walletTotals(read);
	if (!wallet) return emptyAccount(spec, "invalid-response", now, "balance-unavailable");
	// An overdrawn recharge wallet has no non-negative breakdown; the total floors at zero.
	const balance = balanceView(wallet.currency, Math.max(0, wallet.toppedUp + wallet.granted), { toppedUp: wallet.toppedUp, granted: wallet.granted });
	return { ...emptyAccount(spec, "ok", now, null), balance, lastSuccessAt: now };
}

async function queryProviderAccount(spec, credentials, deps = {}) {
	const now = (deps.now || Date.now)();
	if (spec.adapter === DEEPSEEK_ACCOUNT_ADAPTER) {
		return usableService(deps.deepseekAccount) ? queryDeepSeekAccount(spec, deps.deepseekAccount, now, deps.dshVersion || dshVersion) : emptyAccount(spec, "unavailable", now, "account-service-missing");
	}
	if (!spec.adapter || spec.mode === "unsupported") return emptyAccount(spec, "unsupported", now);
	let key;
	if (Object.prototype.hasOwnProperty.call(deps, "resolvedKey")) {
		if (deps.resolvedKeyError) return emptyAccount(spec, "unavailable", now, "credential-unavailable");
		key = deps.resolvedKey;
	} else {
		try {
			key = await resolveCredential(credentials, spec.apiKeyRef);
		} catch {
			return emptyAccount(spec, "unavailable", now, "credential-unavailable");
		}
	}
	if (!key) return emptyAccount(spec, "not-configured", now);
	try {
		return spec.mode === "balance" ? await queryBalance(spec, key, deps, now) : await querySubscription(spec, key, deps, now);
	} catch (error) {
		return emptyAccount(spec, error?.status || "unavailable", now, error?.code || "query-failed");
	}
}

function transient(status) {
	return status === "unavailable" || status === "rate-limited" || status === "invalid-response";
}

function staleResult(previous, current) {
	if (!previous || (previous.status !== "ok" && !previous.stale) || !transient(current.status)) return current;
	return {
		...previous,
		status: current.status,
		stale: true,
		fetchedAt: current.fetchedAt,
		lastSuccessAt: previous.lastSuccessAt ?? previous.fetchedAt,
		errorCode: current.errorCode
	};
}

const stateByOwner = new WeakMap();
function registryState(owner) {
	let state = stateByOwner.get(owner);
	if (!state) {
		state = { cache: new Map(), inflight: new Map() };
		stateByOwner.set(owner, state);
	}
	return state;
}

function credentialsFrom(ctx) {
	return serviceFrom(ctx, "credentials");
}

// Only the built-in ids: a custom route's key may belong to another account.
function isDeepSeekApiKey(spec) {
	const id = String(spec.id).toLowerCase();
	return id === "deepseek-official" || id === "deepseek" && spec.adapter === "deepseek-balance";
}

/**
 * Account specs: configured providers, plus the DeepSeek sign-in when the
 * host's optional account service holds one. An API key and a sign-in
 * usually reach the same platform wallet, so a configured key wins and the
 * wallet is listed once.
 */
async function accountSpecs(ctx, credentials) {
	const specs = providerSpecs(await configuredProviders(ctx));
	const service = serviceFrom(ctx, "deepseekAccount");
	const signedIn = await readAccountState(service);
	if (!signedIn) return { specs, service: null, deepseekIdentity: null };
	const apiKey = specs.find(isDeepSeekApiKey);
	if (apiKey && await hasCredential(credentials, apiKey.apiKeyRef)) return { specs, service: null, deepseekIdentity: null };
	const deepseekIdentity = `${serviceInstanceId(service)}:${signedIn.identityHash ?? ""}`;
	return { specs: [...specs, deepseekAccountSpec(signedIn.topUpUrl)], service, deepseekIdentity };
}

async function refreshOne(state, spec, credentials, deps, signature = JSON.stringify(spec)) {
	const active = state.inflight.get(spec.id);
	if (active?.signature === signature) return active.promise;

	let promise;
	promise = queryProviderAccount(spec, credentials, deps).then((current) => {
		const cached = state.cache.get(spec.id);
		const previous = cached?.signature === signature ? cached.account : null;
		const account = staleResult(previous, current);
		if (state.inflight.get(spec.id)?.promise === promise) {
			state.cache.set(spec.id, { signature, account });
		}
		return account;
	}).finally(() => {
		if (state.inflight.get(spec.id)?.promise === promise) state.inflight.delete(spec.id);
	});
	state.inflight.set(spec.id, { signature, promise });
	return promise;
}

const accountEventBound = new WeakMap();
function bindAccountInvalidation(owner, ctx, state) {
	if (!ctx || typeof ctx !== "object") return;
	let bound = accountEventBound.get(owner);
	if (!bound) {
		bound = new WeakSet();
		accountEventBound.set(owner, bound);
	}
	if (bound.has(ctx)) return;
	bound.add(ctx);
	try {
		if (typeof ctx.on !== "function") return;
		const clear = () => { state.cache.delete(DEEPSEEK_ACCOUNT_ID); };
		const offSignedOut = ctx.on("deepseek-account/signed-out", clear);
		const offExpired = ctx.on("deepseek-account/session-expired", clear);
		if (typeof ctx.effect === "function") {
			ctx.effect(() => () => {
				if (typeof offSignedOut === "function") offSignedOut();
				if (typeof offExpired === "function") offExpired();
			}, "dsh-stats: deepseek-account invalidation");
		}
	} catch {
		// Minimal/proxy contexts without event emitters simply rely on per-read identity checks.
	}
}

async function resolveSpecEntries(specs, credentials, deepseekIdentity) {
	const raw = await Promise.all(specs.map(async (spec) => {
		let identityTag = null;
		let resolvedKey = null;
		let resolvedKeyError = false;
		let hasResolvedKey = false;
		if (spec.adapter === DEEPSEEK_ACCOUNT_ADAPTER) {
			identityTag = deepseekIdentity;
		} else if (spec.adapter && spec.mode !== "unsupported" && spec.apiKeyRef) {
			hasResolvedKey = true;
			try {
				resolvedKey = await resolveCredential(credentials, spec.apiKeyRef);
				identityTag = secretFingerprint(resolvedKey);
			} catch {
				resolvedKeyError = true;
				identityTag = "err";
			}
		}
		return {
			spec,
			identityTag,
			resolvedKey,
			resolvedKeyError,
			hasResolvedKey,
			matchedByHost: hostMatchedSpecs.has(spec),
			walletRoutes: [spec.id]
		};
	}));

	// Deduplicate official-host custom routes that resolve to the same wallet
	// secret (even under different env var names) into the first route reading
	// that wallet, and collect all sharing route IDs so runway merges their spend.
	const walletKeyOf = (entry) => {
		if (entry.spec.adapter !== "deepseek-balance" && entry.spec.adapter !== "moonshot-balance") return null;
		if (entry.resolvedKey) return `${entry.spec.adapter}\nkey:${secretFingerprint(entry.resolvedKey)}`;
		if (entry.spec.apiKeyRef) return `${entry.spec.adapter}\nref:${entry.spec.apiKeyRef}`;
		return null;
	};
	const primaryByWallet = new Map();
	for (const entry of raw) {
		if (entry.matchedByHost) continue;
		const key = walletKeyOf(entry);
		if (key && !primaryByWallet.has(key)) primaryByWallet.set(key, entry);
	}
	const deduped = [];
	for (const entry of raw) {
		if (!entry.matchedByHost) {
			deduped.push(entry);
			continue;
		}
		const key = walletKeyOf(entry);
		const existing = key ? primaryByWallet.get(key) : null;
		if (existing) {
			if (!existing.walletRoutes.includes(entry.spec.id)) existing.walletRoutes.push(entry.spec.id);
			continue;
		}
		if (key) primaryByWallet.set(key, entry);
		deduped.push(entry);
	}
	return deduped;
}

async function collectAccounts(owner, ctx, options = {}) {
	const deps = options.deps || {};
	const now = (deps.now || Date.now)();
	const state = registryState(owner);
	bindAccountInvalidation(owner, ctx, state);
	const credentials = credentialsFrom(ctx);
	const { specs, service, deepseekIdentity } = await accountSpecs(ctx, credentials);
	// A later sign-in may be a different account: never reuse the last one's balance.
	if (!service) state.cache.delete(DEEPSEEK_ACCOUNT_ID);
	const baseDeps = service ? { ...deps, deepseekAccount: service } : deps;
	const entries = await resolveSpecEntries(specs, credentials, deepseekIdentity);
	const accounts = await Promise.all(entries.map(async (entry) => {
		const { spec, identityTag, resolvedKey, resolvedKeyError, hasResolvedKey, walletRoutes } = entry;
		const queryDeps = hasResolvedKey ? { ...baseDeps, resolvedKey, resolvedKeyError } : baseDeps;
		const routesTag = walletRoutes.length > 1 ? walletRoutes : null;
		const signature = identityTag === null && !routesTag
			? JSON.stringify(spec)
			: JSON.stringify([spec, identityTag, routesTag]);
		const hit = state.cache.get(spec.id);
		const age = now - (hit?.account?.fetchedAt || 0);
		const settled = hit?.account?.status === "ok" || hit?.account?.status === "unsupported";
		const successTtl = deps.cacheMs ?? CACHE_MS;
		const ttl = settled ? successTtl : Math.min(successTtl, deps.errorCacheMs ?? ERROR_CACHE_MS);
		// While a manual refresh is running, a regular read waits for its result
		// instead of putting the balance from before the refresh back on screen.
		const refreshing = state.inflight.get(spec.id)?.signature === signature;
		let account;
		if (!options.force && !refreshing && hit?.signature === signature && age >= 0 && age < ttl) {
			account = hit.account;
		} else {
			account = await refreshOne(state, spec, credentials, queryDeps, signature);
		}
		if (routesTag && account && !account.walletRoutes) {
			account = { ...account, walletRoutes: [...walletRoutes] };
			if (state.cache.get(spec.id)?.signature === signature) {
				state.cache.set(spec.id, { signature, account });
			}
		}
		return account;
	}));
	const warnings = accounts.filter((account) => account.status !== "ok" && account.status !== "unsupported" && account.status !== "not-configured").map((account) => ({
		providerId: account.id,
		code: String(account.errorCode || account.status).toUpperCase().replace(/[^A-Z0-9]+/g, "_"),
		message: STATUS_MESSAGES[account.status] || "provider account query failed"
	}));
	return { generatedAt: now, accounts, warnings };
}

async function providerViews(owner, ctx) {
	const now = Date.now();
	const state = registryState(owner);
	bindAccountInvalidation(owner, ctx, state);
	const credentials = credentialsFrom(ctx);
	const { specs, deepseekIdentity } = await accountSpecs(ctx, credentials);
	const entries = await resolveSpecEntries(specs, credentials, deepseekIdentity);
	const providers = await Promise.all(entries.map(async (entry) => {
		const { spec, identityTag, resolvedKey, hasResolvedKey, walletRoutes } = entry;
		const routesTag = walletRoutes.length > 1 ? walletRoutes : null;
		const signature = identityTag === null && !routesTag
			? JSON.stringify(spec)
			: JSON.stringify([spec, identityTag, routesTag]);
		const hit = state.cache.get(spec.id);
		const cached = hit?.signature === signature ? hit.account : null;
		const keyPresent = hasResolvedKey ? !!resolvedKey : null;
		// The sign-in is only listed while the account service holds it.
		const configured = spec.adapter === DEEPSEEK_ACCOUNT_ADAPTER
			|| spec.adapter !== null && (cached ? cached.status !== "not-configured" : (keyPresent !== null ? keyPresent : await hasCredential(credentials, spec.apiKeyRef)));
		return {
			id: spec.id,
			displayName: spec.displayName,
			providerFamily: spec.providerFamily,
			accountMode: spec.mode,
			adapter: spec.adapter,
			configured,
			status: cached?.status || (spec.adapter ? "pending" : "unsupported"),
			fetchedAt: cached?.fetchedAt || null
		};
	}));
	return { generatedAt: now, providers };
}

export {
	AccountError,
	configuredProviders,
	accountSpec,
	genericUsageView,
	requestTemplate,
	queryProviderAccount,
	collectAccounts,
	providerViews,
	STATUS_MESSAGES
};
