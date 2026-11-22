/* 用 CDP 截取几个新界面状态 */
const http = require('http');
const fs = require('fs');
const PORT = 9334;
const BASE = 'http://127.0.0.1:8765/test/demo.html?dev=1';
const OUT = 'D:/WorkBuddy/代驾助手/test/';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function httpJSON(path) {
  return new Promise((res, rej) => {
    http.get({ host: '127.0.0.1', port: PORT, path }, (r) => {
      let b = ''; r.on('data', (d) => (b += d));
      r.on('end', () => { try { res(JSON.parse(b)); } catch (e) { rej(e); } });
    }).on('error', rej);
  });
}

(async () => {
  let list = null;
  for (let i = 0; i < 40; i++) {
    try { list = await httpJSON('/json'); if (list && list.length) break; } catch (e) { }
    await sleep(250);
  }
  const t = list.find((x) => x.type === 'page');
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  let id = 0; const pend = new Map();
  ws.addEventListener('message', (e) => {
    const m = JSON.parse(e.data);
    if (m.id && pend.has(m.id)) { pend.get(m.id)(m); pend.delete(m.id); }
  });
  await new Promise((r) => ws.addEventListener('open', r));
  const send = (m, p) => new Promise((r) => { const i = ++id; pend.set(i, r); ws.send(JSON.stringify({ id: i, method: m, params: p || {} })); });
  const ev = async (x) => {
    const r = await send('Runtime.evaluate', { expression: x, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails) return 'ERR:' + (r.result.exceptionDetails.exception || {}).description;
    return r.result && r.result.result ? r.result.result.value : null;
  };
  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(OUT + name + '.png', Buffer.from(r.result.data, 'base64'));
    console.log('shot', name);
  };

  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1100, height: 900, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: BASE });
  await sleep(2600);

  // 1) 首页备份提醒
  console.log(await ev(`(function(){ Store.settings().lastExportAt = Date.now() - 12*86400000; __a9.render(); return !!document.querySelector('.bak-bar'); })()`));
  await sleep(400);
  await shot('s1-banner');

  // 2) 设置页 + 快照
  console.log(await ev(`(function(){ Store.takeSnapshot('手动备份',{force:true}); document.querySelector('.nav-item[data-tab="settings"]').click(); return document.querySelectorAll('[data-act="restore-snap"]').length; })()`));
  await sleep(600);
  await shot('s2-snapshots');

  // 3) 收款面板
  console.log(await ev(`(function(){ document.querySelector('.nav-item[data-tab="orders"]').click(); var a=document.querySelector('#orderList .or-amount'); a.click(); return !!document.getElementById('payAmt'); })()`));
  await sleep(600);
  await shot('s3-pay');

  // 4) 导入确认
  console.log(await ev(`(function(){ document.querySelector('[data-act="close-modal"]').click(); __a9.openImportConfirm(23); return !!document.querySelector('.imp-note'); })()`));
  await sleep(500);
  await shot('s4-import');

  // 5) 客户搜索 + 改名弹窗
  console.log(await ev(`(function(){ document.querySelector('[data-act="close-modal"]').click(); document.querySelector('.nav-item[data-tab="customers"]').click(); var c=document.getElementById('cq'); c.value='138'; c.dispatchEvent(new Event('input',{bubbles:true})); return document.querySelectorAll('#custGrid .cust-card').length; })()`));
  await sleep(500);
  await shot('s5-custsearch');

  console.log(await ev(`(function(){ var c=document.getElementById('cq'); c.value=''; c.dispatchEvent(new Event('input',{bubbles:true})); var card=document.querySelector('#custGrid .cust-card'); card.click(); setTimeout(function(){ var b=document.querySelector('[data-act="rename-customer"]'); if(b) b.click(); }, 120); return true; })()`));
  await sleep(900);
  await shot('s6-rename');

  // 7) 统计范围
  console.log(await ev(`(function(){ document.querySelector('[data-act="close-modal"]').click(); document.querySelector('.nav-item[data-tab="stats"]').click(); setTimeout(function(){ var b=document.querySelector('#rangeSeg [data-v="1m"]'); if(b) b.click(); }, 120); return true; })()`));
  await sleep(900);
  await shot('s7-stats');

  ws.close(); process.exit(0);
})().catch((e) => { console.log('ERR', e.message); process.exit(1); });
