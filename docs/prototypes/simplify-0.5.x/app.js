// Prototype shell: toolbar, panel render, numbered badges, change list and hash state.
(function () {
  var st = PV.state, $ = function (id) { return document.getElementById(id); };
  var VIEWS = [["overview", "项目总览"], ["timeline", "开发时间线"], ["trends", "用量趋势"], ["balance", "账户余额"], ["pricing", "计价设置抽屉"]];
  var VERS = [["before", "改前"], ["after", "改后"]], WIDTHS = [["desktop", "桌面"], ["phone", "窄屏 390"]];
  var TYPES = { display: "显示精简", copy: "文案", interaction: "交互", metric: "口径变化", keep: "保持不变" };
  var esc = PV.esc;

  function seg(el, items, cur, kind) {
    el.innerHTML = items.map(function (it) {
      var on = it[0] === cur;
      return '<button type="button" data-ctl="' + kind + '" data-v="' + it[0] + '" class="' + (on ? "on" + (kind === "ver" ? " is-" + it[0] : "") : "") + '" aria-pressed="' + on + '">' + it[1] + "</button>";
    }).join("");
  }
  function marks(root) {
    var out = [];
    root.querySelectorAll("[data-pm],[data-pk]").forEach(function (el) {
      (el.getAttribute("data-pm") || el.getAttribute("data-pk")).split(",").forEach(function (n) { out.push({ n: n, el: el }); });
    });
    return out;
  }
  function render() {
    var tab = st.drawer ? "pricing" : st.view;
    seg($("pv-views"), VIEWS, tab, "view");
    seg($("pv-vers"), VERS, st.ver, "ver");
    seg($("pv-widths"), WIDTHS, st.width, "width");
    $("pv-anno").checked = st.annos;
    $("pv-bar-note").textContent = "示例数据 · 北京时间 2026-10-21 · 「按日 / 全部」只对总览和时间线有效";
    var stage = $("pv-stage"), view = PV.views[st.view] ? st.view : "overview";
    stage.className = "pv-stage is-" + st.ver + (st.annos ? " is-annos" : "") + (st.width === "phone" ? " is-phone" : "");
    $("pv-overlay").innerHTML = '<div class="dss-panel' + (st.drawer ? " pv-has-drawer" : "") + '" role="dialog" aria-labelledby="dss-title-text">' + PV.header() +
      '<div class="dss-body" id="dss-tabpanel" role="tabpanel">' + PV.views[view]() + "</div>" + (st.drawer ? PV.drawer() : "") + "</div>";
    var extras = $("pv-extras"), fn = !st.drawer && PV.extras[view];
    extras.className = "pv-extras dss-overlay pv-overlay" + (st.annos ? " is-annos" : "");
    extras.innerHTML = fn ? fn() : "";
    try { history.replaceState(null, "", "#view=" + view + "&mode=" + st.mode + "&ver=" + st.ver + "&w=" + st.width + "&drawer=" + (st.drawer ? 1 : 0) + "&annos=" + (st.annos ? 1 : 0)); } catch (e) { /* file:// may refuse */ }
    syncNotes();
    requestAnimationFrame(placeBadges);
  }

  // Badges: one per number (unless data-pb), anchored to the top-left of the first visible marked element.
  function visibleRect(el) {
    var r = el.getBoundingClientRect();
    if (!r.width && !r.height) return null;
    for (var p = el.parentElement; p && p.id !== "pv-stage"; p = p.parentElement) {
      var cs = getComputedStyle(p);
      if (cs.overflowY === "hidden" || cs.overflowY === "auto" || cs.overflowY === "scroll") {
        var c = p.getBoundingClientRect();
        if (r.bottom < c.top + 4 || r.top > c.bottom - 4 || r.right < c.left || r.left > c.right) return null;
      }
    }
    return r;
  }
  function placeBadges() {
    var layer = $("pv-badges");
    layer.innerHTML = "";
    if (!st.annos) return;
    var base = layer.getBoundingClientRect(), drawer = $("pv-overlay").querySelector(".dss-drawer"), seen = {}, placed = [], html = "";
    marks($("pv-overlay")).forEach(function (mk) {
      if (drawer && !drawer.contains(mk.el)) return; // behind the scrim
      if (seen[mk.n] && !mk.el.hasAttribute("data-pb")) return;
      var r = visibleRect(mk.el);
      if (!r) return;
      seen[mk.n] = true;
      var x = r.left - base.left - 9, y = r.top - base.top - 11;
      for (var i = 0; i < placed.length; i++) {
        if (Math.abs(placed[i][0] - x) < 22 && Math.abs(placed[i][1] - y) < 18) { x = placed[i][0] + 22; i = -1; }
      }
      placed.push([x, y]);
      var keep = mk.n.charAt(0) === "K", cls = keep ? "is-keep" : "is-" + st.ver;
      html += '<button type="button" class="pv-badge ' + cls + '" data-note="' + mk.n + '" style="left:' + Math.max(-6, x) + "px;top:" + Math.max(-6, y) + 'px" title="查看第 ' + mk.n + ' 条说明">' +
        (keep ? "保留" : mk.n) + "</button>";
    });
    layer.innerHTML = html;
  }

  function notesHtml() {
    var sum = PV.SUMMARY.map(function (s) { return "<div><b>" + s.k + "</b>" + s.v + "</div>"; }).join("");
    var list = PV.NOTES.map(function (n) {
      var keep = n.type === "keep";
      var chips = '<span class="pv-chip t-' + n.type + '">' + TYPES[n.type] + "</span>" + (n.first ? '<span class="pv-chip t-first">先做</span>' : "");
      var rows = "<dt" + (keep ? "" : ' class="is-b"') + ">" + (keep ? "现状" : "改前") + "</dt><dd>" + esc(n.before) + "</dd><dt" + (keep ? "" : ' class="is-a"') + ">" + (keep ? "处理" : "改后") + "</dt><dd>" + esc(n.after) + "</dd>" +
        (n.why ? "<dt>原因</dt><dd>" + esc(n.why) + "</dd>" : "") + (n.assume ? "<dt>假设</dt><dd><b>" + esc(n.assume) + "</b></dd>" : "") + (n.try ? "<dt>试试</dt><dd>" + esc(n.try) + "</dd>" : "");
      return '<li class="pv-note' + (keep ? " is-keep" : "") + '" id="pv-note-' + n.n + '" data-n="' + n.n + '"><div class="pv-note-h"><span class="pv-num">' + n.n + "</span><b>" + esc(n.title) + "</b>" + chips +
        '<button type="button" class="pv-note-go" data-go="' + n.n + '">定位</button></div><dl>' + rows + "</dl></li>";
    }).join("");
    return "<h2>改动说明</h2><p>编号沿用上一轮讨论的序号。第 16、17 条按你的意见保持不变，合并为 K2。</p>" + '<div class="pv-summary">' + sum + "</div>" +
      '<label class="pv-filter"><input type="checkbox" id="pv-only"> 只看当前页面涉及的条目 <span id="pv-count"></span></label><ol class="pv-list">' + list + "</ol>";
  }
  function syncNotes() {
    var here = {};
    marks($("pv-stage")).concat(marks($("pv-extras"))).forEach(function (mk) { here[mk.n] = true; });
    var count = 0;
    document.querySelectorAll(".pv-note").forEach(function (li) { var on = !!here[li.getAttribute("data-n")]; li.classList.toggle("is-off", !on); if (on) count++; });
    $("pv-count").textContent = "（当前页面 " + count + " 条）";
  }
  function flashNote(n) {
    var li = $("pv-note-" + n);
    if (!li) return;
    li.classList.remove("is-off");
    li.scrollIntoView({ behavior: "smooth", block: "center" });
    li.classList.add("is-flash");
    setTimeout(function () { li.classList.remove("is-flash"); syncNotes(); }, 1800);
  }
  function goTo(n) {
    var note = PV.NOTES.filter(function (x) { return x.n === n; })[0];
    if (!note) return;
    var parts = note.go.split("/");
    st.drawer = parts[0] === "pricing";
    if (!st.drawer) { st.view = parts[0]; if (parts[1]) st.mode = parts[1]; }
    render();
    var hit = marks($("pv-stage")).concat(marks($("pv-extras"))).filter(function (mk) { return mk.n === n && mk.el.getBoundingClientRect().width > 0; });
    if (st.drawer) hit.sort(function (a, b) { return !!b.el.closest(".dss-drawer") - !!a.el.closest(".dss-drawer"); });
    // Narrow layout hides some table columns; fall back to desktop width so the mark is visible.
    if (!hit.length && st.width === "phone") { st.width = "desktop"; return goTo(n); }
    var el = hit.length ? hit[0].el : $("pv-stage");
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    el.classList.remove("pv-hit"); void el.offsetWidth; el.classList.add("pv-hit");
  }

  function refresh(manual) {
    if (st.refreshing) return;
    st.refreshing = manual ? "manual" : "auto";
    render();
    setTimeout(function () { st.refreshing = false; st.syncAt = "18:43"; render(); }, 2200);
  }
  function onPanelClick(ev) {
    var a = ev.target.closest("a[href='#']");
    if (a) ev.preventDefault();
    var t = ev.target.closest("[data-pv]");
    if (!t || t.disabled) return;
    var kind = t.getAttribute("data-pv"), v = t.getAttribute("data-v");
    if (kind === "tab") { st.view = v; st.drawer = false; }
    else if (kind === "mode") st.mode = v;
    else if (kind === "project") { if (st.mode !== "day") return; st.openProject = st.openProject === v ? null : v; }
    else if (kind === "lane") { var lanes = PV.after() ? st.lanesAfter : st.lanesBefore; lanes[v] = !lanes[v]; }
    else if (kind === "drawer") st.drawer = true;
    else if (kind === "drawer-close") st.drawer = false;
    else if (kind === "refresh") return refresh(true);
    else return;
    ev.stopPropagation();
    render();
  }
  function onRingHover(ev) {
    var hole = $("pv-ring");
    if (!hole || !hole.hasAttribute("data-default")) return;
    var row = ev.target.closest("[data-ring]");
    if (row) { var p = row.getAttribute("data-ring").split("|"); hole.innerHTML = "<b>" + esc(p[0]) + "</b><span>" + esc(p[1]) + "</span>"; }
    else if (!ev.target.closest(".dss-tr-mtable")) hole.innerHTML = hole.getAttribute("data-default");
  }

  function readHash() {
    var h = {};
    location.hash.replace(/^#/, "").split("&").forEach(function (kv) { var p = kv.split("="); if (p[0]) h[p[0]] = decodeURIComponent(p[1] || ""); });
    if (PV.views[h.view]) st.view = h.view;
    if (h.mode === "day" || h.mode === "all") st.mode = h.mode;
    if (h.ver === "before" || h.ver === "after") st.ver = h.ver;
    if (h.w === "desktop" || h.w === "phone") st.width = h.w;
    if (h.drawer) st.drawer = h.drawer === "1";
    if (h.annos) st.annos = h.annos === "1";
  }
  var resizeTimer = null;
  function later() { clearTimeout(resizeTimer); resizeTimer = setTimeout(placeBadges, 80); }

  readHash();
  $("pv-notes").innerHTML = notesHtml();
  document.querySelector(".pv-bar").addEventListener("click", function (ev) {
    var b = ev.target.closest("[data-ctl]");
    if (!b) return;
    var kind = b.getAttribute("data-ctl"), v = b.getAttribute("data-v");
    if (kind === "view") { if (v === "pricing") st.drawer = true; else { st.view = v; st.drawer = false; } }
    else if (kind === "ver") st.ver = v;
    else if (kind === "width") st.width = v;
    render();
  });
  $("pv-anno").addEventListener("change", function (ev) { st.annos = ev.target.checked; render(); });
  $("pv-refresh").addEventListener("click", function () { refresh(false); });
  $("pv-overlay").addEventListener("click", onPanelClick);
  $("pv-overlay").addEventListener("mouseover", onRingHover);
  $("pv-overlay").addEventListener("toggle", later, true);
  $("pv-overlay").addEventListener("scroll", later, true);
  $("pv-badges").addEventListener("click", function (ev) { var b = ev.target.closest("[data-note]"); if (b) flashNote(b.getAttribute("data-note")); });
  $("pv-notes").addEventListener("click", function (ev) { var b = ev.target.closest("[data-go]"); if (b) goTo(b.getAttribute("data-go")); });
  $("pv-notes").addEventListener("change", function (ev) { if (ev.target.id === "pv-only") $("pv-notes").classList.toggle("only-here", ev.target.checked); });
  document.addEventListener("keydown", function (ev) { if (ev.key === "Escape" && st.drawer) { st.drawer = false; render(); } });
  window.addEventListener("resize", later);
  window.addEventListener("load", later);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(later);
  render();
  window.PV.render = render;
})();
