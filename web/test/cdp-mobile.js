/* 手机尺寸下检查新面板 */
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
    return r.result && r.result.result ? r.result.result.value : null;
  };
  const shot = async (name) => {
    const r = await send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(OUT + name + '.png', Buffer.from(r.result.data, 'base64'));
    console.log('shot', name);
  };

  await send('Page.enable'); await send('Runtime.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await send('Page.navigate', { url: BASE });
  await sleep(2600);

  // 首页提醒
  await ev(`(function(){ Store.settings().lastExportAt = Date.now() - 12*86400000; __a9.render(); return 1; })()`);
  await sleep(400);
  await shot('m1-banner');

  // 收款面板
  await ev(`(function(){ document.querySelector('.nav-item[data-tab="orders"]').click(); var a=document.querySelector('#orderList .or-amount'); a.click(); return !!document.getElementById('payAmt'); })()`);
  await sleep(600);
  await shot('m2-pay');

  // 导入确认 + 设置页
  await ev(`(function(){ document.querySelector('[data-act="close-modal"]').click(); document.querySelector('.nav-item[data-tab="settings"]').click(); return 1; })()`);
  await sleep(600);
  await shot('m3-settings');

  ws.close(); process.exit(0);
})().catch((e) => { console.log('ERR', e.message); process.exit(1); });
