// Body-level tooltip used by the timeline, trends and model views.
const { esc } = require("./client-format.cjs");

const FOCUS_SUPPRESS_MS = 250;

var pendingTip = null;
var activeTrigger = null;
var dismissedTrigger = null;
var globalDismissBound = false;
var suppressedFocusUntil = typeof WeakMap === "function" ? new WeakMap() : null;

// Structured tooltip: title + key/value rows (all content escaped).
function tipRows(title, rows) {
	var html = "<div class='dss-tip-title'>" + esc(title) + "</div>";
	for (var i = 0; i < rows.length; i++) {
		html += "<div class='dss-tip-row'><span>" + esc(String(rows[i][0])) + "</span><b>" + esc(String(rows[i][1])) + "</b></div>";
	}
	return html;
}

function clearPendingTip() {
	if (!pendingTip) return;
	clearTimeout(pendingTip.timer);
	pendingTip = null;
}

function onGlobalKeyDown(ev) {
	if (!ev || (ev.key !== "Escape" && ev.key !== "Esc")) return;
	if (pendingTip && pendingTip.target) dismissedTrigger = pendingTip.target;
	else if (activeTrigger) dismissedTrigger = activeTrigger;
	hideTip();
}

function onGlobalBlur() {
	hideTip();
}

function bindGlobalDismiss() {
	if (globalDismissBound) return;
	var bound = false;
	if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
		document.addEventListener("keydown", onGlobalKeyDown);
		bound = true;
	}
	if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
		window.addEventListener("blur", onGlobalBlur);
		bound = true;
	}
	globalDismissBound = bound;
}

function unbindGlobalDismiss() {
	if (!globalDismissBound) return;
	if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
		document.removeEventListener("keydown", onGlobalKeyDown);
	}
	if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
		window.removeEventListener("blur", onGlobalBlur);
	}
	globalDismissBound = false;
}

// Programmatic focus restoration (such as closing a dialog or drawer) calls
// this right before node.focus() so returning focus to a trigger never pops
// a stale tooltip, even after Escape when :focus-visible stays true.
function suppressNextFocusTip(target) {
	if (!target || typeof target !== "object" || !suppressedFocusUntil) return;
	suppressedFocusUntil.set(target, Date.now() + FOCUS_SUPPRESS_MS);
}

function consumeFocusTipSuppression(target) {
	if (!target || typeof target !== "object" || !suppressedFocusUntil) return false;
	var until = suppressedFocusUntil.get(target);
	if (until == null) return false;
	suppressedFocusUntil.delete(target);
	return Date.now() <= until;
}

function clearFocusTipSuppression(target) {
	if (!target || typeof target !== "object" || !suppressedFocusUntil) return;
	suppressedFocusUntil.delete(target);
}

function isFocusVisible(target) {
	if (!target || typeof target.matches !== "function") return true;
	try {
		return target.matches(":focus-visible");
	} catch (_) {
		return true;
	}
}

function isTipShownFor(target) {
	if (typeof document === "undefined" || typeof document.getElementById !== "function") return false;
	var el = document.getElementById("dss-tooltip");
	if (!el || !el.classList || !el.classList.contains("show")) return false;
	return target ? activeTrigger === target : true;
}

function showTipRaw(html, ev, trigger) {
	if (typeof document === "undefined") return;
	clearPendingTip();
	var el = document.getElementById("dss-tooltip");
	if (!el) { el = document.createElement("div"); el.id = "dss-tooltip"; el.className = "dss-tt"; document.body.appendChild(el); }
	if (typeof el.setAttribute === "function") el.setAttribute("role", "tooltip");
	el.innerHTML = html.replace(/\n/g, "<br>");
	el.classList.add("show");
	activeTrigger = trigger || null;
	bindGlobalDismiss();
	var pad = 14, x = ev.clientX + pad, y = ev.clientY + pad;
	var rect = el.getBoundingClientRect();
	var vw = typeof window !== "undefined" ? window.innerWidth : 0;
	var vh = typeof window !== "undefined" ? window.innerHeight : 0;
	if (vw > 0 && x + rect.width > vw) x = ev.clientX - rect.width - pad;
	if (vh > 0 && y + rect.height > vh) y = ev.clientY - rect.height - pad;
	if (x < 4) x = 4;
	if (y < 4) y = 4;
	el.style.left = x + "px"; el.style.top = y + "px";
}

function hideTip() {
	clearPendingTip();
	activeTrigger = null;
	unbindGlobalDismiss();
	if (typeof document === "undefined" || typeof document.getElementById !== "function") return;
	var el = document.getElementById("dss-tooltip");
	if (el && el.classList) el.classList.remove("show");
}

function hideTipFor(target) {
	if (!target) { hideTip(); return; }
	if (pendingTip && (!pendingTip.target || pendingTip.target === target)) {
		clearPendingTip();
	}
	if (!activeTrigger || activeTrigger === target) {
		activeTrigger = null;
		if (typeof document !== "undefined" && typeof document.getElementById === "function") {
			var el = document.getElementById("dss-tooltip");
			if (el && el.classList) el.classList.remove("show");
		}
	}
	if (!pendingTip && !activeTrigger) unbindGlobalDismiss();
}

// Hover and keyboard focus both show the same structured tooltip. Focus
// anchors to the element bottom so keyboard users see it next to the trigger,
// while pointer clicks and dialog focus restoration stay quiet.
function tipProps(getHtml, options) {
	var delayMs = options && typeof options.delayMs === "number" && options.delayMs > 0 ? options.delayMs : 0;
	var isDisabled = options && typeof options.isDisabled === "function" ? options.isDisabled : null;

	function disabled() {
		return !!(isDisabled && isDisabled());
	}

	function showNow(target, x, y) {
		if (disabled()) return;
		if (target && target.isConnected === false) return;
		showTipRaw(getHtml(), { clientX: x, clientY: y }, target || null);
	}

	function scheduleHover(target, x, y) {
		clearPendingTip();
		if (disabled()) return;
		var state = {
			target: target || null,
			x: x,
			y: y,
			timer: null
		};
		state.timer = setTimeout(function() {
			if (pendingTip !== state) return;
			pendingTip = null;
			showNow(state.target, state.x, state.y);
		}, delayMs);
		pendingTip = state;
		bindGlobalDismiss();
	}

	function onMouseEnter(ev) {
		if (!ev || disabled()) return;
		var target = ev.currentTarget || null;
		if (dismissedTrigger && dismissedTrigger === target) dismissedTrigger = null;
		if (delayMs > 0 && !isTipShownFor(target)) {
			scheduleHover(target, ev.clientX, ev.clientY);
			return;
		}
		showNow(target, ev.clientX, ev.clientY);
	}

	function onMouseMove(ev) {
		if (!ev || disabled()) return;
		var target = ev.currentTarget || null;
		if (target && dismissedTrigger === target) return;
		if (pendingTip && pendingTip.target === target) {
			pendingTip.x = ev.clientX;
			pendingTip.y = ev.clientY;
			return;
		}
		if (delayMs > 0 && !isTipShownFor(target)) {
			scheduleHover(target, ev.clientX, ev.clientY);
			return;
		}
		showNow(target, ev.clientX, ev.clientY);
	}

	function onMouseLeave(ev) {
		var target = ev && ev.currentTarget || null;
		if (target && dismissedTrigger === target) dismissedTrigger = null;
		hideTipFor(target);
	}

	function onPointerDown(ev) {
		var target = ev && ev.currentTarget || null;
		if (target) {
			dismissedTrigger = target;
			suppressNextFocusTip(target);
		}
		hideTip();
	}

	function onFocus(ev) {
		if (!ev) return;
		var target = ev.currentTarget || null;
		if (consumeFocusTipSuppression(target)) return;
		if (disabled()) return;
		if (!isFocusVisible(target)) return;
		var x = ev.clientX;
		var y = ev.clientY;
		if (target && typeof target.getBoundingClientRect === "function") {
			var rect = target.getBoundingClientRect();
			x = rect.left + rect.width / 2;
			y = rect.bottom;
		}
		showNow(target, x, y);
	}

	function onBlur(ev) {
		var target = ev && ev.currentTarget || null;
		clearFocusTipSuppression(target);
		if (target && dismissedTrigger === target) dismissedTrigger = null;
		hideTipFor(target);
	}

	return {
		onMouseEnter: onMouseEnter,
		onMouseMove: onMouseMove,
		onMouseLeave: onMouseLeave,
		onPointerDown: onPointerDown,
		onMouseDown: onPointerDown,
		onFocus: onFocus,
		onBlur: onBlur
	};
}

module.exports = { tipRows, showTipRaw, hideTip, tipProps, suppressNextFocusTip };
