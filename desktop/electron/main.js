const { app, BrowserWindow, protocol, net, shell, Menu, session, dialog, ipcMain } = require('electron');
const http = require('http');
const dgram = require('dgram');
const os = require('os');
const path = require('path');
const fs = require('fs');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..', 'app');
let win = null;

/* ─────────────────────────────────────────────────────────────
   局域网同步：本机开一个极简 HTTP 服务，让手机/平板直连拉取或推送数据。
   渲染进程负责「应用数据」，主进程只做存储转发。
   ───────────────────────────────────────────────────────────── */
let lanServer = null;
let lanListening = false;
let lanPort = 0;
let lanPayload = '{}';
const lanPending = new Map();
let lanSeq = 0;

/** 列出本机所有可能的局域网 IP，按「真实无线/有线网卡优先、虚拟网卡靠后」排序 */
function lanAllIPs() {
  const nets = os.networkInterfaces();
  const out = [];
  const VIRTUAL = /(vEthernet|VMware|VirtualBox|Loopback|Bluetooth|Tailscale|ZeroTier|WSL|TAP-|Npcap|Hyper-V|docker|br-)/i;
  const WIRED = /(wireless|wlan|wi-?fi|无线|ethernet|以太网|WLAN)/i;
  Object.keys(nets).forEach((name) => {
    (nets[name] || []).forEach((n) => {
      if (n.family !== 'IPv4' || n.internal) return;
      if (!/^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(n.address)) return;
      out.push({ ip: n.address, name: name, virtual: VIRTUAL.test(name) ? 1 : 0, wired: WIRED.test(name) ? 0 : 1 });
    });
  });
  out.sort((a, b) => (a.virtual - b.virtual) || (a.wired - b.wired));
  const ips = out.map((x) => x.ip);
  return ips.length ? ips : ['127.0.0.1'];
}

function lanLocalIP() {
  return lanAllIPs()[0];
}

function lanSummaryOf(json) {
  try {
    const db = JSON.parse(json || '{}');
    const orders = (db.orders || []).filter((o) => !o.trashedAt);
    const cust = {};
    let due = 0;
    orders.forEach((o) => {
      cust[o.customer] = 1;
      const left = (Number(o.amount) || 0) + (Number(o.tip) || 0) - (Number(o.received) || 0);
      if (left > 0) due += left;
    });
    return { orders: orders.length, customers: Object.keys(cust).length, due: Math.round(due * 100) / 100 };
  } catch (e) {
    return { orders: 0, customers: 0, due: 0 };
  }
}

function lanJson(res, code, obj) {
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type'
  });
  res.end(JSON.stringify(obj));
}

function lanHandle(req, res) {
  const u = new URL(req.url, 'http://local');
  const pathname = u.pathname;

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type'
    });
    res.end();
    return;
  }

  if (pathname === '/a9/ping') {
    lanJson(res, 200, {
      ok: true,
      app: 'a9',
      device: '电脑',
      summary: lanSummaryOf(lanPayload)
    });
    return;
  }

  if (pathname === '/a9/data' && req.method === 'GET') {
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*'
    });
    res.end(lanPayload || '{}');
    return;
  }

  if (pathname === '/a9/data' && req.method === 'POST') {
    let body = '';
    let tooBig = false;
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 8 * 1024 * 1024) { tooBig = true; req.destroy(); }
    });
    req.on('end', () => {
      if (tooBig) { lanJson(res, 413, { ok: false, error: '数据太大' }); return; }
      const mode = u.searchParams.get('mode') === 'merge' ? 'merge' : 'replace';
      const id = ++lanSeq;
      const timer = setTimeout(() => {
        if (!lanPending.has(id)) return;
        lanPending.delete(id);
        lanJson(res, 504, { ok: false, error: '对方没有响应' });
      }, 15000);
      lanPending.set(id, { res, timer });
      if (win && !win.isDestroyed()) {
        win.webContents.send('lan:event', { type: 'data', requestId: id, body, mode });
      } else {
        clearTimeout(timer);
        lanPending.delete(id);
        lanJson(res, 503, { ok: false, error: '窗口不可用' });
      }
    });
    return;
  }

  lanJson(res, 404, { ok: false, error: 'not found' });
}

function lanListen(server, port, tries) {
  return new Promise((resolve, reject) => {
    const onError = (err) => {
      server.removeListener('error', onError);
      if (err && err.code === 'EADDRINUSE' && tries > 0) {
        lanListen(server, port + 1, tries - 1).then(resolve, reject);
      } else {
        reject(err);
      }
    };
    server.once('error', onError);
    server.listen(port, '0.0.0.0', () => {
      server.removeListener('error', onError);
      resolve(server.address().port);
    });
  });
}

async function startLanServer(desired) {
  if (lanServer && lanListening) {
    const ips0 = lanAllIPs();
    return { ip: ips0[0], port: lanPort, ips: ips0 };
  }
  const server = http.createServer(lanHandle);
  const port = await lanListen(server, Number(desired) || 8766, 12);
  lanServer = server;
  lanPort = port;
  lanListening = true;
  startLanUdp();
  const ips = lanAllIPs();
  log('lan server on ' + ips[0] + ':' + port + ' candidates=' + ips.join(','));
  return { ip: ips[0], port: port, ips: ips };
}

function stopLanServer() {
  if (lanServer) {
    try { lanServer.close(); } catch (e) { /* ignore */ }
  }
  lanPending.forEach((p) => { try { clearTimeout(p.timer); } catch (e) { } });
  lanPending.clear();
  lanServer = null;
  lanListening = false;
  lanPort = 0;
  stopLanUdp();
}

/** 主进程代发 HTTP：渲染层是 app:// 安全上下文，直接 fetch http:// 局域网会被拦 */
function lanRequest(opts) {
  return new Promise((resolve) => {
    let u;
    try {
      u = new URL(opts.url);
    } catch (e) {
      resolve({ status: 0, body: '', error: '地址不合法' });
      return;
    }
    const payload = typeof opts.body === 'string' ? opts.body : null;
    const headers = { Accept: 'application/json' };
    if (payload) {
      headers['Content-Type'] = 'application/json; charset=utf-8';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port || 80,
        path: u.pathname + u.search,
        method: opts.method || 'GET',
        timeout: Number(opts.timeout) || 8000,
        headers: headers
      },
      (res) => {
        let data = '';
        res.setEncoding('utf8');
        res.on('data', (c) => (data += c));
        res.on('end', () => resolve({ status: res.statusCode, body: data }));
      }
    );
    req.on('error', (err) => resolve({ status: 0, body: '', error: (err && err.message) || '请求失败' }));
    req.on('timeout', () => {
      try { req.destroy(); } catch (e) { }
      resolve({ status: 0, body: '', error: '请求超时' });
    });
    if (payload) req.write(payload);
    req.end();
  });
}

/* ── UDP 自动发现：接收端在 8767 上应答探针，发送端广播扫一遍 ── */
const LAN_UDP_PORT = 8767;
const LAN_PROBE = 'A9-DISCOVER?1';
let lanUdp = null;

/** 本机所有网段的广播地址 + 255.255.255.255 */
function lanBroadcasts() {
  const out = new Set(['255.255.255.255']);
  const nets = os.networkInterfaces();
  Object.keys(nets).forEach((name) => {
    (nets[name] || []).forEach((n) => {
      if (n.family !== 'IPv4' || n.internal || !n.netmask) return;
      const ip = n.address.split('.').map(Number);
      const mask = n.netmask.split('.').map(Number);
      if (ip.length !== 4 || mask.length !== 4) return;
      out.add(ip.map((x, i) => ((x & mask[i]) | (~mask[i] & 255))).join('.'));
    });
  });
  return Array.from(out);
}

function lanSummaryFromPayload() {
  try {
    const db = JSON.parse(lanPayload || '{}');
    const orders = Array.isArray(db.orders) ? db.orders.filter((o) => !o.trashedAt) : [];
    const cust = {};
    let due = 0;
    orders.forEach((o) => {
      cust[o.customer] = 1;
      const left = (Number(o.amount) || 0) + (Number(o.tip) || 0) - (Number(o.received) || 0);
      if (left > 0) due += left;
    });
    return { orders: orders.length, customers: Object.keys(cust).length, due: Math.round(due * 100) / 100 };
  } catch (e) {
    return {};
  }
}

function startLanUdp() {
  if (lanUdp) return;
  const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  sock.on('error', () => {
    try { sock.close(); } catch (e) { /* ignore */ }
    lanUdp = null;
  });
  sock.on('message', (msg, rinfo) => {
    if (msg.toString() !== LAN_PROBE) return;
    let buf;
    try {
      buf = Buffer.from(JSON.stringify({
        app: 'a9', device: '电脑', port: lanPort || 8766, summary: lanSummaryFromPayload()
      }));
    } catch (e) { return; }
    try { sock.send(buf, rinfo.port, rinfo.address, () => {}); } catch (e) { /* ignore */ }
  });
  sock.bind(LAN_UDP_PORT, () => {
    try { sock.setBroadcast(true); } catch (e) { /* ignore */ }
  });
  lanUdp = sock;
}

function stopLanUdp() {
  if (!lanUdp) return;
  try { lanUdp.close(); } catch (e) { /* ignore */ }
  lanUdp = null;
}

/** 广播扫描同网段的 A9 设备 */
function lanDiscover(ms) {
  return new Promise((resolve) => {
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    const found = new Map();
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      try { sock.close(); } catch (e) { /* ignore */ }
      resolve(Array.from(found.values()));
    };
    sock.on('error', finish);
    sock.on('message', (msg, rinfo) => {
      try {
        const j = JSON.parse(msg.toString());
        if (!j || j.app !== 'a9') return;
        found.set(j.device + '|' + rinfo.address, {
          ip: rinfo.address,
          port: j.port || 8766,
          device: j.device || '另一台设备',
          summary: j.summary || {}
        });
      } catch (e) { /* 不是我们的包 */ }
    });
    sock.bind(0, () => {
      try { sock.setBroadcast(true); } catch (e) { /* ignore */ }
      const probe = Buffer.from(LAN_PROBE);
      lanBroadcasts().forEach((addr) => {
        try { sock.send(probe, LAN_UDP_PORT, addr, () => {}); } catch (e) { /* ignore */ }
      });
    });
    setTimeout(finish, Math.max(600, Number(ms) || 1500));
  });
}

ipcMain.handle('lan:discover', async (_e, ms) => ({ list: await lanDiscover(ms) }));
ipcMain.handle('lan:request', async (_e, opts) => lanRequest(opts || {}));

ipcMain.handle('lan:start', async (_e, port) => {
  try {
    return await startLanServer(port);
  } catch (err) {
    return { error: (err && err.message) || '启动失败' };
  }
});

ipcMain.handle('lan:stop', () => {
  stopLanServer();
  return { ok: true };
});

ipcMain.handle('lan:info', () => ({
  running: !!lanServer,
  ip: lanLocalIP(),
  port: lanPort
}));

ipcMain.handle('lan:setPayload', (_e, json) => {
  if (typeof json === 'string') lanPayload = json;
  return { ok: true, size: lanPayload.length };
});

ipcMain.handle('lan:respond', (_e, payload) => {
  const p = payload || {};
  const pending = lanPending.get(p.requestId);
  if (!pending) return { ok: false };
  try { clearTimeout(pending.timer); } catch (e) { }
  lanPending.delete(p.requestId);
  try {
    lanJson(pending.res, Number(p.status) || 200, JSON.parse(p.body || '{}'));
  } catch (e) {
    lanJson(pending.res, 200, { ok: false, error: '响应解析失败' });
  }
  return { ok: true };
});

function log(msg) {
  try {
    fs.appendFileSync(path.join(app.getPath('temp'), 'a9-debug.log'),
      '[' + new Date().toISOString() + '] ' + msg + '\n');
  } catch (e) { /* ignore */ }
}

// 自定义协议：给应用一个正常的 origin，localStorage 才能稳定持久化
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'app',
    privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true }
  }
]);

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 980,
    minHeight: 620,
    backgroundColor: '#06080c',
    title: 'A9代驾小助手',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      preload: path.join(__dirname, 'preload.js')
    }
  });

  // 当成本地 App：不让 Ctrl+滚轮 / 手势把界面缩放
  try {
    win.webContents.setVisualZoomLevelLimits(1, 1);
    win.webContents.setZoomFactor(1);
    win.webContents.on('zoom-changed', () => { win.webContents.setZoomFactor(1); });
  } catch (e) { /* 老版本 API 不存在就算了 */ }
  win.webContents.on('before-input-event', (_e, input) => {
    if (!input.control && !input.meta) return;
    if (input.key === '+' || input.key === '=' || input.key === '-' || input.key === '0') _e.preventDefault();
  });

  win.webContents.on('did-fail-load', (_e, code, desc, url) => {
    log('did-fail-load ' + code + ' ' + desc + ' ' + url);
  });
  win.webContents.on('render-process-gone', (_e, d) => {
    log('render-process-gone ' + JSON.stringify(d));
  });
  win.webContents.on('preload-error', (_e, p, err) => {
    log('preload-error ' + p + ' ' + err);
  });

  win.loadURL('app://nitro/index.html').catch((e) => {
    log('loadURL rejected: ' + (e && e.message));
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
}

app.whenReady().then(() => {
  // 导出备份时弹「另存为」，让用户自己选位置，而不是悄悄落到 Downloads 里
  session.defaultSession.on('will-download', (e, item) => {
    const name = item.getFilename() || 'A9代驾小助手备份.json';
    const ext = (path.extname(name) || '.json').replace('.', '').toUpperCase();
    const defaultPath = path.join(app.getPath('downloads'), name);
    let savePath = null;
    try {
      savePath = dialog.showSaveDialogSync(win, {
        title: '保存到',
        defaultPath,
        buttonLabel: '保存',
        filters: [
          { name: ext === 'CSV' ? 'CSV 表格' : 'JSON 备份', extensions: [ext.toLowerCase()] },
          { name: '所有文件', extensions: ['*'] }
        ]
      });
    } catch (err) {
      log('save dialog failed: ' + err.message);
    }

    if (!savePath) {
      item.cancel();
      return;
    }
    item.setSavePath(savePath);
    item.once('done', (_e, state) => {
      log('download done: ' + state + ' -> ' + savePath);
      if (win && !win.isDestroyed()) {
        win.webContents.executeJavaScript(
          'window.__a9Saved && window.__a9Saved(' + JSON.stringify(state === 'completed') + ',' +
          JSON.stringify(savePath) + ')'
        ).catch(() => { });
      }
    });
  });

  protocol.handle('app', (req) => {
    try {
      const u = new URL(req.url);
      let rel = decodeURIComponent(u.pathname);
      if (!rel || rel === '/') rel = '/index.html';
      const filePath = path.normalize(path.join(ROOT, rel));
      if (!filePath.startsWith(ROOT) || !fs.existsSync(filePath)) {
        log('404 ' + rel + ' -> ' + filePath);
        return new Response('not found', { status: 404 });
      }
      return net.fetch(pathToFileURL(filePath).toString());
    } catch (err) {
      log('handler error: ' + (err && err.message));
      return new Response('error', { status: 500 });
    }
  });

  log('ready. ROOT=' + ROOT + ' exists=' + fs.existsSync(path.join(ROOT, 'index.html')));

  Menu.setApplicationMenu(null);
  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
