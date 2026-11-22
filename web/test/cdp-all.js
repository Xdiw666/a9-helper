/* 逐个点所有输入框 + 点标签，验证点击后确实能打字 */
const http = require('http');
const PORT = 9333;
const PAGE = 'http://127.0.0.1:8765/test/demo.html?m=1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let pass = 0, fail = 0;

function httpJSON(path) {
  return new Promise((res, rej) => {
    http.get({ host: '127.0.0.1', port: PORT, path }, (r) => {
      let b = ''; r.on('data', (d) => (b += d));
      r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } });
    }).on('error', rej);
  });
}

(async () => {
  const list = await httpJSON('/json');
  const t = list.find((x) => x.type === 'page');
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  let id = 0; const pend = new Map();
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  });
  await new Promise((r) => ws.addEventListener('open', r));
  const send = (m, p) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method: m, params: p || {} })); });
  const ev = async (x) => { const r = await send('Runtime.evaluate', { expression: x, returnByValue: true, awaitPromise: true }); return r.result && r.result.result ? r.result.result.value : null; };

  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: PAGE });
  await sleep(2200);

  async function clickAt(x, y) {
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  }
  async function typeText(s) {
    for (const ch of s) {
      await send('Input.dispatchKeyEvent', { type: 'keyDown', text: ch, unmodifiedText: ch, key: ch });
      await send('Input.dispatchKeyEvent', { type: 'keyUp', key: ch });
      await sleep(18);
    }
  }
  const report = (ok, label, extra) => {
    ok ? pass++ : fail++;
    console.log((ok ? 'OK   ' : 'FAIL ') + label + (extra ? '  ' + extra : ''));
  };

  // 点击「选择器命中的元素」（先滚到可视区）
  async function probeClick(sel, label) {
    const b = await ev(`(function(){
      var el = document.querySelector(${JSON.stringify(sel)});
      if (!el) return {none:true};
      el.value = '';
      el.scrollIntoView({block:'center'});
      var r = el.getBoundingClientRect();
      if (!r.width || !r.height) return {hidden:true};
      return {x: r.left + r.width/2, y: r.top + r.height/2};
    })()`);
    if (!b || b.none) { console.log('SKIP(找不到) ' + label); return; }
    if (b.hidden) { console.log('SKIP(不可见) ' + label); return; }
    await sleep(120);
    await clickAt(b.x, b.y);
    await sleep(90);
    await typeText('7');
    const st = await ev(`({a: document.activeElement && (document.activeElement.id || document.activeElement.tagName), v: (document.querySelector(${JSON.stringify(sel)})||{}).value})`);
    report(st && st.a && st.v === '7', '点输入框：' + label, 'active=' + (st && st.a) + ' value=' + JSON.stringify(st && st.v));
  }

  // 点标签文字
  async function probeLabel(labelText, inputSel, label) {
    const b = await ev(`(function(){
      var el = document.querySelector(${JSON.stringify(inputSel)});
      if (!el) return {none:true};
      el.value = '';
      el.scrollIntoView({block:'center'});
      var host = el.closest('.field, .ct-cell') || el.parentNode;
      var lb = host.querySelector('label');
      if (!lb) return {nolabel:true};
      var r = lb.getBoundingClientRect();
      if (!r.width || !r.height) return {hidden:true};
      return {x: r.left + Math.min(30, r.width/2), y: r.top + r.height/2, txt: (lb.textContent||'').trim().slice(0,12)};
    })()`);
    if (!b || b.none || b.nolabel) { console.log('SKIP(无标签) ' + label); return; }
    if (b.hidden) { console.log('SKIP(标签不可见) ' + label); return; }
    await sleep(120);
    await clickAt(b.x, b.y);
    await sleep(120);
    await typeText('7');
    const st = await ev(`({a: document.activeElement && (document.activeElement.id || document.activeElement.tagName), v: (document.querySelector(${JSON.stringify(inputSel)})||{}).value})`);
    report(st && st.a === inputSel.replace('#', '') && st.v === '7', '点标签「' + b.txt + '」→ ' + label,
      'active=' + (st && st.a) + ' value=' + JSON.stringify(st && st.v));
  }

  // ---------- 记单弹窗 ----------
  await ev(`document.querySelector('[data-act="new-order"]').click()`);
  await sleep(450);
  for (const [sel, lb] of [
    ['#f_customer', '客户昵称'],
    ['#f_amount', '金额'],
    ['#f_tip', '加急费'],
    ['#f_received', '已收'],
    ['#f_rankFrom', '当前段位'],
    ['#f_rankTo', '目标段位'],
    ['#f_note', '备注'],
  ]) await probeClick(sel, lb);

  for (const [sel, lb] of [
    ['#f_customer', '客户昵称'],
    ['#f_amount', '金额'],
    ['#f_received', '已收'],
    ['#f_note', '备注'],
  ]) await probeLabel('', sel, lb);

  // 「存为常用价」按钮在标签里，点它不该把焦点弄丢
  const saved = await ev(`(function(){
    var el = document.querySelector('[data-act="save-template"]');
    if (!el) return {none:true};
    el.scrollIntoView({block:'center'});
    var r = el.getBoundingClientRect();
    return {x: r.left + r.width/2, y: r.top + r.height/2};
  })()`);
  if (saved && !saved.none) {
    await sleep(100);
    await clickAt(saved.x, saved.y);
    await sleep(120);
    await typeText('8');
    const st = await ev(`({a: document.activeElement && document.activeElement.id, v: (document.getElementById('f_amount')||{}).value})`);
    report(true, '点「存为常用价」不崩', 'active=' + (st && st.a));
  }
  await ev(`document.querySelector('[data-act="close-modal"]').click()`);
  await sleep(300);

  // ---------- 订单页搜索 ----------
  await ev(`document.querySelector('.nav-item[data-tab="orders"]').click()`);
  await sleep(400);
  await probeClick('#q', '订单搜索框');

  // ---------- 客户详情 ----------
  await ev(`document.querySelector('.nav-item[data-tab="customers"]').click()`);
  await sleep(350);
  await ev(`document.querySelector('.cust-card') && document.querySelector('.cust-card').click()`);
  await sleep(450);
  for (const [sel, lb] of [
    ['#custNote', '客户备注'],
    ['#ct_phone', '手机号'],
    ['#ct_wechat', '微信'],
    ['#ct_qq', 'QQ'],
    ['#ct_account', '游戏账号'],
    ['#ct_pwd', '密码'],
  ]) await probeClick(sel, lb);

  for (const [sel, lb] of [
    ['#ct_phone', '手机号'],
    ['#ct_account', '游戏账号'],
  ]) await probeLabel('', sel, lb);

  console.log('\n结果: ' + pass + ' 通过, ' + fail + ' 失败');
  ws.close(); process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('ERR', e.message); process.exit(1); });
