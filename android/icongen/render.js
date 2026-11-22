const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const DIR = __dirname;
const OUT = path.join(DIR, 'out');

const JOBS = [
  // [目标像素, 输出名, 是否留安全边距]
  [48, 'ic_mdpi', false],
  [72, 'ic_hdpi', false],
  [96, 'ic_xhdpi', false],
  [144, 'ic_xxhdpi', false],
  [192, 'ic_xxxhdpi', false],
  [108, 'fg_mdpi', true],
  [162, 'fg_hdpi', true],
  [216, 'fg_xhdpi', true],
  [324, 'fg_xxhdpi', true],
  [432, 'fg_xxxhdpi', true],
  [256, 'icon256', false],
  [512, 'icon512', false]
];

const html = (size, pad) => `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;padding:0;background:transparent;overflow:hidden;width:${size}px;height:${size}px;
display:flex;align-items:center;justify-content:center}
img{display:block;width:${pad ? Math.round(size * 0.68) : size}px;height:${pad ? Math.round(size * 0.68) : size}px}
</style></head><body><img src="icon.svg"></body></html>`;

app.commandLine.appendSwitch('force-device-scale-factor', '1');

app.whenReady().then(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const tmp = path.join(OUT, '_render.html');

  for (const [size, name, pad] of JOBS) {
    fs.writeFileSync(tmp, html(size, pad));
    const win = new BrowserWindow({
      width: size,
      height: size,
      useContentSize: true,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      webPreferences: { offscreen: false }
    });
    win.setContentSize(size, size);
    await win.loadFile(tmp);
    await new Promise((r) => setTimeout(r, 350));
    const img = await win.webContents.capturePage();
    const fixed = img.resize({ width: size, height: size, quality: 'best' });
    fs.writeFileSync(path.join(OUT, name + '.png'), fixed.toPNG());
    console.log(name, size, fixed.getSize());
    win.destroy();
  }

  app.quit();
});
