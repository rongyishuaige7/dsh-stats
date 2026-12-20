// 账户余额: BalanceKpis / AccountRow / IdleAccounts as shipped in 0.5.4 (a normal day, not the attention fixture),
// plus item 2 (约可用 N 天).
(function () {
  var m = PV.m;
  var DAYS = 7;
  // spend7: estimated cost of the last 7 days that ran through this account, in the account's currency.
  // DeepSeek = deepseek-v4-flash + deepseek-v4-pro in the trends table; OpenRouter = gpt-5.4 + gemini, already priced in USD.
  var ACCOUNTS = [
    { name: "OpenRouter", meta: "余额 · openrouter", tone: "warn", chip: "余额偏低", amount: 1.90, cur: "USD", alert: 5, link: "充值",
      parts: [], spend7: 5.67, activeDays: 6 },
    { name: "MiniMax", meta: "订阅 · Coding Plan Plus", tone: "warn", chip: "额度紧张", meters: [["本时段", 18, "warn", "1 小时 12 分后重置"], ["本周", 68, "", "3 天 4 小时后重置"]], link: "管理" },
    { name: "DeepSeek", meta: "余额 · deepseek-official", tone: "ok", ds: true, amount: 312.40, cur: "CNY", link: "充值",
      parts: [["充值", 300], ["赠送", 12.40]], spend7: 238.34, activeDays: 6 },
    { name: "Kimi For Coding", meta: "订阅 · Coding Plan", tone: "ok", meters: [["本时段", 62, "", "3 小时 40 分后重置"], ["本周", 41, "", "4 天 2 小时后重置"]], link: "管理" },
    { name: "Moonshot", meta: "余额 · moonshot", tone: "ok", amount: 36.20, cur: "CNY", link: "充值", parts: [["充值", 30], ["赠送", 6.20]], spend7: null,
      why: "近 7 天的用量都还没有价格" },
    { name: "yi-api", meta: "余额 · 自定义路由", tone: "ok", amount: 42.80, cur: "USD", link: "管理", used: [57.20, 100], credit: 43, spend7: 0, activeDays: 0,
      why: "近 7 天没有经过这个账户的用量" }
  ];
  var money = function (v, cur) { return cur === "USD" ? PV.usd(v) : "¥" + v.toFixed(2); };
  function meter(name, pct, level, reset) {
    var lv = level ? " is-" + level : "";
    return '<div class="dss-bal-meter" data-kind="' + name + '"><span class="dss-bal-meter-k">' + name + '</span><span class="dss-bal-bar' + lv + (pct <= 0 ? " is-empty" : "") +
      '" role="meter" aria-valuenow="' + pct + '" aria-label="' + name + "剩余 " + pct + '%"><i style="width:' + pct + '%"></i></span><span class="dss-bal-meter-v' + lv + '">' + pct + "%</span>" +
      (reset ? '<span class="dss-bal-reset" tabindex="0">' + reset + "</span>" : "") + "</div>";
  }
  // Item 2. Shown only with at least 3 active days in the last 7 and a positive spend; whole days, rounded down.
  function runway(a, first) {
    if (!PV.after() || !(a.spend7 > 0) || !(a.activeDays >= 3)) return "";
    var perDay = a.spend7 / DAYS, days = a.amount / perDay;
    var text = days < 1 ? "不到 1 天" : days >= 90 ? "90 天以上" : "约可用 " + Math.floor(days) + " 天";
    var tip = "按近 7 天经过这个账户的预估费用推算：合计 " + money(a.spend7, a.cur) + "，日均 " + money(perDay, a.cur) + "。预估费用按公开价格计算，和实际扣费可能不同。";
    return PV.tip(text, tip, first ? m(2) : m(2, true), "pv-runway" + (days < 3 ? " is-warn" : ""));
  }
  function row(a, i) {
    var chip = a.chip ? '<span class="dss-bal-chip is-' + a.tone + '">' + a.chip + "</span>" : '<span class="dss-sr">状态正常</span>';
    var main;
    if (a.meters) main = a.meters.map(function (w) { return meter(w[0], w[1], w[2], w[3]); }).join("");
    else {
      var sub = [];
      if (a.used) sub.push("<span>已用 " + money(a.used[0], a.cur) + " / " + money(a.used[1], a.cur) + "</span>");
      (a.parts || []).forEach(function (p) { sub.push("<span>" + p[0] + " " + money(p[1], a.cur) + "</span>"); });
      if (a.alert) sub.push('<span class="dss-bal-alert-line' + (a.amount < a.alert ? " is-warn" : "") + '">提醒线 ' + money(a.alert, a.cur) + "</span>");
      var run = runway(a, a.name === "DeepSeek");
      if (run) sub.push(run);
      main = '<div class="dss-bal-amt-line"><span class="dss-bal-amt">' + money(a.amount, a.cur) + "</span>" + (sub.length ? '<span class="dss-bal-amt-sub">' + sub.join(" · ") + "</span>" : "") + "</div>" +
        (a.credit != null ? meter("可用", a.credit, "", "") : "");
    }
    var bell = a.meters ? "" : '<div class="dss-popover-wrap"><button type="button" class="dss-bal-bell' + (a.alert ? " is-on" : "") + '" title="余额提醒" aria-label="' + a.name + ' 余额提醒">' +
      PV.icon.bell + "<span>提醒</span></button></div>";
    var link = '<a class="dss-bal-link" href="#">' + a.link + '<span class="dss-sr">（新标签页打开）</span></a>';
    return '<li class="dss-bal-row' + (a.tone === "ok" ? "" : " is-" + a.tone) + (a.ds ? " is-ds" : "") + '" data-tone="' + a.tone + '"><div class="dss-bal-id"><i class="dss-bal-dot' + (a.tone === "ok" ? "" : " is-" + a.tone) +
      '" aria-hidden="true"></i><div class="dss-bal-nm"><b class="dss-bal-name">' + a.name + '</b><span class="dss-bal-meta">' + a.meta + "</span>" + chip + "</div></div>" +
      '<div class="dss-bal-main">' + main + '</div><div class="dss-bal-act">' + bell + link + "</div></li>";
  }
  function kpis() {
    var names = ["OpenRouter", "MiniMax"].map(function (n) { return '<span class="dss-bal-nw">' + n + "</span>"; }).join("、");
    return '<section class="dss-bal-kpis" aria-label="账户摘要">' +
      '<div class="dss-bal-kpi is-lead"><div class="dss-bal-kpi-k">可用余额</div><div class="dss-bal-kpi-v">¥348.60</div><div class="dss-bal-kpi-s">$44.70 · 4 个余额账户</div></div>' +
      '<div class="dss-bal-kpi"><div class="dss-bal-kpi-k">最紧的额度</div><div class="dss-bal-kpi-v is-warn">剩余 18%</div><div class="dss-bal-kpi-s">MiniMax 本时段 · 1 小时 12 分后重置</div></div>' +
      '<div class="dss-bal-kpi"><div class="dss-bal-kpi-k">需要关注</div><div class="dss-bal-kpi-v is-warn">2</div><div class="dss-bal-kpi-s dss-bal-kpi-names">' + names + "</div></div></section>";
  }
  var FOOT = "数据来自各 Provider 的官方账户接口，凭证只在宿主侧使用。成功结果缓存 5 分钟，失败结果 30 秒后重新查询；点刷新会绕过缓存。";
  PV.views = PV.views || {};
  PV.extras = PV.extras || {};
  PV.views.balance = function () {
    var cols = '<div class="dss-bal-cols"><span aria-hidden="true">账户</span><span class="dss-bal-col-v"><span aria-hidden="true">余额 / 剩余额度</span>' + PV.info("数据说明", FOOT) + "</span><span></span></div>";
    var idle = '<details class="dss-bal-idle"><summary class="dss-bal-idle-sum">未接入 2 个：智谱 GLM · 通义千问</summary>' +
      '<div class="dss-bal-idle-row"><b>智谱 GLM</b><span class="dss-bal-reason">未配置凭证 <code>ZHIPU_API_KEY</code></span></div>' +
      '<div class="dss-bal-idle-row"><b>通义千问</b><span class="dss-bal-reason">没有可用的官方账户查询接口，不影响 Token 统计</span></div></details>';
    return '<section class="dss-bal" style="--dss-bal-mk:4.2em">' + kpis() + '<section class="dss-bal-list">' + cols + '<ul class="dss-bal-rows" aria-label="账户列表">' +
      ACCOUNTS.map(row).join("") + "</ul></section>" + idle + '<p class="dss-bal-foot is-tip">数据说明' + PV.info("数据说明", FOOT) + "</p></section>";
  };
  PV.extras.balance = function () {
    if (!PV.after()) return "";
    var list = ACCOUNTS.filter(function (a) { return !a.meters; }).map(function (a) {
      var shown = a.spend7 > 0 && a.activeDays >= 3;
      return "<li><b>" + a.name + "</b>：" + (shown ? "显示，近 7 天日均 " + money(a.spend7 / DAYS, a.cur) : "不显示，" + a.why) + "</li>";
    }).join("");
    return '<div class="pv-extra"><h4><span class="pv-num">2</span> 补充：哪些账户会显示可用天数</h4>' +
      "<p>只给余额型账户算，订阅额度已经有重置时间，不需要。近 7 天活跃少于 3 天、或者这段用量还没有价格时不显示，避免拿太少的数据推算。</p><ul class=\"pv-list-plain\">" + list + "</ul></div>";
  };
})();
