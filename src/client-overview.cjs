// Overview rework: tools, KPIs, strip, filter menu and the project table.
const react = require("react");
const { Popover } = require("./client-dialog.cjs");
const { costShares, cnyAmount, costDelta, pendingFocus, defaultSortDir, normalizeProjectSort, sortProjects, filterProjectsByQuery, subagentCostShare, sessionModelBreakdown } = require("./client-overview-model.cjs");
const { budgetProgress, validateBudgetAmount } = require("./monthly-budget.cjs");
const { cacheSavings, costIsPartial, fmtBalanceAmount, fmtClock, fmtCost, fmtCostSummary, fmtDuration, fmtLatency, fmtN, fmtPct, fmtSessionCounts, fmtSharePct, fmtTokens, fmtTps, projectCostSummary, sessionCostSummary, sessionCounts } = require("./client-format.cjs");
const { loadPref, localDayKey, modelNameOnly, savePref } = require("./client-data.cjs");
const { sessionActiveMs } = require("./client-timeline-model.cjs");
const { tipProps, tipRows } = require("./client-tip.cjs");
const { IconChevronDown, IconFilter, IconInfo, IconCalendar, IconSearch, IconLayers } = require("./client-icons.cjs");

const e = react.createElement;
const { useState, useEffect, useMemo } = react;
const PROJECT_PAGE = 50;
const SESSION_PAGE = 100;
// Cache hit below this is flagged next to the project's tokens.
const LOW_HIT_PCT = 85;

function pageRows(rows, page, size) {
	rows = Array.isArray(rows) ? rows : [];
	size = Number.isSafeInteger(size) && size > 0 ? size : PROJECT_PAGE;
	var pageCount = Math.max(1, Math.ceil(rows.length / size));
	var currentPage = Math.min(Math.max(0, Math.floor(page) || 0), pageCount - 1);
	return { rows: rows.slice(currentPage * size, (currentPage + 1) * size), currentPage, pageCount, total: rows.length };
}

function PageControls({ window, onPage, t, name }) {
	if (window.pageCount <= 1) return null;
	return e("div", { className: "dss-pages", "data-pages": name },
		e("button", { type: "button", className: "dss-export", disabled: window.currentPage === 0, onClick: () => onPage(window.currentPage - 1) }, t("w.previousPage")),
		e("span", { "aria-live": "polite" }, t("w.page").replace("%d", String(window.currentPage + 1)).replace("%d", String(window.pageCount))),
		e("button", { type: "button", className: "dss-export", disabled: window.currentPage === window.pageCount - 1, onClick: () => onPage(window.currentPage + 1) }, t("w.nextPage"))
	);
}

function colorIndex(project, indexes) {
	var index = indexes && indexes.get(project.id);
	return Number.isInteger(index) ? ((index % 16) + 16) % 16 : 0;
}

function PendingChip({ focus, label, onOpen, compact }) {
	return e("button", {
		type: "button",
		className: "dss-pending-chip" + (compact ? " sm" : ""),
		"data-action": "pricing-pending",
		title: label,
		onClick: function(ev) { ev.stopPropagation(); onOpen(focus, ev.currentTarget); }
	}, label);
}

function InfoTip({ id, label, text }) {
	return e("span", { className: "dss-info-wrap" },
		e("button", { type: "button", className: "dss-info", "aria-label": label, "aria-describedby": id }, e(IconInfo, { size: 12 })),
		e("span", { className: "dss-info-tip", role: "tooltip", id }, text)
	);
}

// A cost amount whose partial "*" explains itself on hover and focus. Pass
// mark: false where a pending chip already says the same thing.
function CostText({ summary, t, mark, focusable }) {
	var text = fmtCostSummary(summary, t, { mark: false });
	if (mark === false || !costIsPartial(summary)) return text;
	var tip = t("cost.partialTip");
	return e(react.Fragment, null, text, e("span", {
		className: "dss-cost-mark",
		role: "img",
		"aria-label": tip,
		tabIndex: focusable === false ? undefined : 0,
		...tipProps(function() { return tipRows(tip, []); })
	}, "*"));
}

// Cache savings beside the hit rate: "省 ¥X" on a Token card, the amount alone
// in a project's detail head. Only a positive amount is shown; the hover text
// says what it is measured against.
function savedTip(saving, t, key) {
	return t(key).replace("%s", fmtTokens(saving.tokens)).replace("%s", fmtCost(saving.amount))
		+ t(saving.pending > 0 ? "kpi.savedBasisPending" : "kpi.savedBasis");
}

function CacheSaved({ saving, t }) {
	if (!saving || !(saving.amount > 0)) return null;
	var tip = savedTip(saving, t, "kpi.savedTip");
	return e("span", { className: "dss-saved", tabIndex: 0, ...tipProps(function() { return tipRows(tip, []); }) },
		t("kpi.saved").replace("%s", fmtCost(saving.amount)));
}

function formatDelta(delta, label, t) {
	if (!delta) return null;
	var pct = Math.round(delta.ratio * 100 + Math.sign(delta.ratio) * 1e-9);
	if (pct === 0) return t("kpi.flat");
	return label + " " + (pct > 0 ? "↑" : "↓") + Math.abs(pct) + "%";
}

// Label and hover text of the month comparison (see monthComparison).
function monthCompareText(compare, t) {
	if (compare.toDate) {
		return {
			label: t("kpi.vsMonthToDate"),
			title: t("kpi.monthToDate").replace("%s", compare.from.slice(5)).replace("%s", compare.to.slice(5)).replace("%s", compare.prevFrom.slice(5)).replace("%s", compare.prevTo.slice(5))
		};
	}
	var names = t("tr.months").split(",");
	return { label: t("kpi.vsMonth"), title: t("kpi.monthFull").replace("%s", names[Number(compare.previous.slice(5, 7)) - 1] || compare.previous) };
}

function monthLabel(month, t) {
	if (!month) return "—";
	var names = t("tr.months").split(",");
	return t("nav.monthLabel").replace("%y", month.slice(0, 4)).replace("%m", names[Number(month.slice(5, 7)) - 1] || month.slice(5, 7));
}

function BudgetForm({ budget, onChange, close, t }) {
	var [value, setValue] = useState(budget ? String(budget.amount) : "");
	var [error, setError] = useState(null);
	var [saving, setSaving] = useState(false);
	var inputRef = react.useRef(null);
	var mountedRef = react.useRef(true);
	useEffect(function() {
		mountedRef.current = true;
		return function() { mountedRef.current = false; };
	}, []);
	var savingRef = react.useRef(false);
	savingRef.current = saving;
	useEffect(function() {
		if (savingRef.current) return;
		setValue(budget ? String(budget.amount) : "");
		setError(null);
	}, [budget ? budget.amount : null]);

	var save = function(next) {
		setSaving(true);
		setError(null);
		Promise.resolve().then(function() { return onChange(next); }).then(function() {
			if (mountedRef.current) close(true);
		}, function() {
			if (!mountedRef.current) return;
			setSaving(false);
			setError(t("balance.alert.saveFailed"));
			if (inputRef.current) inputRef.current.focus();
		});
	};

	var submit = function(ev) {
		if (ev) ev.preventDefault();
		if (saving) return;
		var result = validateBudgetAmount(value);
		if (result.kind === "ok") {
			save({ amount: result.amount, currency: "CNY" });
			return;
		}
		if (result.kind === "empty") {
			if (budget) { save(null); return; }
			setError(t("balance.alert.required"));
		} else {
			setError(t("balance.alert.invalid"));
		}
		if (inputRef.current) inputRef.current.focus();
	};

	return e("form", { className: "dss-bal-alert-form", noValidate: true, "aria-busy": saving ? "true" : undefined, onSubmit: submit },
		e("h3", { className: "dss-bal-alert-title" }, t("budget.title")),
		e("label", { className: "dss-bal-alert-field" },
			e("span", { className: "dss-bal-alert-prefix" }, t("budget.field")),
			e("span", { className: "dss-bal-alert-symbol", "aria-hidden": "true" }, "¥"),
			e("input", {
				ref: inputRef,
				type: "text",
				inputMode: "decimal",
				autoComplete: "off",
				placeholder: t("budget.placeholder"),
				"aria-label": t("budget.inputLabel"),
				"data-popover-autofocus": true,
				"aria-invalid": error ? "true" : undefined,
				value: value,
				readOnly: saving,
				onChange: function(ev) { setValue(ev.target.value); if (error) setError(null); }
			})
		),
		error ? e("div", { className: "dss-bal-alert-error", role: "alert" }, error) : null,
		e("p", { className: "dss-bal-alert-hint" }, t("budget.hint")),
		e("div", { className: "dss-bal-alert-btns" },
			budget ? e("button", {
				type: "button",
				className: "dss-bal-alert-btn dss-bal-alert-clear",
				"data-action": "budget-clear",
				"aria-disabled": saving ? "true" : undefined,
				onClick: function() { if (!saving) save(null); }
			}, t("budget.clear")) : null,
			e("button", {
				type: "button",
				className: "dss-bal-alert-btn",
				"data-action": "budget-cancel",
				onClick: function() { close(true); }
			}, t("balance.alert.cancel")),
			e("button", {
				type: "submit",
				className: "dss-bal-alert-btn dss-bal-alert-primary",
				"data-action": "budget-save",
				"aria-disabled": saving ? "true" : undefined
			}, t(saving ? "balance.alert.saving" : "balance.alert.save"))
		)
	);
}

function OverviewKpis(props) {
	var totals = props.totals, t = props.t;
	var input = totals.input, cache = totals.cacheRead, uncached = Math.max(0, input - cache), output = totals.output;
	var tokenTotal = input + output;
	var hitPct = input > 0 ? Math.round(cache / input * 100) : null;
	var sub = [];
	if (props.dayMode) {
		var deltaText = formatDelta(costDelta(totals.cost, props.previous), t("kpi.vs").replace("%s", String(props.prevDate).slice(5)), t);
		if (deltaText) sub.push(e("span", { className: "dss-kpi-delta", key: "delta" }, deltaText));
	} else {
		if (props.monthCompare) {
			var compare = monthCompareText(props.monthCompare, t);
			var monthDelta = formatDelta(costDelta(totals.cost, props.previous), compare.label, t);
			if (monthDelta) sub.push(e("span", { className: "dss-kpi-delta", key: "delta", title: compare.title }, monthDelta));
		}
		sub.push(e("span", { key: "active" }, t("kpi.activeDays").replace("%d", String(props.activeDays))));
		var amount = cnyAmount(totals.cost);
		var perDay = amount != null && props.activeDays > 0 ? amount / props.activeDays : null;
		if (perDay != null) {
			// The card's main amount already carries the partial marker.
			var perDayText = fmtCostSummary({ ...totals.cost, totals: [{ currency: "CNY", amount: perDay }] }, t, { mark: false });
			sub.push(e("span", { key: "per-day" }, t("kpi.perDay").replace("%s", perDayText)));
		}
	}
	if (totals.cost.unpricedTokens > 0) {
		sub.push(e(PendingChip, {
			key: "pending",
			focus: props.pending,
			label: t("kpi.pending").replace("%s", fmtTokens(totals.cost.unpricedTokens)),
			onOpen: props.onPending
		}));
	}
	var showBudget = !props.dayMode && props.monthCompare != null && typeof props.onBudgetChange === "function";
	var budgetProg = showBudget ? budgetProgress(totals.cost, props.budget) : null;
	var budgetLimitText = budgetProg ? fmtBalanceAmount(budgetProg.limit, budgetProg.currency) : "";
	var budgetLabel = budgetProg
		? (budgetProg.over > 0
			? t("budget.over").replace("%s", budgetLimitText).replace("%s", fmtCost(budgetProg.over))
			: t("budget.used").replace("%s", budgetLimitText).replace("%d", String(budgetProg.pct)))
			+ (budgetProg.partial ? "*" : "")
		: "";
	return e("section", { className: "dss-kpis", "aria-label": t("tab.overview") },
		e("div", { className: "dss-kpi cost" },
			e("div", { className: "dss-kpi-k" },
				t("card.cost"),
				e(InfoTip, { id: "dss-cost-tip", label: t("kpi.costInfo"), text: t("w.estimatedHint") }),
				showBudget && !budgetProg ? e(Popover, {
					label: t("budget.set"),
					panelLabel: t("budget.title"),
					action: "budget-edit",
					buttonClassName: "dss-budget-add",
					panelClassName: "dss-bal-alert dss-budget-pop",
					trigger: t("budget.set"),
					children: function(api) {
						return e(BudgetForm, { budget: props.budget, onChange: props.onBudgetChange, close: api.close, t: t });
					}
				}) : null
			),
			e("div", { className: "dss-kpi-v dss-cost" }, e(CostText, { summary: totals.cost, t: t, mark: !(totals.cost.unpricedTokens > 0) })),
			sub.length ? e("div", { className: "dss-kpi-s" }, sub) : null,
			budgetProg ? e("div", { className: "dss-budget-wrap" },
				e(Popover, {
					label: t("budget.title"),
					panelLabel: t("budget.title"),
					action: "budget-edit",
					buttonClassName: "dss-budget-trigger" + (budgetProg.tone === "ok" ? "" : " is-" + budgetProg.tone),
					panelClassName: "dss-bal-alert dss-budget-pop",
					trigger: e(react.Fragment, null,
						e("span", { className: "dss-budget-head" }, budgetLabel),
						e("span", {
							className: "dss-budget-bar" + (budgetProg.tone === "ok" ? "" : " is-" + budgetProg.tone),
							role: "meter",
							"aria-valuemin": "0",
							"aria-valuemax": "100",
							"aria-valuenow": String(Math.min(100, budgetProg.pct)),
							"aria-label": t("budget.aria").replace("%d", String(budgetProg.pct))
						}, e("i", { style: { width: budgetProg.barPct.toFixed(1) + "%" } }))
					),
					children: function(api) {
						return e(BudgetForm, { budget: props.budget, onChange: props.onBudgetChange, close: api.close, t: t });
					}
				})
			) : null
		),
		e("div", { className: "dss-kpi" },
			e("div", { className: "dss-kpi-k" }, t("kpi.tokens")),
			e("div", { className: "dss-kpi-v" }, fmtTokens(tokenTotal)),
			e("div", { className: "dss-tokbar", role: "img", "aria-label": t("kpi.tokAria").replace("%s", fmtTokens(cache)).replace("%s", fmtTokens(uncached)).replace("%s", fmtTokens(output)) },
				e("i", { className: "cache", style: { flexGrow: cache } }),
				e("i", { className: "unc", style: { flexGrow: uncached } }),
				e("i", { className: "out", style: { flexGrow: output } })
			),
			e("div", { className: "dss-tok-legend" },
				e("span", null, e("i", { className: "dot cache" }), t("kpi.hit") + " " + (hitPct == null ? "—" : hitPct + "%"), e(CacheSaved, { saving: props.saving, t: t })),
				e("span", null, e("i", { className: "dot unc" }), t("kpi.uncached")),
				e("span", null, e("i", { className: "dot out" }), t("w.output") + " " + fmtTokens(output))
			)
		),
		e("div", { className: "dss-kpi" },
			e("div", { className: "dss-kpi-k" }, t("card.sessions")),
			e("div", { className: "dss-kpi-v" }, fmtN(totals.main)),
			totals.subagent > 0 ? e("div", { className: "dss-kpi-s" }, e("span", null, t("kpi.subagents").replace("%d", String(totals.subagent)))) : null
		),
		e("div", { className: "dss-kpi" },
			e("div", { className: "dss-kpi-k" }, props.devMs !== undefined ? t("w.duration") : t("card.llm")),
			e("div", { className: "dss-kpi-v" }, props.devMs !== undefined ? (props.devMs == null ? "—" : fmtDuration(props.devMs)) : fmtDuration(totals.llmMs)),
			e("div", { className: "dss-kpi-s" }, props.devMs !== undefined
				? e("span", null, t("th.llm") + " " + fmtDuration(totals.llmMs) + " · " + t("w.tool") + " " + fmtDuration(totals.toolMs))
				: e("span", null, t("w.tool") + " " + fmtDuration(totals.toolMs)))
		)
	);
}

// Total development time of visible projects, shared by Overview KPI and legacy Strip.
function visibleDurationMs(durations, hidden) {
	if (!durations || typeof durations.forEach !== "function") return null;
	var map = hidden || {}, total = 0;
	durations.forEach(function(ms, id) {
		if (!(Object.prototype.hasOwnProperty.call(map, id) && map[id])) total += ms;
	});
	return total;
}

// Development time of the visible projects, the same total the timeline shows.
// Turns, first token and speed live in the project detail head.
function OverviewStrip(props) {
	var t = props.t;
	var total = visibleDurationMs(props.durations, props.hidden);
	return e("div", { className: "dss-strip" },
		e("span", null, t("w.duration") + t("strip.sep"), e("b", null, total == null ? "—" : fmtDuration(total)))
	);
}

function calendarMonths(dates) {
	var out = [];
	(dates || []).forEach(function(d) {
		var ym = String(d || "").slice(0, 7);
		if (/^\d{4}-\d{2}$/.test(ym) && out.indexOf(ym) < 0) out.push(ym);
	});
	return out;
}

function pad2(n) {
	return n < 10 ? "0" + n : String(n);
}

function DatePickerContent({ dates, selected, today, t, onSelect, close }) {
	var availMonths = useMemo(function() { return calendarMonths(dates); }, [dates]);
	var activeSet = useMemo(function() { return new Set(dates || []); }, [dates]);
	var initialMonth = selected ? selected.slice(0, 7) : (availMonths.length ? availMonths[availMonths.length - 1] : today.slice(0, 7));
	var [viewMonth, setViewMonth] = useState(initialMonth);
	useEffect(function() {
		if (selected) setViewMonth(selected.slice(0, 7));
	}, [selected]);
	var monthIdx = availMonths.indexOf(viewMonth);
	var parts = viewMonth.split("-").map(Number);
	var year = parts[0] || 2026, month = parts[1] || 1;
	var firstDow = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
	var leading = (firstDow + 6) % 7;
	var daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
	var weekdays = t("nav.calWeekdays").split(",");
	var cells = [];
	for (var i = 0; i < leading; i++) cells.push(e("span", { key: "pad-" + i, className: "dss-picker-pad", "aria-hidden": "true" }));
	for (var d = 1; d <= daysInMonth; d++) {
		(function(dayNum) {
			var ds = year + "-" + pad2(month) + "-" + pad2(dayNum);
			var active = activeSet.has(ds);
			var isSel = ds === selected;
			var isTod = ds === today;
			var cls = "dss-picker-day" + (active ? " is-active" : "") + (isSel ? " is-selected" : "") + (isTod ? " is-today" : "");
			cells.push(e("button", {
				key: ds,
				type: "button",
				className: cls,
				disabled: !active,
				"data-pick-date": ds,
				"aria-pressed": isSel,
				"data-popover-autofocus": isSel ? true : undefined,
				onClick: function() { onSelect(ds); close(true); }
			}, String(dayNum)));
		})(d);
	}
	return e("div", { className: "dss-picker-body" },
		e("div", { className: "dss-picker-head" },
			e("strong", null, monthLabel(viewMonth, t)),
			e("div", { className: "dss-picker-nav" },
				e("button", {
					type: "button",
					className: "dss-picker-nav-btn",
					disabled: monthIdx <= 0,
					"aria-label": t("nav.prevMonth"),
					onClick: function() { if (monthIdx > 0) setViewMonth(availMonths[monthIdx - 1]); }
				}, "‹"),
				e("button", {
					type: "button",
					className: "dss-picker-nav-btn",
					disabled: monthIdx < 0 || monthIdx >= availMonths.length - 1,
					"aria-label": t("nav.nextMonth"),
					onClick: function() { if (monthIdx >= 0 && monthIdx < availMonths.length - 1) setViewMonth(availMonths[monthIdx + 1]); }
				}, "›")
			)
		),
		e("div", { className: "dss-picker-wd", "aria-hidden": "true" }, weekdays.map(function(w, idx) { return e("span", { key: idx }, w); })),
		e("div", { className: "dss-picker-grid" }, cells)
	);
}

function MonthPickerContent({ months, selected, t, onSelect, close }) {
	var list = (months || []).slice().reverse();
	return e("div", { className: "dss-picker-body" },
		e("div", { className: "dss-picker-head" }, e("strong", null, t("nav.pickMonth"))),
		e("div", { className: "dss-picker-months" },
			list.map(function(ym) {
				var isSel = ym === selected;
				return e("button", {
					key: ym,
					type: "button",
					className: "dss-picker-month" + (isSel ? " is-selected" : ""),
					"data-pick-month": ym,
					"aria-pressed": isSel,
					"data-popover-autofocus": isSel ? true : undefined,
					onClick: function() { onSelect(ym); close(true); }
				}, monthLabel(ym, t));
			})
		)
	);
}

function OverviewTools(props) {
	var nav = props.nav, setNav = props.setNav, dates = props.dates || [], date = props.effectiveDate, t = props.t;
	var months = props.months || [], month = props.effectiveMonth || null;
	var mode = nav.mode || "day";
	var index = date ? dates.indexOf(date) : -1;
	var monthIndex = month ? months.indexOf(month) : -1;
	var names = t("w.weekdays").split(",");
	var label = date ? date + " " + t("w.dayPrefix") + names[new Date(date + "T00:00:00Z").getUTCDay()] : "—";
	var today = localDayKey(Date.now());
	var isToday = date != null && date === today;
	var isThisMonth = month != null && month === today.slice(0, 7);
	// The month field remembers the last month viewed, so 全部 → 按月 returns to it.
	var keepMonth = month || nav.month || null;
	var move = function(delta) {
		if (index < 0) return;
		var next = index + delta;
		if (next < 0 || next >= dates.length) return;
		setNav({ mode: "day", date: dates[next], month: keepMonth });
	};
	var moveMonth = function(delta) {
		if (monthIndex < 0) return;
		var next = monthIndex + delta;
		if (next < 0 || next >= months.length) return;
		setNav({ mode: "month", date: nav.date, month: months[next] });
	};
	// 按月 → 按日 lands on a day of the month being viewed.
	var toDay = function() {
		var target = nav.date;
		if (mode === "month" && month && !(target && target.slice(0, 7) === month)) {
			var inMonth = dates.filter(function(item) { return item.slice(0, 7) === month; });
			if (inMonth.length) target = inMonth[inMonth.length - 1];
		}
		setNav({ mode: "day", date: target, month: keepMonth });
	};
	// 按日 → 按月 opens the month of the day being viewed.
	var toMonth = function() { setNav({ mode: "month", date: date || nav.date, month: date ? date.slice(0, 7) : keepMonth }); };
	// Only a day being viewed is remembered; 全部 from 按月 or 全部 clears it, as before.
	var toAll = function() { setNav({ mode: "all", date: date, month: keepMonth }); };
	var latestDate = dates.length ? dates[dates.length - 1] : null;
	var latestMonth = months.length ? months[months.length - 1] : null;
	var rangeNode;
	if (mode === "day") {
		var labelNode = e("span", { className: "dss-date-label", "aria-live": "polite" }, label, isToday ? e("span", { className: "dss-today" }, t("nav.today")) : null);
		var pickerNode = dates.length > 0
			? e(Popover, {
				label: t("nav.pickDate"),
				ariaLabel: false,
				title: t("nav.pickDate"),
				action: "date-picker",
				className: "dss-picker-wrap",
				buttonClassName: "dss-picker-btn",
				panelClassName: "dss-picker-pop",
				trigger: e(react.Fragment, null, e(IconCalendar, { size: 13 }), labelNode)
			}, function(ctx) {
				return e(DatePickerContent, {
					dates: dates,
					selected: date,
					today: today,
					t: t,
					onSelect: function(ds) { setNav({ mode: "day", date: ds, month: keepMonth }); },
					close: ctx.close
				});
			})
			: labelNode;
		rangeNode = e("div", { className: "dss-date-nav" },
			e("button", { type: "button", className: "dss-tool-btn", "data-action": "date-prev", disabled: index <= 0, "aria-label": t("nav.previous"), title: t("nav.previous"), onClick: function() { move(-1); } }, "‹"),
			pickerNode,
			e("button", { type: "button", className: "dss-tool-btn", "data-action": "date-next", disabled: index < 0 || index >= dates.length - 1, "aria-label": t("nav.next"), title: t("nav.next"), onClick: function() { move(1); } }, "›"),
			latestDate && date && date !== latestDate ? e("button", {
				type: "button",
				className: "dss-jump-today",
				"data-action": "date-today",
				onClick: function() { setNav({ mode: "day", date: latestDate, month: keepMonth }); }
			}, latestDate === today ? t("nav.jumpToday") : t("nav.jumpLatest")) : null
		);
	} else if (mode === "month") {
		var mLabelNode = e("span", { className: "dss-date-label", "aria-live": "polite" }, monthLabel(month, t), isThisMonth ? e("span", { className: "dss-today" }, t("nav.thisMonth")) : null);
		var mPickerNode = months.length > 0
			? e(Popover, {
				label: t("nav.pickMonth"),
				ariaLabel: false,
				title: t("nav.pickMonth"),
				action: "month-picker",
				className: "dss-picker-wrap",
				buttonClassName: "dss-picker-btn",
				panelClassName: "dss-picker-pop",
				trigger: e(react.Fragment, null, e(IconCalendar, { size: 13 }), mLabelNode)
			}, function(ctx) {
				return e(MonthPickerContent, {
					months: months,
					selected: month,
					t: t,
					onSelect: function(ym) { setNav({ mode: "month", date: nav.date, month: ym }); },
					close: ctx.close
				});
			})
			: mLabelNode;
		rangeNode = e("div", { className: "dss-date-nav" },
			e("button", { type: "button", className: "dss-tool-btn", "data-action": "month-prev", disabled: monthIndex <= 0, "aria-label": t("nav.prevMonth"), title: t("nav.prevMonth"), onClick: function() { moveMonth(-1); } }, "‹"),
			mPickerNode,
			e("button", { type: "button", className: "dss-tool-btn", "data-action": "month-next", disabled: monthIndex < 0 || monthIndex >= months.length - 1, "aria-label": t("nav.nextMonth"), title: t("nav.nextMonth"), onClick: function() { moveMonth(1); } }, "›"),
			latestMonth && month && month !== latestMonth ? e("button", {
				type: "button",
				className: "dss-jump-today",
				"data-action": "month-current",
				onClick: function() { setNav({ mode: "month", date: nav.date, month: latestMonth }); }
			}, latestMonth === today.slice(0, 7) ? t("nav.jumpThisMonth") : t("nav.jumpLatestMonth")) : null
		);
	} else {
		rangeNode = e("span", { className: "dss-range-label" }, t("nav.rangeFrom").replace("%s", dates.length ? dates[0] : "—"));
	}
	return e("div", { className: "dss-tools" },
		props.showMode ? e("div", { className: "dss-seg", role: "group", "aria-label": t("nav.day") },
			e("button", { type: "button", className: mode === "day" ? "on" : "", "aria-pressed": mode === "day", "data-action": "mode-day", onClick: toDay }, t("nav.day")),
			e("button", { type: "button", className: mode === "month" ? "on" : "", "aria-pressed": mode === "month", "data-action": "mode-month", onClick: toMonth }, t("nav.month")),
			e("button", { type: "button", className: mode === "all" ? "on" : "", "aria-pressed": mode === "all", "data-action": "mode-all", onClick: toAll }, t("nav.all"))
		) : null,
		rangeNode,
		props.showFilter ? e(ProjectFilterMenu, {
			projects: props.projects,
			hidden: props.hidden,
			onToggle: props.onToggle,
			onShowAll: props.onShowAll,
			colorIndexes: props.colorIndexes,
			filterKey: props.filterKey,
			valueOf: Object.prototype.hasOwnProperty.call(props, "valueOf") && typeof props.valueOf === "function" ? props.valueOf : undefined,
			t: t
		}) : null
	);
}

function ProjectFilterMenu(props) {
	var t = props.t;
	var [page, setPage] = useState(0);
	var [search, setSearch] = useState("");
	// 只认显式传入的 valueOf；省略时 props.valueOf 会落到 Object.prototype 上。
	var valueOf = Object.prototype.hasOwnProperty.call(props, "valueOf") && typeof props.valueOf === "function" ? props.valueOf : null;
	useEffect(function() { setPage(0); }, [props.filterKey]);
	var query = search.trim().toLowerCase();
	var filtered = (props.projects || []).filter(function(project) {
		return !query || String(project.name || "").toLowerCase().indexOf(query) >= 0 || String(project.path || "").toLowerCase().indexOf(query) >= 0;
	});
	var window = pageRows(filtered, page, PROJECT_PAGE);
	var hiddenCount = (props.projects || []).filter(function(project) { return props.hidden && props.hidden[project.id]; }).length;
	var trigger = e(react.Fragment, null,
		e(IconFilter, { size: 14 }),
		e("span", null, t("filter.title")),
		hiddenCount > 0 ? e("span", { className: "dss-filter-badge" }, t("filter.hidden").replace("%d", String(hiddenCount))) : null
	);
	return e(Popover, { label: t("filter.title"), ariaLabel: false, action: "filter", buttonClassName: "dss-tool-btn dss-filter-btn", panelClassName: "dss-filter-popover", trigger: trigger },
		e("div", { className: "dss-filter-head" },
			e("span", null, t("filter.title")),
			e("button", { type: "button", className: "dss-link-btn", "data-action": "filter-show-all", onClick: props.onShowAll }, t("filter.showAll"))
		),
		e("input", {
			type: "search",
			className: "dss-filter-search",
			"data-popover-autofocus": true,
			value: search,
			placeholder: t("filter.search"),
			"aria-label": t("filter.search"),
			onChange: function(ev) { setSearch(ev.target.value); setPage(0); }
		}),
		e("div", { className: "dss-filter-list" },
			window.rows.length ? window.rows.map(function(project) {
				var isHidden = !!(props.hidden && props.hidden[project.id]);
				return e("label", { key: project.id, className: "dss-filter-item" + (isHidden ? " off" : ""), "data-project-id": project.id },
					e("input", { type: "checkbox", checked: !isHidden, onChange: function() { props.onToggle(project.id); } }),
					e("i", { className: "dss-pdot", "data-color": String(colorIndex(project, props.colorIndexes)) }),
					e("span", { className: "dss-filter-name" }, project.name),
					valueOf
						? e("span", { className: "dss-filter-val" }, valueOf(project))
						: e("span", { className: "dss-filter-cost" }, e(CostText, { summary: projectCostSummary(project), t: t, focusable: false }))
				);
			}) : e("div", { className: "dss-empty" }, t("empty"))
		),
		e(PageControls, { window: window, onPage: setPage, t: t, name: "legend" }),
		e("p", { className: "dss-filter-note" }, t("filter.note"))
	);
}


function sessionStamp(value, dayMode) {
	var full = fmtClock(value);
	if (full === "—") return { short: "—", full: "—" };
	return { short: dayMode ? full.slice(11) : full.slice(5), full: full };
}

// Session rows show title, time, development time, tokens and cost. The other
// metrics move to the row's tooltip; the model gets a column only when the
// project used more than one.
function sessionTip(session, model, t) {
	var stats = session.stats || {};
	var lines = [
		t("sess.turnsSteps") + " " + fmtN(stats.turns || 0) + " · " + fmtN(stats.steps || 0),
		t("th.llm") + " " + fmtDuration(stats.llmMs || 0) + " · " + t("w.tool") + " " + fmtDuration(stats.toolMs || 0),
		t("kpi.hit") + " " + (stats.cacheHitPct == null ? "—" : fmtPct(stats.cacheHitPct)),
		t("w.input") + " " + fmtTokens(stats.inputTokens || 0) + " · " + t("w.output") + " " + fmtTokens(stats.outputTokens || 0)
	];
	if (model) lines.push(t("sess.model") + " " + model);
	// The row title is the only tooltip here, so it also explains the cost "*".
	if (costIsPartial(sessionCostSummary(session))) lines.push("* " + t("cost.partialTip"));
	return lines.join("\n");
}

function sessionMeta(stamp, dev, tokens, model) {
	return [stamp.short, dev, tokens].concat(model ? [model] : []).join(" · ");
}

function projectModels(project) {
	var names = new Set();
	(project.sessions || []).forEach(function(session) { names.add(modelNameOnly(session)); });
	return Array.from(names);
}

function SessionInspector({ session, breakdown, onOpenSession, t }) {
	var stats = session.stats || {};
	var saving = cacheSavings([session]);
	return e("div", { className: "dss-sess-drawer", "data-session-drawer": session.id },
		e("div", { className: "dss-sess-kv" },
			e("span", null, t("card.turnsSteps") + " ", e("b", null, fmtN(stats.turns || 0) + " / " + fmtN(stats.steps || 0))),
			e("span", null, t("th.cacheHit") + " ", e("b", null, fmtPct(stats.cacheHitPct)),
				saving.amount > 0 ? " (" + t("kpi.saved").replace("%s", fmtCost(saving.amount)) + ")" : null),
			e("span", null, t("th.llm") + " / " + t("w.tool") + " ", e("b", null, fmtDuration(stats.llmMs || 0) + " / " + fmtDuration(stats.toolMs || 0))),
			stats.ttftAvgMs != null ? e("span", null, t("th.ttft") + " ", e("b", null, fmtLatency(stats.ttftAvgMs))) : null,
			stats.tps != null ? e("span", null, t("th.tps") + " ", e("b", null, fmtTps(stats.tps))) : null
		),
		breakdown.length ? e("div", { className: "dss-sess-models" },
			breakdown.map(function(row) {
				var provider = row.providerId && row.providerId !== "unknown" ? " · " + row.providerId : "";
				return e("div", { className: "dss-sess-mrow", key: row.key },
					e("span", { className: "dss-sess-bname", title: row.model + provider },
						e("strong", null, row.model),
						provider ? e("span", { className: "dss-sess-bprov" }, provider) : null
					),
					e("span", { className: "dss-sess-bval" }, row.hitPct == null ? "—" : t("kpi.hit") + " " + fmtPct(row.hitPct)),
					e("span", { className: "dss-sess-bval" }, fmtTokens(row.tokens)),
					e("span", { className: "dss-sess-bval is-cost" }, fmtCostSummary(row.cost, t))
				);
			})
		) : null,
		onOpenSession ? e("button", {
			type: "button",
			className: "dss-link-btn dss-sess-open",
			"data-action": "session-open-inline",
			onClick: function(ev) { ev.stopPropagation(); onOpenSession(session); }
		}, t("sess.openConversation") + " →") : null
	);
}

function ProjectSessions(props) {
	var project = props.project, t = props.t;
	var dayMode = !!props.dayMode;
	var [inspectedId, setInspectedId] = useState(null);
	var all = Array.isArray(props.sessionsOverride) ? props.sessionsOverride : (project.sessions || []);
	var main = all.filter(function(session) { return !session.subagent; });
	var sub = all.filter(function(session) { return session.subagent; });
	var window = pageRows(main.concat(sub), props.page || 0, SESSION_PAGE);
	var multi = projectModels(project).length > 1;
	var rowClass = "dss-sess" + (multi ? " has-model" : "");
	var header = e("div", { className: rowClass + " dss-sess-h", "aria-hidden": "true" },
		e("span", null, t("th.sessions")),
		e("span", { className: "dss-sess-time" }, dayMode ? t("sess.time") : t("sess.updated")),
		e("span", { className: "dss-sess-dur" }, t("sess.duration")),
		e("span", { className: "dss-sess-token" }, t("kpi.tokens")),
		multi ? e("span", { className: "dss-sess-model" }, t("sess.model")) : null,
		e("span", { className: "dss-sess-cost" }, t("sess.cost"))
	);
	var rows = [];
	var grouped = false;
	window.rows.forEach(function(session) {
		if (session.subagent && !grouped) {
			grouped = true;
			// 分组标题显示项目内全部子对话数，不随分页变化：这是 0.5.0 起的既有行为，
			// 由 browser fixture 基线断言（scripts/browser-fixture-smoke.mjs）。
			rows.push(e("div", { className: "dss-group", key: "subgroup" }, t("w.subagentGroup") + " (" + sub.length + ")"));
		}
		var title = session.title || t("w.untitled");
		var model = modelNameOnly(session);
		var stats = session.stats || {};
		var stamp = sessionStamp(session.updatedAt, dayMode);
		var cost = fmtCostSummary(sessionCostSummary(session), t);
		var dev = fmtDuration(sessionActiveMs(session));
		var tokens = fmtTokens((stats.inputTokens || 0) + (stats.outputTokens || 0));
		var isInspected = inspectedId === session.id;
		var breakdown = isInspected || (Array.isArray(session.slotUsage) && session.slotUsage.length > 1) ? sessionModelBreakdown(session) : [];
		var multiInSession = breakdown.length > 1;
		var tags = [
			session.subagent ? e("span", { className: "dss-tag", key: "subagent" }, t("w.subagentTag")) : null,
			session.archived ? e("span", { className: "dss-tag", key: "archived" }, t("w.archivedTag")) : null,
			multiInSession ? e("span", { className: "dss-tag is-archived", key: "models" }, t("sess.modelsCount").replace("%d", String(breakdown.length))) : null,
			session.quality === "partial" ? e("span", { className: "dss-tag", key: "partial", title: t("w.partialHint") }, t("w.partialTag")) : session.quality === "stale" ? e("span", { className: "dss-tag", key: "stale", title: t("w.staleHint") }, t("w.staleTag")) : null
		];
		var inspectBtn = e("button", {
			type: "button",
			className: "dss-sess-inspect",
			"data-action": "session-inspect",
			"aria-expanded": isInspected,
			"aria-label": t("sess.inspect"),
			title: t("sess.inspect"),
			onClick: function(ev) {
				ev.stopPropagation();
				setInspectedId(function(cur) { return cur === session.id ? null : session.id; });
			}
		}, e(IconLayers, { size: 12 }));
		var titleNode = props.onOpenSession ? e("div", { className: "ti dss-sess-title" },
			inspectBtn,
			e("button", {
				type: "button",
				className: "dss-sess-title-btn",
				title: t("openSession") + ": " + title,
				"aria-label": t("openSession") + ": " + title,
				onClick: function(ev) { ev.stopPropagation(); props.onOpenSession(session); }
			}, title, tags)
		) : e("span", { className: "ti dss-sess-title", title: title }, inspectBtn, title, tags);
		rows.push(e(react.Fragment, { key: session.id },
			e("div", { className: rowClass + (session.subagent ? " sub" : ""), "data-session-id": session.id, title: sessionTip(session, multi ? null : model, t) },
				titleNode,
				e("span", { className: "st dss-sess-time", title: stamp.full }, stamp.short),
				e("span", { className: "st dss-sess-dur" }, dev),
				e("span", { className: "st dss-sess-token" }, tokens),
				multi ? e("span", { className: "st dss-sess-model", title: model }, model) : null,
				e("span", { className: "st dss-cost dss-sess-cost", title: cost }, cost),
				e("span", { className: "dss-sess-meta" }, sessionMeta(stamp, dev, tokens, multi ? model : null))
			),
			isInspected ? e(SessionInspector, { session: session, breakdown: breakdown, onOpenSession: props.onOpenSession, t: t }) : null
		));
	});
	return e("div", { className: "dss-sessions" },
		e(PageControls, { window: window, onPage: props.onPage, t: t, name: "sessions" }),
		header,
		rows.length ? rows : e("div", { className: "dss-empty" }, t("empty"))
	);
}

// Project detail head: cache hit first (it left the table) with what the cache
// saved, the per-project performance metrics, subagent cost share when present,
// and the model when every session used the same one.
function ProjectDetailMeta({ project, t }) {
	var stats = project.stats || {};
	var models = projectModels(project);
	var saving = cacheSavings(project.sessions);
	var subShare = subagentCostShare(project);
	return e("div", { className: "dss-pdetail-meta" },
		e("span", null, t("th.cacheHit") + " ", e("b", null, fmtPct(stats.cacheHitPct))),
		saving.amount > 0 ? e("span", null, t("th.cacheSaved") + " ", e("b", {
			className: "dss-saved-amount",
			tabIndex: 0,
			...tipProps(function() { return tipRows(savedTip(saving, t, "kpi.savedTipProject"), []); })
		}, fmtCost(saving.amount))) : null,
		e("span", null, t("card.turnsSteps") + " ", e("b", null, fmtN(stats.turns || 0) + " / " + fmtN(stats.steps || 0))),
		e("span", null, t("w.tool") + " ", e("b", null, fmtDuration(stats.toolMs || 0))),
		e("span", null, t("th.ttft") + " ", e("b", null, stats.ttftAvgMs != null ? fmtLatency(stats.ttftAvgMs) : "—")),
		e("span", null, t("th.tps") + " ", e("b", null, stats.tps != null ? fmtTps(stats.tps) : "—")),
		subShare.count > 0 && subShare.amount > 0 ? e("span", { className: "dss-pdetail-sub" },
			t("table.subagentCost") + " ",
			e("b", null, fmtCost(subShare.amount) + (subShare.share != null ? " (" + fmtSharePct(subShare.share * 100) + ")" : ""))
		) : null,
		models.length === 1 ? e("span", { className: "dss-pdetail-model" }, t("sess.model") + " ", e("b", null, models[0])) : null
	);
}

function ProjectTable(props) {
	var t = props.t, projects = props.projects || [], hiddenCount = Math.max(0, (props.totalCount || projects.length) - projects.length);
	var sortPair = useState(function() { return normalizeProjectSort(loadPref("projectSort", null)); });
	var sort = sortPair[0], setSort = sortPair[1];
	useEffect(function() { savePref("projectSort", sort); }, [sort.key, sort.dir]);
	var [search, setSearch] = useState("");
	var projectPagePair = useState(0);
	var projectPage = projectPagePair[0], setProjectPage = projectPagePair[1];
	var expandedPair = useState(null);
	var expandedId = expandedPair[0], setExpandedId = expandedPair[1];
	// A search opens every project with a matching session; the ones closed by
	// hand stay closed until the search text changes.
	var [closedMatches, setClosedMatches] = useState({ query: "", ids: [] });
	var sessionPagePair = useState({ id: null, page: 0 });
	var sessionPage = sessionPagePair[0], setSessionPage = sessionPagePair[1];
	var hiddenKey = props.hiddenKey || "";
	useEffect(function() {
		setProjectPage(0);
		setExpandedId(null);
		setSessionPage({ id: null, page: 0 });
	}, [props.filterKey, hiddenKey, sort.key, sort.dir]);
	useEffect(function() {
		setSearch("");
	}, [props.filterKey]);
	useEffect(function() {
		if (expandedId && !projects.some(function(project) { return project.id === expandedId; })) setExpandedId(null);
	}, [projects, expandedId]);
	var shares = props.shares || costShares(projects);
	var sorted = useMemo(function() {
		return sortProjects(projects, sort.key, sort.dir, { dayMode: props.dayMode, durations: props.durations });
	}, [projects, sort.key, sort.dir, props.dayMode, props.durations]);
	var query = search.trim();
	var filteredEntries = useMemo(function() {
		return filterProjectsByQuery(sorted, query);
	}, [sorted, query]);
	var window = pageRows(filteredEntries, projectPage, PROJECT_PAGE);
	var changeSort = function(key) {
		setSort(function(current) { return current.key === key ? { key: key, dir: -current.dir } : { key: key, dir: defaultSortDir(key) }; });
		setProjectPage(0);
	};
	var closedIds = closedMatches.query === query ? closedMatches.ids : [];
	var toggle = function(entry) {
		var id = entry.project.id;
		if (entry.forceOpen) {
			setClosedMatches({ query: query, ids: closedIds.indexOf(id) >= 0 ? closedIds.filter(function(other) { return other !== id; }) : closedIds.concat(id) });
			return;
		}
		setExpandedId(function(current) {
			if (current === id) { setSessionPage({ id: null, page: 0 }); return null; }
			setSessionPage({ id: id, page: 0 });
			return id;
		});
	};
	var columns = [
		{ key: "name", label: t("th.project"), cls: "c-proj" },
		{ key: "sessions", label: t("th.sessions") },
		{ key: "tokens", label: t("kpi.tokens") },
		{ key: "llm", label: t("th.llm") },
		{ key: "cost", label: t("th.cost"), cls: "c-cost" },
		{ key: "last", label: props.dayMode ? t("w.duration") : t("th.lastActive"), cls: "c-last" }
	];
	var head = e("div", { className: "dss-proj-head" },
		e("h3", { id: "dss-proj-title" }, t("th.project")),
		e("span", { className: "dss-muted" }, fmtN(query ? filteredEntries.length : projects.length) + (hiddenCount > 0 ? " · " + t("table.hiddenCount").replace("%d", String(hiddenCount)) : "")),
		(projects.length > 0 || query) ? e("div", { className: "dss-proj-search-box" },
			e(IconSearch, { size: 13, className: "dss-proj-search-icon" }),
			e("input", {
				type: "search",
				className: "dss-proj-search",
				"data-action": "project-search",
				value: search,
				placeholder: t("table.searchPlaceholder"),
				"aria-label": t("table.searchPlaceholder"),
				onChange: function(ev) { setSearch(ev.target.value); setProjectPage(0); }
			}),
			query ? e("button", {
				type: "button",
				className: "dss-proj-search-clear",
				"data-action": "project-search-clear",
				"aria-label": t("table.searchClear"),
				onClick: function() { setSearch(""); setProjectPage(0); }
			}, "×") : null
		) : null,
		e("div", { className: "dss-sort-narrow" },
			e("label", { htmlFor: "dss-sort" }, t("table.sort")),
			e("select", {
				id: "dss-sort",
				value: sort.key,
				onChange: function(ev) { setSort({ key: ev.target.value, dir: defaultSortDir(ev.target.value) }); setProjectPage(0); }
			}, columns.map(function(column) { return e("option", { key: column.key, value: column.key }, column.label); })),
			e("button", { type: "button", className: "dss-tool-btn", "data-action": "sort-dir", onClick: function() { setSort(function(current) { return { key: current.key, dir: -current.dir }; }); setProjectPage(0); } }, sort.dir < 0 ? t("table.desc") + " ↓" : t("table.asc") + " ↑")
		)
	);
	if (!projects.length) {
		return e("section", { className: "dss-projects", "aria-labelledby": "dss-proj-title" }, head,
			e("div", { className: "dss-empty" },
				hiddenCount > 0 ? t("filter.allHidden") : t("empty"),
				hiddenCount > 0 ? e("button", { type: "button", className: "dss-link-btn", "data-action": "filter-show-all", onClick: props.onShowAll }, t("filter.showAll")) : null
			)
		);
	}
	if (!filteredEntries.length) {
		return e("section", { className: "dss-projects", "aria-labelledby": "dss-proj-title" }, head,
			e("div", { className: "dss-empty" },
				t("table.searchEmpty").replace("%s", query),
				" ",
				e("button", { type: "button", className: "dss-link-btn", "data-action": "project-search-clear", onClick: function() { setSearch(""); setProjectPage(0); } }, t("table.searchClear"))
			)
		);
	}
	var body = [];
	window.rows.forEach(function(entry) {
		var project = entry.project;
		var isOpen = entry.forceOpen ? closedIds.indexOf(project.id) < 0 : expandedId === project.id;
		var stats = project.stats || {};
		var summary = projectCostSummary(project);
		var share = shares.get(project.id);
		var lastText = props.dayMode ? fmtDuration(props.durations ? props.durations.get(project.id) || 0 : 0) : fmtClock(project.lastActiveAt);
		var totalTokens = (stats.inputTokens || 0) + (stats.outputTokens || 0);
		var pending = pendingFocus([project]);
		// Cache hit stays out of the table unless it is unusually low.
		var lowHit = stats.cacheHitPct != null && stats.cacheHitPct < LOW_HIT_PCT;
		var hitText = t("kpi.hit") + " " + Math.round(stats.cacheHitPct) + "%";
		var costText = fmtCostSummary(summary, t);
		var chipOnly = summary.unpricedTokens > 0 && costText === t("pricing.pending");
		var meta = e("span", null,
			t("th.sessions") + " " + fmtSessionCounts(sessionCounts(project.sessions)),
			" · ", t("kpi.tokens") + " " + fmtTokens(totalTokens),
			lowHit ? " · " + hitText : null,
			" · ", t("th.llm") + " " + fmtDuration(stats.llmMs),
			" · ", (props.dayMode ? t("w.duration") : t("th.lastActive")) + " " + lastText
		);
		body.push(e("tr", {
			key: project.id,
			className: "dss-prow" + (isOpen ? " open" : ""),
			"data-project-id": project.id,
			"aria-expanded": isOpen,
			onClick: function() { toggle(entry); }
		},
			e("td", { className: "c-proj" },
				e("div", { className: "dss-proj" },
					e("button", {
						type: "button",
						className: "dss-chev",
						"data-action": "expand",
						"aria-expanded": isOpen,
						"aria-label": (isOpen ? t("table.collapse") : t("table.expand")) + " " + project.name,
						onClick: function(ev) { ev.stopPropagation(); toggle(entry); },
						onKeyDown: function(ev) { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); ev.stopPropagation(); toggle(entry); } }
					}, e(IconChevronDown, { size: 14 })),
					e("i", { className: "dss-pdot", "data-color": String(colorIndex(project, props.colorIndexes)) }),
					e("span", { className: "dss-ptxt" },
						e("span", { className: "dss-pname" }, project.name),
						e("span", { className: "dss-ppath", title: project.path }, project.path)
					)
				)
			),
			e("td", null, e("span", { title: t("th.sessions") + " " + fmtSessionCounts(sessionCounts(project.sessions)) }, fmtSessionCounts(sessionCounts(project.sessions)))),
			e("td", null,
				e("span", { title: t("w.input") + " " + fmtTokens(stats.inputTokens) + " · " + t("w.output") + " " + fmtTokens(stats.outputTokens) }, fmtTokens(totalTokens)),
				lowHit ? e("span", { className: "dss-hit-flag" }, hitText) : null
			),
			e("td", null, fmtDuration(stats.llmMs)),
			e("td", { className: "c-cost" },
				e("div", { className: "dss-cost-line" },
					summary.unpricedTokens > 0 ? e(PendingChip, {
						focus: pending,
						label: t("pricing.pending") + " " + fmtTokens(summary.unpricedTokens),
						onOpen: props.onOpenPricing,
						compact: true
					}) : null,
					chipOnly ? null : e("span", { className: "dss-cost-amt" }, e(CostText, { summary: summary, t: t, mark: !(summary.unpricedTokens > 0) }))
				),
				e("div", { className: "dss-share", title: t("table.share").replace("%s", share == null ? "—" : fmtSharePct(share * 100)) },
					e("span", { className: "dss-share-bar" }, e("i", { style: { width: (share == null ? 0 : share * 100) + "%" } })),
					e("span", { className: "dss-share-pct" }, share == null ? "—" : fmtSharePct(share * 100))
				)
			),
			e("td", { className: "c-last" }, lastText),
			e("td", { className: "c-meta" }, meta)
		));
		if (isOpen) {
			body.push(e("tr", { key: project.id + "-detail", className: "dss-pdetail" },
				e("td", { colSpan: 7 },
					e(ProjectDetailMeta, { project: project, t: t }),
					e(ProjectSessions, {
						project: project,
						sessionsOverride: entry.matchedSessions,
						page: sessionPage.id === project.id ? sessionPage.page : 0,
						onPage: function(page) { setSessionPage({ id: project.id, page: page }); },
						onOpenSession: props.onOpenSession,
						dayMode: props.dayMode,
						t: t
					})
				)
			));
		}
	});
	return e("section", { className: "dss-projects", "aria-labelledby": "dss-proj-title" },
		head,
		e("table", { className: "dss-ptable" },
			e("thead", null, e("tr", null,
				columns.map(function(column) {
					var active = sort.key === column.key;
					return e("th", {
						key: column.key,
						scope: "col",
						className: column.cls || "",
						"data-sort-key": column.key,
						"aria-sort": active ? (sort.dir < 0 ? "descending" : "ascending") : undefined
					}, e("button", {
						type: "button",
						className: "dss-sort-btn" + (active ? " on" : ""),
						"data-action": "sort",
						"data-key": column.key,
						onClick: function() { changeSort(column.key); },
						onKeyDown: function(ev) { if (ev.key === "Enter" || ev.key === " ") { ev.preventDefault(); ev.stopPropagation(); changeSort(column.key); } }
					}, column.label, active ? e("span", { className: "dss-sort-arr", "aria-hidden": "true" }, sort.dir < 0 ? "↓" : "↑") : null));
				}),
				e("th", { className: "c-meta", "aria-hidden": "true" })
			)),
			e("tbody", null, body)
		),
		e(PageControls, { window: window, onPage: setProjectPage, t: t, name: "projects" })
	);
}

module.exports = { OverviewTools, OverviewKpis, CacheSaved, monthLabel, OverviewStrip, visibleDurationMs, ProjectFilterMenu, ProjectTable, ProjectSessions, ProjectDetailMeta, pageRows, PageControls, PendingChip, InfoTip, CostText };
