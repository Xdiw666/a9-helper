/* ==========================================================
   Store — 本地数据层（localStorage）
   ========================================================== */
(function (global) {
  'use strict';

  var KEY = global.__LEDGER_KEY__ || 'nitro-ledger-v1';
  var hasStorage = true;

  /* 一次性清库：确保之前测试/演示留下的数据不会带进正式使用 */
  var RESET_MARKER = 'nitro-ledger-reset-1';
  if (!global.__LEDGER_KEY__) {
    try {
      if (!global.localStorage.getItem(RESET_MARKER)) {
        global.localStorage.removeItem('nitro-ledger-v1');
        global.localStorage.setItem(RESET_MARKER, '1');
      }
    } catch (e) { /* 忽略 */ }
  }

  /* ---- 段位体系（用户口径：多人上 / 多人下 两套，且没有小分段）---- */
  var RANK_UP = ['青铜', '白银', '黄金', '白金', '翡翠', '钻石', '精英', '宗师', '传奇'];
  var RANK_DOWN = ['小白', '菜鸟', '职业', '精英', '大师'];

  /* 代打内容预设（用户指定） */
  var DEFAULT_SERVICES = [
    '多人上冲分',
    '多人下冲分',
    '杯赛',
    '擂台',
    '速度爆发代肝',
    '速度爆发巅峰赛',
    '寻车巅峰赛',
    '特赛代肝',
    '特赛巅峰赛',
    '活动代肝',
    '卡擂台',
    '大奖赛',
    '周末爆冲',
    '惊艳亮相'
  ];

  /* 不带档位的项目：多人 / 擂台 / 代肝 三类 */
  var NO_TIER_SERVICES = ['多人上冲分', '多人下冲分', '擂台', '卡擂台', '速度爆发代肝', '特赛代肝', '活动代肝'];
  var TIERS = ['一档', '二档', '三档', '四档', '五档'];

  /* 历史版本留下的旧预设，迁移时一律清掉（含 v1.0 / v1.1 两批） */
  var LEGACY_SERVICES = [
    '排位赛冲分', '杯赛 / 夺旗', '生涯模式清关', '生涯模式', '生涯',
    '每日 / 每周任务', '每日任务', '特别赛事', '蓝图刷图',
    '车库升星', '车库解锁', '战令 / 通行证', '车队任务',
    '计时赛 / 幽灵赛', '段位陪练'
  ];

  /* 安卓渠道服 */
  var CHANNELS = ['vivo', 'OPPO', '4399', '华为', '联想', '三星', '应用宝', 'B站', '小米', '九游', 'TapTap', '魅族', '悟饭', '7723'];

  var SETTINGS_V = 6;

  function defaults() {
    return {
      version: 1,
      settings: {
        v: SETTINGS_V,
        platforms: ['安卓', 'iOS', '其他'],
        channels: CHANNELS.slice(),
        services: DEFAULT_SERVICES.slice(),
        templates: [],
        /* 动效档位：full 完整 / lite 精简 / off 关闭 */
        motion: 'full'
      },
      customerMeta: {},
      orders: []
    };
  }

  /* 钩子必须在任何 persist() 之前赋值：迁移阶段就会写一次库 */
  /* 数据变更钩子：局域网同步用它把最新数据推给服务端缓存 */
  var changeHooks = [];
  /* 出错钩子：写不进 localStorage 时通知界面，别让用户以为记上了 */
  var errorHooks = [];

  function notifyError(msg) {
    var arr = errorHooks || [];
    for (var i = 0; i < arr.length; i++) {
      try { arr[i](msg); } catch (e) { /* 忽略 */ }
    }
  }

  function num(v) {
    var n = parseFloat(v);
    return isFinite(n) ? n : 0;
  }

  function round2(v) {
    return Math.round((num(v) || 0) * 100) / 100;
  }

  /** 一笔订单的收款流水总和（不动 o.received，避免读到缓存值） */
  function sumPayments(o) {
    var arr = (o && Array.isArray(o.payments)) ? o.payments : [];
    var s = 0;
    for (var i = 0; i < arr.length; i++) s += num(arr[i].amount);
    return round2(s);
  }

  var db;
  try {
    var raw = global.localStorage.getItem(KEY);
    db = raw ? JSON.parse(raw) : defaults();
  } catch (e) {
    hasStorage = false;
    db = defaults();
    console.warn('[store] localStorage 不可用，数据将无法持久保存', e);
  }

  if (!db || typeof db !== 'object') db = defaults();
  if (!Array.isArray(db.orders)) db.orders = [];
  if (!db.customerMeta || typeof db.customerMeta !== 'object') db.customerMeta = {};
  if (!db.settings) db.settings = defaults().settings;
  if (!Array.isArray(db.settings.platforms)) db.settings.platforms = defaults().settings.platforms;
  if (!Array.isArray(db.settings.services)) db.settings.services = defaults().settings.services;

  // 预设升级：清掉所有历史旧项，保留用户自己新加的自定义项
  var migrated = false;
  if (!db.settings.v || db.settings.v < SETTINGS_V) {
    var keep = db.settings.services.filter(function (x) {
      return LEGACY_SERVICES.indexOf(x) < 0 && DEFAULT_SERVICES.indexOf(x) < 0;
    });
    db.settings.services = DEFAULT_SERVICES.concat(keep);
    db.settings.v = SETTINGS_V;
    migrated = true;
  }

  // 渠道：补齐新增的内置渠道（如 7723），用户自己加的自定义渠道保留在后面
  if (Array.isArray(db.settings.channels)) {
    var extraCh = db.settings.channels.filter(function (x) { return CHANNELS.indexOf(x) < 0; });
    var mergedCh = CHANNELS.concat(extraCh);
    if (mergedCh.join('|') !== db.settings.channels.join('|')) {
      db.settings.channels = mergedCh;
      migrated = true;
    }
  } else {
    db.settings.channels = CHANNELS.slice();
    migrated = true;
  }

  // 平台顺序：安卓放第一位（记单默认选它），iOS 第二，其余保持不变
  if (Array.isArray(db.settings.platforms) && db.settings.platforms[0] !== '安卓') {
    var pList = db.settings.platforms.slice();
    var pOrder = ['安卓', 'iOS'];
    var pOut = [];
    pOrder.forEach(function (x) { if (pList.indexOf(x) >= 0) pOut.push(x); });
    pList.forEach(function (x) { if (pOut.indexOf(x) < 0) pOut.push(x); });
    pOrder.forEach(function (x) { if (pOut.indexOf(x) < 0) pOut.push(x); });
    db.settings.platforms = pOut;
    migrated = true;
  }

  // 规整历史数据
  var TRASH_DAYS = 30;
  var now = Date.now();
  db.orders.forEach(function (o) {
    o.amount = num(o.amount);
    o.tip = num(o.tip);
    o.paid = !!o.paid;
    if (o.status !== 'todo' && o.status !== 'doing' && o.status !== 'done') o.status = 'done';
    if (!o.date) o.date = today();
    o.tier = o.tier || '';
    o.channel = o.channel || '';
    o.trashedAt = o.trashedAt || 0;
    o.pinned = !!o.pinned;
    // 老数据没有 received，用 paid 推导
    if (typeof o.received !== 'number') {
      o.received = o.paid ? (o.amount + o.tip) : 0;
    }
    o.received = Math.max(0, num(o.received));
    // 收款日期：新字段。老数据没有，就按接单日期兜底，保证统计不会突然变空
    if (typeof o.paidAt !== 'string') {
      o.paidAt = o.received > 0 ? o.date : '';
      migrated = true;
    } else if (o.received > 0 && !o.paidAt) {
      o.paidAt = o.date;
      migrated = true;
    } else if (o.received <= 0 && o.paidAt) {
      o.paidAt = '';
      migrated = true;
    }
    // 收款流水：老数据只有一个总额，补成一笔；有流水的以流水为准
    if (!Array.isArray(o.payments)) {
      o.payments = [];
      if (o.received > 0) {
        o.payments.push({ id: 'p' + uid(), date: o.paidAt || o.date, amount: o.received });
      }
      migrated = true;
    } else {
      var paySum = 0;
      o.payments.forEach(function (p) { paySum += num(p.amount); });
      paySum = Math.round(paySum * 100) / 100;
      if (Math.abs(paySum - o.received) > 0.005) {
        o.received = paySum;
        migrated = true;
      }
    }
  });

  // 清掉超过 30 天的回收站
  var before = db.orders.length;
  db.orders = db.orders.filter(function (o) {
    return !o.trashedAt || (now - o.trashedAt) < TRASH_DAYS * 86400000;
  });
  if (db.orders.length !== before) migrated = true;

  if (!Array.isArray(db.settings.templates)) db.settings.templates = [];
  if (['full', 'lite', 'off'].indexOf(db.settings.motion) < 0) {
    db.settings.motion = 'full';
    migrated = true;
  }
  if (!Array.isArray(db.settings.channels)) db.settings.channels = CHANNELS.slice();

  if (migrated) persist();

  function today() {
    var d = new Date();
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  function pad(n) { return (n < 10 ? '0' : '') + n; }

  function uid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  }

  /* ---- 自动快照：独立键，避免主数据损坏时一起丢 ---- */
  var SNAP_KEY = KEY + '-snapshots';
  var SNAP_MAX = 5;
  var AUTO_SNAP_GAP = 6 * 3600 * 1000;

  function readSnaps() {
    try {
      var raw = global.localStorage.getItem(SNAP_KEY);
      var arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch (e) { return []; }
  }

  function writeSnaps(arr) {
    try {
      global.localStorage.setItem(SNAP_KEY, JSON.stringify(arr));
      return true;
    } catch (e) {
      // 空间不够就一张张砍，至少留一张
      for (var n = arr.length - 1; n >= 1; n--) {
        try {
          global.localStorage.setItem(SNAP_KEY, JSON.stringify(arr.slice(0, n)));
          return true;
        } catch (e2) { /* 继续砍 */ }
      }
      return false;
    }
  }

  function parseYmd(s) {
    var p = String(s || '').split('-');
    if (p.length < 3) return new Date(NaN);
    return new Date(+p[0], (+p[1]) - 1, +p[2]);
  }

  function ymd(d) {
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }


  function persist() {
    if (!hasStorage) {
      notifyError('这台设备不能保存数据（localStorage 不可用）');
      return false;
    }
    try {
      global.localStorage.setItem(KEY, JSON.stringify(db));
      var hooks = changeHooks || [];
      for (var i = 0; i < hooks.length; i++) {
        try { hooks[i](); } catch (e) { /* 单个钩子出错不影响保存 */ }
      }
      return true;
    } catch (e) {
      console.error('[store] 保存失败', e);
      notifyError('保存失败：本地空间可能满了，先导出备份');
      return false;
    }
  }

  var Store = {
    uid: uid,
    today: today,
    persist: persist,
    storageOK: hasStorage,
    /** 保存出错时的回调（界面用它弹提示） */
    onError: function (fn) {
      if (typeof fn === 'function') errorHooks.push(fn);
    },
    /** 本地占用（字符数，约等于字节） */
    usage: function () {
      var total = 0;
      try {
        for (var i = 0; i < global.localStorage.length; i++) {
          var k = global.localStorage.key(i);
          if (!k || k.indexOf(KEY) !== 0) continue;
          total += k.length + String(global.localStorage.getItem(k) || '').length;
        }
      } catch (e) { return 0; }
      return total;
    },
    rankTiers: RANK_UP,
    rankUp: RANK_UP,
    rankDown: RANK_DOWN,
    tiers: TIERS,
    noTierServices: NO_TIER_SERVICES,
    defaultServices: DEFAULT_SERVICES,

    state: function () { return db; },
    // 只返回「活着」的订单（回收站里的不算）
    orders: function () {
      return db.orders.filter(function (o) { return !o.trashedAt; });
    },
    allOrders: function () { return db.orders; },
    trashOrders: function () {
      return db.orders.filter(function (o) { return !!o.trashedAt; })
        .sort(function (a, b) { return b.trashedAt - a.trashedAt; });
    },
    settings: function () { return db.settings; },
    channels: function () { return db.settings.channels || CHANNELS; },

    getOrder: function (id) {
      for (var i = 0; i < db.orders.length; i++) if (db.orders[i].id === id) return db.orders[i];
      return null;
    },

    totalOf: function (o) { return (num(o.amount) || 0) + (num(o.tip) || 0); },

    /** 收款流水：老数据没有 payments，就按「一笔已收」补出来 */
    paymentsOf: function (o) {
      if (!o) return [];
      if (!Array.isArray(o.payments)) {
        o.payments = [];
        if (num(o.received) > 0) {
          o.payments.push({ id: 'p' + uid(), date: o.paidAt || o.date || today(), amount: num(o.received) });
        }
      }
      return o.payments;
    },

    /** 已收 / 结清 / 收款日期 全部由流水推出来，不再是单独存的数 */
    normalizeReceived: function (o) {
      var t = (num(o.amount) || 0) + (num(o.tip) || 0);
      var arr = this.paymentsOf(o);
      var sum = 0;
      arr.forEach(function (p) {
        var a = round2(p.amount);
        if (a < 0) a = 0;
        p.amount = a;
        if (!p.date) p.date = o.date || today();
        if (!p.id) p.id = 'p' + uid();
        sum = round2(sum + a);
      });
      // 收超了：从最后一笔往回削，别让「已收」超过应收
      var over = round2(sum - t);
      for (var i = arr.length - 1; i >= 0 && over > 0.005; i--) {
        var cut = Math.min(arr[i].amount, over);
        arr[i].amount = round2(arr[i].amount - cut);
        over = round2(over - cut);
      }
      o.payments = arr.filter(function (p) { return p.amount > 0.005; });
      o.received = round2(sumPayments(o));
      if (o.received > t) o.received = round2(t);
      o.paid = t > 0 ? o.received >= t - 0.005 : false;
      // 收款日期 = 流水里最晚的一天
      var last = '';
      o.payments.forEach(function (p) { if (p.date > last) last = p.date; });
      o.paidAt = last;
      return o;
    },

    /** 记一笔收款（不超过剩余应收） */
    addPayment: function (id, amount, date) {
      var o = this.getOrder(id);
      if (!o) return null;
      var t = (num(o.amount) || 0) + (num(o.tip) || 0);
      var left = round2(t - sumPayments(o));
      var a = round2(Math.min(num(amount), left));
      if (a > 0) {
        var arr = this.paymentsOf(o);
        arr.push({ id: 'p' + uid(), date: date || today(), amount: a });
      }
      this.normalizeReceived(o);
      o.updatedAt = Date.now();
      persist();
      return o;
    },

    /** 把「已收总额」直接设成某个值：多了补一笔，少了从最后一笔往回扣 */
    setReceived: function (id, amount, date) {
      var o = this.getOrder(id);
      if (!o) return null;
      var t = (num(o.amount) || 0) + (num(o.tip) || 0);
      var target = Math.max(0, Math.min(round2(amount), t));
      var cur = sumPayments(o);
      var diff = round2(target - cur);
      var arr = this.paymentsOf(o);
      if (diff > 0.005) {
        arr.push({ id: 'p' + uid(), date: date || today(), amount: diff });
      } else if (diff < -0.005) {
        var need = -diff;
        for (var i = arr.length - 1; i >= 0 && need > 0.005; i--) {
          var cut = Math.min(arr[i].amount, need);
          arr[i].amount = round2(arr[i].amount - cut);
          need = round2(need - cut);
        }
        o.payments = arr.filter(function (p) { return p.amount > 0.005; });
      } else if (date && arr.length) {
        arr[arr.length - 1].date = String(date);
      }
      this.normalizeReceived(o);
      o.updatedAt = Date.now();
      persist();
      return o;
    },

    /** 删掉某一笔收款（记错了用它） */
    removePayment: function (id, pid) {
      var o = this.getOrder(id);
      if (!o) return null;
      this.paymentsOf(o);
      o.payments = o.payments.filter(function (p) { return p.id !== pid; });
      this.normalizeReceived(o);
      o.updatedAt = Date.now();
      persist();
      return o;
    },

    addOrder: function (data) {
      var o = {
        id: uid(),
        customer: String(data.customer || '').trim() || '未命名客户',
        // 传 null/undefined 才用默认值；明确传空串表示「还没选」
        platform: data.platform == null ? 'iOS' : String(data.platform).trim(),
        channel: String(data.channel || '').trim(),
        service: String(data.service || '').trim(),
        rankFrom: String(data.rankFrom || '').trim(),
        rankTo: String(data.rankTo || '').trim(),
        tier: String(data.tier || '').trim(),
        amount: num(data.amount),
        tip: num(data.tip),
        received: 0,
        /* 收款流水：一笔一条，收款日期就是流水里的日期 */
        payments: [],
        /* 最后一笔收款日期（由流水推导，保留字段方便读） */
        paidAt: '',
        paid: false,
        status: data.status || 'done',
        date: data.date || today(),
        due: data.due || '',
        note: String(data.note || '').trim(),
        pinned: false,
        repeat: data.repeat && data.repeat.id ? { id: data.repeat.id, every: num(data.repeat.every) || 7 } : null,
        /* 打出来的成绩：名次、百分比、分数，随便填 */
        result: String(data.result || '').trim(),
        /* 价格待定：先把单记下，等结算了再定价 */
        pending: data.pending === true,
        /* 上一版按名次预设档位的字段，保留读取但不新生成 */
        quote: null,
        settled: true,
        trashedAt: 0,
        createdAt: Date.now(),
        updatedAt: Date.now()
      };
      if (num(data.received) > 0) {
        o.payments.push({ id: 'p' + uid(), date: data.paidAt || o.date, amount: num(data.received) });
      }
      this.normalizeReceived(o);
      db.orders.unshift(o);
      persist();
      return o;
    },

    updateOrder: function (id, patch) {
      var o = this.getOrder(id);
      if (!o) return null;
      var prevRecv = sumPayments(o);
      var recvGiven = Object.prototype.hasOwnProperty.call(patch, 'received');
      var dateGiven = patch.paidAt ? String(patch.paidAt) : '';
      for (var k in patch) {
        if (!Object.prototype.hasOwnProperty.call(patch, k)) continue;
        if (k === 'received' || k === 'paidAt') continue;   // 这两个折进流水
        if (k === 'amount' || k === 'tip') o[k] = num(patch[k]);
        else o[k] = patch[k];
      }
      var arr = this.paymentsOf(o);
      if (recvGiven) {
        var t = (num(o.amount) || 0) + (num(o.tip) || 0);
        var target = Math.max(0, Math.min(round2(patch.received), t));
        var diff = round2(target - prevRecv);
        if (diff > 0.005) {
          arr.push({ id: 'p' + uid(), date: dateGiven || today(), amount: diff });
        } else if (diff < -0.005) {
          var need = -diff;
          for (var i = arr.length - 1; i >= 0 && need > 0.005; i--) {
            var cut = Math.min(arr[i].amount, need);
            arr[i].amount = round2(arr[i].amount - cut);
            need = round2(need - cut);
          }
          o.payments = arr.filter(function (p) { return p.amount > 0.005; });
        } else if (dateGiven && arr.length) {
          arr[arr.length - 1].date = dateGiven;
        }
      } else if (dateGiven && arr.length) {
        arr[arr.length - 1].date = dateGiven;
      }
      this.normalizeReceived(o);
      o.updatedAt = Date.now();
      persist();
      return o;
    },

    /** 订单置顶 */
    toggleOrderPin: function (id) {
      var o = this.getOrder(id);
      if (!o) return null;
      o.pinned = !o.pinned;
      o.updatedAt = Date.now();
      persist();
      return o;
    },

    /** 删除客户：把人名下所有订单一起挪进回收站，再删档案 */
    removeCustomer: function (name) {
      var n = 0, t = Date.now();
      db.orders.forEach(function (o) {
        if ((o.customer || '') === name && !o.trashedAt) {
          o.trashedAt = t + (n++);
          o.updatedAt = t;
        }
      });
      delete db.customerMeta[name];
      persist();
      return n;
    },

    /** 软删除：进回收站 */
    deleteOrder: function (id) {
      var o = this.getOrder(id);
      if (!o) return;
      o.trashedAt = Date.now();
      o.updatedAt = o.trashedAt;
      persist();
    },
    restoreOrder: function (id) {
      var o = this.getOrder(id);
      if (!o) return;
      o.trashedAt = 0;
      o.updatedAt = Date.now();
      persist();
    },
    purgeOrder: function (id) {
      db.orders = db.orders.filter(function (o) { return o.id !== id; });
      persist();
    },
    emptyTrash: function () {
      db.orders = db.orders.filter(function (o) { return !o.trashedAt; });
      persist();
    },

    templates: function () { return db.settings.templates || []; },
    saveTemplate: function (t) {
      var list = db.settings.templates || [];
      var key = (t.service || '') + '|' + (t.tier || '');
      var exist = null;
      for (var i = 0; i < list.length; i++) {
        if ((list[i].service || '') + '|' + (list[i].tier || '') === key) { exist = list[i]; break; }
      }
      if (exist) {
        exist.amount = num(t.amount);
        exist.updatedAt = Date.now();
      } else {
        list.push({ id: uid(), service: t.service || '', tier: t.tier || '', amount: num(t.amount), createdAt: Date.now() });
        db.settings.templates = list;
      }
      persist();
      return exist || list[list.length - 1];
    },
    findTemplate: function (service, tier) {
      var list = db.settings.templates || [];
      for (var i = 0; i < list.length; i++) {
        if ((list[i].service || '') === (service || '') && (list[i].tier || '') === (tier || '')) return list[i];
      }
      return null;
    },
    deleteTemplate: function (id) {
      db.settings.templates = (db.settings.templates || []).filter(function (t) { return t.id !== id; });
      persist();
    },

    customerMeta: function (name) { return db.customerMeta[name] || {}; },
    setCustomerMeta: function (name, patch) {
      var m = db.customerMeta[name] || {};
      for (var k in patch) if (Object.prototype.hasOwnProperty.call(patch, k)) m[k] = patch[k];
      db.customerMeta[name] = m;
      persist();
    },
    removeCustomerMeta: function (name) {
      delete db.customerMeta[name];
      persist();
    },

    setServices: function (arr) {
      db.settings.services = arr;
      persist();
    },
    setPlatforms: function (arr) {
      db.settings.platforms = arr;
      persist();
    },
    /** 动效档位：full / lite / off */
    setMotion: function (v) {
      if (['full', 'lite', 'off'].indexOf(v) < 0) return;
      db.settings.motion = v;
      persist();
    },

    /* ---------------- 周期单（重复订单） ---------------- */
    /** 按重复链分组，给出每组的最新一单、周期、下次日期 */
    repeatGroups: function () {
      var groups = {};
      db.orders.forEach(function (o) {
        if (!o.repeat || !o.repeat.id) return;
        var g = groups[o.repeat.id];
        if (!g) {
          g = groups[o.repeat.id] = {
            id: o.repeat.id, every: o.repeat.every || 7,
            maxDate: '', maxTs: 0, proto: null, count: 0, live: 0
          };
        }
        if (o.repeat.every) g.every = o.repeat.every;
        g.count++;
        if (!o.trashedAt) g.live++;
        var ts = o.createdAt || 0;
        if (o.date > g.maxDate || (o.date === g.maxDate && ts >= g.maxTs)) {
          g.maxDate = o.date; g.maxTs = ts; g.proto = o;
        }
      });

      var paused = db.settings.pausedRepeat || {};
      return Object.keys(groups).map(function (k) {
        var g = groups[k];
        var next = '';
        var d = parseYmd(g.maxDate);
        if (!isNaN(d) && g.every > 0) {
          next = ymd(new Date(d.getTime() + g.every * 86400000));
        }
        return {
          id: g.id,
          every: g.every,
          paused: !!paused[g.id],
          customer: g.proto ? g.proto.customer : '',
          service: g.proto ? g.proto.service : '',
          tier: g.proto ? g.proto.tier : '',
          amount: g.proto ? (num(g.proto.amount) + num(g.proto.tip)) : 0,
          platform: g.proto ? g.proto.platform : '',
          channel: g.proto ? g.proto.channel : '',
          lastDate: g.maxDate,
          nextDate: next,
          count: g.count,
          live: g.live
        };
      }).sort(function (a, b) { return a.nextDate < b.nextDate ? -1 : 1; });
    },

    setRepeatPaused: function (id, paused) {
      if (!db.settings.pausedRepeat) db.settings.pausedRepeat = {};
      if (paused) db.settings.pausedRepeat[id] = 1;
      else delete db.settings.pausedRepeat[id];
      persist();
    },

    /** 把今天（含）之前该有的周期单补齐，返回新生成的订单 */
    spawnRecurring: function (limit) {
      var made = [];
      var groups = {};
      db.orders.forEach(function (o) {
        if (!o.repeat || !o.repeat.id) return;
        var g = groups[o.repeat.id] || (groups[o.repeat.id] = { every: o.repeat.every || 7, maxDate: '', maxTs: 0, proto: null });
        if (o.repeat.every) g.every = o.repeat.every;
        var ts = o.createdAt || 0;
        if (o.date > g.maxDate || (o.date === g.maxDate && ts >= g.maxTs)) {
          g.maxDate = o.date; g.maxTs = ts; g.proto = o;
        }
      });

      var paused = db.settings.pausedRepeat || {};
      var todayS = today();

      Object.keys(groups).forEach(function (rid) {
        if (paused[rid]) return;
        var g = groups[rid];
        if (!g.proto || !g.maxDate || g.every <= 0) return;
        var d = parseYmd(g.maxDate);
        if (isNaN(d)) return;

        var guard = 0;
        while (guard < (limit || 8)) {
          d = new Date(d.getTime() + g.every * 86400000);
          var iso = ymd(d);
          if (iso > todayS) break;
          guard++;

          var dup = db.orders.some(function (o) {
            return o.repeat && o.repeat.id === rid && o.date === iso;
          });
          if (dup) continue;

          var p = g.proto;
          db.orders.push({
            id: uid(),
            customer: p.customer,
            platform: p.platform,
            channel: p.channel || '',
            service: p.service,
            rankFrom: p.rankFrom || '',
            rankTo: p.rankTo || '',
            tier: p.tier || '',
            amount: num(p.amount),
            tip: num(p.tip),
            received: 0,
            payments: [],
            paidAt: '',
            paid: false,
            status: 'todo',
            date: iso,
            due: '',
            note: '',
            pinned: false,
            repeat: { id: rid, every: g.every },
            trashedAt: 0,
            createdAt: Date.now() + made.length,
            updatedAt: Date.now()
          });
          made.push(db.orders[db.orders.length - 1]);
        }
      });

      if (made.length) persist();
      return made;
    },

    /** 不管日期，立刻给这条重复链补下一单 */
    makeNextRepeat: function (rid) {
      var g = this.repeatGroups().filter(function (x) { return x.id === rid; })[0];
      if (!g || !g.nextDate) return null;
      var src = db.orders.filter(function (o) { return o.repeat && o.repeat.id === rid; })
        .sort(function (a, b) { return a.date < b.date ? 1 : -1; })[0];
      if (!src) return null;
      var n = {
        id: uid(),
        customer: src.customer,
        platform: src.platform,
        channel: src.channel || '',
        service: src.service,
        rankFrom: '', rankTo: '',
        tier: src.tier || '',
        amount: num(src.amount),
        tip: num(src.tip),
        received: 0,
        payments: [],
        paidAt: '',
        paid: false,
        status: 'todo',
        date: g.nextDate,
        due: '',
        note: '',
        pinned: false,
        repeat: { id: rid, every: g.every },
        trashedAt: 0,
        createdAt: Date.now(),
        updatedAt: Date.now()
      };
      db.orders.push(n);
      persist();
      return n;
    },

    /* ---------------- 自动快照 ---------------- */
    snapshots: function () {
      return readSnaps().map(function (x) {
        var d = null;
        try { d = JSON.parse(x.json); } catch (e) { d = null; }
        return {
          id: x.id,
          t: x.t,
          reason: x.reason || 'auto',
          orders: d && Array.isArray(d.orders) ? d.orders.length : 0,
          kb: Math.round((x.json || '').length / 1024)
        };
      });
    },

    /** 存一张快照；内容没变就不重复存（force 可强制） */
    takeSnapshot: function (reason, opts) {
      opts = opts || {};
      var json;
      try { json = JSON.stringify(db); } catch (e) { return null; }
      var list = readSnaps();
      if (!opts.force && list.length && list[0].json === json) return null;

      list.unshift({ id: uid(), t: Date.now(), reason: reason || 'auto', json: json });
      while (list.length > SNAP_MAX) list.pop();
      writeSnaps(list);
      return list[0].id;
    },

    /** 启动时调用：距上一张超过 6 小时才存，避免频繁写 */
    autoSnapshot: function () {
      if (!hasStorage) return null;
      if (!db.orders.length && !Object.keys(db.customerMeta).length) return null;
      var list = readSnaps();
      if (list.length && Date.now() - list[0].t < AUTO_SNAP_GAP) return null;
      return this.takeSnapshot('auto');
    },

    /** 回滚到某张快照（回滚前先把当前状态也存一张，能反悔） */
    restoreSnapshot: function (id) {
      var list = readSnaps();
      var hit = null;
      for (var i = 0; i < list.length; i++) if (list[i].id === id) { hit = list[i]; break; }
      if (!hit) return 0;

      var data;
      try { data = JSON.parse(hit.json); } catch (e) { return 0; }
      if (!data || !Array.isArray(data.orders)) return 0;

      this.takeSnapshot('before-restore', { force: true });

      var keepExport = db.settings.lastExportAt;
      db.orders = data.orders;
      db.customerMeta = (data.customerMeta && typeof data.customerMeta === 'object') ? data.customerMeta : {};
      if (data.settings) db.settings = data.settings;
      if (!db.settings) db.settings = defaults().settings;
      if (keepExport) db.settings.lastExportAt = keepExport;
      persist();
      return db.orders.length;
    },

    /** 导出成功后记一笔，首页据此提醒 */
    markExported: function () {
      db.settings.lastExportAt = Date.now();
      persist();
    },

    /** 客户改名：批量改订单 + 迁移档案（目标已有档案则合并） */
    renameCustomer: function (from, to) {
      from = String(from || '').trim();
      to = String(to || '').trim();
      if (!from || !to || from === to) return 0;

      var n = 0;
      db.orders.forEach(function (o) {
        if ((o.customer || '') === from) { o.customer = to; o.updatedAt = Date.now(); n++; }
      });

      var oldMeta = db.customerMeta[from];
      if (oldMeta) {
        var cur = db.customerMeta[to] || {};
        Object.keys(oldMeta).forEach(function (k) {
          if (k === 'tags') {
            var arr = Array.isArray(cur.tags) ? cur.tags.slice() : [];
            (Array.isArray(oldMeta.tags) ? oldMeta.tags : []).forEach(function (t) {
              if (arr.indexOf(t) < 0) arr.push(t);
            });
            cur.tags = arr;
          } else if (cur[k] === undefined || cur[k] === '' || cur[k] === null) {
            cur[k] = oldMeta[k];
          }
        });
        db.customerMeta[to] = cur;
        delete db.customerMeta[from];
      }

      persist();
      return n;
    },

    exportJSON: function () {
      return JSON.stringify(db, null, 2);
    },

    /** 数据摘要：同步时给对面看「你那边有多少东西」 */
    summary: function () {
      var alive = db.orders.filter(function (o) { return !o.trashedAt; });
      var cust = {};
      var due = 0;
      alive.forEach(function (o) {
        cust[o.customer] = 1;
        var left = num(o.amount) + num(o.tip) - (typeof o.received === 'number' ? o.received : 0);
        if (left > 0) due += left;
      });
      return {
        orders: alive.length,
        trashed: db.orders.length - alive.length,
        customers: Object.keys(cust).length,
        due: Math.round(due * 100) / 100
      };
    },

    /** 数据变化回调（局域网同步用来刷新服务端缓存） */
    onChange: function (fn) {
      if (typeof fn === 'function') changeHooks.push(fn);
    },

    /** 导入备份：mode = 'replace' 覆盖 / 'merge' 合并（同 id 跳过）
     *  opts.preferNewer：合并时同 id 保留 updatedAt 更新的那条（局域网同步用） */
    importJSON: function (text, mode, opts) {
      var data = JSON.parse(text);
      if (!data || !Array.isArray(data.orders)) throw new Error('文件格式不正确：缺少订单数据');
      mode = mode === 'merge' ? 'merge' : 'replace';
      var preferNewer = !!(opts && opts.preferNewer);

      var incoming = data.orders.map(function (o) {
        var recv = typeof o.received === 'number' ? o.received : (o.paid ? (num(o.amount) + num(o.tip)) : 0);
        return {
          id: o.id || uid(),
          customer: o.customer || '未命名客户',
          platform: o.platform || 'iOS',
          channel: o.channel || '',
          service: o.service || '',
          rankFrom: o.rankFrom || '',
          rankTo: o.rankTo || '',
          tier: o.tier || '',
          amount: num(o.amount),
          tip: num(o.tip),
          received: recv,
          payments: Array.isArray(o.payments) ? o.payments.map(function (p) {
            return { id: p.id || ('p' + uid()), date: p.date || o.date || today(), amount: num(p.amount) };
          }) : (recv > 0 ? [{ id: 'p' + uid(), date: o.paidAt || o.date || today(), amount: recv }] : []),
          paidAt: typeof o.paidAt === 'string' ? o.paidAt : (recv > 0 ? (o.date || today()) : ''),
          paid: false,
          status: o.status === 'todo' || o.status === 'doing' ? o.status : 'done',
          date: o.date || today(),
          due: o.due || '',
          note: o.note || '',
          pinned: !!o.pinned,
          repeat: (o.repeat && o.repeat.id) ? { id: o.repeat.id, every: num(o.repeat.every) || 7 } : null,
          result: String(o.result || '').trim(),
          pending: o.pending === true || (Array.isArray(o.quote) && o.quote.length && o.settled === false),
          quote: null,
          settled: true,
          trashedAt: o.trashedAt || 0,
          createdAt: o.createdAt || Date.now(),
          updatedAt: o.updatedAt || Date.now()
        };
      });

      var added = incoming.length;

      if (mode === 'merge') {
        var seen = {};
        var idxOf = {};
        db.orders.forEach(function (o, i) { seen[o.id] = 1; idxOf[o.id] = i; });
        added = 0;
        incoming.forEach(function (o) {
          if (seen[o.id]) {
            // 同步合并：同 id 以修改时间较新的为准，避免旧值把新值盖掉
            if (preferNewer) {
              var cur = db.orders[idxOf[o.id]];
              if (cur && (o.updatedAt || 0) > (cur.updatedAt || 0)) {
                db.orders[idxOf[o.id]] = o;
                added++;
              }
            }
            return;
          }
          seen[o.id] = 1;
          idxOf[o.id] = db.orders.length;
          db.orders.push(o);
          added++;
        });
        // 档案只补空缺，不覆盖现有
        if (data.customerMeta && typeof data.customerMeta === 'object') {
          Object.keys(data.customerMeta).forEach(function (k) {
            if (!db.customerMeta[k]) { db.customerMeta[k] = data.customerMeta[k]; return; }
            var src = data.customerMeta[k] || {};
            Object.keys(src).forEach(function (f) {
              if (db.customerMeta[k][f] === undefined || db.customerMeta[k][f] === '') {
                db.customerMeta[k][f] = src[f];
              }
            });
          });
        }
      } else {
        db.orders = incoming;
        if (data.settings) {
          if (Array.isArray(data.settings.services)) db.settings.services = data.settings.services;
          if (Array.isArray(data.settings.platforms)) db.settings.platforms = data.settings.platforms;
          if (Array.isArray(data.settings.channels)) db.settings.channels = data.settings.channels;
          if (Array.isArray(data.settings.templates)) db.settings.templates = data.settings.templates;
        }
        if (data.customerMeta && typeof data.customerMeta === 'object') db.customerMeta = data.customerMeta;
      }

      persist();
      return added;
    },

    reset: function () {
      db = defaults();
      persist();
    }
  };

  global.Store = Store;
})(window);
