const { contextBridge, ipcRenderer } = require('electron');

/**
 * 渲染进程拿不到 Node，用 preload 把局域网同步能力桥过去。
 * 沙箱模式下 preload 只能 require electron，正好够用。
 */
contextBridge.exposeInMainWorld('A9Lan', {
  available: true,
  platform: 'electron',
  start: (port) => ipcRenderer.invoke('lan:start', port),
  stop: () => ipcRenderer.invoke('lan:stop'),
  info: () => ipcRenderer.invoke('lan:info'),
  setPayload: (json) => ipcRenderer.invoke('lan:setPayload', json),
  respond: (payload) => ipcRenderer.invoke('lan:respond', payload),
  request: (opts) => ipcRenderer.invoke('lan:request', opts),
  discover: (ms) => ipcRenderer.invoke('lan:discover', ms),
  onEvent: (cb) => {
    ipcRenderer.on('lan:event', (_e, data) => {
      try { cb(data); } catch (err) { /* 忽略渲染层异常 */ }
    });
  }
});
