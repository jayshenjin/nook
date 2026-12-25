const { app, BrowserWindow, screen, clipboard, nativeImage, ipcMain, globalShortcut, Tray, Menu, shell, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { execFile } = require('child_process');
const loginItem = require('./login-item');

const IS_DEV = process.argv.includes('--dev');
const USER_DIR = path.join(app.getPath('userData'));
const IMAGES_DIR = path.join(USER_DIR, 'images');
const ITEMS_FILE = path.join(USER_DIR, 'items.json');
const SETTINGS_FILE = path.join(USER_DIR, 'settings.json');

let items = [];
let settings = {
  collapsed: false,
  bounds: null,
  expandedSize: { width: 360, height: 520 },
  hoverCollapse: true,
  hotkey: 'CommandOrControl+Shift+8',
  autoClipboard: true
};

let overlayWin = null;
let panelWin = null;
let collectionWin = null;
let tray = null;
let currentCapture = null;
let overlayDisplayOffset = { x: 0, y: 0 };
let lastClipboardHash = '';
let watchTimer = null;
let suppressClipboardUntil = 0;
let screenshotWatchTimer = null;
const knownScreenshotFiles = new Map(); // path -> hash，避免重复处理同一文件
let autoScreenshot = true; // 截图文件落盘后自动弹面板
let hoverTimer = null;
let hoverInside = false;      // 鼠标当前是否在集合窗口内
let outsideSince = 0;         // 鼠标离开窗口的时间戳（用于防抖）
let expandingUntil = 0;       // 展开动画期间不触发收起
let detailOpen = false;       // 正在看详情时不自动收起
let resizingUntil = 0;        // 正在拖拽/缩放时不自动收起
let pinExpandedUntil = 0;     // 点击 Dock 后锁定展开的时间戳，期间不自动收起

// 兼容 Electron 45+ 的异步 ClipboardItem API 与旧版同步 readImage API
// 返回图片 PNG Buffer，剪贴板无图片时返回 null
async function readClipboardImagePNG() {
  // 旧版 Electron（<45）：同步 readImage
  if (typeof clipboard.readImage === 'function') {
    try {
      const img = clipboard.readImage();
      return img && typeof img.isEmpty === 'function' && !img.isEmpty() ? img.toPNG() : null;
    } catch (e) {
      return null;
    }
  }
  // 新版 Electron（45+）：异步 read() + ClipboardItem.getType()
  if (typeof clipboard.read !== 'function') return null;
  const items = await clipboard.read();
  for (const item of items) {
    const types = item.types || [];
    const mime = types.includes('image/png')
      ? 'image/png'
      : types.find(t => t.indexOf('image/') === 0);
    if (!mime) continue;
    const blob = await item.getType(mime);
    const buf = Buffer.from(await blob.arrayBuffer());
    if (!buf.length) continue;
    const img = nativeImage.createFromBuffer(buf);
    return img.isEmpty() ? buf : img.toPNG();
  }
  return null;
}

function ensureDirs() {
  fs.mkdirSync(USER_DIR, { recursive: true });
  fs.mkdirSync(IMAGES_DIR, { recursive: true });
}

function loadData() {
  ensureDirs();
  try {
    items = JSON.parse(fs.readFileSync(ITEMS_FILE, 'utf8'));
    if (!Array.isArray(items)) items = [];
  } catch (e) {
    items = [];
  }
  try {
    const s = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
    settings = Object.assign(settings, s);
  } catch (e) {}
}

function saveItems() {
  fs.writeFileSync(ITEMS_FILE, JSON.stringify(items, null, 2));
}

function saveSettings() {
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(settings, null, 2));
}

function iconPath() {
  const p = path.join(__dirname, '..', 'assets', 'icon.png');
  return fs.existsSync(p) ? p : undefined;
}

// 菜单栏图标：22pt 单色 template（自动适配深浅色菜单栏），不能用应用大图标
function trayIconPath() {
  const p = path.join(__dirname, '..', 'assets', 'trayTemplate.png');
  return fs.existsSync(p) ? p : undefined;
}

function createTray() {
  const trayPath = trayIconPath();
  if (!trayPath) return;
  const icon = nativeImage.createFromPath(trayPath);
  icon.setTemplateImage(true);
  tray = new Tray(icon);
  tray.setToolTip('Nook · 截图即记录');
  updateTrayMenu();
}

function updateTrayMenu() {
  if (!tray) return;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '框选截图', accelerator: 'CommandOrControl+Shift+8', click: () => startCapture() },
    { label: '显示 / 隐藏集合', click: () => {
        if (!collectionWin) return;
        if (collectionWin.isVisible()) collectionWin.hide();
        else { collectionWin.show(); collectionWin.focus(); }
      } },
    { type: 'separator' },
    { label: loginItem.isEnabled() ? '✓ 开机自动启动' : '　开机自动启动', click: () => {
        loginItem.setEnabled(!loginItem.isEnabled());
        updateTrayMenu();
      } },
    { label: settings.hoverCollapse ? '✓ 悬停展开·离开收起' : '　悬停展开·离开收起', click: () => {
        settings.hoverCollapse = !settings.hoverCollapse;
        saveSettings();
        if (settings.hoverCollapse) startHoverWatch();
        else if (hoverTimer) { clearInterval(hoverTimer); hoverTimer = null; }
        updateTrayMenu();
      } },
    { label: autoScreenshot ? '✓ 截图后自动弹出' : '　截图后自动弹出', click: () => {
        autoScreenshot = !autoScreenshot;
        if (autoScreenshot && !screenshotWatchTimer) startScreenshotWatch();
        updateTrayMenu();
      } },
    { label: '打开数据文件夹', click: () => shell.openPath(USER_DIR) },
    { label: '权限设置…', click: () => {
        shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
      } },
    { type: 'separator' },
    { label: '退出 Nook', click: () => app.quit() }
  ]));
}

function createOverlay(display) {
  if (overlayWin) overlayWin.destroy();
  overlayDisplayOffset = { x: display.bounds.x, y: display.bounds.y };
  overlayWin = new BrowserWindow({
    x: display.bounds.x,
    y: display.bounds.y,
    width: display.bounds.width,
    height: display.bounds.height,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    resizable: false,
    movable: false,
    skipTaskbar: true,
    hasShadow: false,
    fullscreenable: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  overlayWin.setAlwaysOnTop(true, 'screen-saver');
  overlayWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  overlayWin.loadFile(path.join(__dirname, 'overlay.html'));
  overlayWin.on('closed', () => { overlayWin = null; });
  return overlayWin;
}

function createPanel() {
  if (panelWin) panelWin.destroy();
  panelWin = new BrowserWindow({
    width: 440,
    height: 560,
    frame: false,
    transparent: false,
    alwaysOnTop: true,
    resizable: false,
    movable: true,
    skipTaskbar: true,
    hasShadow: true,
    backgroundColor: '#ffffff',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  panelWin.setAlwaysOnTop(true, 'floating');
  panelWin.loadFile(path.join(__dirname, 'panel.html'));
  panelWin.on('closed', () => { panelWin = null; });
  return panelWin;
}

function createCollection() {
  const display = screen.getPrimaryDisplay();
  const defaultBounds = {
    x: display.workArea.x + display.workArea.width - 220,
    y: display.workArea.y + display.workArea.height - 60,
    width: 200,
    height: 44
  };
  const bounds = settings.bounds || defaultBounds;
  collectionWin = new BrowserWindow({
    x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height,
    minWidth: 180, minHeight: 40,
    frame: false,
    transparent: true,
    alwaysOnTop: true,
    resizable: true,
    skipTaskbar: true,
    hasShadow: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  collectionWin.setAlwaysOnTop(true, 'floating');
  collectionWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  collectionWin.loadFile(path.join(__dirname, 'collection.html'));

  collectionWin.on('resize', () => {
    if (!collectionWin || collectionWin.isDestroyed()) return;
    const b = collectionWin.getBounds();
    settings.bounds = b;
    // 仅在展开状态记录用户调过的尺寸，收起时的 200x44 不覆盖
    if (!settings.collapsed && b.width > 240 && b.height > 80) {
      settings.expandedSize = { width: b.width, height: b.height };
    }
    resizingUntil = Date.now() + 800;
    saveSettings();
  });
  collectionWin.on('move', () => {
    if (!collectionWin || collectionWin.isDestroyed()) return;
    settings.bounds = collectionWin.getBounds();
    resizingUntil = Date.now() + 800;
    saveSettings();
  });
  collectionWin.on('closed', () => { collectionWin = null; });
}

function setCollapsed(collapsed) {
  settings.collapsed = collapsed;
  saveSettings();
  if (!collectionWin) return;
  const b = collectionWin.getBounds();
  const es = settings.expandedSize || { width: 360, height: 520 };
  const targetW = collapsed ? 200 : es.width;
  const targetH = collapsed ? 44 : es.height;
  const display = screen.getDisplayNearestPoint({ x: b.x, y: b.y });
  const wa = display.workArea;
  const nearRight = (b.x + b.width / 2) > (wa.x + wa.width / 2);
  const nearBottom = (b.y + b.height / 2) > (wa.y + wa.height / 2);
  const nx = nearRight ? (wa.x + wa.width - 24 - targetW) : (wa.x + 24);
  const ny = nearBottom ? (wa.y + wa.height - 24 - targetH) : (wa.y + 24);
  collectionWin.setBounds({
    x: Math.round(nx), y: Math.round(ny),
    width: Math.round(targetW), height: Math.round(targetH)
  }, true);
  if (collectionWin.webContents) collectionWin.webContents.send('collection:mode', { collapsed });
}

function startCapture() {
  if (overlayWin) { overlayWin.focus(); return; }
  if (panelWin) { panelWin.hide(); }
  suppressClipboardUntil = Date.now() + 4000;
  getBrowserUrl().then(url => {
    currentCapture = { pendingUrl: url || '' };
    const point = screen.getCursorScreenPoint();
    const display = screen.getDisplayNearestPoint(point);
    createOverlay(display);
    if (collectionWin && collectionWin.isVisible()) collectionWin.hide();
  });
}

function runScreencapture(rect, callback) {
  const file = path.join(require('os').tmpdir(), `nook-${Date.now()}.png`);
  const args = ['-x', '-t', 'png', '-R', `${Math.round(rect.x)},${Math.round(rect.y)},${Math.round(rect.width)},${Math.round(rect.height)}`, file];
  execFile('/usr/sbin/screencapture', args, { timeout: 15000 }, (err) => {
    if (err) return callback(new Error(err.message || String(err)));
    try {
      const buf = fs.readFileSync(file);
      fs.unlinkSync(file);
      callback(null, buf);
    } catch (e) {
      callback(e);
    }
  });
}

function showPanel(buffer) {
  const dataUrl = `data:image/png;base64,${buffer.toString('base64')}`;
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const pw = 480, ph = 720;
  const x = Math.round(display.workArea.x + (display.workArea.width - pw) / 2);
  const y = Math.round(display.workArea.y + (display.workArea.height - ph) / 2);
  if (panelWin) panelWin.destroy();
  panelWin = new BrowserWindow({
    x, y, width: pw, height: ph,
    frame: false, alwaysOnTop: true, resizable: false,
    skipTaskbar: true, hasShadow: true, backgroundColor: '#ffffff',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false
    }
  });
  panelWin.setAlwaysOnTop(true, 'floating');
  panelWin.loadFile(path.join(__dirname, 'panel.html'));
  panelWin.once('ready-to-show', () => {
    panelWin.show();
    panelWin.focus();
    panelWin.webContents.send('panel:init', {
      image: dataUrl,
      url: currentCapture ? currentCapture.pendingUrl : '',
      tags: ['灵感', '待读', '参考', '问题']
    });
  });
  panelWin.on('closed', () => { panelWin = null; });
}

function getBrowserUrl() {
  return new Promise(resolve => {
    const script = `
      tell application "System Events"
        set appName to name of first application process whose frontmost is true
      end tell
      if appName is "Safari" then
        tell application "Safari" to return URL of current tab of front window
      else if appName is "Google Chrome" then
        tell application "Google Chrome" to return URL of active tab of front window
      else if appName is "Microsoft Edge" then
        tell application "Microsoft Edge" to return URL of active tab of front window
      else if appName is "Arc" then
        tell application "Arc" to return URL of active tab of front window
      else if appName is "Brave Browser" then
        tell application "Brave Browser" to return URL of active tab of front window
      else if appName is "Vivaldi" then
        tell application "Vivaldi" to return URL of active tab of front window
      end if
      return ""
    `;
    execFile('osascript', ['-e', script], { timeout: 5000 }, (err, stdout) => {
      resolve(err ? '' : (stdout || '').trim());
    });
  });
}

function saveItem(payload) {
  const id = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  const base64 = (payload.image || '').replace(/^data:image\/\w+;base64,/, '');
  const imageFile = `${id}.png`;
  try {
    fs.writeFileSync(path.join(IMAGES_DIR, imageFile), Buffer.from(base64, 'base64'));
  } catch (e) {}
  const item = {
    id,
    createdAt: Date.now(),
    note: payload.note || '',
    url: payload.url || '',
    tags: payload.tags || [],
    image: imageFile,
    done: false
  };
  items.unshift(item);
  saveItems();
  if (collectionWin && !collectionWin.isDestroyed()) {
    collectionWin.webContents.send('collection:items', items);
    if (!collectionWin.isVisible()) collectionWin.show();
    if (settings.collapsed) setCollapsed(false);
    collectionWin.flashFrame(true);
  }
  return item;
}

function sendItemsToCollection() {
  if (collectionWin && !collectionWin.isDestroyed()) {
    collectionWin.webContents.send('collection:items', items);
  }
}

// ---------- IPC ----------
ipcMain.on('overlay:selection', (event, rect) => {
  if (overlayWin) { overlayWin.hide(); overlayWin.destroy(); overlayWin = null; }
  suppressClipboardUntil = Date.now() + 4000;
  const globalRect = {
    x: rect.x + overlayDisplayOffset.x,
    y: rect.y + overlayDisplayOffset.y,
    width: rect.width,
    height: rect.height
  };
  runScreencapture(globalRect, (err, buffer) => {
    if (err) {
      dialog.showErrorBox('截图失败', err.message + '\n\n请确认已授予「屏幕录制」权限，然后重试。');
      return;
    }
    showPanel(buffer);
  });
});

ipcMain.on('overlay:cancel', () => {
  if (overlayWin) { overlayWin.destroy(); overlayWin = null; }
  if (collectionWin) collectionWin.show();
});

ipcMain.on('panel:save', (event, payload) => {
  saveItem(payload);
  if (panelWin) { panelWin.hide(); panelWin.destroy(); panelWin = null; }
  currentCapture = null;
});

ipcMain.on('panel:cancel', () => {
  if (panelWin) { panelWin.hide(); panelWin.destroy(); panelWin = null; }
  currentCapture = null;
  if (collectionWin) collectionWin.show();
});

ipcMain.handle('panel:fetch-url', async () => {
  const u = await getBrowserUrl();
  return u || '';
});

// OCR：把面板传来的 data URL 图片写成临时文件，调用本机 Vision OCR
const OCR_BIN = path.join(__dirname, '..', 'nookocr', 'nookocr');
ipcMain.handle('panel:ocr', async (event, dataUrl) => {
  return new Promise(resolve => {
    try {
      const m = /^data:image\/png;base64,(.+)$/s.exec(dataUrl || '');
      if (!m) return resolve({ text: '', urls: [] });
      const tmp = path.join(app.getPath('temp'), `nook-ocr-${Date.now()}-${Math.random().toString(36).slice(2)}.png`);
      fs.writeFileSync(tmp, Buffer.from(m[1], 'base64'));
      execFile(OCR_BIN, [tmp], { timeout: 20000, maxBuffer: 4 * 1024 * 1024 }, (err, stdout) => {
        try { fs.unlinkSync(tmp); } catch (e) {}
        if (err) return resolve({ text: '', urls: [], error: String(err.message || err) });
        const lines = [];
        const urls = [];
        const blocks = [];
        for (const line of stdout.split('\n')) {
          if (line.startsWith('NOOKURL\t')) urls.push(line.slice(8).trim());
          else if (line.startsWith('NOOKTXT\t')) {
            const [, x, y, w, h, ...rest] = line.split('\t');
            const t = rest.join('\t');
            if (t.trim()) blocks.push({ x: +x, y: +y, w: +w, h: +h, text: t });
          }
          else if (line.trim()) lines.push(line);
        }
        resolve({ text: lines.join('\n'), urls: [...new Set(urls)], blocks });
      });
    } catch (e) {
      resolve({ text: '', urls: [], error: String(e.message || e) });
    }
  });
});

// 翻译：走 MyMemory 免费接口（无需密钥），中英互译按需要指定语种对
// 免费接口单次查询上限 500 字符，按行切成 <=480 字符的块逐段翻译再拼接
function translateChunk(text, pair) {
  const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=${encodeURIComponent(pair)}`;
  return new Promise(resolve => {
    const req = require('https').get(url, { timeout: 15000 }, res => {
      let body = '';
      res.on('data', c => body += c);
      res.on('end', () => {
        try {
          const j = JSON.parse(body);
          if (j.responseStatus === 200 && j.responseData && j.responseData.translatedText) {
            resolve({ ok: true, text: j.responseData.translatedText });
          } else {
            resolve({ ok: false, error: j.responseDetails || '翻译失败' });
          }
        } catch (e) {
          resolve({ ok: false, error: '解析翻译结果失败' });
        }
      });
    });
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, error: '翻译超时' }); });
    req.on('error', e => resolve({ ok: false, error: String(e.message || e) }));
  });
}

function splitForTranslation(text, maxLen) {
  const chunks = [];
  let cur = '';
  const lines = text.split('\n');
  for (const line of lines) {
    if (line.length > maxLen) {
      if (cur) { chunks.push(cur); cur = ''; }
      for (let i = 0; i < line.length; i += maxLen) chunks.push(line.slice(i, i + maxLen));
    } else if ((cur + '\n' + line).trim().length > maxLen) {
      if (cur) chunks.push(cur);
      cur = line;
    } else {
      cur = cur ? cur + '\n' + line : line;
    }
  }
  if (cur) chunks.push(cur);
  return chunks;
}

ipcMain.handle('panel:translate', async (event, payload) => {
  const { text, target } = payload || {};
  if (!text || !text.trim()) return { translation: '', error: '空文本' };
  // MyMemory 不支持 auto 检测，非英文目标固定用 en 作源语言
  const pair = target === 'en' ? 'zh-CN|en' : 'en|zh-CN';
  const chunks = splitForTranslation(text, 480);
  const parts = [];
  let lastError = '';
  for (const chunk of chunks) {
    const r = await translateChunk(chunk, pair);
    if (r.ok) parts.push(r.text);
    else { lastError = r.error; break; }
  }
  if (parts.length === 0) return { translation: '', error: lastError || '翻译失败' };
  return { translation: parts.join('\n'), error: lastError ? `部分未翻译：${lastError}` : '' };
});

ipcMain.handle('collection:get-items', () => items);
ipcMain.handle('collection:get-settings', () => ({ collapsed: settings.collapsed }));

// 开机自启：供输入面板设置按钮读写，并同步刷新菜单栏勾选状态
ipcMain.handle('app:get-autolaunch', () => loginItem.isEnabled());
ipcMain.handle('app:set-autolaunch', (event, enabled) => {
  const ok = loginItem.setEnabled(!!enabled);
  updateTrayMenu();
  return { ok, enabled: loginItem.isEnabled() };
});

ipcMain.on('collection:toggle', () => setCollapsed(!settings.collapsed));
ipcMain.on('collection:collapse', () => setCollapsed(true));
ipcMain.on('collection:expand', () => setCollapsed(false));

// 胶囊自定义拖动：#pill 需为 no-drag 才能收到右键（contextmenu），拖动改由主进程实现
let pillDrag = null;
function stopPillDrag() {
  if (pillDrag) { clearInterval(pillDrag.timer); pillDrag = null; }
}
ipcMain.on('pill:start-drag', () => {
  if (!collectionWin || collectionWin.isDestroyed()) return;
  const b = collectionWin.getBounds();
  const cur = screen.getCursorScreenPoint();
  pillDrag = { dx: cur.x - b.x, dy: cur.y - b.y, timer: null };
  pillDrag.timer = setInterval(() => {
    if (!collectionWin || collectionWin.isDestroyed()) return stopPillDrag();
    const c = screen.getCursorScreenPoint();
    collectionWin.setPosition(c.x - pillDrag.dx, c.y - pillDrag.dy);
  }, 16);
});
ipcMain.on('pill:end-drag', stopPillDrag);
// 胶囊右键：弹出选项菜单（含退出）
ipcMain.on('pill:menu', () => {
  if (!collectionWin || collectionWin.isDestroyed()) return;
  Menu.buildFromTemplate([
    { label: '展开 Nook', click: () => setCollapsed(false) },
    { type: 'separator' },
    { label: '退出 Nook', click: () => app.quit() }
  ]).popup({ window: collectionWin });
});
ipcMain.on('collection:new', () => startCapture());

ipcMain.on('collection:detail', (event, open) => {
  detailOpen = !!open;
  if (!detailOpen) outsideSince = 0; // 关掉详情后重新计时，避免立刻收起
});

ipcMain.on('collection:resize', (event, size) => {
  if (!collectionWin || collectionWin.isDestroyed()) return;
  const b = collectionWin.getBounds();
  collectionWin.setBounds({
    x: b.x, y: b.y,
    width: Math.max(180, Math.round(size.width)),
    height: Math.max(44, Math.round(size.height))
  });
});

ipcMain.on('collection:delete', (event, id) => {
  const idx = items.findIndex(i => i.id === id);
  if (idx < 0) return;
  const item = items[idx];
  try { fs.unlinkSync(path.join(IMAGES_DIR, item.image)); } catch (e) {}
  items.splice(idx, 1);
  saveItems();
  sendItemsToCollection();
});

ipcMain.on('collection:update', (event, payload) => {
  const item = items.find(i => i.id === payload.id);
  if (!item) return;
  if (typeof payload.note === 'string') item.note = payload.note;
  if (typeof payload.url === 'string') item.url = payload.url;
  if (Array.isArray(payload.tags)) item.tags = payload.tags;
  if (typeof payload.done === 'boolean') item.done = payload.done;
  saveItems();
  sendItemsToCollection();
});

ipcMain.on('open-url', (event, url) => {
  if (url) shell.openExternal(url);
});

ipcMain.on('reveal-image', (event, imageFile) => {
  const p = path.join(IMAGES_DIR, imageFile);
  if (fs.existsSync(p)) shell.showItemInFolder(p);
});

ipcMain.handle('item:image', async (event, imageFile) => {
  const p = path.join(IMAGES_DIR, imageFile);
  try {
    const buf = fs.readFileSync(p);
    return `data:image/png;base64,${buf.toString('base64')}`;
  } catch (e) { return ''; }
});

ipcMain.on('app:quit', () => app.quit());

// ---------- 悬停展开 / 离开收起 ----------
function pointInWindow(p, b) {
  return p.x >= b.x && p.x <= b.x + b.width && p.y >= b.y && p.y <= b.y + b.height;
}

function startHoverWatch() {
  if (hoverTimer) clearInterval(hoverTimer);
  // 悬停模式：启动时先收成胶囊，鼠标移上去再展开
  if (!settings.collapsed) setCollapsed(true);
  hoverTimer = setInterval(() => {
    if (!settings.hoverCollapse) return;
    if (!collectionWin || collectionWin.isDestroyed()) return;
    if (overlayWin || (panelWin && panelWin.isVisible())) return;
    if (detailOpen) return; // 看详情时保持展开
    if (Date.now() < resizingUntil) return; // 拖拽/缩放中不动
    if (Date.now() < pinExpandedUntil) return; // 点 Dock 后锁定展开，给用户时间把鼠标移进窗口

    const p = screen.getCursorScreenPoint();
    const inside = pointInWindow(p, collectionWin.getBounds());
    const now = Date.now();

    if (inside) {
      if (!hoverInside) {
        hoverInside = true;
        outsideSince = 0;
        if (settings.collapsed) {
          setCollapsed(false);
          expandingUntil = now + 700; // 给展开动画留时间，避免瞬间误判为离开
        }
      }
    } else {
      hoverInside = false;
      // 无论之前是否进入过，只要鼠标在窗口外就开始计时（覆盖启动时就是展开的情况）
      if (!outsideSince) outsideSince = now;
      // 展开状态下，鼠标离开超过 600ms 且过了动画宽限期 → 收起
      if (!settings.collapsed && now - outsideSince > 600 && now > expandingUntil) {
        setCollapsed(true);
        outsideSince = 0;
      }
    }
  }, 120);
}

// ---------- 截图文件自动捕获 ----------
// 读取系统截图保存目录（defaults com.apple.screencapture location），未设置则为桌面
function getScreenshotDirs() {
  const dirs = new Set();
  dirs.add(app.getPath('desktop'));
  try {
    const out = require('child_process').execFileSync('defaults', ['read', 'com.apple.screencapture', 'location'], { encoding: 'utf8', timeout: 3000 }).trim();
    if (out && fs.existsSync(out)) dirs.add(out);
  } catch (e) {}
  // 兼容 Tendedero 曾用目录（若用户以后改回）与 Downloads
  const legacy = path.join(app.getPath('home'), 'Library', 'Application Support', 'Tendedero', 'Screenshots');
  if (fs.existsSync(legacy)) dirs.add(legacy);
  return Array.from(dirs);
}

function isScreenshotName(name) {
  const n = name.toLowerCase();
  if (!/\.(png|jpe?g)$/i.test(n)) return false;
  return /^(截屏|屏幕截图|screen shot|screenshot|clipboard|截图)/i.test(name) ||
         /^(截屏|屏幕截图|screen shot|screenshot|clipboard|截图)/i.test(n);
}

function seedKnownScreenshots() {
  // 启动时把已存在的截图都标记为已知，避免把旧图当成新截图弹面板
  knownScreenshotFiles.clear();
  for (const dir of getScreenshotDirs()) {
    try {
      for (const name of fs.readdirSync(dir)) {
        if (!isScreenshotName(name)) continue;
        const full = path.join(dir, name);
        try {
          const st = fs.statSync(full);
          if (!st.isFile()) continue;
          knownScreenshotFiles.set(full, st.mtimeMs);
        } catch (e) {}
      }
    } catch (e) {}
  }
}

function startScreenshotWatch() {
  seedKnownScreenshots();
  screenshotWatchTimer = setInterval(() => {
    if (!autoScreenshot) return;
    if (Date.now() < suppressClipboardUntil) return;
    if (overlayWin || (panelWin && panelWin.isVisible())) return;
    const now = Date.now();
    for (const dir of getScreenshotDirs()) {
      let names = [];
      try { names = fs.readdirSync(dir); } catch (e) { continue; }
      for (const name of names) {
        if (!isScreenshotName(name)) continue;
        const full = path.join(dir, name);
        let st;
        try { st = fs.statSync(full); } catch (e) { continue; }
        if (!st.isFile()) continue;
        // 只处理最近 20 秒内创建的，避免启动后补扫到刚之前留下的旧图
        if (now - st.mtimeMs > 20000) {
          if (!knownScreenshotFiles.has(full)) knownScreenshotFiles.set(full, st.mtimeMs);
          continue;
        }
        const knownMtime = knownScreenshotFiles.get(full);
        // 新文件：不在已知集合；或 mtime 变了（同名覆盖）
        if (knownMtime !== undefined && knownMtime === st.mtimeMs) continue;
        let buf;
        try { buf = fs.readFileSync(full); } catch (e) { continue; }
        // 文件可能正在写入，校验 PNG/JPEG 头；无效则本轮跳过、下轮重试
        const isPng = buf.length > 8 && buf.slice(0, 8).toString('hex') === '89504e470d0a1a0a';
        const isJpg = buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8;
        if (!isPng && !isJpg) continue;
        knownScreenshotFiles.set(full, st.mtimeMs);
        const hash = crypto.createHash('sha1').update(buf).digest('hex');
        if (hash === lastClipboardHash) continue;
        lastClipboardHash = hash;
        suppressClipboardUntil = now + 3000;
        currentCapture = { pendingUrl: '' };
        try { fs.appendFileSync('/tmp/nook-trigger.log', `${new Date().toISOString()} file=${name}\n`); } catch (e) {}
        showPanel(buf);
        return; // 一次只弹一张，避免连续截图堆叠
      }
    }
  }, 1000);
}

// ---------- app lifecycle ----------
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => startCapture());

  app.whenReady().then(() => {
    loadData();
    createTray();
    // 显式设置 Dock 图标：避免 macOS 图标缓存导致仍显示旧图标
    if (app.dock && typeof app.dock.setIcon === 'function') {
      const dockIcon = iconPath();
      if (dockIcon) {
        try { app.dock.setIcon(dockIcon); } catch (e) { /* 忽略 */ }
      }
    }
    createCollection();
    if (settings.collapsed) {
      if (collectionWin.webContents) collectionWin.webContents.send('collection:mode', { collapsed: true });
    } else {
      setCollapsed(false);
    }

    globalShortcut.register(settings.hotkey, () => startCapture());

    if (settings.hoverCollapse) startHoverWatch();
    if (autoScreenshot) startScreenshotWatch();

    if (settings.autoClipboard) {
      let watching = false;
      watchTimer = setInterval(async () => {
        if (watching) return;
        if (Date.now() < suppressClipboardUntil) return;
        if (overlayWin || (panelWin && panelWin.isVisible())) return;
        watching = true;
        try {
          const buf = await readClipboardImagePNG();
          if (!buf) return;
          const hash = crypto.createHash('sha1').update(buf).digest('hex');
          if (hash === lastClipboardHash) return;
          lastClipboardHash = hash;
          suppressClipboardUntil = Date.now() + 3000;
          currentCapture = { pendingUrl: '' };
          showPanel(buf);
        } catch (e) {
          // 剪贴板读取偶发异常不应导致主进程崩溃弹窗
        } finally {
          watching = false;
        }
      }, 900);
    }
  });

  // 点击 Dock 图标时唤出集合：胶囊常驻可见，activate 不会自动弹界面，需手动展开+聚焦
  app.on('activate', () => {
    if (!collectionWin || collectionWin.isDestroyed()) return;
    pinExpandedUntil = Date.now() + 4000;               // 锁定展开，否则鼠标在 Dock 上会被立刻收起
    if (settings.collapsed) setCollapsed(false);
    if (!collectionWin.isVisible()) collectionWin.show();
    collectionWin.focus();
  });

  app.on('will-quit', () => {
    globalShortcut.unregisterAll();
    if (watchTimer) clearInterval(watchTimer);
    if (screenshotWatchTimer) clearInterval(screenshotWatchTimer);
    if (hoverTimer) clearInterval(hoverTimer);
  });
}
