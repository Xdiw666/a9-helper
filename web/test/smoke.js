/* 本地冒烟测试：在 jsdom 里跑一遍所有页面与核心交互 */
const fs = require('fs');
const path = require('path');
const { JSDOM, VirtualConsole } = require('jsdom');

const ROOT = __dirname;
const vc = new VirtualConsole();
const errors = [];
vc.on('jsdomError', (e) => errors.push('jsdomError: ' + e.message));
vc.on('error', (...a) => errors.push('console.error: ' + a.join(' ')));

const dom = new JSDOM(fs.readFileSync(path.join(ROOT, '..', 'index.html'), 'utf8'), {
  runScripts: 'outside-only',
  url: 'http://localhost/',
  pretendToBeVisual: true,
  virtualConsole: vc
});

const w = dom.window;
const d = w.document;

function load(f) {
  const code = fs.readFileSync(path.join(ROOT, '..', 'assets', 'js', f), 'utf8');
  try { w.eval(code); } catch (e) { errors.push('LOAD ' + f + ': ' + e.stack); }
}
load('store.js');
load('charts.js');

// 模拟 Capacitor App 插件，用来验证安卓返回键
w.__back = null;
w.__exited = false;
w.Capacitor = {
  Plugins: {
    App: {
      addListener: function (ev, cb) { if (ev === 'backButton') w.__back = cb; return { remove: function () { } }; },
      exitApp: function () { w.__exited = true; }
    }
  }
};

load('app.js');

const results = [];
function ok(name, cond, extra) {
  results.push({ name, pass: !!cond, extra: extra || '' });
}

const today = new Date();
const iso = (dt) => dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0');
function daysAgo(n) { const x = new Date(today.getFullYear(), today.getMonth(), today.getDate() - n); return iso(x); }
function daysLater(n) { return daysAgo(-n); }

// 造数据
const seed = [
  ['阿伟', 'iOS', '排位赛冲分', '传奇 I', '车神', 288, 50, true, 'done', daysAgo(2), ''],
  ['阿伟', 'iOS', '杯赛 / 夺旗', '传奇 III', '传奇 I', 120, 0, true, 'done', daysAgo(9), '老客户'],
  ['小林', '安卓', '生涯模式', '', '', 60, 0, false, 'doing', daysAgo(1), daysLater(2)],
  ['小林', '安卓', '每日任务', '', '', 35, 0, true, 'done', daysAgo(20), ''],
  ['老陈', 'iOS', '车库解锁', '', '', 450, 80, false, 'todo', daysAgo(3), daysLater(-1)],
  ['王姐', '安卓', '排位赛冲分', '钻石', '传奇', 199, 0, true, 'done', daysAgo(40), ''],
  ['阿伟', 'iOS', '活动代肝', '', '', 88, 0, true, 'doing', daysAgo(0), daysLater(0)]
];
seed.forEach((s) => w.Store.addOrder({
  customer: s[0], platform: s[1], service: s[2], rankFrom: s[3], rankTo: s[4],
  amount: s[5], tip: s[6], received: s[7] ? (s[5] + s[6]) : 0, status: s[8], date: s[9], due: s[10]
}));

ok('数据写入', w.Store.orders().length === 7, w.Store.orders().length + ' 单');

function viewHTML() { return d.querySelector('#view').innerHTML; }
function click(el) { if (!el) throw new Error('元素不存在'); el.dispatchEvent(new w.MouseEvent('click', { bubbles: true, cancelable: true })); }

// 首屏在造数据前已渲染过，重渲染总览
click(d.querySelector('.nav-item[data-tab="dashboard"]'));

// 默认应停在总览
ok('默认总览', w.document.querySelector('#pageTitle').textContent === '总览', d.querySelector('#pageTitle').textContent);
ok('总览有 KPI', viewHTML().includes('本月已收'));
ok('总览有待收', viewHTML().includes('待收金额'));
ok('总览渲染了 SVG 图表', d.querySelectorAll('#view svg').length > 0, d.querySelectorAll('#view svg').length + ' 个 svg');
ok('总览有提醒', viewHTML().includes('逾期') || viewHTML().includes('没结'));

// 订单页
click(d.querySelector('.nav-item[data-tab="orders"]'));
ok('切到订单页', d.querySelector('#pageTitle').textContent === '订单');
ok('订单行数 = 7', d.querySelectorAll('#orderList .order-row').length === 7, d.querySelectorAll('#orderList .order-row').length);
ok('订单汇总存在', d.querySelector('#orderSummary').textContent.includes('共'));

// 搜索
const q = d.querySelector('#q');
q.value = '阿伟';
q.dispatchEvent(new w.Event('input', { bubbles: true }));
ok('搜索过滤生效', d.querySelectorAll('#orderList .order-row').length === 3, d.querySelectorAll('#orderList .order-row').length);
q.value = '';
q.dispatchEvent(new w.Event('input', { bubbles: true }));

// 筛选未收款
const fp = d.querySelector('#fPaid');
fp.value = 'unpaid';
fp.dispatchEvent(new w.Event('change', { bubbles: true }));
ok('未收款筛选', d.querySelectorAll('#orderList .order-row').length === 2, d.querySelectorAll('#orderList .order-row').length);
fp.value = 'all';
fp.dispatchEvent(new w.Event('change', { bubbles: true }));

// 客户页
click(d.querySelector('.nav-item[data-tab="customers"]'));
ok('客户卡片数 = 4', d.querySelectorAll('.cust-card').length === 4, d.querySelectorAll('.cust-card').length);
ok('老客徽标', viewHTML().includes('老客'));

// 统计页
click(d.querySelector('.nav-item[data-tab="stats"]'));
ok('统计 KPI', viewHTML().includes('近 6 个月收款'));
ok('统计有范围切换', d.querySelectorAll('#rangeSeg button').length === 5, d.querySelectorAll('#rangeSeg button').length + ' 档');
ok('统计有项目占比', viewHTML().includes('收入结构'));

// 设置页
click(d.querySelector('.nav-item[data-tab="settings"]'));
ok('设置页', viewHTML().includes('数据备份'));
ok('设置页有预设', d.querySelectorAll('.tag-x').length > 0, d.querySelectorAll('.tag-x').length);

// 动效（v1.6.7：只留「手机底栏指示条」和「启动骨架屏」）
ok('侧栏已不再有滑块', !d.getElementById('navPill'));
ok('底栏指示条已就位', !!d.getElementById('tabInd'));
d.querySelector('.main').scrollTop = 600;
click(d.querySelector('.nav-item[data-tab="orders"]'));
ok('切页不再挂 tab-in 类', !d.getElementById('view').classList.contains('tab-in'), d.getElementById('view').className);
ok('切页立刻回到顶部', d.querySelector('.main').scrollTop === 0, d.querySelector('.main').scrollTop);
click(d.querySelector('.nav-item[data-tab="settings"]'));

// 新建订单
click(d.querySelector('[data-act="new-order"]'));
const modal = d.querySelector('#modalRoot .modal');
ok('弹窗打开', !!modal);
ok('表单字段齐全', ['f_customer', 'f_platform', 'f_channel', 'f_service', 'f_amount', 'f_tip', 'f_received', 'f_status', 'f_due', 'f_note'].every((id) => d.getElementById(id)));

// 空客户不许保存
click(d.querySelector('[data-act="save-order"]'));
ok('空客户被拦截', w.Store.orders().length === 7, w.Store.orders().length);
ok('弹窗仍在', !!d.querySelector('#modalRoot .modal'));

// 填完整后保存
d.getElementById('f_customer').value = '测试客户';
d.getElementById('f_service').value = '自选内容冲分';
d.getElementById('f_amount').value = '158.5';
d.getElementById('f_tip').value = '20';
d.getElementById('f_received').value = '178.5';
click(d.querySelector('[data-act="save-order"]'));
ok('保存成功 +1', w.Store.orders().length === 8, w.Store.orders().length);
const newest = w.Store.orders()[0];
ok('金额正确', newest.amount === 158.5 && newest.tip === 20, newest.amount + '/' + newest.tip);
ok('已收金额正确', newest.received === 178.5 && newest.paid === true, newest.received + '/' + newest.paid);
ok('弹窗关闭', !d.querySelector('#modalRoot .modal'));

// 快捷选项
click(d.querySelector('[data-act="new-order"]'));
click(d.querySelectorAll('[data-act="pick-service"]')[0]);
ok('快捷选项填入', d.getElementById('f_service').value.length > 0, d.getElementById('f_service').value);
const rankInp = d.getElementById('f_rankFrom');
rankInp.value = '钻';
rankInp.dispatchEvent(new w.Event('input', { bubbles: true }));
ok('段位走自定义候选', !d.getElementById('rankAll') && d.querySelectorAll('#rankFromSug .sug-i').length >= 1,
  d.querySelectorAll('#rankFromSug .sug-i').length + ' 条');
const rankPick = d.querySelector('#rankFromSug .sug-i').getAttribute('data-v');
d.querySelector('#rankFromSug .sug-i').click();
ok('点候选填入段位', rankInp.value === rankPick, rankInp.value);

// 档位联动：杯赛有档、多人上没有
click(d.querySelector('[data-act="pick-service"][data-v="杯赛"]'));
ok('杯赛显示档位选择', d.getElementById('f_tier').style.display !== 'none');
ok('杯赛段位用合并候选', d.getElementById('f_rankFrom').getAttribute('list') === 'rankAll');
d.getElementById('f_tier').value = '三档';
click(d.querySelector('[data-act="pick-service"][data-v="多人上冲分"]'));
ok('多人上隐藏档位', d.getElementById('f_tier').style.display === 'none');
ok('多人上段位切到 rankUp', d.getElementById('f_rankFrom').getAttribute('list') === 'rankUp');
click(d.querySelector('[data-act="pick-service"][data-v="多人下冲分"]'));
ok('多人下段位切到 rankDown', d.getElementById('f_rankFrom').getAttribute('list') === 'rankDown');
click(d.querySelector('[data-act="pick-service"][data-v="活动代肝"]'));
ok('代肝类隐藏档位', d.getElementById('f_tier').style.display === 'none');
click(d.querySelector('[data-act="pick-service"][data-v="卡擂台"]'));
ok('擂台隐藏档位', d.getElementById('f_tier').style.display === 'none');
click(d.querySelector('[data-act="pick-service"][data-v="惊艳亮相"]'));
ok('惊艳亮相有档位', d.getElementById('f_tier').style.display !== 'none');
// 自定义标签也能选档位
click(d.querySelector('[data-act="add-service-inline"]'));
d.getElementById('newSvcInput').value = '自定义带档项目';
click(d.querySelector('[data-act="confirm-service"]'));
ok('自定义标签显示档位', d.getElementById('f_tier').style.display !== 'none');
ok('旧预设已清理', ['生涯', '生涯模式', '每日任务', '车库解锁'].every(function (x) {
  return w.Store.settings().services.indexOf(x) < 0;
}), w.Store.settings().services.join(' / '));

// 表单里直接自定义代打内容
click(d.querySelector('[data-act="add-service-inline"]'));
ok('自定义输入框出现', !!d.getElementById('newSvcInput'));
d.getElementById('newSvcInput').value = '测试自定义项目';
click(d.querySelector('[data-act="confirm-service"]'));
ok('自定义已加入预设', w.Store.settings().services.indexOf('测试自定义项目') >= 0);
ok('自定义已填入内容框', d.getElementById('f_service').value === '测试自定义项目', d.getElementById('f_service').value);
ok('自定义标签已出现', !!d.querySelector('[data-act="pick-service"][data-v="测试自定义项目"]'));

// 带档位保存一单
click(d.querySelector('[data-act="pick-service"][data-v="杯赛"]'));
d.getElementById('f_customer').value = '档位客户';
d.getElementById('f_amount').value = '77';
d.getElementById('f_tier').value = '四档';
d.getElementById('f_tier').dispatchEvent(new w.Event('change', { bubbles: true }));
ok('选中档位后高亮', d.getElementById('f_tier').classList.contains('has-val'));
click(d.querySelector('[data-act="save-order"]'));
ok('档位已保存', w.Store.orders()[0].tier === '四档', w.Store.orders()[0].tier);
ok('保存带档位后弹窗关闭', !d.querySelector('#modalRoot .modal'));

// 一级菜单直接改进度
click(d.querySelector('.nav-item[data-tab="orders"]'));
ok('档位在列表里可见', d.querySelectorAll('#orderList .tier-tag').length >= 1, d.querySelectorAll('#orderList .tier-tag').length + ' 个');
const row0 = d.querySelector('#orderList .order-row');
const rid = row0.getAttribute('data-id');
const origStatus = w.Store.getOrder(rid).status;
click(row0.querySelector('[data-act="status-menu"]'));
ok('状态菜单打开', !!d.querySelector('.status-menu'));
click(d.querySelector('.status-menu [data-v="done"]'));
ok('状态已改为已完成', w.Store.getOrder(rid).status === 'done', origStatus + ' → ' + w.Store.getOrder(rid).status);
ok('菜单自动关闭', !d.querySelector('.status-menu'));
click(d.querySelector('#orderList .order-row [data-act="status-menu"]'));
const midStatus = w.Store.getOrder(d.querySelector('#orderList .order-row').getAttribute('data-id')).status;
click(d.querySelector('.status-menu [data-v="doing"]'));
ok('状态已改为进行中', w.Store.getOrder(rid).status === 'doing', midStatus + ' → ' + w.Store.getOrder(rid).status);
// 点外面能关
click(d.querySelector('#orderList .order-row [data-act="status-menu"]'));
d.body.dispatchEvent(new w.MouseEvent('click', { bubbles: true }));
ok('点空白关闭菜单', !d.querySelector('.status-menu'));

// 水波纹
const rippleBtn = d.querySelector('[data-act="new-order"]');
rippleBtn.dispatchEvent(new w.MouseEvent('pointerdown', { bubbles: true, clientX: 12, clientY: 12 }));
ok('点击产生水波纹', d.querySelectorAll('.ripple-wave').length === 1, d.querySelectorAll('.ripple-wave').length + ' 个');
rippleBtn.dispatchEvent(new w.MouseEvent('pointerdown', { bubbles: true, clientX: 14, clientY: 14 }));
ok('连点时只保留一个波纹', d.querySelectorAll('.ripple-wave').length === 1, d.querySelectorAll('.ripple-wave').length + ' 个');
d.body.dispatchEvent(new w.MouseEvent('pointermove', { bubbles: true, clientX: 60, clientY: 60 }));
ok('滑动后波纹自动收回', d.querySelectorAll('.ripple-wave').length === 0, d.querySelectorAll('.ripple-wave').length + ' 个');

// 客户详情
click(d.querySelector('.nav-item[data-tab="customers"]'));
click(d.querySelector('.cust-card'));
ok('客户详情打开', !!d.querySelector('#custNote'));
d.getElementById('custNote').value = '付款干脆，周末上线';
click(d.querySelector('[data-act="save-customer-note"]'));
ok('客户备注保存', Object.keys(w.Store.state().customerMeta).length > 0);

// 状态切换 & 收款切换
click(d.querySelector('.nav-item[data-tab="orders"]'));
const before = w.Store.orders().filter((o) => o.paid).length;
click(d.querySelector('[data-act="toggle-paid"]'));
const after = w.Store.orders().filter((o) => o.paid).length;
ok('收款切换生效', before !== after, before + ' -> ' + after);

// 编辑单
click(d.querySelector('#orderList .order-row'));
ok('编辑弹窗打开', !!d.querySelector('#f_id') && d.getElementById('f_id').value.length > 0);
click(d.querySelector('[data-act="close-modal"]'));

// 渠道
click(d.querySelector('.nav-item[data-tab="orders"]'));
click(d.querySelector('[data-act="new-order"]'));
const platSel = d.getElementById('f_platform');
platSel.value = '安卓';
platSel.dispatchEvent(new w.Event('change', { bubbles: true }));
ok('选安卓才出现渠道', d.getElementById('f_channelWrap').style.display !== 'none');
ok('渠道选项齐全', d.querySelectorAll('#f_channel option').length === 15, d.querySelectorAll('#f_channel option').length + ' 项');
ok('含 7723 渠道', Array.prototype.some.call(d.querySelectorAll('#f_channel option'), function (o) { return o.value === '7723'; }));
d.getElementById('f_channel').value = '华为';
d.getElementById('f_customer').value = '渠道客户';
d.getElementById('f_amount').value = '100';
click(d.querySelector('[data-act="save-order"]'));
const chOrder = w.Store.orders()[0];
ok('渠道已保存', chOrder.channel === '华为', chOrder.channel);
ok('一级菜单显示渠道', d.querySelector('#orderList').innerHTML.indexOf('华为') >= 0);

// iOS 不记渠道
click(d.querySelector('[data-act="new-order"]'));
const platSel2 = d.getElementById('f_platform');
platSel2.value = 'iOS';
platSel2.dispatchEvent(new w.Event('change', { bubbles: true }));
ok('iOS 隐藏渠道', d.getElementById('f_channelWrap').style.display === 'none');
click(d.querySelector('[data-act="close-modal"]'));

// 回收站
const beforeCount = w.Store.orders().length;
w.Store.deleteOrder(chOrder.id);
ok('删除先进回收站', w.Store.orders().length === beforeCount - 1 && w.Store.trashOrders().length === 1, w.Store.orders().length + '/' + w.Store.trashOrders().length);
w.Store.restoreOrder(chOrder.id);
ok('能从回收站恢复', w.Store.orders().length === beforeCount && w.Store.trashOrders().length === 0);

// 常用价
w.Store.saveTemplate({ service: '杯赛', tier: '三档', amount: 128 });
ok('常用价已保存', w.Store.findTemplate('杯赛', '三档') && w.Store.findTemplate('杯赛', '三档').amount === 128);
click(d.querySelector('[data-act="new-order"]'));
click(d.querySelector('[data-act="pick-service"][data-v="杯赛"]'));
d.getElementById('f_tier').value = '三档';
d.getElementById('f_tier').dispatchEvent(new w.Event('change', { bubbles: true }));
ok('常用价自动带出金额', d.getElementById('f_amount').value === '128', d.getElementById('f_amount').value);
click(d.querySelector('[data-act="close-modal"]'));

// 置顶 + 标签
w.Store.setCustomerMeta('阿伟', { pinned: true, tags: ['每周杯赛'] });
click(d.querySelector('.nav-item[data-tab="customers"]'));
ok('置顶客户排第一', d.querySelector('.cust-card').getAttribute('data-name') === '阿伟', d.querySelector('.cust-card').getAttribute('data-name'));
ok('置顶徽标显示', !!d.querySelector('.cust-card .chip.pin'));
ok('长期标签显示', !!d.querySelector('.cust-card .tag-mini'));

// 订单置顶
click(d.querySelector('.nav-item[data-tab="orders"]'));
const lastRow = d.querySelectorAll('#orderList .order-row');
const targetId = lastRow[lastRow.length - 1].getAttribute('data-id');
const tOrder = w.Store.getOrder(targetId);
ok('订单默认不置顶', !tOrder.pinned);
click(d.querySelector('[data-act="toggle-order-pin"][data-id="' + targetId + '"]'));
ok('置顶已保存', w.Store.getOrder(targetId).pinned === true);
ok('置顶排到第一条', d.querySelector('#orderList .order-row').getAttribute('data-id') === targetId);
ok('置顶行有高亮样式', !!d.querySelector('#orderList .order-row.is-pinned'));
click(d.querySelector('[data-act="toggle-order-pin"][data-id="' + targetId + '"]'));
ok('取消置顶生效', w.Store.getOrder(targetId).pinned === false && !d.querySelector('#orderList .order-row.is-pinned'));

// 客户详情里改进度：弹窗内徽标要同步
click(d.querySelector('.nav-item[data-tab="customers"]'));
click(d.querySelector('.cust-card[data-name="阿伟"]'));
const rowChip = d.querySelector('.cust-order-row [data-act="status-menu"]');
const rowOrderId = rowChip.getAttribute('data-id');
ok('客户详情有进度徽标', !!rowChip);
click(rowChip);
const doneBtn = d.querySelector('.status-menu [data-act="set-status"][data-v="done"]');
ok('进度菜单能弹出', !!doneBtn);
ok('弹窗默认不是已完成', rowChip.textContent.indexOf('已完成') < 0, rowChip.textContent.trim());
click(doneBtn);
ok('进度真的存进去了', w.Store.getOrder(rowOrderId).status === 'done');
const chipNow = d.querySelector('.cust-order-row [data-act="status-menu"][data-id="' + rowOrderId + '"]');
ok('弹窗内徽标同步刷新', chipNow && chipNow.textContent.indexOf('已完成') >= 0, chipNow && chipNow.textContent.trim());

// 联系方式
const phoneInput = d.getElementById('ct_phone');
ok('有手机号输入框', !!phoneInput);
ok('有微信/QQ/账号/密码', ['ct_wechat', 'ct_qq', 'ct_account', 'ct_pwd'].every((id) => d.getElementById(id)));
phoneInput.value = '13800138000';
d.getElementById('ct_wechat').value = 'weiwei_a9';
d.getElementById('ct_qq').value = '123456789';
d.getElementById('ct_account').value = 'a9player';
d.getElementById('ct_pwd').value = 'pass1234';
click(d.querySelector('[data-act="save-customer-note"]'));
const metaNow = w.Store.customerMeta('阿伟');
ok('联系方式已保存', metaNow.phone === '13800138000' && metaNow.wechat === 'weiwei_a9' && metaNow.qq === '123456789' && metaNow.account === 'a9player' && metaNow.pwd === 'pass1234', JSON.stringify(metaNow).slice(0, 60));
ok('客户卡显示手机号', d.querySelector('.cust-card[data-name="阿伟"]').textContent.indexOf('13800138000') >= 0);

// 密码显隐
click(d.querySelector('.cust-card[data-name="阿伟"]'));
ok('密码默认隐藏', d.getElementById('ct_pwd').type === 'password');
click(d.querySelector('[data-act="toggle-pwd"]'));
ok('密码可显示', d.getElementById('ct_pwd').type === 'text');
ok('密码回显正确', d.getElementById('ct_pwd').value === 'pass1234');

// 删除客户
const ordBefore = w.Store.orders().length;
const awCount = w.Store.orders().filter((o) => o.customer === '阿伟').length;
const origConfirm = w.confirm;
w.confirm = () => true;
click(d.querySelector('[data-act="del-customer"]'));
w.confirm = origConfirm;
ok('客户已从列表消失', !d.querySelector('.cust-card[data-name="阿伟"]'), d.querySelectorAll('.cust-card').length + ' 位剩余');
ok('名下订单进了回收站', w.Store.orders().length === ordBefore - awCount && w.Store.trashOrders().some((o) => o.customer === '阿伟'), w.Store.trashOrders().length + ' 单在回收站');

// 点标签 = 聚焦对应输入框（电脑端最常见的「点了打不进字」）
click(d.querySelector('.nav-item[data-tab="orders"]'));
click(d.querySelector('[data-act="new-order"]'));
const firstLabel = d.querySelector('#f_customer').closest('.field').querySelector('label');
if (d.activeElement && d.activeElement.blur) d.activeElement.blur();
click(firstLabel);
ok('点标签能聚焦输入框', d.activeElement && d.activeElement.id === 'f_customer', d.activeElement && d.activeElement.id);

// 联系方式：点标签也要聚焦
click(d.querySelector('[data-act="close-modal"]'));
click(d.querySelector('.nav-item[data-tab="customers"]'));
click(d.querySelector('.cust-card'));
if (d.activeElement && d.activeElement.blur) d.activeElement.blur();
click(d.querySelector('#ct_phone').closest('.ct-cell').querySelector('label'));
ok('点联系方式标签能聚焦', d.activeElement && d.activeElement.id === 'ct_phone', d.activeElement && d.activeElement.id);
click(d.querySelector('[data-act="close-modal"]'));

// 老客默认端
w.Store.addOrder({ customer: '端客户', platform: '安卓', channel: '小米', service: '杯赛', amount: 100, date: '2026-11-01' });
w.Store.addOrder({ customer: '端客户', platform: '安卓', channel: '华为', service: '杯赛', amount: 100, date: '2026-11-05' });
w.Store.addOrder({ customer: '端客户', platform: 'iOS', service: '杯赛', amount: 100, date: '2026-11-06' });
w.Store.addOrder({ customer: '端客户2', platform: '安卓', channel: 'vivo', service: '擂台', amount: 80, date: '2026-11-07' });

click(d.querySelector('.nav-item[data-tab="orders"]'));
click(d.querySelector('[data-act="new-order"]'));
const cIn = d.getElementById('f_customer');
cIn.value = '端客户';
cIn.dispatchEvent(new w.Event('change', { bubbles: true }));
ok('老客默认端自动选中（按次数，不看最近一单）', d.getElementById('f_platform').value === '安卓', d.getElementById('f_platform').value);
ok('渠道一起带出', d.getElementById('f_channel').value === '华为', d.getElementById('f_channel').value);
ok('渠道下拉显示出来', d.getElementById('f_channelWrap').style.display !== 'none');
ok('显示「老客默认」小标', d.getElementById('platAuto').style.display !== 'none');

// 换客户：跟着新客户走
cIn.value = '端客户2';
cIn.dispatchEvent(new w.Event('change', { bubbles: true }));
ok('换客户后跟着换默认端', d.getElementById('f_channel').value === 'vivo', d.getElementById('f_channel').value);

// 没历史的客户：不瞎改
d.getElementById('f_platform').value = '安卓';
d.getElementById('f_platform').dispatchEvent(new w.Event('change', { bubbles: true }));
cIn.value = '从没来过的人';
cIn.dispatchEvent(new w.Event('change', { bubbles: true }));
ok('新客户不改平台', d.getElementById('f_platform').value === '安卓', d.getElementById('f_platform').value);

// 手动改过平台：本次表单不再被覆盖
cIn.value = '端客户';
cIn.dispatchEvent(new w.Event('change', { bubbles: true }));
d.getElementById('f_platform').value = 'iOS';
d.getElementById('f_platform').dispatchEvent(new w.Event('change', { bubbles: true }));
cIn.value = '端客户2';
cIn.dispatchEvent(new w.Event('change', { bubbles: true }));
ok('手改平台后不再被覆盖', d.getElementById('f_platform').value === 'iOS', d.getElementById('f_platform').value);
ok('手改后小标消失', d.getElementById('platAuto').style.display === 'none');

click(d.querySelector('[data-act="close-modal"]'));

// 快照与回滚
w.Store.takeSnapshot('测试', { force: true });
const snaps0 = w.Store.snapshots();
ok('快照已生成', snaps0.length >= 1, snaps0.length + ' 张');
const snapId0 = snaps0[0].id;
const beforeSnap = w.Store.orders().length;
w.Store.addOrder({ customer: '快照测试', platform: 'iOS', service: 'X', amount: 10 });
ok('新增后 +1 单', w.Store.orders().length === beforeSnap + 1);
const backN = w.Store.restoreSnapshot(snapId0);
ok('回滚后恢复', w.Store.orders().length === beforeSnap && !w.Store.orders().some((o) => o.customer === '快照测试'), backN + ' 单');

// 客户改名（甲 → 乙，档案合并）
w.Store.addOrder({ customer: '甲客户', platform: '安卓', service: '杯赛', amount: 50 });
w.Store.setCustomerMeta('甲客户', { phone: '11100001111', tags: ['每周杯赛'] });
w.Store.addOrder({ customer: '乙客户', platform: 'iOS', service: '擂台', amount: 60 });
w.Store.setCustomerMeta('乙客户', { phone: '22200002222', tags: ['每周杯赛', '包月客户'] });
const nmv = w.Store.renameCustomer('甲客户', '乙客户');
ok('改名覆盖 1 单', nmv === 1, nmv + ' 单');
ok('订单已换名', !w.Store.orders().some((o) => o.customer === '甲客户') && w.Store.orders().some((o) => o.customer === '乙客户'));
ok('档案合并时保留目标的值', w.Store.customerMeta('乙客户').phone === '22200002222', w.Store.customerMeta('乙客户').phone);
ok('旧档案已删除', Object.keys(w.Store.customerMeta('甲客户')).length === 0);
ok('标签去重合并', (w.Store.customerMeta('乙客户').tags || []).filter((t) => t === '每周杯赛').length === 1 &&
  (w.Store.customerMeta('乙客户').tags || []).indexOf('包月客户') >= 0,
  JSON.stringify(w.Store.customerMeta('乙客户').tags));

// 客户搜索
click(d.querySelector('.nav-item[data-tab="customers"]'));
const cqEl = d.getElementById('cq');
ok('客户页有搜索框', !!cqEl);
cqEl.value = '22200002222';
cqEl.dispatchEvent(new w.Event('input', { bubbles: true }));
ok('搜手机号能筛出人', d.querySelectorAll('#custGrid .cust-card').length === 1, d.querySelectorAll('#custGrid .cust-card').length + ' 张卡');
cqEl.value = '查无此人';
cqEl.dispatchEvent(new w.Event('input', { bubbles: true }));
ok('搜不到显示空态', !!d.querySelector('#custGrid .empty'));
cqEl.value = '';
cqEl.dispatchEvent(new w.Event('input', { bubbles: true }));

// 收款面板
const payOrder = w.Store.addOrder({ customer: '收款测试', platform: 'iOS', service: '杯赛', amount: 100 });
w.Store.updateOrder(payOrder.id, { received: 20 });
click(d.querySelector('.nav-item[data-tab="orders"]'));
click(d.querySelector('.order-row[data-id="' + payOrder.id + '"] .or-amount'));
ok('收款面板打开', !!d.getElementById('payAmt'));
ok('默认填待收金额', d.getElementById('payAmt').value === '80', d.getElementById('payAmt').value);
click(d.querySelector('[data-act="pay-quick"][data-v="half"]'));
ok('「收一半」填一半', d.getElementById('payAmt').value === '40', d.getElementById('payAmt').value);
click(d.querySelector('[data-act="pay-quick"][data-v="all"]'));
ok('「全收」填待收', d.getElementById('payAmt').value === '80', d.getElementById('payAmt').value);
click(d.querySelector('[data-act="pay-quick"][data-v="zero"]'));
ok('「清空」清掉输入', d.getElementById('payAmt').value === '', d.getElementById('payAmt').value);
d.getElementById('payAmt').value = '30';
click(d.querySelector('[data-act="do-pay"]'));
ok('收款后累加正确', w.Store.getOrder(payOrder.id).received === 50, String(w.Store.getOrder(payOrder.id).received));
ok('收完仍显示欠款', d.querySelector('#orderList').innerHTML.indexOf('欠 ¥50') >= 0);

// 统计范围
click(d.querySelector('.nav-item[data-tab="stats"]'));
click(d.querySelector('#rangeSeg [data-v="1m"]'));
ok('切到本月', d.querySelector('#rangeSeg .on').getAttribute('data-v') === '1m');
click(d.querySelector('#rangeSeg [data-v="all"]'));
ok('切到全部', d.querySelector('#rangeSeg .on').getAttribute('data-v') === 'all' && viewHTML().includes('最近 12 个月收款'));

// 首页备份提醒
click(d.querySelector('.nav-item[data-tab="dashboard"]'));
w.Store.settings().lastExportAt = Date.now() - 10 * 86400000;
click(d.querySelector('.nav-item[data-tab="dashboard"]'));
ok('超 7 天提醒备份', viewHTML().includes('导出备份'));
w.Store.settings().lastExportAt = Date.now();
click(d.querySelector('.nav-item[data-tab="dashboard"]'));
ok('导出后不再提醒', !viewHTML().includes('导出备份'));

// 导入：合并 / 覆盖
const dumpAll = w.Store.exportJSON();
const mergedN = w.Store.importJSON(dumpAll, 'merge');
ok('合并重复数据不新增', mergedN === 0, mergedN + ' 单');
const mini = JSON.parse(dumpAll);
mini.orders = mini.orders.slice(0, 2);
const repN = w.Store.importJSON(JSON.stringify(mini), 'replace');
ok('覆盖导入只剩备份里的', w.Store.allOrders().length === 2 && repN === 2, w.Store.allOrders().length + ' 单');
w.Store.importJSON(dumpAll, 'replace');

// 周期单：数据层补齐
function daysAgo(n) {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
const repOrder = w.Store.addOrder({
  customer: '周期客户', platform: 'iOS', service: '杯赛', amount: 128,
  date: daysAgo(14), repeat: { id: 'rTEST', every: 7 }
});
ok('重复标记已保存', w.Store.getOrder(repOrder.id).repeat && w.Store.getOrder(repOrder.id).repeat.every === 7);

const spawned = w.Store.spawnRecurring();
ok('补齐了 2 周的单', spawned.length === 2, spawned.map((o) => o.date).join(','));
ok('补出来的是未收/待开打', spawned.every((o) => o.received === 0 && o.status === 'todo'));
ok('补出来的同样带周期', spawned.every((o) => o.repeat && o.repeat.id === 'rTEST'));
ok('重复补齐不会重复生成', w.Store.spawnRecurring().length === 0);

const grp = w.Store.repeatGroups().filter((g) => g.id === 'rTEST')[0];
ok('周期单出现在分组里', !!grp && grp.count === 3 && grp.live === 3, grp && grp.count);
const nx = w.Store.makeNextRepeat('rTEST');
ok('手动生成下一单日期正确', nx && nx.date > grp.lastDate, nx && nx.date);
w.Store.setRepeatPaused('rTEST', true);
const g2 = w.Store.repeatGroups().filter((g) => g.id === 'rTEST')[0];
ok('暂停后标记为已暂停', g2.paused === true);
ok('暂停后不再自动生成', w.Store.spawnRecurring().length === 0);
w.Store.setRepeatPaused('rTEST', false);

// 周期单：界面（记单时选每周）
click(d.querySelector('.nav-item[data-tab="orders"]'));
click(d.querySelector('[data-act="new-order"]'));
ok('表单有重复选项', d.querySelectorAll('#f_repeat button').length === 4, d.querySelectorAll('#f_repeat button').length + ' 个');
d.getElementById('f_customer').value = '周期UI';
d.getElementById('f_amount').value = '88';
click(d.querySelector('#f_repeat [data-v="7"]'));
ok('选中每周会高亮', d.querySelector('#f_repeat [data-v="7"]').classList.contains('on'));
ok('选中后显示「自动生成」小标', d.getElementById('repTag').style.display !== 'none');
click(d.querySelector('[data-act="save-order"]'));
const uiOrder = w.Store.orders().filter((o) => o.customer === '周期UI')[0];
ok('保存后订单带每周', uiOrder && uiOrder.repeat && uiOrder.repeat.every === 7);
ok('列表显示周期徽标', d.querySelector('#orderList').innerHTML.indexOf('每周') >= 0);

// 周期单：设置页能看到并暂停
click(d.querySelector('.nav-item[data-tab="settings"]'));
ok('设置页有周期单卡片', viewHTML().includes('周期单'));
ok('列表里有暂停按钮', !!d.querySelector('[data-act="rep-toggle"]'));
const beforePause = w.Store.repeatGroups().filter((g) => g.paused).length;
click(d.querySelector('[data-act="rep-toggle"]'));
ok('点暂停能切换状态', w.Store.repeatGroups().filter((g) => g.paused).length === beforePause + 1,
  beforePause + ' -> ' + w.Store.repeatGroups().filter((g) => g.paused).length);

// 客户名候选（自定义下拉，替代原生 datalist）
click(d.querySelector('.nav-item[data-tab="orders"]'));
click(d.querySelector('[data-act="new-order"]'));
const custInp = d.getElementById('f_customer');
ok('不再用原生 datalist', !custInp.hasAttribute('list'), custInp.getAttribute('list') || '无');
ok('有自定义候选容器', !!d.getElementById('custSug'));

const qChar = w.Store.orders()[0].customer.slice(0, 1);
custInp.value = qChar;
custInp.dispatchEvent(new w.Event('input', { bubbles: true }));
const sugBox = d.getElementById('custSug');
ok('输入后弹出候选', sugBox.classList.contains('on'));
const sugItems = d.querySelectorAll('#custSug .sug-i');
ok('候选有内容且不超过 6 条', sugItems.length >= 1 && sugItems.length <= 6, sugItems.length + ' 条');
ok('客户候选不再走原生 datalist', !d.getElementById('custList'));

const pickName = sugItems[0].getAttribute('data-v');
sugItems[0].click();
ok('点候选能填入', d.getElementById('f_customer').value === pickName, d.getElementById('f_customer').value);
ok('选完自动收起', !d.getElementById('custSug').classList.contains('on'));

// 键盘：回车选第一条
custInp.value = qChar;
custInp.dispatchEvent(new w.Event('input', { bubbles: true }));
const kmName = d.querySelectorAll('#custSug .sug-i')[0].getAttribute('data-v');
custInp.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
ok('回车选中第一条', d.getElementById('f_customer').value === kmName && !d.getElementById('custSug').classList.contains('on'),
  d.getElementById('f_customer').value);

// 搜不到就不弹，避免挡界面
custInp.value = 'zzz查无此人';
custInp.dispatchEvent(new w.Event('input', { bubbles: true }));
ok('搜不到不弹', !d.getElementById('custSug').classList.contains('on'));
click(d.querySelector('[data-act="close-modal"]'));

// 自定义下拉（原生 select 只做数据源，视觉全自定义）
click(d.querySelector('.nav-item[data-tab="orders"]'));
ok('筛选下拉已换成自定义', d.querySelectorAll('.csel .csel-btn').length >= 4, d.querySelectorAll('.csel .csel-btn').length + ' 个');
ok('原生 select 仍保留（值来源）', !!d.getElementById('fPlat'));

const platBtn = d.querySelector('.csel[data-for="fPlat"] .csel-btn');
ok('按钮上显示当前值', platBtn.textContent.trim() === '全部平台' || platBtn.textContent.trim().length > 0, platBtn.textContent.trim());

click(platBtn);
ok('点开出现下拉面板', !!d.querySelector('.sel-menu'));
const selOpts = d.querySelectorAll('.sel-menu .sel-o');
ok('面板里渲染了选项', selOpts.length >= 3, selOpts.length + ' 项');

// 再点一次同一个按钮 = 收起（之前是无条件重开，看起来"闪一下又冒出"）
click(platBtn);
ok('再点一次收起面板', !d.querySelector('.sel-menu'), d.querySelectorAll('.sel-menu').length + ' 个面板');
click(platBtn);
ok('第三次点又打开', !!d.querySelector('.sel-menu'));

// 面板内部滑动不能把自己关掉（否则看起来"滑不动"）
d.querySelector('.sel-menu').dispatchEvent(new w.Event('scroll'));
ok('面板内滚动不关闭', !!d.querySelector('.sel-menu'));
// 外面滚动仍然要关
d.getElementById('view').dispatchEvent(new w.Event('scroll'));
ok('外面滚动会关闭', !d.querySelector('.sel-menu'));

click(platBtn);
const optsNow = d.querySelectorAll('.sel-menu .sel-o');
ok('重新打开后面板有选项', optsNow.length >= 3, optsNow.length + ' 项');
const notOn = Array.prototype.filter.call(optsNow, (o) => !o.classList.contains('on'))[0];
const pickVal = notOn ? notOn.getAttribute('data-v') : '';
const pickTxt = notOn ? notOn.textContent.trim() : '';
notOn.click();
ok('选择后原生 select 值同步', d.getElementById('fPlat').value === pickVal, d.getElementById('fPlat').value);
ok('选择后按钮文案同步', d.querySelector('.csel[data-for="fPlat"] .csel-btn').textContent.trim() === pickTxt,
  d.querySelector('.csel[data-for="fPlat"] .csel-btn').textContent.trim());
ok('选择后面板收起', !d.querySelector('.sel-menu'));

// 复位筛选，免得影响后面
d.getElementById('fPlat').value = 'all';
d.getElementById('fPlat').dispatchEvent(new w.Event('change', { bubbles: true }));
ok('复位后按钮跟着变', d.querySelector('.csel[data-for="fPlat"] .csel-btn').textContent.trim() === '全部平台',
  d.querySelector('.csel[data-for="fPlat"] .csel-btn').textContent.trim());

// 表单里的平台/渠道也是自定义下拉
click(d.querySelector('[data-act="new-order"]'));
ok('表单平台是自定义下拉', !!d.querySelector('.csel[data-for="f_platform"] .csel-btn'));
ok('表单档位是自定义下拉', !!d.querySelector('.csel[data-for="f_tier"] .csel-btn'));

const platFormBtn = d.querySelector('.csel[data-for="f_platform"] .csel-btn');
click(platFormBtn);
const andOpt = Array.prototype.filter.call(d.querySelectorAll('.sel-menu .sel-o'), (o) => o.textContent.trim() === '安卓')[0];
ok('面板里有安卓', !!andOpt);
andOpt.click();
ok('选安卓后渠道出现', d.getElementById('f_channelWrap').style.display !== 'none');
ok('平台按钮显示安卓', d.querySelector('.csel[data-for="f_platform"] .csel-btn').textContent.trim() === '安卓',
  d.querySelector('.csel[data-for="f_platform"] .csel-btn').textContent.trim());
click(d.querySelector('[data-act="close-modal"]'));

// 软键盘弹起（窗口 resize）时不能重绘视图，否则输入框被重建、键盘立刻收起
click(d.querySelector('.nav-item[data-tab="orders"]'));
const qEl = d.getElementById('q');
qEl.focus();
qEl.value = 'abc';
const qNode = qEl;
w.dispatchEvent(new w.Event('resize'));
ok('弹键盘时不重建搜索框', d.getElementById('q') === qNode && d.activeElement === qEl,
  d.activeElement && d.activeElement.id);
ok('输入内容还在', d.getElementById('q').value === 'abc', d.getElementById('q').value);
qEl.blur();

// 弹窗关闭行为：手机上点遮罩不关，返回键关；桌面点遮罩仍关
const oldW = w.innerWidth;
Object.defineProperty(w, 'innerWidth', { value: 400, configurable: true });
click(d.querySelector('.nav-item[data-tab="orders"]'));
click(d.querySelector('[data-act="new-order"]'));
ok('手机上弹窗已打开', !!d.querySelector('.modal-root.on'));
click(d.getElementById('modalRoot'));
ok('手机上点遮罩不关弹窗', !!d.querySelector('.modal-root.on'));
w.dispatchEvent(new w.Event('popstate'));
ok('返回键能关弹窗', !d.querySelector('.modal-root.on'));

Object.defineProperty(w, 'innerWidth', { value: 1200, configurable: true });
click(d.querySelector('[data-act="new-order"]'));
click(d.getElementById('modalRoot'));
ok('桌面点遮罩仍会关', !d.querySelector('.modal-root.on'));
Object.defineProperty(w, 'innerWidth', { value: oldW, configurable: true });

// 安卓返回键（原生插件）
ok('返回键监听已注册', typeof w.__back === 'function');
click(d.querySelector('.nav-item[data-tab="orders"]'));
click(d.querySelector('[data-act="new-order"]'));
ok('弹窗已打开', !!d.querySelector('.modal-root.on'));
w.__back();
ok('返回键先关弹窗', !d.querySelector('.modal-root.on') && w.__exited === false);
w.__back();
ok('弹窗关后再按回首页', d.querySelector('.nav-item[data-tab="dashboard"]').classList.contains('active'));
w.__back();
ok('首页再按才退出', w.__exited === true);
w.__exited = false;

// 切 tab 会记住滚动位置（原生 App 的手感）
click(d.querySelector('.nav-item[data-tab="orders"]'));
ok('切到订单页', d.querySelector('.nav-item[data-tab="orders"]').classList.contains('active'));
ok('内容不再挂入场动画类', !d.getElementById('view').classList.contains('tab-in'));

// 平台顺序：安卓第一（记单默认就是安卓）
ok('平台顺序安卓第一', w.Store.settings().platforms[0] === '安卓', w.Store.settings().platforms.join('/'));
ok('iOS 排第二', w.Store.settings().platforms[1] === 'iOS', w.Store.settings().platforms.join('/'));
click(d.querySelector('.nav-item[data-tab="orders"]'));
click(d.querySelector('[data-act="new-order"]'));
ok('记单默认平台是安卓', d.getElementById('f_platform').value === '安卓', d.getElementById('f_platform').value);
ok('默认带出渠道栏', d.getElementById('f_channelWrap').style.display !== 'none');
click(d.querySelector('[data-act="close-modal"]'));

// 总览副标题
click(d.querySelector('.nav-item[data-tab="dashboard"]'));
ok('副标题改成赚马内', d.getElementById('pageSub').textContent === '今天也在赚马内', d.getElementById('pageSub').textContent);

// 导出：桌面走下载、网页走 blob，安卓壳走原生分享
const fakeFS = {
  calls: [],
  // 同步 thenable：让 share 在这次点击里就被调用，方便同步断言
  writeFile: function (o) {
    this.calls.push(o);
    return {
      then: function (fn) {
        const r = fn({ uri: 'file:///tmp/' + o.path });
        return (r && r.then) ? r : { then: function () { return this; }, catch: function () { return this; } };
      },
      catch: function () { return this; }
    };
  }
};
const fakeSH = { calls: [], share: function (o) { this.calls.push(o); return Promise.resolve(); } };
w.Capacitor.isNativePlatform = function () { return true; };
w.Capacitor.Plugins.Filesystem = fakeFS;
w.Capacitor.Plugins.Share = fakeSH;
click(d.querySelector('.nav-item[data-tab="settings"]'));
click(d.querySelector('[data-act="export-json"]'));
ok('安卓走原生写文件', fakeFS.calls.length === 1 && /\.json$/.test(fakeFS.calls[0].path), fakeFS.calls[0] && fakeFS.calls[0].path);
ok('写完唤起系统分享', fakeSH.calls.length === 1 && Array.isArray(fakeSH.calls[0].files) && fakeSH.calls[0].files.length === 1);
w.Capacitor.isNativePlatform = function () { return false; };
delete w.Capacitor.Plugins.Filesystem;
delete w.Capacitor.Plugins.Share;

// 关于作者
click(d.querySelector('.nav-item[data-tab="settings"]'));
const setHTML = d.getElementById('view').innerHTML;
ok('设置页有关于作者', setHTML.indexOf('关于作者') >= 0);
ok('作者名是戏蝶舞', setHTML.indexOf('戏蝶舞') >= 0);
const qqBtn = d.querySelector('[data-act="copy-text"][data-v="3188525508"]');
ok('QQ 可复制', !!qqBtn);
const biliA = d.querySelector('#view a[href*="space.bilibili.com/629007113"]');
ok('B站链接存在', !!biliA, biliA && biliA.getAttribute('href'));
ok('B站链接新窗口打开', biliA && biliA.getAttribute('target') === '_blank' && biliA.getAttribute('rel').indexOf('noopener') >= 0);
ok('作者卡在设置最底部', setHTML.lastIndexOf('关于作者') > setHTML.lastIndexOf('关于客户密码'));
click(qqBtn);
ok('点复制不报错', true);

// 导出
let exported = w.Store.exportJSON();
ok('导出 JSON 可解析', JSON.parse(exported).orders.length >= 10, JSON.parse(exported).orders.length + ' 单');

// 收款日期（统计按这天落账）
const paidOne = w.Store.orders().filter((o) => o.received > 0)[0];
ok('收款单自带收款日期', !!paidOne.paidAt && paidOne.paidAt === paidOne.date, paidOne.paidAt);
const crossMonth = w.Store.addOrder({ customer: '跨月收款', amount: 100, tip: 0, received: 100, status: 'done', date: daysAgo(40) });
ok('新单默认按接单日收款', crossMonth.paidAt === daysAgo(40), crossMonth.paidAt);
w.Store.updateOrder(crossMonth.id, { received: 100, paidAt: iso(today) });
ok('收款日期可改成今天', w.Store.getOrder(crossMonth.id).paidAt === iso(today), w.Store.getOrder(crossMonth.id).paidAt);
w.Store.toggleOrderPin(crossMonth.id);
w.Store.updateOrder(crossMonth.id, { received: 0 });
ok('已收清零则收款日期清空', w.Store.getOrder(crossMonth.id).paidAt === '', w.Store.getOrder(crossMonth.id).paidAt);

// 分期收款流水
const splitOrder = w.Store.addOrder({ customer: '分期客', amount: 300, status: 'done', date: daysAgo(10) });
w.Store.addPayment(splitOrder.id, 100, daysAgo(10));
w.Store.addPayment(splitOrder.id, 120, daysAgo(3));
const so = w.Store.getOrder(splitOrder.id);
ok('流水两笔', so.payments.length === 2, so.payments.length);
ok('已收 = 两笔之和', so.received === 220, so.received);
ok('收款日取最晚一笔', so.paidAt === daysAgo(3), so.paidAt);
ok('三笔金额对得上', Math.abs(so.payments.reduce((a, p) => a + p.amount, 0) - 220) < 0.001);
w.Store.addPayment(splitOrder.id, 999, daysAgo(0));
ok('收款不超过应收', w.Store.getOrder(splitOrder.id).received === 300, w.Store.getOrder(splitOrder.id).received);
ok('超额按剩余补齐', w.Store.getOrder(splitOrder.id).payments.slice(-1)[0].amount === 80, w.Store.getOrder(splitOrder.id).payments.slice(-1)[0].amount);
const pid = w.Store.getOrder(splitOrder.id).payments[0].id;
w.Store.removePayment(splitOrder.id, pid);
ok('删单笔流水', w.Store.getOrder(splitOrder.id).payments.length === 2, w.Store.getOrder(splitOrder.id).payments.length);
ok('删后已收同步', w.Store.getOrder(splitOrder.id).received === 200, w.Store.getOrder(splitOrder.id).received);
w.Store.setReceived(splitOrder.id, 50, daysAgo(0));
ok('直接改总额会削流水', w.Store.getOrder(splitOrder.id).received === 50, w.Store.getOrder(splitOrder.id).received);

// 图表函数边界
ok('空柱状图不崩', typeof w.Charts.bars([{ label: 'x', value: 0 }]) === 'string');
ok('空环形图不崩', w.Charts.donut([]).includes('暂无数据'));
ok('全部为 0 的环形图不崩', w.Charts.donut([{ label: 'a', value: 0 }]).includes('暂无数据'));

// 清空后各页仍可渲染
w.Store.reset();
['dashboard', 'orders', 'customers', 'stats', 'settings'].forEach((t) => {
  click(d.querySelector('.nav-item[data-tab="' + t + '"]'));
  ok('空数据下 ' + t + ' 不崩', viewHTML().length > 20, viewHTML().length + ' 字符');
});

// 输出
let fail = 0;
results.forEach((r) => {
  if (!r.pass) fail++;
  console.log((r.pass ? '  PASS  ' : '  FAIL  ') + r.name + (r.extra ? '    [' + r.extra + ']' : ''));
});
if (errors.length) {
  console.log('\n--- 运行时报错 ---');
  errors.forEach((e) => console.log('  ' + e));
}
console.log('\n结果: ' + (results.length - fail) + '/' + results.length + ' 通过, ' + fail + ' 失败, ' + errors.length + ' 报错');
process.exit(fail || errors.length ? 1 : 0);
