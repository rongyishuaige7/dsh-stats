// Header status, export menu and the pricing drawer.
const react = require("react");
const primitives = require("@deepseek-ai/dsh-client-ui-primitives");
const { fmtClock, fmtSyncClock } = require("./client-format.cjs");
const { MenuButton, MenuItem, useLayer, trapTab } = require("./client-dialog.cjs");
const { suppressNextFocusTip } = require("./client-tip.cjs");
const { PricingPanel, PricingErrorBoundary } = require("./pricing-panel.cjs");
const { IconDownload, IconChevronDown, IconInfo, IconWarning } = require("./client-icons.cjs");

const e = react.createElement;
const IconCloseOutline16 = primitives.IconCloseOutline16 || primitives.IconCloseOutlineRegular;

// The visible text drops the date on the day of the sync; the title keeps it.
function statusText(state, t, clock) {
	var at = Number.isFinite(state.at) ? " · " + clock(state.at) : "";
	if (state.kind === "exact") return t("source.exact") + at;
	if (state.kind === "loading") return t("source.loading");
	if (state.kind === "refreshing") return t("source.refreshing");
	if (state.kind === "partial") return t("source.partial") + at;
	if (state.kind === "stale") return t("status.stale") + at;
	if (state.kind === "fallback") return t("source.local") + at;
	return t("source." + state.kind);
}

function StatusIndicator({ state, remote, t, source }) {
	var text = statusText(state, t, fmtSyncClock);
	return e("span", {
		className: "dss-data-status " + state.kind,
		"aria-live": "polite",
		title: (source || t(state.kind === "fallback" || !remote ? "source.local" : "source.host")) + " · " + statusText(state, t, fmtClock)
	},
		e("i", { className: "dss-status-dot", "aria-hidden": "true" }),
		e("span", { className: "dss-status-text" }, text)
	);
}

function bannerKind(state) {
	if (state.kind === "partial" || state.kind === "stale" || state.kind === "fallback") return state.kind;
	if (state.kind === "exact" && state.error) return "exact";
	return null;
}

function StatusBanner({ state, remote, t, onRetry }) {
	var kind = bannerKind(state);
	if (!kind) return null;
	var info = kind === "fallback" || kind === "exact";
	var Glyph = info ? IconInfo : IconWarning;
	return e("section", { className: "dss-status-banner " + kind + (info ? " info" : ""), role: "status" },
		e(Glyph, { size: 16, className: "dss-status-banner-icon" }),
		e("div", { className: "dss-status-banner-txt" },
			e("strong", null, t("source." + kind)),
			state.error ? e("details", { className: "dss-data-diagnostics" },
				e("summary", null, t("source.details")),
				e("div", null, state.error)
			) : null
		),
		onRetry && remote && (kind === "stale" || kind === "fallback") ? e("button", {
			type: "button",
			className: "dss-banner-retry",
			"data-action": "retry",
			onClick: onRetry
		}, t("price.retry")) : null
	);
}

function WrappedBubble({ year, onLaunch, onDismiss, t }) {
	if (!year || typeof onLaunch !== "function") return null;
	var label = String(t("wrapped.pill")).replace("%d", String(year));
	return e("div", { className: "dss-wrapped-pill", role: "group", "aria-label": label },
		e("button", {
			type: "button",
			className: "dss-wrapped-go",
			"data-action": "wrapped-launch",
			onClick: onLaunch
		},
			e("span", { className: "dss-wrapped-dot", "aria-hidden": "true" }),
			e("span", { className: "dss-wrapped-text" }, label)
		),
		typeof onDismiss === "function" ? e("button", {
			type: "button",
			className: "dss-wrapped-close",
			"data-action": "wrapped-dismiss",
			"aria-label": t("wrapped.dismiss"),
			title: t("wrapped.dismiss"),
			onClick: onDismiss
		}, e(IconCloseOutline16, { size: 12 })) : null
	);
}

function ExportMenu({ projects, t, onExportCSV, onExportJSON, onCopySummary, wrappedYear, onWrapped }) {
	var count = Array.isArray(projects) ? projects.length : 0;
	var csvHint = String(t("export.csvHint")).replace("%d", String(count));
	var [copyNote, setCopyNote] = react.useState(null);
	var timerRef = react.useRef(null);
	react.useEffect(function() {
		return function() { if (timerRef.current) clearTimeout(timerRef.current); };
	}, []);
	var handleCopy = function() {
		if (typeof onCopySummary !== "function") return;
		var note = function(key) {
			setCopyNote(key);
			if (timerRef.current) clearTimeout(timerRef.current);
			timerRef.current = setTimeout(function() { setCopyNote(null); }, 1800);
		};
		var result;
		// Called inside the click, which the clipboard may require.
		try { result = onCopySummary(); } catch { result = false; }
		Promise.resolve(result).then(function(ok) {
			note(ok === false ? "export.copyFailed" : "export.copied");
		}, function() { note("export.copyFailed"); });
	};
	return e(MenuButton, {
		label: t("action.export"),
		action: "export",
		buttonClassName: "dss-export-btn",
		trigger: e(react.Fragment, null,
			e(IconDownload, { size: 16 }),
			e("span", { className: "dss-export-label" }, t(copyNote || "action.export")),
			e(IconChevronDown, { size: 12, className: "dss-export-caret" })
		)
	},
		typeof onCopySummary === "function" ? e(MenuItem, { action: "export-copy-summary", onSelect: handleCopy },
			e("span", { className: "dss-menu-item-title" }, t("export.copySummary")),
			e("span", { className: "dss-menu-item-hint" }, t("export.copySummaryHint"))
		) : null,
		e(MenuItem, { action: "export-csv", onSelect: onExportCSV },
			e("span", { className: "dss-menu-item-title" }, t("export.csv")),
			e("span", { className: "dss-menu-item-hint" }, csvHint)
		),
		e(MenuItem, { action: "export-json", onSelect: onExportJSON },
			e("span", { className: "dss-menu-item-title" }, t("export.json")),
			e("span", { className: "dss-menu-item-hint" }, t("export.jsonHint"))
		),
		wrappedYear && typeof onWrapped === "function" ? e(react.Fragment, null,
			e("div", { className: "dss-menu-sep", role: "separator" }),
			e(MenuItem, { action: "export-wrapped", onSelect: onWrapped },
				e("span", { className: "dss-menu-item-title" }, String(t("wrapped.menuTitle")).replace("%d", String(wrappedYear))),
				e("span", { className: "dss-menu-item-hint" }, t("wrapped.menuHint"))
			)
		) : null
	);
}

function PricingDrawer({ open, focusModel, opener, gear, rootRef, onClose, remote, projects, t, onChanged }) {
	var localRef = react.useRef(null);
	var asideRef = rootRef || localRef;
	var closeRef = react.useRef(null);
	var restoreRef = react.useRef(false);
	var dismiss = react.useCallback(function() {
		restoreRef.current = true;
		onClose();
	}, [onClose]);
	useLayer(open, dismiss);
	react.useEffect(function() {
		if (!open) return undefined;
		if (closeRef.current) closeRef.current.focus();
		return function() {
			if (!restoreRef.current) return;
			restoreRef.current = false;
			var body = typeof document !== "undefined" ? document.body : null;
			var next = opener && opener !== body && opener.isConnected ? opener : gear;
			if ((!next || !next.isConnected || typeof next.focus !== "function") && typeof document !== "undefined" && typeof document.querySelector === "function") next = document.querySelector(".dss-trigger");
			if (next && next.isConnected && typeof next.focus === "function") {
				if (typeof suppressNextFocusTip === "function") suppressNextFocusTip(next);
				next.focus();
			}
		};
	}, [open, opener, gear]);
	if (!open) return null;
	return e(react.Fragment, null,
		e("div", { className: "dss-drawer-scrim", onClick: dismiss, "aria-hidden": "true" }),
		e("aside", {
			className: "dss-drawer",
			role: "dialog",
			"aria-modal": "true",
			"aria-labelledby": "dss-drawer-title",
			ref: asideRef,
			onKeyDown: function(event) { trapTab(event, asideRef.current); }
		},
			e("div", { className: "dss-drawer-head" },
				e("h3", { id: "dss-drawer-title" }, t("price.title")),
				e("button", {
					type: "button",
					className: "dss-close",
					ref: closeRef,
					"data-action": "drawer-close",
					"aria-label": t("close"),
					title: t("close"),
					onClick: dismiss
				}, e(IconCloseOutline16, { size: 16 }))
			),
			e(PricingErrorBoundary, { t },
				e(PricingPanel, { remote, projects, focusModel, t, onChanged })
			)
		)
	);
}

module.exports = { StatusIndicator, StatusBanner, ExportMenu, PricingDrawer, WrappedBubble };
