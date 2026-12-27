let react = require("react");
let primitives = require("@deepseek-ai/dsh-client-ui-primitives");
let { parsePricingResult, parseAggregateResult, parseBalanceResult, parseAccountResult, parseProvidersResult } = require("./rpc-client.js");
const { EMPTY_VIEW, MAX_VISIBLE_PROJECTS, SLOT_MS, cacheSavings, costOf, exportFileName, fmtClock, fmtCost, fmtCostSummary, fmtDuration, fmtN, fmtSessionCounts, fmtSharePct, fmtTokens, fmtTps, identityForUsage, projectCostSummary, projectSessions, sessionCost, sessionCostSummary, sessionCounts, sessionExportUsages, usageCost, usageCostDetail } = require("./client-format.cjs");
const { activityDates, addBucket, aggregate, applyDate, applyMonth, applyMonthRange, applyRange, buildTimeline, createOpenStore, display, emptyBucket, enrichSessionProjection, fmtDateCN, hasTokenUsage, loadPref, localDayKey, modelAgg, modelDisplayName, modelNameOnly, monthlyFromDays, projectionIdentityOf, projectionSlotUsageOf, providerSpend, removePref, savePref, sessionDayTokens, streakAndActive, weeklyFromDays } = require("./client-data.cjs");
const { NS, STATS_REMOTE_CONTRIBUTION, alertsRemote, budgetRemote, inject, openStatsSession, readAccountRemote, readProvidersRemote, subagentAddressFor } = require("./client-remote.cjs");
const { aggregateSnapshotFingerprint, readAggregateSnapshot, snapshotMatchesWorkspaces, writeAggregateSnapshot } = require("./client-cache.cjs");
const { createAlertSync } = require("./client-alert-sync.cjs");
const { createBudgetSync } = require("./client-budget-sync.cjs");
const { normalizeMonthlyBudget } = require("./monthly-budget.cjs");
const { balanceGlance, createGlanceStore, glanceView, withTodaySpend } = require("./client-glance.cjs");
const { LayerContext, createLayerStack, escapeAction, trapTab, useDialogFocus } = require("./client-dialog.cjs");
const { StatusIndicator, StatusBanner, WrappedBubble, ExportMenu, PricingDrawer } = require("./client-header.cjs");
const { wrappedWindowState, summarizeWrappedYear, buildWrappedPrompt, clearWrappedToast, launchWrappedInChat } = require("./client-wrapped.cjs");
const { BalanceView } = require("./client-balance.cjs");
const { balanceHeaderState, normalizeBalanceAlerts } = require("./client-balance-model.cjs");
const { IconRefresh, IconGear } = require("./client-icons.cjs");
const { overviewTotals, previousActiveDate, activityMonths, monthComparison, cnyAmount, costDelta, costShares, activeDayCount, tokenDates, sortProjects, defaultSortDir, pendingFocus, compareProjectCost, missingModels, createSingleFlight, formatMarkdownSummary } = require("./client-overview-model.cjs");
const { OverviewTools, OverviewKpis, OverviewStrip, visibleDurationMs, ProjectTable, pageRows } = require("./client-overview.cjs");
const { TIMELINE_PREF_DEFAULTS, normalizeTimelinePrefs, projectDurations } = require("./client-timeline-model.cjs");
const { TRENDS_PREF_DEFAULTS, monthPoints, normalizeTrendsPrefs } = require("./client-trends-model.cjs");
const { TimelineView } = require("./client-timeline.cjs");
const { TrendsView } = require("./client-trends.cjs");
const { hideTip, tipProps, tipRows } = require("./client-tip.cjs");

var e = react.createElement;
var useState = react.useState;
var useMemo = react.useMemo;
var useEffect = react.useEffect;
var useRef = react.useRef;
var useCallback = react.useCallback;
var Fragment = react.Fragment;
var TAB_NAMES = ["overview", "timeline", "trends", "balance"];
var TRIGGER_TIP_DELAY_MS = 400;
var CLIENT_PREWARM_DELAY_MS = 2000;
// Harness 0.1.7 primitives dropped the size-suffixed icons; Regular takes the same size prop.
var IconDataOutline16 = primitives.IconDataOutline16 || primitives.IconDataOutlineRegular;
var IconCloseOutline16 = primitives.IconCloseOutline16 || primitives.IconCloseOutlineRegular;
function usePref(key, def) {
	var pair = useState(() => loadPref(key, def));
	var val = pair[0], setVal = pair[1];
	useEffect(() => { savePref(key, val); }, [key, val]);
	return [val, setVal];
}

// ------------------------------------------------------------------
// CSS
// ------------------------------------------------------------------
const CSS_ID = "@rongyi7/dsh-stats/styles.css";
const { css } = require("./client-styles.cjs");

// ------------------------------------------------------------------
// 组件
// ------------------------------------------------------------------
// The trigger carries the last balance read: a dot when an account is used
// up, below its alert line or under 3 days, and a quick view on hover. It
// reads nothing itself; the panel updates the glance after each balance read.
function StatsTrigger(props) {
	var wide = props.wide;
	var t = props.t;
	var onOpen = props.onOpen;
	var useStatsOpen = props.useStatsOpen || function() { return null; };
	var useBalanceGlance = props.useBalanceGlance || function() { return null; };
	var open = useStatsOpen((o) => o);
	var glance = useBalanceGlance((g) => g);
	var isOpen = !!(open && open.open);
	var isOpenRef = useRef(isOpen);
	isOpenRef.current = isOpen;
	useEffect(function() {
		hideTip();
		return function() { hideTip(); };
	}, [isOpen]);
	var hasGlance = !!glance;
	useEffect(function() {
		if (!hasGlance && !isOpen) hideTip();
	}, [hasGlance, isOpen]);
	var dot = glance && glance.tone !== "ok" ? glance.tone : null;
	var tip = useMemo(function() {
		if (!glance) return null;
		// Hover moves re-ask for the HTML; the peak lookahead is worth computing once a minute.
		var cache = { minute: null, html: "" };
		return tipProps(function() {
			var now = Date.now(), minute = Math.floor(now / 60000);
			if (cache.minute !== minute) {
				// The rail shows no label, so its quick view also names the entry.
				var view = glanceView(glance, t, now, { named: !wide });
				cache = { minute: minute, html: tipRows(view.title, view.rows) };
			}
			return cache.html;
		}, {
			delayMs: TRIGGER_TIP_DELAY_MS,
			isDisabled: function() { return isOpenRef.current; }
		});
	}, [glance, t, wide]);
	var label = dot ? t("glance.attention") : t("trigger");
	return e("button", Object.assign({
		type: "button",
		className: "dss-trigger " + (wide ? "wide" : "rail"),
		onClick: () => { hideTip(); onOpen(); },
		title: tip ? undefined : t("trigger"),
		"aria-label": label,
		"aria-haspopup": "dialog",
		"aria-expanded": isOpen
	}, tip),
		e("span", { className: "dss-trigger-icon" },
			e(IconDataOutline16, { size: 16 }),
			dot ? e("i", { className: "dss-trigger-dot is-" + dot, "aria-hidden": "true" }) : null),
		wide ? e("span", { className: "dss-trigger-label" }, t("trigger")) : null
	);
}

function projectColorIndexes(projects) {
	var indexes = new Map();
	// Match the host timeline: color slots follow project id order so an
	// activity-order change cannot recolor unrelated projects.
	(projects || []).slice().sort(function(a, b) { return String(a.id).localeCompare(String(b.id)); }).forEach(function(project, index) { indexes.set(project.id, index % 16); });
	return indexes;
}

function projectColorIndex(project, indexes, fallbackIndex) {
	var index = indexes && indexes.get(project.id);
	var value = Number.isInteger(index) ? index : Number.isInteger(fallbackIndex) ? fallbackIndex : 0;
	return ((value % 16) + 16) % 16;
}

function download(filename, content, mime) {
	var blob = new Blob([content], { type: mime || "application/octet-stream" });
	var url = URL.createObjectURL(blob);
	var a = document.createElement("a");
	a.href = url; a.download = filename; document.body.appendChild(a); a.click();
	setTimeout(function () { document.body.removeChild(a); URL.revokeObjectURL(url); }, 0);
}
function exportJSON(projects, scope) {
	download(exportFileName(scope, "json"), JSON.stringify(projects, null, 2), "application/json");
}
function csvField(value) {
	if (value == null) return "";
	var text = String(value);
	if (typeof value === "string" && (/^\s*[=+@-]/.test(text) || /^[\t\r\n]/.test(text))) text = "'" + text;
	return /[",\r\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text;
}

// 宿主已下发会话级权威费用且没有可拆分的明细行时，明细行沿用会话汇总口径，
// 避免同一会话在项目汇总列与 CSV 明细行出现两个不同金额。
function hostCostDetail(session) {
	if (!session || !session.cost || !Array.isArray(session.cost.totals) || !session.cost.totals.length) return null;
	var summary = sessionCostSummary(session);
	var total = summary && Array.isArray(summary.totals) && summary.totals.length ? summary.totals[0] : null;
	if (!total) return null;
	return {
		currency: total.currency || "",
		amount: total.amount,
		status: summary.status,
		exactAmount: total.exactAmount,
		estimatedAmount: total.estimatedAmount,
		unpricedTokens: summary.unpricedTokens || 0,
		ruleId: "",
		sourceUrl: "",
		retrievedAt: ""
	};
}

function projectCsvTable(projects, t) {
	var headers = [
		t("th.project"), t("w.path"), t("w.sessionTotal"), t("th.sessions"), t("th.turns"), t("th.steps"), t("th.llm"), t("th.tool"),
		t("th.input"), t("th.output"), t("th.cacheHit"), t("th.cost"),
		"sessionId", "sessionTitle", "updatedAt", "quality", "slotStart", "providerId", "providerFamily", "modelRaw", "modelCanonical", "accountType",
		"serviceTier", "contextTokens", "uncachedInput", "cacheRead", "cacheWrite", "tokenOutput", "reasoning", "currency", "costAmount", "costStatus",
		"exactAmount", "estimatedAmount", "unpricedTokens", "ruleId", "pricingSource", "pricingRetrievedAt"
	];
	var rows = [headers];
	(projects || []).forEach(function (project) {
		var stats = project.stats || {};
		var summary = projectCostSummary(project);
		var projectFields = [
			project.name, project.path, project.sessionCount, fmtSessionCounts(sessionCounts(project.sessions)),
			stats.turns, stats.steps, Math.round(stats.llmMs || 0), Math.round(stats.toolMs || 0),
			stats.inputTokens, stats.outputTokens, stats.cacheHitPct == null ? "" : stats.cacheHitPct, fmtCostSummary(summary, t)
		];
		if (!project.sessions || !project.sessions.length) {
			rows.push(projectFields.concat(new Array(19).fill(""), summary.status, "", "", summary.unpricedTokens || 0, "", "", ""));
			return;
		}
		project.sessions.forEach(function (session) {
			var usages = sessionExportUsages(session);
			var hasSlotRows = Array.isArray(session.slotUsage) && session.slotUsage.length > 0;
			var hostCost = !hasSlotRows && usages.length === 1 ? hostCostDetail(session) : null;
			usages.forEach(function (usage) {
				var identity = identityForUsage(usage, session.modelRaw || session.model, session.providerId, session.accountType);
				var cost = hostCost || usageCostDetail(usage, session.modelRaw || session.model, session.providerId, session.accountType);
				var updatedAt = session.updatedAt == null ? null : new Date(session.updatedAt);
				rows.push(projectFields.concat([
					session.id, session.title, updatedAt && !isNaN(updatedAt.getTime()) ? updatedAt.toISOString() : "", session.quality || "",
					Number.isFinite(usage.slot) ? new Date(usage.slot * SLOT_MS).toISOString() : "",
					identity.providerId, identity.providerFamily, identity.modelRaw, usage.modelCanonical || cost.modelCanonical || identity.modelCanonical, identity.accountType,
					usage.serviceTier || "standard", Number.isFinite(usage.contextTokens) ? usage.contextTokens : "",
					usage.uncached || 0, usage.cacheRead || 0, usage.cacheWrite || 0, usage.output || 0, usage.reasoning || 0,
					cost.currency, cost.amount, cost.status, cost.exactAmount, cost.estimatedAmount, cost.unpricedTokens,
					cost.ruleId, cost.sourceUrl, cost.retrievedAt
				]));
			});
		});
	});
	return rows;
}

function exportCSV(projects, t, scope) {
	var lines = projectCsvTable(projects, t).map(function(row) { return row.map(csvField).join(","); });
	download(exportFileName(scope, "csv"), "\uFEFF" + lines.join("\n"), "text/csv;charset=utf-8");
}

function copyTextToClipboard(text) {
	if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
		return navigator.clipboard.writeText(text).then(function() { return true; }).catch(function() { return fallbackCopy(text); });
	}
	return Promise.resolve(fallbackCopy(text));
}

function fallbackCopy(text) {
	if (typeof document === "undefined" || !document.body) return false;
	var area = document.createElement("textarea");
	area.value = text;
	area.setAttribute("readonly", "");
	area.style.position = "fixed";
	area.style.opacity = "0";
	document.body.appendChild(area);
	area.select();
	var ok = false;
	try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
	document.body.removeChild(area);
	return ok;
}

// Periodic refresh re-reads every session and queries account providers. Skip
// ticks while the window is hidden; on return, refresh once if a full period
// passed, otherwise the next tick catches up.
var AUTO_REFRESH_MS = 60000;
// Header state when a request starts. Returning prev leaves it untouched.
function requestStartState(prev, hasData, background) {
	if (background && hasData) return prev;
	return { kind: hasData ? "refreshing" : "loading", error: null, at: prev.at };
}
function documentHasFocus() {
	return typeof document !== "undefined" && typeof document.hasFocus === "function" && document.hasFocus();
}
function autoRefreshScheduler(refresh, doc, now) {
	var last = now();
	return {
		tick: function() {
			if (doc && doc.hidden) return;
			last = now();
			refresh();
		},
		visible: function() {
			if (doc && doc.hidden) return;
			if (now() - last < AUTO_REFRESH_MS) return;
			last = now();
			refresh();
		}
	};
}

function isEditableTarget(target) {
	if (!target || typeof target !== "object") return false;
	var tag = String(target.tagName || "").toUpperCase();
	if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
	if (target.isContentEditable === true) return true;
	return false;
}

// Single-key panel shortcuts active when no layer/drawer is open and focus is not in an input.
function panelShortcutAction(ev, ctx) {
	if (!ev || ev.ctrlKey || ev.metaKey || ev.altKey || ev.defaultPrevented) return null;
	if (!ctx || ctx.layerSize > 0 || ctx.drawerOpen) return null;
	if (isEditableTarget(ev.target)) return null;
	var key = ev.key;
	if (key === "1" || key === "2" || key === "3" || key === "4") {
		return { kind: "tab", tab: TAB_NAMES[Number(key) - 1] };
	}
	if (key === "[" || key === "]") {
		if (ctx.tab !== "overview" && ctx.tab !== "timeline") return null;
		return { kind: "step", delta: key === "[" ? -1 : 1 };
	}
	if (key === "t" || key === "T") {
		if (ctx.tab !== "overview" && ctx.tab !== "timeline") return null;
		return { kind: "today" };
	}
	if (key === "r" || key === "R") {
		return ctx.refreshing ? null : { kind: "refresh" };
	}
	return null;
}

function StatsPanel(props) {
	var open = props.useStatsOpen((o) => o);
	var useBalanceGlance = props.useBalanceGlance || function() { return null; };
	var panelGlance = useBalanceGlance((g) => g);
	// Mount beside #root on DSH hosts that publish useDocumentPortal() so the
	// modal clears Electron macOS data-window-drag rows and .overlayLayer's z-index.
	var Portal = typeof props.useDocumentPortal === "function" ? props.useDocumentPortal() : null;
	var isOpen = !!(open && open.open);
	var panelRef = useRef(null);
	var layerStackRef = useRef(null);
	if (!layerStackRef.current) layerStackRef.current = createLayerStack();
	var layerStack = layerStackRef.current;
	var [remoteData, setRemoteData] = useState(null);
	var [hasLiveAggregate, setHasLiveAggregate] = useState(false);
	var remoteDataRef = useRef(remoteData);
	remoteDataRef.current = remoteData;
	var liveAggregateResolvedRef = useRef(false);
	var liveAggregateFailedRef = useRef(false);
	var snapshotHydratedRef = useRef(false);
	var snapshotHydratingRef = useRef(false);
	var lastPersistedFingerprintRef = useRef(null);
	var lastHandledRefreshTickRef = useRef(0);
	var lastLiveAtRef = useRef(0);
	var resolvedHostScopeRef = useRef(null);
	var prewarmStartedRef = useRef(false);
	var mountedRef = useRef(true);
	useEffect(() => function() { mountedRef.current = false; }, []);
	var aggregateFlightRef = useRef(null);
	if (!aggregateFlightRef.current) aggregateFlightRef.current = createSingleFlight();
	// Browser snapshots are only inputs to the local fallback. Once host data
	// arrives, streaming session events must not wake the entire statistics UI.
	var needsFallback = isOpen && !remoteData;
	var sessionsSnap = props.useSessions((s) => needsFallback ? s : null);
	var workspacesSnap = props.useWorkspaces((w) => needsFallback ? w : null);
	var workspacesSnapRef = useRef(workspacesSnap);
	workspacesSnapRef.current = workspacesSnap;
	var cacheScope = typeof props.cacheScope === "string" && props.cacheScope ? props.cacheScope : null;
	var onClose = props.onClose;
	var onOpenSession = props.onOpenSession;
	var t = props.t;
	var aggregateRemote = props.aggregate;
	var gearRef = useRef(null);
	var drawerRef = useRef(null);
	var drawerOpenerRef = useRef(null);
	var pendingNonceRef = useRef(0);
	var [drawer, setDrawer] = useState({ open: false, focusModel: null });
	var balanceRemote = props.balance;
	var providersRemote = props.providers;
	var remoteMountError = props.remoteError;
	var tabPair = usePref("tab", "overview");
	var tabValue = tabPair[0];
	var tab = TAB_NAMES.indexOf(tabValue) >= 0 ? tabValue : "overview";
	var setTab = tabPair[1];
	var [focusedTab, setFocusedTab] = useState(tab);
	var hiddenPair = usePref("hidden", {});
	var hiddenValue = hiddenPair[0];
	var hidden = hiddenValue && typeof hiddenValue === "object" && !Array.isArray(hiddenValue) ? hiddenValue : {};
	var setHidden = hiddenPair[1];
	var navPair = usePref("nav", { mode: "day", date: null });
	var storedNav = navPair[0] && typeof navPair[0] === "object" && !Array.isArray(navPair[0]) ? navPair[0] : {};
	var setNav = navPair[1];
	var timelinePair = usePref("timeline", TIMELINE_PREF_DEFAULTS);
	var timelinePrefs = normalizeTimelinePrefs(timelinePair[0]);
	var setTimelinePrefs = useCallback(function(patch) {
		timelinePair[1](function(current) {
			return normalizeTimelinePrefs(Object.assign({}, normalizeTimelinePrefs(current), patch));
		});
	}, [timelinePair[1]]);
	// Alert lines live on the host, so desktop and Web share them. Until the host
	// answers, or on a host without the store, the lines kept in this browser apply.
	var alertStore = props.alertStore;
	var [localAlerts, setLocalAlerts] = useState(function() { return normalizeBalanceAlerts(loadPref("balanceAlerts", {})); });
	var [hostAlerts, setHostAlerts] = useState(null);
	var balanceAlerts = hostAlerts || localAlerts;
	var saveLocalAlerts = useCallback(function(next) {
		setLocalAlerts(next);
		savePref("balanceAlerts", next);
	}, []);
	var alertSync = useMemo(function() {
		return alertStore ? createAlertSync(alertStore, {
			readLocal: function() { return normalizeBalanceAlerts(loadPref("balanceAlerts", {})); },
			saveLocal: saveLocalAlerts,
			clearLocal: function() { removePref("balanceAlerts"); },
			onHostLines: setHostAlerts
		}) : null;
	}, [alertStore, saveLocalAlerts]);
	var budgetStore = props.budgetStore;
	var [localBudget, setLocalBudget] = useState(function() { return normalizeMonthlyBudget(loadPref("monthlyBudget", null)); });
	var [hostBudget, setHostBudget] = useState(undefined);
	var monthlyBudget = hostBudget !== undefined ? hostBudget : localBudget;
	var saveLocalBudget = useCallback(function(next) {
		var clean = normalizeMonthlyBudget(next);
		setLocalBudget(clean);
		if (clean) savePref("monthlyBudget", clean);
		else removePref("monthlyBudget");
	}, []);
	var budgetSync = useMemo(function() {
		return budgetStore ? createBudgetSync(budgetStore, {
			readLocal: function() { return normalizeMonthlyBudget(loadPref("monthlyBudget", null)); },
			saveLocal: saveLocalBudget,
			clearLocal: function() { setLocalBudget(null); removePref("monthlyBudget"); },
			onHostBudget: setHostBudget
		}) : null;
	}, [budgetStore, saveLocalBudget]);
	useEffect(function() {
		if (!isOpen || !budgetSync) return;
		budgetSync.visit().catch(function() {});
	}, [isOpen, budgetSync]);
	var setMonthlyBudget = useCallback(function(next) {
		if (!budgetSync) { saveLocalBudget(next); return Promise.resolve("local"); }
		return budgetSync.edit(next, { host: hostBudget, value: monthlyBudget });
	}, [budgetSync, saveLocalBudget, hostBudget, monthlyBudget]);
	// Resolves once the line is kept; rejects when the host refused it, for the
	// alert popover to say so.
	var setBalanceAlert = useCallback(function(id, value) {
		if (!alertSync) {
			var next = Object.assign({}, balanceAlerts);
			if (value) next[id] = value; else delete next[id];
			saveLocalAlerts(next);
			return Promise.resolve("local");
		}
		var saving = alertSync.edit(id, value, { host: hostAlerts, lines: balanceAlerts });
		saving.catch(function(error) {
			console.warn("[dsh-stats] 余额提醒保存失败:", error);
		});
		return saving;
	}, [alertSync, balanceAlerts, hostAlerts, saveLocalAlerts]);
	// 旧版本曾保存 7/30/90 模式；这些模式已从界面移除，统一回退到按日。
	var navMode = storedNav.mode === "all" || storedNav.mode === "month" ? storedNav.mode : "day";
	var nav = { mode: navMode, date: storedNav.date || null, month: typeof storedNav.month === "string" ? storedNav.month : null };
	var [sourceState, setSourceState] = useState({ kind: aggregateRemote ? "loading" : "fallback", error: remoteMountError || null, at: null });
	// Background refreshes keep the header state and only spin the refresh icon.
	var [sourceSyncing, setSourceSyncing] = useState(false);
	var [refreshTick, setRefreshTick] = useState(0);
	var [balanceData, setBalanceData] = useState(null);
	var [balanceState, setBalanceState] = useState({ kind: balanceRemote ? "loading" : "unavailable", error: null });
	var [balanceSyncing, setBalanceSyncing] = useState(false);
	var [balanceRefreshRequest, setBalanceRefreshRequest] = useState({ tick: 0, force: false });
	var [balanceProviders, setBalanceProviders] = useState(null);
	var providersAnswerRef = useRef(null);
	// Set when a top-up / manage link opens the provider console; the first balance
	// read once the window has focus again skips the host cache.
	var balanceLinkRef = useRef(false);
	var onBalanceLink = useCallback(function() { balanceLinkRef.current = true; }, []);
	var markDismiss = useDialogFocus(panelRef, isOpen);
	var dismiss = useCallback(function() { markDismiss(); onClose("dismiss"); }, [markDismiss, onClose]);
	var closeDrawer = useCallback(function() { setDrawer({ open: false, focusModel: null }); }, []);
	var openDrawer = function(focusModel, opener) {
		drawerOpenerRef.current = opener || gearRef.current;
		setDrawer({ open: true, focusModel: focusModel || null });
	};
	var openPricing = function(focus, opener) {
		if (!focus) { openDrawer(null, opener || gearRef.current); return; }
		pendingNonceRef.current += 1;
		openDrawer({ provider: focus.provider, model: focus.model, nonce: pendingNonceRef.current }, opener || gearRef.current);
	};
	// Timeline lanes the user expanded; kept across dates while the panel is open.
	var [timelineLanes, setTimelineLanes] = useState(function() { return new Set(); });
	var toggleTimelineLane = useCallback(function(id) {
		setTimelineLanes(function(current) {
			var next = new Set(current);
			if (next.has(id)) next.delete(id); else next.add(id);
			return next;
		});
	}, []);
	useEffect(function() { if (isOpen) setFocusedTab(tab); }, [isOpen, tab]);
	useEffect(function() {
		if (isOpen) return;
		drawerOpenerRef.current = null;
		setDrawer(function(current) {
			return current.open || current.focusModel ? { open: false, focusModel: null } : current;
		});
		setTimelineLanes(function(current) { return current.size ? new Set() : current; });
	}, [isOpen]);

	// A background request leaves the header as it is while data exists. A
	// manual one that joins a running background request still shows its state.
	var requestAggregate = useCallback(function(background, options) {
		if (!aggregateRemote) {
			setSourceState({ kind: "fallback", error: remoteMountError || null, at: null });
			return null;
		}
		var hasData = !!remoteDataRef.current;
		setSourceState(function(prev) { return requestStartState(prev, hasData, background); });
		return aggregateFlightRef.current(function() {
			setSourceSyncing(true);
			return aggregateRemote().then((r) => {
				liveAggregateFailedRef.current = false;
				liveAggregateResolvedRef.current = true;
				lastLiveAtRef.current = Date.now();
				setHasLiveAggregate(true);
				setRemoteData(r);
				setSourceState({ kind: r.meta?.degraded ? "partial" : "exact", error: r.meta?.warnings?.filter(function(w) { return !/^OFFICIAL_.*_USED$/.test(w.code) && w.code !== "OFFICIAL_LEGACY_DESCRIPTOR" && w.code !== "SESSION_CACHE_STALE" && w.code !== "SESSION_ORPHAN_FORK_DISCARDED"; }).map(function(w) { return w.message; }).join("; ") || null, at: r.meta?.generatedAt ?? Date.now() });
				if (r?.meta?.hostScope) resolvedHostScopeRef.current = r.meta.hostScope;
				var writeScope = cacheScope || r?.meta?.hostScope || resolvedHostScopeRef.current;
				if (props.disableSnapshotCache !== true && writeScope) {
					var fp = aggregateSnapshotFingerprint(r);
					if (fp === null || lastPersistedFingerprintRef.current !== fp) {
						void writeAggregateSnapshot(r, { scope: writeScope }).then(function(ok) {
							if (ok && fp !== null) lastPersistedFingerprintRef.current = fp;
						}).catch(function() {});
					}
				}
			}).catch((err) => {
				liveAggregateFailedRef.current = true;
				console.warn("[dsh-stats] aggregate 调用失败:", err);
				setSourceState({ kind: remoteDataRef.current ? "stale" : "fallback", error: err?.message || String(err), at: remoteDataRef.current?.meta?.generatedAt || null });
			}).finally(function() { setSourceSyncing(false); });
		}, { rerun: Boolean(options && options.rerun) });
	}, [aggregateRemote, remoteMountError, props.disableSnapshotCache, cacheScope]);

	// Asked once per mount. The snapshot scope and the balance skeleton share the
	// answer, also when the panel opens on the balance tab and both want it at
	// once. A failed answer is dropped, so the next caller asks again.
	var askProviders = useCallback(function() {
		if (providersAnswerRef.current) return providersAnswerRef.current;
		var answer = Promise.resolve().then(function() { return providersRemote(); }).then(function(result) {
			if (result && Array.isArray(result.providers)) setBalanceProviders(result.providers);
			return result;
		}).catch(function() {
			if (providersAnswerRef.current === answer) providersAnswerRef.current = null;
			return null;
		});
		providersAnswerRef.current = answer;
		return answer;
	}, [providersRemote]);

	// Hydrate the last known host snapshot from IndexedDB only after confirming
	// a trusted hostScope (via explicit cacheScope or the fast host providers
	// handshake) so snapshots never bleed across DSH environments.
	var hydrateSnapshot = useCallback(function(isCancelled) {
		if (!aggregateRemote || props.disableSnapshotCache === true) return;
		if (snapshotHydratedRef.current || snapshotHydratingRef.current || remoteDataRef.current || liveAggregateResolvedRef.current || liveAggregateFailedRef.current) return;
		snapshotHydratingRef.current = true;
		var resolveScope = cacheScope
			? Promise.resolve(cacheScope)
			: resolvedHostScopeRef.current
				? Promise.resolve(resolvedHostScopeRef.current)
				: typeof providersRemote === "function"
					? askProviders().then(function(res) {
						var scope = typeof res?.hostScope === "string" && res.hostScope ? res.hostScope : null;
						if (scope) resolvedHostScopeRef.current = scope;
						return scope;
					})
					: Promise.resolve(null);
		resolveScope.then(function(trustedScope) {
			if ((isCancelled && isCancelled()) || !trustedScope || liveAggregateResolvedRef.current || liveAggregateFailedRef.current || remoteDataRef.current) {
				snapshotHydratingRef.current = false;
				return null;
			}
			return readAggregateSnapshot({ scope: trustedScope, expectedHostScope: trustedScope });
		}).then(function(cached) {
			snapshotHydratingRef.current = false;
			if (isCancelled && isCancelled()) return;
			snapshotHydratedRef.current = true;
			if (!cached || liveAggregateResolvedRef.current || liveAggregateFailedRef.current || remoteDataRef.current) return;
			if (!snapshotMatchesWorkspaces(cached, workspacesSnapRef.current)) return;
			lastPersistedFingerprintRef.current = aggregateSnapshotFingerprint(cached);
			setRemoteData(cached);
			setSourceState(function(prev) {
				return prev.kind === "loading" ? { kind: "refreshing", error: null, at: cached.meta?.generatedAt ?? null } : prev;
			});
		}).catch(function() {
			snapshotHydratingRef.current = false;
		});
	}, [aggregateRemote, providersRemote, askProviders, props.disableSnapshotCache, cacheScope]);

	useEffect(() => {
		if (!open || !open.open || !aggregateRemote || props.disableSnapshotCache === true) return;
		var cancelled = false;
		hydrateSnapshot(function() { return cancelled; });
		return function() {
			cancelled = true;
			snapshotHydratingRef.current = false;
		};
	}, [open, aggregateRemote, props.disableSnapshotCache, hydrateSnapshot]);

	// Pre-warm scoped IndexedDB hydration and a quiet host aggregate shortly
	// after the DSH client boots (while the panel is still closed) so opening
	// the Usage panel paints immediately with live data instead of waiting.
	useEffect(() => {
		if (!aggregateRemote || props.disablePrewarm === true) return;
		if (prewarmStartedRef.current || (open && open.open) || remoteDataRef.current || liveAggregateResolvedRef.current) return;
		var cancelled = false;
		var timer = null;
		var doc = typeof document !== "undefined" ? document : null;
		var delayMs = Number.isFinite(props.prewarmDelayMs) && props.prewarmDelayMs >= 0
			? props.prewarmDelayMs
			: CLIENT_PREWARM_DELAY_MS;
		var startPrewarm = function() {
			if (cancelled || !mountedRef.current || prewarmStartedRef.current || remoteDataRef.current || liveAggregateResolvedRef.current) return;
			prewarmStartedRef.current = true;
			hydrateSnapshot(function() { return !mountedRef.current; });
			requestAggregate(true);
		};
		var schedule = function() {
			if (cancelled || timer !== null || prewarmStartedRef.current) return;
			timer = setTimeout(function() {
				timer = null;
				startPrewarm();
			}, delayMs);
		};
		var onVisible = function() {
			if (doc && doc.visibilityState !== "hidden") {
				doc.removeEventListener("visibilitychange", onVisible);
				schedule();
			}
		};
		if (doc && doc.visibilityState === "hidden") {
			doc.addEventListener("visibilitychange", onVisible);
		} else {
			schedule();
		}
		return function() {
			cancelled = true;
			if (timer !== null) clearTimeout(timer);
			if (doc) doc.removeEventListener("visibilitychange", onVisible);
		};
	}, [open, aggregateRemote, props.disablePrewarm, props.prewarmDelayMs, hydrateSnapshot, requestAggregate]);

	useEffect(() => {
		if (!open || !open.open) return;
		if (!aggregateRemote) { setSourceState({ kind: "fallback", error: remoteMountError || null, at: null }); return; }
		prewarmStartedRef.current = true;
		var recentlySynced = !!remoteDataRef.current && liveAggregateResolvedRef.current && Date.now() - lastLiveAtRef.current < 15000;
		requestAggregate(recentlySynced);
	}, [open, aggregateRemote, remoteMountError, requestAggregate]);

	// A manual refresh or pricing change advances refreshTick; rerun: true
	// queues one fresh follow-up read if a stale background refresh is active.
	// Track the last handled tick so reopening the panel does not double-fetch.
	useEffect(() => {
		if (!open || !open.open || !refreshTick) return;
		if (lastHandledRefreshTickRef.current === refreshTick) return;
		lastHandledRefreshTickRef.current = refreshTick;
		requestAggregate(false, { rerun: true });
	}, [refreshTick, open, requestAggregate]);

	// 面板打开期间每 60 秒自动刷新一次；窗口隐藏时暂停，回到前台时按需补一次
	useEffect(() => {
		if (!open || !open.open || !aggregateRemote) return;
		var doc = typeof document !== "undefined" ? document : null;
		var scheduler = autoRefreshScheduler(function() {
			requestAggregate(true);
			setBalanceRefreshRequest((request) => ({ tick: request.tick + 1, force: false }));
		}, doc, Date.now);
		var id = setInterval(scheduler.tick, AUTO_REFRESH_MS);
		if (doc) doc.addEventListener("visibilitychange", scheduler.visible);
		return () => {
			clearInterval(id);
			if (doc) doc.removeEventListener("visibilitychange", scheduler.visible);
		};
	}, [open, aggregateRemote, requestAggregate]);

	// Balance is a live snapshot shown only on its tab; other tabs do not query providers.
	var balanceActive = isOpen && tab === "balance";
	useEffect(() => {
		if (!balanceActive) return;
		if (!balanceRemote) { setBalanceState({ kind: "unavailable", error: null }); return; }
		var cancelled = false;
		var force = balanceRefreshRequest.force;
		// A manual refresh bypasses the host cache once; re-entering the tab uses it again.
		if (force) setBalanceRefreshRequest(function(request) { return { tick: request.tick, force: false }; });
		// Back from a top-up / manage link: also fresh, but in the background.
		var returned = balanceLinkRef.current && documentHasFocus();
		if (returned) balanceLinkRef.current = false;
		// Timer ticks and tab re-entry refresh in the background once rows exist.
		setBalanceState(function(prev) { return requestStartState(prev, !!balanceData, !force); });
		setBalanceSyncing(true);
		balanceRemote(force || returned).then(function(result) {
			if (cancelled) return;
			setBalanceData(result);
			setBalanceState({ kind: "exact", error: null });
		}).catch(function(error) {
			if (cancelled) return;
			setBalanceState({ kind: balanceData ? "stale" : "error", error: error?.message || String(error) });
		}).finally(function() {
			if (!cancelled) setBalanceSyncing(false);
		});
		return function() { cancelled = true; setBalanceSyncing(false); };
	}, [balanceActive, balanceRemote, balanceRefreshRequest.tick]);
	// Each visit to the balance tab reads the shared lines once.
	useEffect(() => {
		if (!balanceActive || !alertSync) return;
		alertSync.visit().catch(function(error) {
			console.warn("[dsh-stats] 余额提醒读取失败:", error);
		});
	}, [balanceActive, alertSync]);
	useEffect(() => {
		if (!balanceActive || typeof window === "undefined") return;
		var onFocus = function() {
			if (balanceLinkRef.current) setBalanceRefreshRequest((request) => ({ tick: request.tick + 1, force: request.force }));
		};
		window.addEventListener("focus", onFocus);
		return () => window.removeEventListener("focus", onFocus);
	}, [balanceActive]);

	// The first-load skeleton names the host's configured providers. It is
	// decoration only: account data stays authoritative.
	useEffect(function() {
		if (balanceActive && providersRemote && !balanceData) askProviders();
	}, [balanceActive, providersRemote, balanceData, askProviders]);

	// Host data does not depend on browser session snapshots; keep it stable across session events.
	var remoteView = useMemo(() => {
		if (!remoteData || !remoteData.projects) return null;
		var projects = remoteData.projects.map((p) => ({
			...p, stats: display(p.stats),
			sessions: (p.sessions || []).map((s) => ({ ...s, subagent: s.subagent === true, stats: display(s.stats) }))
		}));
		return { projects, timeline: remoteData.timeline || { days: [] }, remote: true, meta: remoteData.meta };
	}, [remoteData]);
	// Client aggregation runs only while the panel is open and host data is absent.
	var fallbackView = useMemo(() => {
		if (remoteView || !isOpen) return null;
		var summaries = sessionsSnap && sessionsSnap.byId ? Object.values(sessionsSnap.byId) : [];
		var archivedIds = workspacesSnap?.archivedSessionIds || workspacesSnap?.global?.archivedSessionIds || [];
		var projects = aggregate(summaries, workspacesSnap && workspacesSnap.items, t, archivedIds);
		return { projects, timeline: buildTimeline(projects, 30), remote: false };
	}, [remoteView, isOpen, sessionsSnap, workspacesSnap]);
	var data = remoteView || fallbackView || EMPTY_VIEW;

	// hooks 必须在早退之前调用（React 规则：每次渲染 hooks 数量一致）
	// 颜色基于全量项目顺序分配；按日过滤只筛数据，不得让同一项目重新编号。
	var colorIndexes = useMemo(() => projectColorIndexes(data.projects), [data.projects]);

	// 活动日列表（timeline 中有活动的日期）
	var dates = useMemo(() => activityDates(data.timeline), [data.timeline]);

	// 按日模式的有效日期：nav.date 无效或不在活动日列表时，回退最近活动日
	var effectiveDate = useMemo(() => {
		if (navMode !== "day") return null;
		if (nav.date && dates.indexOf(nav.date) >= 0) return nav.date;
		return dates.length ? dates[dates.length - 1] : null;
	}, [navMode, nav.date, dates]);

	// 有活动的月份；按月模式的有效月份规则同上，回退到最近有活动的月份。
	var months = useMemo(() => activityMonths(dates), [dates]);
	var effectiveMonth = useMemo(() => {
		if (navMode !== "month") return null;
		if (nav.month && months.indexOf(nav.month) >= 0) return nav.month;
		return months.length ? months[months.length - 1] : null;
	}, [navMode, nav.month, months]);
	// 按日 / 按月都是裁剪后的窗口；filterKey 随窗口变化重置分页和展开状态。
	var windowKey = effectiveDate || effectiveMonth;

	// 按日、按月过滤后的项目（全部模式 = 全量）
	var dateProjects = useMemo(() => effectiveDate ? applyDate(data.projects, effectiveDate)
		: effectiveMonth ? applyMonth(data.projects, effectiveMonth) : data.projects,
		[data.projects, effectiveDate, effectiveMonth]);

	// 按日、按月时，项目卡片与趋势只统计有 token 消耗的项目；时间线仍使用完整活动项目。
	var statProjects = useMemo(() => windowKey ? dateProjects.filter(hasTokenUsage) : dateProjects, [windowKey, dateProjects]);

	// 这些 memo 必须放在早退之前，保证面板关闭时 hooks 数量不变。
	var hiddenKey = Object.keys(hidden && typeof hidden === "object" ? hidden : {}).filter(function(id) { return hidden[id]; }).sort().join("\u0000");
	var visibleProjects = useMemo(function() { return statProjects.filter(function(project) { return !hidden[project.id]; }); }, [statProjects, hiddenKey]);
	var activityOnly = !!windowKey && statProjects.length === 0 && dateProjects.length > 0;
	var prevDate = previousActiveDate(dates, effectiveDate);
	var todayKey = localDayKey(Date.now());
	// 当月只和上月同样的天数比；已结束的月份和整个上月比。
	var monthCompare = effectiveMonth ? monthComparison(effectiveMonth, todayKey) : null;
	var monthCompareKey = monthCompare ? monthCompare.previous + ":" + (monthCompare.days || "") : "";
	var previousSummary = useMemo(function() {
		var previousProjects;
		if (monthCompare) previousProjects = applyMonth(data.projects, monthCompare.previous, monthCompare.days);
		else if (prevDate) previousProjects = applyDate(data.projects, prevDate);
		else return null;
		previousProjects = previousProjects.filter(function(project) { return hasTokenUsage(project) && !hidden[project.id]; });
		return overviewTotals(previousProjects).cost;
	}, [data.projects, prevDate, monthCompareKey, hiddenKey]);
	// Active days = days with token usage (the trends rule); only the all-history
	// and month overview cards and the timeline summary read it.
	var tokenDays = useMemo(function() {
		if (navMode === "day" || (tab !== "overview" && tab !== "timeline")) return null;
		return tokenDates(data.projects, hidden);
	}, [navMode, tab, data.projects, hiddenKey]);
	var activeDays = 0;
	if (tokenDays && effectiveMonth) tokenDays.forEach(function(date) { if (date.slice(0, 7) === effectiveMonth) activeDays++; });
	else if (tokenDays) activeDays = tokenDays.size;
	var totals = useMemo(function() { return overviewTotals(visibleProjects); }, [visibleProjects]);
	var saving = useMemo(function() { return tab === "overview" ? cacheSavings(projectSessions(visibleProjects)) : null; }, [tab, visibleProjects]);
	// Development time per project, shared by the overview and the timeline so
	// both pages show the same number for the same day.
	var timelineDurations = useMemo(function() {
		if (tab !== "timeline" && tab !== "overview") return null;
		if (effectiveDate) {
			var day = (data.timeline.days || []).find(function(item) { return item.date === effectiveDate; });
			return projectDurations(day ? [day] : []);
		}
		if (effectiveMonth) {
			return projectDurations((data.timeline.days || []).filter(function(item) { return String(item.date).slice(0, 7) === effectiveMonth; }));
		}
		return projectDurations(data.timeline.days || []);
	}, [tab, effectiveDate, effectiveMonth, data.timeline]);
	var timelineValueOf = function(project) {
		return fmtDuration(timelineDurations ? timelineDurations.get(project.id) || 0 : 0);
	};
	var shares = useMemo(function() { return costShares(visibleProjects); }, [visibleProjects]);
	var pending = useMemo(function() { return pendingFocus(visibleProjects); }, [visibleProjects]);

	// 趋势页偏好与范围（§7.3 第 2 条）。这些 hooks 必须在早退之前，
	// 保证面板关闭时 hooks 数量不变。
	var trendsPair = usePref("trends", TRENDS_PREF_DEFAULTS);
	var trendsPrefs = normalizeTrendsPrefs(trendsPair[0]);
	var setTrendsPrefs = useCallback(function(patch) {
		trendsPair[1](function(current) {
			return normalizeTrendsPrefs(Object.assign({}, normalizeTrendsPrefs(current), patch));
		});
	}, [trendsPair[1]]);
	var wrappedDismissedPair = usePref("wrappedDismissedYear", null);
	var wrappedDismissedYear = wrappedDismissedPair[0];
	var setWrappedDismissedYear = wrappedDismissedPair[1];
	var wrappedWin = wrappedWindowState(typeof props.now === "function" ? props.now() : Date.now());
	var wrappedSummary = useMemo(function() {
		if (!isOpen || !data.projects.length) return { year: wrappedWin.year, hasData: false };
		return summarizeWrappedYear(data.projects, wrappedWin.year, { days: data.timeline.days, hidden: hidden });
	}, [isOpen, data.projects, data.timeline, wrappedWin.year, hiddenKey]);
	// 余额页的「约可用 N 天」：近 7 天原币种费用为主，活跃不足 3 天时按近 30 天兜底。
	var balanceSpend = useMemo(function() {
		return tab === "balance" ? providerSpend(data.projects, todayKey, 7) : null;
	}, [tab, data.projects, todayKey]);
	var balanceSpend30 = useMemo(function() {
		return tab === "balance" ? providerSpend(data.projects, todayKey, 30) : null;
	}, [tab, data.projects, todayKey]);
	// 当日已同步花费快照（仅在面板打开且实时数据到位后顺手计算，避免用未校验的
	// IndexedDB 旧快照把侧边栏悬浮卡误标为刚刚同步）。
	var todaySpend = useMemo(function() {
		if (!isOpen || !data.projects.length || (aggregateRemote && !hasLiveAggregate)) return null;
		var todayProjects = applyDate(data.projects, todayKey).filter(hasTokenUsage);
		if (!todayProjects.length) return null;
		var summary = overviewTotals(todayProjects).cost;
		if (!summary || !Array.isArray(summary.totals)) return null;
		var cny = summary.totals.reduce(function(sum, row) {
			return row && row.currency === "CNY" && Number.isFinite(row.amount) ? sum + row.amount : sum;
		}, 0);
		var partial = summary.status === "partial" || summary.unpricedTokens > 0;
		if (!(cny > 0) && !partial) return null;
		return { date: todayKey, amount: cny, partial: partial };
	}, [isOpen, data.projects, todayKey, aggregateRemote, hasLiveAggregate]);
	// Each balance read updates the sidebar glance, kept across restarts with its time.
	// Only on the balance tab: elsewhere the 7-day spend behind the runway is not computed.
	var glanceStore = props.glanceStore;
	useEffect(function() {
		if (!glanceStore || !balanceData || !balanceActive) return;
		var glance = balanceGlance(balanceData, balanceAlerts, balanceSpend, { spendFallback: balanceSpend30, todaySpend: todaySpend });
		glanceStore.set(glance);
		savePref("balanceGlance", glanceStore.getSnapshot());
	}, [glanceStore, balanceData, balanceAlerts, balanceSpend, balanceSpend30, todaySpend, balanceActive]);
	useEffect(function() {
		if (!glanceStore || !todaySpend || balanceActive) return;
		var next = withTodaySpend(glanceStore.getSnapshot(), todaySpend, Date.now());
		if (!next) return;
		glanceStore.set(next);
		savePref("balanceGlance", glanceStore.getSnapshot());
	}, [glanceStore, todaySpend, balanceActive]);
	var trendsRangeProjects = useMemo(function() {
		if (tab !== "trends") return null;
		if (trendsPrefs.range !== "month") return applyRange(data.projects, todayKey, trendsPrefs.range);
		var allSessions = projectSessions(data.projects);
		var pts = monthPoints(sessionDayTokens(allSessions), null, todayKey);
		if (!pts.length) return data.projects;
		return applyMonthRange(data.projects, pts[0].month, pts[pts.length - 1].month);
	}, [tab, data.projects, todayKey, trendsPrefs.range]);
	var pendingTabFocusRef = useRef(null);
	// U6：跳到总览后把焦点交给总览标签，避免焦点掉到 body。
	useEffect(function() {
		if (pendingTabFocusRef.current !== tab) return;
		pendingTabFocusRef.current = null;
		var node = document.getElementById("dss-tab-" + tab);
		if (node && typeof node.focus === "function") node.focus();
	}, [tab]);
	var openDay = function(date) {
		if (!date || dates.indexOf(date) < 0) return;
		hideTip();
		setNav({ mode: "day", date: date });
		setTab("overview");
		setFocusedTab("overview");
		pendingTabFocusRef.current = "overview";
	};
	var openMonth = function(month) {
		if (!month || months.indexOf(month) < 0) return;
		hideTip();
		setNav({ mode: "month", date: nav.date, month: month });
		setTab("overview");
		setFocusedTab("overview");
		pendingTabFocusRef.current = "overview";
	};

	if (!open || !open.open) return null;

	var toggle = (id) => setHidden((h) => ({ ...(h && typeof h === "object" && !Array.isArray(h) ? h : {}), [id]: !(h && h[id]) }));
	var showAll = function() { setHidden({}); };
	var showWrappedBubble = wrappedWin.inWindow && wrappedSummary.hasData && wrappedDismissedYear !== wrappedWin.year;
	var handleDismissWrapped = function() { setWrappedDismissedYear(wrappedWin.year); };
	var handleLaunchWrapped = function() {
		var isEn = !/[\u4e00-\u9fff]/.test(String(t("title")));
		var prompt = buildWrappedPrompt(wrappedSummary, isEn);
		var workspaces = typeof props.getWorkspaces === "function" ? props.getWorkspaces() : props.workspaces;
		return launchWrappedInChat({
			prompt: prompt,
			year: wrappedWin.year,
			workspaces: workspaces,
			onClose: function() { onClose("wrapped"); },
			copyText: copyTextToClipboard,
			t: t
		});
	};
	var exportProjects = tab === "trends" ? (trendsRangeProjects || []) : dateProjects;
	var exportScope = tab === "trends" ? { range: trendsPrefs.range, today: todayKey } : { date: effectiveDate, month: effectiveMonth, today: todayKey };
	var isRefreshing = tab === "balance"
		? balanceState.kind === "loading" || balanceState.kind === "refreshing"
		: sourceState.kind === "loading" || sourceState.kind === "refreshing";
	var isSyncing = isRefreshing || (tab === "balance" ? balanceSyncing : sourceSyncing);
	var balanceHeader = balanceHeaderState(balanceState, balanceData, !!balanceRemote);
	var refreshCurrent = function() {
		if (tab === "balance") setBalanceRefreshRequest((request) => ({ tick: request.tick + 1, force: true }));
		else setRefreshTick((x) => x + 1);
	};

	var onPanelKeyDown = function(ev) {
		if (ev.key === "Tab") {
			trapTab(ev, drawer.open && drawerRef.current ? drawerRef.current : panelRef.current);
			return;
		}
		var action = escapeAction(ev, layerStack.size);
		if (action !== "ignore") {
			ev.preventDefault();
			ev.stopPropagation();
			if (action === "pop") layerStack.pop();
			else dismiss();
			return;
		}
		var shortcut = panelShortcutAction(ev, { layerSize: layerStack.size, drawerOpen: drawer.open, tab: tab, refreshing: isRefreshing });
		if (!shortcut) return;
		ev.preventDefault();
		ev.stopPropagation();
		if (shortcut.kind === "tab") {
			activateTab(shortcut.tab);
		} else if (shortcut.kind === "refresh") {
			refreshCurrent();
		} else if (shortcut.kind === "step") {
			var keepMonth = effectiveMonth || nav.month || null;
			if (navMode === "day" && effectiveDate) {
				var di = dates.indexOf(effectiveDate) + shortcut.delta;
				if (di >= 0 && di < dates.length) setNav({ mode: "day", date: dates[di], month: keepMonth });
			} else if (navMode === "month" && effectiveMonth) {
				var mi = months.indexOf(effectiveMonth) + shortcut.delta;
				if (mi >= 0 && mi < months.length) setNav({ mode: "month", date: nav.date, month: months[mi] });
			}
		} else if (shortcut.kind === "today") {
			var km = effectiveMonth || nav.month || null;
			if (navMode === "day" && dates.length) setNav({ mode: "day", date: dates[dates.length - 1], month: km });
			else if (navMode === "month" && months.length) setNav({ mode: "month", date: nav.date, month: months[months.length - 1] });
		}
	};
	var onTabListKeyDown = function(ev) {
		var index = TAB_NAMES.indexOf(focusedTab);
		if (index < 0) index = TAB_NAMES.indexOf(tab);
		var next;
		if (ev.key === "ArrowRight") next = (index + 1) % TAB_NAMES.length;
		else if (ev.key === "ArrowLeft") next = (index - 1 + TAB_NAMES.length) % TAB_NAMES.length;
		else if (ev.key === "Home") next = 0;
		else if (ev.key === "End") next = TAB_NAMES.length - 1;
		else return;
		ev.preventDefault();
		ev.stopPropagation();
		var name = TAB_NAMES[next];
		setFocusedTab(name);
		var node = document.getElementById("dss-tab-" + name);
		if (node) node.focus();
	};
	var activateTab = function(name) {
		setTab(name);
		setFocusedTab(name);
	};

	var content = e(LayerContext.Provider, { value: layerStack },
		e("div", { className: "dss-overlay", onClick: (ev) => { if (ev.target === ev.currentTarget) dismiss(); } },
			e("div", {
				className: "dss-panel",
				ref: panelRef,
				role: "dialog",
				"aria-modal": "true",
				"aria-labelledby": "dss-title-text",
				tabIndex: -1,
				onKeyDown: onPanelKeyDown
			},
				e("div", { className: "dss-head" },
					e("h2", { id: "dss-title" }, e("span", { id: "dss-title-text" }, t("title"))),
					e("div", {
						className: "dss-tabs",
						role: "tablist",
						"aria-label": t("title"),
						onKeyDown: onTabListKeyDown
					},
						TAB_NAMES.map(function(name) {
							var selected = tab === name;
							var balDot = name === "balance" && panelGlance && panelGlance.tone !== "ok" ? panelGlance.tone : null;
							return e("button", {
								key: name,
								type: "button",
								role: "tab",
								id: "dss-tab-" + name,
								"aria-selected": selected,
								"aria-controls": "dss-tabpanel",
								"aria-label": balDot ? t("tab.balanceAttention") : undefined,
								tabIndex: focusedTab === name ? 0 : -1,
								className: selected ? "on" : "",
								onClick: function(ev) {
									activateTab(name);
									if (ev && ev.currentTarget && typeof ev.currentTarget.focus === "function") ev.currentTarget.focus();
								},
								onKeyDown: function(ev) {
									if (ev.key !== "Enter" && ev.key !== " ") return;
									ev.preventDefault();
									ev.stopPropagation();
									activateTab(name);
									if (ev.currentTarget && typeof ev.currentTarget.focus === "function") ev.currentTarget.focus();
								}
							}, t("tab." + name), balDot ? e("i", { className: "dss-tab-dot is-" + balDot, "aria-hidden": "true" }) : null);
						})
					),
					showWrappedBubble ? e(WrappedBubble, {
						year: wrappedWin.year,
						onLaunch: handleLaunchWrapped,
						onDismiss: handleDismissWrapped,
						t
					}) : null,
					e("div", { className: "dss-head-actions" },
						tab === "balance"
							? e(StatusIndicator, { state: balanceHeader, remote: !!balanceRemote, source: t("balance.source"), t })
							: e(StatusIndicator, { state: sourceState, remote: data.remote, t }),
						e("div", { className: "dss-act-group" },
							e("button", {
								type: "button",
								className: "dss-icon-btn" + (isSyncing ? " is-syncing" : ""),
								"data-action": "refresh",
								"aria-label": t("refresh"),
								title: t("refresh"),
								disabled: isRefreshing,
								onClick: refreshCurrent
							}, e(IconRefresh, { size: 16 })),
							tab !== "balance" ? e(ExportMenu, {
								projects: exportProjects,
								t,
								onCopySummary: function() {
									var summaryProjects = tab === "trends"
										? (trendsRangeProjects || []).filter(function(p) { return !hidden[p.id]; })
										: visibleProjects;
									var text = formatMarkdownSummary({
										scope: exportScope,
										projects: summaryProjects,
										totals: tab === "trends" ? overviewTotals(summaryProjects) : totals,
										devMs: tab === "trends" ? null : visibleDurationMs(timelineDurations, hidden),
										saving: tab === "overview" ? saving : null,
										t
									});
									return copyTextToClipboard(text);
								},
								onExportCSV: function() { exportCSV(exportProjects, t, exportScope); },
								onExportJSON: function() { exportJSON(exportProjects, exportScope); },
								wrappedYear: wrappedSummary.hasData ? wrappedWin.year : null,
								onWrapped: handleLaunchWrapped
							}) : null,
							e("button", {
								type: "button",
								className: "dss-icon-btn",
								ref: gearRef,
								"data-action": "pricing",
								"aria-label": t("price.title"),
								title: t("price.title"),
								"aria-haspopup": "dialog",
								"aria-expanded": drawer.open,
								onClick: function() { openDrawer(null, gearRef.current); }
							}, e(IconGear, { size: 16 }))
						),
						e("button", {
							type: "button",
							className: "dss-close",
							"data-action": "close",
							onClick: dismiss,
							title: t("close"),
							"aria-label": t("close")
						}, e(IconCloseOutline16, { size: 16 }))
					)
				),
				tab === "balance"
					? e(StatusBanner, { state: balanceHeader, remote: !!balanceRemote, t, onRetry: refreshCurrent })
					: e(StatusBanner, { state: sourceState, remote: data.remote, t, onRetry: refreshCurrent }),
				e("div", {
					className: "dss-body",
					id: "dss-tabpanel",
					role: "tabpanel",
					"aria-labelledby": "dss-tab-" + tab
				},
					tab === "balance" ? e(BalanceView, {
						data: balanceData,
						state: balanceState,
						remote: !!balanceRemote,
						providers: balanceProviders,
						alerts: balanceAlerts,
						spend: balanceSpend,
						spendFallback: balanceSpend30,
						onAlertChange: setBalanceAlert,
						onLinkOpen: onBalanceLink,
						onRetry: refreshCurrent,
						t
					}) : e(Fragment, null,
						tab !== "trends" ? e(OverviewTools, {
							nav, setNav, dates, effectiveDate, months, effectiveMonth, t,
							showMode: true,
							showFilter: true,
							projects: tab === "timeline" ? dateProjects : statProjects,
							valueOf: tab === "timeline" ? timelineValueOf : undefined,
							hidden, onToggle: toggle, onShowAll: showAll,
							colorIndexes, filterKey: windowKey
						}) : null,
						tab === "overview" ? e(Fragment, null,
							visibleProjects.length ? e(OverviewKpis, {
								totals,
								devMs: visibleDurationMs(timelineDurations, hidden),
								previous: previousSummary,
								prevDate,
								monthCompare,
								budget: monthlyBudget,
								onBudgetChange: setMonthlyBudget,
								activeDays,
								dayMode: effectiveDate != null,
								pending,
								saving,
								onPending: openPricing,
								t
							}) : null,
							activityOnly ? e("div", { className: "dss-activity-only", role: "status" },
								e("span", null, t(effectiveMonth ? "overview.activityOnlyMonth" : "overview.activityOnly")),
								e("button", {
									type: "button",
									className: "dss-link-btn",
									"data-action": "overview-timeline",
									onClick: function() { setTab("timeline"); }
								}, t("overview.viewTimeline"))
							) : e(ProjectTable, {
								projects: visibleProjects,
								totalCount: statProjects.length,
								hiddenKey,
								shares,
								colorIndexes,
								dayMode: effectiveDate != null,
								durations: timelineDurations,
								filterKey: windowKey,
								onOpenSession,
								onOpenPricing: openPricing,
								onShowAll: showAll,
								t
							})
						) : tab === "timeline" ? e(TimelineView, {
							timeline: data.timeline,
							date: effectiveDate,
							month: effectiveMonth,
							projects: dateProjects,
							allProjects: data.projects,
							tokenDays,
							expanded: timelineLanes,
							onToggleLane: toggleTimelineLane,
							hidden,
							hiddenKey,
							colorIndexes,
							dayCost: totals.cost,
							dayTokens: totals.input + totals.output,
							prefs: timelinePrefs,
							setPrefs: setTimelinePrefs,
							onSelectDate: function(date) { setNav({ mode: "day", date: date, month: effectiveMonth || nav.month }); },
							onOpenSession,
							onShowAll: showAll,
							remote: data.remote,
							t
						})
						: e(TrendsView, {
							projects: data.projects,
							rangeProjects: trendsRangeProjects || [],
							hidden,
							hiddenKey,
							dates,
							months,
							today: todayKey,
							prefs: trendsPrefs,
							setPrefs: setTrendsPrefs,
							colorIndexes,
							onToggle: toggle,
							onShowAll: showAll,
							onOpenDay: openDay,
							onOpenMonth: openMonth,
							onOpenPricing: openPricing,
							onOpenSession,
							t
						})
					)
				),
				e(PricingDrawer, {
					open: drawer.open,
					focusModel: drawer.focusModel,
					opener: drawerOpenerRef.current,
					gear: gearRef.current,
					rootRef: drawerRef,
					onClose: closeDrawer,
					remote: props.pricing,
					projects: data.projects,
					t,
					onChanged: function() { setRefreshTick(x => x + 1); }
				})
			)
		)
	);
	return Portal ? e(Portal, null, content) : content;
}

const { zh, en } = require("./client-locale.cjs");

async function apply(ctx) {
	var ownedStyle = null;
	if (typeof document !== "undefined" && document.querySelector("style[data-plugin-css=" + JSON.stringify(CSS_ID) + "]") === null) {
		var tag = document.createElement("style");
		tag.dataset.plugin = "@rongyi7/dsh-stats";
		tag.dataset.pluginCss = CSS_ID;
		tag.textContent = css;
		document.head.appendChild(tag);
		ownedStyle = tag;
	}
	ctx.effect(() => ctx.locale.register(NS, { zh, en }), "dsh-stats: dictionaries");
	const openStore = createOpenStore();
	const glanceStore = createGlanceStore(loadPref("balanceGlance", null));
	let workspaceNavigation = null;
	// Do not await: older hosts have no uiWorkspace. Cordis owns this optional
	// child lifetime and reloads it if the navigation service is replaced.
	ctx.inject(["uiWorkspace"], (childCtx) => {
		const navigation = childCtx.uiWorkspace;
		workspaceNavigation = navigation;
		return () => { if (workspaceNavigation === navigation) workspaceNavigation = null; };
	});
	let workspacesService = null;
	ctx.inject(["workspaces"], (childCtx) => {
		const service = childCtx.workspaces;
		workspacesService = service;
		return () => { if (workspacesService === service) workspacesService = null; };
	});
	const onOpenSession = async (session) => {
		try {
			await openStatsSession(ctx.sessions, session, workspaceNavigation);
			openStore.close();
		} catch (error) {
			console.warn("[dsh-stats] 无法打开会话 " + (session?.id || "(unknown)") + ":", error);
		}
	};

	let aggregateRemote = null;
	let balanceRemote = null;
	let providersRemote = null;
	let pricingRemote = null;
	let alertStore = null;
	let budgetStore = null;
	let remoteError = null;
	let disposeRemote = () => {};
	try {
		disposeRemote = await ctx.remote.$mount(STATS_REMOTE_CONTRIBUTION);
		// 不能直接 ctx.remote.stats 访问（本 fiber 未注入 remote.stats 会报 without inject，
		// 而注入它又会死锁：提供者正是本次 $mount）。用注入 remote.stats 的子 ctx 访问。
		await ctx.inject(["remote", "remote.stats"], function statsConsumer(childCtx) {
			aggregateRemote = async () => {
				const answered = await childCtx.remote.stats.aggregate();
				if (!answered.ok) throw answered.error || new Error("stats/aggregate failed");
				return parseAggregateResult(answered.value);
			};
			balanceRemote = (force) => readAccountRemote(childCtx.remote.stats, force);
			providersRemote = () => readProvidersRemote(childCtx.remote.stats);
			alertStore = (request) => alertsRemote(childCtx.remote.stats, request);
			budgetStore = (request) => budgetRemote(childCtx.remote.stats, request);
			pricingRemote = async (request) => { const result = await childCtx.remote.stats.pricing(request); if (!result.ok) throw result.error || new Error("Price settings unavailable"); return parsePricingResult(result.value); };
		});
	} catch (err) {
		remoteError = err?.message || String(err);
		console.warn("[dsh-stats] remote.stats 挂载失败:", err);
	}

	ctx.slots.inject("sidebar.footer.action", () => ctx.slots.register({
		name: "sidebar.footer.action",
		id: "stats",
		locale: NS,
		order: 20,
		inject: () => ({ onOpen: () => openStore.open(), hooks: { statsOpen: openStore, balanceGlance: glanceStore } })
	}, StatsTrigger));
	ctx.slots.inject("shell.overlay", () => ctx.slots.register({
		name: "shell.overlay",
		id: "stats-panel",
		locale: NS,
		inject: () => ({ hooks: { statsOpen: openStore, balanceGlance: glanceStore }, onClose: () => openStore.close(), onOpenSession, getWorkspaces: () => workspacesService, aggregate: aggregateRemote, balance: balanceRemote, providers: providersRemote, pricing: pricingRemote, alertStore, budgetStore, glanceStore, remoteError })
	}, StatsPanel));

	return () => {
		try {
			if (typeof disposeRemote === "function") disposeRemote();
		} catch (error) {
			console.warn("[dsh-stats] remote.stats 卸载失败:", error);
		}
		if (ownedStyle && ownedStyle.isConnected) ownedStyle.remove();
		hideTip();
		clearWrappedToast();
		var tooltip = typeof document !== "undefined" ? document.getElementById("dss-tooltip") : null;
		if (tooltip) tooltip.remove();
	};
}

module.exports = { apply, inject };
// 测试钩子：暴露纯函数供 vitest 直接验证真实实现（生产运行不读取）
module.exports.__test = {
	StatsTrigger, StatsPanel, StatusIndicator, StatusBanner, WrappedBubble, BalanceView, readAccountRemote, STATS_REMOTE_CONTRIBUTION, IconDataOutline16, IconCloseOutline16,
	wrappedWindowState, summarizeWrappedYear, buildWrappedPrompt, launchWrappedInChat,
	overviewTotals, previousActiveDate, cnyAmount, costDelta, costShares, activeDayCount, sortProjects, defaultSortDir, pendingFocus, missingModels,
	localDayKey, emptyBucket, addBucket, sessionDayTokens,
	monthlyFromDays, weeklyFromDays, modelAgg, streakAndActive,
	costOf, usageCost, sessionCost, identityForUsage, fmtN, fmtTokens, fmtCost, fmtDuration, fmtTps, fmtSharePct,
	applyDate, applyRange, activityDates, fmtDateCN, buildTimeline, aggregate, projectionIdentityOf, projectionSlotUsageOf, enrichSessionProjection, parseAggregateResult, parseBalanceResult, parseAccountResult, parseProvidersResult, hasTokenUsage,
	sessionCostSummary, projectCostSummary, compareProjectCost, fmtCostSummary, modelNameOnly, modelDisplayName, projectCsvTable, csvField, sessionExportUsages,
	subagentAddressFor, openStatsSession, projectColorIndexes, projectColorIndex, pageRows, escapeAction, panelShortcutAction, autoRefreshScheduler, AUTO_REFRESH_MS, requestStartState
};
