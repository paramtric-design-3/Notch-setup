// WALL-E — a Dynamic Island for Windows.
// Main process: island window, tray menu, settings, Windows helper, weather,
// lyrics, messages and calendar.
'use strict';

const {
  app, BrowserWindow, Tray, Menu, ipcMain, screen, nativeImage, powerMonitor,
  clipboard, shell, nativeTheme, safeStorage, dialog
} = require('electron');
const nativeDrag = require('./nativedrag');
const taskbar = require('./taskbar');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { League } = require('./league');
const { Todo } = require('./todo');

// The window is sized to the island itself (the renderer reports its size), so it
// catches clicks normally and never covers the apps around it.
let winSize = { w: 240, h: 40 };

// The app is called WALL-E now, but keeps its old data folder (%APPDATA%\FJBC Notch): your
// settings, caches and log stay where they are.
app.setPath('userData', path.join(app.getPath('appData'), 'FJBC Notch'));

// ---------------------------------------------------------------- single instance
if (!app.requestSingleInstanceLock()) { app.quit(); }
app.setAppUserModelId('com.fjbc.notch');

// ---------------------------------------------------------------- settings
const DEFAULT_SETTINGS = {
  theme: 'dark',                // 'white' (EVE) | 'dark' (WALL-E)
  city: 'Amsterdam',
  launchAtLogin: false,
  display: 'secondary',        // 'secondary' | 'primary' | 'mouse' | a display id
  displayLabel: '',             // remembered name, used if the id changes
  calendarUrl: '',              // ICS link (Outlook: Settings > Calendar > Shared calendars > Publish)
  messageApps: 'WhatsApp, Telegram, Signal, Teams, Discord, Messenger, Slack, Instagram, Phone Link, YourPhone, Mail, Outlook',
  messageAllApps: false,
  todo: { clientId: '', listId: '' },   // Microsoft To Do: your app registration's client ID, and which list to show
  peeks: { apps: false, power: true },
  taskbar: 'off',               // see-through taskbar: 'off' | 'clear' | 'blur' | 'acrylic'
  overlay: { show: true, place: 'minimap', onTab: true },   // in-game item overlay: 'minimap' | 'top' | 'left'; onTab: only while Tab is held
  assistant: {                  // agentic file helper: any OpenAI-compatible endpoint (local Ollama or a cloud key)
    baseUrl: 'http://localhost:11434/v1',
    apiKey: '',
    model: '',
    rules: 'You are Notch, a careful, tidy assistant that helps organise files. Keep things neat and predictable. Explore with list_dir before you change anything, use absolute paths, and keep replies short.',
  },
  schema: 3,
  tiles: [
    { id: 'music', show: true, size: 3 },
    { id: 'weather', show: true, size: 2 },
    { id: 'messages', show: true, size: 3 },
    { id: 'controls', show: true, size: 2 },
    { id: 'timer', show: false, size: 2 },
    { id: 'league', show: true, size: 3 },
    { id: 'shelf', show: true, size: 2 },
    { id: 'todo', show: true, size: 3 },
  ],
};

let settingsPath;
let settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));

function loadSettings() {
  settingsPath = path.join(app.getPath('userData'), 'settings.json');
  try {
    const saved = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
    settings = { ...settings, ...saved, peeks: { ...settings.peeks, ...(saved.peeks || {}) }, overlay: { ...settings.overlay, ...(saved.overlay || {}) }, todo: { ...settings.todo, ...(saved.todo || {}) }, assistant: { ...settings.assistant, ...(saved.assistant || {}) } };
    if (settings.theme !== 'white' && settings.theme !== 'dark') settings.theme = 'dark';   // only EVE / WALL-E
    // keep any tile added in a newer version
    const ids = new Set(settings.tiles.map(t => t.id));
    for (const t of DEFAULT_SETTINGS.tiles) if (!ids.has(t.id)) settings.tiles.push({ ...t });
    settings.tiles = settings.tiles.filter(t => DEFAULT_SETTINGS.tiles.some(d => d.id === t.id));
    delete settings.claudeHandledAt; if (settings.peeks) delete settings.peeks.claudeApp;   // leftovers from the Claude features
    // 1.9.0: app open/close bubbles off.
    if (!saved.schema || saved.schema < 2) {
      settings.peeks = { ...settings.peeks, apps: false };
      settings.schema = 2;
      saveSettings();
    }
    // 1.86.0: second screen is the new default; move the old default along.
    if (settings.schema < 3) {
      if (settings.display === 'primary') settings.display = 'secondary';
      settings.schema = 3;
      saveSettings();
    }
  } catch { /* first run */ }
}

function saveSettings() {
  try {
    fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
    fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2));
  } catch (e) { console.error('save settings', e); }
}

function applySettings(next, { fromSettingsWindow = false } = {}) {
  const prevCity = settings.city;
  const prevCal = settings.calendarUrl;
  const prevList = settings.todo && settings.todo.listId;
  const prevDisplay = settings.display;
  settings = { ...settings, ...next };
  if (next.theme) setTimeout(colorSettingsBar, 0);
  if (settings.display !== prevDisplay) {
    const d = screen.getAllDisplays().find(x => String(x.id) === String(settings.display));
    settings.displayLabel = d ? displayName(d, 0, true) : '';
    placeIsland(true);
  }
  saveSettings();
  app.setLoginItemSettings({ openAtLogin: !!settings.launchAtLogin });
  broadcast('settings', settings);
  if (settings.city !== prevCity) refreshWeather(true);
  if (settings.calendarUrl !== prevCal) refreshCalendar(true);
  if (todo && settings.todo && settings.todo.listId !== prevList) todo.listChanged();
  refreshMessages();
  buildTrayMenu();
  updateOverlay();
  sendTaskbar();
  if (!fromSettingsWindow && settingsWin) settingsWin.webContents.send('settings', settings);
}

// ---------------------------------------------------------------- windows
let island = null;
let settingsWin = null;
let assistantWin = null;
let tray = null;
let islandOpen = false;

// ---------------------------------------------------------------- which screen
function displayName(d, index, bare = false) {
  const primary = d.id === screen.getPrimaryDisplay().id;
  const size = `${Math.round(d.size.width * d.scaleFactor)}×${Math.round(d.size.height * d.scaleFactor)}`;
  const name = (d.label && d.label.trim()) || (d.internal ? 'Built-in screen' : `Screen ${index + 1}`);
  if (bare) return `${name} ${size}`;
  return `${name} · ${size}${primary ? ' (main)' : ''}`;
}

function listDisplays() {
  const all = screen.getAllDisplays();
  // "Screen 1", "Screen 2"…: the same numbers Identify shows on each screen
  const prim = screen.getPrimaryDisplay().id;
  return all.map((d, i) => ({ id: String(d.id), name: `Screen ${i + 1}${d.id === prim ? ' (main)' : ''}`, primary: d.id === prim }));
}

function targetDisplay() {
  const all = screen.getAllDisplays();
  const want = settings.display || 'secondary';
  if (want === 'mouse') return screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  if (want === 'secondary') {
    // First screen that isn't the main one, in the same order as Identify; main screen if there's only one.
    const prim = screen.getPrimaryDisplay().id;
    return all.find(d => d.id !== prim) || screen.getPrimaryDisplay();
  }
  if (want !== 'primary') {
    const byId = all.find(d => String(d.id) === String(want));
    if (byId) return byId;
    // The id can change after a driver update or replugging: fall back to the remembered name.
    const byName = settings.displayLabel && all.find(d => displayName(d, 0, true) === settings.displayLabel);
    if (byName) { settings.display = String(byName.id); saveSettings(); return byName; }   // same screen, new id: remember the new one
  }
  return screen.getPrimaryDisplay();
}

let placedOn = null;
function islandBounds(d = targetDisplay()) {
  const b = d.bounds;
  return { x: Math.round(b.x + (b.width - winSize.w) / 2), y: b.y, width: winSize.w, height: winSize.h };
}

function placeIsland(force = false) {
  if (!island || island.isDestroyed() || islandDrag) return;
  const d = targetDisplay();
  if (!force && placedOn === d.id) return;
  placedOn = d.id;
  const b = islandBounds(d);
  island.setBounds(b);
  island.setBounds(b);   // second call settles size when moving between screens with different scaling
}

// "Screen with the mouse": move over while the island is closed.
setInterval(() => {
  if (settings.display === 'mouse' && !islandOpen) placeIsland();
}, 600);

// Dragging the pill: it hangs from the pointer, and on release it springs to the top-center of the
// screen it was dropped on. A drop on another screen is saved as the screen to use.
// The island page asks for every step from its animation frames ('island-frame'), so the window moves
// in step with the screen's refresh rate; the timers here are too coarse on Windows.
let islandDrag = null;
const DRAG_SPRING = 16;   // per second; higher settles faster (16: about half a second)
// Critically damped spring: what's left after t seconds of a distance d with starting speed v.
const springLeft = (d, v, t) => (d + (v + DRAG_SPRING * d) * t) * Math.exp(-DRAG_SPRING * t);

function dragStep() {
  const g = islandDrag;
  if (!g) return;
  if (!island || island.isDestroyed()) return endDrag();
  const now = Date.now(), t = (now - g.since) / 1000;
  const p = screen.getCursorScreenPoint();
  const goal = g.to || { x: p.x, y: p.y - 13 };   // 13: half the pill's height
  const dx = springLeft(g.dx, g.vx, t), dy = springLeft(g.dy, g.vy, t);
  const x = goal.x + dx, y = g.to ? Math.max(goal.y, goal.y + dy) : goal.y + dy;   // lands on the edge, not past it
  const dt = (now - g.at) / 1000;
  if (!g.to && dt > 0) {   // the pointer's speed, smoothed: letting go carries on with it
    const k = Math.min(1, dt / 0.05);
    g.sx += ((x - g.x) / dt - g.sx) * k; g.sy += ((y - g.y) / dt - g.sy) * k;
  }
  g.x = x; g.y = y; g.at = now;
  const b = { x: Math.round(x - winSize.w / 2), y: Math.round(y), width: winSize.w, height: winSize.h };
  const key = Object.values(b).join();
  if (key !== g.key) { g.key = key; island.setBounds(b); }
  if (g.to && (t > 0.8 || (t > 0.15 && Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5))) endDrag();
}
function startDrag() {
  if (islandDrag || !island || island.isDestroyed()) return;
  const b = island.getBounds(), p = screen.getCursorScreenPoint(), now = Date.now();
  const x = b.x + b.width / 2, y = b.y;
  // starts where the island is and swings to the pointer
  islandDrag = { x, y, dx: x - p.x, dy: y - (p.y - 13), vx: 0, vy: 0, sx: 0, sy: 0, since: now, at: now, to: null, size: null, key: '' };
  islandDrag.timer = setInterval(() => { if (islandDrag && Date.now() - islandDrag.at > 60) dragStep(); }, 50);   // only in case the page's frames stall
}
function dropIsland() {
  const g = islandDrag;
  if (!g || g.to) return;
  dragStep();
  const now = Date.now(), d = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const cap = v => Math.max(-2500, Math.min(2500, v));
  g.display = d.id;
  g.to = { x: d.bounds.x + d.bounds.width / 2, y: d.bounds.y };
  Object.assign(g, { dx: g.x - g.to.x, dy: g.y - g.to.y, vx: cap(g.sx), vy: cap(g.sy), since: now });
  return new Promise(done => { g.done = done; });
}
function endDrag() {
  const g = islandDrag;
  clearInterval(g.timer); islandDrag = null;
  if (g.size) winSize = g.size;
  const connected = screen.getAllDisplays().some(x => x.id === g.display);
  if (connected && settings.display !== 'mouse' && g.display !== targetDisplay().id) applySettings({ display: String(g.display) });   // places it too
  else placeIsland(true);
  if (g.done) g.done();
}
ipcMain.handle('island-drag', (_e, on) => on ? startDrag() : dropIsland());
ipcMain.on('island-frame', dragStep);

let identifyWins = [];
function identifyScreens() {
  for (const w of identifyWins) if (!w.isDestroyed()) w.close();
  identifyWins = screen.getAllDisplays().map((d, i) => {
    const w = new BrowserWindow({
      x: Math.round(d.bounds.x + d.bounds.width / 2 - 170), y: Math.round(d.bounds.y + d.bounds.height / 2 - 110),
      width: 340, height: 220, frame: false, transparent: true, resizable: false, skipTaskbar: true,
      focusable: false, alwaysOnTop: true, show: false, hasShadow: false,
      webPreferences: { contextIsolation: true, nodeIntegration: false },
    });
    w.setAlwaysOnTop(true, 'screen-saver');
    w.setIgnoreMouseEvents(true);
    const ch = themeChrome();
    const html = `<!doctype html><meta charset="utf-8"><body style="margin:0;display:grid;place-items:center;height:100vh;background:transparent;font-family:'Segoe UI Variable Display','Segoe UI',sans-serif">
      <div style="background:${ch.bg};color:${ch.fg};border-radius:24px;padding:22px 34px;text-align:center;box-shadow:0 14px 34px rgba(0,0,0,.25)">
      <div style="font-size:84px;font-weight:300;line-height:1">${i + 1}</div>
      <div style="font-size:14px;color:${themeIsDark() ? '#9A9A9A' : '#545A69'};margin-top:8px">${displayName(d, i).replace(/[<>&]/g, '')}</div></div></body>`;
    w.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    w.once('ready-to-show', () => w.showInactive());
    return w;
  });
  setTimeout(() => { for (const w of identifyWins) if (!w.isDestroyed()) w.close(); identifyWins = []; }, 2500);
}

function createIsland() {
  island = new BrowserWindow({
    ...islandBounds(),
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    focusable: false,          // never steals focus
    hasShadow: false,
    alwaysOnTop: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      spellcheck: false,
    },
  });
  island.setAlwaysOnTop(true, 'screen-saver');
  island.setMenu(null);
  island.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  island.once('ready-to-show', () => island.showInactive());

  // Follow the pointer from here rather than relying on the window's mouse events,
  // which Windows can drop while another window of this app (Settings) is in front.
  let lastPointer = '';
  setInterval(() => {
    if (!island || island.isDestroyed()) return;
    const c = screen.getCursorScreenPoint();
    const b = island.getBounds();
    const inside = c.x >= b.x && c.x < b.x + b.width && c.y >= b.y && c.y < b.y + b.height;
    const msg = inside ? { x: c.x - b.x, y: c.y - b.y } : null;
    const key = msg ? `${msg.x},${msg.y}` : 'out';
    if (key === lastPointer) return;
    lastPointer = key;
    island.webContents.send('pointer', msg);
  }, 100);

  // Some full-screen apps push themselves on top; re-assert gently.
  setInterval(() => {
    if (!island || island.isDestroyed()) return;
    island.setAlwaysOnTop(true, 'screen-saver');
    island.moveTop();
  }, 3000);

  const reposition = () => { placeIsland(true); buildTrayMenu(); broadcast('displays', listDisplays()); };
  screen.on('display-metrics-changed', reposition);
  screen.on('display-added', reposition);
  screen.on('display-removed', reposition);
  placedOn = targetDisplay().id;
}

function openSettings() {
  if (settingsWin && !settingsWin.isDestroyed()) { settingsWin.show(); settingsWin.focus(); return; }
  settingsWin = new BrowserWindow({
    width: 520, height: 720, minWidth: 460, minHeight: 520,
    title: appName() + ' settings',
    backgroundColor: themeChrome().bg,
    autoHideMenuBar: true,
    icon: windowIcon(),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  settingsWin.setMenu(null);
  colorSettingsBar();
  settingsWin.loadFile(path.join(__dirname, 'renderer', 'settings.html'));
  settingsWin.on('closed', () => { settingsWin = null; });
}

function openAssistant() {
  if (assistantWin && !assistantWin.isDestroyed()) { assistantWin.show(); assistantWin.focus(); return; }
  assistantWin = new BrowserWindow({
    width: 460, height: 640, minWidth: 360, minHeight: 420,
    title: appName() + ' assistant',
    backgroundColor: themeChrome().bg,
    autoHideMenuBar: true,
    icon: windowIcon(),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  assistantWin.setMenu(null);
  try { const ch = themeChrome(); nativeDrag.titleBar(assistantWin.getNativeWindowHandle(), themeIsDark(), ch.bg, ch.fg); } catch { /* older Windows */ }
  assistantWin.loadFile(path.join(__dirname, 'renderer', 'assistant.html'));
  assistantWin.on('closed', () => { assistantWin = null; });
}

// The settings window's title bar follows WALL-E's theme (White = light bar, Dark = dark bar).
function colorSettingsBar() {
  if (!settingsWin || settingsWin.isDestroyed()) return;
  const ch = themeChrome();
  try { nativeDrag.titleBar(settingsWin.getNativeWindowHandle(), themeIsDark(), ch.bg, ch.fg); } catch { /* older Windows: default bar */ }
  settingsWin.setBackgroundColor(ch.bg);
}
function broadcast(channel, data) {
  for (const w of [island, settingsWin, assistantWin]) {
    if (w && !w.isDestroyed()) w.webContents.send(channel, data);
  }
}
function toIsland(channel, data) {
  if (island && !island.isDestroyed()) island.webContents.send(channel, data);
}

// ---------------------------------------------------------------- in-game item overlay
// A small see-through window over the game (borderless or windowed mode) with the next item to
// buy and the rest of your build. Clicks go through it.
let overlay = null;
let overlayData = null;
let gameWin = null;              // the League game window (from the helper), or 'min' while minimized
let tabDown = false;             // Tab held in game (the overlay can show only then)
let overlayWhy = '';
function overlayLog(why) { if (why !== overlayWhy) { overlayWhy = why; helperLog('overlay: ' + why); } }
const OVERLAY_W = 300, OVERLAY_H = 200;
function overlayBounds() {
  // On top of the game window when we know where it is (any monitor, windowed or borderless),
  // else the main screen.
  const b = gameWin && gameWin !== 'min' && gameWin.width > 200 ? gameWin : screen.getPrimaryDisplay().bounds;
  const s = b.height / 1080;
  const place = (settings.overlay && settings.overlay.place) || 'minimap';
  const c = settings.overlay && settings.overlay.custom;   // dragged by you: a spot relative to the game window/screen
  if (place === 'custom' && c) {
    // exactly where you dropped it; only when the game window has changed size or place, scale with it
    if (c.x != null && c.bw === b.width && c.bh === b.height && c.bx === b.x && c.by === b.y) return { x: c.x, y: c.y, width: OVERLAY_W, height: OVERLAY_H };
    return { x: Math.round(b.x + c.fx * b.width), y: Math.round(b.y + c.fy * b.height), width: OVERLAY_W, height: OVERLAY_H };
  }
  if (place === 'top') return { x: b.x + b.width - OVERLAY_W - 16, y: b.y + Math.round(90 * s), width: OVERLAY_W, height: OVERLAY_H };
  if (place === 'left') return { x: b.x + 16, y: b.y + Math.round(b.height * 0.42), width: OVERLAY_W, height: OVERLAY_H };
  // just above the minimap (bottom right; the default HUD minimap is about 290 px tall at 1080p)
  return { x: b.x + b.width - OVERLAY_W - 12, y: b.y + b.height - Math.round(300 * s) - OVERLAY_H, width: OVERLAY_W, height: OVERLAY_H };
}
function updateOverlay(d) {
  if (d) overlayData = d;
  const L = overlayData;
  const b = L && L.game && L.game.build;
  const why = !(settings.overlay && settings.overlay.show !== false) ? 'off in settings'
    : !L || L.phase !== 'InProgress' ? `not in game (${(L && L.phase) || 'no client'})`
    : !(L.game) ? 'in game, waiting for the game data (port 2999)'
    : !b ? 'in game, champion not found in the game data'
    : b.unsupported ? `in game, no build for this mode (${b.gm || '?'}, map ${b.mapNo || '?'}${b.champ ? '' : ', champion not found'})`
    : b.loading ? 'in game, loading the OP.GG build'
    : b.failed ? 'in game, OP.GG has no build for this champion'
    : gameWin === 'min' ? 'game minimized' : '';
  const waitTab = !why && settings.overlay.onTab !== false && !tabDown && !overlayDrag;
  if (waitTab) { if (overlay && !overlay.isDestroyed() && overlay.isVisible()) overlay.hide(); return; }   // shows while you hold Tab
  if (why) { overlayLog('hidden: ' + why); if (overlay && !overlay.isDestroyed() && overlay.isVisible()) overlay.hide(); return; }
  const bb = overlayBounds();
  overlayLog(`shown at ${bb.x},${bb.y} (${gameWin && gameWin !== 'min' ? `game window ${gameWin.width}x${gameWin.height} at ${gameWin.x},${gameWin.y}` : 'main screen, game window not found'})`);
  if (!overlay || overlay.isDestroyed()) {
    overlay = new BrowserWindow({
      ...overlayBounds(), frame: false, transparent: true, backgroundColor: '#00000000', resizable: false, movable: false,
      minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true, focusable: false, hasShadow: false,
      alwaysOnTop: true, show: false,
      webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, spellcheck: false },
    });
    overlay.setAlwaysOnTop(true, 'screen-saver');
    overlay.setIgnoreMouseEvents(true, { forward: true });   // clicks go to the game, but we still see the pointer over the grip
    overlay.setMenu(null);
    overlay.loadFile(path.join(__dirname, 'renderer', 'overlay.html'));
    overlay.setOpacity(Math.min(1, Math.max(0.2, (settings.overlay && settings.overlay.opacity) || 1)));
    overlay.webContents.on('did-finish-load', () => { overlay.webContents.send('overlay', overlayPayload()); overlay.showInactive(); keepOverlayOnTop(); });
    return;
  }
  if (!overlayDrag) overlay.setBounds(overlayBounds());   // not while you drag it
  overlay.setOpacity(Math.min(1, Math.max(0.2, (settings.overlay && settings.overlay.opacity) || 1)));
  overlay.webContents.send('overlay', overlayPayload());
  if (!overlay.isVisible()) overlay.showInactive();
  keepOverlayOnTop();
}
// Dragging: the grip in the overlay takes the mouse while you hover it; dragging moves the window
// with the pointer and the spot is saved relative to the game window.
let overlayDrag = null;
ipcMain.on('overlay-mouse', (_e, over) => { if (overlay && !overlay.isDestroyed() && !overlayDrag && !tabDown) overlay.setIgnoreMouseEvents(!over, { forward: true }); });
ipcMain.on('overlay-drag', (_e, on) => {
  if (!overlay || overlay.isDestroyed()) return;
  if (on) {
    const p = screen.getCursorScreenPoint(), b = overlay.getBounds();
    overlayDrag = { dx: p.x - b.x, dy: p.y - b.y, timer: setInterval(() => {
      const q = screen.getCursorScreenPoint();
      overlay.setBounds({ x: q.x - overlayDrag.dx, y: q.y - overlayDrag.dy, width: OVERLAY_W, height: OVERLAY_H });
    }, 16) };
  } else if (overlayDrag) {
    clearInterval(overlayDrag.timer); overlayDrag = null;
    const b = overlay.getBounds();
    const base = gameWin && gameWin !== 'min' && gameWin.width > 200 ? gameWin : screen.getPrimaryDisplay().bounds;
    applySettings({ overlay: { ...(settings.overlay || {}), place: 'custom', custom: { x: b.x, y: b.y, bx: base.x, by: base.y, bw: base.width, bh: base.height, fx: (b.x - base.x) / base.width, fy: (b.y - base.y) / base.height } } });
    overlay.setIgnoreMouseEvents(!tabDown, { forward: true });
  }
});

// League's game window puts itself on top when it gets focus, covering the overlay: while the
// overlay is up, put it back on top every second (without taking focus from the game).
let overlayTopTimer = null;
function keepOverlayOnTop() {
  if (overlayTopTimer) return;
  overlayTopTimer = setInterval(() => {
    if (!overlay || overlay.isDestroyed() || !overlay.isVisible()) { clearInterval(overlayTopTimer); overlayTopTimer = null; return; }
    overlay.setAlwaysOnTop(true, 'screen-saver', 1);
    overlay.moveTop();
  }, 1000);
}
function overlayPayload() {
  const b = overlayData && overlayData.game && overlayData.game.build;
  if (!b || !league) return null;
  const pics = {};
  for (const id of [...b.boots, ...b.core, ...b.later, ...(b.situational || []).map(x => x.id), ...((b.plan && b.plan.items) || [])]) { const v = league.icons.get('item:' + id); if (v) pics['item:' + id] = v; }
  if (b.champ && b.champ.key && league.icons.get(b.champ.key)) pics[b.champ.key] = league.icons.get(b.champ.key);
  for (const k of (b.situational || []).flatMap(x => x.vs || [])) { const v = league.icons.get(k); if (v) pics['champ:' + k] = v; }
  return { build: b, pics, theme: settings.theme, place: (settings.overlay && settings.overlay.place) || 'minimap' };
}

// ---------------------------------------------------------------- tray
// White Matte is EVE, Dark Matte is WALL-E.
function appName() { return 'Notch'; }
function themeIsDark() { return !settings || settings.theme !== 'white'; }
// The page background / text for the current theme (for native window chrome).
function themeChrome() { return themeIsDark() ? { bg: '#111111', fg: '#ECECEC' } : { bg: '#F7F8FA', fg: '#1E2129' }; }

// Your own icon, read from the data folder in this order of preference.
const ICON_NAMES = ['icon.png', 'icon.ico', 'icon.jpg', 'icon.jpeg', 'icon.webp'];
function trayImage() {
  // Your own icon, if you drop one in: <userData>\icon.png (or icon.ico). Falls back to the built-in.
  try {
    for (const name of ICON_NAMES) {
      const p = path.join(app.getPath('userData'), name);
      if (fs.existsSync(p)) { const img = nativeImage.createFromPath(p); if (!img.isEmpty()) return img; }
    }
  } catch { /* fall back */ }
  return nativeImage.createFromPath(path.join(__dirname, 'assets', 'tray.png'));
}

const TILE_NAMES = {
  league: 'League of Legends', music: 'Music', weather: 'Weather', messages: 'Messages',
  controls: 'Quick controls', calendar: 'Next event', timer: 'Focus timer', shelf: 'Shelf', todo: 'To Do',
};

function buildTrayMenu() {
  if (!tray) return;
  tray.setToolTip(appName());
  const menu = Menu.buildFromTemplate([
    { label: `${appName()} ${app.getVersion()}`, enabled: false },
    { type: 'separator' },
    {
      label: 'Tiles', submenu: settings.tiles.map(t => ({
        label: TILE_NAMES[t.id], type: 'checkbox', checked: t.show,
        click: () => applySettings({ tiles: settings.tiles.map(x => x.id === t.id ? { ...x, show: !x.show } : x) }),
      })),
    },
    ...(state.outputs.length ? [{
      label: 'Sound output', submenu: state.outputs.map(d => ({
        label: d.name || 'Unknown device', type: 'radio', checked: !!d.default,
        click: () => sendHelper({ c: 'setoutput', id: d.id }),
      })),
    }] : []),
    {
      label: 'Screen', submenu: [
        { label: 'Second screen', type: 'radio', checked: (settings.display || 'secondary') === 'secondary', click: () => applySettings({ display: 'secondary' }) },
        { label: 'Main screen', type: 'radio', checked: settings.display === 'primary', click: () => applySettings({ display: 'primary' }) },
        { label: 'Screen with the mouse', type: 'radio', checked: settings.display === 'mouse', click: () => applySettings({ display: 'mouse' }) },
        { type: 'separator' },
        ...listDisplays().map(d => ({
          label: d.name, type: 'radio', checked: String(settings.display) === d.id,
          click: () => applySettings({ display: d.id }),
        })),
        { type: 'separator' },
        { label: 'Identify screens', click: identifyScreens },
      ],
    },
    {
      label: 'Theme', submenu: [
        { label: 'Light', type: 'radio', checked: settings.theme === 'white', click: () => applySettings({ theme: 'white' }) },
        { label: 'Dark', type: 'radio', checked: settings.theme !== 'white', click: () => applySettings({ theme: 'dark' }) },
      ],
    },
    { label: `Weather city: ${settings.city || '—'}…`, click: openSettings },
    { label: 'Launch at login', type: 'checkbox', checked: !!settings.launchAtLogin, click: () => applySettings({ launchAtLogin: !settings.launchAtLogin }) },
    { type: 'separator' },
    updateMenuItem(),
    { label: 'Assistant…', click: openAssistant },
    { label: 'Settings…', click: openSettings },
    { label: 'Quit', click: () => app.quit() },
  ]);
  tray.setContextMenu(menu);
}

function createTray() {
  tray = new Tray(trayImage());
  tray.setToolTip(appName());
  tray.on('click', openSettings);
  buildTrayMenu();
  watchCustomIcon();
}

// Pick up your own icon.png / icon.ico the moment you drop it in the data folder (no restart).
function customIconDataUrl() {
  // your own icon from the data folder, or the built-in Notch icon as a fallback.
  try {
    for (const name of ICON_NAMES) {
      const p = path.join(app.getPath('userData'), name);
      if (fs.existsSync(p)) { const img = nativeImage.createFromPath(p); if (!img.isEmpty()) return { url: img.toDataURL(), custom: true }; }
    }
  } catch { /* none */ }
  try { const img = trayImage(); if (!img.isEmpty()) return { url: img.toDataURL(), custom: false }; } catch { /* ignore */ }
  return { url: '', custom: false };
}
// A crisp small icon for window chrome: resize the supplied image to the sizes Windows actually
// shows (16/24/32/48) with high-quality scaling, instead of letting it downscale a big image live.
function windowIcon() {
  const base = trayImage();
  try {
    if (base.isEmpty()) return base;
    const img = nativeImage.createEmpty();
    for (const [size, sf] of [[16, 1], [24, 1.5], [32, 2], [48, 3]]) {
      const r = base.resize({ width: size, height: size, quality: 'best' });
      img.addRepresentation({ scaleFactor: sf, width: size, height: size, buffer: r.toPNG() });
    }
    return img.isEmpty() ? base : img;
  } catch { return base; }
}
function refreshIcon() {
  try { if (tray && !tray.isDestroyed()) tray.setImage(trayImage()); } catch { /* ignore */ }
  try { if (settingsWin && !settingsWin.isDestroyed()) settingsWin.setIcon(windowIcon()); } catch { /* ignore */ }
  broadcast('app-icon', customIconDataUrl());
}
function watchCustomIcon() {
  try {
    let t = null;
    fs.watch(app.getPath('userData'), (_e, name) => {
      if (name && /^icon\.(png|ico)$/i.test(name)) { clearTimeout(t); t = setTimeout(refreshIcon, 300); }
    });
  } catch { /* watching not available: the icon still loads at startup */ }
}

// ---------------------------------------------------------------- Windows helper (PowerShell)
let helper = null;
let helperBuf = '';
let helperRestarts = 0;
let league = null;
const state = { league: null, media: null, radios: {}, volume: null, brightness: null, dark: null, outputs: [] };

function helperPath() {
  // Not inside asar (packaged with asar disabled), so PowerShell can read it.
  return path.join(__dirname, 'helper', 'helper.ps1');
}

function startHelper() {
  if (process.platform !== 'win32') return;
  helper = spawn('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden',
    '-File', helperPath(),
  ], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });

  helper.stdout.setEncoding('utf8');
  helper.stdout.on('data', chunk => {
    helperBuf += chunk;
    let i;
    while ((i = helperBuf.indexOf('\n')) >= 0) {
      const line = helperBuf.slice(0, i).trim();
      helperBuf = helperBuf.slice(i + 1);
      if (line) { try { onHelperMessage(JSON.parse(line)); } catch { /* ignore partial */ } }
    }
  });
  helper.stderr.on('data', d => console.error('[helper]', String(d).trim()));
  helper.on('exit', code => {
    helper = null;
    if (quitting) return;
    if (helperRestarts++ < 5) setTimeout(startHelper, 2000 * helperRestarts);
  });
  sendHelper({ c: 'mode', open: islandOpen });
  sendTaskbar();
}
// See-through taskbar: through TranslucentTB (taskbar.js); applied when the choice or theme changes.
let lastTaskbar = '';
function sendTaskbar() {
  const mode = settings.taskbar || 'off', dark = themeIsDark();
  const key = mode + '|' + dark;
  if (key === lastTaskbar) return;
  lastTaskbar = key;
  taskbar.apply(mode, dark, helperLog, st => { taskbarState = st; broadcast('taskbar-state', st); })
    .then(r => { taskbarState = r; broadcast('taskbar-state', r); });
}
let taskbarState = { installed: taskbar.installed() };

function sendHelper(cmd) {
  if (helper && helper.stdin.writable) helper.stdin.write(JSON.stringify(cmd) + '\n');
}

let lastTrackKey = '';
let appsBaselineDone = false;

async function onHelperMessage(m) {
  switch (m.t) {
    case 'media': {
      state.media = m.data;
      toIsland('media', m.data);
      const key = m.data ? `${m.data.artist}|${m.data.title}` : '';
      // lyrics are no longer shown, so they aren't looked up either
      if (key && key !== lastTrackKey) lastTrackKey = key;
      break;
    }
    case 'art': {
      const a = m.data || {};
      if (a.src) { toIsland('art', a); break; }
      // The player gave no cover: look it up online by artist and title.
      const want = a.key;
      const media = state.media;
      const src = media && `${media.artist}|${media.title}` === want ? await lookupCover(media) : null;
      if (`${state.media?.artist}|${state.media?.title}` === want) toIsland('art', { key: want, src });
      break;
    }
    case 'radios': state.radios = m.data; toIsland('radios', m.data); break;
    case 'volume': state.volume = m.data; toIsland('volume', m.data); break;
    case 'brightness': state.brightness = m.data; toIsland('brightness', m.data); break;
    case 'dark': state.dark = m.data; toIsland('dark', m.data); break;
    case 'outputs':
      state.outputs = (m.data && m.data.devices) || [];
      state.appout = { app: (m.data && m.data.app) || '', out: (m.data && m.data.appOut) || '', ok: !(m.data && m.data.appOk === false), err: (m.data && m.data.appErr) || '' };
      toIsland('outputs', state.outputs); toIsland('appout', state.appout); buildTrayMenu();
      break;
    case 'apps': {
      if (!appsBaselineDone) { appsBaselineDone = true; break; }  // no peeks for apps already open
      if (!settings.peeks.apps) break;
      for (const a of (m.data.opened || []).slice(0, 2)) peekApp(a, 'opened');
      for (const a of (m.data.closed || []).slice(0, 2)) peekApp(a, 'closed');
      break;
    }
    case 'mousedown': {
      // a click outside WALL-E (the island window) while it's open: tell it, it decides to close
      if (!island || island.isDestroyed()) break;
      const c = screen.getCursorScreenPoint(), b = island.getBounds();
      const inside = c.x >= b.x && c.x < b.x + b.width && c.y >= b.y && c.y < b.y + b.height;
      if (!inside) toIsland('outside-click', true);
      break;
    }
    case 'tab':
      tabDown = !!m.data;
      updateOverlay();
      // While you hold Tab the overlay takes the mouse, so you can grab and drag it (over the game the
      // pointer-over check isn't reliable); otherwise clicks go through to the game.
      if (overlay && !overlay.isDestroyed() && !overlayDrag) overlay.setIgnoreMouseEvents(!tabDown, { forward: true });
      break;
    case 'lolwin': {
      const g = m.data || {};
      if (g.none) gameWin = g.minimized ? 'min' : null;
      else {
        let r = { x: g.x, y: g.y, width: g.w, height: g.h };
        try { if (process.platform === 'win32') r = screen.screenToDipRect(null, r); } catch { /* keep physical */ }
        gameWin = r;
      }
      updateOverlay();
      break;
    }
    case 'lcu': league && league.setClient(m.data && m.data.port ? { port: m.data.port, token: m.data.token } : null); break;
    case 'log': helperLog(m.data); break;
    case 'thumb': {
      const x = shelf.find(y => y.id === (m.data && m.data.id));
      if (x && m.data.src) { x.thumb = m.data.src; toIsland('shelf', shelf); }
      break;
    }
    case 'dragdone': {
      const d = m.data || {};
      // dropped somewhere: the shelf lets go of it (like Dropshelf); cancelled: it comes back
      if (d.dropped && shelfDragIds) { shelf = shelf.filter(x => !shelfDragIds.includes(x.id)); saveShelf(); sendShelf(); }
      shelfDragIds = null; toIsland('shelfdrag', null);
      helperLog(`shelf drag: ${d.result} in ${d.ms}ms`);
      // ended at once without dropping: Windows' own drag doesn't work on this PC, use WALL-E's drag from now on
      if (!d.dropped && d.ms < 400) { nativeDragFails++; if (nativeDragFails >= 1) helperLog('shelf drag: switching to the built-in drag'); }
      else nativeDragFails = 0;
      break;
    }
  }
}

async function peekApp(a, verb) {
  let icon = null;
  try {
    if (a.path) icon = (await app.getFileIcon(a.path, { size: 'normal' })).toDataURL();
  } catch { /* no icon */ }
  toIsland('peek', { kind: 'app', title: a.name, sub: verb === 'opened' ? 'Opened' : 'Closed', icon });
}

// ---------------------------------------------------------------- HTTP helper
async function getJSON(url, timeoutMs = 10000) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(url, { signal: ctl.signal, headers: { 'User-Agent': 'WALL-E/1.0 (personal desktop app)' } });
    if (r.status === 404) return null;
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return await r.json();
  } finally { clearTimeout(t); }
}

// ---------------------------------------------------------------- weather (Open-Meteo, no key)
let weatherTimer = null;
let geoCache = { city: null, loc: null };

async function refreshWeather(force) {
  clearTimeout(weatherTimer);
  weatherTimer = setTimeout(() => refreshWeather(), 15 * 60 * 1000);
  const city = (settings.city || '').trim();
  if (!city) { toIsland('weather', { error: 'Set a city in Settings' }); return; }
  try {
    if (force || geoCache.city !== city) {
      const g = await getJSON(`https://geocoding-api.open-meteo.com/v1/search?count=1&language=en&format=json&name=${encodeURIComponent(city)}`);
      const r = g && g.results && g.results[0];
      if (!r) { toIsland('weather', { error: `City not found: ${city}` }); return; }
      geoCache = { city, loc: { lat: r.latitude, lon: r.longitude, name: r.name } };
    }
    const { lat, lon, name } = geoCache.loc;
    const w = await getJSON(`https://api.open-meteo.com/v1/forecast?latitude=${lat}&longitude=${lon}` +
      `&current=temperature_2m,weather_code,is_day&daily=temperature_2m_max,temperature_2m_min&timezone=auto&forecast_days=1`);
    toIsland('weather', {
      city: name,
      temp: Math.round(w.current.temperature_2m),
      code: w.current.weather_code,
      isDay: !!w.current.is_day,
      hi: Math.round(w.daily.temperature_2m_max[0]),
      lo: Math.round(w.daily.temperature_2m_min[0]),
    });
  } catch (e) {
    toIsland('weather', { error: 'Weather unavailable' });
    clearTimeout(weatherTimer);
    weatherTimer = setTimeout(() => refreshWeather(), 2 * 60 * 1000);
  }
}

// ---------------------------------------------------------------- helper log (for troubleshooting)
function helperLog(msg) {
  try {
    const f = path.join(app.getPath('userData'), 'helper.log');
    try { if (fs.statSync(f).size > 256 * 1024) fs.renameSync(f, f + '.old'); } catch { /* no log yet */ }
    fs.appendFileSync(f, `${new Date().toISOString()} ${msg}\n`);
  } catch { /* never let logging break the app */ }
}

// ---------------------------------------------------------------- album covers (fallback when the player has none)
// Uses the iTunes Search API (free, no key, no account). Cached on disk, including "not found".
function coverCacheDir() {
  const d = path.join(app.getPath('userData'), 'covers');
  fs.mkdirSync(d, { recursive: true });
  return d;
}
const norm = s => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/\(.*?\)|\[.*?\]/g, ' ').replace(/\s+-\s+.*$/, '').replace(/[^a-z0-9 ]/g, ' ').replace(/\s+/g, ' ').trim();

async function lookupCover(m) {
  if (!m || !m.title) return null;
  const key = crypto.createHash('sha1').update(`${m.artist}|${m.title}`.toLowerCase()).digest('hex');
  const dir = coverCacheDir();
  const img = path.join(dir, key + '.jpg');
  const miss = path.join(dir, key + '.none');
  try { return 'data:image/jpeg;base64,' + fs.readFileSync(img).toString('base64'); } catch { /* not cached */ }
  try { if (Date.now() - fs.statSync(miss).mtimeMs < 7 * 864e5) return null; } catch { /* not marked missing */ }
  try {
    // Players sometimes put "Artist - Title" in the title, or the album artist in the artist field.
    const artist = String(m.artist || '').split(/,|&| feat\.? | ft\.? /i)[0].trim();
    const term = `${artist} ${String(m.title).replace(/\(.*?\)|\[.*?\]/g, '')}`.trim();
    const r = await getJSON('https://itunes.apple.com/search?' + new URLSearchParams({ term, media: 'music', entity: 'song', limit: '10' }));
    const results = (r && r.results) || [];
    const t = norm(m.title), a = norm(artist);
    const pick = results.find(x => norm(x.trackName) === t && (!a || norm(x.artistName).includes(a) || a.includes(norm(x.artistName))))
      || results.find(x => norm(x.trackName).startsWith(t) && (!a || norm(x.artistName).includes(a)))
      || results.find(x => a && norm(x.artistName).includes(a) && m.album && norm(x.collectionName) === norm(m.album));
    if (!pick || !pick.artworkUrl100) { fs.writeFileSync(miss, ''); return null; }
    const url = pick.artworkUrl100.replace(/\/\d+x\d+bb\./, '/600x600bb.');
    const res = await fetch(url, { headers: { 'User-Agent': 'WALL-E/1.0' } });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const buf = Buffer.from(await res.arrayBuffer());
    fs.writeFileSync(img, buf);
    return 'data:image/jpeg;base64,' + buf.toString('base64');
  } catch (e) {
    helperLog('cover lookup: ' + e.message);
    return null;
  }
}

// ---------------------------------------------------------------- lyrics (LRCLIB, no key, cached)
function lyricsCacheDir() {
  const d = path.join(app.getPath('userData'), 'lyrics');
  fs.mkdirSync(d, { recursive: true });
  return d;
}

function parseLrc(text) {
  const out = [];
  for (const line of String(text || '').split(/\r?\n/)) {
    const tags = [...line.matchAll(/\[(\d+):(\d+(?:\.\d+)?)\]/g)];
    if (!tags.length) continue;
    const words = line.replace(/\[[^\]]*\]/g, '').trim();
    for (const t of tags) out.push({ t: (parseInt(t[1], 10) * 60 + parseFloat(t[2])) * 1000, l: words });
  }
  return out.sort((a, b) => a.t - b.t);
}

async function getLyrics(m) {
  if (!m || !m.title) return [];
  const key = crypto.createHash('sha1').update(`${m.artist}|${m.title}`.toLowerCase()).digest('hex');
  const file = path.join(lyricsCacheDir(), key + '.json');
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* not cached */ }
  let lines = [];
  try {
    const q = new URLSearchParams({ track_name: m.title, artist_name: m.artist || '' });
    if (m.album) q.set('album_name', m.album);
    if (m.durMs > 0) q.set('duration', String(Math.round(m.durMs / 1000)));
    let r = await getJSON('https://lrclib.net/api/get?' + q.toString());
    if (!r || !r.syncedLyrics) {
      const s = await getJSON('https://lrclib.net/api/search?' + new URLSearchParams({ track_name: m.title, artist_name: m.artist || '' }));
      r = Array.isArray(s) ? s.find(x => x.syncedLyrics) : null;
    }
    lines = r && r.syncedLyrics ? parseLrc(r.syncedLyrics) : [];
    fs.writeFileSync(file, JSON.stringify(lines));   // also caches "no lyrics"
  } catch { /* offline: try again next time */ }
  return lines;
}

// ---------------------------------------------------------------- messages (Windows notification database, read-only, local)
let messagesTimer = null;

function appLabel(primaryId) {
  const id = String(primaryId || '');
  const known = [
    [/whatsapp/i, 'WhatsApp'], [/telegram/i, 'Telegram'], [/signal/i, 'Signal'], [/teams/i, 'Teams'],
    [/discord/i, 'Discord'], [/messenger/i, 'Messenger'], [/slack/i, 'Slack'], [/instagram/i, 'Instagram'],
    [/yourphone|phonelink/i, 'Phone Link'], [/outlook|olk/i, 'Outlook'], [/windowscommunicationsapps|mail/i, 'Mail'],
  ];
  for (const [re, n] of known) if (re.test(id)) return n;
  const base = id.split('!')[0].split('\\').pop().split('_')[0].split('.').pop();
  return base || 'App';
}

function decodeXml(s) {
  return s.replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&').trim();
}

function filetimeToMs(ft) {
  // FILETIME: 100-ns ticks since 1601-01-01
  const n = typeof ft === 'bigint' ? ft : BigInt(ft);
  return Number(n / 10000n - 11644473600000n);
}

function readNotifications() {
  if (process.platform !== 'win32') return { error: 'Windows only' };
  const src = path.join(process.env.LOCALAPPDATA || '', 'Microsoft', 'Windows', 'Notifications', 'wpndatabase.db');
  if (!fs.existsSync(src)) return { error: 'No notification database found' };
  // Copy the database (and its WAL) so we never lock the one Windows is using.
  const tmp = path.join(os.tmpdir(), 'fjbc-notch-wpn');
  fs.mkdirSync(tmp, { recursive: true });
  const dst = path.join(tmp, 'wpn.db');
  for (const ext of ['', '-wal', '-shm']) {
    try { fs.copyFileSync(src + ext, dst + ext); } catch { try { fs.rmSync(dst + ext, { force: true }); } catch {} }
  }
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(dst, { readOnly: false });   // needs write to replay the WAL copy
  try {
    db.exec('PRAGMA query_only = 1');
    const stmt = db.prepare(`
      SELECT n.Id AS id, n.Payload AS payload, n.ArrivalTime AS arrival, h.PrimaryId AS appId
      FROM Notification n JOIN NotificationHandler h ON h.RecordId = n.HandlerId
      WHERE n.Type = 'toast'
      ORDER BY n.ArrivalTime DESC LIMIT 300`);
    stmt.setReadBigInts(true);   // FILETIME values are larger than 2^53
    const rows = stmt.all();
    return { rows };
  } finally { db.close(); }
}

function refreshMessages() {
  clearTimeout(messagesTimer);
  messagesTimer = setTimeout(refreshMessages, islandOpen ? 15000 : 60000);
  const tile = settings.tiles.find(t => t.id === 'messages');
  if (!tile || !tile.show) return;
  try {
    const res = readNotifications();
    if (res.error) { toIsland('messages', { error: res.error }); return; }
    const allowed = settings.messageApps.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
    const convos = new Map();
    for (const r of res.rows) {
      const appName = appLabel(r.appId);
      if (!settings.messageAllApps && !allowed.some(a => appName.toLowerCase().includes(a) || String(r.appId).toLowerCase().includes(a.replace(/\s/g, '')))) continue;
      const xml = Buffer.isBuffer(r.payload) || ArrayBuffer.isView(r.payload) ? Buffer.from(r.payload).toString('utf8') : String(r.payload || '');
      const texts = [...xml.matchAll(/<text[^>]*>([\s\S]*?)<\/text>/gi)].map(x => decodeXml(x[1])).filter(Boolean);
      if (!texts.length) continue;
      const name = texts[0];
      const line = texts.slice(1).join(' · ') || '';
      const k = appName + '|' + name;
      const at = filetimeToMs(r.arrival);
      const c = convos.get(k);
      if (c) c.count++;
      else convos.set(k, { app: appName, name, line, at, count: 1 });
    }
    toIsland('messages', { items: [...convos.values()].sort((a, b) => b.at - a.at).slice(0, 6) });
  } catch (e) {
    toIsland('messages', { error: 'Could not read notifications' });
    console.error('messages', e);
  }
}

// ---------------------------------------------------------------- calendar (ICS link, optional)
let calTimer = null;

function icsDate(v) {
  // 20261017T090000Z | 20261017T090000 | 20261017
  const m = String(v).match(/(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})(Z)?)?/);
  if (!m) return null;
  const [, y, mo, d, h = '00', mi = '00', s = '00', z] = m;
  if (z) return Date.UTC(+y, +mo - 1, +d, +h, +mi, +s);
  return new Date(+y, +mo - 1, +d, +h, +mi, +s).getTime();
}

function parseIcs(text) {
  const unfolded = String(text).replace(/\r?\n[ \t]/g, '');
  const events = [];
  for (const block of unfolded.split('BEGIN:VEVENT').slice(1)) {
    const body = block.split('END:VEVENT')[0];
    const get = k => { const m = body.match(new RegExp('^' + k + '(?:;[^:\\n]*)?:(.*)$', 'm')); return m ? m[1].trim() : null; };
    const start = icsDate(get('DTSTART'));
    if (!start) continue;
    const allDay = /DTSTART;VALUE=DATE:/.test(body);
    const rrule = get('RRULE');
    let ev = { title: (get('SUMMARY') || 'Event').replace(/\\,/g, ',').replace(/\\n/g, ' '), start, allDay, location: (get('LOCATION') || '').replace(/\\,/g, ',') };
    // Simple weekly/daily recurrences: move to the next occurrence.
    if (rrule) {
      const freq = (rrule.match(/FREQ=(\w+)/) || [])[1];
      const until = icsDate((rrule.match(/UNTIL=([^;]+)/) || [])[1] || '');
      const step = freq === 'DAILY' ? 864e5 : freq === 'WEEKLY' ? 7 * 864e5 : 0;
      if (step) {
        const now = Date.now();
        let t = start;
        if (t < now) t += Math.ceil((now - t) / step) * step;
        if (!until || t <= until) ev.start = t;
      }
    }
    events.push(ev);
  }
  return events;
}

async function refreshCalendar() {
  clearTimeout(calTimer);
  calTimer = setTimeout(refreshCalendar, 10 * 60 * 1000);
  const url = (settings.calendarUrl || '').trim().replace(/^webcal:/i, 'https:');
  if (!url) { toIsland('calendar', { error: 'Add a calendar link in Settings' }); return; }
  try {
    const r = await fetch(url, { headers: { 'User-Agent': 'WALL-E/1.0' } });
    const txt = await r.text();
    const now = Date.now();
    const next = parseIcs(txt).filter(e => e.start >= now - 15 * 60000).sort((a, b) => a.start - b.start)[0];
    toIsland('calendar', next ? { event: next } : { empty: true });
  } catch { toIsland('calendar', { error: 'Calendar unavailable' }); }
}

// ---------------------------------------------------------------- auto-update (GitHub releases)
// Checks paramtric-design-3/Notch-setup releases at start, every 5 minutes, and after sleep or unlock.
// Downloads quietly, then installs by itself as soon as you've been idle for a minute with the notch closed
// (or straight away from the tray, or when the app quits).
const update = { state: 'idle', version: null, percent: 0, error: null, manual: false };
let autoUpdater = null;

function setUpdate(patch) {
  Object.assign(update, patch);
  buildTrayMenu();
  broadcast('update', { ...update, current: app.getVersion(), packaged: app.isPackaged });
}

function updateMenuItem() {
  switch (update.state) {
    case 'checking': return { label: 'Checking for updates…', enabled: false };
    case 'downloading': return { label: `Downloading update ${update.percent}%…`, enabled: false };
    case 'ready': return { label: `Restart to update to ${update.version}`, click: installUpdate };
    default: return { label: 'Check for updates', click: () => checkForUpdates(true), enabled: app.isPackaged };
  }
}

function setupUpdater() {
  if (!app.isPackaged) return;            // only the installed app updates itself
  ({ autoUpdater } = require('electron-updater'));
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.allowPrerelease = false;
  autoUpdater.logger = null;
  autoUpdater.on('checking-for-update', () => setUpdate({ state: 'checking', error: null }));
  autoUpdater.on('update-available', info => setUpdate({ state: 'downloading', version: info.version, percent: 0 }));
  autoUpdater.on('download-progress', p => {
    const pct = Math.round(p.percent || 0);
    if (pct !== update.percent) setUpdate({ percent: pct });
  });
  autoUpdater.on('update-not-available', () => {
    if (update.manual) toIsland('peek', { kind: 'update', title: `${appName()} is up to date`, sub: `Version ${app.getVersion()}` });
    setUpdate({ state: 'idle', manual: false });
  });
  autoUpdater.on('update-downloaded', info => {
    setUpdate({ state: 'ready', version: info.version, manual: false });
    toIsland('peek', { kind: 'update', title: `Update ${info.version} ready`, sub: 'Installing now, back in a few seconds', ms: 3000 });
    waitForIdleThenInstall();
  });
  autoUpdater.on('error', e => {
    if (update.manual) toIsland('peek', { kind: 'update', title: 'Could not check for updates', sub: 'Try again later' });
    setUpdate({ state: update.state === 'ready' ? 'ready' : 'idle', error: String(e && e.message || e).slice(0, 200), manual: false });
  });
  setTimeout(() => checkForUpdates(false), 15 * 1000);
  setInterval(() => checkForUpdates(false), UPDATE_EVERY_MS);
  // A PC that slept through a release checks as soon as it's back.
  const soon = () => setTimeout(() => checkForUpdates(false), 5000);
  powerMonitor.on('resume', soon);
  powerMonitor.on('unlock-screen', soon);
  // Locking the PC is a good moment to install a waiting update.
  powerMonitor.on('lock-screen', () => { if (update.state === 'ready') installUpdate(); });
}

function checkForUpdates(manual) {
  if (!autoUpdater || update.state === 'checking' || update.state === 'downloading') return;
  if (update.state === 'ready') { if (manual) installUpdate(); return; }
  update.manual = !!manual;
  autoUpdater.checkForUpdates().catch(() => { /* reported through 'error' */ });
}

const UPDATE_EVERY_MS = 5 * 60 * 1000;
let idleWatch = null;

function waitForIdleThenInstall() {
  clearInterval(idleWatch);
  idleWatch = setInterval(() => {
    if (update.state !== 'ready') { clearInterval(idleWatch); return; }
    // Install as soon as the notch is closed: the restart takes a few seconds and
    // waiting for an idle minute meant updates sat there while you worked.
    if (islandOpen || islandDrag) return;
    clearInterval(idleWatch);
    toIsland('peek', { kind: 'update', title: `Updating to ${update.version}`, sub: 'Back in a few seconds', ms: 2500 });
    setTimeout(installUpdate, 2500);
  }, 3 * 1000);
}

function installUpdate() {
  if (!autoUpdater || update.state !== 'ready') return;
  quitting = true;
  setImmediate(() => autoUpdater.quitAndInstall(true, true));   // silent install, start again afterwards
}

// ---------------------------------------------------------------- IPC
ipcMain.on('island-size', (_e, size) => {
  if (!island || island.isDestroyed() || !size) return;
  const w = Math.max(60, Math.min(2000, Math.round(size.w / 2) * 2));   // even width keeps it centred on the pixel
  const h = Math.max(20, Math.min(1000, Math.round(size.h)));
  if (islandDrag) {   // grow now, shrink after landing: a resize in mid-air makes the pill blink
    islandDrag.size = { w, h };
    winSize = { w: Math.max(w, winSize.w), h: Math.max(h, winSize.h) };
    return;
  }
  if (w === winSize.w && h === winSize.h) return;
  winSize = { w, h };
  const d = screen.getAllDisplays().find(x => x.id === placedOn) || targetDisplay();
  island.setBounds(islandBounds(d));
});
ipcMain.on('island-open', (_e, open) => {
  islandOpen = !!open;
  sendHelper({ c: 'mode', open: islandOpen });
  if (islandOpen) refreshMessages();
});
ipcMain.on('helper', (_e, cmd) => sendHelper(cmd));
ipcMain.on('open-settings', () => openSettings());
ipcMain.on('open-url', (_e, url) => { if (/^https?:\/\//.test(url)) shell.openExternal(url); });
ipcMain.handle('get-settings', () => settings);
ipcMain.handle('set-settings', (_e, next) => { applySettings(next, { fromSettingsWindow: true }); return settings; });
ipcMain.handle('copy-text', (_e, t) => { clipboard.writeText(String(t)); return true; });
ipcMain.handle('initial-state', () => ({ settings, state: { ...state, shelf } }));

// ---------------------------------------------------------------- shelf
// Drop files or folders on WALL-E to hold them for a while, then drag them out to another folder
// or app. Only the paths are kept (nothing is copied); the list survives restarts.
let shelf = [];
const shelfFile = () => path.join(app.getPath('userData'), 'shelf.json');
function saveShelf() { try { fs.writeFileSync(shelfFile(), JSON.stringify(shelf.map(({ icon, thumb, ...x }) => x))); } catch { /* ignore */ } }
function sendShelf() { toIsland('shelf', shelf); askThumbs(); }
// Explorer's own thumbnails (folder previews, photos), made by the helper
function askThumbs() {
  if (process.platform !== 'win32') return;
  for (const x of shelf) if (x.thumb === undefined) { x.thumb = null; sendHelper({ c: 'thumb', id: x.id, path: x.path }); }
}
let shelfDragIds = null;
async function shelfIcon(p) { try { return (await app.getFileIcon(p, { size: 'normal' })).toDataURL(); } catch { return ''; } }
async function loadShelf() {
  try {
    const list = JSON.parse(fs.readFileSync(shelfFile(), 'utf8'));
    shelf = [];
    for (const x of list) if (x && x.path && fs.existsSync(x.path)) shelf.push({ ...x, icon: x.dir ? '' : await shelfIcon(x.path) });
  } catch { shelf = []; }
  sendShelf();
}
ipcMain.handle('shelf-add', async (_e, paths) => {
  for (const p of (Array.isArray(paths) ? paths : []).slice(0, 50)) {
    if (typeof p !== 'string' || !p || shelf.some(x => x.path === p)) continue;
    let st; try { st = fs.statSync(p); } catch { continue; }
    // folders get WALL-E's own folder picture (Windows hands out a drive icon for them here)
    shelf.push({ id: crypto.randomUUID(), path: p, name: path.basename(p) || p, dir: st.isDirectory(), size: st.isDirectory() ? 0 : st.size, icon: st.isDirectory() ? '' : await shelfIcon(p) });
  }
  saveShelf(); sendShelf();
  return shelf;
});
ipcMain.handle('shelf-remove', (_e, id) => { shelf = shelf.filter(x => x.id !== id); saveShelf(); sendShelf(); return shelf; });
ipcMain.handle('shelf-clear', () => { shelf = []; saveShelf(); sendShelf(); return shelf; });
// Only things on the shelf, or inside a folder on the shelf, can be listed or dragged out.
function onShelf(p) {
  if (typeof p !== 'string' || !p) return false;
  const r = path.resolve(p);
  return shelf.some(x => { const rel = path.relative(x.path, r); return rel === '' || (x.dir && rel && !rel.startsWith('..') && !path.isAbsolute(rel)); });
}
// What's inside a folder on the shelf (folders first), for the tree view.
ipcMain.handle('shelf-list', (_e, dir) => {
  if (!onShelf(dir)) return [];
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter(d => !d.name.startsWith('$') && d.name !== 'desktop.ini' && d.name !== 'Thumbs.db')
      .map(d => {
        const p = path.join(dir, d.name);
        let size = 0, isDir = d.isDirectory();
        if (!isDir) { try { size = fs.statSync(p).size; } catch { /* locked */ } }
        return { path: p, name: d.name, dir: isDir, size };
      })
      .sort((a, b) => (b.dir - a.dir) || a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }))
      .slice(0, 300);
  } catch { return []; }
});
// Dragging out: Windows takes over from here (Explorer copies, or moves on the same drive / with Shift).
let nativeDragFails = 0;

ipcMain.on('shelf-drag', (e, req) => {
  const ids = Array.isArray(req) ? req : (req && req.ids) || [];
  const paths = [...shelf.filter(x => ids.includes(x.id)).map(x => x.path), ...((req && req.paths) || []).filter(onShelf)].filter(p => fs.existsSync(p));
  if (!paths.length) return;
  const items = paths.map(p => shelf.find(x => x.path === p) || { path: p });
  // On Windows, Windows itself runs the drag (thumbnail + "Move"/"Copy" like Explorer, no file path)
  if (process.platform === 'win32' && !nativeDragFails) {
    const dragIds = ids.filter(id => shelf.some(x => x.id === id));
    toIsland('shelfdrag', dragIds);
    let r = null;
    try { r = nativeDrag.drag(paths); } catch (err) { helperLog('shelf drag: ' + err.message); }
    toIsland('shelfdrag', null);
    if (r) {
      // dropped somewhere: the shelf lets go of it (an Explorer move can report "no effect", so a file
      // that's gone from its place counts as moved); cancelled: it stays
      const gone = paths.some(p => !fs.existsSync(p));
      if (r.dropped && (r.effect || gone)) { shelf = shelf.filter(x => !dragIds.includes(x.id)); saveShelf(); }
      sendShelf();
      return;
    }
    helperLog('shelf drag: Windows drag not available (' + (nativeDrag.error || 'no files') + '), using the built-in drag');
    nativeDragFails++;
  }
  let icon = items[0].icon ? nativeImage.createFromDataURL(items[0].icon) : trayImage();
  if (icon.isEmpty()) icon = trayImage();
  e.sender.startDrag({ file: paths[0], files: paths, icon });
});
ipcMain.on('shelf-open', (_e, id) => { const x = shelf.find(y => y.id === id); if (x) shell.showItemInFolder(x.path); });
ipcMain.handle('get-displays', () => listDisplays());
ipcMain.handle('league-import-runes', (_e, source) => league ? league.importRunes(source) : { ok: false, error: 'League is not open' });
ipcMain.handle('taskbar-state', () => ({ ...taskbarState, installed: taskbar.installed() }));
ipcMain.handle('app-icon', () => customIconDataUrl());
// Pick any image; WALL-E saves it as icon.png in the data folder and uses it everywhere.
ipcMain.handle('choose-icon', async () => {
  const r = await dialog.showOpenDialog(settingsWin || undefined, { title: 'Choose an icon', properties: ['openFile'], filters: [{ name: 'Images', extensions: ['png', 'ico', 'jpg', 'jpeg', 'webp', 'bmp', 'gif'] }] });
  if (r.canceled || !r.filePaths || !r.filePaths[0]) return customIconDataUrl();
  const img = nativeImage.createFromPath(r.filePaths[0]);
  if (img.isEmpty()) return 'error';
  try {
    const dir = app.getPath('userData');
    for (const n of ICON_NAMES) { try { fs.rmSync(path.join(dir, n), { force: true }); } catch { /* ignore */ } }
    fs.writeFileSync(path.join(dir, 'icon.png'), img.toPNG());
  } catch (e) { helperLog('icon save: ' + e.message); return 'error'; }
  refreshIcon();
  return customIconDataUrl();
});
ipcMain.handle('clear-icon', () => {
  try { const dir = app.getPath('userData'); for (const n of ICON_NAMES) fs.rmSync(path.join(dir, n), { force: true }); } catch { /* ignore */ }
  refreshIcon();
  return '';
});
ipcMain.on('taskbar-install', () => shell.openExternal(taskbar.STORE));
// Uninstall: run the installer's own uninstaller (NSIS), after a confirmation.
ipcMain.handle('uninstall', async () => {
  if (!app.isPackaged) { await dialog.showMessageBox(settingsWin || undefined, { type: 'info', message: 'Uninstall is only available in the installed app.' }); return { ok: false }; }
  let unins = '';
  try {
    const dir = path.dirname(app.getPath('exe'));
    const hit = fs.readdirSync(dir).find(f => /^Uninstall .*\.exe$/i.test(f));
    if (hit) unins = path.join(dir, hit);
  } catch { /* ignore */ }
  const r = await dialog.showMessageBox(settingsWin || undefined, {
    type: 'warning', buttons: ['Cancel', 'Uninstall'], defaultId: 0, cancelId: 0,
    title: 'Uninstall Notch', message: 'Uninstall Notch?',
    detail: unins ? 'This closes Notch and opens the uninstaller.' : "The uninstaller wasn't found; Windows Apps settings will open so you can remove Notch there.",
  });
  if (r.response !== 1) return { ok: false };
  if (unins) { try { spawn(unins, ['--force-run'], { detached: true, stdio: 'ignore' }).unref(); } catch { shell.openExternal('ms-settings:appsfeatures'); } setTimeout(() => { quitting = true; app.quit(); }, 600); }
  else shell.openExternal('ms-settings:appsfeatures');
  return { ok: true };
});

// ---------------------------------------------------------------- App reinstaller (winget)
// Export the apps you have now to a list you keep, then reinstall them (minus what you untick)
// on a fresh Windows. Uses Windows' winget; only apps winget knows about are covered.
const appsListFile = () => path.join(app.getPath('documents'), 'notch-apps.json');
const appsBackupFile = () => path.join(app.getPath('userData'), 'apps.json');
let appsBusy = false;

function runWinget(args) {
  return new Promise(resolve => {
    let out = '', err = '', child;
    try { child = spawn('winget', args, { windowsHide: true }); }
    catch (e) { return resolve({ code: -1, out: '', err: String((e && e.message) || e) }); }
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    child.on('error', e => resolve({ code: -1, out, err: String((e && e.message) || e) }));
    child.on('exit', code => resolve({ code, out, err }));
  });
}

function parseWingetExport(text) {
  try {
    const j = JSON.parse(text);
    const ids = [];
    for (const s of (j.Sources || [])) for (const p of (s.Packages || [])) if (p && p.PackageIdentifier) ids.push(String(p.PackageIdentifier));
    return [...new Set(ids)].sort((a, b) => a.localeCompare(b));
  } catch { return []; }
}

function saveAppsList(apps) {
  const body = JSON.stringify({ saved: new Date().toISOString(), apps }, null, 2);
  let where = null;
  try { fs.writeFileSync(appsListFile(), body); where = appsListFile(); } catch { /* documents may be redirected */ }
  try { fs.writeFileSync(appsBackupFile(), body); } catch { /* ignore */ }
  return where;
}

// Scan installed apps with winget, save the list, return it.
ipcMain.handle('apps-scan', async () => {
  if (process.platform !== 'win32') return { ok: false, error: 'This only works on Windows.', apps: [] };
  const tmp = path.join(app.getPath('temp'), `notch-apps-${Date.now()}.json`);
  const r = await runWinget(['export', '-o', tmp, '--accept-source-agreements']);
  let apps = [];
  try { apps = parseWingetExport(fs.readFileSync(tmp, 'utf8')); } catch { /* file may be missing */ }
  try { fs.unlinkSync(tmp); } catch { /* ignore */ }
  if (!apps.length) {
    if (r.code === -1) return { ok: false, error: 'winget was not found on this PC (needs Windows 10/11 App Installer).', apps: [] };
    return { ok: false, error: 'winget returned no apps it can reinstall.', apps: [] };
  }
  const where = saveAppsList(apps);
  return { ok: true, apps, where };
});

// Load a previously saved list (Documents first, then the app's own backup) — for a fresh PC.
ipcMain.handle('apps-saved', () => {
  for (const f of [appsListFile(), appsBackupFile()]) {
    try { const j = JSON.parse(fs.readFileSync(f, 'utf8')); if (j && Array.isArray(j.apps) && j.apps.length) return { apps: j.apps, saved: j.saved || null, from: f }; } catch { /* next */ }
  }
  return { apps: [], saved: null };
});

// Install the chosen apps one by one, reporting progress to the settings window.
ipcMain.on('apps-install', async (_e, ids) => {
  if (process.platform !== 'win32' || appsBusy || !Array.isArray(ids)) return;
  const list = ids.filter(id => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9.+_-]*$/.test(id));
  if (!list.length) return;
  appsBusy = true;
  broadcast('apps-progress', { phase: 'start', total: list.length });
  let done = 0, failed = 0;
  const failures = [];
  for (const id of list) {
    broadcast('apps-progress', { phase: 'installing', id, done, failed, total: list.length });
    const r = await runWinget(['install', '--id', id, '--exact', '--silent', '--accept-package-agreements', '--accept-source-agreements']);
    if (r.code === 0) done++; else { failed++; failures.push(id); }
    broadcast('apps-progress', { phase: 'item', id, ok: r.code === 0, done, failed, total: list.length });
  }
  appsBusy = false;
  broadcast('apps-progress', { phase: 'done', done, failed, total: list.length, failures });
});

// ---------------------------------------------------------------- Assistant (agentic file helper)
// A small tool-using agent: it talks to any OpenAI-compatible endpoint (local Ollama or a cloud key),
// can look through folders and propose file changes, and waits for your approval before touching anything.
ipcMain.on('open-assistant', openAssistant);

const ASSIST_MAX_STEPS = 10;
const assistApprovals = new Map();
ipcMain.on('assistant-approval', (_e, d) => { const r = d && assistApprovals.get(d.id); if (r) { assistApprovals.delete(d.id); r(!!d.ok); } });
function assistAsk(action) {
  return new Promise(resolve => {
    const id = Math.random().toString(36).slice(2);
    assistApprovals.set(id, resolve);
    broadcast('assistant-msg', { kind: 'approve', id, action });
    setTimeout(() => { if (assistApprovals.has(id)) { assistApprovals.delete(id); resolve(false); } }, 180000);
  });
}
const ASSIST_TOOLS = [
  { type: 'function', function: { name: 'list_dir', description: 'List files and folders in an absolute directory path.', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } } },
  { type: 'function', function: { name: 'make_dir', description: 'Create a folder (and parents). Asks the user to approve.', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } } },
  { type: 'function', function: { name: 'move', description: 'Move or rename a file/folder from one absolute path to another. Asks the user to approve.', parameters: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } }, required: ['from', 'to'] } } },
  { type: 'function', function: { name: 'trash', description: 'Send a file/folder to the Recycle Bin (recoverable). Asks the user to approve.', parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } } },
];
async function assistRunTool(name, args) {
  try {
    if (name === 'list_dir') {
      const list = fs.readdirSync(args.path, { withFileTypes: true }).slice(0, 500).map(d => ({ name: d.name, dir: d.isDirectory() }));
      return { ok: true, result: list };
    }
    if (name === 'make_dir') {
      if (!(await assistAsk({ type: 'make_dir', path: args.path }))) return { ok: false, result: 'denied by user' };
      fs.mkdirSync(args.path, { recursive: true }); return { ok: true, result: 'created' };
    }
    if (name === 'move') {
      if (!(await assistAsk({ type: 'move', from: args.from, to: args.to }))) return { ok: false, result: 'denied by user' };
      fs.mkdirSync(path.dirname(args.to), { recursive: true });
      try { fs.renameSync(args.from, args.to); } catch { fs.copyFileSync(args.from, args.to); await shell.trashItem(args.from); }
      return { ok: true, result: 'moved' };
    }
    if (name === 'trash') {
      if (!(await assistAsk({ type: 'trash', path: args.path }))) return { ok: false, result: 'denied by user' };
      await shell.trashItem(args.path); return { ok: true, result: 'trashed' };
    }
    return { ok: false, result: 'unknown tool' };
  } catch (e) { return { ok: false, result: String((e && e.message) || e) }; }
}
function assistSafePath(k) { try { return app.getPath(k); } catch { return ''; } }
function assistSystemPrompt() {
  const a = settings.assistant || {};
  return [
    (a.rules || '').trim(),
    `Platform: ${process.platform}.`,
    `Useful folders — Home: ${assistSafePath('home')}; Downloads: ${assistSafePath('downloads')}; Desktop: ${assistSafePath('desktop')}; Documents: ${assistSafePath('documents')}.`,
    'Use absolute paths in every tool call. Look with list_dir before changing anything. Each move/trash/make_dir is shown to the user to approve or deny. Finish with a short summary of what you did.',
  ].filter(Boolean).join('\n');
}
ipcMain.on('assistant-run', async (_e, payload) => {
  const a = settings.assistant || {};
  const text = payload && String(payload.text || '').trim();
  const history = (payload && Array.isArray(payload.history)) ? payload.history.filter(m => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string') : [];
  if (!text) return;
  if (!a.baseUrl || !a.model) { broadcast('assistant-msg', { kind: 'error', text: 'Set the provider (base URL + model) in Settings → Assistant first.' }); return; }
  const url = String(a.baseUrl).replace(/\/+$/, '') + '/chat/completions';
  const messages = [{ role: 'system', content: assistSystemPrompt() }, ...history, { role: 'user', content: text }];
  broadcast('assistant-msg', { kind: 'busy', on: true });
  try {
    for (let step = 0; step < ASSIST_MAX_STEPS; step++) {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(a.apiKey ? { Authorization: `Bearer ${a.apiKey}` } : {}) },
        body: JSON.stringify({ model: a.model, messages, tools: ASSIST_TOOLS, tool_choice: 'auto', stream: false }),
      });
      if (!res.ok) { broadcast('assistant-msg', { kind: 'error', text: `Provider error ${res.status}: ${(await res.text().catch(() => '')).slice(0, 300)}` }); break; }
      const data = await res.json();
      const msg = data.choices && data.choices[0] && data.choices[0].message;
      if (!msg) { broadcast('assistant-msg', { kind: 'error', text: 'Empty response from the model.' }); break; }
      messages.push(msg);
      const calls = msg.tool_calls || [];
      if (!calls.length) { broadcast('assistant-msg', { kind: 'assistant', text: msg.content || '(no reply)' }); break; }
      for (const c of calls) {
        let args = {}; try { args = JSON.parse((c.function && c.function.arguments) || '{}'); } catch { /* bad args */ }
        broadcast('assistant-msg', { kind: 'tool', name: c.function && c.function.name, args });
        const r = await assistRunTool(c.function && c.function.name, args);
        broadcast('assistant-msg', { kind: 'tool-result', name: c.function && c.function.name, ok: r.ok, result: typeof r.result === 'string' ? r.result : '' });
        messages.push({ role: 'tool', tool_call_id: c.id, content: JSON.stringify(r.result).slice(0, 4000) });
      }
      if (step === ASSIST_MAX_STEPS - 1) broadcast('assistant-msg', { kind: 'error', text: 'Reached the step limit — try a smaller request.' });
    }
  } catch (e) {
    broadcast('assistant-msg', { kind: 'error', text: 'Could not reach the model: ' + String((e && e.message) || e) });
  } finally {
    broadcast('assistant-msg', { kind: 'busy', on: false });
  }
});

ipcMain.handle('get-update', () => ({ ...update, current: app.getVersion(), packaged: app.isPackaged }));
ipcMain.on('check-updates', () => checkForUpdates(true));
ipcMain.on('install-update', () => installUpdate());
ipcMain.on('identify-screens', () => identifyScreens());
ipcMain.on('refresh-all', () => { refreshWeather(); refreshMessages(); refreshCalendar(); if (todo) todo.sync(); });

// ---------------------------------------------------------------- Microsoft To Do
let todo = null;
ipcMain.handle('todo-signin', async () => {
  if (!todo) return { ok: false, error: 'Not ready yet' };
  const r = await todo.signIn().catch(e => ({ ok: false, error: e.message }));
  if (r.ok) { clipboard.writeText(r.code); shell.openExternal(r.url); }   // the code is on your clipboard: paste it on Microsoft's page
  return r;
});
ipcMain.handle('todo-signout', () => { if (todo) todo.signOut(); return true; });
ipcMain.handle('todo-lists', async () => { try { return todo && todo.token ? await todo.lists() : []; } catch { return []; } });
ipcMain.handle('todo-state', () => todo ? todo.state : null);
ipcMain.on('todo-done', (_e, d) => todo && d && todo.setDone(d.id, !!d.done));
ipcMain.on('todo-important', (_e, d) => todo && d && todo.setImportant(d.id, !!d.important));
ipcMain.on('todo-add', (_e, title) => todo && todo.add(title));
ipcMain.on('todo-sync', () => todo && todo.sync());
// Typing in WALL-E (the To Do "Add a task" line): the window takes the keyboard only while you type.
ipcMain.on('island-focus', (_e, on) => {
  if (!island || island.isDestroyed()) return;
  if (on) { island.setFocusable(true); island.focus(); }
  else { island.blur(); island.setFocusable(false); }
});

// ---------------------------------------------------------------- lifecycle
let quitting = false;

app.whenReady().then(() => {
  loadSettings();
  setTimeout(loadShelf, 1500);
  app.setLoginItemSettings({ openAtLogin: !!settings.launchAtLogin });
  createIsland();
  createTray();
  startHelper();
  setupUpdater();
  // League of Legends: the helper reports the client; tests can pass NOTCH_LCU=port:token.
  league = new League({
    send: d => {
      if (d.type === 'game-start') toIsland('peek', { kind: 'league', title: 'Game loading', sub: d.queue ? `${d.queue} · ranks in ${appName()}` : `Ranks in ${appName()}`, ms: 4000 });
      else if (d.type === 'cs-start') toIsland('peek', { kind: 'league', title: 'Champ select', sub: `Runes, your stats and the draft are in ${appName()}`, ms: 4000 });
      else if (d.type === 'cs-counter') toIsland('peek', { kind: 'league', title: `Counter picks vs ${d.name}`, sub: `${d.role ? d.role + ' · ' : ''}head-to-head win rates in ${appName()}`, ms: 4000 });
      else { updateOverlay(d); state.league = { ...d, icons: { ...((state.league && state.league.icons) || {}), ...(d.icons || {}) } }; toIsland('league', d); }
    },
    log: helperLog,
    cacheDir: app.getPath('userData'),
    // Rank emblems come with a lot of empty space around them: cut to the emblem, 128 px wide.
    trimImage: buf => {
      const img = nativeImage.createFromBuffer(buf);
      const { width, height } = img.getSize();
      if (!width) return null;
      const px = img.toBitmap();   // BGRA
      let x0 = width, y0 = height, x1 = -1, y1 = -1;
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        if (px[(y * width + x) * 4 + 3] > 12) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      }
      if (x1 < 0) return null;
      const cut = img.crop({ x: x0, y: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 });
      return cut.resize({ width: Math.min(128, x1 - x0 + 1), quality: 'best' }).toPNG();
    },
  });
  league.start();
  todo = new Todo({
    dir: app.getPath('userData'), safeStorage, log: helperLog,
    getSettings: () => settings.todo,
    send: s => { state.todo = s; broadcast('todo', s); },
  });
  state.todo = todo.state;
  if (todo.token) { todo.sync(); todo.start(); }
  if (process.env.NOTCH_LCU) { const [port, token] = process.env.NOTCH_LCU.split(':'); league.setClient({ port: +port, token }); }
  island.webContents.once('did-finish-load', () => {
    toIsland('settings', settings);
    refreshWeather(true);
    refreshMessages();
    refreshCalendar();
  });
  nativeTheme.on('updated', () => toIsland('dark', { on: nativeTheme.shouldUseDarkColors }));
});

app.on('second-instance', openSettings);
app.on('window-all-closed', e => e.preventDefault());
app.on('before-quit', e => {
  // give the taskbar its normal look back before the helper goes
  quitting = true;
  if (helper) { try { helper.kill(); } catch {} }
});
