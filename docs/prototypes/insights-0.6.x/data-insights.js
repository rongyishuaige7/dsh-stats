// Derived sample data for items 1–5: month views, cache savings, top sessions and peak-rate cost.
// Everything is computed from data.js / data-days.js so the numbers agree with each other across tabs.
(function () {
  var D = PV.data, MIN = 60000, M = 1e6;
  var sum = function (list, f) { return list.reduce(function (a, x) { return a + f(x); }, 0); };

  // Item 3: cache savings. r = cache-read price / uncached price, out = output price / uncached price.
  // DeepSeek v4 flash 0.04 / 2 / 8 (peak) and v4 pro 0.3 / 9 / 27 per million tokens; the others are placeholders.
  var RATES = { flash: { r: 0.02, out: 4 }, pro: { r: 1 / 30, out: 3 }, gpt: { r: 0.1, out: 8 } };
  var MODEL = { "billing-worker": "pro", "gpt-lab": "gpt", "kimi-trial": null };
  // The uncached rate is backed out of the project's own cost, so savings stay consistent with the amounts on screen.
  PV.saved = function (p) {
    var key = Object.prototype.hasOwnProperty.call(MODEL, p.id) ? MODEL[p.id] : "flash";
    if (!key || !(p.cost > 0)) return 0;
    var rate = RATES[key], cache = p.input * p.hit / 100, unc = p.input - cache;
    var u = p.cost / (unc + cache * rate.r + p.output * rate.out);
    return cache * (1 - rate.r) * u;
  };
  PV.savedOf = function (list) { return sum(list, PV.saved); };
  PV.cacheOf = function (list) { return sum(list, function (p) { return PV.saved(p) > 0 ? p.input * p.hit / 100 : 0; }); };

  // Item 1: month views. Months with activity, oldest first.
  D.months = ["2026-08", "2026-09", "2026-10"];
  var W = {
    "2026-08": { "api-service": 1.5, "client-dashboard": 1.1, "docs-site": 1.7, "mobile-app": 1.2 },
    "2026-09": { "api-service": 1.1, "client-dashboard": 0.9, "docs-site": 1.0, "mobile-app": 1.1, "billing-worker": 1.3, "data-pipeline": 1.2, "infra-scripts": 1.0, "design-system": 1.4 },
    "2026-10": { "api-service": 1.0, "client-dashboard": 1.15, "docs-site": 0.8, "mobile-app": 0.9, "billing-worker": 0.95, "data-pipeline": 0.8, "infra-scripts": 1.0, "design-system": 0.6, "gpt-lab": 1, "kimi-trial": 1 }
  };
  var LAST = {
    "2026-08": { "api-service": "08-27 22:41", "client-dashboard": "08-27 17:05", "docs-site": "08-20 16:12", "mobile-app": "08-27 11:30" },
    "2026-09": { "api-service": "09-28 16:20", "client-dashboard": "09-20 23:02", "docs-site": "09-19 15:47", "mobile-app": "09-28 14:31", "billing-worker": "09-18 10:56",
      "data-pipeline": "09-17 08:12", "infra-scripts": "09-15 07:40", "design-system": "09-07 01:58" }
  };
  var monthLen = function (ym) { var p = ym.split("-").map(Number); return new Date(Date.UTC(p[0], p[1], 0)).getUTCDate(); };
  function daysIn(ym, upTo) {
    return D.days.filter(function (d) { return d.date.slice(0, 7) === ym && (upTo == null || Number(d.date.slice(8)) <= upTo); });
  }
  function totalsOf(days) {
    var priced = days.filter(function (d) { return !d.tool; });
    return { cost: sum(priced, function (d) { return d.cost; }), tokens: sum(priced, function (d) { return d.tokens; }),
      minutes: sum(days, function (d) { return d.minutes; }), active: priced.length };
  }
  var cache = {};
  PV.month = function (ym) {
    if (cache[ym]) return cache[ym];
    var isCurrent = ym === D.months[D.months.length - 1];
    var lastDay = isCurrent ? 21 : monthLen(ym);
    var firstDay = ym === "2026-08" ? 14 : 1;
    var days = daysIn(ym), t = totalsOf(days);
    var weights = W[ym], ids = Object.keys(weights);
    var base = D.allProjects.filter(function (a) { return ids.indexOf(a.id) >= 0; });
    var pendingTokens = ym === "2026-10" ? D.allPending : 0;
    var costW = sum(base, function (a) { return a.cost * weights[a.id]; });
    var tokW = sum(base, function (a) { return a.id === "kimi-trial" ? 0 : a.tokens * weights[a.id]; });
    var projects = base.map(function (a) {
      var src = D.projects.filter(function (x) { return x.id === a.id; })[0];
      var cost = a.cost * weights[a.id] / costW * t.cost;
      var tokens = a.id === "kimi-trial" ? pendingTokens : a.tokens * weights[a.id] / tokW * t.tokens;
      var ratio = a.id === "kimi-trial" ? 1 : cost / a.cost;
      var output = tokens * a.output / a.tokens;
      return Object.assign({}, src, {
        cost: cost, input: tokens - output, output: output, hit: a.hit, pending: a.id === "kimi-trial" ? pendingTokens : 0,
        main: Math.max(1, Math.round(a.main * ratio)), sub: Math.round(a.sub * ratio), llmMs: a.llmMs * ratio,
        last: ym === "2026-10" ? a.last : LAST[ym][a.id]
      });
    });
    var prev = null, prevLabel = null;
    var i = D.months.indexOf(ym);
    if (i > 0) {
      var before = D.months[i - 1];
      prev = totalsOf(daysIn(before, isCurrent ? lastDay : null));
      prevLabel = isCurrent ? "较上月同期" : "较上月";
    }
    var llm = sum(projects, function (p) { return p.llmMs; });
    var input = sum(projects, function (p) { return p.input; }), output = sum(projects, function (p) { return p.output; });
    var cached = sum(projects, function (p) { return p.input * p.hit / 100; });
    cache[ym] = {
      ym: ym, days: days, cost: t.cost, tokens: input + output, input: input, output: output, cache: cached, dev: t.minutes * MIN, active: t.active,
      from: ym + "-" + PV.pad(firstDay), to: ym + "-" + PV.pad(lastDay), span: lastDay - firstDay + 1, isCurrent: isCurrent,
      projects: projects, pending: pendingTokens, main: sum(projects, function (p) { return p.main; }), sub: sum(projects, function (p) { return p.sub; }),
      llm: llm, tool: llm * 0.27, prev: prev, prevLabel: prevLabel,
      compare: prev ? (isCurrent ? ym.slice(5) + "-01 至 " + ym.slice(5) + "-" + PV.pad(lastDay) + " 对比 " + D.months[i - 1].slice(5) + "-01 至 " + D.months[i - 1].slice(5) + "-" + PV.pad(lastDay)
        : "整月对比 " + Number(D.months[i - 1].slice(5)) + "月") : null
    };
    return cache[ym];
  };

  // Item 4: sessions of the last 7 days (10-15 to 10-21). 10-21 rows come from data.js; older rows are extra samples.
  var byId = {}; D.projects.forEach(function (p) { byId[p.id] = p; });
  var recent = [];
  D.projects.forEach(function (p) {
    p.sessions.forEach(function (s) {
      if (s.cost > 0) recent.push({ title: s.title, project: p, date: "2026-10-21", model: s.model, tokens: s.input + s.output, cost: s.cost, dev: s.dev });
    });
  });
  [["迁移计费库到 Postgres 16", "billing-worker", "2026-10-19", "deepseek-v4-pro", 212.6, 21.37, 71],
    ["批量重写 i18n 文案", "docs-site", "2026-10-17", "deepseek-v4-flash", 176.2, 14.83, 64],
    ["接入新版 webhook 签名校验", "api-service", "2026-10-20", "deepseek-v4-flash", 158.9, 12.95, 58],
    ["导出报表改成流式写入", "client-dashboard", "2026-10-19", "deepseek-v4-flash", 109.4, 8.71, 41],
    ["崩溃上报接入 sourcemap", "mobile-app", "2026-10-18", "MiniMax-M3", 61.3, 6.02, 33]
  ].forEach(function (r) { recent.push({ title: r[0], project: byId[r[1]], date: r[2], model: r[3], tokens: r[4] * M, cost: r[5], dev: r[6] * MIN }); });
  recent.sort(function (a, b) { return b.cost - a.cost; });
  D.topSessions = recent.slice(0, 5);
  D.weekSessions = 88;

  // Item 5: DeepSeek peak-rate slots on weekdays: 09:00–12:00 and 14:00–18:00 Beijing time.
  D.peakRuns = [[18, 24], [28, 36]];
  var isPeak = function (k) { return D.peakRuns.some(function (r) { return k >= r[0] && k < r[1]; }); };
  var deepseek = D.projects.filter(function (p) { return p.id !== "gpt-lab" && p.id !== "kimi-trial"; });
  D.peakCost = 0;
  deepseek.forEach(function (p) { for (var k = 0; k < 48; k++) if (isPeak(k) && p.laneSum) D.peakCost += p.cost * p.lane[k] / p.laneSum; });
  D.isPeak = isPeak;
  D.dayCost = 86.33;
})();
