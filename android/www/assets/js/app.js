/* ==========================================================
   A9代驾小助手 · 应用逻辑
   ========================================================== */
(function () {
  'use strict';

  /* ---------------- 工具 ---------------- */
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var esc = Charts.esc;

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function isoOf(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }
  function todayStr() { return isoOf(new Date()); }
  function parseISO(s) {
    var p = String(s || '').split('-');
    if (p.length < 3) return new Date(NaN);
    return new Date(+p[0], (+p[1]) - 1, +p[2]);
  }
  function monthKeyOf(s) { return String(s || '').slice(0, 7); }
  function thisMonthKey() { var d = new Date(); return d.getFullYear() + '-' + pad(d.getMonth() + 1); }
  function money(n) {
    n = Number(n) || 0;
    var neg = n < 0;
    n = Math.abs(Math.round(n * 100) / 100);
    var parts = String(n).split('.');
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return (neg ? '-' : '') + parts.join('.');
  }
  function totalOf(o) { return (Number(o.amount) || 0) + (Number(o.tip) || 0); }
  function receivedOf(o) { return Math.min(Math.max(Number(o.received) || 0, 0), totalOf(o)); }
  function unpaidOf(o) { return Math.max(0, totalOf(o) - receivedOf(o)); }
  function isPaid(o) { return totalOf(o) <= 0 ? false : unpaidOf(o) <= 0.001; }
  function isPartPaid(o) { return receivedOf(o) > 0 && unpaidOf(o) > 0.001; }
  /** 一单的收款流水（老数据只有一个总额，兜底成一笔） */
  function paymentsOf(o) {
    if (!o) return [];
    if (Array.isArray(o.payments) && o.payments.length) return o.payments;
    var r = receivedOf(o);
    return r > 0 ? [{ id: 'legacy', date: o.paidAt || o.date || '', amount: r }] : [];
  }
  function r2(v) { return Math.round((Number(v) || 0) * 100) / 100; }
  /** 某一天到手的钱 */
  function paidOn(orders, dateStr) {
    var s = 0;
    orders.forEach(function (o) {
      paymentsOf(o).forEach(function (p) { if (p.date === dateStr) s += Number(p.amount) || 0; });
    });
    return r2(s);
  }
  /** 按日期条件汇总收款金额与笔数 */
  function paidWhere(orders, pred) {
    var s = 0, cnt = 0;
    orders.forEach(function (o) {
      paymentsOf(o).forEach(function (p) {
        if (!pred(p.date)) return;
        s += Number(p.amount) || 0;
        cnt++;
      });
    });
    return { sum: r2(s), count: cnt };
  }
  function sum(arr, fn) { return arr.reduce(function (a, b) { return a + fn(b); }, 0); }
  function dayDiff(a, b) {
    var d1 = parseISO(a), d2 = parseISO(b);
    if (isNaN(d1) || isNaN(d2)) return null;
    return Math.round((d1 - d2) / 86400000);
  }
  function mdLabel(iso) { return String(iso || '').slice(5).replace('-', '/'); }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  /** 周期天数 → 人话 */
  function repeatLabel(every) {
    if (every === 7) return '每周';
    if (every === 14) return '每两周';
    if (every === 30) return '每月';
    if (every === 1) return '每天';
    return '每 ' + (every || 0) + ' 天';
  }

  /** 时间戳 → 11-09 08:12 */
  function fmtTime(ts) {
    var d = new Date(ts);
    return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  /** 快照原因 → 人话 */
  function snapReason(r) {
    var map = {
      auto: '自动备份',
      'before-import': '导入前',
      'before-restore': '回滚前',
      'before-reset': '清空前',
      '手动备份': '手动备份',
      import: '导入后'
    };
    return map[r] || '快照';
  }

  /** 相对天数描述 */
  function agoText(ts) {
    var d = Math.floor((Date.now() - ts) / 86400000);
    if (d <= 0) return '今天';
    if (d === 1) return '昨天';
    if (d < 30) return d + ' 天前';
    return Math.floor(d / 30) + ' 个月前';
  }

  var STATUS_TEXT = { todo: '待开打', doing: '进行中', done: '已完成' };
  var APP_VERSION = '1.6.6';

  /* 图表延迟绘制：先挂占位，插入 DOM 后按真实宽度画，保证字号 1:1 不被缩放 */
  var pendingCharts = {};
  var chartState = {};   // 记下每张图的原始数据，点柱子时只重画不清数据

  function chartSlot(id, data, opts) {
    pendingCharts[id] = { data: data, opts: opts || {} };
    return '<div class="chart-slot" data-chart="' + id + '"></div>';
  }

  function drawChart(id) {
    var st = chartState[id];
    var el = document.querySelector('[data-chart="' + id + '"]');
    if (!st || !el) return;
    var w = Math.max(240, Math.round(el.clientWidth || 300));
    var o = {}, k;
    for (k in st.opts) if (Object.prototype.hasOwnProperty.call(st.opts, k)) o[k] = st.opts[k];
    o.w = w;
    o.active = st.active;
    el.innerHTML = Charts.bars(st.data, o);
  }

  /** 点柱子：高亮那根并显示当日金额，再点一次取消 */
  function chartTap(el) {
    var slotEl = el.closest('[data-chart]');
    if (!slotEl) return false;
    var id = slotEl.getAttribute('data-chart');
    var st = chartState[id];
    if (!st) return false;
    var i = parseInt(el.getAttribute('data-bar'), 10);
    if (isNaN(i)) return false;
    st.active = st.active === i ? -1 : i;
    drawChart(id);
    return true;
  }

  var chartRaf = 0;

  /** 跑在纯 JS 环境（测试）时没有真实布局，量不到宽度，就同步画 */
  function isHeadlessDom() {
    try { return /jsdom/i.test(navigator.userAgent || ''); } catch (e) { return false; }
  }

  /* 图表不阻塞切页：要么放到下一帧，且先集中读宽度再集中写入
     —— 原来每张图「读宽度→写 innerHTML→再读下一张」会反复强制重排，是点导航掉帧的主因之一 */
  function paintCharts() {
    var ids = Object.keys(pendingCharts);
    if (!ids.length) return;
    ids.forEach(function (id) {
      chartState[id] = { data: pendingCharts[id].data, opts: pendingCharts[id].opts, active: -1 };
    });
    pendingCharts = {};

    function run() {
      var jobs = ids.map(function (id) {
        var el = document.querySelector('[data-chart="' + id + '"]');
        return { id: id, el: el, w: el ? Math.max(240, Math.round(el.clientWidth || 300)) : 300 };
      });
      jobs.forEach(function (j) {
        var st = chartState[j.id];
        if (!st || !j.el) return;
        var o = {}, k;
        for (k in st.opts) if (Object.prototype.hasOwnProperty.call(st.opts, k)) o[k] = st.opts[k];
        o.w = j.w;
        o.active = st.active;
        j.el.innerHTML = Charts.bars(st.data, o);
      });
    }

    if (isHeadlessDom()) { run(); return; }
    if (chartRaf) cancelAnimationFrame(chartRaf);
    chartRaf = requestAnimationFrame(function () { chartRaf = 0; run(); });
  }

  /* ---------------- UI 状态 ---------------- */
  var ui = {
    tab: 'dashboard',
    q: '',
    cq: '',
    range: '6m',
    fStatus: 'all',
    fPaid: 'all',
    fPlat: 'all',
    fMonth: 'all',
    scroll: { dashboard: 0, orders: 0, customers: 0, stats: 0, settings: 0 }
  };

  var TITLES = {
    dashboard: ['总览', '今天也在赚马内'],
    orders: ['订单', '全部代打记录'],
    customers: ['客户', '回头客与消费档案'],
    stats: ['统计', '收入结构与走势'],
    settings: ['设置', '数据与偏好']
  };

  /* 安全区：Android WebView 里 env(safe-area-inset-*) 不一定生效，这里实测一次并给兜底值 */
  function applySafeArea() {
    var isAndroid = /Android/i.test(navigator.userAgent || '');
    function probe(prop) {
      var d = document.createElement('div');
      d.style.cssText = 'position:fixed;left:0;top:0;width:0;visibility:hidden;pointer-events:none;height:' +
        'env(' + prop + ',0px)';
      document.body.appendChild(d);
      var v = d.offsetHeight || 0;
      d.remove();
      return v;
    }
    var top = probe('safe-area-inset-top');
    var bottom = probe('safe-area-inset-bottom');
    if (isAndroid && top === 0) top = 26;

    // iOS 添加到主屏幕后是全屏（状态栏压在内容上），而 env() 偶发取不到，
    // 那样顶部按钮就会落进状态栏里点不动 —— 这里给个兜底值。
    var ua = navigator.userAgent || '';
    var isIOS = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    var standalone = false;
    try {
      standalone = navigator.standalone === true ||
        (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
    } catch (e) { standalone = false; }
    if (isIOS && standalone && top < 20) top = 47;
    if (isIOS && standalone && bottom < 14) bottom = 34;

    document.documentElement.style.setProperty('--safe-top', top + 'px');
    document.documentElement.style.setProperty('--safe-bottom', bottom + 'px');
  }

  /* ---------------- 提示 ---------------- */
  var toastTimer;
  function toast(msg, good, ms) {
    var t = $('#toast');
    t.textContent = msg;
    t.className = 'toast on' + (good ? ' good' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.className = 'toast'; }, ms || 2100);
  }

  /* ---------------- 弹窗 ---------------- */
  /** 触屏/窄屏：点遮罩不关弹窗，必须点按钮或安卓返回键 */
  function isTouchUX() {
    try {
      if (window.matchMedia && window.matchMedia('(pointer: coarse)').matches) return true;
    } catch (e) { /* 老 WebView 没有 matchMedia */ }
    return window.innerWidth <= 820;
  }

  /** 弹窗打开时压一条历史记录，安卓返回键就能关弹窗（而不是直接退出） */
  var modalHist = false;
  var pendingPops = 0;   // 我们自己 history.back() 产生的 popstate，要吞掉

  function openModal(html, wide) {
    var root = $('#modalRoot');
    root.innerHTML = '<div class="modal' + (wide ? ' wide' : '') + '">' + html + '</div>';
    root.classList.add('on');
    syncAllCsel();

    if (isTouchUX() && !modalHist) {
      try { history.pushState({ a9Modal: 1 }, ''); modalHist = true; } catch (e) { /* 忽略 */ }
    }
    // 只在宽屏锁滚动；手机上锁了会引起视口重排，看起来像闪一下
    if (window.innerWidth > 880) document.body.style.overflow = 'hidden';
    var firstInput = root.querySelector('input,textarea');
    if (firstInput && window.innerWidth > 880) {
      setTimeout(function () {
        // 这 60ms 里用户可能已经自己点进某一格，抢焦点会让人「打了字没反应」
        if (root.contains(document.activeElement)) return;
        var ae = document.activeElement;
        if (ae && ae !== document.body && ae.tagName) return;
        firstInput.focus();
      }, 60);
    }
  }
  function closeModal() {
    var root = $('#modalRoot');
    root.classList.remove('on');
    root.innerHTML = '';
    document.body.style.overflow = '';

    // 关的时候把刚才压的那条历史记录弹掉，避免返回键要多按一次
    if (modalHist) {
      modalHist = false;
      pendingPops++;
      try { history.back(); } catch (e) { pendingPops = 0; }
    }
  }

  /* ---------------- 数据聚合 ---------------- */
  function uniqueCustomers() {
    var seen = {}, out = [];
    Store.orders().forEach(function (o) {
      var n = o.customer || '';
      if (!n || seen[n]) return;
      seen[n] = 1; out.push(n);
    });
    return out;
  }

  function customerGroups(orders) {
    var map = {};
    orders.forEach(function (o) {
      var k = o.customer || '未命名';
      if (!map[k]) map[k] = { name: k, orders: [], total: 0, paid: 0, unpaid: 0, count: 0, last: '' };
      var g = map[k];
      g.orders.push(o);
      g.count++;
      var t = totalOf(o);
      g.total += t;
      g.paid += receivedOf(o);
      g.unpaid += unpaidOf(o);
      if (!g.last || o.date > g.last) g.last = o.date;
    });
    return Object.keys(map).map(function (k) {
      var meta = Store.customerMeta(k);
      map[k].watch = !!meta.watch;
      map[k].pinned = !!meta.pinned;
      map[k].tags = Array.isArray(meta.tags) ? meta.tags : [];
      return map[k];
    }).sort(function (a, b) {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (a.watch !== b.watch) return a.watch ? -1 : 1;
      return b.total - a.total;
    });
  }

  function serviceBreakdown(orders) {
    var m = {};
    orders.forEach(function (o) {
      var k = (o.service || '未分类').trim() || '未分类';
      m[k] = (m[k] || 0) + totalOf(o);
    });
    return Object.keys(m).map(function (k) { return { label: k, value: m[k] }; })
      .sort(function (a, b) { return b.value - a.value; });
  }

  function platformBreakdown(orders) {
    var m = {};
    orders.forEach(function (o) {
      var k = o.platform || '未知';
      m[k] = (m[k] || 0) + 1;
    });
    return Object.keys(m).map(function (k) { return { label: k, value: m[k] }; })
      .sort(function (a, b) { return b.value - a.value; });
  }

  function lastNDays(n) {
    var out = [], d = new Date();
    for (var i = n - 1; i >= 0; i--) {
      var x = new Date(d.getFullYear(), d.getMonth(), d.getDate() - i);
      out.push(isoOf(x));
    }
    return out;
  }

  function lastNMonths(n) {
    var out = [], d = new Date();
    for (var i = n - 1; i >= 0; i--) {
      var y = d.getFullYear(), m = d.getMonth() - i;
      while (m < 0) { m += 12; y--; }
      out.push(y + '-' + pad(m + 1));
    }
    return out;
  }

  /* ---------------- 通用片段 ---------------- */
  function emptyBox(icon, title, desc, btnHtml) {
    return '<div class="empty">' +
      '<div class="e-ico">' + icon + '</div>' +
      '<h4>' + esc(title) + '</h4>' +
      '<p>' + desc + '</p>' +
      (btnHtml ? '<div style="margin-top:18px">' + btnHtml + '</div>' : '') +
      '</div>';
  }
  var ICON_EMPTY = '<svg viewBox="0 0 24 24"><path d="M4 7h16M4 12h10M4 17h7"/></svg>';

  function statusChip(o) {
    var cls = o.status === 'doing' ? 'doing' : o.status === 'done' ? 'done' : 'todo';
    return '<button type="button" class="chip chip-btn ' + cls + '" data-act="status-menu" data-id="' + o.id + '" title="点一下改进度">' +
      '<i class="chip-dot"></i>' + STATUS_TEXT[cls] +
      '<svg class="chip-caret" viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg></button>';
  }

  /** 只重绘某一单的状态徽标（弹窗里的那份不会被 render() 覆盖） */
  function refreshStatusChip(id) {
    var o = Store.getOrder(id);
    if (!o) return;
    var nodes = document.querySelectorAll('[data-act="status-menu"][data-id="' + id + '"]');
    Array.prototype.forEach.call(nodes, function (n) {
      var holder = document.createElement('div');
      holder.innerHTML = statusChip(o);
      var fresh = holder.firstElementChild;
      if (fresh && n.parentNode) n.parentNode.replaceChild(fresh, n);
    });
  }

  /* ---- 进度状态快捷菜单（一级菜单里直接改）---- */
  var statusMenuEl = null;
  function closeStatusMenu() {
    if (statusMenuEl && statusMenuEl.parentNode) statusMenuEl.parentNode.removeChild(statusMenuEl);
    statusMenuEl = null;
  }
  function openStatusMenu(anchor, id) {
    closeStatusMenu();
    var o = Store.getOrder(id);
    if (!o) return;
    var el = document.createElement('div');
    el.className = 'status-menu';
    el.innerHTML = ['todo', 'doing', 'done'].map(function (k) {
      var on = o.status === k;
      return '<button type="button" data-act="set-status" data-id="' + id + '" data-v="' + k + '" data-s="' + k + '" class="' + (on ? 'on' : '') + '">' +
        '<i class="chip-dot"></i><span>' + STATUS_TEXT[k] + '</span>' +
        (on ? '<svg class="ck" viewBox="0 0 24 24"><path d="M20 6L9 17l-5-5"/></svg>' : '') +
        '</button>';
    }).join('') + '<div class="status-menu-tip">' + esc(o.customer) + ' · 改进度</div>';
    document.body.appendChild(el);
    var r = anchor.getBoundingClientRect();
    var mw = el.offsetWidth, mh = el.offsetHeight;
    var left = Math.max(8, Math.min(r.left, window.innerWidth - mw - 8));
    var top = r.bottom + 6;
    if (top + mh > window.innerHeight - 8) top = Math.max(8, r.top - mh - 6);
    el.style.left = left + 'px';
    el.style.top = top + 'px';
    statusMenuEl = el;
  }

  function payChip(o) {
    if (isPaid(o)) return '<span class="chip paid">已收款</span>';
    if (isPartPaid(o)) return '<span class="chip part">已收 ¥' + money(receivedOf(o)) + '</span>';
    return '<span class="chip unpaid">未收款</span>';
  }

  function hbarsHTML(items, opt) {
    opt = opt || {};
    if (!items.length) return '<div style="color:var(--dim-2);font-size:12.5px;padding:8px 0">暂无数据</div>';
    var list = items.slice(0, opt.limit || 8);
    var max = Math.max.apply(null, list.map(function (i) { return i.value; }).concat([1]));
    return list.map(function (it, i) {
      var pct = max > 0 ? (it.value / max * 100) : 0;
      return '<div class="hbar">' +
        '<div class="hbar-l" title="' + esc(it.label) + '">' + esc(it.label) + '</div>' +
        '<div class="hbar-track"><i class="' + (i % 2 ? 'cyan' : '') + '" style="width:' + Math.max(pct, 1.5).toFixed(1) + '%"></i></div>' +
        '<div class="hbar-v">' + esc(it.display != null ? it.display : money(it.value)) + '</div>' +
        '</div>';
    }).join('');
  }

  /* 代打内容快捷标签（含「+ 自定义」） */
  function svcChipsHTML() {
    return Store.settings().services.map(function (t) {
      return '<button type="button" class="chip-pick" data-act="pick-service" data-v="' + esc(t) + '">' + esc(t) + '</button>';
    }).join('') +
      '<button type="button" class="chip-pick add" data-act="add-service-inline">+ 自定义</button>';
  }
  function refreshSvcChips() {
    var box = $('#svcChips');
    if (box) box.innerHTML = svcChipsHTML();
  }

  /* 段位候选：多人上 / 多人下 两套阶梯（无小分段） */
  function datalistOf(id, arr) {
    return '<datalist id="' + id + '">' + arr.map(function (v) {
      return '<option value="' + v + '"></option>';
    }).join('') + '</datalist>';
  }
  function rankDatalistHTML() {
    var all = Store.rankUp.slice();
    Store.rankDown.forEach(function (t) { if (all.indexOf(t) < 0) all.push(t); });
    return datalistOf('rankUp', Store.rankUp) +
      datalistOf('rankDown', Store.rankDown) +
      datalistOf('rankAll', all);
  }

  /* 档位规则：多人 / 擂台 / 代肝 三类不给档，其余（含自己加的自定义项）都能选 */
  function isTierService(name) {
    var s = String(name || '').trim();
    if (!s) return false;
    if (Store.noTierServices.indexOf(s) >= 0) return false;
    if (/多人|擂台|代肝/.test(s)) return false;
    return true;
  }

  /* 代打内容 → 档位显隐、段位候选切换 */
  function syncServiceUI() {
    var svcEl = $('#f_service');
    var svc = svcEl ? svcEl.value.trim() : '';
    var tierEl = $('#f_tier');
    var canTier = isTierService(svc);
    if (tierEl) {
      tierEl.style.display = canTier ? '' : 'none';
      if (!canTier) tierEl.value = '';
      tierEl.classList.toggle('has-val', !!tierEl.value);
    }
    var listId = 'rankAll', ph = '如 钻石';
    if (svc.indexOf('多人上') >= 0) { listId = 'rankUp'; ph = '如 钻石'; }
    else if (svc.indexOf('多人下') >= 0) { listId = 'rankDown'; ph = '如 职业'; }
    ['f_rankFrom', 'f_rankTo'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) { el.setAttribute('list', listId); el.placeholder = ph; }
    });
    applyTemplate();
  }

  /* ---------------- 通用下拉（自定义面板，原生 select 只做数据源） ---------------- */
  var selMenuEl = null;

  /** 把原生 select 包一层：视觉交给按钮，值仍由 select 提供（读 .value / change 都照旧） */
  function cselWrap(inner, id, extra, btnExtra) {
    return '<div class="csel' + (extra ? ' ' + extra : '') + '" data-for="' + id + '">' + inner +
      '<button type="button" class="sel csel-btn' + (btnExtra ? ' ' + btnExtra : '') + '"' +
      ' data-act="open-sel" data-for="' + id + '" aria-haspopup="listbox">' +
      '<span class="csel-v"></span></button></div>';
  }

  function syncCsel(id) {
    var sel = document.getElementById(id);
    if (!sel) return;
    var wrap = document.querySelector('.csel[data-for="' + id + '"]');
    if (!wrap) return;
    var lab = wrap.querySelector('.csel-v');
    var opt = sel.options[sel.selectedIndex];
    if (lab) lab.textContent = opt ? opt.textContent : '—';
    var btn = wrap.querySelector('.csel-btn');
    if (btn) btn.classList.toggle('has-val', sel.classList.contains('has-val'));
  }

  function syncAllCsel() {
    Array.prototype.forEach.call(document.querySelectorAll('.csel'), function (w) {
      syncCsel(w.getAttribute('data-for'));
    });
  }

  function closeSelMenu() {
    if (selMenuEl && selMenuEl.parentNode) selMenuEl.parentNode.removeChild(selMenuEl);
    selMenuEl = null;
  }

  var CHECK_SVG = '<svg class="ck" viewBox="0 0 24 24"><path d="M20 6L9 17l-5-5"/></svg>';

  function openSelMenu(btn, id) {
    // 同一按钮再点一次 = 收起（先记下再关，否则永远重开，表现为「闪一下又冒出来」）
    var same = !!(selMenuEl && selMenuEl.getAttribute('data-sel-for') === id);
    closeSelMenu();
    if (same) return;

    var sel = document.getElementById(id);
    if (!sel) return;

    var el = document.createElement('div');
    el.className = 'sel-menu';
    el.setAttribute('data-sel-for', id);
    el.setAttribute('role', 'listbox');
    el.innerHTML = Array.prototype.map.call(sel.options, function (o) {
      var on = o.value === sel.value;
      return '<button type="button" class="sel-o' + (on ? ' on' : '') + '" role="option"' +
        ' data-act="pick-sel" data-for="' + id + '" data-v="' + esc(o.value) + '">' +
        '<span>' + esc(o.textContent) + '</span>' + (on ? CHECK_SVG : '') + '</button>';
    }).join('');
    document.body.appendChild(el);

    var r = btn.getBoundingClientRect();
    el.style.minWidth = Math.round(r.width) + 'px';
    var mw = el.offsetWidth, mh = el.offsetHeight;
    var left = Math.max(8, Math.min(r.left, window.innerWidth - mw - 8));
    var top = r.bottom + 6;
    if (top + mh > window.innerHeight - 8) top = Math.max(8, r.top - mh - 6);
    el.style.left = left + 'px';
    el.style.top = top + 'px';
    selMenuEl = el;
  }

  /* ---------------- 客户名候选（自己画，不用原生 datalist） ---------------- */
  var sugIdx = -1;

  function custCandidates(q) {
    var ql = String(q || '').trim().toLowerCase();
    if (!ql) return [];
    var seen = {}, out = [];
    var sorted = Store.orders().slice().sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? 1 : -1;
      return (b.createdAt || 0) - (a.createdAt || 0);
    });
    sorted.forEach(function (o) {
      var n = (o.customer || '').trim();
      if (!n || seen[n]) return;
      var m = Store.customerMeta(n);
      if (ql) {
        var hay = [n, m.phone, m.wechat, m.qq, m.account].join(' ').toLowerCase();
        if (hay.indexOf(ql) < 0) return;
      }
      seen[n] = 1;
      out.push({ name: n, phone: m.phone || '', last: o.date });
    });
    // 手机上只显示 4 条，避免面板太高压到下面的字段
    var maxN = (typeof window !== 'undefined' && window.innerWidth <= 560) ? 4 : 6;
    return out.slice(0, maxN);
  }

  /** 段位候选（从预设里筛，不用原生 datalist） */
  function rankOptions() {
    var seen = {}, out = [];
    Store.rankUp.concat(Store.rankDown).forEach(function (n) {
      if (!n || seen[n]) return;
      seen[n] = 1; out.push(n);
    });
    return out;
  }

  function hideRankSug(input) {
    if (!input || !input.parentNode) return;
    var box = input.parentNode.querySelector('.sug');
    if (box) { box.classList.remove('on'); box.innerHTML = ''; }
  }

  function renderRankSug(input) {
    if (!input || !input.parentNode) return;
    var box = input.parentNode.querySelector('.sug');
    if (!box) return;
    var q = String(input.value || '').trim().toLowerCase();
    if (!q) { hideRankSug(input); return; }

    var list = rankOptions().filter(function (n) {
      return n.toLowerCase().indexOf(q) >= 0 && n !== input.value;
    }).slice(0, 5);
    if (!list.length) { hideRankSug(input); return; }

    box.innerHTML = list.map(function (n) {
      return '<div class="sug-i" data-act="pick-rank" data-v="' + esc(n) + '">' +
        '<span class="sug-name">' + esc(n) + '</span></div>';
    }).join('');
    box.classList.add('on');
  }

  function renderCustSug() {
    var box = $('#custSug'), inp = $('#f_customer');
    if (!box || !inp) return;
    var list = custCandidates(inp.value);
    if (!list.length) { hideCustSug(); return; }

    if (sugIdx >= list.length) sugIdx = -1;
    box.innerHTML = list.map(function (c, i) {
      var meta = [];
      if (c.phone) meta.push(c.phone);
      if (c.last) meta.push(mdLabel(c.last) + ' 下过单');
      return '<div class="sug-i' + (i === sugIdx ? ' on' : '') + '" data-act="pick-cust" data-v="' + esc(c.name) + '">' +
        '<span class="sug-name">' + esc(c.name) + '</span>' +
        '<span class="sug-meta">' + esc(meta.join(' · ')) + '</span></div>';
    }).join('');
    box.classList.add('on');
  }

  function hideCustSug() {
    var box = $('#custSug');
    if (box) box.classList.remove('on');
    sugIdx = -1;
  }

  /* ---------------- 老客默认端 ---------------- */
  /** 某个客户最常用的平台（并列取最近一单），以及该平台最近一次的渠道 */
  function customerDefaults(name) {
    if (!name) return null;
    var list = Store.orders().filter(function (o) { return (o.customer || '') === name && o.platform; });
    if (!list.length) return null;

    list.sort(function (a, b) {
      if (a.date !== b.date) return a.date < b.date ? 1 : -1;
      return (b.createdAt || 0) - (a.createdAt || 0);
    });

    var cnt = {};
    list.forEach(function (o) { cnt[o.platform] = (cnt[o.platform] || 0) + 1; });

    var best = list[0].platform;               // 并列时保留「最近用过」的那个
    Object.keys(cnt).forEach(function (p) {
      if (cnt[p] > cnt[best]) best = p;
    });

    var channel = '';
    for (var i = 0; i < list.length; i++) {
      if (list[i].platform === best && list[i].channel) { channel = list[i].channel; break; }
    }
    return { platform: best, channel: channel };
  }

  /** 客户填好后，把平台/渠道自动选成他常用的那个（手改过就不动） */
  function applyCustomerPlatform() {
    var cEl = $('#f_customer'), pEl = $('#f_platform');
    if (!cEl || !pEl) return;
    if (pEl.dataset.touched) return;

    var name = String(cEl.value || '').trim();
    if (pEl.__autoFor === name) return;
    pEl.__autoFor = name;

    var tag = $('#platAuto');
    if (!name) { if (tag) tag.style.display = 'none'; return; }

    var d = customerDefaults(name);
    if (!d) { if (tag) tag.style.display = 'none'; return; }

    pEl.value = d.platform;

    var chEl = $('#f_channel');
    var wrap = document.getElementById('f_channelWrap');
    var isAndroid = d.platform === '安卓';
    if (wrap) wrap.style.display = isAndroid ? '' : 'none';
    if (chEl) {
      chEl.value = (isAndroid && d.channel && Store.channels().indexOf(d.channel) >= 0) ? d.channel : '';
    }
    if (tag) tag.style.display = '';
    syncCsel('f_platform');
    syncCsel('f_channel');
  }

  /* 常用价：金额空着的时候自动带出 */
  function applyTemplate() {
    var svcEl = $('#f_service'), amtEl = $('#f_amount');
    if (!svcEl || !amtEl) return;
    if (amtEl.value && !amtEl.dataset.auto) return;
    var tierEl = $('#f_tier');
    var tier = (tierEl && tierEl.style.display !== 'none') ? tierEl.value : '';
    var tpl = Store.findTemplate(svcEl.value.trim(), tier);
    if (tpl && tpl.amount > 0) {
      amtEl.value = tpl.amount;
      amtEl.dataset.auto = '1';
    } else if (amtEl.dataset.auto) {
      amtEl.value = '';
      delete amtEl.dataset.auto;
    }
  }

  function tierTag(v) {
    return v ? '<span class="tier-tag">' + esc(v) + '</span>' : '';
  }

  /* ==========================================================
     视图：总览
     ========================================================== */
  /** 首页顶部的备份提醒：超过 7 天（或从没）导出过就显示 */
  function backupBannerHTML() {
    var st = Store.settings();
    var last = st.lastExportAt || 0;
    var days = last ? Math.floor((Date.now() - last) / 86400000) : -1;
    if (last && days < 7) return '';
    var txt = last ? ('已 ' + days + ' 天没导出备份') : '还没导出过备份';
    return '<div class="bak-bar">' +
      '<div class="bak-ico">!</div>' +
      '<div class="bak-main"><div class="bak-t">数据只在这台设备上 · ' + txt + '</div>' +
      '<div class="bak-s">清缓存、换手机、系统清理都可能让它消失。导出一次就有个文件兜底。</div></div>' +
      '<button class="btn btn-primary btn-sm" data-act="export-json">导出备份</button></div>';
  }

  function viewDashboard() {
    var orders = Store.orders();
    if (!orders.length) {
      return '<div class="card" style="padding:0">' + emptyBox(
        ICON_EMPTY,
        '还没有记录，先记第一单',
        '客户昵称、代打内容、金额，三样填完就能存。<br>数据只存在这台设备上，不会传到任何地方。',
        '<button class="btn btn-primary" data-act="new-order">' +
        '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg><span>记第一单</span></button>'
      ) + '</div>';
    }

    var mk = thisMonthKey();
    var mOrders = orders.filter(function (o) { return monthKeyOf(o.date) === mk; });
    // 收款按「钱到手那天」算，跨月收的钱不会算到接单那个月
    var mPaid = paidWhere(orders, function (d) { return monthKeyOf(d) === mk; }).sum;
    var unpaid = sum(orders, unpaidOf);
    var doing = orders.filter(function (o) { return o.status === 'doing'; });
    var todo = orders.filter(function (o) { return o.status === 'todo'; });
    var today = todayStr();
    var todaySum = paidOn(orders, today);

    /* KPI */
    var kpis = '<div class="grid kpis">' +
      '<div class="kpi"><div class="kpi-label"><i class="dot"></i>本月已收</div>' +
      '<div class="kpi-value" style="color:var(--accent-2)"><span class="cur">¥</span>' + money(mPaid) + '</div>' +
      '<div class="kpi-foot">本月 <b>' + mOrders.length + '</b> 单</div></div>' +

      '<div class="kpi k-amber"><div class="kpi-label"><i class="dot"></i>待收金额</div>' +
      '<div class="kpi-value"><span class="cur">¥</span>' + money(unpaid) + '</div>' +
      '<div class="kpi-foot">' + (unpaid > 0 ? '这笔钱还没到账' : '账款已清') + '</div></div>' +

      '<div class="kpi k-cyan"><div class="kpi-label"><i class="dot"></i>在打单子</div>' +
      '<div class="kpi-value plain">' + (doing.length + todo.length) + ' <span style="font-size:14px;color:var(--dim-2);font-weight:400">单</span></div>' +
      '<div class="kpi-foot">待开打 <b>' + todo.length + '</b> · 进行中 <b>' + doing.length + '</b></div></div>' +

      '<div class="kpi k-green"><div class="kpi-label"><i class="dot"></i>今日进账</div>' +
      '<div class="kpi-value"><span class="cur">¥</span>' + money(todaySum) + '</div>' +
      '<div class="kpi-foot">累计 <b>' + orders.length + '</b> 单 · 已收 ¥' + money(sum(orders, receivedOf)) + '</div></div>' +
      '</div>';

    /* 提醒 */
    // 待定（还没定价）的单单独拎出来，不管它是什么状态，都得处理
    var pendingOnes = orders.filter(function (o) { return isPendingOrder(o); });
    var overdue = orders.filter(function (o) {
      return !isPendingOrder(o) && o.status !== 'done' && o.due && o.due < today;
    });
    var dueSoon = orders.filter(function (o) {
      if (isPendingOrder(o) || o.status === 'done' || !o.due) return false;
      var d = dayDiff(o.due, today);
      return d !== null && d >= 0 && d <= 3;
    });
    var owedDone = orders.filter(function (o) {
      return !isPendingOrder(o) && o.status === 'done' && unpaidOf(o) > 0;
    });

    var alerts = '';
    pendingOnes.forEach(function (o) {
      alerts += '<div class="alert-item" data-act="open-settle" data-id="' + o.id + '">' +
        '<div class="alert-ico amber">?</div><div class="alert-main">' +
        '<div class="alert-t">' + esc(o.customer) + ' 这单还没定价</div>' +
        '<div class="alert-s">' + esc(o.date) + ' · ' + esc(o.service || '代打') +
        (o.result ? ' · ' + esc(o.result) : '') + '</div></div>' +
        '<span class="chip amber">填金额</span></div>';
    });
    overdue.forEach(function (o) {
      var d = Math.abs(dayDiff(o.due, today));
      alerts += '<div class="alert-item" data-act="open-order" data-id="' + o.id + '">' +
        '<div class="alert-ico red">!</div><div class="alert-main">' +
        '<div class="alert-t">' + esc(o.customer) + ' 已逾期 ' + d + ' 天</div>' +
        '<div class="alert-s">' + esc(o.service || '代打') + ' · 截止 ' + esc(o.due) + '</div></div>' +
        '<span class="chip over">催一下</span></div>';
    });
    dueSoon.forEach(function (o) {
      var d = dayDiff(o.due, today);
      alerts += '<div class="alert-item" data-act="open-order" data-id="' + o.id + '">' +
        '<div class="alert-ico amber">◷</div><div class="alert-main">' +
        '<div class="alert-t">' + esc(o.customer) + ' ' + (d === 0 ? '今天到期' : '还剩 ' + d + ' 天') + '</div>' +
        '<div class="alert-s">' + esc(o.service || '代打') + ' · 截止 ' + esc(o.due) + '</div></div>' +
        '<span class="chip ' + (d === 0 ? 'over' : 'unpaid') + '">' + (d === 0 ? '今天' : d + '天') + '</span></div>';
    });
    owedDone.forEach(function (o) {
      alerts += '<div class="alert-item" data-act="open-order" data-id="' + o.id + '">' +
        '<div class="alert-ico cyan">¥</div><div class="alert-main">' +
        '<div class="alert-t">' + esc(o.customer) + ' 还差 ¥' + money(unpaidOf(o)) + ' 没结</div>' +
        '<div class="alert-s">' + esc(o.date) + ' · ' + esc(o.service || '代打') + '</div></div>' +
        '<span class="chip unpaid">待收</span></div>';
    });
    if (!alerts) alerts = '<div style="color:var(--dim-2);font-size:12.5px;padding:6px 0">没有需要处理的，节奏很稳。</div>';

    /* 近 14 天（按收款日期） */
    var days = lastNDays(14);
    var dayItems = days.map(function (d) {
      var v = paidOn(orders, d);
      return { label: mdLabel(d), value: v };
    });
    var dayTotal = sum(dayItems, function (i) { return i.value; });

    /* 项目分布 */
    var svc = serviceBreakdown(orders);
    var donutItems = svc.slice(0, 6).map(function (i, idx) { return { label: i.label, value: i.value, color: Charts.palette[idx % 10] }; });
    var svcTotal = sum(svc, function (i) { return i.value; });
    var legend = donutItems.map(function (i) {
      var pct = svcTotal > 0 ? (i.value / svcTotal * 100) : 0;
      return '<span class="legend-i" style="color:' + i.color + '"><i class="legend-dot"></i>' +
        '<span style="color:var(--dim)">' + esc(i.label) + '</span><b>' + pct.toFixed(0) + '%</b></span>';
    }).join('');

    /* 进行中进度：全部待处理单（待打开 + 进行中），不再截断 */
    var active = orders.filter(function (o) { return o.status !== 'done'; });
    var activeHtml = active.map(function (o) {
      var p = null;
      if (o.due) {
        var s = parseISO(o.date), e = parseISO(o.due), now = new Date();
        var span = e - s;
        p = span > 0 ? Math.max(0, Math.min(100, (now - s) / span * 100)) : 100;
      }
      var dleft = o.due ? dayDiff(o.due, today) : null;
      var rankTxt = (o.rankFrom || o.rankTo)
        ? '<div class="rank-line">' + esc(o.rankFrom || '—') + ' <span class="arrow">→</span> ' + esc(o.rankTo || '—') + '</div>' : '';
      return '<div class="mini-row" data-act="open-order" data-id="' + o.id + '">' +
        '<div style="flex:1;min-width:0">' +
        '<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">' +
        '<span style="font-size:13.5px;font-weight:600">' + esc(o.customer) + '</span>' +
        statusChip(o) + (unpaidOf(o) > 0 ? '<span class="chip unpaid">欠 ¥' + money(unpaidOf(o)) + '</span>' : '') +
        '</div>' +
        '<div class="or-sub" style="margin-top:3px">' + esc(o.service || '代打') + tierTag(o.tier) +
        (o.platform ? ' · ' + esc(o.platform) : '') +
        (o.result ? ' · ' + esc(o.result) : '') +
        (isPendingOrder(o) ? ' · 待结算' : '') + '</div>' +
        rankTxt +
        (p !== null ? '<div class="prog-wrap"><div class="prog ' + (dleft !== null && dleft < 0 ? '' : 'cyan') + '"><i style="width:' + p.toFixed(0) + '%' + (dleft !== null && dleft < 0 ? ';background:linear-gradient(90deg,#ff4d6a,#ff8a9c)' : '') + '"></i></div></div>' : '') +
        '</div>' +
        '<div style="text-align:right;flex:0 0 auto;margin-left:12px">' +
        '<div class="or-amount">¥' + money(totalOf(o)) + '</div>' +
        (o.due ? '<div style="font-size:11px;color:' + (dleft < 0 ? 'var(--red)' : dleft <= 3 ? 'var(--amber)' : 'var(--dim-2)') + ';margin-top:4px">' +
          (dleft < 0 ? '逾期 ' + Math.abs(dleft) + ' 天' : dleft === 0 ? '今天到期' : '剩 ' + dleft + ' 天') + '</div>' : '') +
        '</div></div>';
    }).join('') || '<div style="color:var(--dim-2);font-size:12.5px;padding:6px 0">手上没有在打的单子。</div>';

    return backupBannerHTML() + kpis +
      '<div class="grid two-col" style="margin-top:14px">' +
      '<div class="card card-scroll"><div class="card-h"><h3>在打进度</h3><div class="spacer"></div>' +
      '<span class="card-h-sub">' + active.length + ' 单</span></div>' +
      '<div class="scroll-wrap"><div class="scroll-body">' + activeHtml + '</div>' +
      '<div class="scroll-thumb"></div></div></div>' +

      '<div class="card card-scroll"><div class="card-h"><h3>需要处理</h3><div class="spacer"></div>' +
      '<span class="chip soft">' + (overdue.length + dueSoon.length + owedDone.length + pendingOnes.length) + '</span></div>' +
      '<div class="scroll-wrap"><div class="scroll-body">' + alerts + '</div>' +
      '<div class="scroll-thumb"></div></div></div></div>' +

      '<div class="grid two-col" style="margin-top:14px">' +
      '<div class="card"><div class="card-h"><h3>近 14 天进账</h3>' +
      '<span class="card-h-sub">按收款日 · 合计 ¥' + money(dayTotal) + '</span><div class="spacer"></div>' +
      '<button class="btn btn-sm btn-ghost" data-tab="stats">看统计</button></div>' +
      chartSlot('day', dayItems, { height: 190 }) + '</div>' +

      '<div class="card"><div class="card-h"><h3>项目占比</h3><div class="spacer"></div>' +
      '<span class="card-h-sub">按金额</span></div>' +
      Charts.donut(donutItems, { size: 186, centerValue: '¥' + money(svcTotal), centerLabel: '总流水' }) +
      '<div class="legend">' + legend + '</div></div></div>';
  }

  /* ==========================================================
     视图：订单
     ========================================================== */
  function filteredOrders() {
    var orders = Store.orders().slice();
    var q = ui.q.trim().toLowerCase();
    return orders.filter(function (o) {
      if (ui.fStatus === 'pending') {
        if (!isPendingOrder(o)) return false;
      } else if (ui.fStatus !== 'all' && o.status !== ui.fStatus) {
        return false;
      }
      if (ui.fPaid === 'paid' && !isPaid(o)) return false;
      if (ui.fPaid === 'unpaid' && unpaidOf(o) <= 0) return false;
      if (ui.fPlat !== 'all' && o.platform !== ui.fPlat) return false;
      if (ui.fMonth !== 'all' && monthKeyOf(o.date) !== ui.fMonth) return false;
      if (q) {
        var cm = Store.customerMeta(o.customer);
        var hay = (o.customer + ' ' + o.service + ' ' + (o.tier || '') + ' ' + o.note + ' ' +
          o.rankFrom + ' ' + o.rankTo + ' ' + o.platform + ' ' + (o.channel || '') + ' ' +
          (cm.phone || '') + ' ' + (cm.wechat || '') + ' ' + (cm.qq || '') + ' ' + (cm.account || '')).toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    }).sort(function (a, b) {
      if (!!a.pinned !== !!b.pinned) return a.pinned ? -1 : 1;
      if (a.date !== b.date) return a.date < b.date ? 1 : -1;
      return (b.createdAt || 0) - (a.createdAt || 0);
    });
  }

  /** 这单是不是「价格待定」（兼容上一版按档位报价但没结算的单） */
  function isPendingOrder(o) {
    if (!o) return false;
    if (o.pending === true) return true;
    return !!(o.quote && o.quote.length && o.settled === false);
  }

  /** 在订单列表里直接填 / 改成绩 */
  function openResultEditor(id) {
    var o = Store.getOrder(id);
    if (!o) return;
    openModal(
      '<div class="modal-h"><h3>成绩</h3><div class="spacer"></div>' +
      '<button class="icon-btn" data-act="close-modal"><svg viewBox="0 0 24 24"><path d="M18 6L6 18M6 6l12 12"/></svg></button></div>' +
      '<div class="modal-b">' +
      '<div class="set-s" style="margin-bottom:10px">' + esc(o.customer) + ' · ' + esc(o.service || '代打') + '</div>' +
      '<input class="inp" id="resultInput" autocomplete="off" spellcheck="false"' +
      ' placeholder="第 37 名 / 前 8% / 12800 分" value="' + esc(o.result || '') + '">' +
      '<div class="set-s" style="margin-top:8px">填不填都行，填了回头对账有据可查。</div>' +
      '</div>' +
      '<div class="modal-f"><button class="btn" data-act="close-modal">取消</button>' +
      '<button class="btn btn-primary" data-act="save-result" data-id="' + o.id + '">保存</button></div>'
    );
    var el = $('#resultInput');
    if (el) { el.focus(); try { el.select(); } catch (e) { } }
  }

  /** 待定单结算：只填金额就完事 */
  function openSettlePanel(id) {
    var o = Store.getOrder(id);
    if (!o) return;
    openModal(
      '<div class="modal-h"><h3>结算</h3><div class="spacer"></div>' +
      '<button class="icon-btn" data-act="close-modal"><svg viewBox="0 0 24 24"><path d="M18 6L6 18M6 6l12 12"/></svg></button></div>' +
      '<div class="modal-b">' +
      '<div class="set-s" style="margin-bottom:10px">' + esc(o.customer) + ' · ' + esc(o.service || '代打') +
      (o.result ? ' · ' + esc(o.result) : '') + '</div>' +
      '<div class="field" style="margin-bottom:0"><label>这单多少钱（元）</label>' +
      '<input type="number" inputmode="decimal" step="0.01" class="inp mono" id="settleAmt" placeholder="0"></div>' +
      '<div class="field" style="margin-top:12px;margin-bottom:0"><label>顺手收了（元，选填）</label>' +
      '<input type="number" inputmode="decimal" step="0.01" class="inp mono" id="settlePaid" placeholder="0">' +
      '<div class="set-s" style="margin-top:6px;font-size:11.5px">填了就记成今天的一笔收款，不填只定价。</div></div>' +
      '</div>' +
      '<div class="modal-f"><button class="btn" data-act="close-modal">取消</button>' +
      '<button class="btn btn-primary" data-act="do-settle" data-id="' + o.id + '">结算并保存</button></div>'
    );
    var el = $('#settleAmt');
    if (el) el.focus();
  }

  /* ==========================================================
     快速记一单：只需要一个金额，客户名/代打内容之后再补
     ========================================================== */
  var quickAmt = '';

  /** 最近用得多的小额做成快捷块；不够就用常见价兜底 */
  function frequentAmounts() {
    var cnt = {};
    Store.orders().slice().sort(function (a, b) {
      return (b.createdAt || 0) - (a.createdAt || 0);
    }).slice(0, 60).forEach(function (o) {
      if (isPendingOrder(o)) return;
      var t = totalOf(o);
      if (t > 0) cnt[t] = (cnt[t] || 0) + 1;
    });
    var out = Object.keys(cnt).map(function (k) { return { v: +k, n: cnt[k] }; })
      .sort(function (a, b) { return b.n - a.n || b.v - a.v; })
      .slice(0, 4).map(function (x) { return x.v; });
    [20, 50, 100, 200].forEach(function (v) {
      if (out.length < 4 && out.indexOf(v) < 0) out.push(v);
    });
    return out.slice(0, 4);
  }

  function renderQuickAmount() {
    var num = $('#qkNum');
    var go = $('#qkGo');
    if (!num) return;
    var shown = quickAmt === '' ? '0' : quickAmt;
    if (shown !== num.textContent) {
      num.textContent = shown;
      num.classList.remove('bump');
      void num.offsetWidth;   // 强制重排，让动效每次都重新播
      num.classList.add('bump');
    }
    num.classList.toggle('zero', shown === '0');
    var v = Math.round((parseFloat(quickAmt) || 0) * 100) / 100;
    if (go) {
      go.disabled = v <= 0;
      go.textContent = v > 0 ? '记下 ¥' + money(v) : '记下这一单';
    }
  }

  function quickPush(k) {
    if (k === 'del') {
      quickAmt = quickAmt.slice(0, -1);
    } else if (k === '.') {
      if (quickAmt.indexOf('.') >= 0) return;
      if (!quickAmt) quickAmt = '0';
      quickAmt += '.';
    } else {
      var parts = quickAmt.split('.');
      if (parts.length > 1) {
        if (parts[1].length >= 2) return;   // 最多两位小数
      } else if (parts[0].length >= 6) {
        return;                              // 整数最多六位
      }
      if (quickAmt === '0') quickAmt = '';
      quickAmt += k;
    }
    renderQuickAmount();
  }

  function openQuickOrder() {
    quickAmt = '';
    var chips = frequentAmounts();
    var keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '.', '0', 'del'];
    var keysHTML = keys.map(function (k) {
      if (k === 'del') {
        return '<button type="button" class="qk-key fn" data-k="del" aria-label="退格">' +
          '<svg viewBox="0 0 24 24"><path d="M21 5H9.5L3.5 12l6 7H21a1 1 0 001-1V6a1 1 0 00-1-1z"/>' +
          '<path d="M17.5 9.5l-5 5M12.5 9.5l5 5"/></svg></button>';
      }
      return '<button type="button" class="qk-key" data-k="' + k + '">' + k + '</button>';
    }).join('');

    openModal(
      '<div class="qk-wrap">' +
      '<div class="qk-bar"></div>' +
      '<div class="qk-top"><h3>快速记一单</h3><div class="spacer"></div>' +
      '<button type="button" class="close" data-act="close-modal" aria-label="关闭">' +
      '<svg viewBox="0 0 24 24"><path d="M18 6L6 18M6 6l12 12"/></svg></button></div>' +
      '<div class="qk-amt"><span class="qk-cur">¥</span><span class="qk-num zero" id="qkNum">0</span></div>' +
      '<div class="qk-tip" id="qkTip">只填金额就行，客户名和代打内容之后再补</div>' +
      '<div class="qk-chips">' + chips.map(function (v) {
        return '<button type="button" class="qk-chip" data-amt="' + v + '">¥' + money(v) + '</button>';
      }).join('') + '</div>' +
      '<div class="qk-keys">' + keysHTML + '</div>' +
      '<button type="button" class="qk-go" id="qkGo" data-act="quick-save" disabled>记下这一单</button>' +
      '</div>'
    );
    var m = document.querySelector('#modalRoot .modal');
    if (m) m.classList.add('modal-quick');
    renderQuickAmount();
  }

  function orderRowHTML(o) {
    var t = totalOf(o);
    var recv = receivedOf(o);
    var unpaid = unpaidOf(o);
    // 价格待定的单：还没定价，金额显示「待定」
    var isPending = isPendingOrder(o);
    var rankTxt = '';
    if (o.rankFrom || o.rankTo) {
      rankTxt = '<span class="sep">·</span>' + esc(o.rankFrom || '') + (o.rankFrom && o.rankTo ? ' → ' : '') + esc(o.rankTo || '');
    }
    var dueTxt = '';
    if (o.status !== 'done' && o.due) {
      var d = dayDiff(o.due, todayStr());
      var cls = d < 0 ? 'over' : d <= 3 ? 'unpaid' : 'soft';
      dueTxt = '<span class="chip ' + cls + '" style="margin-left:6px">' + (d < 0 ? '逾期' : d === 0 ? '今天' : d + '天') + '</span>';
    }
    // 收款状态：绿色「已收」永远显眼，未收/欠款跟在后面
    var payChips = '';
    if (recv > 0) {
      payChips += '<span class="chip paid">已收' + (unpaid > 0 ? ' ¥' + money(recv) : '') + '</span>';
    }
    if (unpaid > 0) {
      payChips += '<span class="chip ' + (isPartPaid(o) ? 'part' : 'unpaid') + '">' +
        (isPartPaid(o) ? '欠 ¥' + money(unpaid) : '未收') + '</span>';
    }
    return '<div class="order-row order-grid' + (o.pinned ? ' is-pinned' : '') + '" data-act="open-order" data-id="' + o.id + '">' +
      '<div class="or-main"><div class="or-name">' + (o.customer === '未命名客户'
        ? '<span class="or-unnamed" title="还没填客户名，点这一单补上">未命名</span>'
        : esc(o.customer)) +
      (o.repeat ? ' <span class="chip soft" title="' + repeatLabel(o.repeat.every) + '自动生成">' + repeatLabel(o.repeat.every) + '</span>' : '') +
      (isPending ? ' <span class="chip amber" title="还没定价，结算后填金额">待结算</span>' : '') +
      (payChips ? ' ' + payChips : '') + dueTxt + '</div>' +
      '<div class="or-sub">' + esc(o.service || '代打') + tierTag(o.tier) + rankTxt +
      '<span class="sep">·</span>' +
      '<button type="button" class="or-result-btn' + (o.result ? '' : ' empty') + '"' +
      ' data-act="edit-result" data-id="' + o.id + '" title="点一下填成绩">' +
      (o.result ? esc(o.result) : '+ 成绩') + '</button>' +
      (o.note ? '<span class="sep">·</span>' + esc(o.note) : '') + '</div></div>' +
      '<div class="or-meta"><span class="plat' + (o.platform ? '' : ' is-empty') + '">' +
      esc(o.platform || '未填') + (o.channel ? ' · ' + esc(o.channel) : '') + '</span>' + mdLabel(o.date) + '</div>' +
      '<div class="or-status">' + statusChip(o) + '</div>' +
      '<div class="or-amount is-tap ' + (t > 0 ? '' : 'muted') + '" data-act="' + (isPending ? 'open-settle' : 'pay-panel') + '" data-id="' + o.id + '"' +
      ' title="' + (isPending ? '点这里填金额结算' : '点这里记一笔收款') + '">' +
      (isPending ? '<span class="or-pending">待定</span>' : ('¥' + money(t) + (o.tip > 0 ? '<span class="tip">含加急 ¥' + money(o.tip) + '</span>' : ''))) +
      '</div>' +
      '<div class="or-actions">' +
      '<button class="icon-btn pin' + (o.pinned ? ' on' : '') + '" title="' + (o.pinned ? '取消置顶' : '置顶这单') + '" data-act="toggle-order-pin" data-id="' + o.id + '">' +
      '<svg viewBox="0 0 24 24" style="stroke-width:2"><path d="M9 3.4h6l-1 4.9 3 2.7H7l3-2.7-1-4.9z"/><path d="M12 11v9.6"/></svg></button>' +
      '<button class="icon-btn ok" title="' + (receivedOf(o) > 0 ? '改为未收款' : '标记全部收款') + '" data-act="toggle-paid" data-id="' + o.id + '">' +
      '<svg viewBox="0 0 24 24"><path d="M20 6L9 17l-5-5"/></svg></button>' +
      '<button class="icon-btn del" title="删除" data-act="del-order" data-id="' + o.id + '">' +
      '<svg viewBox="0 0 24 24"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/></svg></button>' +
      '</div></div>';
  }

  /* 订单列表分片渲染：一次塞 40 多行会在低端机上明显卡一下（innerHTML 解析 + 布局都在主线程）。
     先铺满一屏（14 行），剩下的按帧追加，切页动画就能立刻跑起来。 */
  var listSeq = 0;
  var ORDER_FIRST = 14, ORDER_STEP = 18;

  /* 补剩余列表：优先等浏览器空闲（不跟切页动画抢帧），不支持就退回下一帧 */
  function whenIdle(fn) {
    if (typeof window.requestIdleCallback === 'function') {
      return window.requestIdleCallback(fn, { timeout: 220 });
    }
    return requestAnimationFrame(fn);
  }

  function refreshOrderList() {
    var list = filteredOrders();
    var wrap = $('#orderList');
    if (!wrap) return;
    var seq = ++listSeq;
    if (!list.length) {
      wrap.innerHTML = '<div class="empty" style="padding:44px 20px"><div class="e-ico">' + ICON_EMPTY + '</div>' +
        '<h4>没有符合条件的记录</h4><p>换个筛选条件，或者记一单新的。</p></div>';
    } else {
      // 注意：先 slice 再 map —— 只拼首屏那几行，别把几百行的字符串白拼一遍
      if (isHeadlessDom() || list.length <= ORDER_FIRST) {
        wrap.innerHTML = list.map(orderRowHTML).join('');
      } else {
        wrap.innerHTML = list.slice(0, ORDER_FIRST).map(orderRowHTML).join('');
        var i = ORDER_FIRST;
        var pump = function () {
          if (seq !== listSeq) return;                  // 期间又渲染过一次，这批作废
          var el = document.getElementById('orderList');
          if (!el) return;
          el.insertAdjacentHTML('beforeend', list.slice(i, i + ORDER_STEP).map(orderRowHTML).join(''));
          i += ORDER_STEP;
          if (i < list.length) whenIdle(pump);
        };
        requestAnimationFrame(pump);
      }
    }
    var paid = sum(list, receivedOf);
    var all = sum(list, totalOf);
    var sumEl = $('#orderSummary');
    if (sumEl) {
      sumEl.innerHTML = '<span>共 <b>' + list.length + '</b> 单</span>' +
        '<span>合计 <b>¥' + money(all) + '</b></span>' +
        '<span>已收 <b style="color:var(--green)">¥' + money(paid) + '</b></span>' +
        '<span>待收 <b style="color:var(--amber)">¥' + money(all - paid) + '</b></span>';
    }
  }

  function viewOrders() {
    var s = Store.settings();
    var months = {}, mList = [];
    Store.orders().forEach(function (o) {
      var k = monthKeyOf(o.date);
      if (k && !months[k]) { months[k] = 1; mList.push(k); }
    });
    mList.sort().reverse();

    var platOpts = '<option value="all">全部平台</option>' + s.platforms.map(function (p) {
      return '<option value="' + esc(p) + '"' + (ui.fPlat === p ? ' selected' : '') + '>' + esc(p) + '</option>';
    }).join('');
    var monOpts = '<option value="all">全部月份</option>' + mList.map(function (m) {
      return '<option value="' + m + '"' + (ui.fMonth === m ? ' selected' : '') + '>' + m.replace('-', ' 年 ') + ' 月</option>';
    }).join('');

    return '<div class="toolbar">' +
      '<div class="search"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>' +
      '<input id="q" placeholder="搜客户 / 代打内容 / 备注" value="' + esc(ui.q) + '"></div>' +
      cselWrap('<select id="fStatus">' +
        '<option value="all"' + (ui.fStatus === 'all' ? ' selected' : '') + '>全部状态</option>' +
        '<option value="todo"' + (ui.fStatus === 'todo' ? ' selected' : '') + '>待开打</option>' +
        '<option value="doing"' + (ui.fStatus === 'doing' ? ' selected' : '') + '>进行中</option>' +
        '<option value="done"' + (ui.fStatus === 'done' ? ' selected' : '') + '>已完成</option>' +
        '<option value="pending"' + (ui.fStatus === 'pending' ? ' selected' : '') + '>待定</option></select>', 'fStatus', 'csel-sm') +
      cselWrap('<select id="fPaid">' +
        '<option value="all"' + (ui.fPaid === 'all' ? ' selected' : '') + '>全部账款</option>' +
        '<option value="unpaid"' + (ui.fPaid === 'unpaid' ? ' selected' : '') + '>未收款</option>' +
        '<option value="paid"' + (ui.fPaid === 'paid' ? ' selected' : '') + '>已收款</option></select>', 'fPaid', 'csel-sm') +
      cselWrap('<select id="fPlat">' + platOpts + '</select>', 'fPlat', 'csel-sm') +
      cselWrap('<select id="fMonth">' + monOpts + '</select>', 'fMonth', 'csel-sm') +
      '</div>' +

      '<div class="list-head order-grid">' +
      '<div>客户 / 内容</div><div>平台 · 日期</div><div>状态</div>' +
      '<div style="text-align:right">金额</div><div style="text-align:right">操作</div></div>' +
      '<div class="list" id="orderList"></div>' +
      '<div id="orderSummary" style="display:flex;gap:22px;flex-wrap:wrap;padding:16px 4px 2px;font-size:12.5px;color:var(--dim-2);border-top:1px solid var(--line);margin-top:8px"></div>';
  }

  /* ==========================================================
     视图：客户
     ========================================================== */
  /* 客户列表：搜索 + 卡片（搜索只重绘卡片区，输入框不失焦） */
  function custFiltered(groups) {
    var q = (ui.cq || '').trim().toLowerCase();
    if (!q) return groups;
    return groups.filter(function (g) {
      var m = Store.customerMeta(g.name);
      var hay = [g.name, m.phone, m.wechat, m.qq, m.account, m.note,
        (Array.isArray(m.tags) ? m.tags.join(' ') : '')].join(' ').toLowerCase();
      return hay.indexOf(q) >= 0;
    });
  }

  function custCardsHTML(groups) {
    return groups.map(function (g) {
      var meta = Store.customerMeta(g.name);
      var rate = g.total > 0 ? (g.paid / g.total * 100) : 0;
      return '<div class="cust-card' + (g.pinned ? ' is-pinned' : '') + '" data-act="customer-detail" data-name="' + esc(g.name) + '">' +
        '<div class="cc-top">' +
        (g.pinned ? '<span class="chip pin">置顶</span>' : '') +
        '<span class="cc-name">' + esc(g.name) + '</span>' +
        (g.watch ? '<span class="chip over">拖款</span>' : '') +
        (g.unpaid > 0 ? '<span class="chip unpaid">欠 ¥' + money(g.unpaid) + '</span>' : '') +
        '<button class="cc-stmt" title="生成对账单" data-act="statement" data-name="' + esc(g.name) + '">' +
        '<svg viewBox="0 0 24 24"><rect x="3.2" y="4.9" width="17.6" height="14.2" rx="2.6"/>' +
        '<path d="M4.8 17.4l4.4-4.9 3.1 3.1 3.4-3.9 4.3 5.3"/></svg></button></div>' +
        (g.tags.length ? '<div class="cc-tags">' + g.tags.slice(0, 3).map(function (t) {
          return '<span class="tag-mini">' + esc(t) + '</span>';
        }).join('') + '</div>' : '') +
        '<div class="cc-num"><span class="cur">¥</span>' + money(g.total) + '</div>' +
        '<div class="cc-sub">' + g.count + ' 单 · 最近 ' + mdLabel(g.last) + ' · 均 ¥' + money(g.total / g.count) +
        (meta.phone ? ' · ' + esc(meta.phone) : '') + '</div>' +
        '<div class="prog-wrap"><div class="prog ' + (rate >= 99 ? 'cyan' : '') + '"><i style="width:' + rate.toFixed(0) + '%"></i></div></div>' +
        (meta.note ? '<div class="cc-note">' + esc(meta.note) + '</div>' : '') +
        '</div>';
    }).join('');
  }

  /* 客户卡片同样分片：人一多，一次性拼几十张也会卡 */
  var custSeq = 0;
  var CUST_FIRST = 12, CUST_STEP = 12;

  function refreshCustGrid(groups) {
    var wrap = $('#custGrid');
    if (!wrap) return;
    var list = custFiltered(groups || customerGroups(Store.orders()));
    var seq = ++custSeq;
    if (!list.length) {
      wrap.innerHTML = '<div class="empty" style="padding:40px 12px"><div class="e-ico">' + ICON_EMPTY + '</div>' +
        '<h4>没搜到这个人</h4><p>换个昵称，或者搜手机号后四位试试。</p></div>';
    } else if (isHeadlessDom() || list.length <= CUST_FIRST) {
      wrap.innerHTML = custCardsHTML(list);
    } else {
      wrap.innerHTML = custCardsHTML(list.slice(0, CUST_FIRST));
      var i = CUST_FIRST;
      var pump = function () {
        if (seq !== custSeq) return;
        var el = document.getElementById('custGrid');
        if (!el) return;
        el.insertAdjacentHTML('beforeend', custCardsHTML(list.slice(i, i + CUST_STEP)));
        i += CUST_STEP;
        if (i < list.length) whenIdle(pump);
      };
      requestAnimationFrame(pump);
    }
    var cnt = $('#custCount');
    if (cnt) cnt.textContent = list.length + ' 位';
  }

  function viewCustomers() {
    var groups = customerGroups(Store.orders());
    if (!groups.length) {
      return '<div class="card" style="padding:0">' + emptyBox(ICON_EMPTY, '还没有客户档案',
        '记第一单的时候填上客户昵称，这里会自动建档。', '') + '</div>';
    }
    var totalAll = sum(groups, function (g) { return g.total; });
    var unpaidAll = sum(groups, function (g) { return g.unpaid; });
    var shown = custFiltered(groups);

    return '<div class="grid kpis-2" style="margin-bottom:14px">' +
      '<div class="kpi"><div class="kpi-label"><i class="dot"></i>客户总数</div>' +
      '<div class="kpi-value plain">' + groups.length + ' <span style="font-size:14px;color:var(--dim-2);font-weight:400">位</span></div>' +
      '<div class="kpi-foot">老客 <b>' + groups.filter(function (g) { return g.count >= 3; }).length + '</b> 位</div></div>' +
      '<div class="kpi k-green"><div class="kpi-label"><i class="dot"></i>客户贡献总额</div>' +
      '<div class="kpi-value"><span class="cur">¥</span>' + money(totalAll) + '</div>' +
      '<div class="kpi-foot">人均 ¥' + money(groups.length ? totalAll / groups.length : 0) + ' · 未结 ¥' + money(unpaidAll) + '</div></div>' +
      '</div>' +

      '<div class="toolbar" style="margin-bottom:12px">' +
      '<div class="search"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/></svg>' +
      '<input id="cq" placeholder="搜昵称 / 手机号 / 微信 / 游戏账号" value="' + esc(ui.cq) + '"></div>' +
      '<span class="card-h-sub" id="custCount" style="margin-left:auto">' + shown.length + ' 位</span></div>' +

      '<div class="cust-grid" id="custGrid"></div>';
  }

  /* ---------------- 客户改名 ---------------- */
  function openRename(oldName) {
    openModal(
      '<div class="modal-h"><h3>客户改名</h3><div class="spacer"></div>' +
      '<button class="icon-btn" data-act="close-modal"><svg viewBox="0 0 24 24"><path d="M18 6L6 18M6 6l12 12"/></svg></button></div>' +
      '<div class="modal-b">' +
      '<div class="set-s" style="margin-bottom:12px;line-height:1.7">把「' + esc(oldName) +
      '」改成正确的昵称，名下 <b>' + Store.orders().filter(function (o) { return (o.customer || '') === oldName; }).length +
      '</b> 单，加上标签、联系方式、置顶和拖款标记，都会一起跟过去。</div>' +
      '<div class="field" style="margin-bottom:0"><label>新昵称</label>' +
      '<input class="inp" id="renameInput" maxlength="24" value="' + esc(oldName) + '" placeholder="改成正确的名字"></div>' +
      '</div>' +
      '<div class="modal-f"><button class="btn" data-act="close-modal">取消</button>' +
      '<button class="btn btn-primary" data-act="do-rename" data-name="' + esc(oldName) + '">确认改名</button></div>');
    var ri = $('#renameInput');
    if (ri) { ri.focus(); try { ri.select(); } catch (e) { } }
  }

  /** 把客户详情弹窗里已填的内容先落到存储，再重开弹窗时不丢输入 */
  function saveCustForm(nm) {
    if (!$('#custNote') && !$('#ct_phone')) return;
    var fv = function (id) { var n2 = $('#' + id); return n2 ? String(n2.value || '').trim() : ''; };
    var patch = {};
    if ($('#custNote')) patch.note = fv('custNote');
    ['ct_phone', 'ct_wechat', 'ct_qq', 'ct_account', 'ct_pwd'].forEach(function (id) {
      if ($('#' + id)) patch[id.slice(3)] = fv(id);
    });
    Store.setCustomerMeta(nm, patch);
  }

  function openCustomerDetail(name) {
    var g = customerGroups(Store.orders()).filter(function (x) { return x.name === name; })[0];
    if (!g) return;
    var meta = Store.customerMeta(name);
    var last10 = g.orders.slice().sort(function (a, b) { return a.date < b.date ? 1 : -1; }).slice(0, 12);

    var rows = last10.map(function (o) {
      return '<div class="cust-order-row">' +
        '<div class="cor-main" data-act="open-order" data-id="' + o.id + '">' +
        '<div style="font-size:13px;font-weight:550">' + esc(o.service || '代打') + tierTag(o.tier) + '</div>' +
        '<div style="font-size:11.5px;color:var(--dim-2);margin-top:2px">' + esc(o.date) +
        (o.platform ? ' · ' + esc(o.platform) : '') + (o.channel ? ' · ' + esc(o.channel) : '') + '</div></div>' +
        statusChip(o) +
        '<div style="width:74px;text-align:right;font-family:var(--mono);font-size:13.5px;font-weight:600">¥' + money(totalOf(o)) + '</div>' +
        '<button class="icon-btn" title="再来一单" data-act="clone-order" data-id="' + o.id + '">' +
        '<svg viewBox="0 0 24 24"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/></svg></button>' +
        '</div>';
    }).join('');

    openModal(
      '<div class="modal-h"><h3>' + esc(name) + '</h3>' +
      (g.count >= 3 ? '<span class="chip soft">老客</span>' : '') +
      (g.watch ? '<span class="chip over">拖款</span>' : '') +
      '<div class="spacer"></div>' +
      '<button class="icon-btn" data-act="close-modal"><svg viewBox="0 0 24 24"><path d="M18 6L6 18M6 6l12 12"/></svg></button></div>' +
      '<div class="modal-b">' +
      '<div class="grid split-2" style="margin-bottom:14px">' +
      '<div class="kpi" style="padding:13px 15px"><div class="kpi-label">累计消费</div>' +
      '<div class="kpi-value" style="font-size:23px;color:var(--accent-2)"><span class="cur">¥</span>' + money(g.total) + '</div></div>' +
      '<div class="kpi k-amber" style="padding:13px 15px"><div class="kpi-label">未结</div>' +
      '<div class="kpi-value" style="font-size:23px"><span class="cur">¥</span>' + money(g.unpaid) + '</div></div></div>' +
      '<div style="font-size:12px;color:var(--dim-2);margin-bottom:10px">' + g.count + ' 单 · 已收 ¥' + money(g.paid) + ' · 最近下单 ' + esc(g.last) + '</div>' +
      '<div class="cust-actions">' +
      '<button class="btn btn-sm" data-act="statement" data-name="' + esc(name) + '">' +
      '<svg viewBox="0 0 24 24"><path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6"/></svg>对账单</button>' +
      '<button class="btn btn-sm" data-act="rename-customer" data-name="' + esc(name) + '">改名</button>' +
      '<button class="btn btn-sm ' + (g.pinned ? 'btn-on' : '') + '" data-act="toggle-pin" data-name="' + esc(name) + '">' +
      (g.pinned ? '取消置顶' : '置顶') + '</button>' +
      '<button class="btn btn-sm ' + (g.watch ? 'btn-danger' : '') + '" data-act="toggle-watch" data-name="' + esc(name) + '">' +
      (g.watch ? '取消拖款' : '标记拖款') + '</button></div>' +
      ctFieldHTML(meta) +
      '<div class="field"><label>长期标签（这些人是不是每周都来？）</label>' +
      '<div class="chips" id="custTags">' + custTagsHTML(name) + '</div></div>' +
      '<div class="field"><label>客户备注（脾气、账号特点、付款习惯…）</label>' +
      '<textarea class="inp" id="custNote" placeholder="例如：付款干脆，喜欢让自己选车；周末才上线">' + esc(meta.note || '') + '</textarea></div>' +
      '<div style="font-size:12.5px;color:var(--dim);margin:16px 0 2px;font-weight:600">最近订单</div>' +
      rows +
      '</div>' +
      '<div class="modal-f">' +
      '<button class="btn btn-danger left" data-act="del-customer" data-name="' + esc(name) + '">删除客户</button>' +
      '<button class="btn" data-act="close-modal">关闭</button>' +
      '<button class="btn btn-primary" data-act="save-customer-note" data-name="' + esc(name) + '">保存备注</button>' +
      '</div>', true);
  }

  /* ---------------- 导入确认 ---------------- */
  var pendingImport = null;

  function openImportConfirm(n) {
    var cur = Store.orders().length;
    openModal(
      '<div class="modal-h"><h3>导入备份</h3><div class="spacer"></div>' +
      '<button class="icon-btn" data-act="close-modal"><svg viewBox="0 0 24 24"><path d="M18 6L6 18M6 6l12 12"/></svg></button></div>' +
      '<div class="modal-b">' +
      '<div class="imp-grid">' +
      '<div class="imp-cell"><div class="imp-k">备份里有</div><div class="imp-v">' + n + ' <span>单</span></div></div>' +
      '<div class="imp-cell"><div class="imp-k">当前已有</div><div class="imp-v">' + cur + ' <span>单</span></div></div>' +
      '</div>' +
      '<div class="imp-note"><b>覆盖导入</b>：清掉现在的全部数据，只留备份里的。<br>' +
      '<b>合并导入</b>：把备份里没有的单子加进来，现有的一单不动（同一单不会重复）。<br>' +
      '两种都会先自动留一张快照，导错了可以在设置里回滚。</div>' +
      '</div>' +
      '<div class="modal-f">' +
      '<button class="btn btn-danger left" data-act="do-import" data-mode="replace">覆盖导入</button>' +
      '<button class="btn" data-act="close-modal">取消</button>' +
      '<button class="btn btn-primary" data-act="do-import" data-mode="merge">合并导入</button>' +
      '</div>', true);
  }

  /** 收款流水：哪一天收了多少，记错了能删单笔 */
  function payListHTML(o) {
    var arr = paymentsOf(o);
    if (!arr.length) return '';
    var rows = arr.slice().sort(function (a, b) { return a.date < b.date ? 1 : -1; }).map(function (p) {
      return '<div class="pay-row">' +
        '<span class="pay-row-d">' + esc(p.date) + '</span>' +
        '<span class="pay-row-a">¥' + money(p.amount) + '</span>' +
        '<button type="button" class="icon-btn del" title="删掉这一笔" data-act="del-pay" data-id="' + esc(o.id) +
        '" data-pid="' + esc(p.id) + '"><svg viewBox="0 0 24 24"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/></svg></button>' +
        '</div>';
    }).join('');
    return '<div class="pay-list"><div class="pay-list-h">已收 ' + arr.length + ' 笔</div>' + rows + '</div>';
  }

  /* ---------------- 收款面板 ---------------- */
  function openPayPanel(id) {
    var o = Store.getOrder(id);
    if (!o) return;
    var total = totalOf(o), recv = receivedOf(o), left = unpaidOf(o);
    var pct = total > 0 ? Math.min(100, recv / total * 100) : 0;

    openModal(
      '<div class="modal-h"><h3>收款</h3>' +
      (isPaid(o) ? '<span class="chip paid">已结清</span>' : (isPartPaid(o) ? '<span class="chip part">部分收款</span>' : '')) +
      '<div class="spacer"></div>' +
      '<button class="icon-btn" data-act="close-modal"><svg viewBox="0 0 24 24"><path d="M18 6L6 18M6 6l12 12"/></svg></button></div>' +
      '<div class="modal-b">' +
      '<div class="pay-head">' +
      '<div style="min-width:0"><div class="pay-k">客户</div><div class="pay-v">' + esc(o.customer) + '</div>' +
      '<div class="pay-s">' + esc(o.service || '代打') + ' · ' + esc(o.date) + '</div></div>' +
      '<div style="text-align:right"><div class="pay-k">待收</div>' +
      '<div class="pay-v pay-left">¥' + money(left) + '</div></div></div>' +
      '<div class="pay-bar"><i style="width:' + pct.toFixed(1) + '%"></i></div>' +
      '<div class="pay-meta">应收 ¥' + money(total) + ' · 已收 ¥' + money(recv) + '</div>' +
      payListHTML(o) +
      '<div class="field" style="margin-top:16px"><label>本次收款（元）</label>' +
      '<input type="number" inputmode="decimal" step="0.01" class="inp mono" id="payAmt" ' +
      'value="' + (left > 0 ? left : '') + '" placeholder="0"></div>' +
      '<div class="pay-quick">' +
      '<button type="button" class="chip-pick" data-act="pay-quick" data-id="' + o.id + '" data-v="all">全收 ¥' + money(left) + '</button>' +
      '<button type="button" class="chip-pick" data-act="pay-quick" data-id="' + o.id + '" data-v="half">收一半</button>' +
      '<button type="button" class="chip-pick" data-act="pay-quick" data-id="' + o.id + '" data-v="zero">清空</button>' +
      '</div>' +
      '<div class="field" style="margin-top:14px"><label>收款日期</label>' +
      '<input type="date" class="inp" id="payDate" value="' +
      esc(left > 0 ? todayStr() : (o.paidAt || todayStr())) + '">' +
      '<div class="set-s" style="margin-top:6px;font-size:11.5px">统计里的收入，按这一天的日期算。</div></div>' +
      '</div>' +
      '<div class="modal-f">' +
      (recv > 0 ? '<button class="btn btn-danger left" data-act="pay-reset" data-id="' + o.id + '">已收清零</button>' : '') +
      '<button class="btn" data-act="close-modal">取消</button>' +
      '<button class="btn btn-primary" data-act="do-pay" data-id="' + o.id + '">确认收款</button></div>');
  }

  /* ---------------- 回收站 ---------------- */
  function openTrash() {
    var list = Store.trashOrders();
    var rows = list.map(function (o) {
      var d = new Date(o.trashedAt);
      return '<div class="trash-row">' +
        '<div style="flex:1;min-width:0">' +
        '<div style="font-size:13.5px;font-weight:600">' + esc(o.customer) + ' · ¥' + money(totalOf(o)) + '</div>' +
        '<div style="font-size:11.5px;color:var(--dim-2);margin-top:2px">' + esc(o.date) + ' · ' +
        esc(o.service || '代打') + ' · 删除于 ' + (d.getMonth() + 1) + '月' + d.getDate() + '日</div></div>' +
        '<button class="btn btn-sm" data-act="restore-order" data-id="' + o.id + '">恢复</button>' +
        '<button class="icon-btn del" title="彻底删除" data-act="purge-order" data-id="' + o.id + '">' +
        '<svg viewBox="0 0 24 24"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/></svg></button>' +
        '</div>';
    }).join('');

    openModal(
      '<div class="modal-h"><h3>最近删除</h3><span class="chip soft">' + list.length + '</span><div class="spacer"></div>' +
      '<button class="icon-btn" data-act="close-modal"><svg viewBox="0 0 24 24"><path d="M18 6L6 18M6 6l12 12"/></svg></button></div>' +
      '<div class="modal-b">' +
      (list.length
        ? '<div class="set-s" style="margin-bottom:10px">删掉的单子会在这里保留 30 天，超时自动清理。</div>' + rows
        : '<div class="empty" style="padding:40px 10px"><div class="e-ico">' + ICON_EMPTY + '</div>' +
          '<h4>回收站是空的</h4><p>删掉的订单会先来到这里。</p></div>') +
      '</div>' +
      '<div class="modal-f">' +
      (list.length ? '<button class="btn btn-danger left" data-act="empty-trash">清空回收站</button>' : '') +
      '<button class="btn" data-act="close-modal">关闭</button>' +
      '</div>', true);
  }

  /* ---------------- 客户联系方式 ---------------- */
  function ctCell(label, id, val, opts) {
    opts = opts || {};
    var extra = opts.pwd
      ? '<button type="button" class="ct-btn txt" data-act="toggle-pwd" data-target="' + id + '">显示</button>'
      : '';
    return '<div class="ct-cell' + (opts.wide ? ' wide' : '') + '">' +
      '<label class="ct-k">' + label + '</label>' +
      '<div class="ct-box' + (opts.pwd ? ' pwd' : '') + '">' +
      '<input class="inp ct-inp' + (opts.mono ? ' mono' : '') + '" type="' + (opts.pwd ? 'password' : 'text') + '"' +
      ' id="' + id + '" value="' + esc(val || '') + '" placeholder="' + esc(opts.ph || '选填') + '"' +
      ' autocomplete="off" autocapitalize="off" spellcheck="false">' +
      '<span class="ct-tools">' + extra +
      '<button type="button" class="ct-btn" data-act="copy-field" data-target="' + id + '" title="复制">' +
      '<svg viewBox="0 0 24 24"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/></svg></button>' +
      '</span></div></div>';
  }

  function ctFieldHTML(meta) {
    return '<div class="field"><label>联系方式（选填）</label>' +
      '<div class="ct-grid">' +
      ctCell('手机号', 'ct_phone', meta.phone, { ph: '138…' }) +
      ctCell('微信', 'ct_wechat', meta.wechat, { ph: '微信号 / 昵称' }) +
      ctCell('QQ', 'ct_qq', meta.qq, { ph: 'QQ 号' }) +
      ctCell('游戏账号', 'ct_account', meta.account, { ph: '登录账号', mono: true }) +
      ctCell('密码', 'ct_pwd', meta.pwd, { pwd: true, wide: true, ph: '登录密码', mono: true }) +
      '</div></div>';
  }

  function copyText(t) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(t).then(function () { return true; })
        .catch(function () { return legacyCopy(t); });
    }
    return Promise.resolve(legacyCopy(t));
  }
  function legacyCopy(t) {
    var ta = document.createElement('textarea');
    ta.value = t;
    ta.style.position = 'fixed';
    ta.style.top = '-1000px';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    document.body.removeChild(ta);
    return ok;
  }

  /* ---------------- 客户长期标签 ---------------- */
  var TAG_PRESETS = ['每周杯赛', '每周擂台', '包月客户', '巅峰赛常客', '老客', '学生党', '爽快付款', '先打后付'];

  function custTagsHTML(name) {
    var meta = Store.customerMeta(name);
    var tags = Array.isArray(meta.tags) ? meta.tags : [];
    var html = tags.map(function (t) {
      return '<span class="chip-pick tag-on">' + esc(t) +
        '<button type="button" class="tag-del" data-act="del-cust-tag" data-name="' + esc(name) + '" data-v="' + esc(t) + '">×</button></span>';
    }).join('');
    html += '<button type="button" class="chip-pick add" data-act="add-cust-tag" data-name="' + esc(name) + '">+ 标签</button>';
    return html;
  }

  function refreshCustTags(name) {
    var box = $('#custTags');
    if (box) box.innerHTML = custTagsHTML(name);
  }

  /* ---------------- 对账单图片 ---------------- */
  function buildStatementCanvas(name) {
    var list = Store.orders().filter(function (o) { return (o.customer || '') === name; })
      .sort(function (a, b) { return a.date < b.date ? -1 : 1; });
    var total = sum(list, totalOf);
    var received = sum(list, receivedOf);
    var unpaid = total - received;

    var W = 660, pad = 34, rowH = 42;
    var show = list.slice(-14);
    var more = list.length - show.length;
    var headH = 152;
    var listH = show.length * rowH + (more > 0 ? 30 : 0);
    var sumH = 132;
    var H = headH + listH + sumH + 56;

    var dpr = 2;
    var cv = document.createElement('canvas');
    cv.width = W * dpr;
    cv.height = H * dpr;
    var ctx = cv.getContext('2d');
    ctx.scale(dpr, dpr);

    var MONO = '"JetBrains Mono","Consolas",monospace';
    var SANS = '"PingFang SC","Microsoft YaHei","Noto Sans CJK SC",sans-serif';

    // 背景
    var g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, '#0E131C');
    g.addColorStop(1, '#070A10');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    // 顶部橙色条
    var bar = ctx.createLinearGradient(0, 0, W, 0);
    bar.addColorStop(0, '#FF9350');
    bar.addColorStop(1, '#FF5B1A');
    ctx.fillStyle = bar;
    ctx.fillRect(0, 0, W, 4);

    // 标题
    ctx.fillStyle = '#F2F6FB';
    ctx.font = 'bold 26px ' + SANS;
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(name, pad, 60);

    ctx.fillStyle = '#FF9350';
    ctx.font = '13px ' + SANS;
    ctx.textAlign = 'right';
    ctx.fillText('代打对账单', W - pad, 44);
    ctx.fillStyle = '#8B98AB';
    ctx.font = '12px ' + MONO;
    ctx.fillText(list.length ? (list[0].date + '  →  ' + list[list.length - 1].date) : '—', W - pad, 64);
    ctx.textAlign = 'left';

    // 表头
    ctx.strokeStyle = 'rgba(255,255,255,.10)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(pad, 92);
    ctx.lineTo(W - pad, 92);
    ctx.stroke();

    ctx.fillStyle = '#6A7688';
    ctx.font = '12px ' + SANS;
    ctx.fillText('日期', pad, 116);
    ctx.fillText('项目', pad + 96, 116);
    ctx.textAlign = 'right';
    ctx.fillText('金额', W - pad, 116);
    ctx.textAlign = 'left';

    // 明细
    var y = headH;
    show.forEach(function (o) {
      ctx.fillStyle = '#8B98AB';
      ctx.font = '12px ' + MONO;
      ctx.fillText(o.date.slice(5), pad, y);

      ctx.fillStyle = '#DCE5F0';
      ctx.font = '14px ' + SANS;
      var label = (o.service || '代打') + (o.tier ? ' ' + o.tier : '');
      if (label.length > 16) label = label.slice(0, 16) + '…';
      ctx.fillText(label, pad + 96, y);

      ctx.textAlign = 'right';
      ctx.fillStyle = unpaidOf(o) > 0 ? '#FFC247' : '#2EE6A8';
      ctx.font = 'bold 14px ' + MONO;
      ctx.fillText('¥' + money(totalOf(o)), W - pad, y);
      ctx.textAlign = 'left';

      ctx.strokeStyle = 'rgba(255,255,255,.05)';
      ctx.beginPath();
      ctx.moveTo(pad, y + 14);
      ctx.lineTo(W - pad, y + 14);
      ctx.stroke();
      y += rowH;
    });

    if (more > 0) {
      ctx.fillStyle = '#6A7688';
      ctx.font = '12px ' + SANS;
      ctx.fillText('… 另有 ' + more + ' 笔较早的记录', pad, y + 2);
      y += 30;
    }

    // 汇总
    var sy = headH + listH + 26;
    ctx.strokeStyle = 'rgba(255,255,255,.12)';
    ctx.beginPath();
    ctx.moveTo(pad, sy - 18);
    ctx.lineTo(W - pad, sy - 18);
    ctx.stroke();

    ctx.fillStyle = '#8B98AB';
    ctx.font = '13px ' + SANS;
    ctx.fillText('应收', pad, sy + 6);
    ctx.fillText('已收', pad, sy + 30);

    ctx.textAlign = 'right';
    ctx.fillStyle = '#DCE5F0';
    ctx.font = 'bold 15px ' + MONO;
    ctx.fillText('¥' + money(total), W - pad, sy + 6);
    ctx.fillStyle = '#2EE6A8';
    ctx.fillText('¥' + money(received), W - pad, sy + 30);
    ctx.textAlign = 'left';

    ctx.fillStyle = 'rgba(255,194,71,.10)';
    ctx.fillRect(pad, sy + 50, W - pad * 2, 56);
    ctx.fillStyle = '#FFC247';
    ctx.font = 'bold 15px ' + SANS;
    ctx.fillText('待收', pad + 16, sy + 85);
    ctx.textAlign = 'right';
    ctx.font = 'bold 30px ' + MONO;
    ctx.fillText('¥' + money(unpaid), W - pad - 16, sy + 88);
    ctx.textAlign = 'left';

    // 页脚
    ctx.fillStyle = '#3E4855';
    ctx.font = '11px ' + SANS;
    var now = new Date();
    ctx.fillText('A9代驾小助手 · 生成于 ' + now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(now.getDate()) +
      ' ' + pad2(now.getHours()) + ':' + pad2(now.getMinutes()), pad, H - 20);

    return cv;
  }


  /** 对账单图片缓存（弹窗里「保存图片」用） */
  var stmtBuffer = null;

  function openStatement(name) {
    var cv = buildStatementCanvas(name);
    // 统一转成 base64 dataURL：安卓原生要 base64，桌面/浏览器也能直接下
    var dataUrl = '';
    try { dataUrl = cv.toDataURL('image/png'); } catch (e) { }
    if (!dataUrl) { toast('生成失败'); return; }
    stmtBuffer = { dataUrl: dataUrl, name: name };
    var kind = envKind();
    var isApp = kind === 'app';
    var tip = isApp
      ? '保存到相册，或分享到微信直接发客户'
      : isIOSWeb()
        ? '点「保存图片」弹出分享面板，选「存储图像」进相册'
        : kind === 'desktop'
          ? '保存时会弹出对话框，自己选存放位置'
          : '保存后会进浏览器的下载目录';
    var actions = '<button class="btn btn-primary" data-act="stmt-save">' +
      (isApp ? '保存到相册' : '保存图片') + '</button>' +
      (isApp ? '<button class="btn btn-ghost" data-act="stmt-share">分享</button>' : '');
    openModal(
      '<div class="modal-h"><h3>对账单 · ' + esc(name) + '</h3><div class="spacer"></div>' +
      '<button class="icon-btn" data-act="close-modal"><svg viewBox="0 0 24 24"><path d="M18 6L6 18M6 6l12 12"/></svg></button></div>' +
      '<div class="modal-b stmt-body"><img class="stmt-img" src="' + dataUrl + '" alt="对账单"></div>' +
      '<div class="modal-f stmt-f"><span class="stmt-tip">' + tip + '</span>' +
      '<div class="stmt-actions">' + actions + '</div></div>', true);
  }

  /** 是不是 iOS/iPadOS 上的 Safari（含已添加到主屏幕的 PWA） */
  function isIOSWeb() {
    var ua = navigator.userAgent || '';
    if (/iPad|iPhone|iPod/.test(ua)) return true;
    // iPadOS 13+ 的 UA 伪装成 Mac，用触摸点区分
    return navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1;
  }

  /** 取原生插件句柄：先查 Capacitor.Plugins，再退回 registerPlugin（自定义插件更稳） */
  function nativePlugin(name) {
    var C = window.Capacitor;
    if (!C) return null;
    var p = C.Plugins && C.Plugins[name];
    if (p && typeof p === 'object') return p;
    try {
      if (typeof C.registerPlugin === 'function') return C.registerPlugin(name);
    } catch (e) { }
    return null;
  }

  /** 客户名里可能有 / : * 等文件系统非法字符，替换掉再写盘 / 存相册 */
  function safeFileName(filename) {
    return String(filename || 'statement.png').replace(/[\\/:*?"<>|]+/g, '_');
  }

  /** 浏览器 / 电脑版：a[download]，Electron 主进程会弹保存对话框 */
  function downloadFile(dataUrl, filename) {
    try {
      var a = document.createElement('a');
      a.href = dataUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { a.remove(); }, 600);
      toast('已保存', true);
    } catch (e) {
      toast('保存失败：' + e.message);
    }
  }

  /**
   * 保存到相册。
   * 安卓走自研 SaveToAlbum 插件（MediaStore 直接入库，图库里能搜到）；
   * 电脑/浏览器退化成下载。
   */
  function saveToAlbum(dataUrl, filename) {
    var b64 = String(dataUrl || '').split(',')[1] || '';
    if (!b64) { toast('图片还没生成好'); return; }
    var safeName = safeFileName(filename);

    if (envKind() !== 'app') {
      if (isIOSWeb() && shareFileIOS(dataUrl, safeName)) return;
      downloadFile(dataUrl, safeName);
      return;
    }

    var plugin = nativePlugin('SaveToAlbum');
    if (!plugin || !plugin.save) {
      // 旧包或插件没注册：退回分享，至少能让用户存下来
      shareImage(dataUrl, filename);
      return;
    }
    toast('正在保存到相册…');
    plugin.save({ data: b64, filename: safeName }).then(function (res) {
      var album = (res && res.album) || 'A9代驾小助手';
      toast('已保存到相册「' + album + '」', true);
    }).catch(function (err) {
      toast('保存失败：' + ((err && err.message) || '未知原因'));
    });
  }

  /** 分享（安卓系统分享面板：发微信 / 存文件 / 其他 App） */
  function shareImage(dataUrl, filename) {
    var b64 = String(dataUrl || '').split(',')[1] || '';
    if (!b64) { toast('图片还没生成好'); return; }
    var safeName = safeFileName(filename);

    if (envKind() !== 'app') {
      downloadFile(dataUrl, safeName);
      return;
    }

    var P = (window.Capacitor && window.Capacitor.Plugins) || {};
    if (!P.Filesystem || !P.Filesystem.writeFile) {
      toast('当前环境不支持分享');
      return;
    }
    P.Filesystem.writeFile({
      path: safeName,
      data: b64,
      directory: 'CACHE'
      /* 不能传 encoding:'base64'：插件的 encoding 只接受 utf8/ascii/utf16，
         不传时 data 才按 base64 解码写入。 */
    }).then(function (res) {
      if (P.Share && P.Share.share) {
        return P.Share.share({
          title: safeName,
          dialogTitle: '分享对账单',
          files: [res.uri]
        }).then(function () {
          toast('已发送', true);
        }).catch(function () {
          toast('已取消分享');
        });
      }
      toast('图片已生成', true);
    }).catch(function (err) {
      toast('分享失败：' + ((err && err.message) || '未知原因'));
    });
  }

  /** 兼容旧调用点 */
  function saveImage(dataUrl, filename) {
    saveToAlbum(dataUrl, filename);
  }

  /* ==========================================================
     视图：统计
     ========================================================== */
  var RANGE_DEF = [['1m', '本月'], ['3m', '近 3 月'], ['6m', '近 6 月'], ['12m', '近一年'], ['all', '全部']];

  function rangeSegHTML() {
    return '<div class="stats-head"><div class="seg range-seg" id="rangeSeg">' +
      RANGE_DEF.map(function (r) {
        return '<button type="button" data-act="set-range" data-v="' + r[0] + '"' +
          (ui.range === r[0] ? ' class="on"' : '') + '>' + r[1] + '</button>';
      }).join('') + '</div>' +
      '<span class="card-h-sub">收入按收款日期统计</span></div>';
  }

  function inRange(dateStr, range) {
    range = range || ui.range;
    if (range === 'all') return true;
    var d = parseISO(dateStr);
    if (isNaN(d)) return false;
    var now = new Date();
    var back = range === '1m' ? 0 : range === '3m' ? 2 : range === '6m' ? 5 : 11;
    var start = new Date(now.getFullYear(), now.getMonth() - back, 1);
    return d >= start;
  }

  function rangeMonths() {
    return ui.range === '1m' ? 1 : ui.range === '3m' ? 3 : ui.range === '6m' ? 6 : 12;
  }

  /** 本月 1 号到今天；后面还排着单或有提前收款，就把柱子延到那一天，免得合计和柱子对不上 */
  function daysOfThisMonth() {
    var now = new Date();
    var mk = thisMonthKey();
    var last = now.getDate();
    function bump(iso) {
      if (monthKeyOf(iso) !== mk) return;
      var day = parseInt(String(iso).slice(8, 10), 10);
      if (day > last && day <= 31) last = day;
    }
    Store.orders().forEach(function (o) {
      bump(o.date);
      paymentsOf(o).forEach(function (p) { bump(p.date); });
    });
    var out = [];
    for (var d = 1; d <= last; d++) {
      out.push(now.getFullYear() + '-' + pad2(now.getMonth() + 1) + '-' + pad2(d));
    }
    return out;
  }

  function rangeName() {
    if (ui.range === '1m') return '本月';
    if (ui.range === 'all') return '最近 12 个月';
    return '近 ' + rangeMonths() + ' 个月';
  }

  function viewStats() {
    var ordersAll = Store.orders();
    if (!ordersAll.length) {
      return '<div class="card" style="padding:0">' + emptyBox(ICON_EMPTY, '还没有可统计的数据',
        '记几单之后，这里会自动生成收入走势、项目占比和客户排行。', '') + '</div>';
    }

    var orders = ordersAll.filter(function (o) { return inRange(o.date); });
    if (!orders.length) {
      return rangeSegHTML() + '<div class="card">' + emptyBox(ICON_EMPTY, '这段时间没有单子',
        '换个时间范围看看，或者先记一单。', '') + '</div>';
    }

    /* 收入按「收款日期」落账：上个月的单这个月才收钱，就记在这个月 */
    var incOrders = ordersAll.filter(function (o) { return receivedOf(o) > 0; });
    var paidInRange = paidWhere(incOrders, function (d) { return inRange(d); });
    var income = paidInRange.sum;
    var recvByOrder = sum(orders, receivedOf);
    var all = sum(orders, totalOf);
    var unpaid = all - recvByOrder;
    var avg = orders.length ? all / orders.length : 0;
    var doneCount = orders.filter(function (o) { return o.status === 'done'; }).length;

    /* 本月按天看，其余按月看（都是收款日期） */
    var mItems, chartTitle;
    if (ui.range === '1m') {
      chartTitle = '本月每日进账';
      mItems = daysOfThisMonth().map(function (d) {
        return { label: mdLabel(d), value: paidOn(incOrders, d) };
      });
    } else {
      chartTitle = rangeName() + '进账';
      mItems = lastNMonths(rangeMonths()).map(function (k) {
        var v = paidWhere(incOrders, function (d) { return monthKeyOf(d) === k; }).sum;
        return { label: k.slice(5) + '月', value: v };
      });
    }
    var bestIdx = 0;
    mItems.forEach(function (it, i) { if (it.value > mItems[bestIdx].value) bestIdx = i; });
    var mTotal = sum(mItems, function (i) { return i.value; });

    /* 项目 */
    var svc = serviceBreakdown(orders);
    var svcTotal = sum(svc, function (i) { return i.value; });
    var donutItems = svc.slice(0, 7).map(function (i, idx) {
      return { label: i.label, value: i.value, color: Charts.palette[idx % 10] };
    });
    var legend = donutItems.map(function (i) {
      var pct = svcTotal > 0 ? (i.value / svcTotal * 100) : 0;
      return '<span class="legend-i" style="color:' + i.color + '"><i class="legend-dot"></i>' +
        '<span style="color:var(--dim)">' + esc(i.label) + '</span><b>¥' + money(i.value) + '</b>' +
        '<span style="color:var(--dim-2);font-family:var(--mono);font-size:11px">' + pct.toFixed(0) + '%</span></span>';
    }).join('');

    /* 项目明细表 */
    var svcRows = svc.map(function (i, idx) {
      var pct = svcTotal > 0 ? (i.value / svcTotal * 100) : 0;
      var cnt = orders.filter(function (o) { return ((o.service || '未分类').trim() || '未分类') === i.label; }).length;
      return '<div style="display:flex;align-items:center;gap:10px;padding:9px 0;border-bottom:1px solid var(--line);font-size:13px">' +
        '<i style="width:8px;height:8px;border-radius:2px;flex:0 0 8px;background:' + Charts.palette[idx % 10] + '"></i>' +
        '<span style="flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(i.label) + '</span>' +
        '<span style="color:var(--dim-2);font-family:var(--mono);font-size:12px;width:44px;text-align:right">' + cnt + ' 单</span>' +
        '<span style="font-family:var(--mono);font-weight:600;width:78px;text-align:right">¥' + money(i.value) + '</span>' +
        '<span style="color:var(--dim-2);font-family:var(--mono);font-size:11.5px;width:38px;text-align:right">' + pct.toFixed(0) + '%</span>' +
        '</div>';
    }).join('');

    var cust = customerGroups(orders).map(function (g) {
      return { label: g.name, value: g.total, cn: g.count };
    });

    var payRate = all > 0 ? (recvByOrder / all * 100) : 0;

    return rangeSegHTML() + '<div class="grid kpis">' +
      '<div class="kpi"><div class="kpi-label"><i class="dot"></i>' + rangeName() + '收款</div>' +
      '<div class="kpi-value" style="color:var(--accent-2)"><span class="cur">¥</span>' + money(income) + '</div>' +
      '<div class="kpi-foot">按收款日 · 共 ' + paidInRange.count + ' 笔</div></div>' +
      '<div class="kpi k-amber"><div class="kpi-label"><i class="dot"></i>应收账款</div>' +
      '<div class="kpi-value"><span class="cur">¥</span>' + money(unpaid) + '</div>' +
      '<div class="kpi-foot">收款率 <b>' + payRate.toFixed(0) + '%</b></div></div>' +
      '<div class="kpi k-cyan"><div class="kpi-label"><i class="dot"></i>平均客单价</div>' +
      '<div class="kpi-value plain"><span class="cur">¥</span>' + money(avg) + '</div>' +
      '<div class="kpi-foot">共 <b>' + orders.length + '</b> 单</div></div>' +
      '<div class="kpi k-green"><div class="kpi-label"><i class="dot"></i>已完成</div>' +
      '<div class="kpi-value plain">' + doneCount + '</div>' +
      '<div class="kpi-foot">在打 / 待开 <b>' + (orders.length - doneCount) + '</b></div></div>' +
      '</div>' +

      '<div class="card" style="margin-top:14px"><div class="card-h"><h3>' + chartTitle + '</h3>' +
      '<span class="card-h-sub">合计 ¥' + money(mTotal) + ' · 最高 ' + mItems[bestIdx].label + '</span></div>' +
      chartSlot('mon', mItems, { height: 218 }) +
      '<div class="chart-hint">点任意一根柱子，能看那天的金额</div></div>' +

      '<div class="grid two-col" style="margin-top:14px">' +
      '<div class="card"><div class="card-h"><h3>收入结构</h3><span class="card-h-sub">按代打项目</span></div>' +
      '<div class="svc-wrap"><div class="svc-donut">' +
      Charts.donut(donutItems, { size: 162, centerValue: '¥' + money(svcTotal), centerLabel: '总流水' }) +
      '</div><div class="svc-list">' + svcRows + '</div></div>' +
      '</div>' +
      '<div class="card"><div class="card-h"><h3>客户贡献排行</h3><div class="spacer"></div>' +
      '<span class="card-h-sub">Top 8</span></div>' +
      hbarsHTML(cust, { limit: 8 }) +
      '<div class="card-h" style="margin:20px 0 12px"><h3>平台分布</h3></div>' +
      hbarsHTML(platformBreakdown(orders).map(function (i) {
        return { label: i.label, value: i.value, display: i.value + ' 单' };
      }), { limit: 5 }) +
      '</div></div>';
  }

  /* ==========================================================
     局域网同步：手机 / 平板 / 电脑连同一个 WiFi 直接互传
     ========================================================== */
  var syncSt = {
    host: { running: false, ip: '', port: 0, ips: [] },
    peer: null,
    busy: false,
    note: '',
    addr: '',
    found: [],
    scanning: false
  };
  var syncBound = false;

  /** 当前环境能不能开接收端：电脑版（Node）和安卓（原生插件）可以，浏览器不行 */
  function syncPlatform() {
    if (window.A9Lan && window.A9Lan.available) return 'electron';
    if (nativePlugin('LanSync')) return 'android';
    return '';
  }

  function syncPlugin() {
    return syncPlatform() === 'android' ? nativePlugin('LanSync') : null;
  }

  /** 把本机最新数据交给原生层缓存，对方 GET /a9/data 时直接返回 */
  function syncRefreshPayload() {
    var json = Store.exportJSON();
    var p = syncPlatform();
    try {
      if (p === 'electron' && window.A9Lan && window.A9Lan.setPayload) {
        window.A9Lan.setPayload(json);
      } else if (p === 'android') {
        var pl = syncPlugin();
        if (pl && pl.setPayload) pl.setPayload({ json: json });
      }
    } catch (e) { /* 忽略 */ }
  }

  /** 带超时的 fetch：局域网连不上时不能干等 */
  function syncFetch(url, opts, ms) {
    opts = opts || {};
    var ctrl = null;
    var timer = null;
    try {
      if (typeof AbortController !== 'undefined') {
        ctrl = new AbortController();
        opts.signal = ctrl.signal;
      }
    } catch (e) { ctrl = null; }
    if (ctrl) {
      timer = setTimeout(function () {
        try { ctrl.abort(); } catch (e) { }
      }, ms || 8000);
    }
    return fetch(url, opts).then(function (r) {
      if (timer) clearTimeout(timer);
      return r;
    }, function (err) {
      if (timer) clearTimeout(timer);
      throw err;
    });
  }

  /**
   * 统一发 HTTP 请求。
   * 安卓 WebView 的页面是 https://localhost，直接 fetch http://192.168.x.x 属于混合内容会被系统拦掉，
   * 所以安卓端优先让原生插件代发，绕开这条限制。
   */
  function syncHttp(url, opts, ms) {
    opts = opts || {};
    var method = opts.method || 'GET';
    var body = opts.body || null;
    var wait = ms || 8000;

    var plat = syncPlatform();

    // 电脑版：页面是 app://（安全上下文），直接 fetch http:// 局域网同样会被拦，交给主进程发
    if (plat === 'electron' && window.A9Lan && window.A9Lan.request) {
      return window.A9Lan.request({ url: url, method: method, body: body, timeout: wait })
        .then(function (r) {
          return { status: r && r.status, text: (r && r.body) || '' };
        });
    }

    // 安卓：https://localhost 页面请求 http:// 属于混合内容，交给原生插件发
    if (plat === 'android') {
      var pl = syncPlugin();
      if (pl && pl.request) {
        return pl.request({ url: url, method: method, body: body, timeout: wait })
          .then(function (r) {
            return { status: r && r.status, text: (r && r.body) || '' };
          });
      }
    }

    return syncFetch(url, opts, wait).then(function (r) {
      return r.text().then(function (t) { return { status: r.status, text: t }; });
    });
  }

  function syncRespond(requestId, status, body) {
    var p = syncPlatform();
    try {
      if (p === 'electron' && window.A9Lan && window.A9Lan.respond) {
        window.A9Lan.respond({ requestId: requestId, status: status, body: body });
      } else if (p === 'android') {
        var pl = syncPlugin();
        if (pl && pl.respond) pl.respond({ requestId: requestId, status: status, body: body });
      }
    } catch (e) { /* 忽略 */ }
  }

  /** 对方把数据推过来：应用后回包 */
  function syncOnHostEvent(ev) {
    if (!ev || ev.type !== 'data') return;
    var result = { ok: true, added: 0, summary: null };
    try {
      var added = Store.importJSON(ev.body, ev.mode, { preferNewer: true });
      result.added = added;
      result.summary = Store.summary();
      render();
      toast('收到「' + (ev.device || '另一台设备') + '」的数据：' + added + ' 条更新', true);
    } catch (e) {
      result.ok = false;
      result.error = (e && e.message) || '应用失败';
      toast('同步失败：' + result.error);
    }
    syncRespond(ev.requestId, 200, JSON.stringify(result));
    renderSyncBody();
  }

  function syncBind() {
    if (syncBound) return;
    syncBound = true;
    var p = syncPlatform();
    try {
      if (p === 'electron' && window.A9Lan && window.A9Lan.onEvent) {
        window.A9Lan.onEvent(syncOnHostEvent);
      } else if (p === 'android') {
        var pl = syncPlugin();
        if (pl && pl.addListener) pl.addListener('event', syncOnHostEvent);
      }
    } catch (e) { /* 忽略 */ }
  }

  function bindSyncInput() {
    var inp = $('#syncAddr');
    if (!inp) return;
    inp.value = syncSt.addr;
    inp.addEventListener('input', function () { syncSt.addr = this.value; });
  }

  function syncBodyHTML() {
    var plat = syncPlatform();
    var canHost = plat === 'electron' || plat === 'android';
    var h = syncSt.host;
    var peer = syncSt.peer;

    var html = '<div class="sync-tip">手机、平板、电脑连同一个 WiFi 就能互传数据。全程走局域网，不经过任何服务器，也不用注册账号。</div>';

    /* ── 接收端 ── */
    html += '<div class="sync-block"><div class="sync-h"><b>这台设备作为接收方</b>' +
      (h.running ? '<span class="sync-live">已开启</span>' : '') + '</div>';
    if (!canHost) {
      html += '<div class="sync-s">' + (isIOSWeb()
        ? 'iOS 版是网页应用：既开不了接收端，也受浏览器安全限制连不上 http 局域网地址。换设备请用上面卡片的「导出 / 导入」。'
        : '浏览器里开不了接收端。用电脑版或安卓端开接收，浏览器这端去连它。') + '</div>';
    } else if (!h.running) {
      html += '<div class="sync-s">开启后，在另一台设备的「连接另一台设备」里输入下面的地址就能传数据。</div>' +
        '<button class="btn btn-primary btn-sm" data-act="lan-start"' + (syncSt.busy ? ' disabled' : '') + '>' +
        (syncSt.busy ? '正在开启…' : '开启接收') + '</button>';
    } else {
      html += '<div class="sync-addr"><span>' + esc(h.ip + ':' + h.port) + '</span>' +
        '<button class="btn btn-sm" data-act="lan-copy">复制</button></div>' +
        '<div class="sync-s">对方输入这个地址即可。这台设备保持开启就能随时被同步。</div>';
      if (h.ips && h.ips.length > 1) {
        html += '<div class="sync-s">这台设备有 ' + h.ips.length + ' 个网络地址，对方连不上就换一个：' +
          '<button class="btn btn-sm" data-act="lan-cycle" style="margin-left:6px">换一个</button></div>';
      }
      html += '<div class="sync-s sync-selftest">自测：在<b>这台设备</b>的浏览器里打开 ' +
        '<span class="sync-url">http://' + esc(h.ip + ':' + h.port) + '/a9/ping</span>' +
        ' ，能看到一段带 orders 的文字，就说明服务是好的，问题在网络。</div>';
      html += '<button class="btn btn-sm" data-act="lan-stop">关闭接收</button>';
    }
    html += '</div>';

    /* ── 客户端 ── */
    html += '<div class="sync-block"><div class="sync-h"><b>连接另一台设备</b></div>';
    if (plat === 'electron' || plat === 'android') {
      html += '<div class="sync-scan"><button class="btn btn-sm' + (syncSt.found.length ? '' : ' btn-primary') +
        '" data-act="lan-discover"' + (syncSt.scanning ? ' disabled' : '') + '>' +
        (syncSt.scanning ? '正在找…' : '自动查找设备') + '</button>' +
        '<span class="sync-scan-h">同一 WiFi 下开着「开启接收」的设备会出现在这里</span></div>' +
        syncFoundHTML();
    }
    html += '<div class="sync-row"><input class="inp" id="syncAddr" placeholder="或者手输 192.168.1.7:8766" autocomplete="off" inputmode="numeric">' +
      '<button class="btn btn-primary btn-sm" data-act="lan-connect"' + (syncSt.busy ? ' disabled' : '') + '>' +
      (syncSt.busy ? '连接中…' : '连接') + '</button></div>';

    if (peer) {
      var s = peer.summary || {};
      var mine = Store.summary();
      html += '<div class="sync-peer">' +
        '<div class="sync-peer-t">已连上 · ' + esc(peer.device || '另一台设备') + '</div>' +
        '<div class="sync-peer-s">对方 ' + (s.orders || 0) + ' 单 · ' + (s.customers || 0) + ' 位客户 · 待收 ¥' + money(s.due || 0) + '</div>' +
        '<div class="sync-peer-s">本机 ' + mine.orders + ' 单 · ' + mine.customers + ' 位客户</div>' +
        '</div>' +
        '<div class="sync-grp">从对方取回</div>' +
        '<div class="sync-btns">' +
        '<button class="btn btn-sm" data-act="lan-pull" data-mode="merge">合并进来</button>' +
        '<button class="btn btn-sm btn-danger" data-act="lan-pull" data-mode="replace">覆盖本机</button>' +
        '</div>' +
        '<div class="sync-grp">把我的发过去</div>' +
        '<div class="sync-btns">' +
        '<button class="btn btn-sm" data-act="lan-push" data-mode="merge">合并过去</button>' +
        '<button class="btn btn-sm btn-danger" data-act="lan-push" data-mode="replace">覆盖对方</button>' +
        '</div>' +
        '<div class="sync-note-soft">合并 = 只补对方没有的、以及对方更新的单，不会删数据。覆盖 = 整份替换，会先自动存快照。</div>';
    }
    html += '</div>';

    if (syncSt.note) html += '<div class="sync-note">' + esc(syncSt.note) + '</div>';
    return html;
  }

  /** 自动发现到的设备列表 */
  function syncFoundHTML() {
    if (!syncSt.found || !syncSt.found.length) return '';
    return '<div class="sync-found">' + syncSt.found.map(function (d) {
      var n = (d.summary && d.summary.orders) || 0;
      var due = (d.summary && d.summary.due) || 0;
      return '<button type="button" class="sync-found-i" data-act="lan-connect-to" data-addr="' +
        esc(d.ip + ':' + d.port) + '">' +
        '<span class="sf-name">' + esc(d.device || '另一台设备') + '</span>' +
        '<span class="sf-meta">' + esc(d.ip) + ' · ' + n + ' 单' + (due > 0 ? ' · 待收 ¥' + money(due) : '') + '</span>' +
        '<span class="sf-go">连接</span></button>';
    }).join('') + '</div>';
  }

  /** 广播扫一遍同网段的 A9 设备 */
  function syncDiscover() {
    var p = syncPlatform();
    if (!p) { toast('网页版不能自动发现，手输地址就行'); return; }
    syncBind();
    syncSt.scanning = true;
    syncSt.found = [];
    syncSt.note = '';
    renderSyncBody();
    var done = function (list) {
      syncSt.scanning = false;
      syncSt.found = list || [];
      if (!syncSt.found.length) {
        syncSt.note = '没找到设备。确认：① 对方已经点了「开启接收」；② 两台在同一 WiFi；' +
          '③ 电脑第一次开接收时 Windows 网络授权要允许「专用网络」。也可以直接手输地址。';
      }
      renderSyncBody();
    };
    var fail = function (e) {
      syncSt.scanning = false;
      syncSt.note = (e && e.message) || '查找失败';
      renderSyncBody();
    };
    try {
      if (p === 'electron') {
        window.A9Lan.discover(1800).then(function (r) { done(r && r.list); }, fail);
      } else {
        syncPlugin().discover({ timeout: 1800 }).then(function (r) { done(r && r.list); }, fail);
      }
    } catch (e) { fail(e); }
  }

  function renderSyncBody() {
    var el = $('#syncBody');
    if (!el) return;
    el.innerHTML = syncBodyHTML();
    bindSyncInput();
  }

  function openSyncModal() {
    syncBind();
    openModal(
      '<div class="modal-h"><h3>局域网同步</h3><div class="spacer"></div>' +
      '<button class="icon-btn" data-act="close-modal"><svg viewBox="0 0 24 24"><path d="M18 6L6 18M6 6l12 12"/></svg></button></div>' +
      '<div class="modal-b sync-body" id="syncBody">' + syncBodyHTML() + '</div>', true);
    bindSyncInput();
    // 已经开过接收端的话，刷新一次状态（比如从别的页面回来）
    if (syncSt.host.running) syncRefreshPayload();
  }

  function syncStartHost() {
    var p = syncPlatform();
    if (!p) { toast('这个环境开不了接收端'); return; }
    syncBind();
    syncSt.busy = true;
    syncSt.note = '';
    renderSyncBody();
    syncRefreshPayload();

    var done = function (r) {
      syncSt.busy = false;
      if (!r || r.error) {
        syncSt.note = (r && r.error) || '开启失败';
        toast('开启失败：' + syncSt.note);
      } else {
        syncSt.host = { running: true, ip: r.ip, port: r.port, ips: (r && r.ips) || [r.ip] };
        toast('接收已开启', true);
      }
      renderSyncBody();
    };
    var fail = function (e) {
      syncSt.busy = false;
      syncSt.note = (e && e.message) || '开启失败';
      toast('开启失败');
      renderSyncBody();
    };

    try {
      if (p === 'electron') {
        window.A9Lan.start(8766).then(done, fail);
      } else {
        syncPlugin().start({ port: 8766 }).then(done, fail);
      }
    } catch (e) { fail(e); }
  }

  function syncStopHost() {
    syncSt.busy = true;
    renderSyncBody();
    var done = function () {
      syncSt.busy = false;
      syncSt.host = { running: false, ip: '', port: 0, ips: [] };
      toast('接收已关闭');
      renderSyncBody();
    };
    try {
      if (syncPlatform() === 'electron') window.A9Lan.stop().then(done, done);
      else syncPlugin().stop().then(done, done);
    } catch (e) { done(); }
  }

  function syncConnect() {
    var addr = String(syncSt.addr || '').trim()
      .replace(/^https?:\/\//i, '')
      .replace(/\/.*$/, '');
    if (!addr) { toast('先输入对方显示的地址'); return; }
    if (addr.indexOf(':') < 0) addr += ':8766';
    syncSt.addr = addr;
    syncSt.busy = true;
    syncSt.note = '';
    syncSt.peer = null;
    renderSyncBody();

    syncHttp('http://' + addr + '/a9/ping', { cache: 'no-store' }, 6000)
      .then(function (r) { return JSON.parse(r.text || '{}'); })
      .then(function (j) {
        syncSt.busy = false;
        if (!j || !j.ok) throw new Error('对方不是本应用');
        syncSt.peer = { addr: addr, device: j.device || '另一台设备', summary: j.summary || {} };
        syncSt.note = '';
        renderSyncBody();
      })
      .catch(function () {
        syncSt.busy = false;
        syncSt.peer = null;
        syncSt.note = '连不上 ' + addr + '。按顺序查：\n' +
          '① 两台设备连的是同一个 WiFi（手机连 4G、电脑连有线但不同路由器，都不行）\n' +
          '② 对方已经点了「开启接收」，地址和端口要和屏幕上显示的完全一致\n' +
          '③ 电脑上第一次开启时，Windows 会弹网络授权，要允许「专用网络」\n' +
          '④ 路由器开了「AP 隔离」的话，设备之间互相访问不了';
        renderSyncBody();
      });
  }

  /** 从对方拉数据，应用到自己这里 */
  function syncPull(mode) {
    var peer = syncSt.peer;
    if (!peer) return;
    var cnt = (peer.summary && peer.summary.orders) || 0;
    if (mode === 'replace') {
      if (!confirm('用对方的 ' + cnt + ' 单覆盖本机？\n\n本机现有的 ' + Store.summary().orders + ' 单会被替换掉（会先自动存一张快照，能回滚）。')) return;
      Store.takeSnapshot('sync-replace', { force: true });
    }
    syncSt.busy = true;
    syncSt.note = '正在取回…';
    renderSyncBody();

    syncHttp('http://' + peer.addr + '/a9/data', { cache: 'no-store' }, 12000)
      .then(function (r) { return r.text; })
      .then(function (text) {
        var added = Store.importJSON(text, mode, { preferNewer: mode === 'merge' });
        syncSt.busy = false;
        syncSt.note = '';
        render();
        renderSyncBody();
        toast(mode === 'replace' ? '已用对方数据覆盖本机' : ('合并完成，' + added + ' 条变化'), true);
      })
      .catch(function (e) {
        syncSt.busy = false;
        syncSt.note = '取回失败：' + ((e && e.message) || '网络中断');
        renderSyncBody();
      });
  }

  /** 把本机数据推给对方 */
  function syncPush(mode) {
    var peer = syncSt.peer;
    if (!peer) return;
    if (mode === 'replace') {
      if (!confirm('用本机的 ' + Store.summary().orders + ' 单覆盖对方？\n\n对方那边的数据会被整份替换掉（对方会先自动存快照）。')) return;
    }
    syncSt.busy = true;
    syncSt.note = '正在发送…';
    renderSyncBody();

    var body = Store.exportJSON();
    syncHttp('http://' + peer.addr + '/a9/data?mode=' + mode, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: body
    }, 15000)
      .then(function (r) { return JSON.parse(r.text || '{}'); })
      .then(function (j) {
        syncSt.busy = false;
        if (!j || !j.ok) throw new Error((j && j.error) || '对方处理失败');
        syncSt.note = '';
        renderSyncBody();
        toast(mode === 'replace' ? '已覆盖对方数据' : ('已发送，对方新增 ' + (j.added || 0) + ' 条'), true);
      })
      .catch(function (e) {
        syncSt.busy = false;
        syncSt.note = '发送失败：' + ((e && e.message) || '网络中断');
        renderSyncBody();
      });
  }

  /* 数据一变就把最新 payload 交给原生层（接收端随时能给出最新数据） */
  Store.onChange(function () {
    if (syncSt.host.running) syncRefreshPayload();
  });

  /* ==========================================================
     视图：设置
     ========================================================== */
  function viewSettings() {
    var s = Store.settings();
    var trashN = Store.trashOrders().length;
    var tplRows = Store.templates().map(function (t) {
      return '<div class="set-row" style="padding:9px 0">' +
        '<div><div class="set-t">' + esc(t.service || '未填') + (t.tier ? ' · ' + esc(t.tier) : '') + '</div>' +
        '<div class="set-s">自动带出 ¥' + money(t.amount) + '</div></div>' +
        '<div class="spacer"></div>' +
        '<button class="icon-btn del" title="删除" data-act="del-template" data-id="' + esc(t.id) + '">' +
        '<svg viewBox="0 0 24 24"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6"/></svg></button></div>';
    }).join('');
    var reps = Store.repeatGroups();
    var repRows = reps.map(function (r) {
      return '<div class="set-row" style="padding:10px 0">' +
        '<div style="min-width:0"><div class="set-t">' + esc(r.customer) + ' · ' + esc(r.service || '代打') +
        (r.tier ? ' · ' + esc(r.tier) : '') + '</div>' +
        '<div class="set-s">' + repeatLabel(r.every) + ' · ¥' + money(r.amount) +
        ' · 下次 ' + esc(r.nextDate) +
        (r.nextDate && r.nextDate <= todayStr() && !r.paused ? ' <b style="color:var(--accent)">（到了，待生成）</b>' : '') +
        ' · 已生成 ' + r.count + ' 单' +
        (r.paused ? ' · <b style="color:var(--amber)">已暂停</b>' : '') + '</div></div>' +
        '<div class="spacer"></div>' +
        '<button class="btn btn-sm" data-act="rep-next" data-id="' + esc(r.id) + '">生成下一单</button>' +
        '<button class="btn btn-sm ' + (r.paused ? 'btn-on' : '') + '" data-act="rep-toggle" data-id="' + esc(r.id) + '">' +
        (r.paused ? '恢复' : '暂停') + '</button></div>';
    }).join('');

    var snaps = Store.snapshots();
    var snapRows = snaps.length ? snaps.map(function (x) {
      return '<div class="set-row" style="padding:9px 0">' +
        '<div><div class="set-t">' + snapReason(x.reason) + ' · ' + fmtTime(x.t) + '</div>' +
        '<div class="set-s">' + x.orders + ' 单 · ' + x.kb + ' KB · ' + agoText(x.t) + '</div></div>' +
        '<div class="spacer"></div>' +
        '<button class="btn btn-sm" data-act="restore-snap" data-id="' + esc(x.id) + '">回滚</button></div>';
    }).join('') : '<div class="set-s" style="padding:8px 0">还没有快照。记过单之后会自动留一份。</div>';

    var tags = s.services.map(function (t) {
      return '<span class="tag-x">' + esc(t) + '<button data-act="del-service" data-v="' + esc(t) + '" title="删除">×</button></span>';
    }).join('');

    var orders = Store.orders();
    var used = (function () {
      try { return new Blob([Store.exportJSON()]).size; } catch (e) { return 0; }
    })();

    return '<div class="card">' +
      '<div class="card-h"><h3>数据备份</h3><span class="card-h-sub">数据只在本机，建议定期导出一份</span></div>' +
      '<div class="set-row"><div><div class="set-t">局域网同步</div>' +
      '<div class="set-s">手机、平板、电脑连同一个 WiFi 直接互传，可选覆盖或合并</div></div>' +
      '<div class="spacer"></div><button class="btn btn-sm btn-primary" data-act="lan-open">打开</button></div>' +
      '<div class="set-row"><div><div class="set-t">导出 JSON 备份</div>' +
      '<div class="set-s">包含全部订单、客户备注和预设，换设备时用它恢复</div></div>' +
      '<div class="spacer"></div><button class="btn" data-act="export-json">导出</button></div>' +
      '<div class="set-row"><div><div class="set-t">导出 CSV 表格</div>' +
      '<div class="set-s">可以直接用 Excel / WPS 打开对账</div></div>' +
      '<div class="spacer"></div><button class="btn" data-act="export-csv">导出</button></div>' +
      '<div class="set-row"><div><div class="set-t">从备份导入</div>' +
      '<div class="set-s">可以覆盖，也可以合并进来；导入前会自动留一张快照</div></div>' +
      '<div class="spacer"></div><button class="btn" data-act="pick-import">选择文件</button>' +
      '<input type="file" id="importFile" accept=".json,application/json" style="display:none"></div>' +
      '<div class="set-row"><div><div class="set-t" style="color:var(--red)">清空全部数据</div>' +
      '<div class="set-s">不可恢复，请先导出备份</div></div>' +
      '<div class="spacer"></div><button class="btn btn-danger" data-act="do-reset">清空</button></div>' +
      '</div>' +

      '<div class="card" style="margin-top:14px">' +
      '<div class="card-h"><h3>周期单</h3><span class="card-h-sub">到日子自动生成，钱分开算</span></div>' +
      (repRows || '<div class="set-s" style="padding:8px 0">还没有周期单。记单时选「每周 / 每两周 / 每月」就会出现在这里。</div>') +
      '</div>' +

      '<div class="card" style="margin-top:14px">' +
      '<div class="card-h"><h3>自动快照</h3><span class="card-h-sub">最多 5 份 · 随时能回滚</span></div>' +
      snapRows +
      '<div class="set-row" style="padding-top:12px;border-top:1px solid var(--line)">' +
      '<div><div class="set-t">现在备份一份</div>' +
      '<div class="set-s">改动数据前会自动留一份，也可以手动点</div></div>' +
      '<div class="spacer"></div><button class="btn btn-sm" data-act="snap-now">立即备份</button></div>' +
      '</div>' +

      '<div class="card" style="margin-top:14px">' +
      '<div class="card-h"><h3>代打内容预设</h3><span class="card-h-sub">记单时可以一键点选</span></div>' +
      '<div class="tag-manage">' + tags + '</div>' +
      '<div style="display:flex;gap:8px;margin-top:14px">' +
      '<input class="inp" id="newService" placeholder="新增一项，例如：S级车冲传奇" style="flex:1">' +
      '<button class="btn btn-primary" data-act="add-service">添加</button></div>' +
      '<div class="set-s" style="margin-top:10px">不影响已有订单，只影响记单时的快捷选项。</div>' +
      '</div>' +

      '<div class="card" style="margin-top:14px">' +
      '<div class="card-h"><h3>常用价</h3><span class="card-h-sub">记单选到项目+档位时自动带出</span></div>' +
      (tplRows || '<div class="set-s" style="padding:6px 0">还没有常用价。记单时点金额旁的「存为常用价」就会出现在这里。</div>') +
      '</div>' +

      '<div class="card" style="margin-top:14px">' +
      '<div class="card-h"><h3>最近删除</h3><span class="card-h-sub">保留 30 天，可随时找回</span></div>' +
      '<div class="set-row"><div><div class="set-t">回收站</div>' +
      '<div class="set-s">误删的订单会先放到这里，不会立刻消失</div></div>' +
      '<div class="spacer"></div>' +
      '<button class="btn" data-act="open-trash">查看' + (trashN > 0 ? '（' + trashN + '）' : '') + '</button></div>' +
      '</div>' +

      '<div class="card" style="margin-top:14px">' +
      '<div class="card-h"><h3>关于</h3></div>' +
      '<div class="set-row"><div><div class="set-t">A9代驾小助手 · NITRO LEDGER</div>' +
      '<div class="set-s">狂野飙车9 代打记录助手 · v' + APP_VERSION + '<br>' +
      '纯本地运行，不联网、不上传，数据只在这台设备上</div></div></div>' +
      '<div class="set-row"><div><div class="set-t">当前数据量</div>' +
      '<div class="set-s">' + orders.length + ' 单 · 数据约 ' + (used / 1024).toFixed(1) + ' KB · 本地占用 ' +
      (Store.usage() / 1024).toFixed(0) + ' KB' + (Store.usage() > 3.4 * 1024 * 1024 ? ' <b style="color:var(--red)">快满了，先导出备份</b>' : '') + '</div></div>' +
      '<div class="spacer"></div><span class="chip ' + (Store.storageOK ? 'done' : 'over') + '">' +
      (Store.storageOK ? '本地存储正常' : '存储不可用') + '</span></div>' +
      '<div class="set-row"><div><div class="set-t">关于客户密码</div>' +
      '<div class="set-s">联系方式里的账号密码存在本机，导出 JSON 时是<b>明文</b>。<br>别把备份文件发给别人，也别存到网盘共享目录。</div></div></div>' +
      '</div>' +

      '<div class="card" style="margin-top:14px">' +
      '<div class="card-h"><h3>关于作者</h3><span class="card-h-sub">用着有问题可以找我</span></div>' +
      '<div class="author-box">' +
      '<div class="author-avatar" id="authorAvatar"><span>戏</span>' +
      '<img src="assets/author.png" alt="戏蝶舞" onerror="this.remove()"></div>' +
      '<div class="author-main"><div class="author-name">戏蝶舞</div>' +
      '<div class="author-sub">A9代驾小助手 · 作者</div></div></div>' +
      '<div class="set-row"><div><div class="set-t">QQ</div>' +
      '<div class="set-s mono">3188525508</div></div>' +
      '<div class="spacer"></div>' +
      '<button class="btn btn-sm" data-act="copy-text" data-v="3188525508" data-label="QQ">复制</button></div>' +
      '<div class="set-row"><div><div class="set-t">B站主页</div>' +
      '<div class="set-s">space.bilibili.com/629007113</div></div>' +
      '<div class="spacer"></div>' +
      '<a class="btn btn-sm" href="https://space.bilibili.com/629007113" target="_blank" rel="noopener noreferrer">打开</a></div>' +
      '</div>';
  }

  /* ==========================================================
     记单 / 编辑表单
     ========================================================== */
  function openOrderForm(idOrData) {
    var s = Store.settings();
    var o = typeof idOrData === 'string' ? Store.getOrder(idOrData) : (idOrData || null);
    var isNew = !(o && o.id);
    var d = o || {
      customer: '', platform: s.platforms[0] || 'iOS', channel: '', service: '', tier: '',
      rankFrom: '', rankTo: '', amount: '', tip: '', received: 0, paidAt: '',
      status: 'doing', date: todayStr(), due: '', note: ''
    };
    if (!d.channel) d.channel = '';

    /* 价格待定：先把单记下，等比赛结算了再定价 */
    var isPending = isNew ? false : isPendingOrder(d);

    var platOpts = (d.platform ? '' : '<option value="" selected>未选</option>') +
      s.platforms.map(function (p) {
        return '<option value="' + esc(p) + '"' + (d.platform === p ? ' selected' : '') + '>' + esc(p) + '</option>';
      }).join('');

    var chOpts = '<option value="">未选</option>' + Store.channels().map(function (c) {
      return '<option value="' + esc(c) + '"' + (d.channel === c ? ' selected' : '') + '>' + esc(c) + '</option>';
    }).join('');

    var repEvery = (o && o.repeat && o.repeat.every) ? o.repeat.every : 0;
    var REP_OPTS = [[0, '不重复'], [7, '每周'], [14, '每两周'], [30, '每月']];
    var repSeg = REP_OPTS.map(function (r) {
      return '<button type="button" data-act="set-repeat" data-v="' + r[0] + '"' +
        (repEvery === r[0] ? ' class="on"' : '') + '>' + r[1] + '</button>';
    }).join('');

    var svcChips = svcChipsHTML();

    var statusSeg = ['todo', 'doing', 'done'].map(function (k) {
      return '<button type="button" data-act="seg-status" data-v="' + k + '" class="' + (d.status === k ? 'on' : '') + '">' + STATUS_TEXT[k] + '</button>';
    }).join('');

    openModal(
      '<div class="modal-h"><h3>' + (isNew ? '记一单' : '编辑订单') + '</h3><div class="spacer"></div>' +
      (isNew ? '' : '<button class="icon-btn" title="以此再记一单" data-act="clone-order" data-id="' + esc(o.id) + '">' +
        '<svg viewBox="0 0 24 24"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/></svg></button>') +
      '<button class="icon-btn" data-act="close-modal"><svg viewBox="0 0 24 24"><path d="M18 6L6 18M6 6l12 12"/></svg></button></div>' +

      '<div class="modal-b">' +
      '<input type="hidden" id="f_id" value="' + (isNew ? '' : esc(o.id)) + '">' +
      '<input type="hidden" id="f_status" value="' + esc(d.status) + '">' +
      '<input type="hidden" id="f_pending" value="' + (isPending ? '1' : '') + '">' +

      '<div class="field"><label>客户昵称' + (d.customer === '未命名客户' ? '' : '<span class="req">*</span>') + '</label>' +
      '<input class="inp" id="f_customer" autocomplete="off" autocapitalize="off" spellcheck="false"' +
      ' data-unnamed="' + (d.customer === '未命名客户' ? '1' : '') + '"' +
      ' placeholder="' + (d.customer === '未命名客户' ? '还没填，之后可以再补' : '输入昵称，新客户会自动建档') + '"' +
      ' value="' + esc(d.customer === '未命名客户' ? '' : d.customer) + '">' +
      '<div class="sug" id="custSug"></div></div>' +

      '<div class="form-line">' +
      '<div class="field" style="flex:1 1 110px"><label>平台<span class="auto-tag" id="platAuto" style="display:none">老客默认</span></label>' +
      cselWrap('<select id="f_platform">' + platOpts + '</select>', 'f_platform') + '</div>' +
      '<div class="field" id="f_channelWrap" style="flex:1 1 110px' + (d.platform === '安卓' ? '' : ';display:none') + '"><label>渠道</label>' +
      cselWrap('<select id="f_channel">' + chOpts + '</select>', 'f_channel') + '</div>' +
      '<div class="field" style="flex:1.35 1 168px"><label>进度状态</label><div class="seg" id="f_seg">' + statusSeg + '</div></div>' +
      '</div>' +

      '<div class="form-line">' +
      '<div class="field" style="flex:1 1 100%"><label>重复<span class="auto-tag" id="repTag" style="display:none">自动生成</span></label>' +
      '<div class="seg" id="f_repeat" data-v="' + repEvery + '">' + repSeg + '</div>' +
      '<div class="set-s" style="margin-top:6px;font-size:11.5px;line-height:1.6">' +
      '选了重复，到日子会自动生成一张新的「待开打」单，钱分开算。</div></div>' +
      '</div>' +

      '<div class="field"><label>代打内容<span class="req">*</span></label>' +
      '<div class="svc-line">' +
      '<input class="inp" id="f_service" placeholder="随便写，或点下面的快捷项" value="' + esc(d.service) + '">' +
      cselWrap('<select id="f_tier">' +
      ['', '一档', '二档', '三档', '四档', '五档'].map(function (t) {
        return '<option value="' + t + '"' + (d.tier === t ? ' selected' : '') + '>' + (t || '档位') + '</option>';
      }).join('') + '</select>', 'f_tier', '', 'tier-sel') + '</div>' +
      '<div class="chips" id="svcChips">' + svcChips + '</div></div>' +

      '<div class="field"><label>成绩（选填）</label>' +
      '<input class="inp" id="f_result" autocomplete="off" spellcheck="false"' +
      ' placeholder="第 37 名 / 前 8% / 12800 分" value="' + esc(d.result || '') + '">' +
      '<div class="set-s" style="margin-top:6px;font-size:11.5px">比赛结束再填也行，填了回头对账有据可查。</div></div>' +

      '<div class="field-row">' +
      '<div class="field"><label class="label-row"><span>金额（元）</span>' +
      '<button type="button" class="mini-link" data-act="save-template">存为常用价</button></label>' +
      '<div class="amount-line">' +
      '<input type="number" inputmode="decimal" step="0.01" class="inp mono" id="f_amount"' +
      ' placeholder="' + (isPending ? '结算后再填' : '0') + '"' + (isPending ? ' disabled' : '') +
      ' value="' + (isPending ? '' : (d.amount === 0 && !isNew ? '0' : esc(d.amount))) + '">' +
      '<button type="button" class="pending-btn' + (isPending ? ' on' : '') + '" data-act="toggle-pending" id="pendingBtn">待定</button>' +
      '</div></div>' +
      '<div class="field"><label>加急 / 其他费</label>' +
      '<input type="number" inputmode="decimal" step="0.01" class="inp mono" id="f_tip" placeholder="0" value="' + (d.tip ? esc(d.tip) : '') + '"></div>' +
      '</div>' +

      '<div class="form-line">' +
      '<div class="field" style="flex:1 1 120px"><label>接单日期</label>' +
      '<input type="date" class="inp" id="f_date" value="' + esc(d.date) + '"></div>' +
      '<div class="field" style="flex:1 1 120px"><label>交付截止</label>' +
      '<input type="date" class="inp" id="f_due" value="' + esc(d.due) + '"></div>' +
      '<div class="field" style="flex:1 1 130px"><label>已收（元）</label>' +
      '<div class="recv-line">' +
      '<input type="number" inputmode="decimal" step="0.01" class="inp mono" id="f_received" placeholder="0" value="' + (d.received ? esc(d.received) : '') + '">' +
      '<button type="button" class="recv-btn" data-act="recv-full">全收</button>' +
      '</div></div>' +
      '<div class="field" style="flex:1 1 120px"><label>收款日期</label>' +
      '<input type="date" class="inp" id="f_paidAt" value="' + esc(d.paidAt || '') + '">' +
      '<div class="set-s" style="margin-top:6px;font-size:11px">' +
      (Array.isArray(d.payments) && d.payments.length > 1
        ? '已收 ' + d.payments.length + ' 笔，这里改最后一笔'
        : '收入按这天统计') + '</div></div></div>' +

      '<button type="button" class="more-toggle" data-act="toggle-more" id="moreToggle">' +
      '<span id="moreToggleTxt">' + ((d.rankFrom || d.rankTo || d.note) ? '收起段位 / 备注' : '段位 / 备注（选填）') + '</span>' +
      '<i>' + ((d.rankFrom || d.rankTo || d.note) ? '−' : '+') + '</i></button>' +

      '<div class="more-box" id="moreBox"' + ((d.rankFrom || d.rankTo || d.note) ? '' : ' hidden') + '>' +
      '<div class="field-row">' +
      '<div class="field"><label>当前段位</label><input class="inp" id="f_rankFrom" autocomplete="off" placeholder="如 钻石" value="' + esc(d.rankFrom) + '">' +
      '<div class="sug" id="rankFromSug"></div></div>' +
      '<div class="field"><label>目标段位</label><input class="inp" id="f_rankTo" autocomplete="off" placeholder="如 钻石" value="' + esc(d.rankTo) + '">' +
      '<div class="sug" id="rankToSug"></div></div>' +
      '</div>' +
      '<div class="hint-line">多人上：青铜 → 白银 → 黄金 → 白金 → 翡翠 → 钻石 → 精英 → 宗师 → 传奇<br>' +
      '多人下：小白 → 菜鸟 → 职业 → 精英 → 大师</div>' +

      '<div class="field" style="margin-bottom:0"><label>备注</label>' +
      '<textarea class="inp" id="f_note" placeholder="比如：要用他的车库、别动他的货币…">' + esc(d.note) + '</textarea></div>' +
      '</div>' +
      '</div>' +

      '<div class="modal-f">' +
      (isNew ? '' : '<button class="btn btn-danger left" data-act="del-order-form" data-id="' + esc(o.id) + '">删除</button>') +
      '<button class="btn" data-act="close-modal">取消</button>' +
      (isPending
        ? '<button class="btn" data-act="save-order">暂存</button>' +
          '<button class="btn btn-primary" data-act="save-order" data-settle="1">结算并保存</button>'
        : '<button class="btn btn-primary" data-act="save-order">' + (isNew ? '保存' : '保存修改') + '</button>') +
      '</div>', true);

    syncServiceUI();
  }

  function saveOrder(settleNow) {
    var customer = (($('#f_customer') || {}).value || '').trim();
    var amountRaw = ($('#f_amount') || {}).value || '';
    var tipRaw = ($('#f_tip') || {}).value || '';
    // 快速记单留下的空名字：允许继续空着，保持「未命名客户」
    var wasUnnamed = $('#f_customer') && $('#f_customer').getAttribute('data-unnamed') === '1';
    if (!customer && !wasUnnamed) { toast('客户昵称不能空'); return; }
    if (!customer && wasUnnamed) customer = '未命名客户';

    var pendingNow = ($('#f_pending') || {}).value === '1';

    // 点「结算并保存」时必须已经定价
    if (settleNow) {
      if (amountRaw === '' || isNaN(parseFloat(amountRaw))) { toast('结算要填一个金额'); return; }
      pendingNow = false;
    }
    if (!pendingNow && (amountRaw === '' || isNaN(parseFloat(amountRaw)))) {
      toast('金额填一下，或者点「待定」先记着');
      return;
    }

    var amount = pendingNow ? 0 : Math.round((parseFloat(amountRaw) || 0) * 100) / 100;
    var tip = tipRaw === '' ? 0 : Math.round((parseFloat(tipRaw) || 0) * 100) / 100;
    if (amount < 0 || tip < 0) { toast('金额不能是负数'); return; }
    if (amount > 999999 || tip > 999999) { toast('金额太大了，检查一下'); return; }

    var total = amount + tip;
    var recvRaw = ($('#f_received') || {}).value || '';
    var received = recvRaw === '' ? 0 : (parseFloat(recvRaw) || 0);
    if (received < 0) { toast('已收金额不能是负数'); return; }
    if (received > total) received = total;
    // 收款日期：收到钱才有，没填就默认今天
    var paidAtRaw = ($('#f_paidAt') || {}).value || '';
    var paidAt = received > 0 ? (paidAtRaw || todayStr()) : '';

    // 平台允许为空（快速记单没选平台），不要偷偷兜底成 iOS
    var platform = ($('#f_platform') || {}).value || '';

    var data = {
      customer: customer,
      platform: platform,
      channel: platform === '安卓' ? (($('#f_channel') || {}).value || '') : '',
      service: (($('#f_service') || {}).value || '').trim(),
      tier: (($('#f_tier') || {}).value || ''),
      rankFrom: (($('#f_rankFrom') || {}).value || '').trim(),
      rankTo: (($('#f_rankTo') || {}).value || '').trim(),
      amount: amount,
      tip: tip,
      received: received,
      paidAt: paidAt,
      status: ($('#f_status') || {}).value || 'done',
      date: ($('#f_date') || {}).value || todayStr(),
      due: ($('#f_due') || {}).value || '',
      note: (($('#f_note') || {}).value || '').trim(),
      result: (($('#f_result') || {}).value || '').trim(),
      pending: pendingNow
    };

    var repEl = $('#f_repeat');
    var repEveryNew = repEl ? (parseInt(repEl.dataset.v, 10) || 0) : 0;
    var idEarly = ($('#f_id') || {}).value || '';
    var curO = idEarly ? Store.getOrder(idEarly) : null;
    var oldRepeat = (curO && curO.repeat) ? curO.repeat : null;

    if (repEveryNew > 0) {
      data.repeat = { id: (oldRepeat && oldRepeat.id) || Store.uid(), every: repEveryNew };
    } else {
      data.repeat = null;
      // 原来是周期单，现在改成不重复 → 顺带把这整条链停掉，免得又生成
      if (oldRepeat && oldRepeat.id) Store.setRepeatPaused(oldRepeat.id, true);
    }

    var id = ($('#f_id') || {}).value || '';
    if (id) {
      Store.updateOrder(id, data);
      toast(repEveryNew > 0 ? '已保存（' + repeatLabel(repEveryNew) + '自动生成）' : '已保存修改', true);
    } else {
      Store.addOrder(data);
      toast(repEveryNew > 0 ? ('已记下，之后' + repeatLabel(repEveryNew) + '自动生成') : '已记下这一单', true);
    }
    closeModal();
    render();
  }

  /* ==========================================================
     导入 / 导出
     ========================================================== */
  /** 当前跑在哪：'app' 安卓原生壳 / 'desktop' 电脑版 / 'web' 浏览器 */
  function envKind() {
    var C = window.Capacitor;
    if (C && typeof C.isNativePlatform === 'function' && C.isNativePlatform()) return 'app';
    if (navigator.userAgent && navigator.userAgent.indexOf('Electron') >= 0) return 'desktop';
    return 'web';
  }

  /**
   * 保存文件。三端行为不同，但共同点是「用户能知道存哪了」：
   * - 安卓：写进应用缓存目录，再唤起系统分享面板（可「保存到文件」/发微信）
   * - 电脑版：主进程弹保存对话框，自己选路径
   * - 浏览器：走下载目录
   */
  function download(filename, content, mime) {
    var kind = envKind();

    if (kind === 'app') {
      var P = (window.Capacitor && window.Capacitor.Plugins) || {};
      if (P.Filesystem && P.Filesystem.writeFile) {
        return P.Filesystem.writeFile({
          path: filename,
          data: content,
          directory: 'CACHE',
          encoding: 'utf8'
        }).then(function (res) {
          if (P.Share && P.Share.share) {
            return P.Share.share({
              title: filename,
              dialogTitle: '保存备份文件',
              files: [res.uri]
            }).then(function () {
              toast('已发送 / 已保存', true);
            }).catch(function () {
              toast('已生成备份，再点一次「导出」可重新选保存位置');
            });
          }
          toast('备份已生成', true);
        }).catch(function (err) {
          toast('导出失败：' + ((err && err.message) || '未知原因'));
        });
      }
    }

    try {
      var blob = new Blob([content], { type: mime || 'application/json;charset=utf-8' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { URL.revokeObjectURL(url); a.remove(); }, 800);
      return true;
    } catch (e) {
      toast('导出失败：' + e.message);
      return false;
    }
  }

  function exportCSV() {
    var orders = Store.orders().slice().sort(function (a, b) { return a.date < b.date ? 1 : -1; });
    var head = ['接单日期', '客户', '平台', '渠道', '代打内容', '档位', '当前段位', '目标段位', '金额', '加急费', '应收', '已收', '待收', '结算', '进度', '截止日期', '备注'];
    var lines = [head.join(',')];
    orders.forEach(function (o) {
      var row = [
        o.date, o.customer, o.platform, o.channel || '', o.service, o.tier || '', o.rankFrom, o.rankTo,
        o.amount, o.tip, totalOf(o), receivedOf(o), unpaidOf(o),
        isPaid(o) ? '已结清' : (isPartPaid(o) ? '部分' : '未收'),
        STATUS_TEXT[o.status] || '', o.due, o.note
      ].map(function (v) {
        v = String(v == null ? '' : v);
        return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
      });
      lines.push(row.join(','));
    });
    download('A9代驾小助手-' + todayStr() + '.csv', '\ufeff' + lines.join('\r\n'), 'text/csv;charset=utf-8');
    var kc = envKind();
    if (kc === 'desktop') toast('选好保存位置就存下了', true);
    else if (kc === 'web') toast('CSV 已存到浏览器下载目录', true);

  }

  function exportJSON() {
    var kj = envKind();
    var sent = download('A9代驾小助手备份-' + todayStr() + '.json', Store.exportJSON());
    if (sent === false) return;
    Store.markExported();
    if (kj === 'desktop') toast('在弹窗里选位置，文件就存那儿', true);
    else if (kj === 'web') toast('备份已存到浏览器下载目录', true);
    if (ui.tab === 'dashboard') render();
  }

  /* ==========================================================
     渲染 + 事件
     ========================================================== */
  /* ---------------- 动效：导航滑块 ---------------- */
  var pillReady = false, indReady = false;

  /** 系统要求减少动态效果时，不做位移动画 */
  function reduceMotion() {
    try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch (e) { return false; }
  }

  var pillTab = '';
  /** 侧边栏选中块滑过去（首帧、缩放、减少动效时直接归位） */
  function moveNavPill(instant) {
    var nav = document.getElementById('sideNav');
    var pill = document.getElementById('navPill');
    if (!nav || !pill) return;
    // tab 没变就别再算了：读 offsetTop/offsetHeight 会强制整页布局，
    // 在几十单的页面上（改状态、收款后重绘）这笔开销很不划算
    if (!instant && pillTab === ui.tab) return;
    if (getComputedStyle(nav).display === 'none') { pill.style.opacity = '0'; pillTab = ''; return; }
    var act = nav.querySelector('.nav-item.active');
    if (!act) { pill.style.opacity = '0'; pillTab = ''; return; }
    var jump = instant || !pillReady || reduceMotion();
    if (jump) pill.style.transition = 'none';
    pill.style.transform = 'translateY(' + act.offsetTop + 'px)';
    pill.style.height = act.offsetHeight + 'px';
    pill.style.opacity = '1';
    if (jump) { void pill.offsetWidth; pill.style.transition = ''; }
    pillReady = true;
    pillTab = ui.tab;
  }

  var indTab = '';
  /** 手机底栏那根短横线 */
  function moveTabInd(instant) {
    var bar = document.getElementById('tabbar');
    var ind = document.getElementById('tabInd');
    if (!bar || !ind) return;
    if (!instant && indTab === ui.tab) return;
    // fixed 元素的 offsetParent 恒为 null，判断显示与否只能用计算样式
    if (getComputedStyle(bar).display === 'none') { ind.style.opacity = '0'; indTab = ''; return; }
    var act = bar.querySelector('a.active');
    if (!act) { ind.style.opacity = '0'; return; }
    var jump = instant || !indReady || reduceMotion();
    if (jump) ind.style.transition = 'none';
    ind.style.transform = 'translateX(' + (act.offsetLeft + act.offsetWidth / 2 - 13) + 'px)';
    ind.style.opacity = '1';
    if (jump) { void ind.offsetWidth; ind.style.transition = ''; }
    indReady = true;
    indTab = ui.tab;
  }

  /* 切页动画：优先用 WAAPI 播，避免 `void offsetWidth` 那次整页强制布局
     （90 单的列表上，这一下同步布局就是几十毫秒） */
  function playTabIn(v) {
    if (reduceMotion()) return;
    if (v.animate) {
      try {
        if (v._tabAnim) v._tabAnim.cancel();
        v._tabAnim = v.animate([
          { opacity: 0, transform: 'translateY(9px) scale(.995)', filter: 'blur(3px)' },
          { opacity: 1, filter: 'blur(0px)', offset: 0.55 },
          { opacity: 1, transform: 'none', filter: 'none' }
        ], { duration: 200, easing: 'cubic-bezier(.22,.9,.3,1)', fill: 'both' });
        v._tabAnim.onfinish = function () {
          if (v._tabAnim) { v._tabAnim.cancel(); v._tabAnim = null; }
        };
        return;
      } catch (e) { /* 老内核退回 CSS 动画 */ }
    }
    v.classList.remove('tab-in');
    void v.offsetWidth;
    v.classList.add('tab-in');
  }

  var mainCache = null;
  function mainScroller() {
    if (!mainCache || !mainCache.isConnected) mainCache = document.querySelector('.main');
    return mainCache;
  }

  /** 只负责把当前 tab 的内容塞进 #view */
  function fillView(v) {
    if (ui.tab === 'dashboard') v.innerHTML = viewDashboard();
    else if (ui.tab === 'orders') v.innerHTML = viewOrders();
    else if (ui.tab === 'customers') v.innerHTML = viewCustomers();
    else if (ui.tab === 'stats') v.innerHTML = viewStats();
    else v.innerHTML = viewSettings();
  }

  /** 内容进去之后的收尾：导航态、图表、滑块、动画、滚动归位、列表填充 */
  function afterFill(v, opts, deferList) {
    document.querySelectorAll('[data-tab]').forEach(function (el) {
      el.classList.toggle('active', el.getAttribute('data-tab') === ui.tab);
    });
    syncAllCsel();
    paintCharts();
    moveNavPill(!opts.animate);
    moveTabInd(!opts.animate);

    if (opts.animate) playTabIn(v);

    // 列表再缓一帧：把「建外壳」和「建列表」拆到两帧，单帧不会顶到 100ms
    // 注意：不能写成 requestAnimationFrame(refreshCustGrid) —— rAF 会把时间戳当第一个参数传进去
    if (ui.tab === 'orders') {
      if (deferList) requestAnimationFrame(function () { refreshOrderList(); }); else refreshOrderList();
    } else if (ui.tab === 'customers') {
      if (deferList) requestAnimationFrame(function () { refreshCustGrid(); }); else refreshCustGrid();
    }

    var y = typeof opts.scroll === 'number' ? opts.scroll : 0;
    // 桌面滚动载体是 .main，手机是 window；都直接跳，不要平滑滚动
    var mEl = mainScroller();
    if (mEl) mEl.scrollTop = y;
    try { window.scrollTo({ top: y, left: 0, behavior: 'instant' }); }
    catch (e) { try { window.scrollTo(0, y); } catch (e2) { /* 忽略 */ } }
    v.scrollTop = y;
  }

  var renderSeq = 0;

  function render(opts) {
    opts = opts || {};
    var t = TITLES[ui.tab] || TITLES.dashboard;
    $('#pageTitle').textContent = t[0];
    $('#pageSub').textContent = t[1];

    var v = $('#view');

    // 切页时拆帧：先把旧内容销毁（几十张卡片的销毁本身就要钱），
    // 下一帧再建新内容，避免「销毁 + 构建」挤在同一帧里顶到一两百毫秒
    if (opts.animate && !isHeadlessDom() && v.firstChild) {
      var seq = ++renderSeq;
      v.innerHTML = '';
      requestAnimationFrame(function () {
        if (seq !== renderSeq) return;
        fillView(v);
        afterFill(v, opts, true);
      });
      return;
    }

    fillView(v);
    afterFill(v, opts, false);
  }

  var tabSeq = 0;
  function switchTab(tab) {
    if (!TITLES[tab]) return;
    // 切页一律回到最顶上，不保留、也不播放滚动动画
    if (tab === ui.tab) { render({ scroll: 0 }); return; }
    ui.tab = tab;
    // 先把高亮和滑块动起来（几乎不耗时），让动画先提交到合成线程；
    // 整页重建放在下一帧，否则重建那几百毫秒会把滑块动画一起拖住
    document.querySelectorAll('[data-tab]').forEach(function (el) {
      el.classList.toggle('active', el.getAttribute('data-tab') === tab);
    });
    moveNavPill(false);
    moveTabInd(false);
    if (isHeadlessDom()) { render({ scroll: 0, animate: true }); return; }
    var seq = ++tabSeq;
    requestAnimationFrame(function () {
      if (seq !== tabSeq) return;          // 这期间又点了别的 tab
      render({ scroll: 0, animate: true });
    });
  }

  /* ---------------- 点击水波纹 ---------------- */
  // 侧栏和底栏不给水波纹（会掉帧），它们用 CSS 的按下反馈
  var RIPPLE_SEL = '.btn,.chip-btn,.chip-pick,.order-row,.cust-card,' +
    '.alert-item,.mini-row,.icon-btn,.status-menu button,.more-toggle,.seg button,.switch';

  var waveEl = null, waveX = 0, waveY = 0;

  function killWave() {
    if (waveEl && waveEl.parentNode) waveEl.parentNode.removeChild(waveEl);
    waveEl = null;
  }

  document.addEventListener('pointerdown', function (e) {
    if (e.button !== undefined && e.button !== 0) return;
    var host = e.target && e.target.closest ? e.target.closest(RIPPLE_SEL) : null;
    if (!host) return;

    killWave(); // 同时只留一个，避免连点堆叠

    var r = host.getBoundingClientRect();
    var size = Math.max(r.width, r.height, 40) * 2.1;
    var cx = e.clientX, cy = e.clientY;
    if (!cx && !cy) { cx = r.left + r.width / 2; cy = r.top + r.height / 2; }
    waveX = cx;
    waveY = cy;

    var wave = document.createElement('span');
    wave.className = 'ripple-wave';
    wave.style.width = size + 'px';
    wave.style.height = size + 'px';
    wave.style.left = (cx - r.left - size / 2) + 'px';
    wave.style.top = (cy - r.top - size / 2) + 'px';
    host.appendChild(wave);
    waveEl = wave;

    wave.addEventListener('animationend', killWave);
    setTimeout(killWave, 900);
  }, { passive: true });

  // 手指一滑就该当成滚动，不是点击 —— 位移超过 12px 立刻收回
  document.addEventListener('pointermove', function (e) {
    if (!waveEl) return;
    if (Math.abs(e.clientX - waveX) + Math.abs(e.clientY - waveY) > 12) killWave();
  }, { passive: true });
  document.addEventListener('pointercancel', killWave, { passive: true });
  document.addEventListener('scroll', killWave, true);

  /* 点标签文字也能聚焦到对应输入框（原生只认 for= 或嵌套写法） */
  document.addEventListener('click', function (e) {
    var lb = e.target && e.target.closest ? e.target.closest('label') : null;
    if (!lb) return;
    if (lb.querySelector('input,textarea,select')) return;  // 结构上已能原生聚焦

    var target = null;
    var forId = lb.getAttribute('for');
    if (forId) target = document.getElementById(forId);
    if (!target) {
      var box = lb.parentNode;
      if (box) {
        var cands = box.querySelectorAll('input,textarea,select');
        for (var i = 0; i < cands.length; i++) {
          if (!cands[i].disabled && cands[i].type !== 'hidden') { target = cands[i]; break; }
        }
      }
    }
    if (!target || target.disabled) return;
    if (document.activeElement === target) return;

    target.focus();
    // 光标落到末尾，别让人从头开始改
    try {
      if (target.tagName === 'TEXTAREA' || /^(text|search|tel|url|password|number)$/.test(target.type)) {
        target.setSelectionRange(target.value.length, target.value.length);
      }
    } catch (err) { /* number/date 不支持 setSelectionRange */ }
  });

  /* 长按 / 右键：不弹网页菜单；输入框里保留正常的编辑菜单 */
  document.addEventListener('contextmenu', function (e) {
    var t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    e.preventDefault();
  });

  /* 全局点击 */
  window.addEventListener('popstate', function () {
    // 这一步是我们自己关弹窗时 back() 出来的，忽略，别误关刚开的下一个
    if (pendingPops > 0) { pendingPops--; return; }
    // 返回键：有弹窗就关弹窗，而不是退出应用
    if (modalHist) {
      modalHist = false;
      var root = $('#modalRoot');
      if (root) { root.classList.remove('on'); root.innerHTML = ''; }
      document.body.style.overflow = '';
      closeSelMenu();
      hideCustSug();
    }
  });

  document.addEventListener('click', function (e) {
    if (!e.target.closest('.status-menu')) closeStatusMenu();
    if (!e.target.closest('.sel-menu') && !e.target.closest('[data-act="open-sel"]')) closeSelMenu();

    var tabEl = e.target.closest('[data-tab]');
    if (tabEl && !tabEl.hasAttribute('data-act')) {
      e.preventDefault();
      switchTab(tabEl.getAttribute('data-tab'));
      return;
    }

    /* 快速记单：数字键盘和金额块没有 data-act，先于动作分发处理 */
    var qkKey = e.target.closest('.qk-key');
    if (qkKey) {
      quickPush(qkKey.getAttribute('data-k'));
      return;
    }
    var qkChip = e.target.closest('.qk-chip');
    if (qkChip) {
      quickAmt = String(qkChip.getAttribute('data-amt') || '');
      renderQuickAmount();
      return;
    }

    /* 统计柱子：点一下高亮那根并显示金额 */
    var barHit = e.target.closest('.bar-hit');
    if (barHit && chartTap(barHit)) return;

    var el = e.target.closest('[data-act]');
    if (!el) return;
    var act = el.getAttribute('data-act');
    var id = el.getAttribute('data-id');

    switch (act) {
      case 'quick-order':
        openQuickOrder();
        break;

      case 'quick-save': {
        var qv = Math.round((parseFloat(quickAmt) || 0) * 100) / 100;
        if (!qv || qv <= 0) { toast('先填个金额'); break; }
        // 只记金额：平台、渠道、客户名都留空，之后补的时候再填
        Store.addOrder({
          customer: '',
          amount: qv,
          status: 'doing',
          date: todayStr(),
          service: '',
          platform: '',
          channel: ''
        });
        quickAmt = '';
        closeModal();
        // 记完直接落到订单页，能立刻看到这一单
        var qTab = document.querySelector('#tabbar [data-tab="orders"]');
        if (qTab && ui.tab !== 'orders') qTab.click();
        else render();
        toast('已记 ¥' + money(qv) + '，点这单可以补客户名', true);
        break;
      }

      case 'new-order':
        openOrderForm(null);
        break;

      case 'open-order':
        openOrderForm(id);
        break;

      case 'status-menu':
        e.stopPropagation();
        openStatusMenu(el, id);
        break;

      case 'set-status': {
        e.stopPropagation();
        var so = Store.getOrder(id);
        var nv = el.getAttribute('data-v');
        if (so && so.status !== nv) {
          Store.updateOrder(id, { status: nv });
          closeStatusMenu();
          toast(so.customer + ' → ' + STATUS_TEXT[nv], nv === 'done');
          render();
          refreshStatusChip(id);
        } else {
          closeStatusMenu();
        }
        break;
      }

      case 'add-service-inline': {
        var box = $('#svcChips');
        if (!box) break;
        box.innerHTML = '<span class="chip-input-wrap"><input class="chip-input" id="newSvcInput" placeholder="新项目名称" maxlength="24"></span>' +
          '<button type="button" class="chip-pick add" data-act="confirm-service">确定</button>' +
          '<button type="button" class="chip-pick" data-act="cancel-service">取消</button>';
        var ni = $('#newSvcInput');
        if (ni) ni.focus();
        break;
      }

      case 'confirm-service': {
        var niEl = $('#newSvcInput');
        var nm = niEl ? niEl.value.trim() : '';
        if (!nm) { refreshSvcChips(); break; }
        var arr = Store.settings().services.slice();
        if (arr.indexOf(nm) < 0) {
          arr.push(nm);
          Store.setServices(arr);
        }
        var si = $('#f_service');
        if (si) si.value = nm;
        refreshSvcChips();
        syncServiceUI();
        toast('已加入预设 · 下次直接点', true);
        break;
      }

      case 'cancel-service':
        refreshSvcChips();
        break;

      case 'save-template': {
        var svcV = (($('#f_service') || {}).value || '').trim();
        var amtV = Math.round((parseFloat((($('#f_amount') || {}).value) || 0) || 0) * 100) / 100;
        if (!svcV) { toast('先填代打内容'); break; }
        if (!amtV) { toast('先填金额'); break; }
        var tierElx = $('#f_tier');
        var tierV = (tierElx && tierElx.style.display !== 'none') ? (tierElx.value || '') : '';
        Store.saveTemplate({ service: svcV, tier: tierV, amount: amtV });
        var amtElx = $('#f_amount');
        if (amtElx) amtElx.dataset.auto = '1';
        toast('已存为常用价，下次自动带出', true);
        break;
      }

      case 'recv-full': {
        var aEl = $('#f_amount'), tEl = $('#f_tip'), rEl = $('#f_received'), pdEl = $('#f_paidAt');
        var tot = (parseFloat(aEl && aEl.value) || 0) + (parseFloat(tEl && tEl.value) || 0);
        if (rEl) rEl.value = tot ? tot : '';
        if (tot && pdEl && !pdEl.value) pdEl.value = todayStr();
        toast(tot ? '已填全额 ¥' + money(tot) : '先填金额');
        break;
      }

      case 'clone-order': {
        var src = Store.getOrder(id);
        if (!src) break;
        closeModal();
        openOrderForm({
          customer: src.customer, platform: src.platform, channel: src.channel || '',
          service: src.service, tier: src.tier || '', rankFrom: src.rankFrom || '', rankTo: src.rankTo || '',
          amount: src.amount, tip: src.tip || 0, received: 0,
          status: 'doing', date: todayStr(), due: '', note: ''
        });
        break;
      }

      case 'do-import': {
        if (!pendingImport) { toast('文件失效了，重新选一次'); break; }
        var mode = el.getAttribute('data-mode');
        if (mode === 'replace') {
          var cntNow = Store.orders().length;
          if (!confirm('覆盖导入会清掉现在的 ' + cntNow + ' 单，只留备份里的。' + '\n（会自动留一张快照，可在设置里回滚）')) break;
        }
        Store.takeSnapshot('before-import', { force: true });
        try {
          var addedN = Store.importJSON(pendingImport, mode);
          pendingImport = null;
          closeModal();
          toast(mode === 'merge' ? ('已合并 ' + addedN + ' 单') : ('已导入 ' + addedN + ' 单'), true);
          render();
        } catch (err2) {
          toast('导入失败：' + err2.message);
        }
        break;
      }

      case 'rep-toggle': {
        var rid = el.getAttribute('data-id');
        var rg = Store.repeatGroups().filter(function (x) { return x.id === rid; })[0];
        var wasPaused = !!(rg && rg.paused);
        Store.setRepeatPaused(rid, !wasPaused);
        toast(wasPaused ? '已恢复自动生成' : '已暂停自动生成', true);
        render();
        break;
      }

      case 'rep-next': {
        var madeOne = Store.makeNextRepeat(el.getAttribute('data-id'));
        if (!madeOne) { toast('生成失败，这条周期单可能没有下一期'); break; }
        toast('已生成 ' + madeOne.date + ' 的单', true);
        render();
        break;
      }

      case 'snap-now': {
        Store.takeSnapshot('手动备份', { force: true });
        toast('已备份一份', true);
        render();
        break;
      }

      case 'restore-snap': {
        var sid = el.getAttribute('data-id');
        if (!confirm('回滚会把当前数据换成这张快照里的内容。' + '\n（回滚前也会自动存一张，能反悔）')) break;
        var rn = Store.restoreSnapshot(sid);
        if (!rn && rn !== 0) { toast('快照损坏，回滚失败'); break; }
        toast('已回滚，当前 ' + rn + ' 单', true);
        render();
        break;
      }

      case 'open-sel': {
        e.stopPropagation();
        openSelMenu(el, el.getAttribute('data-for'));
        break;
      }

      case 'pick-sel': {
        var fid = el.getAttribute('data-for');
        var sv = document.getElementById(fid);
        if (sv) {
          sv.value = el.getAttribute('data-v') || '';
          closeSelMenu();
          syncCsel(fid);
          sv.dispatchEvent(new Event('change', { bubbles: true }));
        }
        break;
      }

      case 'pick-rank': {
        var fldR = el.closest('.field');
        var inpR = fldR ? fldR.querySelector('input') : null;
        if (inpR) {
          inpR.value = el.getAttribute('data-v') || '';
          hideRankSug(inpR);
        }
        break;
      }

      case 'pick-cust': {
        var inpC = $('#f_customer');
        if (inpC) {
          inpC.value = el.getAttribute('data-v') || '';
          hideCustSug();
          inpC.dispatchEvent(new Event('change', { bubbles: true }));
        }
        break;
      }

      case 'set-repeat': {
        var box = $('#f_repeat');
        if (!box) break;
        box.dataset.v = el.getAttribute('data-v');
        Array.prototype.forEach.call(box.querySelectorAll('button'), function (b2) {
          b2.classList.toggle('on', b2 === el);
        });
        var tag = $('#repTag');
        if (tag) tag.style.display = (el.getAttribute('data-v') === '0') ? 'none' : '';
        break;
      }

      case 'set-range': {
        ui.range = el.getAttribute('data-v') || '6m';
        render();
        break;
      }

      case 'open-trash':
        openTrash();
        break;

      case 'restore-order':
        Store.restoreOrder(id);
        toast('已恢复', true);
        render();
        openTrash();
        break;

      case 'purge-order': {
        var po = Store.getOrder(id);
        if (po && confirm('彻底删除「' + po.customer + ' · ¥' + money(totalOf(po)) + '」？\n这次真的找不回来了。')) {
          Store.purgeOrder(id);
          render();
          openTrash();
        }
        break;
      }

      case 'empty-trash':
        if (confirm('清空回收站？里面的 ' + Store.trashOrders().length + ' 条记录将永久删除。')) {
          Store.emptyTrash();
          toast('回收站已清空');
          closeModal();
          render();
        }
        break;

      case 'del-template':
        Store.deleteTemplate(id);
        toast('已删除常用价');
        render();
        break;

      case 'rename-customer': {
        var nmR = el.getAttribute('data-name');
        saveCustForm(nmR);
        openRename(nmR);
        break;
      }

      case 'do-rename': {
        var fromR = el.getAttribute('data-name');
        var toR = (($('#renameInput') || {}).value || '').trim();
        if (!toR) { toast('昵称不能空'); break; }
        if (toR === fromR) { toast('跟原来一样，没改'); break; }
        var dup = Store.orders().some(function (o) { return (o.customer || '') === toR; });
        if (dup && !confirm('已经有叫「' + toR + '」的客户了。\n继续会把两边的档案合并，订单也会并到一起。')) break;
        var movedR = Store.renameCustomer(fromR, toR);
        closeModal();
        toast('已改名，' + movedR + ' 单跟着改了', true);
        render();
        openCustomerDetail(toR);
        break;
      }

      case 'toggle-pin': {
        var nmP = el.getAttribute('data-name');
        saveCustForm(nmP);
        var mP = Store.customerMeta(nmP);
        Store.setCustomerMeta(nmP, { pinned: !mP.pinned });
        toast(mP.pinned ? '已置顶' : '已取消置顶', true);
        openCustomerDetail(nmP);
        render();
        break;
      }

      case 'toggle-watch': {
        var nmW = el.getAttribute('data-name');
        saveCustForm(nmW);
        var mW = Store.customerMeta(nmW);
        Store.setCustomerMeta(nmW, { watch: !mW.watch });
        toast(mW.watch ? '已标记拖款' : '已取消拖款', !mW.watch);
        openCustomerDetail(nmW);
        render();
        break;
      }

      case 'statement':
        saveCustForm(el.getAttribute('data-name'));
        openStatement(el.getAttribute('data-name'));
        break;

      case 'stmt-save':
        if (stmtBuffer) saveToAlbum(stmtBuffer.dataUrl, '对账单-' + stmtBuffer.name + '.png');
        else toast('图片还没生成好');
        break;

      case 'stmt-share':
        if (stmtBuffer) shareImage(stmtBuffer.dataUrl, '对账单-' + stmtBuffer.name + '.png');
        else toast('图片还没生成好');
        break;

      case 'add-cust-tag': {
        var nmT = el.getAttribute('data-name');
        var boxT = $('#custTags');
        if (!boxT) break;
        var curT = Store.customerMeta(nmT).tags || [];
        boxT.innerHTML = TAG_PRESETS.filter(function (t) { return curT.indexOf(t) < 0; }).map(function (t) {
          return '<button type="button" class="chip-pick" data-act="pick-cust-tag" data-name="' + esc(nmT) + '" data-v="' + esc(t) + '">' + esc(t) + '</button>';
        }).join('') +
          '<span class="chip-input-wrap"><input class="chip-input" id="newTagInput" placeholder="自定义标签" maxlength="12"></span>' +
          '<button type="button" class="chip-pick add" data-act="confirm-cust-tag" data-name="' + esc(nmT) + '">确定</button>' +
          '<button type="button" class="chip-pick" data-act="cancel-cust-tag" data-name="' + esc(nmT) + '">取消</button>';
        var ti = $('#newTagInput');
        if (ti) ti.focus();
        break;
      }

      case 'pick-cust-tag':
      case 'confirm-cust-tag': {
        var nmT2 = el.getAttribute('data-name');
        var valT = act === 'pick-cust-tag'
          ? el.getAttribute('data-v')
          : (($('#newTagInput') || {}).value || '').trim();
        if (!valT) { refreshCustTags(nmT2); break; }
        var arrT = (Store.customerMeta(nmT2).tags || []).slice();
        if (arrT.indexOf(valT) < 0) arrT.push(valT);
        Store.setCustomerMeta(nmT2, { tags: arrT });
        refreshCustTags(nmT2);
        render();
        break;
      }

      case 'del-cust-tag': {
        var nmT3 = el.getAttribute('data-name');
        var vT3 = el.getAttribute('data-v');
        var arrT3 = (Store.customerMeta(nmT3).tags || []).filter(function (x) { return x !== vT3; });
        Store.setCustomerMeta(nmT3, { tags: arrT3 });
        refreshCustTags(nmT3);
        render();
        break;
      }

      case 'cancel-cust-tag':
        refreshCustTags(el.getAttribute('data-name'));
        break;

      case 'close-modal':
        closeModal();
        break;

      /* ---------- 价格待定 / 成绩 ---------- */
      case 'toggle-pending': {
        var pFlag = $('#f_pending');
        var pAmt = $('#f_amount');
        var pOn = pFlag ? pFlag.value === '1' : false;
        pOn = !pOn;
        if (pFlag) pFlag.value = pOn ? '1' : '';
        el.classList.toggle('on', pOn);
        if (pAmt) {
          if (pOn) {
            pAmt.value = '';
            pAmt.disabled = true;
            pAmt.placeholder = '结算后再填';
          } else {
            pAmt.disabled = false;
            pAmt.placeholder = '0';
          }
        }
        toast(pOn ? '标为待定，结算时再填金额' : '改回正常定价');
        break;
      }

      case 'save-order':
        saveOrder(el.getAttribute('data-settle') === '1');
        break;

      case 'edit-result': {
        e.stopPropagation();
        openResultEditor(id);
        break;
      }

      case 'save-result': {
        var rv = (($('#resultInput') || {}).value || '').trim();
        Store.updateOrder(id, { result: rv });
        closeModal();
        render();
        toast(rv ? '成绩已记下' : '已清空成绩', true);
        break;
      }

      case 'open-settle': {
        e.stopPropagation();
        openSettlePanel(id);
        break;
      }

      case 'do-settle': {
        var sv = (($('#settleAmt') || {}).value || '').trim();
        var sAmt = Math.round((parseFloat(sv) || 0) * 100) / 100;
        if (!sAmt || sAmt <= 0) { toast('填一个大于 0 的金额'); break; }
        var sOrd = Store.getOrder(id);
        if (!sOrd) break;
        var sPaid = Math.round((parseFloat(($('#settlePaid') || {}).value || '') || 0) * 100) / 100;
        Store.updateOrder(id, { amount: sAmt, pending: false });
        // 之前收过定金的，别超过实际金额
        if (receivedOf(Store.getOrder(id)) > sAmt) Store.updateOrder(id, { received: sAmt });
        if (sPaid > 0) Store.addPayment(id, sPaid, todayStr());
        closeModal();
        render();
        toast(sPaid > 0 ? '已结算 ¥' + money(sAmt) + '，收了 ¥' + money(sPaid) : '已结算 ¥' + money(sAmt), true);
        break;
      }

      case 'pay-panel': {
        e.stopPropagation();
        openPayPanel(id);
        break;
      }

      case 'pay-quick': {
        var amtEl = $('#payAmt');
        var po2 = Store.getOrder(id);
        var v = el.getAttribute('data-v');
        if (amtEl && po2) {
          var left2 = unpaidOf(po2);
          amtEl.value = v === 'all' ? left2 : v === 'half' ? (Math.round(left2 / 2 * 100) / 100) : '';
          amtEl.focus();
        }
        break;
      }

      case 'do-pay': {
        var po3 = Store.getOrder(id);
        if (!po3) break;
        var raw3 = ($('#payAmt') || {}).value || '';
        var add = Math.round((parseFloat(raw3) || 0) * 100) / 100;
        if (!add || add <= 0) { toast('填一个大于 0 的金额'); break; }
        var payDay = ($('#payDate') || {}).value || todayStr();
        Store.addPayment(id, add, payDay);
        var after = Store.getOrder(id);
        closeModal();
        toast(isPaid(after) ? '已收齐 ¥' + money(totalOf(after)) + '，结清' : '已收 ¥' + money(add) + '，还欠 ¥' + money(unpaidOf(after)), true);
        render();
        break;
      }

      case 'del-pay': {
        var pid = el.getAttribute('data-pid');
        Store.removePayment(id, pid);
        if (Store.getOrder(id)) openPayPanel(id);
        toast('已删掉这一笔收款');
        render();
        break;
      }

      case 'pay-reset': {
        Store.updateOrder(id, { received: 0 });
        closeModal();
        toast('已把这一单的收款清零');
        render();
        break;
      }

      case 'toggle-order-pin': {
        e.stopPropagation();
        var po = Store.toggleOrderPin(id);
        if (po) {
          toast(po.pinned ? '已置顶：' + po.customer : '已取消置顶', true);
          render();
        }
        break;
      }

      case 'toggle-paid': {
        e.stopPropagation();
        var o = Store.getOrder(id);
        if (o) {
          var full = isPaid(o);
          var tt = totalOf(o);
          Store.updateOrder(id, { received: full ? 0 : tt, paidAt: full ? '' : todayStr() });
          toast(full ? '已改为未收款' : '已标记全部收款 ¥' + money(tt), !full);
          render();
        }
        break;
      }

      case 'del-order': {
        e.stopPropagation();
        var od = Store.getOrder(id);
        if (!od) break;
        if (confirm('把「' + od.customer + ' · ¥' + money(totalOf(od)) + '」移到回收站？\n30 天内都能在设置里找回。')) {
          var dro = document.querySelector('.order-row[data-id="' + id + '"]');
          if (dro && !reduceMotion()) {
            dro.classList.add('row-out');
            setTimeout(function () {
              Store.deleteOrder(id);
              toast('已删除');
              render();
            }, 180);
          } else {
            Store.deleteOrder(id);
            toast('已删除');
            render();
          }
        }
        break;
      }

      case 'del-order-form': {
        var of = Store.getOrder(id);
        if (!of) break;
        if (confirm('把这条记录移到回收站？30 天内都能找回。')) {
          Store.deleteOrder(id);
          closeModal();
          toast('已删除');
          render();
        }
        break;
      }

      case 'seg-status': {
        var v = el.getAttribute('data-v');
        var hidden = $('#f_status');
        if (hidden) hidden.value = v;
        document.querySelectorAll('#f_seg button').forEach(function (b) { b.classList.remove('on'); });
        el.classList.add('on');
        break;
      }

      case 'pick-service': {
        var inp = $('#f_service');
        if (inp) { inp.value = el.getAttribute('data-v'); }
        syncServiceUI();
        if (inp) inp.focus();
        break;
      }

      case 'toggle-more': {
        var box = $('#moreBox');
        if (!box) break;
        var willOpen = box.hasAttribute('hidden');
        if (willOpen) box.removeAttribute('hidden'); else box.setAttribute('hidden', '');
        var ic = el.querySelector('i');
        if (ic) ic.textContent = willOpen ? '−' : '+';
        var tEl = $('#moreToggleTxt');
        if (tEl) tEl.textContent = willOpen ? '收起段位 / 备注' : '段位 / 备注（选填）';
        if (willOpen) {
          setTimeout(function () {
            var mb = document.querySelector('.modal-b');
            if (!mb) return;
            var r1 = box.getBoundingClientRect(), r2 = mb.getBoundingClientRect();
            mb.scrollTop += (r1.top - r2.top) - 6;
          }, 20);
        }
        break;
      }

      case 'customer-detail':
        openCustomerDetail(el.getAttribute('data-name'));
        break;

      case 'save-customer-note': {
        var nm = el.getAttribute('data-name');
        var note = ($('#custNote') || {}).value || '';
        var fv = function (fid) { var n2 = $('#' + fid); return n2 ? String(n2.value || '').trim() : ''; };
        Store.setCustomerMeta(nm, {
          note: note.trim(),
          phone: fv('ct_phone'),
          wechat: fv('ct_wechat'),
          qq: fv('ct_qq'),
          account: fv('ct_account'),
          pwd: fv('ct_pwd')
        });
        toast('已保存', true);
        closeModal();
        render();
        break;
      }

      case 'copy-text': {
        var tv = el.getAttribute('data-v') || '';
        var tl = el.getAttribute('data-label') || '';
        if (!tv) break;
        copyText(tv).then(function (ok) {
          toast(ok ? ('已复制' + (tl ? ' ' + tl : '') + '：' + tv) : '复制失败，长按手动复制', ok);
        });
        break;
      }

      case 'copy-field': {
        var tid = el.getAttribute('data-target');
        var inp = $('#' + tid);
        var cv = inp ? String(inp.value || '') : '';
        if (!cv) { toast('这一栏还没填'); break; }
        copyText(cv).then(function (ok) {
          toast(ok ? '已复制' : '复制失败，长按输入框手动复制', ok);
        });
        break;
      }

      case 'toggle-pwd': {
        var pEl = $('#' + el.getAttribute('data-target'));
        if (!pEl) break;
        var showing = pEl.type === 'text';
        pEl.type = showing ? 'password' : 'text';
        el.textContent = showing ? '显示' : '隐藏';
        break;
      }

      case 'del-customer': {
        var nm2 = el.getAttribute('data-name');
        var cnt = Store.orders().filter(function (o) { return (o.customer || '') === nm2; }).length;
        if (confirm('删除客户「' + nm2 + '」？\n\n他的 ' + cnt + ' 条订单会一起移到回收站，30 天内在「设置 → 最近删除」里还能找回。')) {
          var moved = Store.removeCustomer(nm2);
          closeModal();
          toast('已删除「' + nm2 + '」，' + moved + ' 单进了回收站', true);
          render();
        }
        break;
      }

      /* ---------- 局域网同步 ---------- */
      case 'lan-open':
        openSyncModal();
        break;

      case 'lan-start':
        syncStartHost();
        break;

      case 'lan-discover':
        syncDiscover();
        break;

      case 'lan-connect-to': {
        var target = el.getAttribute('data-addr') || '';
        if (!target) break;
        syncSt.addr = target;
        syncConnect();
        break;
      }

      case 'lan-stop':
        syncStopHost();
        break;

      case 'lan-copy': {
        var addrTxt = syncSt.host.ip + ':' + syncSt.host.port;
        var copied = false;
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(addrTxt);
            copied = true;
          }
        } catch (e) { copied = false; }
        toast(copied ? '地址已复制' : ('地址：' + addrTxt), copied);
        break;
      }

      case 'lan-cycle': {
        var ipList = syncSt.host.ips || [];
        if (ipList.length > 1) {
          var at = ipList.indexOf(syncSt.host.ip);
          syncSt.host.ip = ipList[(at + 1) % ipList.length];
          renderSyncBody();
          toast('已切换到 ' + syncSt.host.ip);
        }
        break;
      }

      case 'lan-connect':
        syncConnect();
        break;

      case 'lan-pull':
        syncPull(el.getAttribute('data-mode') === 'merge' ? 'merge' : 'replace');
        break;

      case 'lan-push':
        syncPush(el.getAttribute('data-mode') === 'merge' ? 'merge' : 'replace');
        break;

      case 'export-json':
        exportJSON();
        break;

      case 'export-csv':
        exportCSV();
        break;

      case 'pick-import':
        var fi = $('#importFile');
        if (fi) fi.click();
        break;

      case 'do-reset': {
        if (confirm('确定清空全部数据？\n这会删除所有订单和客户备注，且无法恢复。')) {
          if (confirm('最后确认一次：真的要清空吗？')) {
            Store.reset();
            toast('已清空');
            render();
          }
        }
        break;
      }

      case 'add-service': {
        var ns = ($('#newService') || {}).value || '';
        ns = ns.trim();
        if (!ns) { toast('先输入一个名称'); break; }
        var arr = Store.settings().services.slice();
        if (arr.indexOf(ns) >= 0) { toast('已经有了'); break; }
        arr.push(ns);
        Store.setServices(arr);
        toast('已添加', true);
        render();
        break;
      }

      case 'del-service': {
        var dv = el.getAttribute('data-v');
        Store.setServices(Store.settings().services.filter(function (x) { return x !== dv; }));
        render();
        break;
      }
    }
  });

  /* 开关 / 模态外点 */
  document.addEventListener('click', function (e) {
    if (e.target && e.target.id === 'f_paid') {
      e.target.classList.toggle('on');
    }
    if (e.target && e.target.id === 'modalRoot') {
      // 手机上点外面不动（很容易误触，尤其键盘弹着的时候）
      if (!isTouchUX()) closeModal();
    }
  });

  document.addEventListener('keydown', function (e) {
    if (e.target && e.target.id === 'f_customer') {
      var sBox = $('#custSug');
      if (sBox && sBox.classList.contains('on')) {
        var sItems = sBox.querySelectorAll('.sug-i');
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          if (!sItems.length) return;
          sugIdx = e.key === 'ArrowDown'
            ? (sugIdx + 1) % sItems.length
            : (sugIdx - 1 + sItems.length) % sItems.length;
          Array.prototype.forEach.call(sItems, function (it, i) {
            it.classList.toggle('on', i === sugIdx);
          });
          return;
        }
        if (e.key === 'Enter') {
          e.preventDefault();
          var pickEl = sItems[sugIdx >= 0 ? sugIdx : 0];
          if (pickEl) pickEl.click();
          return;
        }
        if (e.key === 'Escape') { e.preventDefault(); hideCustSug(); return; }
      }
    }

    if (e.key === 'Escape') { closeSelMenu(); closeModal(); closeStatusMenu(); }
    if (e.key === 'Enter' && e.target && e.target.id === 'newSvcInput') {
      e.preventDefault();
      var okBtn = document.querySelector('[data-act="confirm-service"]');
      if (okBtn) okBtn.click();
      return;
    }
    if (e.key === 'Enter' && e.target && e.target.id === 'newTagInput') {
      e.preventDefault();
      var okTag = document.querySelector('[data-act="confirm-cust-tag"]');
      if (okTag) okTag.click();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      if ($('#f_customer')) saveOrder();
    }
  });

  // 放在主 change 监听之后，保证 has-val 等状态已经切换完再同步下拉标签
  document.addEventListener('change', function (e) {
    if (e.target && e.target.tagName === 'SELECT') syncCsel(e.target.id);
  });

  document.addEventListener('scroll', closeStatusMenu, true);
  // 面板内部的滚动不能关自己，否则手指一滑面板就消失，看起来像「滑不动」
  document.addEventListener('scroll', function (e) {
    if (selMenuEl && (e.target === selMenuEl || selMenuEl.contains(e.target))) return;
    closeSelMenu();
  }, true);
  window.addEventListener('resize', closeSelMenu);

  // 在打进度：滚动条滑动时显示，松手后淡出（自定义 thumb）
  document.addEventListener('scroll', function (e) {
    var body = e.target;
    if (!body || body.nodeType !== 1 || !body.classList || !body.classList.contains('scroll-body')) return;
    var wrap = body.parentNode;
    var thumb = wrap && wrap.querySelector ? wrap.querySelector('.scroll-thumb') : null;
    if (!thumb) return;
    var ch = body.clientHeight, sh = body.scrollHeight;
    if (sh <= ch) { thumb.style.opacity = 0; return; }
    var h = Math.max(28, ch * ch / sh);
    var t = (body.scrollTop / (sh - ch)) * (ch - h);
    thumb.style.height = h + 'px';
    thumb.style.transform = 'translateY(' + t + 'px)';
    thumb.style.opacity = 0.85;
    clearTimeout(body.__thumbT);
    body.__thumbT = setTimeout(function () { thumb.style.opacity = 0; }, 650);
  }, true);

  /* 客户名候选：聚焦时按当前内容筛，失焦收起 */
  document.addEventListener('focusin', function (e) {
    if (!e.target) return;
    if (e.target.id === 'f_customer') renderCustSug();
    else if (e.target.id === 'f_rankFrom' || e.target.id === 'f_rankTo') renderRankSug(e.target);
  });
  document.addEventListener('focusout', function (e) {
    if (!e.target) return;
    if (e.target.id === 'f_customer') setTimeout(hideCustSug, 150);
    else if (e.target.id === 'f_rankFrom' || e.target.id === 'f_rankTo') {
      var tgt = e.target;
      setTimeout(function () { hideRankSug(tgt); }, 150);
    }
  });

  /* 搜索 & 筛选（局部刷新，避免输入框失焦） */
  document.addEventListener('input', function (e) {
    if (e.target.id === 'q') {
      ui.q = e.target.value;
      refreshOrderList();
    } else if (e.target.id === 'f_service') {
      syncServiceUI();
    } else if (e.target.id === 'f_amount') {
      delete e.target.dataset.auto;
    } else if (e.target.id === 'cq') {
      ui.cq = e.target.value;
      refreshCustGrid();
    } else if (e.target.id === 'f_customer') {
      sugIdx = -1;
      renderCustSug();
    } else if (e.target.id === 'f_rankFrom' || e.target.id === 'f_rankTo') {
      renderRankSug(e.target);
    }
  });

  document.addEventListener('change', function (e) {
    var t = e.target;
    if (t.id === 'fStatus') { ui.fStatus = t.value; refreshOrderList(); }
    else if (t.id === 'fPaid') { ui.fPaid = t.value; refreshOrderList(); }
    else if (t.id === 'fPlat') { ui.fPlat = t.value; refreshOrderList(); }
    else if (t.id === 'fMonth') { ui.fMonth = t.value; refreshOrderList(); }
    else if (t.id === 'f_tier') {
      t.classList.toggle('has-val', !!t.value);
      var al = $('#f_amount');
      if (al) delete al.dataset.auto;
      applyTemplate();
    }
    else if (t.id === 'f_platform') {
      var wrap = document.getElementById('f_channelWrap');
      if (wrap) wrap.style.display = (t.value === '安卓') ? '' : 'none';
      t.dataset.touched = '1';                 // 手动选过，本次表单不再自动改
      var tagP = $('#platAuto');
      if (tagP) tagP.style.display = 'none';
    }
    else if (t.id === 'f_customer') {
      applyCustomerPlatform();
    }
    else if (t.id === 'importFile') {
      var f = t.files && t.files[0];
      if (!f) return;
      var reader = new FileReader();
      reader.onload = function () {
        t.value = '';
        var text = String(reader.result || '');
        var parsed = null;
        try { parsed = JSON.parse(text); } catch (err) {
          toast('这个文件不是有效的 JSON');
          return;
        }
        if (!parsed || !Array.isArray(parsed.orders)) { toast('文件格式不对：缺少订单数据'); return; }
        pendingImport = text;
        openImportConfirm(parsed.orders.length);
      };
      reader.readAsText(f);
      t.value = '';
    }
  });

  /* 启动 */
  if (!Store.storageOK) {
    setTimeout(function () { toast('浏览器禁用了本地存储，数据可能无法保存'); }, 600);
  }

  /* 切页动画播完就摘掉类：不然整块内容一直挂在动画状态里，滑动会发涩 */
  (function dropTabIn() {
    var vEl = document.getElementById('view');
    if (!vEl) return;
    vEl.addEventListener('animationend', function (e) {
      if (e.target !== vEl || e.animationName !== 'tabInFx') return;
      vEl.classList.remove('tab-in');
    });
  })();

  /* 禁止双指/双击缩放：viewport 对安卓生效，iOS 只认手势事件 */
  (function lockZoom() {
    ['gesturestart', 'gesturechange', 'gestureend'].forEach(function (n) {
      document.addEventListener(n, function (e) { e.preventDefault(); }, { passive: false });
    });
    var ua = navigator.userAgent || '';
    if (/iPad|iPhone|iPod/.test(ua)) {
      document.addEventListener('touchmove', function (e) {
        if (e.touches && e.touches.length > 1) e.preventDefault();
      }, { passive: false });
    }
  })();

  /* 窗口尺寸变化：滑块重新归位（不播放动画） */
  var rzT;
  window.addEventListener('resize', function () {
    clearTimeout(rzT);
    rzT = setTimeout(function () {
      pillTab = ''; indTab = '';
      moveNavPill(true);
      moveTabInd(true);
    }, 120);
  });
  // 写不进本地时要让用户当场知道，别等他以为记上了
  var lastErrAt = 0;
  Store.onError(function (msg) {
    if (Date.now() - lastErrAt < 4000) return;   // 连续失败只提醒一次
    lastErrAt = Date.now();
    toast(msg, false, 5000);
  });
  // 调试钩子：只有地址带 ?dev=1 时才挂，方便脚本化截图/排查
  if (typeof location !== 'undefined' && location.search.indexOf('dev=1') >= 0) {
    window.__a9 = {
      openImportConfirm: openImportConfirm,
      openPayPanel: openPayPanel,
      openRename: openRename,
      openTrash: openTrash,
      render: render
    };
  }

  // 电脑版：主进程存完后回传真实路径，明确告诉用户存哪了
  window.__a9Saved = function (ok, p) {
    if (!ok) { toast('保存被取消'); return; }
    var parts = String(p || '').split(/[\/]/);
    var tail = parts.slice(-2).join(' / ');
    toast('已保存：' + tail, true, 5200);
  };

  applySafeArea();
  try { Store.autoSnapshot(); } catch (e) { /* 快照失败不影响使用 */ }

  /* ---------------- 周期单 ----------------
     原来只在启动时检查一次。App 挂在后台没被系统回收的话，
     进程不会重新初始化，跨天就永远不会出单 —— 表现为「到了该出的日子却没反应」。
     这里统一成一个函数，启动 / 回到前台 / 切回页面 / 定时 都触发。 */
  function checkRecurring(silent) {
    var made = [];
    try { made = Store.spawnRecurring() || []; } catch (e) { made = []; }
    if (!made.length) return 0;
    if (silent) return made.length;
    // 正在填表单时不要重绘，免得把用户输入冲掉；只提示
    var root = $('#modalRoot');
    var modalOpen = root && root.classList.contains('on');
    if (!modalOpen) { try { render(); } catch (e) { } }
    toast('按周期自动生成了 ' + made.length + ' 单', true);
    return made.length;
  }

  var spawnedN = checkRecurring(true);
  /* ---------------- 安卓原生返回键 ---------------- */
  function setupBackButton() {
    var Cap = window.Capacitor;
    var App = Cap && Cap.Plugins && Cap.Plugins.App;
    if (!App || !App.addListener) return;

    App.addListener('backButton', function () {
      var root = $('#modalRoot');
      // 1) 有弹窗 → 关弹窗
      if (root && root.classList.contains('on')) { closeModal(); return; }
      // 2) 有下拉面板 → 收起
      if (document.querySelector('.sel-menu')) { closeSelMenu(); return; }
      // 3) 不在首页 → 回首页
      if (ui.tab !== 'dashboard') { switchTab('dashboard'); return; }
      // 4) 首页再按 → 退出
      try { App.exitApp(); } catch (e) { /* 忽略 */ }
    });
  }
  setupBackButton();

  var rzTimer;
  window.addEventListener('resize', function () {
    // 安卓软键盘弹起/收起也会触发 resize。此时若整体重绘，会把正在输入的
    // input 一起重建 → 焦点丢失 → 键盘立刻收起（表现就是「点一下就没了」）。
    var ae = document.activeElement;
    var typing = !!(ae && (
      ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.isContentEditable
    ));
    if (typing) {
      closeSelMenu();
      hideCustSug();
      return;
    }
    clearTimeout(rzTimer);
    rzTimer = setTimeout(render, 200);
  });
  render();

  if (spawnedN > 0) {
    setTimeout(function () {
      toast('按周期自动生成了 ' + spawnedN + ' 单', true);
    }, 700);
  }

  /* ---------------- 周期单补检查 ----------------
     App 回到前台（安卓/桌面）或页面切回可见时，重新查一次；
     另外每 30 分钟兜底一次，防止一直亮屏挂着跨过零点。 */
  (function watchRecurring() {
    var Cap = window.Capacitor;
    var AppP = Cap && Cap.Plugins && Cap.Plugins.App;
    if (AppP && AppP.addListener) {
      AppP.addListener('appStateChange', function (st) {
        if (st && st.isActive) checkRecurring(false);
      });
    }
    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) checkRecurring(false);
    });
    setInterval(function () {
      if (!document.hidden) checkRecurring(false);
    }, 30 * 60 * 1000);
  })();
})();
