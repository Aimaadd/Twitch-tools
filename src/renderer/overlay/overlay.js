import { TwitchChat } from './lib/twitch-chat.js';
import { EmoteStore } from './lib/emotes.js';
import { createEditor } from './editor.js';
import chatModule from './modules/chat.js';
import videoModule from './modules/video.js';
import subImageModule from './modules/sub-image.js';
import spotifyModule from './modules/spotify.js';
import youtubeModule from './modules/youtube.js';

// To add a module: create modules/<name>.js exporting { id, label, create(root, ctx) },
// register it here and add its defaults (with `enabled` + `rect`) in src/main/config.js.
const REGISTRY = [chatModule, videoModule, youtubeModule, subImageModule, spotifyModule];

const api = window.api;
const stage = document.getElementById('stage');
const toolbar = document.getElementById('edit-toolbar');

const chat = new TwitchChat();
const emotes = new EmoteStore();
const instances = new Map();
const containers = new Map();
let config = null;
let editMode = false;
let statusTimer = null;

const ctx = {
  api,
  chat,
  emotes,
  statusChanged: scheduleStatus,
};

const editor = createEditor({
  getRect: (id) => config.modules[id].rect,
  getMinSize: (id) => (id === 'spotify' ? { w: 110, h: 28 } : { w: 80, h: 80 }),
  onCommit: (id, rect) => api.patchConfig({ modules: { [id]: { rect } } }),
});

function scheduleStatus() {
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => {
    api.reportStatus({
      chat: chat.state,
      channel: chat.channel,
      video: instances.get('video')?.getStatus() || null,
      youtube: instances.get('youtube')?.getStatus() || null,
      subImage: instances.get('subImage')?.getStatus() || null,
      spotify: instances.get('spotify')?.getStatus() || null,
    });
  }, 100);
}

function createContainer(mod) {
  const el = document.createElement('div');
  el.className = 'module';
  el.dataset.id = mod.id;

  const content = document.createElement('div');
  content.className = 'module-content';

  const frame = document.createElement('div');
  frame.className = 'module-frame';
  const label = document.createElement('div');
  label.className = 'module-label';
  label.innerHTML = `<span class="module-name"></span><span class="module-size"></span>`;
  label.querySelector('.module-name').textContent = mod.label;
  frame.append(label);
  for (const dir of ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']) {
    const h = document.createElement('div');
    h.className = `handle handle-${dir}`;
    h.dataset.dir = dir;
    frame.append(h);
  }

  el.append(content, frame);
  stage.append(el);
  return { el, content };
}

function syncModules() {
  for (const mod of REGISTRY) {
    const modCfg = config.modules[mod.id];
    const enabled = !!modCfg?.enabled;
    const running = instances.has(mod.id);

    if (enabled && !running) {
      const { el, content } = createContainer(mod);
      const instance = mod.create(content, ctx);
      instance.update(modCfg);
      instance.setEditMode?.(editMode);
      instances.set(mod.id, instance);
      containers.set(mod.id, el);
    } else if (!enabled && running) {
      instances.get(mod.id).destroy();
      instances.delete(mod.id);
      containers.get(mod.id).remove();
      containers.delete(mod.id);
    } else if (enabled) {
      instances.get(mod.id).update(modCfg);
    }
  }
  layout();
  renderToolbar();
  scheduleStatus();
}

function layout() {
  for (const el of containers.values()) editor.place(el);
}

function renderToolbar() {
  const res = toolbar.querySelector('.resolution');
  res.textContent = `${Math.round(window.innerWidth * devicePixelRatio)} × ${Math.round(window.innerHeight * devicePixelRatio)}`;
  const chips = toolbar.querySelector('.module-toggles');
  chips.replaceChildren();
  for (const mod of REGISTRY) {
    const on = !!config.modules[mod.id]?.enabled;
    const chip = document.createElement('button');
    chip.className = `chip${on ? ' on' : ''}`;
    chip.textContent = `${on ? '●' : '○'} ${mod.label}`;
    chip.onclick = () => api.patchConfig({ modules: { [mod.id]: { enabled: !on } } });
    chips.append(chip);
  }
}

function setEditMode(on) {
  editMode = on;
  document.body.classList.toggle('editing', on);
  editor.setActive(on);
  for (const inst of instances.values()) inst.setEditMode?.(on);
  if (on) editor.refreshLabels();
}

function applyConfig(next) {
  const prevChannel = config?.twitch.channel;
  const prevThirdParty = config?.modules.chat.thirdPartyEmotes;
  config = next;
  if (config.modules.chat.thirdPartyEmotes && !prevThirdParty) {
    emotes.loadGlobal();
    if (chat.roomId) emotes.loadChannel(chat.roomId, chat.channel);
  }
  if (prevChannel !== config.twitch.channel) chat.connect(config.twitch.channel);
  syncModules();
}

chat.addEventListener('state', scheduleStatus);
chat.addEventListener('room', (e) => {
  if (config.modules.chat.thirdPartyEmotes) emotes.loadChannel(e.detail.roomId, e.detail.channel);
});

toolbar.querySelector('[data-action="done"]').onclick = () => api.setEditMode(false);
toolbar.querySelector('[data-action="reset"]').onclick = () => api.resetLayout();
toolbar.querySelector('[data-action="settings"]').onclick = () => api.showSettings();

window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && editMode) api.setEditMode(false);
});

window.addEventListener('resize', () => {
  layout();
  renderToolbar();
});

let rewardCaptureTarget = null;

chat.addEventListener('message', (e) => {
  if (!rewardCaptureTarget) return;
  const rewardId = e.detail?.customRewardId;
  if (!rewardId) return;
  const target = rewardCaptureTarget;
  rewardCaptureTarget = null;
  api.reportRewardCaptured({
    target,
    rewardId,
    user: e.detail.displayName || e.detail.login || '',
    text: e.detail.text || '',
  });
});

api.onConfig(applyConfig);
api.onEditMode(setEditMode);
api.onOverlayVisible((visible) => document.body.classList.toggle('overlay-hidden', !visible));
api.onCommand((name, payload) => {
  if (name === 'reward:capture:start') rewardCaptureTarget = payload?.target || null;
  else if (name === 'reward:capture:cancel') rewardCaptureTarget = null;
  else if (name.startsWith('video:')) instances.get('video')?.command(name, payload);
  else if (name.startsWith('youtube:')) instances.get('youtube')?.command(name, payload);
  else if (name.startsWith('image:')) instances.get('subImage')?.command(name, payload);
  else if (name.startsWith('spotify:')) instances.get('spotify')?.command(name, payload);
});

(async () => {
  applyConfig(await api.getConfig());
  setEditMode(await api.getEditMode());
  document.body.classList.toggle('overlay-hidden', !(await api.getOverlayVisible()));
})();
