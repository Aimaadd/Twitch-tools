import { formatWatchTime, parseYouTubeUrl } from '../overlay/lib/youtube-watch.js';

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

let ytScrubbing = false;
let ytLocalError = '';

function renderYtFeedback(text, kind = 'error') {
  for (const id of ['#yt-watch-feedback', '#yt-aside-feedback']) {
    const el = $(id);
    if (!el) continue;
    if (!text) {
      el.hidden = true;
      el.textContent = '';
    } else {
      el.className = `yt-feedback ${kind}`;
      el.textContent = text;
      el.hidden = false;
    }
  }
}

function setYtFeedback(text, kind = 'error') {
  ytLocalError = text || '';
  renderYtFeedback(ytLocalError, kind);
}

function buildYtNowCard(target, current, moduleActive, muted) {
  if (!target) return;
  if (current) {
    target.className = 'now-playing';
    target.replaceChildren();
    const row = document.createElement('div');
    row.className = 'spotify-np-row';
    if (current.thumbnail) {
      const img = document.createElement('img');
      img.className = 'yt-np-thumb';
      img.src = current.thumbnail;
      img.alt = '';
      row.append(img);
    }
    const info = document.createElement('div');
    info.className = 'spotify-np-info';
    const badge = document.createElement('span');
    badge.className = 'platform-badge youtube';
    badge.textContent = current.paused ? '⏸ En pause' : current.isLive ? '● En direct' : '▶ YouTube';
    const title = document.createElement('div');
    title.className = 'np-title';
    title.textContent = current.title || current.url;
    const metaParts = [];
    if (current.author) metaParts.push(current.author);
    if (current.duration > 0) metaParts.push(`${formatWatchTime(current.currentTime)} / ${formatWatchTime(current.duration)}`);
    else if (current.currentTime > 0) metaParts.push(formatWatchTime(current.currentTime));
    if (muted) metaParts.push('muet');
    const meta = document.createElement('div');
    meta.className = 'np-meta';
    meta.textContent = metaParts.join(' · ') || 'Lecture en cours';
    info.append(badge, title, meta);
    row.append(info);
    target.append(row);
  } else {
    target.className = 'now-playing empty';
    target.textContent = moduleActive ? 'Aucune vidéo YouTube en cours' : 'Lecteur YouTube désactivé';
  }
}

function renderYouTubeWatch(status) {
  const yt = status?.youtube;
  const current = yt?.current || null;
  const muted = yt ? !!yt.muted : !!config?.modules?.youtube?.muted;

  buildYtNowCard($('#yt-now-watching'), current, !!yt, muted);
  buildYtNowCard($('#yt-aside-now'), current, !!yt, muted);

  renderYtFeedback(ytLocalError || yt?.error || '', 'error');

  const slider = $('#yt-seek-slider');
  const curLabel = $('#yt-time-cur');
  const durLabel = $('#yt-time-dur');
  if (slider && curLabel && durLabel) {
    const dur = current?.duration || 0;
    const cur = current?.currentTime || 0;
    const canSeek = !!current && dur > 0 && !current.isLive;
    slider.disabled = !canSeek;
    if (!ytScrubbing) {
      slider.max = String(Math.max(1, Math.floor(dur)));
      slider.value = String(canSeek ? Math.min(Math.floor(dur), Math.floor(cur)) : 0);
      curLabel.textContent = current ? formatWatchTime(cur) : '0:00';
    }
    durLabel.textContent = current?.isLive ? 'LIVE' : formatWatchTime(dur);
  }

  const hasCurrent = !!current;
  const queue = yt?.queue || [];
  const pauseText = current?.paused ? 'Reprendre' : 'Pause';
  $('#btn-yt-pause').textContent = pauseText;
  $('#btn-yt-aside-pause').textContent = pauseText;
  $('#btn-yt-mute').textContent = muted ? 'Son coupé' : 'Muet';

  for (const id of ['#btn-yt-back', '#btn-yt-pause', '#btn-yt-fwd', '#btn-yt-stop', '#btn-yt-aside-back', '#btn-yt-aside-pause', '#btn-yt-aside-fwd', '#btn-yt-aside-stop']) {
    const btn = $(id);
    if (btn) btn.disabled = !hasCurrent;
  }
  const nextBtn = $('#btn-yt-next');
  if (nextBtn) nextBtn.disabled = !queue.length;

  const qList = $('#yt-queue-list');
  $('#yt-queue-count').textContent = queue.length ? `(${queue.length})` : '';
  qList.replaceChildren(
    ...queue.map((item) => {
      const li = document.createElement('li');
      const dot = document.createElement('span');
      dot.className = 'platform-dot youtube';
      const text = document.createElement('span');
      text.className = 'q-text';
      text.textContent = item.title || item.url;
      const playNow = document.createElement('button');
      playNow.type = 'button';
      playNow.className = 'icon play-icon';
      playNow.title = 'Regarder maintenant';
      playNow.textContent = '▶';
      playNow.onclick = () => {
        setYtFeedback('');
        api.command('youtube:play', { id: item.id });
      };
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'icon';
      remove.title = 'Retirer';
      remove.textContent = '×';
      remove.onclick = () => api.command('youtube:remove', { id: item.id });
      li.append(dot, text, playNow, remove);
      return li;
    }),
  );
  if (!queue.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = 'Aucune vidéo en attente';
    qList.append(li);
  }

  const hList = $('#yt-history-list');
  const history = yt?.history || [];
  $('#yt-history-count').textContent = history.length ? `(${history.length})` : '';
  hList.replaceChildren(
    ...history.map((item) => {
      const li = document.createElement('li');
      const dot = document.createElement('span');
      dot.className = 'platform-dot youtube';
      const text = document.createElement('span');
      text.className = 'q-text';
      text.textContent = item.title || item.url;
      const meta = document.createElement('span');
      meta.className = 'q-user';
      meta.textContent = item.duration > 0 ? formatWatchTime(item.duration) : 'YouTube';
      const replay = document.createElement('button');
      replay.type = 'button';
      replay.className = 'icon play-icon';
      replay.title = 'Regarder à nouveau';
      replay.textContent = '▶';
      replay.onclick = () => submitYouTubeWatch(item.url, 'youtube:play');
      li.append(dot, text, meta, replay);
      return li;
    }),
  );
  if (!history.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = 'Aucune vidéo récente';
    hList.append(li);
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
  const votePill = $('#spotify-vote-status');
  const votes = status?.spotify?.skipVotes;
  if (votePill) {
    if (votes && votes.count > 0) {
      votePill.textContent = `Votes skip : ${votes.count} / ${votes.required}`;
      votePill.hidden = false;
    } else {
      votePill.hidden = true;
    }
  }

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
      const minW = id === 'spotify' ? 110 : 80;
      const minH = id === 'spotify' ? 28 : 80;
      rect[key] = Math.max(0, Number(input.value) || 0) / total;
      rect.w = Math.min(1, Math.max(rect.w, minW / d.width));
      rect.h = Math.min(1, Math.max(rect.h, minH / d.height));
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
  const topBtn = $('#btn-topbar-update');

  checkBtn.disabled = state.status === 'checking' || state.status === 'downloading' || state.status === 'dev';
  downloadBtn.hidden = state.status !== 'available';
  installBtn.hidden = state.status !== 'downloaded';

  if (topBtn) {
    const ver = state.availableVersion;
    topBtn.hidden = state.status === 'dev';
    topBtn.title = state.message || 'Vérifier les mises à jour';
    if (state.status === 'available') {
      topBtn.disabled = false;
      topBtn.className = 'update-btn available';
      topBtn.textContent = ver ? `⬇ Mettre à jour (v${ver})` : '⬇ Mettre à jour';
      topBtn.onclick = () => api.downloadUpdate();
    } else if (state.status === 'downloading') {
      topBtn.disabled = true;
      topBtn.className = 'update-btn busy';
      topBtn.textContent = `Téléchargement… ${state.progress || 0}%`;
      topBtn.onclick = null;
    } else if (state.status === 'downloaded') {
      topBtn.disabled = false;
      topBtn.className = 'update-btn downloaded';
      topBtn.textContent = ver ? `↻ Installer v${ver}` : '↻ Installer';
      topBtn.onclick = () => api.installUpdate();
    } else if (state.status === 'checking') {
      topBtn.disabled = true;
      topBtn.className = 'update-btn busy';
      topBtn.textContent = 'Vérification…';
      topBtn.onclick = null;
    } else {
      topBtn.disabled = false;
      topBtn.className = 'update-btn';
      topBtn.textContent = '↻ MAJ';
      topBtn.onclick = () => api.checkForUpdates();
    }
  }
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

// --- YouTube Watch Controls --------------------------------------------

async function submitYouTubeWatch(rawUrl, commandName) {
  const url = String(rawUrl || '').trim();
  if (!url) return false;
  const parsed = parseYouTubeUrl(url);
  if (!parsed) {
    setYtFeedback('Lien non valide : seules les vidéos YouTube sont supportées (youtube.com, youtu.be, Shorts, Live).', 'error');
    return false;
  }
  setYtFeedback('');
  if (!config?.modules?.youtube?.enabled) {
    await save('modules.youtube.enabled', true);
    setTimeout(() => api.command(commandName, { url }), 120);
  } else {
    api.command(commandName, { url });
  }
  return true;
}

$('#yt-watch-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('#yt-watch-url');
  if (await submitYouTubeWatch(input.value, 'youtube:play')) input.value = '';
});

$('#btn-yt-enqueue').onclick = async () => {
  const input = $('#yt-watch-url');
  if (await submitYouTubeWatch(input.value, 'youtube:enqueue')) input.value = '';
};

$('#yt-aside-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = $('#yt-aside-url');
  if (await submitYouTubeWatch(input.value, 'youtube:play')) input.value = '';
});

$('#btn-yt-back').onclick = () => api.command('youtube:seek-by', { delta: -10 });
$('#btn-yt-pause').onclick = () => api.command('youtube:pause');
$('#btn-yt-fwd').onclick = () => api.command('youtube:seek-by', { delta: 10 });
$('#btn-yt-next').onclick = () => api.command('youtube:next');
$('#btn-yt-mute').onclick = () => api.command('youtube:toggle-mute');
$('#btn-yt-stop').onclick = () => {
  setYtFeedback('');
  api.command('youtube:stop');
};
$('#btn-yt-clear-queue').onclick = () => api.command('youtube:clear-queue');

$('#btn-yt-aside-back').onclick = () => api.command('youtube:seek-by', { delta: -10 });
$('#btn-yt-aside-pause').onclick = () => api.command('youtube:pause');
$('#btn-yt-aside-fwd').onclick = () => api.command('youtube:seek-by', { delta: 10 });
$('#btn-yt-aside-stop').onclick = () => {
  setYtFeedback('');
  api.command('youtube:stop');
};

const ytSeekSlider = $('#yt-seek-slider');
if (ytSeekSlider) {
  ytSeekSlider.addEventListener('pointerdown', () => (ytScrubbing = true));
  ytSeekSlider.addEventListener('input', () => {
    ytScrubbing = true;
    $('#yt-time-cur').textContent = formatWatchTime(Number(ytSeekSlider.value));
  });
  ytSeekSlider.addEventListener('change', () => {
    ytScrubbing = false;
    api.command('youtube:seek', { time: Number(ytSeekSlider.value) });
  });
  window.addEventListener('pointerup', () => {
    if (ytScrubbing) ytScrubbing = false;
  });
}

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
  renderYouTubeWatch(status);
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
  renderYouTubeWatch(status);
  renderSubImages(status);
  renderSpotifyRecent(status);
  renderSpotifyState(await api.getSpotifyState());
  renderUpdaterState(await api.getUpdaterState());
  renderYtdlp(await api.getYtdlpStatus());
  renderHotkeyErrors(await api.getHotkeyErrors());
  renderEditMode(await api.getEditMode());
  renderOverlayVisible(await api.getOverlayVisible());
})();
