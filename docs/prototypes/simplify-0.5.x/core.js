// Shared state, formatters and markup helpers for the prototype. Formatters mirror src/client-format.cjs;
// fmtDuration switches to the proposed rule (item 6) in the "after" version.
(function () {
  var PV = window.PV = {};
  PV.state = {
    view: "overview", mode: "day", ver: "after", annos: true, width: "desktop", drawer: false,
    refreshing: false, syncAt: "18:42", openProject: "api-service", lanesBefore: { "api-service": true }, lanesAfter: {}
  };
  PV.after = function () { return PV.state.ver === "after"; };
  PV.esc = function (s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; });
  };
  // Annotation attributes. n may be "5" or "5,6"; badge forces a separate badge even if the number already has one.
  PV.m = function (n, badge) { return ' data-pm="' + n + '"' + (badge ? ' data-pb="1"' : ""); };
  PV.k = function (n) { return ' data-pk="' + n + '"'; };
  // Removed content, shown only in the annotated "after" version.
  PV.ghost = function (n, text, block) {
    if (!PV.after()) return "";
    return '<span class="pv-ghost' + (block ? " is-block" : "") + '" data-pm="' + n + '" title="改后删除">' + PV.esc(text) + "</span>";
  };
  PV.tip = function (text, tip, attrs) {
    return '<span class="pv-tip" tabindex="0" data-tip="' + PV.esc(tip) + '"' + (attrs || "") + ">" + text + "</span>";
  };
  var pad = PV.pad = function (n) { return String(n).padStart(2, "0"); };
  PV.MIN = 60000;
  PV.dur = function (ms, ver) {
    var after = (ver || PV.state.ver) === "after";
    if (ms == null || !isFinite(ms) || ms <= 0) return "—";
    var s = ms / 1000;
    if (s < 60) return after ? Math.round(s) + "s" : Math.round(s * 10) / 10 + "s";
    var whole = Math.round(s), h = Math.floor(whole / 3600), m = Math.floor((whole % 3600) / 60), sec = whole % 60;
    if (h > 0) return h + "h" + m + "m";
    if (after && m >= 10) return m + "m";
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
  PV.pct = function (p) { return p == null ? "—" : Number(p.toFixed(1)) + "%"; };
  PV.share = function (p) { return p <= 0 ? "0%" : p < 0.1 ? "<0.1%" : p.toFixed(1) + "%"; };
  PV.n = function (n) { return Number(n).toLocaleString("en-US"); };
  PV.STAR_TIP = "部分用量还没有价格，没算进这个金额";
  // Partial cost "*" (item 9): before = bare star; after = removed where a pending chip sits next to it, otherwise a tooltip.
  PV.star = function (hasChip) {
    if (!PV.after()) return "*";
    if (hasChip) return PV.ghost(9, "*");
    return PV.tip("*", PV.STAR_TIP, PV.m(9));
  };
  PV.costPartial = function (v, hasChip) { return PV.cny(v) + PV.star(hasChip); };
  function svg(body, vb, sw) {
    return '<svg width="16" height="16" viewBox="' + (vb || "0 0 16 16") + '" fill="none" stroke="currentColor" stroke-width="' + (sw || "1.6") +
      '" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + body + "</svg>";
  }
  PV.icon = {
    refresh: svg('<path d="M13.2 7.2a5.2 5.2 0 1 1-1.6-3.4"/><path d="M13.2 2.6v3.4h-3.4"/>'),
    download: svg('<path d="M8 2.6v6.8"/><path d="M5.2 6.8 8 9.6l2.8-2.8"/><path d="M3 11.6v1.2h10v-1.2"/>'),
    chevron: svg('<path d="m4.6 6 3.4 3.4L11.4 6"/>').replace('width="16" height="16"', 'width="12" height="12"'),
    chevron14: svg('<path d="m4.6 6 3.4 3.4L11.4 6"/>').replace('width="16" height="16"', 'width="14" height="14"'),
    gear: svg('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>', "0 0 24 24", "2"),
    filter: svg('<path d="M2.5 3.2h11L9.4 7.7v5.1L6.6 11.6V7.7z"/>').replace('width="16" height="16"', 'width="14" height="14"'),
    info: svg('<circle cx="8" cy="8" r="5.7"/><path d="M8 7.2v3.3"/><path d="M8 4.9h.01"/>').replace('width="16" height="16"', 'width="12" height="12"'),
    bell: svg('<path d="M8 2.2a4 4 0 0 0-4 4v2.3L2.8 10.6h10.4L12 8.5V6.2a4 4 0 0 0-4-4z"/><path d="M6.4 12.2a1.7 1.7 0 0 0 3.2 0"/>').replace('width="16" height="16"', 'width="15" height="15"'),
    close: svg('<path d="M4 4l8 8"/><path d="M12 4l-8 8"/>')
  };
  var tipSeq = 0;
  // Same markup as InfoTip in src/client-overview.cjs; the plugin CSS shows .dss-info-tip on hover/focus.
  PV.info = function (label, text, attrs) {
    var id = "pv-tip-" + (++tipSeq);
    return '<span class="dss-info-wrap"' + (attrs || "") + '><button type="button" class="dss-info" aria-label="' + PV.esc(label) + '" aria-describedby="' + id + '">' +
      PV.icon.info + '</button><span class="dss-info-tip" role="tooltip" id="' + id + '">' + text + "</span></span>";
  };
  PV.TABS = [["overview", "项目总览"], ["timeline", "开发时间线"], ["trends", "用量趋势"], ["balance", "账户余额"]];
  // Panel header: same structure as StatsPanel in src/client.cjs (title, tablist, status, refresh / export / gear, close).
  PV.header = function () {
    var st = PV.state, after = PV.after();
    var tab = st.view === "pricing" ? "overview" : st.view;
    var title = after
      ? '<h2 id="dss-title"><span id="dss-title-text"' + PV.m(23) + ">DSH 用量</span></h2>"
      : '<h2 id="dss-title"><a class="dss-title-link" href="#" title="DSH 用量 项目仓库 · GitHub（在新窗口打开）"' + PV.m(23) + '><span id="dss-title-text">DSH 用量</span></a></h2>';
    var tabs = PV.TABS.map(function (pair) {
      return '<button type="button" role="tab" data-pv="tab" data-v="' + pair[0] + '" aria-selected="' + (tab === pair[0]) + '" class="' + (tab === pair[0] ? "on" : "") + '">' + pair[1] + "</button>";
    }).join("");
    var refreshing = st.refreshing;
    var status;
    // Before: every refresh shows 正在刷新. After: only a manual refresh does; background refresh just spins the icon.
    if (refreshing && (!after || refreshing === "manual")) status = '<span class="dss-data-status refreshing"' + PV.m(1) + '><i class="dss-status-dot"></i><span class="dss-status-text">正在刷新</span></span>';
    else {
      var stamp = after ? st.syncAt : "2026-10-21 " + st.syncAt;
      var src = tab === "balance" ? "官方账户接口" : "宿主统计";
      status = '<span class="dss-data-status exact" title="' + src + " · 已同步 · " + stamp + '"' + PV.m(1) + '><i class="dss-status-dot"></i><span class="dss-status-text">已同步 · ' + stamp + "</span></span>";
    }
    var refreshBtn = '<button type="button" class="dss-icon-btn' + (after && refreshing ? " pv-spin" : "") + '" data-pv="refresh" aria-label="刷新" title="刷新"' +
      (!after && refreshing ? " disabled" : "") + (refreshing ? PV.m(1, true) : "") + ">" + PV.icon.refresh + "</button>";
    var exportBtn = tab === "balance" ? "" : '<div class="dss-menu-wrap"><button type="button" class="dss-export-btn" aria-haspopup="menu"><span class="dss-export-label">导出</span>' +
      PV.icon.chevron.replace("<svg", '<svg class="dss-export-caret"') + "</button></div>";
    var gear = '<button type="button" class="dss-icon-btn" data-pv="drawer" aria-label="计价设置" title="计价设置" aria-expanded="' + st.drawer + '">' + PV.icon.gear + "</button>";
    return '<div class="dss-head">' + title + '<div class="dss-tabs" role="tablist" aria-label="DSH 用量">' + tabs + "</div>" +
      '<div class="dss-head-actions">' + status + '<div class="dss-act-group">' + refreshBtn + exportBtn + gear + "</div>" +
      '<button type="button" class="dss-close" aria-label="关闭" title="关闭">' + PV.icon.close + "</button></div></div>";
  };
  // Day / all toggle, date stepper and project filter (OverviewTools).
  PV.tools = function (opts) {
    var st = PV.state, day = st.mode === "day";
    var seg = '<div class="dss-seg" role="group" aria-label="按日">' +
      '<button type="button" data-pv="mode" data-v="day" class="' + (day ? "on" : "") + '" aria-pressed="' + day + '">按日</button>' +
      '<button type="button" data-pv="mode" data-v="all" class="' + (day ? "" : "on") + '" aria-pressed="' + !day + '">全部</button></div>';
    var nav = day
      ? '<div class="dss-date-nav"><button type="button" class="dss-tool-btn" aria-label="前一天">‹</button><span class="dss-date-label">2026-10-21 周三<span class="dss-today">今天</span></span>' +
        '<button type="button" class="dss-tool-btn" disabled aria-label="后一天">›</button></div>'
      : '<span class="dss-range-label">全部历史 · 2026-08-14 起</span>';
    var filter = opts && opts.noFilter ? "" : '<div class="dss-popover-wrap"><button type="button" class="dss-tool-btn dss-filter-btn">' + PV.icon.filter + "<span>筛选项目</span></button></div>";
    return '<div class="dss-tools">' + seg + nav + filter + "</div>";
  };
})();
