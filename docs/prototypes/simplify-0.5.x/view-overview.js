// 项目总览: OverviewKpis / OverviewStrip / ProjectTable / ProjectSessions from src/client-overview.cjs, before vs after.
(function () {
  var D = PV.data, m = PV.m, k = PV.k, esc = PV.esc;
  var LOW_HIT = 85;
  PV.views = PV.views || {};
  PV.extras = PV.extras || {};
  PV.clock = function (slot) { var mm = slot * 30; return PV.pad(Math.floor(mm / 60)) + ":" + PV.pad(mm % 60); };
  PV.clockMin = function (mm) { return PV.pad(Math.floor(mm / 60)) + ":" + PV.pad(mm % 60); };
  PV.withVer = function (v, fn) { var old = PV.state.ver; PV.state.ver = v; try { return fn(); } finally { PV.state.ver = old; } };
  function sumBy(list, f) { return list.reduce(function (a, p) { return a + f(p); }, 0); }
  function totalsOf(L, extra) {
    var input = sumBy(L, function (p) { return p.input; }), output = sumBy(L, function (p) { return p.output; });
    var cache = sumBy(L, function (p) { return p.input * p.hit / 100; });
    return Object.assign({ cost: sumBy(L, function (p) { return p.cost; }), tokens: input + output, input: input, output: output, cache: cache, unc: input - cache,
      hit: cache / input * 100, main: sumBy(L, function (p) { return p.main; }), sub: sumBy(L, function (p) { return p.sub; }), llm: sumBy(L, function (p) { return p.llmMs; }) }, extra);
  }
  function dayTotals() {
    return totalsOf(D.projects, { tool: sumBy(D.projects, function (p) { return p.toolMs; }), turns: sumBy(D.projects, function (p) { return p.turns; }),
      steps: sumBy(D.projects, function (p) { return p.steps; }), ttft: 2200, tps: 59, pending: D.dayPending });
  }
  function allTotals() { return totalsOf(D.allProjects, { tool: 46 * 3600e3 + 12 * 60e3, turns: 1214, steps: 12870, ttft: 2300, tps: 58, pending: D.allPending }); }
  function kpis(day) {
    var after = PV.after(), t = day ? dayTotals() : allTotals();
    var sub = [];
    if (day) sub.push('<span class="dss-kpi-delta">较 ' + D.prevDate + " ↑" + D.dayDelta + "%</span>");
    else {
      var days = after ? D.range.tokenDays : D.range.anyDays;
      sub.push("<span" + m(13) + ">" + days + " 个活跃日</span>");
      sub.push("<span>日均 " + PV.costPartial(t.cost / days, true) + "</span>");
    }
    sub.push('<button type="button" class="dss-pending-chip" data-pv="drawer">另有 ' + PV.tok(t.pending) + " Token 待计价</button>");
    var cost = '<div class="dss-kpi cost"><div class="dss-kpi-k">预估费用' + PV.info("费用说明", "按公开模型价格与固定汇率换算，仅供估算，不等同 Provider 账单") + "</div>" +
      '<div class="dss-kpi-v dss-cost"' + (after ? "" : m(9)) + ">" + PV.costPartial(t.cost, true) + '</div><div class="dss-kpi-s">' + sub.join("") + "</div></div>";
    var tok = '<div class="dss-kpi"><div class="dss-kpi-k">Token</div><div class="dss-kpi-v"' + k("K1") + ">" + PV.tok(t.tokens) + "</div>" +
      '<div class="dss-tokbar" role="img"><i class="cache" style="flex-grow:' + t.cache + '"></i><i class="unc" style="flex-grow:' + t.unc + '"></i><i class="out" style="flex-grow:' + t.output + '"></i></div>' +
      '<div class="dss-tok-legend"><span><i class="dot cache"></i>命中 ' + Math.round(t.hit) + '%</span><span><i class="dot unc"></i>未命中</span><span><i class="dot out"></i>输出 ' + PV.tok(t.output) + "</span></div></div>";
    var sess = '<div class="dss-kpi"><div class="dss-kpi-k">会话</div><div class="dss-kpi-v">' + PV.n(t.main) + "</div>" +
      (t.sub ? '<div class="dss-kpi-s"><span>另有 ' + t.sub + " 个子对话</span></div>" : "") + "</div>";
    var llm = '<div class="dss-kpi"><div class="dss-kpi-k">LLM 时长</div><div class="dss-kpi-v">' + PV.dur(t.llm) + '</div><div class="dss-kpi-s"><span>工具 ' + PV.dur(t.tool) + "</span></div></div>";
    return '<section class="dss-kpis" aria-label="项目总览">' + cost + tok + sess + llm + "</section>";
  }
  function strip(day) {
    var t = day ? dayTotals() : allTotals();
    if (!PV.after()) {
      var parts = ["<span>轮 / 步<b>" + PV.n(t.turns) + " / " + PV.n(t.steps) + "</b></span>", "<span>首 token 均值<b>" + PV.dur(t.ttft) + "</b></span>", "<span>输出速度<b>" + t.tps + " tok/s</b></span>"];
      parts.push(day ? "<span" + m(4) + ">活跃时段<b>" + PV.clock(D.dayFirst) + "–" + PV.clock(D.dayLast) + "</b></span>" : "<span" + m(7) + ">活跃日<b>" + D.range.anyDays + "</b></span>");
      return '<div class="dss-strip"' + m("7,20") + ">" + parts.join("") + "</div>";
    }
    return '<div class="dss-strip"><span' + m("4,20") + ">开发时长<b>" + PV.dur(day ? D.dayDev : D.range.total) + "</b></span>" +
      PV.ghost(7, day ? "轮 / 步 · 首 token · 输出速度（只留在项目展开头部）" : "轮 / 步 · 首 token · 输出速度 · 活跃日（活跃日已在费用卡）") + "</div>";
  }
  function counts(p) { return p.sub ? p.main + "+" + p.sub : String(p.main); }
  PV.views.overview = function () {
    var day = PV.state.mode === "day";
    return PV.tools() + kpis(day) + strip(day) + table(day);
  };
  function table(day) {
    var after = PV.after(), st = PV.state;
    var rows = day ? D.projects.slice() : D.allProjects.map(function (a) { var p = D.projects.filter(function (x) { return x.id === a.id; })[0]; return Object.assign({}, p, a); });
    rows.sort(function (a, b) { return b.cost - a.cost; });
    var total = sumBy(rows, function (p) { return p.cost; });
    var lastLabel = day ? (after ? "开发时长" : "活跃时段") : "最近活跃";
    var cols = [["c-proj", "项目"], ["", "会话"], ["", "Token"]];
    if (!after) cols.push(["", "缓存命中", m(3)]);
    cols.push(["", "LLM"], ["c-cost", "预估费用"], ["c-last", lastLabel, day ? m(4) : ""]);
    var th = cols.map(function (c) {
      var on = c[1] === "预估费用";
      return '<th scope="col" class="' + c[0] + '"' + (c[2] || "") + '><button type="button" class="dss-sort-btn' + (on ? " on" : "") + '">' + c[1] + (on ? '<span class="dss-sort-arr">↓</span>' : "") + "</button></th>";
    }).join("") + '<th class="c-meta" aria-hidden="true"></th>';
    var head = '<div class="dss-proj-head"><h3>项目</h3><span class="dss-muted">' + rows.length + "</span>" +
      PV.ghost(3, "缓存命中列（移到展开详情，低于 " + LOW_HIT + "% 时在 Token 旁标出）") +
      '<div class="dss-sort-narrow"><label>排序</label><select><option>预估费用</option></select><button type="button" class="dss-tool-btn">降序</button></div></div>';
    var body = rows.map(function (p, i) {
      var open = day && st.openProject === p.id, tokens = p.input + p.output, share = total ? p.cost / total * 100 : 0;
      var low = p.hit < LOW_HIT;
      var tokCell = after
        ? '<td><span title="输入 ' + PV.tok(p.input) + " · 输出 " + PV.tok(p.output) + '">' + PV.tok(tokens) + "</span>" + (low ? '<span class="pv-flag"' + m(3) + ">命中 " + Math.round(p.hit) + "%</span>" : "") +
          (i === 0 ? PV.ghost(2, "输入 · 输出 副行（改为悬停提示）", true) : "") + "</td>"
        : "<td><div>" + PV.tok(tokens) + '</div><div class="dss-cell-sub"' + (i === 0 ? m(2) : "") + ">输入 " + PV.tok(p.input) + " · 输出 " + PV.tok(p.output) + "</div></td>";
      var chip = p.pending ? '<button type="button" class="dss-pending-chip sm" data-pv="drawer">待计价 ' + PV.tok(p.pending) + "</button>" : "";
      var amt = p.pending && !p.cost ? (after ? PV.ghost(8, "待计价") : '<span class="dss-cost-amt">待计价</span>') : '<span class="dss-cost-amt">' + PV.cny(p.cost) + "</span>";
      var costCell = '<td class="c-cost"><div class="dss-cost-line"' + (p.pending && !p.cost ? m(8) : "") + ">" + chip + amt + "</div>" +
        '<div class="dss-share"><span class="dss-share-bar"><i style="width:' + share + '%"></i></span><span class="dss-share-pct">' + PV.share(share) + "</span></div></td>";
      // In "全部" mode Object.assign above replaced p.last (slot index) with the lifetime "MM-DD HH:MM" string.
      var last = day ? (after ? PV.dur(p.dev) : PV.clock(p.first) + "–" + PV.clock(p.last + 1)) : "2026-" + p.last;
      var llmTxt = PV.dur(p.llmMs), llmChanged = llmTxt !== PV.dur(p.llmMs, after ? "before" : "after");
      var meta = "会话 " + counts(p) + " · Token " + PV.tok(tokens) + (after ? (low ? " · 命中 " + Math.round(p.hit) + "%" : "") : " · 缓存命中 " + PV.pct(p.hit)) +
        " · LLM " + llmTxt + " · " + lastLabel + " " + last;
      return '<tr class="dss-prow' + (open ? " open" : "") + '" data-pv="project" data-v="' + p.id + '" aria-expanded="' + open + '">' +
        '<td class="c-proj"><div class="dss-proj"><button type="button" class="dss-chev" aria-expanded="' + open + '">' + PV.icon.chevron14 + "</button>" +
        '<i class="dss-pdot" data-color="' + p.color + '"></i><span class="dss-ptxt"><span class="dss-pname">' + esc(p.name) + '</span><span class="dss-ppath">' + esc(p.path) + "</span></span></div></td>" +
        "<td>" + counts(p) + "</td>" + tokCell + (after ? "" : "<td>" + PV.pct(p.hit) + "</td>") +
        "<td" + (llmChanged && i < 3 ? m(6) : "") + ">" + llmTxt + "</td>" + costCell + '<td class="c-last">' + last + '</td><td class="c-meta"><span>' + meta + "</span></td></tr>" +
        (open ? detail(p) : "");
    }).join("");
    return '<section class="dss-projects">' + head + '<table class="dss-ptable"><thead><tr>' + th + "</tr></thead><tbody>" + body + "</tbody></table></section>";
  }
  function detail(p) {
    var after = PV.after();
    var parts = ["<span>轮 / 步 <b>" + p.turns + " / " + p.steps + "</b></span>", "<span>工具 <b>" + PV.dur(p.toolMs) + "</b></span>",
      "<span>首 token <b>" + PV.dur(p.ttft) + "</b></span>", "<span>tok/s <b>" + p.tps + "</b></span>"];
    if (after) parts.unshift("<span" + m(3) + ">缓存命中 <b>" + PV.pct(p.hit) + "</b></span>");
    if (after && p.models.length === 1) parts.push("<span" + m(5) + ">模型 <b>" + esc(p.models[0]) + "</b></span>");
    return '<tr class="dss-pdetail"><td colspan="' + (after ? 7 : 8) + '"><div class="dss-pdetail-meta"' + m(7) + ">" + parts.join("") + "</div>" + sessions(p) + "</td></tr>";
  }
  function costText(s) { return s.pending && !s.cost ? "待计价" : PV.cny(s.cost); }
  function tags(s) { return s.subagent ? '<span class="dss-tag">子对话</span>' : ""; }
  function stamp(s) { return PV.clockMin(Math.min(s.end, 23 * 60 + 59)); }
  function rowBefore(s, i) {
    var tok = PV.tok(s.input) + " / " + PV.tok(s.output);
    var meta = stamp(s) + " · " + s.turns + "/" + s.steps + " · LLM " + PV.dur(s.llmMs) + " · 工具 " + PV.dur(s.toolMs) + " · 命中 " + PV.pct(s.hit) + " · 入/出 " + tok + " · " + s.model;
    return '<div class="dss-sess' + (s.subagent ? " sub" : "") + '"><span class="ti dss-sess-title" title="' + esc(s.title) + '">' + esc(s.title) + tags(s) + "</span>" +
      '<span class="st dss-sess-time">' + stamp(s) + '</span><span class="st dss-sess-turns">' + s.turns + " · " + s.steps + "</span>" +
      '<span class="st dss-sess-llm"' + (i === 0 ? m(6) : "") + ">" + PV.dur(s.llmMs) + " / " + PV.dur(s.toolMs) + '</span><span class="st dss-sess-hit">' + PV.pct(s.hit) + "</span>" +
      '<span class="st dss-sess-token">' + tok + '</span><span class="st dss-sess-model">' + esc(s.model) + "</span>" +
      '<span class="st dss-cost dss-sess-cost">' + costText(s) + '</span><span class="dss-sess-meta">' + esc(meta) + "</span></div>";
  }
  function rowAfter(s, multi, i) {
    var tip = "轮 · 步 " + s.turns + " · " + s.steps + "\nLLM " + PV.dur(s.llmMs) + " · 工具 " + PV.dur(s.toolMs) + "\n命中 " + PV.pct(s.hit) +
      "\n输入 " + PV.tok(s.input) + " · 输出 " + PV.tok(s.output) + (multi ? "" : "\n模型 " + s.model);
    var meta = stamp(s) + " · " + PV.dur(s.dev) + " · " + PV.tok(s.input + s.output) + (multi ? " · " + s.model : "");
    return '<div class="dss-sess pv-lite' + (multi ? " has-model" : "") + (s.subagent ? " sub" : "") + '" title="' + esc(tip) + '">' +
      '<span class="ti dss-sess-title">' + esc(s.title) + tags(s) + "</span>" +
      '<span class="st dss-sess-time">' + stamp(s) + '</span><span class="st pv-sess-dur"' + (i === 0 ? m(6) : "") + ">" + PV.dur(s.dev) + "</span>" +
      '<span class="st dss-sess-token">' + PV.tok(s.input + s.output) + "</span>" + (multi ? '<span class="st dss-sess-model">' + esc(s.model) + "</span>" : "") +
      '<span class="st dss-cost dss-sess-cost">' + costText(s) + '</span><span class="dss-sess-meta">' + esc(meta) + "</span></div>";
  }
  function sessions(p) {
    var after = PV.after(), multi = p.models.length > 1;
    var list = p.sessions.slice().sort(function (a, b) { return b.end - a.end; }).concat(p.subs || []);
    var head = after
      ? '<div class="dss-sess dss-sess-h pv-lite' + (multi ? " has-model" : "") + '"' + m(5) + '><span>会话</span><span class="dss-sess-time">时间</span>' +
        '<span class="pv-sess-dur" title="开发时长，与时间线一致">时长</span><span class="dss-sess-token">Token</span>' + (multi ? '<span class="dss-sess-model">模型</span>' : "") + '<span class="dss-sess-cost">费用</span></div>'
      : '<div class="dss-sess dss-sess-h"' + m(5) + '><span>会话</span><span class="dss-sess-time">时间</span><span class="dss-sess-turns">轮 · 步</span><span class="dss-sess-llm">LLM / 工具</span>' +
        '<span class="dss-sess-hit">命中</span><span class="dss-sess-token">Token 入 / 出</span><span class="dss-sess-model">模型</span><span class="dss-sess-cost">费用</span></div>';
    var rows = [], grouped = false;
    list.forEach(function (s, i) {
      if (s.subagent && !grouped) { grouped = true; rows.push('<div class="dss-group">子对话 (' + p.subs.length + ")</div>"); }
      rows.push(after ? rowAfter(s, multi, i) : rowBefore(s, i));
    });
    return '<div class="dss-sessions">' + head + rows.join("") + "</div>";
  }
  // Narrow English header used by the item-21 comparison.
  function miniHead(labels) {
    var tabs = labels.map(function (l, i) { return '<button type="button" role="tab" class="' + (i === 0 ? "on" : "") + '">' + l + "</button>"; }).join("");
    return '<div class="dss-panel pv-mini-panel" style="width:320px"><div class="dss-head"><h2>DSH Usage</h2><div class="dss-tabs" role="tablist"' + m(21) + ">" + tabs + "</div>" +
      '<div class="dss-head-actions"><span class="dss-data-status exact"><i class="dss-status-dot"></i><span class="dss-status-text">Synced · 18:42</span></span>' +
      '<div class="dss-act-group"><button type="button" class="dss-icon-btn">' + PV.icon.refresh + '</button><button type="button" class="dss-icon-btn">' + PV.icon.gear + "</button></div>" +
      '<button type="button" class="dss-close">' + PV.icon.close + "</button></div></div></div>";
  }
  PV.extras.overview = function () {
    var mobile = D.projects.filter(function (p) { return p.id === "mobile-app"; })[0];
    var multi = PV.withVer("after", function () {
      return '<div class="pv-side is-after"><table class="dss-ptable"><tbody><tr class="dss-pdetail"><td colspan="7">' + sessions(mobile) + "</td></tr></tbody></table></div>";
    });
    var before = PV.withVer("before", function () { return '<div class="pv-side is-before">' + miniHead(["Overview", "Timeline", "Usage Trends", "Account Balance"]) + "</div>"; });
    var afterHead = PV.withVer("after", function () { return '<div class="pv-side is-after">' + miniHead(["Overview", "Timeline", "Trends", "Balance"]) + "</div>"; });
    return '<div class="pv-extra"><h4><span class="pv-num">5</span> 补充：项目用到多个模型时才显示模型列</h4>' +
      "<p>mobile-app 当天用了 deepseek-v4-flash 和 MiniMax-M3，会话行多出一列模型。单模型项目把模型名放进展开头部（见上方 api-service）。</p>" + multi + "</div>" +
      '<div class="pv-extra"><h4><span class="pv-num">21</span> 补充：320px 宽的英文标签页</h4>' +
      "<p>中文标签不变。英文第三、四个标签缩短为 Trends / Balance，320px 下不再被截成 “Accour”。</p>" +
      '<div class="pv-pair"><div><div class="pv-pair-k is-before">改前</div>' + before + '</div><div><div class="pv-pair-k is-after">改后</div>' + afterHead + "</div></div></div>";
  };
})();
