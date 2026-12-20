// 项目总览: OverviewKpis / OverviewStrip / ProjectTable as shipped in 0.5.4, plus items 1 (按月) and 3 (缓存省下的钱).
(function () {
  var D = PV.data, m = PV.m, esc = PV.esc;
  var LOW_HIT = 85;
  PV.views = PV.views || {};
  PV.extras = PV.extras || {};
  PV.clock = function (slot) { var mm = slot * 30; return PV.pad(Math.floor(mm / 60)) + ":" + PV.pad(mm % 60); };
  PV.clockMin = function (mm) { return PV.pad(Math.floor(mm / 60)) + ":" + PV.pad(mm % 60); };
  function sumBy(list, f) { return list.reduce(function (a, p) { return a + f(p); }, 0); }
  function allRows() {
    return D.allProjects.map(function (a) { var p = D.projects.filter(function (x) { return x.id === a.id; })[0]; return Object.assign({}, p, a); });
  }
  // Totals for the three modes. Month numbers come from PV.month (data-insights.js).
  PV.overviewTotals = function (mode) {
    var list = mode === "day" ? D.projects : mode === "month" ? PV.month(PV.state.month).projects : allRows();
    var input = sumBy(list, function (p) { return p.input; }), output = sumBy(list, function (p) { return p.output; });
    var cache = sumBy(list, function (p) { return p.input * p.hit / 100; });
    var t = { list: list, cost: sumBy(list, function (p) { return p.cost; }), tokens: input + output, input: input, output: output, cache: cache, unc: input - cache,
      hit: cache / input * 100, main: sumBy(list, function (p) { return p.main; }), sub: sumBy(list, function (p) { return p.sub; }), llm: sumBy(list, function (p) { return p.llmMs; }),
      saved: PV.savedOf(list), savedCache: PV.cacheOf(list) };
    if (mode === "day") return Object.assign(t, { tool: sumBy(D.projects, function (p) { return p.toolMs; }), pending: D.dayPending });
    if (mode === "month") { var M = PV.month(PV.state.month); return Object.assign(t, { tool: M.tool, pending: M.pending, active: M.active, month: M }); }
    return Object.assign(t, { tool: 46 * 3600e3 + 12 * 60e3, pending: D.allPending, active: D.range.tokenDays });
  };
  // Item 3: "省 ¥X" next to the hit rate. The tooltip states the basis; amounts follow fmtCost (no thousands separator in 0.5.4).
  PV.savedTip = function (t, scope) {
    return "命中缓存的 " + PV.tok(t.savedCache) + " 输入 Token，按未命中价计要多付 " + PV.cny(t.saved) + "。按用量发生时的价格估算" +
      (t.pending ? "，待计价的用量不算在内" : "") + "。" + (scope || "");
  };
  PV.tokenCard = function (t, extra) {
    var hitText = "命中 " + Math.round(t.hit) + "%";
    var saved = PV.after() && t.saved > 0 ? PV.tip("省 " + PV.cny(t.saved), PV.savedTip(t), m(3), "pv-saved") : "";
    return '<div class="dss-kpi"><div class="dss-kpi-k">Token</div><div class="dss-kpi-v">' + PV.tok(t.tokens) + "</div>" +
      '<div class="dss-tokbar" role="img"><i class="cache" style="flex-grow:' + t.cache + '"></i><i class="unc" style="flex-grow:' + t.unc + '"></i><i class="out" style="flex-grow:' + t.output + '"></i></div>' +
      '<div class="dss-tok-legend"><span><i class="dot cache"></i>' + hitText + saved + '</span><span><i class="dot unc"></i>未命中</span><span><i class="dot out"></i>输出 ' + PV.tok(t.output) + "</span></div>" + (extra || "") + "</div>";
  };
  function pendingChip(tokens) {
    return '<button type="button" class="dss-pending-chip">另有 ' + PV.tok(tokens) + " Token 待计价</button>";
  }
  function kpis(mode) {
    var t = PV.overviewTotals(mode), sub = [];
    if (mode === "day") sub.push('<span class="dss-kpi-delta">较 ' + D.prevDate + " ↑" + D.dayDelta + "%</span>");
    else if (mode === "month") {
      var M = t.month;
      if (M.prev) sub.push('<span class="dss-kpi-delta" title="' + M.compare + '"' + m(1) + ">" + M.prevLabel + " " + PV.delta(M.cost / M.prev.cost - 1) + "</span>");
      sub.push("<span>" + M.active + " 个活跃日</span>", "<span>日均 " + PV.cny(M.cost / M.active) + "</span>");
    } else sub.push("<span>" + t.active + " 个活跃日</span>", "<span>日均 " + PV.cny(t.cost / t.active) + "</span>");
    if (t.pending) sub.push(pendingChip(t.pending));
    var cost = '<div class="dss-kpi cost"><div class="dss-kpi-k">预估费用' + PV.info("费用说明", "按公开模型价格与固定汇率换算，仅供估算，不等同 Provider 账单") + "</div>" +
      '<div class="dss-kpi-v dss-cost"' + (mode === "month" ? m(1) : "") + ">" + PV.cny(t.cost) + '</div><div class="dss-kpi-s">' + sub.join("") + "</div></div>";
    var sess = '<div class="dss-kpi"><div class="dss-kpi-k">会话</div><div class="dss-kpi-v">' + PV.n(t.main) + "</div>" +
      (t.sub ? '<div class="dss-kpi-s"><span>另有 ' + t.sub + " 个子对话</span></div>" : "") + "</div>";
    var llm = '<div class="dss-kpi"><div class="dss-kpi-k">LLM 时长</div><div class="dss-kpi-v">' + PV.dur(t.llm) + '</div><div class="dss-kpi-s"><span>工具 ' + PV.dur(t.tool) + "</span></div></div>";
    return '<section class="dss-kpis" aria-label="项目总览">' + cost + PV.tokenCard(t) + sess + llm + "</section>";
  }
  function strip(mode) {
    var dev = mode === "day" ? D.dayDev : mode === "month" ? PV.month(PV.state.month).dev : D.range.total;
    return '<div class="dss-strip"><span>开发时长<b>' + PV.dur(dev) + "</b></span></div>";
  }
  function counts(p) { return p.sub ? p.main + "+" + p.sub : String(p.main); }
  PV.views.overview = function () {
    var mode = PV.mode();
    return PV.tools() + kpis(mode) + strip(mode) + table(mode);
  };
  function table(mode) {
    var st = PV.state, day = mode === "day";
    var rows = PV.overviewTotals(mode).list.slice();
    rows.sort(function (a, b) { return b.cost - a.cost; });
    var total = sumBy(rows, function (p) { return p.cost; });
    var lastLabel = day ? "开发时长" : "最近活跃";
    var cols = [["c-proj", "项目"], ["", "会话"], ["", "Token"], ["", "LLM"], ["c-cost", "预估费用"], ["c-last", lastLabel]];
    var th = cols.map(function (c) {
      var on = c[1] === "预估费用";
      return '<th scope="col" class="' + c[0] + '"><button type="button" class="dss-sort-btn' + (on ? " on" : "") + '">' + c[1] + (on ? '<span class="dss-sort-arr">↓</span>' : "") + "</button></th>";
    }).join("") + '<th class="c-meta" aria-hidden="true"></th>';
    var head = '<div class="dss-proj-head"><h3>项目</h3><span class="dss-muted">' + rows.length + "</span>" +
      '<div class="dss-sort-narrow"><label>排序</label><select><option>预估费用</option></select><button type="button" class="dss-tool-btn">降序 ↓</button></div></div>';
    var body = rows.map(function (p) {
      var open = day && st.openProject === p.id, tokens = p.input + p.output, share = total ? p.cost / total * 100 : 0;
      var low = p.hit < LOW_HIT;
      var tokCell = '<td><span title="输入 ' + PV.tok(p.input) + " · 输出 " + PV.tok(p.output) + '">' + PV.tok(tokens) + "</span>" + (low ? '<span class="dss-hit-flag">命中 ' + Math.round(p.hit) + "%</span>" : "") + "</td>";
      var chip = p.pending ? '<button type="button" class="dss-pending-chip sm">待计价 ' + PV.tok(p.pending) + "</button>" : "";
      var amt = p.pending && !p.cost ? "" : '<span class="dss-cost-amt">' + PV.cny(p.cost) + "</span>";
      var costCell = '<td class="c-cost"><div class="dss-cost-line">' + chip + amt + "</div>" +
        '<div class="dss-share"><span class="dss-share-bar"><i style="width:' + share + '%"></i></span><span class="dss-share-pct">' + PV.share(share) + "</span></div></td>";
      var last = day ? PV.dur(p.dev) : "2026-" + p.last;
      var meta = "会话 " + counts(p) + " · Token " + PV.tok(tokens) + (low ? " · 命中 " + Math.round(p.hit) + "%" : "") + " · LLM " + PV.dur(p.llmMs) + " · " + lastLabel + " " + last;
      return '<tr class="dss-prow' + (open ? " open" : "") + '" data-pv="project" data-v="' + p.id + '" aria-expanded="' + open + '">' +
        '<td class="c-proj"><div class="dss-proj"><button type="button" class="dss-chev" aria-expanded="' + open + '">' + PV.icon.chevron14 + "</button>" +
        '<i class="dss-pdot" data-color="' + p.color + '"></i><span class="dss-ptxt"><span class="dss-pname">' + esc(p.name) + '</span><span class="dss-ppath">' + esc(p.path) + "</span></span></div></td>" +
        "<td>" + counts(p) + "</td>" + tokCell + "<td>" + PV.dur(p.llmMs) + "</td>" + costCell + '<td class="c-last">' + last + '</td><td class="c-meta"><span>' + meta + "</span></td></tr>" +
        (open ? detail(p) : "");
    }).join("");
    return '<section class="dss-projects">' + head + '<table class="dss-ptable"><thead><tr>' + th + "</tr></thead><tbody>" + body + "</tbody></table></section>";
  }
  // ProjectDetailMeta; item 3 adds the project's own savings right after its cache hit.
  function detail(p) {
    var saved = PV.saved(p);
    var parts = ["<span>缓存命中 <b>" + PV.pct(p.hit) + "</b></span>"];
    if (PV.after() && saved > 0) {
      parts.push("<span" + m(3, true) + ">缓存省 <b>" + PV.tip(PV.cny(saved), "这个项目命中缓存的 " + PV.tok(p.input * p.hit / 100) + " 输入 Token，按未命中价计要多付 " + PV.cny(saved) + "。按用量发生时的价格估算。") + "</b></span>");
    }
    parts.push("<span>轮 / 步 <b>" + p.turns + " / " + p.steps + "</b></span>", "<span>工具 <b>" + PV.dur(p.toolMs) + "</b></span>",
      "<span>首 token <b>" + PV.dur(p.ttft) + "</b></span>", "<span>tok/s <b>" + p.tps + "</b></span>");
    if (p.models.length === 1) parts.push('<span class="dss-pdetail-model">模型 <b>' + esc(p.models[0]) + "</b></span>");
    return '<tr class="dss-pdetail"><td colspan="7"><div class="dss-pdetail-meta">' + parts.join("") + "</div>" + sessions(p) + "</td></tr>";
  }
  function stamp(s) { return PV.clockMin(Math.min(s.end, 23 * 60 + 59)); }
  function sessions(p) {
    var multi = p.models.length > 1, cls = "dss-sess" + (multi ? " has-model" : "");
    var list = p.sessions.slice().sort(function (a, b) { return b.end - a.end; }).concat(p.subs || []);
    var head = '<div class="' + cls + ' dss-sess-h" aria-hidden="true"><span>会话</span><span class="dss-sess-time">时间</span><span class="dss-sess-dur">时长</span>' +
      '<span class="dss-sess-token">Token</span>' + (multi ? '<span class="dss-sess-model">模型</span>' : "") + '<span class="dss-sess-cost">费用</span></div>';
    var rows = [], grouped = false;
    list.forEach(function (s) {
      if (s.subagent && !grouped) { grouped = true; rows.push('<div class="dss-group">子对话 (' + p.subs.length + ")</div>"); }
      var cost = s.pending && !s.cost ? "待计价" : PV.cny(s.cost), tok = PV.tok(s.input + s.output);
      var tip = "轮 · 步 " + s.turns + " · " + s.steps + "\nLLM " + PV.dur(s.llmMs) + " · 工具 " + PV.dur(s.toolMs) + "\n命中 " + PV.pct(s.hit) +
        "\n输入 " + PV.tok(s.input) + " · 输出 " + PV.tok(s.output) + (multi ? "" : "\n模型 " + s.model);
      rows.push('<div class="' + cls + (s.subagent ? " sub" : "") + '" title="' + esc(tip) + '">' +
        '<button type="button" class="ti dss-sess-title" data-pv="open-session" title="打开对话: ' + esc(s.title) + '">' + esc(s.title) + (s.subagent ? '<span class="dss-tag">子对话</span>' : "") + "</button>" +
        '<span class="st dss-sess-time">' + stamp(s) + '</span><span class="st dss-sess-dur">' + PV.dur(s.dev) + '</span><span class="st dss-sess-token">' + tok + "</span>" +
        (multi ? '<span class="st dss-sess-model">' + esc(s.model) + "</span>" : "") + '<span class="st dss-cost dss-sess-cost">' + cost + "</span>" +
        '<span class="dss-sess-meta">' + esc(stamp(s) + " · " + PV.dur(s.dev) + " · " + tok + (multi ? " · " + s.model : "")) + "</span></div>");
    });
    return '<div class="dss-sessions">' + head + rows.join("") + "</div>";
  }
})();
