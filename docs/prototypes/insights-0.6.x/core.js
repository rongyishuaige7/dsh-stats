// Shared state, formatters and markup helpers. Formatters mirror src/client-format.cjs as shipped in 0.5.4.
(function () {
  var PV = window.PV = {};
  PV.state = {
    view: "overview", mode: "day", month: "2026-10", ver: "after", annos: true, width: "desktop",
    openProject: "api-service", lanes: {}
  };
  PV.after = function () { return PV.state.ver === "after"; };
  // 「按月」只存在于改后版本；改前版本把它当成「全部」显示，切回改后仍回到按月。
  PV.mode = function () { var m = PV.state.mode; return m === "month" && !PV.after() ? "all" : m; };
  PV.esc = function (s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; });
  };
  // Annotation attributes: data-pm marks a new or changed spot; badge forces a separate badge for a repeated number.
  PV.m = function (n, badge) { return PV.after() ? ' data-pm="' + n + '"' + (badge ? ' data-pb="1"' : "") : ""; };
  PV.tip = function (text, tip, attrs, cls) {
    return '<span class="pv-tip' + (cls ? " " + cls : "") + '" tabindex="0" data-tip="' + PV.esc(tip) + '"' + (attrs || "") + ">" + text + "</span>";
  };
  var pad = PV.pad = function (n) { return String(n).padStart(2, "0"); };
  PV.MIN = 60000;
  PV.dur = function (ms) {
    if (ms == null || !isFinite(ms) || ms <= 0) return "—";
    var s = ms / 1000;
    if (s < 60) return Math.round(s) + "s";
    var whole = Math.round(s), h = Math.floor(whole / 3600), m = Math.floor((whole % 3600) / 60), sec = whole % 60;
    if (h > 0) return h + "h" + m + "m";
    if (m >= 10) return m + "m";
    return m + "m" + sec + "s";
  };
  PV.tok = function (n) {
    if (n == null || !isFinite(n)) return "—";
    var scaled = function (v) { return v >= 100 ? String(Math.round(v)) : String(Math.round(v * 10) / 10); };
    if (n < 1e3) return String(Math.round(n));
    if (n < 1e6) return scaled(n / 1e3) + "K";
    return scaled(n / 1e6) + "M";
  };
  PV.cny = function (v) {
    if (v == null || !isFinite(v)) return "—";
    return "¥" + (v <= 0 ? "0" : v >= 1000 ? v.toFixed(0) : v >= 0.01 ? v.toFixed(2) : v.toFixed(4));
  };
  PV.usd = function (v) { return "$" + v.toFixed(2); };
  PV.pct = function (p) { return p == null ? "—" : Number(p.toFixed(1)) + "%"; };
  PV.share = function (p) { return p <= 0 ? "0%" : p < 0.1 ? "<0.1%" : p.toFixed(1) + "%"; };
  PV.n = function (n) { return Number(n).toLocaleString("en-US"); };
  PV.delta = function (ratio) {
    var p = Math.round(ratio * 100);
    return p === 0 ? "持平" : (p > 0 ? "↑" : "↓") + Math.abs(p) + "%";
  };
  function svg(body, vb, sw, size) {
    size = size || 16;
    return '<svg width="' + size + '" height="' + size + '" viewBox="' + (vb || "0 0 16 16") + '" fill="none" stroke="currentColor" stroke-width="' + (sw || "1.6") +
      '" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + body + "</svg>";
  }
  PV.icon = {
    refresh: svg('<path d="M13.2 7.2a5.2 5.2 0 1 1-1.6-3.4"/><path d="M13.2 2.6v3.4h-3.4"/>'),
    chevron: svg('<path d="m4.6 6 3.4 3.4L11.4 6"/>', null, null, 12),
    chevron14: svg('<path d="m4.6 6 3.4 3.4L11.4 6"/>', null, null, 14),
    gear: svg('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>', "0 0 24 24", "2"),
    filter: svg('<path d="M2.5 3.2h11L9.4 7.7v5.1L6.6 11.6V7.7z"/>', null, null, 14),
    info: svg('<circle cx="8" cy="8" r="5.7"/><path d="M8 7.2v3.3"/><path d="M8 4.9h.01"/>', null, null, 12),
    bell: svg('<path d="M8 2.2a4 4 0 0 0-4 4v2.3L2.8 10.6h10.4L12 8.5V6.2a4 4 0 0 0-4-4z"/><path d="M6.4 12.2a1.7 1.7 0 0 0 3.2 0"/>', null, null, 15),
    close: svg('<path d="M4 4l8 8"/><path d="M12 4l-8 8"/>')
  };
  var tipSeq = 0;
  // Same markup as InfoTip in src/client-overview.cjs; the plugin CSS shows .dss-info-tip on hover and focus.
  PV.info = function (label, text, attrs) {
    var id = "pv-tip-" + (++tipSeq);
    return '<span class="dss-info-wrap"' + (attrs || "") + '><button type="button" class="dss-info" aria-label="' + PV.esc(label) + '" aria-describedby="' + id + '">' +
      PV.icon.info + '</button><span class="dss-info-tip" role="tooltip" id="' + id + '">' + text + "</span></span>";
  };
  PV.TABS = [["overview", "项目总览"], ["timeline", "开发时间线"], ["trends", "用量趋势"], ["balance", "账户余额"]];
  // Panel header as shipped in 0.5.4 (StatsPanel in src/client.cjs).
  PV.header = function () {
    var tab = PV.state.view;
    var tabs = PV.TABS.map(function (pair) {
      var on = tab === pair[0];
      return '<button type="button" role="tab" data-pv="tab" data-v="' + pair[0] + '" aria-selected="' + on + '" class="' + (on ? "on" : "") + '">' + pair[1] + "</button>";
    }).join("");
    var src = tab === "balance" ? "官方账户接口" : "宿主统计";
    var status = '<span class="dss-data-status exact" title="' + src + ' · 已同步 · 18:42"><i class="dss-status-dot"></i><span class="dss-status-text">已同步 · 18:42</span></span>';
    var exportBtn = tab === "balance" ? "" : '<div class="dss-menu-wrap"><button type="button" class="dss-export-btn" aria-haspopup="menu"><span class="dss-export-label">导出</span>' +
      PV.icon.chevron.replace("<svg", '<svg class="dss-export-caret"') + "</button></div>";
    return '<div class="dss-head"><h2 id="dss-title"><span id="dss-title-text">DSH 用量</span></h2><div class="dss-tabs" role="tablist" aria-label="DSH 用量">' + tabs + "</div>" +
      '<div class="dss-head-actions">' + status + '<div class="dss-act-group"><button type="button" class="dss-icon-btn" aria-label="刷新" title="刷新">' + PV.icon.refresh + "</button>" + exportBtn +
      '<button type="button" class="dss-icon-btn" aria-label="计价设置" title="计价设置">' + PV.icon.gear + "</button></div>" +
      '<button type="button" class="dss-close" aria-label="关闭" title="关闭">' + PV.icon.close + "</button></div></div>";
  };
  // Shared navigation of the overview and timeline tabs (OverviewTools). Item 1 adds 按月 between 按日 and 全部.
  PV.tools = function () {
    var st = PV.state, mode = PV.mode(), after = PV.after();
    var opts = after ? [["day", "按日"], ["month", "按月"], ["all", "全部"]] : [["day", "按日"], ["all", "全部"]];
    var seg = '<div class="dss-seg" role="group" aria-label="按日"' + PV.m(1) + ">" + opts.map(function (o) {
      var on = mode === o[0];
      return '<button type="button" data-pv="mode" data-v="' + o[0] + '" class="' + (on ? "on" : "") + '" aria-pressed="' + on + '">' + o[1] + "</button>";
    }).join("") + "</div>";
    var nav;
    if (mode === "day") {
      nav = '<div class="dss-date-nav"><button type="button" class="dss-tool-btn" aria-label="前一天" title="前一天">‹</button><span class="dss-date-label">2026-10-21 周三<span class="dss-today">今天</span></span>' +
        '<button type="button" class="dss-tool-btn" disabled aria-label="后一天" title="后一天">›</button></div>';
    } else if (mode === "month") {
      var months = PV.data.months, i = months.indexOf(st.month), cur = st.month === months[months.length - 1];
      nav = '<div class="dss-date-nav"' + PV.m(1) + '><button type="button" class="dss-tool-btn" data-pv="month" data-v="-1"' + (i <= 0 ? " disabled" : "") + ' aria-label="上个月" title="上个月">‹</button>' +
        '<span class="dss-date-label">' + st.month.slice(0, 4) + "年" + Number(st.month.slice(5)) + "月" + (cur ? '<span class="dss-today">本月</span>' : "") + "</span>" +
        '<button type="button" class="dss-tool-btn" data-pv="month" data-v="1"' + (cur ? " disabled" : "") + ' aria-label="下个月" title="下个月">›</button></div>';
    } else nav = '<span class="dss-range-label">全部历史 · 2026-08-14 起</span>';
    var filter = '<div class="dss-popover-wrap"><button type="button" class="dss-tool-btn dss-filter-btn">' + PV.icon.filter + "<span>筛选项目</span></button></div>";
    return '<div class="dss-tools">' + seg + nav + filter + "</div>";
  };
})();
