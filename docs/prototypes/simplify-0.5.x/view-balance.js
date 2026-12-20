// 账户余额: BalanceKpis / AccountRow / IdleAccounts from src/client-balance.cjs (attention scenario), before vs after.
(function () {
  var m = PV.m, k = PV.k;
  // [label, remaining %, level, reset text]
  var ACCOUNTS = [
    { name: "DeepSeek", meta: "余额 · deepseek", tone: "danger", chip: "余额已用完", amt: '<span class="dss-bal-amt is-zero">¥0</span>', bell: true, link: "充值",
      reason: { before: "余额为 0，充值后才能继续调用", after: null } },
    { name: "OpenRouter", meta: "余额 · openrouter", tone: "danger", chip: "凭证无效", chipTip: "凭证无效或没有查询权限", amt: '<span class="dss-bal-amt is-none">—</span>', link: "充值",
      reason: { before: "凭证无效或没有查询权限", after: null } },
    { name: "Kimi For Coding", meta: "订阅 · Coding Plan", tone: "danger", chip: "额度将用完", meters: [["本周", 4, "danger", "1 天 6 小时后重置"]], link: "管理" },
    { name: "Moonshot", meta: "余额 · moonshot", tone: "warn", chip: { before: "已过期", after: "数据过期" }, chipTip: "本次刷新失败，当前显示上次成功结果", bell: true, link: "充值",
      amt: '<span class="dss-bal-amt is-stale">¥36.20</span><span class="dss-bal-amt-sub"><span>充值 ¥30.00</span> · <span>赠送 ¥6.20</span></span>',
      reason: { before: "刷新失败，显示的是 2026-10-21 18:12 的结果", after: "刷新失败，显示的是 18:12 的结果" } },
    { name: "MiniMax", meta: "订阅 · Coding Plan Plus", tone: "warn", chip: "额度紧张", meters: [["本时段", 18, "warn", "1 小时 12 分后重置"], ["本周", 68, "", "3 天 4 小时后重置"]], link: "管理" },
    { name: "yi-api", meta: "余额 · 自定义路由", tone: "ok", bell: true, bellOn: true, link: "管理", credit: 43,
      amt: '<span class="dss-bal-amt">$42.80</span><span class="dss-bal-amt-sub"><span>已用 $57.20 / $100.00</span> · <span class="dss-bal-alert-line">提醒线 $20.00</span></span>' }
  ];
  function meter(name, pct, level, reset) {
    var lv = level ? " is-" + level : "";
    return '<div class="dss-bal-meter" data-kind="' + name + '"><span class="dss-bal-meter-k">' + name + '</span><span class="dss-bal-bar' + lv + (pct <= 0 ? " is-empty" : "") +
      '" role="meter" aria-valuenow="' + pct + '" aria-label="' + name + "剩余 " + pct + '%"><i style="width:' + pct + '%"></i></span><span class="dss-bal-meter-v' + lv + '">' + pct + "%</span>" +
      (reset ? '<span class="dss-bal-reset" tabindex="0">' + reset + "</span>" : "") + "</div>";
  }
  function bell(a, first) {
    if (!a.bell) return "";
    var after = PV.after();
    return '<div class="dss-popover-wrap"><button type="button" class="dss-bal-bell' + (a.bellOn ? " is-on" : "") + (after ? " pv-bell-label" : "") + '" title="余额提醒" aria-label="' + a.name + ' 余额提醒"' +
      (first ? m(22) : "") + ">" + PV.icon.bell + (after ? "<span>提醒</span>" : "") + "</button></div>";
  }
  function row(a, i) {
    var after = PV.after();
    var chipText = a.chip && typeof a.chip === "object" ? a.chip[after ? "after" : "before"] : a.chip;
    var changed = !!(a.chip && typeof a.chip === "object");
    var chip = chipText ? '<span class="dss-bal-chip is-' + a.tone + '"' + (changed ? m(18, true) : "") + (after && a.chipTip ? ' title="' + a.chipTip + '"' : "") + ">" + chipText + "</span>" : '<span class="dss-sr">状态正常</span>';
    var main = a.meters ? a.meters.map(function (w) { return meter(w[0], w[1], w[2], w[3]); }).join("")
      : '<div class="dss-bal-amt-line">' + a.amt + "</div>" + (a.credit != null ? meter("可用", a.credit, "", "") : "");
    var reason = "";
    if (a.reason) {
      var text = after ? a.reason.after : a.reason.before;
      reason = text ? '<div class="dss-bal-reason"' + m(18) + ">" + text + "</div>" : PV.ghost(18, a.reason.before, true);
    }
    var link = '<a class="dss-bal-link" href="#">' + a.link + '<span class="dss-sr">（新标签页打开）</span></a>';
    return '<li class="dss-bal-row' + (a.tone === "ok" ? "" : " is-" + a.tone) + '" data-tone="' + a.tone + '"><div class="dss-bal-id"><i class="dss-bal-dot' + (a.tone === "ok" ? "" : " is-" + a.tone) +
      '"></i><div class="dss-bal-nm"><b class="dss-bal-name">' + a.name + '</b><span class="dss-bal-meta">' + a.meta + "</span>" + chip + "</div></div>" +
      '<div class="dss-bal-main">' + main + reason + '</div><div class="dss-bal-act">' + bell(a, i === 0) + link + "</div></li>";
  }
  function kpis() {
    var names = ["DeepSeek", "OpenRouter", "Kimi For Coding", "Moonshot", "MiniMax"].map(function (n) { return '<span class="dss-bal-nw">' + n + "</span>"; }).join("、");
    return '<section class="dss-bal-kpis" aria-label="账户摘要"' + k("K2") + ">" +
      '<div class="dss-bal-kpi is-lead"><div class="dss-bal-kpi-k">可用余额</div><div class="dss-bal-kpi-v">¥36.20</div><div class="dss-bal-kpi-s">$42.80 · 3 个余额账户 · 1 个为过期快照 · 1 个未读到</div></div>' +
      '<div class="dss-bal-kpi"><div class="dss-bal-kpi-k">最紧的额度</div><div class="dss-bal-kpi-v is-danger">剩余 4%</div><div class="dss-bal-kpi-s">Kimi For Coding 本周 · 1 天 6 小时后重置</div></div>' +
      '<div class="dss-bal-kpi"><div class="dss-bal-kpi-k">需要关注</div><div class="dss-bal-kpi-v is-danger">5</div><div class="dss-bal-kpi-s dss-bal-kpi-names">' + names + "</div></div></section>";
  }
  var FOOT = "数据来自各 Provider 的官方账户接口，凭证只在宿主侧使用。成功结果缓存 5 分钟，失败结果 30 秒后重新查询；点刷新会绕过缓存。";
  PV.views = PV.views || {};
  PV.views.balance = function () {
    var after = PV.after();
    var cols = '<div class="dss-bal-cols"><span>账户</span><span>余额 / 剩余额度' + (after ? " " + PV.info("数据来源", FOOT, m(11)) : "") + "</span><span></span></div>";
    var idle = '<details class="dss-bal-idle"><summary class="dss-bal-idle-sum">未接入 2 个：智谱 GLM · 通义千问</summary>' +
      '<div class="dss-bal-idle-row"><b>智谱 GLM</b><span class="dss-bal-reason">未配置凭证 <code>ZHIPU_API_KEY</code></span></div>' +
      '<div class="dss-bal-idle-row"><b>通义千问</b><span class="dss-bal-reason">没有可用的官方账户查询接口，不影响 Token 统计</span></div></details>';
    // Narrow layout hides .dss-bal-cols, so the column-header ⓘ needs a narrow-only twin.
    var foot = after ? '<p class="dss-bal-foot pv-bal-foot-i">数据说明 ' + PV.info("数据来源", FOOT, m(11)) + "</p>" + PV.ghost(11, "底部说明「数据来自各 Provider 的官方账户接口…」（移到列标题旁的 ⓘ；窄屏放在列表下方）", true) : '<p class="dss-bal-foot"' + m(11) + ">" + FOOT + "</p>";
    return '<section class="dss-bal' + (after ? " pv-bal-wide" : "") + '" style="--dss-bal-mk:4.2em">' + kpis() + '<section class="dss-bal-list">' + cols + '<ul class="dss-bal-rows" aria-label="账户列表">' +
      ACCOUNTS.map(row).join("") + "</ul></section>" + idle + foot + "</section>";
  };
})();
