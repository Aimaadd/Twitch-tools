const api = window.api;

const PLATFORM_LABELS = { youtube: 'YouTube', tiktok: 'TikTok', instagram: 'Instagram', x: 'X' };
const IMAGE_REASON_LABELS = {
  sub: 'Nouveau Sub',
  resub: 'Resub',
  subgift: 'Subgift',
  submysterygift: 'Subgifts',
  recipient: 'Sub reçu',
  points: 'Points de chaîne',
  gift: 'Offert',
  test: 'Test',
};
const IMAGE_PROVIDERS = {
  pollinations: {
    defaultModel: 'flux',
    hint: 'Service gratuit. Clé API optionnelle (recommandée via enter.pollinations.ai pour des limites plus élevées).',
  },
  openai: {
    defaultModel: 'gpt-image-1',
    hint: 'Nécessite une clé API OpenAI (sk-…). Modèles conseillés : gpt-image-1, gpt-image-1-mini, dall-e-3.',
  },
  gemini: {
    defaultModel: 'gemini-2.5-flash-image',
    hint: 'Nécessite une clé API Google AI Studio. Modèles conseillés : gemini-2.5-flash-image, imagen-3.0-generate-002.',
  },
  custom: {
    defaultModel: '',
    hint: 'Compatible avec tout endpoint REST /v1/images/generations (serveur local ComfyUI/Forge, proxy, etc.).',
  },
};
const CHAT_STATES = {
  idle: ['idle', 'Aucune chaîne configurée'],
  connecting: ['connecting', 'Connexion…'],
  connected: ['connected', 'Connecté au chat de #{channel}'],
  disconnected: ['error', 'Déconnecté — nouvelle tentative…'],
};

let config = null;
let displays = [];

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

function getPath(obj, path) {
  return path.split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

function patchFromPath(path, value) {
  return path
    .split('.')
    .reverse()
    .reduce((acc, key) => ({ [key]: acc }), value);
}

function currentDisplay() {
  return displays.find((d) => d.current) || displays[0] || { width: 1920, height: 1080 };
}

function formatOutput(input) {
  const v = Number(input.value);
  switch (input.dataset.format) {
    case 'px':
      return `${v}px`;
    case 'ratio':
      return `${Math.round(v * 100)}%`;
    case 'percent':
      return `${v}%`;
    default:
      return String(v);
  }
}

function readInput(input) {
  if (input.type === 'checkbox') return input.checked;
  if (input.dataset.type === 'list') {
    return input.value.split(/[\n,]/).map((s) => s.trim()).filter(Boolean);
  }
  if (input.type === 'number' || input.type === 'range' || input.dataset.type === 'number') {
    const n = Number(input.value);
    return Number.isFinite(n) ? n : 0;
  }
  return input.value.trim();
}

function writeInput(input, value) {
  if (document.activeElement === input && input.type !== 'range' && input.type !== 'checkbox') return;
  if (input.tagName === 'SELECT' && value == null) return;
  if (input.type === 'checkbox') input.checked = !!value;
  else if (input.dataset.type === 'list') input.value = (value || []).join('\n');
  else input.value = value ?? '';
  const out = $(`output[data-for="${input.dataset.path}"]`);
  if (out) out.textContent = formatOutput(input);
}

// --- Rendering ---------------------------------------------------------

function renderConfig() {
  for (const input of $$('[data-path]')) writeInput(input, getPath(config, input.dataset.path));
  renderRects();
  renderVisibilityDependent();
}

function renderRects() {
  const d = currentDisplay();
  for (const grid of $$('[data-rect]')) {
    const rect = config.modules[grid.dataset.rect]?.rect;
    if (!rect) continue;
    for (const input of $$('input', grid)) {
      if (document.activeElement === input) continue;
      const key = input.dataset.key;
      const total = key === 'x' || key === 'w' ? d.width : d.height;
      input.value = Math.round(rect[key] * total);
    }
  }
}

function renderDisplays() {
  const select = $('#display-select');
  select.replaceChildren(
    ...displays.map((d) => {
      const opt = document.createElement('option');
      opt.value = d.id;
      opt.textContent = `${d.label}${d.primary ? ' (principal)' : ''} — ${d.width} × ${d.height}`;
      return opt;
    }),
  );
  const d = currentDisplay();
  select.value = String(d.id ?? '');
  $('#resolution-info').replaceChildren(
    pill(`Résolution : ${d.width} × ${d.height}`),
    pill(`Mise à l'échelle Windows : ${Math.round((d.scaleFactor || 1) * 100)}%`),
  );
  for (const unit of $$('.unit')) unit.textContent = `en pixels de l'écran (${d.width} × ${d.height})`;
  renderRects();
}

function pill(text) {
  const span = document.createElement('span');
  span.className = 'pill';
  span.textContent = text;
  return span;
}

function renderVisibilityDependent() {
  const commandInput = $('[data-path="modules.video.command"]');
  commandInput.disabled = config.modules.video.trigger !== 'command';

  const imgCfg = config.modules.subImage || {};
  const provider = IMAGE_PROVIDERS[imgCfg.provider] || IMAGE_PROVIDERS.pollinations;
  const hint = $('#img-provider-hint');
  if (hint) hint.textContent = provider.hint;
  const modelInput = $('#img-model');
  if (modelInput) modelInput.placeholder = provider.defaultModel || 'Nom du modèle';
  const customField = $('#img-custom-endpoint-field');
  if (customField) customField.hidden = imgCfg.provider !== 'custom';
}

function renderChatStatus(status) {
  const [cls, label] = CHAT_STATES[status?.chat] || CHAT_STATES.idle;
  const el = $('#chat-status');
  el.className = `chat-status ${cls}`;
  $('.label', el).textContent = label.replace('{channel}', status?.channel || '');
}

function renderQueue(status) {
  const video = status?.video;
  const now = $('#now-playing');
  const current = video?.current;
  if (current) {
    now.className = 'now-playing';
    now.replaceChildren();
    const badge = document.createElement('span');
    badge.className = `platform-badge ${current.platform}`;
    badge.textContent = PLATFORM_LABELS[current.platform];
    const title = document.createElement('div');
    title.className = 'np-title';
    title.textContent = current.title || current.url;
    const meta = document.createElement('div');
    meta.className = 'np-meta';
    meta.textContent = `demandé par ${current.user}${current.paused ? ' · en pause' : ''}`;
    now.append(badge, title, meta);
  } else {
    now.className = 'now-playing empty';
    now.textContent = video ? 'Rien en lecture' : 'Module vidéo désactivé';
  }
  $('#btn-pause').textContent = current?.paused ? 'Reprendre' : 'Pause';

  const list = $('#queue-list');
  const items = (video?.queue || []).filter((i) => i.state !== 'failed');
  $('#queue-count').textContent = items.length ? `(${items.length})` : '';
  list.replaceChildren(
    ...items.map((item) => {
      const li = document.createElement('li');
      const dot = document.createElement('span');
      dot.className = `platform-dot ${item.platform}`;
      const text = document.createElement('span');
      text.className = 'q-text';
      text.textContent = item.title || item.url;
      const user = document.createElement('span');
      user.className = 'q-user';
      user.textContent = item.state === 'downloading' ? `${item.user} · chargement…` : item.user;
      const remove = document.createElement('button');
      remove.className = 'icon';
      remove.title = 'Retirer';
      remove.textContent = '×';
      remove.onclick = () => api.command('video:remove', { id: item.id });
      li.append(dot, text, user, remove);
      return li;
    }),
  );
  if (!items.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = 'La file est vide';
    list.append(li);
  }
}

function renderSubImages(status) {
  const sub = status?.subImage;
  const now = $('#img-now-showing');
  const current = sub?.current;
  if (current) {
    now.className = 'now-playing';
    now.replaceChildren();
    const badge = document.createElement('span');
    badge.className = `platform-badge ${current.reason || 'sub'}`;
    badge.textContent = IMAGE_REASON_LABELS[current.reason] || 'Sub';
    const title = document.createElement('div');
    title.className = 'np-title';
    title.textContent = `« ${current.prompt} »`;
    const meta = document.createElement('div');
    meta.className = 'np-meta';
    meta.textContent = `${current.user}${current.remainingSec ? ` · ${current.remainingSec}s` : ''}`;
    now.append(badge, title, meta);
  } else {
    now.className = 'now-playing empty';
    now.textContent = sub ? 'Aucune image affichée' : 'Module Images IA désactivé';
  }

  const creditsList = $('#img-credits-list');
  const credits = sub?.credits || [];
  $('#img-credits-count').textContent = credits.length ? `(${credits.length})` : '';
  creditsList.replaceChildren(
    ...credits.map((c) => {
      const li = document.createElement('li');
      const text = document.createElement('span');
      text.className = 'q-text';
      text.textContent = `${c.displayName} (${c.count})`;
      const reason = document.createElement('span');
      reason.className = 'q-user';
      reason.textContent = IMAGE_REASON_LABELS[c.reason] || 'Sub';
      const remove = document.createElement('button');
      remove.className = 'icon';
      remove.title = 'Retirer le crédit';
      remove.textContent = '×';
      remove.onclick = () => api.command('image:revoke-credit', { login: c.login });
      li.append(text, reason, remove);
      return li;
    }),
  );
  if (!credits.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = 'Aucun crédit en attente';
    creditsList.append(li);
  }

  const queueList = $('#img-queue-list');
  const items = sub?.queue || [];
  $('#img-queue-count').textContent = items.length ? `(${items.length})` : '';
  queueList.replaceChildren(
    ...items.map((item) => {
      const li = document.createElement('li');
      const text = document.createElement('span');
      text.className = 'q-text';
      text.textContent = item.prompt;
      const user = document.createElement('span');
      user.className = 'q-user';
      user.textContent = item.state === 'generating' ? `${item.user} · génération…` : item.user;
      const remove = document.createElement('button');
      remove.className = 'icon';
      remove.title = 'Retirer';
      remove.textContent = '×';
      remove.onclick = () => api.command('image:remove', { id: item.id });
      li.append(text, user, remove);
      return li;
    }),
  );
  if (!items.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = 'Aucune image en attente';
    queueList.append(li);
  }
}

function renderSpotifyState(state) {
  const statusEl = $('#spotify-auth-status');
  const connectBtn = $('#btn-spotify-connect');
  const disconnectBtn = $('#btn-spotify-disconnect');
  const redirectInput = $('#spotify-redirect-uri');

  if (state?.redirectUri && redirectInput) redirectInput.value = state.redirectUri;

  if (state?.connected) {
    const name = state.user?.displayName || 'Compte connecté';
    const plan = state.user?.product === 'premium' ? 'Premium' : state.user?.product ? state.user.product : '';
    const isFree = state.user?.product && state.user.product !== 'premium';
    statusEl.className = `ytdlp-status ${isFree ? 'busy' : 'ok'}`;
    statusEl.textContent = isFree
      ? `Connecté : ${name} (compte gratuit — Premium requis pour la file)`
      : `Connecté à Spotify : ${name}${plan ? ` (${plan})` : ''}`;
    connectBtn.textContent = 'Reconnecter Spotify';
    disconnectBtn.hidden = false;
  } else if (state?.authState === 'authorizing') {
    statusEl.className = 'ytdlp-status busy';
    statusEl.textContent = state.authMessage || 'Connexion en cours dans le navigateur…';
    connectBtn.textContent = 'Connecter Spotify';
    disconnectBtn.hidden = true;
  } else if (state?.authState === 'error') {
    statusEl.className = 'ytdlp-status error';
    statusEl.textContent = state.authMessage || 'Erreur de connexion Spotify';
    connectBtn.textContent = 'Connecter Spotify';
    disconnectBtn.hidden = true;
  } else {
    statusEl.className = 'ytdlp-status';
    statusEl.textContent = 'Non connecté';
    connectBtn.textContent = 'Connecter Spotify';
    disconnectBtn.hidden = true;
  }

  const np = $('#spotify-now-playing');
  const pb = state?.playback;
  if (!state?.connected) {
    np.className = 'now-playing empty';
    np.textContent = 'Spotify non connecté';
  } else if (pb?.track) {
    np.className = 'now-playing';
    np.replaceChildren();
    const row = document.createElement('div');
    row.className = 'spotify-np-row';
    if (pb.track.cover) {
      const img = document.createElement('img');
      img.className = 'spotify-np-cover';
      img.src = pb.track.cover;
      img.alt = '';
      row.append(img);
    }
    const info = document.createElement('div');
    info.className = 'spotify-np-info';
    const badge = document.createElement('span');
    badge.className = 'platform-badge spotify';
    badge.textContent = pb.playing ? '♫ En lecture' : '⏸ En pause';
    const title = document.createElement('div');
    title.className = 'np-title';
    title.textContent = pb.track.name;
    const meta = document.createElement('div');
    meta.className = 'np-meta';
    meta.textContent = pb.track.artists || pb.track.album || 'Spotify';
    info.append(badge, title, meta);
    row.append(info);
    np.append(row);
  } else {
    np.className = 'now-playing empty';
    np.textContent = 'Rien en lecture sur Spotify';
  }
}

function renderSpotifyRecent(status) {
  const list = $('#spotify-recent-list');
  const items = status?.spotify?.recent || [];
  $('#spotify-recent-count').textContent = items.length ? `(${items.length})` : '';
  list.replaceChildren(
    ...items.map((item) => {
      const li = document.createElement('li');
      const text = document.createElement('span');
      text.className = 'q-text';
      text.textContent = item.artists ? `${item.name} — ${item.artists}` : item.name;
      const user = document.createElement('span');
      user.className = 'q-user';
      user.textContent = item.user;
      li.append(text, user);
      return li;
    }),
  );
  if (!items.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = 'Aucune demande récente';
    list.append(li);
  }
}

function renderYtdlp(status) {
  const el = $('#ytdlp-status');
  const map = {
    ready: ['ok', `yt-dlp prêt (version ${status.version})`],
    installing: ['busy', status.message || 'Installation…'],
    error: ['error', status.message || 'Erreur'],
    unknown: ['busy', 'Vérification de yt-dlp…'],
  };
  const [cls, text] = map[status?.state] || map.unknown;
  el.className = `ytdlp-status ${cls}`;
  el.textContent = text;
}

function renderHotkeyErrors(errors) {
  for (const input of $$('.hotkey')) {
    const key = input.dataset.path.split('.')[1];
    const bad = errors.includes(key);
    input.classList.toggle('invalid', bad);
    input.title = bad ? 'Raccourci invalide ou déjà utilisé par une autre application' : '';
  }
}

function renderEditMode(on) {
  $('#btn-edit').textContent = on ? 'Terminer le placement' : 'Placer les modules';
}

function renderOverlayVisible(visible) {
  $('#btn-visible').textContent = visible ? "Masquer l'overlay" : "Afficher l'overlay";
}

// --- Inputs ------------------------------------------------------------

async function save(path, value) {
  config = await api.patchConfig(patchFromPath(path, value));
}

for (const input of $$('[data-path]')) {
  if (input.classList.contains('hotkey')) continue;
  const evt = input.type === 'range' ? 'input' : 'change';
  input.addEventListener(evt, () => {
    const out = $(`output[data-for="${input.dataset.path}"]`);
    if (out) out.textContent = formatOutput(input);
    save(input.dataset.path, readInput(input));
  });
}

for (const grid of $$('[data-rect]')) {
  for (const input of $$('input', grid)) {
    input.addEventListener('change', () => {
      const id = grid.dataset.rect;
      const d = currentDisplay();
      const rect = { ...config.modules[id].rect };
      const key = input.dataset.key;
      const total = key === 'x' || key === 'w' ? d.width : d.height;
      rect[key] = Math.max(0, Number(input.value) || 0) / total;
      rect.w = Math.min(1, Math.max(rect.w, 80 / d.width));
      rect.h = Math.min(1, Math.max(rect.h, 80 / d.height));
      rect.x = Math.min(rect.x, 1 - rect.w);
      rect.y = Math.min(rect.y, 1 - rect.h);
      save(`modules.${id}.rect`, rect);
    });
  }
}

const KEY_NAMES = {
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Space: 'Space',
  Enter: 'Enter',
  Tab: 'Tab',
  Insert: 'Insert',
  Delete: 'Delete',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  Pause: 'Pause',
  ScrollLock: 'Scrolllock',
};

function acceleratorFromEvent(e) {
  if (['Control', 'Shift', 'Alt', 'Meta', 'AltGraph'].includes(e.key)) return null;
  let key = null;
  if (/^Key[A-Z]$/.test(e.code)) key = e.code.slice(3);
  else if (/^Digit\d$/.test(e.code)) key = e.code.slice(5);
  else if (/^F\d{1,2}$/.test(e.code)) key = e.code;
  else if (/^Numpad\d$/.test(e.code)) key = `num${e.code.slice(6)}`;
  else if (KEY_NAMES[e.code]) key = KEY_NAMES[e.code];
  if (!key) return null;
  const mods = [];
  if (e.ctrlKey) mods.push('Control');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  if (e.metaKey) mods.push('Super');
  return [...mods, key].join('+');
}

for (const input of $$('.hotkey')) {
  input.addEventListener('keydown', (e) => {
    e.preventDefault();
    if ((e.key === 'Backspace' || e.key === 'Escape') && !e.ctrlKey && !e.altKey && !e.shiftKey) {
      input.value = '';
      save(input.dataset.path, '');
      return;
    }
    const accel = acceleratorFromEvent(e);
    if (!accel) return;
    input.value = accel;
    save(input.dataset.path, accel);
  });
}

// --- Buttons -----------------------------------------------------------

for (const tab of $$('.tab')) {
  tab.addEventListener('click', () => {
    $$('.tab').forEach((t) => t.classList.toggle('active', t === tab));
    $$('.panel').forEach((p) => p.classList.toggle('active', p.dataset.panel === tab.dataset.tab));
  });
}

$('#btn-edit').onclick = () => api.command('edit-mode:toggle');
$('#btn-edit-2').onclick = () => api.setEditMode(true);
$('#btn-visible').onclick = () => api.command('overlay:toggle');
$('#btn-reset-layout').onclick = async () => {
  config = await api.resetLayout();
  renderConfig();
};
$('#btn-pause').onclick = () => api.command('video:pause');
$('#btn-skip').onclick = () => api.command('video:skip');
$('#btn-clear').onclick = () => api.command('video:clear');
$('#btn-ytdlp-update').onclick = () => api.updateYtdlp();
$('#test-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const url = $('#test-url').value.trim();
  if (!url) return;
  api.command('video:enqueue', { url });
  $('#test-url').value = '';
});

$('#btn-img-skip').onclick = () => api.command('image:skip');
$('#btn-img-clear').onclick = () => api.command('image:clear');
$('#btn-img-sim-sub').onclick = () => api.command('image:simulate-sub', { user: 'ViewerTest', kind: 'sub' });
$('#test-image-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const prompt = $('#test-image-prompt').value.trim();
  if (!prompt) return;
  api.command('image:test', { prompt });
  $('#test-image-prompt').value = '';
});

$('#grant-credit-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const user = $('#grant-credit-user').value.trim().replace(/^@+/, '');
  const count = Math.max(1, Math.min(20, Number($('#grant-credit-count').value) || 1));
  if (!user) return;
  api.command('image:grant-credit', { user, count });
  $('#grant-credit-user').value = '';
  $('#grant-credit-count').value = '1';
});

$('#btn-toggle-apikey').onclick = () => {
  const input = $('#img-api-key');
  const shown = input.type === 'text';
  input.type = shown ? 'password' : 'text';
  $('#btn-toggle-apikey').textContent = shown ? 'Afficher' : 'Masquer';
};

$('#img-provider-select').addEventListener('change', (e) => {
  const nextProvider = e.target.value;
  const knownDefaults = new Set(Object.values(IMAGE_PROVIDERS).map((p) => p.defaultModel));
  const currentModel = config?.modules?.subImage?.model || '';
  if (!currentModel || knownDefaults.has(currentModel)) {
    const suggested = IMAGE_PROVIDERS[nextProvider]?.defaultModel || '';
    save('modules.subImage.model', suggested);
  }
});

$('#btn-copy-redirect').onclick = async () => {
  const uri = $('#spotify-redirect-uri').value;
  try {
    await navigator.clipboard.writeText(uri);
    const btn = $('#btn-copy-redirect');
    btn.textContent = 'Copié !';
    setTimeout(() => (btn.textContent = 'Copier'), 1500);
  } catch {
    $('#spotify-redirect-uri').select();
  }
};

$('#btn-spotify-connect').onclick = async () => {
  const clientId = $('#spotify-client-id').value.trim();
  if (clientId && clientId !== config?.modules?.spotify?.clientId) {
    await save('modules.spotify.clientId', clientId);
  }
  const res = await api.spotifyConnect(clientId);
  if (!res?.ok) {
    const statusEl = $('#spotify-auth-status');
    statusEl.className = 'ytdlp-status error';
    statusEl.textContent = res?.message || 'Impossible de lancer la connexion Spotify.';
  }
};

$('#btn-spotify-disconnect').onclick = () => api.spotifyDisconnect();
$('#btn-spotify-skip').onclick = () => api.command('spotify:skip');
$('#test-spotify-form').addEventListener('submit', (e) => {
  e.preventDefault();
  const query = $('#test-spotify-query').value.trim();
  if (!query) return;
  api.command('spotify:enqueue', { query });
  $('#test-spotify-query').value = '';
});

// --- Updater -----------------------------------------------------------

function renderUpdaterState(state) {
  if (!state) return;
  const pillEl = $('#app-version-pill');
  if (pillEl && state.currentVersion) pillEl.textContent = `v${state.currentVersion}`;

  const statusEl = $('#updater-status');
  const clsMap = {
    'up-to-date': 'ok',
    downloaded: 'ok',
    available: 'busy',
    checking: 'busy',
    downloading: 'busy',
    error: 'error',
  };
  statusEl.className = `ytdlp-status ${clsMap[state.status] || ''}`.trim();
  statusEl.textContent = state.message || 'Prêt';

  const checkBtn = $('#btn-update-check');
  const downloadBtn = $('#btn-update-download');
  const installBtn = $('#btn-update-install');

  checkBtn.disabled = state.status === 'checking' || state.status === 'downloading' || state.status === 'dev';
  downloadBtn.hidden = state.status !== 'available';
  installBtn.hidden = state.status !== 'downloaded';
}

$('#btn-update-check').onclick = () => api.checkForUpdates();
$('#btn-update-download').onclick = () => api.downloadUpdate();
$('#btn-update-install').onclick = () => api.installUpdate();

// --- Channel Points Reward Capture -------------------------------------

let capturingTarget = null;

function setCaptureUi(target, statusText = '') {
  capturingTarget = target;
  for (const btn of $$('[data-capture-reward]')) {
    const active = btn.dataset.captureReward === target;
    btn.classList.toggle('capturing', active);
    btn.textContent = active ? 'Annuler' : 'Détecter';
  }
  for (const label of $$('[data-capture-status]')) {
    if (label.dataset.captureStatus === target) {
      label.textContent = statusText || 'En écoute… Utilise ta récompense (avec texte) une fois dans le chat Twitch.';
    } else if (!target) {
      if (statusText && label.dataset.lastCaptured === '1') {
        label.dataset.lastCaptured = '';
      } else if (!label.textContent.startsWith('✓')) {
        label.textContent = '';
      }
    }
  }
}

for (const btn of $$('[data-capture-reward]')) {
  btn.addEventListener('click', () => {
    const target = btn.dataset.captureReward;
    if (capturingTarget === target) {
      api.command('reward:capture:cancel');
      setCaptureUi(null);
    } else {
      api.command('reward:capture:start', { target });
      setCaptureUi(target);
    }
  });
}

api.onRewardCaptured((info) => {
  const target = info?.target;
  setCaptureUi(null);
  const label = $(`[data-capture-status="${target}"]`);
  if (label) {
    label.textContent = `✓ Récompense détectée (${info.rewardId})${info.user ? ` via ${info.user}` : ''}`;
  }
});

// --- Wiring ------------------------------------------------------------

api.onConfig((next) => {
  config = next;
  renderConfig();
});
api.onDisplays((list) => {
  displays = list;
  renderDisplays();
});
api.onStatus((status) => {
  renderChatStatus(status);
  renderQueue(status);
  renderSubImages(status);
  renderSpotifyRecent(status);
});
api.onSpotifyState(renderSpotifyState);
api.onUpdaterState(renderUpdaterState);
api.onYtdlpStatus(renderYtdlp);
api.onHotkeyErrors(renderHotkeyErrors);
api.onEditMode(renderEditMode);
api.onOverlayVisible(renderOverlayVisible);

(async () => {
  [config, displays] = await Promise.all([api.getConfig(), api.getDisplays()]);
  renderDisplays();
  renderConfig();
  const status = await api.getStatus();
  renderChatStatus(status);
  renderQueue(status);
  renderSubImages(status);
  renderSpotifyRecent(status);
  renderSpotifyState(await api.getSpotifyState());
  renderUpdaterState(await api.getUpdaterState());
  renderYtdlp(await api.getYtdlpStatus());
  renderHotkeyErrors(await api.getHotkeyErrors());
  renderEditMode(await api.getEditMode());
  renderOverlayVisible(await api.getOverlayVisible());
})();
