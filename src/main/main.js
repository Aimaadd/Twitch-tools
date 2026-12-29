const path = require('path');
const {
  app,
  BrowserWindow,
  Menu,
  Tray,
  globalShortcut,
  ipcMain,
  nativeImage,
  screen,
  shell,
} = require('electron');
const { ConfigStore } = require('./config');
const { ImageGenerator } = require('./image-gen');
const { MediaManager } = require('./media');
const { startServer } = require('./server');
const { SpotifyService } = require('./spotify');
const { UpdaterService } = require('./updater');

// Cross-origin embeds (YouTube, TikTok) must be able to autoplay with sound.
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

if (!app.requestSingleInstanceLock()) {
  app.quit();
}

const PRELOAD = path.join(__dirname, '..', 'preload', 'preload.js');
const RENDERER_ROOT = path.join(__dirname, '..', 'renderer');

let config;
let media;
let imageGen;
let spotify;
let updater;
let httpServer;
let origin;
let overlay;
let settingsWin;
let tray;
let topmostTimer;
let updatePollTimer;
let quitting = false;
let editMode = false;
let overlayVisible = true;
let lastStatus = {};
let hotkeyErrors = [];

function getTargetDisplay() {
  const wanted = config.get().display.id;
  return screen.getAllDisplays().find((d) => d.id === wanted) || screen.getPrimaryDisplay();
}

function listDisplays() {
  const primaryId = screen.getPrimaryDisplay().id;
  const current = getTargetDisplay().id;
  return screen.getAllDisplays().map((d, i) => ({
    id: d.id,
    label: d.label || `Écran ${i + 1}`,
    primary: d.id === primaryId,
    current: d.id === current,
    bounds: d.bounds,
    scaleFactor: d.scaleFactor,
    width: Math.round(d.bounds.width * d.scaleFactor),
    height: Math.round(d.bounds.height * d.scaleFactor),
  }));
}

function placeOverlay() {
  if (!overlay || overlay.isDestroyed()) return;
  const { bounds } = getTargetDisplay();
  // Applied twice: on mixed-DPI setups Windows rescales the first move.
  overlay.setBounds(bounds);
  overlay.setBounds(bounds);
  sendSettings('displays:changed', listDisplays());
}

function createOverlay() {
  const { bounds } = getTargetDisplay();
  const captureCompatible = config.get().display.captureCompatible !== false;
  const win = new BrowserWindow({
    ...bounds,
    title: 'Twitch Overlay',
    icon: makeIcon(64),
    transparent: true,
    backgroundColor: '#00000000',
    frame: false,
    hasShadow: false,
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: !captureCompatible,
    focusable: captureCompatible,
    alwaysOnTop: true,
    show: false,
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      autoplayPolicy: 'no-user-gesture-required',
    },
  });
  overlay = win;

  win.setAlwaysOnTop(true, 'screen-saver');
  win.setIgnoreMouseEvents(true);
  win.setContentProtection(!!config.get().display.hideFromCapture);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.on('render-process-gone', () => {
    if (!quitting && overlay === win) win.reload();
  });
  win.once('ready-to-show', () => {
    if (overlay !== win) return;
    placeOverlay();
    win.showInactive();
  });
  win.on('closed', () => {
    if (overlay === win) {
      overlay = null;
      if (!quitting) quitAll();
    }
  });
  win.loadURL(`${origin}/overlay/`);
}

function recreateOverlay() {
  if (editMode) {
    editMode = false;
    broadcast('edit-mode:changed', false);
    refreshTrayMenu();
  }
  const old = overlay;
  overlay = null;
  if (old && !old.isDestroyed()) old.destroy();
  createOverlay();
}

function createSettings() {
  settingsWin = new BrowserWindow({
    width: 1180,
    height: 860,
    minWidth: 900,
    minHeight: 600,
    title: 'Twitch Overlay — Réglages',
    backgroundColor: '#0e0e10',
    autoHideMenuBar: true,
    icon: makeIcon(64),
    show: false,
    webPreferences: {
      preload: PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  settingsWin.setMenu(null);
  settingsWin.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  settingsWin.on('close', (e) => {
    if (!quitting) {
      e.preventDefault();
      quitAll();
    }
  });
  settingsWin.once('ready-to-show', () => settingsWin.show());
  settingsWin.loadURL(`${origin}/settings/`);
}

function showSettings() {
  if (editMode) setEditMode(false);
  if (!settingsWin || settingsWin.isDestroyed()) return createSettings();
  settingsWin.show();
  settingsWin.focus();
}

function sendOverlay(channel, ...args) {
  if (overlay && !overlay.isDestroyed()) overlay.webContents.send(channel, ...args);
}

function sendSettings(channel, ...args) {
  if (settingsWin && !settingsWin.isDestroyed()) settingsWin.webContents.send(channel, ...args);
}

function broadcast(channel, ...args) {
  sendOverlay(channel, ...args);
  sendSettings(channel, ...args);
}

function setEditMode(on) {
  editMode = !!on;
  if (!overlay || overlay.isDestroyed()) return;
  const captureCompatible = config.get().display.captureCompatible !== false;
  overlay.setIgnoreMouseEvents(!editMode);
  overlay.setFocusable(captureCompatible || editMode);
  if (editMode) {
    if (!overlayVisible) setOverlayVisible(true);
    overlay.focus();
  } else if (captureCompatible) {
    overlay.blur();
  }
  broadcast('edit-mode:changed', editMode);
  refreshTrayMenu();
}

function setOverlayVisible(on) {
  overlayVisible = !!on;
  broadcast('overlay:visible', overlayVisible);
  refreshTrayMenu();
}

function runCommand(name, payload) {
  switch (name) {
    case 'edit-mode:toggle':
      return setEditMode(!editMode);
    case 'overlay:toggle':
      return setOverlayVisible(!overlayVisible);
    case 'spotify:skip':
      return spotify?.skip();
    default:
      return sendOverlay('command', name, payload);
  }
}

function registerHotkeys() {
  globalShortcut.unregisterAll();
  hotkeyErrors = [];
  const { hotkeys } = config.get();
  const bindings = {
    editMode: () => runCommand('edit-mode:toggle'),
    toggleOverlay: () => runCommand('overlay:toggle'),
    skipVideo: () => runCommand('video:skip'),
    pauseVideo: () => runCommand('video:pause'),
    skipImage: () => runCommand('image:skip'),
    skipSpotify: () => runCommand('spotify:skip'),
    youtubePause: () => runCommand('youtube:pause'),
    youtubeStop: () => runCommand('youtube:stop'),
    youtubeSeekBack: () => runCommand('youtube:seek-by', { delta: -10 }),
    youtubeSeekForward: () => runCommand('youtube:seek-by', { delta: 10 }),
    youtubeMute: () => runCommand('youtube:toggle-mute'),
  };
  for (const [key, handler] of Object.entries(bindings)) {
    const accel = (hotkeys[key] || '').trim();
    if (!accel) continue;
    try {
      if (!globalShortcut.register(accel, handler)) hotkeyErrors.push(key);
    } catch {
      hotkeyErrors.push(key);
    }
  }
  sendSettings('hotkeys:errors', hotkeyErrors);
}

function syncSpotifyVideoDucking(status = lastStatus) {
  if (!spotify) return;
  const enabled = config?.get()?.modules?.spotify?.pauseOnVideo !== false;
  if (!enabled) {
    spotify.resetVideoDucking();
    return;
  }
  const hasActiveVideo = !!(status?.video?.current || status?.youtube?.current);
  spotify.setVideoActive(hasActiveVideo);
}

function applyConfigChange(before, after) {
  if ((before.display.captureCompatible !== false) !== (after.display.captureCompatible !== false)) {
    recreateOverlay();
  } else {
    if (before.display.id !== after.display.id) placeOverlay();
    if (before.display.hideFromCapture !== after.display.hideFromCapture && overlay) {
      overlay.setContentProtection(!!after.display.hideFromCapture);
    }
  }
  if (JSON.stringify(before.hotkeys) !== JSON.stringify(after.hotkeys)) registerHotkeys();
  if (!!before.modules?.spotify?.enabled !== !!after.modules?.spotify?.enabled) {
    spotify?.setPollingEnabled(!!after.modules?.spotify?.enabled);
  }
  if ((before.modules?.spotify?.pauseOnVideo !== false) !== (after.modules?.spotify?.pauseOnVideo !== false)) {
    syncSpotifyVideoDucking();
  }
  if (before.updates?.githubToken !== after.updates?.githubToken) {
    updater?.setToken(after.updates?.githubToken);
  }
}

const ytMetaCache = new Map();
const YT_META_CACHE_MAX = 200;

async function fetchOembedJson(targetUrl) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const res = await fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(targetUrl)}&format=json`, {
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const data = await res.json();
    const width = Number(data?.width);
    const height = Number(data?.height);
    if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) {
      return null;
    }
    return {
      ok: true,
      width,
      height,
      title: String(data.title || ''),
      author: String(data.author_name || ''),
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchYouTubeMeta(videoId) {
  const id = String(videoId || '').trim();
  if (!/^[\w-]{11}$/.test(id)) return { ok: false };
  if (ytMetaCache.has(id)) return ytMetaCache.get(id);

  // Query /shorts/ first because it returns accurate vertical dimensions for Shorts
  // and landscape dimensions for regular videos (unlike /watch?v= which always reports landscape).
  let meta = await fetchOembedJson(`https://www.youtube.com/shorts/${id}`);
  if (!meta) meta = await fetchOembedJson(`https://www.youtube.com/watch?v=${id}`);
  const result = meta || { ok: false };

  if (result.ok) {
    if (ytMetaCache.size >= YT_META_CACHE_MAX) {
      ytMetaCache.delete(ytMetaCache.keys().next().value);
    }
    ytMetaCache.set(id, result);
  }
  return result;
}

function registerIpc() {
  ipcMain.handle('config:get', () => config.get());
  ipcMain.handle('config:patch', (_e, patch) => {
    const before = structuredClone(config.get());
    const after = config.patch(patch);
    applyConfigChange(before, after);
    broadcast('config:changed', after);
    return after;
  });
  ipcMain.handle('config:reset-layout', () => {
    const after = config.resetLayout();
    broadcast('config:changed', after);
    return after;
  });

  ipcMain.handle('displays:get', () => listDisplays());
  ipcMain.handle('edit-mode:get', () => editMode);
  ipcMain.on('edit-mode:set', (_e, on) => setEditMode(on));
  ipcMain.handle('overlay:visible:get', () => overlayVisible);
  ipcMain.on('command', (_e, name, payload) => runCommand(name, payload));

  ipcMain.on('status:report', (_e, status) => {
    lastStatus = status;
    syncSpotifyVideoDucking(status);
    sendSettings('status:changed', status);
  });
  ipcMain.handle('status:get', () => lastStatus);

  ipcMain.handle('media:resolve', (_e, url) => {
    const v = config.get().modules.video;
    return media.resolve(url, {
      maxDuration: Number(v.maxDuration) || 0,
      cookiesFromBrowser: v.cookiesFromBrowser,
    });
  });
  ipcMain.on('media:release', (_e, file) => media.release(file));
  ipcMain.handle('media:youtube-meta', (_e, videoId) => fetchYouTubeMeta(videoId));
  ipcMain.handle('image:generate', (_e, prompt) => {
    return imageGen.generate(prompt, config.get().modules.subImage);
  });
  ipcMain.on('image:release', (_e, file) => imageGen.release(file));

  ipcMain.handle('spotify:state:get', () => spotify.getState());
  ipcMain.handle('spotify:auth:start', (_e, clientId) => {
    const id = String(clientId || config.get().modules.spotify?.clientId || '').trim();
    return spotify.startAuth(id);
  });
  ipcMain.handle('spotify:auth:disconnect', () => spotify.disconnect());
  ipcMain.handle('spotify:queue', (_e, query) => {
    const s = config.get().modules.spotify || {};
    return spotify.queueTrack(query, {
      maxDuration: Number(s.maxDuration) || 0,
      allowExplicit: s.allowExplicit !== false,
    });
  });
  ipcMain.handle('spotify:skip', () => spotify.skip());

  ipcMain.handle('updater:state:get', () => updater.getState());
  ipcMain.handle('updater:check', () => updater.checkForUpdates());
  ipcMain.handle('updater:download', () => updater.downloadUpdate());
  ipcMain.handle('updater:install', () => {
    quitting = true;
    cleanupResources();
    return updater.quitAndInstall();
  });

  ipcMain.on('reward:captured', (_e, payload) => {
    const target = payload?.target;
    const rewardId = String(payload?.rewardId || '').trim();
    if (!rewardId || !['video', 'subImage', 'spotify'].includes(target)) return;
    const after = config.patch({
      modules: { [target]: { channelPoints: { enabled: true, rewardId } } },
    });
    broadcast('config:changed', after);
    sendSettings('reward:captured', { target, rewardId, user: payload?.user || '', text: payload?.text || '' });
  });

  ipcMain.handle('ytdlp:status', () => media.status);
  ipcMain.handle('ytdlp:update', () => media.update());
  ipcMain.handle('hotkeys:errors', () => hotkeyErrors);
  ipcMain.on('settings:show', () => showSettings());
}

// Tray icon drawn at runtime (Twitch purple disc with a white play triangle),
// so the app ships without binary assets.
function makeIcon(size) {
  const buf = Buffer.alloc(size * size * 4);
  const c = (size - 1) / 2;
  const r = size / 2 - 0.5;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const d = Math.hypot(x - c, y - c);
      if (d > r) continue;
      const u = (x - c) / r;
      const v = (y - c) / r;
      const inTriangle = u > -0.3 && u < 0.5 && Math.abs(v) < (0.5 - u) * 0.72;
      const [R, G, B] = inTriangle ? [255, 255, 255] : [145, 70, 255];
      const alpha = Math.max(0, Math.min(1, r - d + 0.5));
      buf[i] = B;
      buf[i + 1] = G;
      buf[i + 2] = R;
      buf[i + 3] = Math.round(alpha * 255);
    }
  }
  return nativeImage.createFromBitmap(buf, { width: size, height: size });
}

function refreshTrayMenu() {
  if (!tray) return;
  const { hotkeys } = config.get();
  const updateItems = [];
  const uState = updater?.getState();
  if (uState?.status === 'available') {
    updateItems.push(
      {
        label: `⬇ Télécharger la mise à jour (v${uState.availableVersion})`,
        click: () => {
          showSettings();
          updater.downloadUpdate();
        },
      },
      { type: 'separator' },
    );
  } else if (uState?.status === 'downloaded') {
    updateItems.push(
      {
        label: `↻ Redémarrer et installer (v${uState.availableVersion})`,
        click: () => {
          quitting = true;
          cleanupResources();
          updater.quitAndInstall();
        },
      },
      { type: 'separator' },
    );
  }
  tray.setContextMenu(
    Menu.buildFromTemplate([
      ...updateItems,
      { label: 'Réglages', click: showSettings },
      { type: 'separator' },
      {
        label: editMode ? 'Terminer le placement' : 'Placer les modules',
        accelerator: hotkeys.editMode,
        click: () => runCommand('edit-mode:toggle'),
      },
      {
        label: overlayVisible ? "Masquer l'overlay" : "Afficher l'overlay",
        accelerator: hotkeys.toggleOverlay,
        click: () => runCommand('overlay:toggle'),
      },
      { label: 'Passer la vidéo', accelerator: hotkeys.skipVideo, click: () => runCommand('video:skip') },
      { label: 'Lecture / pause YouTube', accelerator: hotkeys.youtubePause || undefined, click: () => runCommand('youtube:pause') },
      { label: 'Arrêter YouTube', accelerator: hotkeys.youtubeStop || undefined, click: () => runCommand('youtube:stop') },
      { label: "Passer l'image IA", accelerator: hotkeys.skipImage, click: () => runCommand('image:skip') },
      { label: 'Passer la musique Spotify', accelerator: hotkeys.skipSpotify, click: () => runCommand('spotify:skip') },
      { type: 'separator' },
      { label: 'Quitter', click: quitAll },
    ]),
  );
}

function createTray() {
  tray = new Tray(makeIcon(32));
  tray.setToolTip('Twitch Overlay');
  tray.on('click', showSettings);
  refreshTrayMenu();
}

function cleanupResources() {
  clearInterval(topmostTimer);
  topmostTimer = null;
  clearInterval(updatePollTimer);
  updatePollTimer = null;
  globalShortcut.unregisterAll();
  config?.saveNow();
  spotify?.destroy();
  media?.destroy();
  try {
    httpServer?.close();
  } catch {
    // Ignore close errors.
  }
  httpServer = null;
  if (tray && !tray.isDestroyed()) {
    tray.destroy();
  }
  tray = null;
}

function quitAll() {
  if (quitting) return;
  quitting = true;
  if (overlay && !overlay.isDestroyed()) overlay.destroy();
  overlay = null;
  if (settingsWin && !settingsWin.isDestroyed()) settingsWin.destroy();
  settingsWin = null;
  cleanupResources();
  app.exit(0);
}

app.on('second-instance', () => showSettings());

app.whenReady().then(async () => {
  config = new ConfigStore();
  media = new MediaManager();
  imageGen = new ImageGenerator({ mediaDir: media.mediaDir });
  spotify = new SpotifyService({
    authFile: path.join(app.getPath('userData'), 'spotify-auth.json'),
    openExternal: (url) => shell.openExternal(url),
  });
  updater = new UpdaterService({
    isPackaged: app.isPackaged,
    version: app.getVersion(),
  });
  updater.setToken(config.get().updates?.githubToken);
  ({ server: httpServer, origin } = await startServer({ rendererRoot: RENDERER_ROOT, mediaRoot: media.mediaDir }));

  registerIpc();
  createOverlay();
  createSettings();
  createTray();
  registerHotkeys();

  media.on('status', (s) => sendSettings('ytdlp:status', s));
  media.ensureInstalled();

  spotify.on('state', (s) => broadcast('spotify:state', s));
  spotify.setPollingEnabled(!!config.get().modules.spotify?.enabled);

  updater.on('state', (s) => {
    sendSettings('updater:state', s);
    refreshTrayMenu();
  });
  if (app.isPackaged) {
    setTimeout(() => updater.checkForUpdates(), 5000).unref();
    updatePollTimer = setInterval(() => updater.checkForUpdates(), 15 * 60_000);
    updatePollTimer.unref();
  }

  for (const evt of ['display-added', 'display-removed', 'display-metrics-changed']) {
    screen.on(evt, placeOverlay);
  }

  // Some games grab the topmost slot when they gain focus; keep reclaiming it.
  topmostTimer = setInterval(() => {
    if (overlay && !overlay.isDestroyed() && !editMode) {
      overlay.setAlwaysOnTop(true, 'screen-saver');
      overlay.moveTop();
    }
  }, 3000);
});

app.on('window-all-closed', () => {
  quitAll();
});

app.on('before-quit', () => {
  if (!quitting) {
    quitting = true;
    if (overlay && !overlay.isDestroyed()) overlay.destroy();
    overlay = null;
    cleanupResources();
  }
});

app.on('will-quit', () => {
  cleanupResources();
});
