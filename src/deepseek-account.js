/*
 * DeepSeek account sign-in (dsh-llm-deepseek-account).
 *
 * The sign-in has no API key. Its wallet is read through the host's optional
 * `deepseekAccount` service, which owns the stored grant, token refresh and
 * 401 expiry. This module never sees the grant.
 */

import { createHash } from "node:crypto";

const DEEPSEEK_ACCOUNT_ID = "deepseek-account";
const DEEPSEEK_ACCOUNT_ADAPTER = "deepseek-account";

function hashStateIdentity(state) {
	try {
		return createHash("sha256").update(JSON.stringify(state)).digest("hex").slice(0, 16);
	} catch {
		return null;
	}
}

function usableService(service) {
	return !!service && typeof service.getState === "function" && typeof service.getBalance === "function";
}

function linkOrNull(value) {
	if (typeof value !== "string") return null;
	try {
		const url = new URL(value);
		return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
	} catch {
		return null;
	}
}

/**
 * Whether the service holds a stored sign-in, and where to top up.
 * Returns null without a usable service or when signed out. A state read that
 * throws (an unreadable credential record) still lists the account, so the
 * balance read reports the failure instead of the row disappearing.
 */
async function readAccountState(service) {
	if (!usableService(service)) return null;
	let state;
	try {
		state = await service.getState();
	} catch {
		return { topUpUrl: null, identityHash: "error" };
	}
	if (state?.status !== "credential-stored") return null;
	let identityHash = null;
	let identityVerified = false;
	// Real DSH 0.3.0+ getState() only reports { status, attempt, links } without
	// an account ID. Derive a non-secret fingerprint from getPlatformSession()
	// (origin + userId + current grant token) so direct account switches without
	// an intermediate signed-out read always invalidate cached balances.
	if (typeof service.getPlatformSession === "function") {
		try {
			const session = await service.getPlatformSession();
			if (session === null) return null;
			if (session && typeof session === "object" && (session.token || session.userId)) {
				identityHash = hashStateIdentity([session.origin || "", session.userId || "", session.token || ""]);
				identityVerified = true;
			}
		} catch {
			// Fall through to state-based identity check below.
		}
	}
	if (!identityVerified) {
		const explicitId = state?.accountId ?? state?.userId ?? state?.uid ?? state?.subject ?? state?.email ?? null;
		if (explicitId !== null && explicitId !== undefined && String(explicitId).trim() !== "") {
			identityHash = hashStateIdentity([String(explicitId), state]);
			identityVerified = true;
		} else {
			identityHash = hashStateIdentity(state);
		}
	}
	return { topUpUrl: linkOrNull(state?.links?.topUpUrl), identityHash, identityVerified };
}

const UNKNOWN_VERSION = "0.0.0";
let hostVersion = null;

function versionOf(manifest) {
	const version = (manifest?.default ?? manifest)?.version;
	return typeof version === "string" && /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]*)?$/.test(version) ? version : UNKNOWN_VERSION;
}

/**
 * The DSH version the host runs, for the Platform's x-client-version header.
 * The host does not hand plugins its version, but every DSH package ships in
 * lockstep, and this plugin already imports the host's Typert protocol
 * package. "0.0.0" marks a version that cannot be read. Read once per process.
 */
function dshVersion(load = () => import("@deepseek-ai/dsh-typert-protocol/package.json", { with: { type: "json" } })) {
	hostVersion ??= Promise.resolve().then(load).then(versionOf, () => UNKNOWN_VERSION);
	return hostVersion;
}

/**
 * Request identity for the Platform headers. Locale only selects the language
 * of server-written text, which a balance read does not use.
 */
function accountClient(now, version = UNKNOWN_VERSION) {
	return { version: version, locale: "zh-CN", timezoneOffsetSeconds: -new Date(now).getTimezoneOffset() * 60 };
}

function walletAmount(entry) {
	if (typeof entry?.balance !== "string" && typeof entry?.balance !== "number") return null;
	const amount = Number(entry.balance);
	return Number.isFinite(amount) ? amount : null;
}

/**
 * Recharge and bonus wallets summed per currency, CNY first like the API-key
 * balance. Returns null when no wallet has a readable amount.
 */
function walletTotals(read) {
	const totals = new Map();
	const add = (entries, field) => {
		for (const entry of Array.isArray(entries) ? entries : []) {
			const currency = entry?.currency === "CNY" || entry?.currency === "USD" ? entry.currency : null;
			const amount = walletAmount(entry);
			if (!currency || amount === null) continue;
			const total = totals.get(currency) || { currency, toppedUp: 0, granted: 0 };
			total[field] += amount;
			totals.set(currency, total);
		}
	};
	add(read?.value, "toppedUp");
	add(read?.bonusWallets, "granted");
	return totals.get("CNY") || totals.get("USD") || null;
}

export { DEEPSEEK_ACCOUNT_ID, DEEPSEEK_ACCOUNT_ADAPTER, usableService, readAccountState, dshVersion, versionOf, accountClient, walletTotals };
