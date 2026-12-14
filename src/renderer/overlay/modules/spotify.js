import {
  canRequestSpotify,
  extractSpotifyQuery,
  roleLevel,
  SpotifyRequestTracker,
} from '../lib/spotify-requests.js';

const ERROR_LABELS = {
  not_connected: 'Spotify non connecté (voir Réglages)',
  premium_required: 'Spotify Premium requis pour la file',
  no_device: 'aucun appareil Spotify actif',
  not_found: 'morceau introuvable sur Spotify',
  too_long: 'morceau trop long',
  explicit: 'morceaux explicites désactivés',
  rate_limit: 'limite Spotify atteinte, réessaie',
  timeout: 'Spotify ne répond pas',
  empty_query: 'titre manquant',
  failed: "impossible d'ajouter le morceau",
};

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function formatMs(ms) {
  if (!Number.isFinite(ms) || ms < 0) return '0:00';
  const totalSec = Math.floor(ms / 1000);
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export default {
  id: 'spotify',
  label: 'Spotify',

  create(root, ctx) {
    root.classList.add('spotify-module');

    const toasts = el('div', 'spotify-toasts');

    const placeholder = el('div', 'spotify-placeholder');
    placeholder.append(
      el('div', 'ph-icon spotify-icon', '♫'),
      el('div', 'ph-text', 'Lecteur Spotify'),
      el('div', 'ph-sub', "La musique Spotify en cours s'affichera ici"),
    );

    const card = el('div', 'spotify-card');
    const artWrap = el('div', 'spotify-art-wrap');
    const artFallback = el('div', 'spotify-art-fallback', '♫');
    const art = el('img', 'spotify-art');
    art.alt = '';
    const eq = el('div', 'spotify-eq');
    eq.append(el('span'), el('span'), el('span'));
    artWrap.append(artFallback, art, eq);

    const meta = el('div', 'spotify-meta');
    const topRow = el('div', 'spotify-top');
    const title = el('div', 'spotify-title');
    const requester = el('span', 'spotify-requester');
    requester.hidden = true;
    topRow.append(title, requester);

    const artist = el('div', 'spotify-artist');

    const bottomRow = el('div', 'spotify-bottom');
    const progress = el('div', 'spotify-progress');
    const progressBar = el('div', 'bar');
    progress.append(progressBar);
    const timeLabel = el('span', 'spotify-time');
    bottomRow.append(progress, timeLabel);

    meta.append(topRow, artist, bottomRow);
    card.append(artWrap, meta);

    root.append(toasts, placeholder, card);

    let cfg = null;
    let editing = false;
    let spotifyState = null;
    let lastCover = '';
    let tickTimer = null;
    const tracker = new SpotifyRequestTracker();

    function toast(text, kind = 'ok') {
      if (kind === 'ok' && cfg && cfg.showToast === false) return;
      const t = el('div', `spotify-toast ${kind}`, text);
      toasts.append(t);
      while (toasts.childElementCount > 3) toasts.firstElementChild.remove();
      setTimeout(() => {
        t.classList.add('fading');
        setTimeout(() => t.remove(), 500);
      }, 5500);
    }

    function updateProgress() {
      const pb = spotifyState?.playback;
      const track = pb?.track;
      if (!track || !track.durationMs) {
        progressBar.style.width = '0%';
        timeLabel.textContent = '';
        return;
      }
      const elapsed = pb.playing ? Date.now() - (pb.fetchedAt || Date.now()) : 0;
      const pos = Math.min(track.durationMs, Math.max(0, (pb.progressMs || 0) + elapsed));
      progressBar.style.width = `${Math.min(100, (pos / track.durationMs) * 100).toFixed(2)}%`;
      timeLabel.textContent = `${formatMs(pos)} / ${formatMs(track.durationMs)}`;
    }

    function renderPlayback() {
      const pb = spotifyState?.playback;
      const track = pb?.track || null;
      const visible = !!track && (pb.playing || !cfg?.hideWhenPaused);

      root.classList.toggle('has-track', visible);
      root.classList.toggle('playing', visible && !!pb?.playing);
      root.classList.toggle('paused', visible && !pb?.playing);

      if (!track) {
        clearInterval(tickTimer);
        tickTimer = null;
        return;
      }

      title.textContent = track.name;
      artist.textContent = track.artists || track.album || 'Spotify';

      const reqName = tracker.getRequester(track.id);
      if (reqName) {
        requester.textContent = `par ${reqName}`;
        requester.hidden = false;
      } else {
        requester.hidden = true;
      }

      if (track.cover && track.cover !== lastCover) {
        lastCover = track.cover;
        art.src = track.cover;
        art.hidden = false;
      } else if (!track.cover) {
        lastCover = '';
        art.removeAttribute('src');
        art.hidden = true;
      }

      updateProgress();
      clearInterval(tickTimer);
      tickTimer = null;
      if (pb.playing) {
        tickTimer = setInterval(updateProgress, 250);
      }
    }

    async function enqueueQuery(query, user, { isMod = false } = {}) {
      if (!spotifyState?.connected) {
        toast(ERROR_LABELS.not_connected, 'warn');
        return;
      }

      const directIdMatch = /(?:track\/|spotify:track:)([A-Za-z0-9]{22})/i.exec(query);
      if (!isMod && directIdMatch && tracker.isDuplicate(directIdMatch[1], spotifyState?.playback?.track?.id)) {
        toast(`${user.displayName} : ce morceau vient déjà d'être demandé`, 'warn');
        return;
      }

      const res = await ctx.api.spotifyQueue(query);
      if (!res?.ok) {
        const label = ERROR_LABELS[res?.error] || res?.detail || 'erreur';
        toast(`Spotify (${user.displayName}) : ${label}`, 'error');
        return;
      }

      const { track } = res;
      tracker.recordQueued(track, user);
      renderPlayback();
      const artistSuffix = track.artists ? ` — ${track.artists}` : '';
      toast(`♫ ${user.displayName} a ajouté « ${track.name}${artistSuffix} »`, 'ok');
      ctx.statusChanged();
    }

    async function handleChatMessage(msg) {
      if (!cfg) return;
      const text = msg.text.trim();
      const lower = text.toLowerCase();
      const isMod = roleLevel(msg.roles) >= 3;

      if (isMod && cfg.skipCommand && lower === cfg.skipCommand.toLowerCase()) {
        const res = await ctx.api.spotifySkip();
        if (res?.ok) toast('⏭ Musique Spotify passée', 'ok');
        else toast(`Skip Spotify : ${ERROR_LABELS[res?.error] || 'erreur'}`, 'error');
        return;
      }

      const query = extractSpotifyQuery(text, {
        command: cfg.command,
        allowDirectLinks: !!cfg.allowDirectLinks,
      });
      if (!query) return;

      const user = { login: msg.login, displayName: msg.displayName };
      if (!canRequestSpotify(msg.roles, cfg.permission)) {
        toast(`${user.displayName} : demandes Spotify réservées (${cfg.permission})`, 'warn');
        return;
      }

      const cd = tracker.checkCooldown(user.login, cfg.userCooldown, isMod);
      if (!cd.allowed) {
        toast(`${user.displayName} : attends encore ${cd.remainingSec}s`, 'warn');
        return;
      }

      await enqueueQuery(query, user, { isMod });
    }

    const onMessage = (e) => handleChatMessage(e.detail);
    ctx.chat.addEventListener('message', onMessage);

    const unsubState = ctx.api.onSpotifyState((next) => {
      spotifyState = next;
      renderPlayback();
    });

    ctx.api.getSpotifyState().then((initial) => {
      spotifyState = initial;
      renderPlayback();
    });

    return {
      update(next) {
        cfg = next;
        renderPlayback();
      },
      setEditMode(on) {
        editing = on;
        root.classList.toggle('editing', editing);
      },
      command(name, payload) {
        if (name === 'spotify:enqueue') {
          const query = String(payload?.query || '').trim();
          if (!query) return;
          return enqueueQuery(query, { login: '__streamer__', displayName: 'Toi' }, { isMod: true });
        }
        return undefined;
      },
      getStatus() {
        return {
          recent: tracker.getRecent(),
        };
      },
      destroy() {
        ctx.chat.removeEventListener('message', onMessage);
        unsubState?.();
        clearInterval(tickTimer);
        tracker.clear();
        root.replaceChildren();
      },
    };
  },
};
