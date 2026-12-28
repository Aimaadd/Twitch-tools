const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, cb) {
  const listener = (_e, ...args) => cb(...args);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('api', {
  getConfig: () => ipcRenderer.invoke('config:get'),
  patchConfig: (patch) => ipcRenderer.invoke('config:patch', patch),
  resetLayout: () => ipcRenderer.invoke('config:reset-layout'),
  onConfig: (cb) => subscribe('config:changed', cb),

  getDisplays: () => ipcRenderer.invoke('displays:get'),
  onDisplays: (cb) => subscribe('displays:changed', cb),

  getEditMode: () => ipcRenderer.invoke('edit-mode:get'),
  setEditMode: (on) => ipcRenderer.send('edit-mode:set', on),
  onEditMode: (cb) => subscribe('edit-mode:changed', cb),

  getOverlayVisible: () => ipcRenderer.invoke('overlay:visible:get'),
  onOverlayVisible: (cb) => subscribe('overlay:visible', cb),

  command: (name, payload) => ipcRenderer.send('command', name, payload),
  onCommand: (cb) => subscribe('command', cb),

  reportStatus: (status) => ipcRenderer.send('status:report', status),
  getStatus: () => ipcRenderer.invoke('status:get'),
  onStatus: (cb) => subscribe('status:changed', cb),

  resolveMedia: (url) => ipcRenderer.invoke('media:resolve', url),
  releaseMedia: (file) => ipcRenderer.send('media:release', file),
  getYouTubeMeta: (videoId) => ipcRenderer.invoke('media:youtube-meta', videoId),
  generateImage: (prompt) => ipcRenderer.invoke('image:generate', prompt),
  releaseImage: (file) => ipcRenderer.send('image:release', file),

  getSpotifyState: () => ipcRenderer.invoke('spotify:state:get'),
  onSpotifyState: (cb) => subscribe('spotify:state', cb),
  spotifyConnect: (clientId) => ipcRenderer.invoke('spotify:auth:start', clientId),
  spotifyDisconnect: () => ipcRenderer.invoke('spotify:auth:disconnect'),
  spotifyQueue: (query) => ipcRenderer.invoke('spotify:queue', query),
  spotifySkip: () => ipcRenderer.invoke('spotify:skip'),

  getUpdaterState: () => ipcRenderer.invoke('updater:state:get'),
  onUpdaterState: (cb) => subscribe('updater:state', cb),
  checkForUpdates: () => ipcRenderer.invoke('updater:check'),
  downloadUpdate: () => ipcRenderer.invoke('updater:download'),
  installUpdate: () => ipcRenderer.invoke('updater:install'),

  reportRewardCaptured: (payload) => ipcRenderer.send('reward:captured', payload),
  onRewardCaptured: (cb) => subscribe('reward:captured', cb),

  getYtdlpStatus: () => ipcRenderer.invoke('ytdlp:status'),
  updateYtdlp: () => ipcRenderer.invoke('ytdlp:update'),
  onYtdlpStatus: (cb) => subscribe('ytdlp:status', cb),

  getHotkeyErrors: () => ipcRenderer.invoke('hotkeys:errors'),
  onHotkeyErrors: (cb) => subscribe('hotkeys:errors', cb),

  showSettings: () => ipcRenderer.send('settings:show'),
});
