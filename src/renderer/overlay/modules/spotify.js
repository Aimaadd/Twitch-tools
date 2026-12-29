import {
  canRequestSpotify,
  extractSpotifyQuery,
  matchesVoteSkipCommand,
  roleLevel,
  SpotifyRequestTracker,
  SpotifySkipVoteTracker,
} from '../lib/spotify-requests.js';
import { matchesChannelPointReward, REASON_LABELS, SubCreditStore } from '../lib/sub-credits.js';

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
    const votesBadge = el('span', 'spotify-votes');
    votesBadge.hidden = true;
    topRow.append(title, requester, votesBadge);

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
    const skipVotes = new SpotifySkipVoteTracker();

    function renderSkipVotes() {
      const st = skipVotes.getState(cfg?.voteSkip?.votesRequired);
      const currentId = spotifyState?.playback?.track?.id || '';
      if (cfg?.voteSkip?.enabled && st.count > 0 && currentId && currentId === st.trackId) {
        votesBadge.textContent = `⏭ ${st.count}/${st.required}`;
        votesBadge.hidden = false;
      } else {
        votesBadge.hidden = true;
      }
    }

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
      const trackChanged = skipVotes.syncTrack(track?.id || '');

      root.classList.toggle('has-track', visible);
      root.classList.toggle('playing', visible && !!pb?.playing);
      root.classList.toggle('paused', visible && !pb?.playing);

      renderSkipVotes();
      if (trackChanged) ctx.statusChanged();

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

    const subCredits = new SubCreditStore();

    async function enqueueQuery(query, user, { isMod = false, bypassDuplicate = false, creditToRefund = null } = {}) {
      const refund = () => {
        if (creditToRefund && cfg?.subCredits) {
          subCredits.grant(user.login, user.displayName, creditToRefund.reason, 1, cfg.subCredits);
        }
      };

      if (!spotifyState?.connected) {
        refund();
        toast(ERROR_LABELS.not_connected, 'warn');
        return false;
      }

      const directIdMatch = /(?:track\/|spotify:track:)([A-Za-z0-9]{22})/i.exec(query);
      if (!isMod && !bypassDuplicate && directIdMatch && tracker.isDuplicate(directIdMatch[1], spotifyState?.playback?.track?.id)) {
        refund();
        toast(`${user.displayName} : ce morceau vient déjà d'être demandé`, 'warn');
        return false;
      }

      const res = await ctx.api.spotifyQueue(query);
      if (!res?.ok) {
        refund();
        const label = ERROR_LABELS[res?.error] || res?.detail || 'erreur';
        toast(`Spotify (${user.displayName}) : ${label}`, 'error');
        return false;
      }

      const { track } = res;
      tracker.recordQueued(track, user);
      renderPlayback();
      const artistSuffix = track.artists ? ` — ${track.artists}` : '';
      toast(`♫ ${user.displayName} a ajouté « ${track.name}${artistSuffix} »`, 'ok');
      ctx.statusChanged();
      return true;
    }

    function handleNotice(notice) {
      if (!cfg?.subCredits?.enabled) return;
      const { granted, directPrompt } = subCredits.handleNotice(notice, cfg.subCredits, Date.now(), {
        extractDirect: (t) => extractSpotifyQuery(t, { command: cfg.command, allowDirectLinks: true }),
      });
      if (directPrompt) {
        enqueueQuery(
          directPrompt.prompt,
          { login: directPrompt.login, displayName: directPrompt.displayName },
          { bypassDuplicate: true, creditToRefund: directPrompt },
        );
      } else if (granted.length) {
        const cmd = (cfg.command || '!sr').trim();
        for (const g of granted) {
          const plural = g.count > 1 ? `${g.count} musiques Spotify` : '1 musique Spotify';
          toast(`♫ ${g.displayName} (${REASON_LABELS[g.reason] || 'Sub'}) : ${plural} ! Tape ${cmd} <titre ou lien>`, 'ok');
        }
      }
      if (granted.length || directPrompt) ctx.statusChanged();
    }

    async function handleChatMessage(msg) {
      if (!cfg) return;
      const text = msg.text.trim();
      const lower = text.toLowerCase();
      const isMod = roleLevel(msg.roles) >= 3;
      const user = { login: msg.login, displayName: msg.displayName };

      if (isMod && cfg.skipCommand && lower === cfg.skipCommand.toLowerCase()) {
        const res = await ctx.api.spotifySkip();
        if (res?.ok) {
          skipVotes.clear();
          renderSkipVotes();
          ctx.statusChanged();
          toast('⏭ Musique Spotify passée', 'ok');
        } else {
          toast(`Skip Spotify : ${ERROR_LABELS[res?.error] || 'erreur'}`, 'error');
        }
        return;
      }

      if (cfg.voteSkip?.enabled && matchesVoteSkipCommand(text, cfg.voteSkip.command)) {
        const perm = cfg.voteSkip.permission || 'everyone';
        if (!canRequestSpotify(msg.roles, perm)) {
          toast(`${user.displayName} : vote skip réservé (${perm})`, 'warn');
          return;
        }
        if (!spotifyState?.connected) {
          toast(ERROR_LABELS.not_connected, 'warn');
          return;
        }
        const track = spotifyState?.playback?.track;
        if (!track?.id) {
          toast('Spotify : aucun morceau en cours à passer', 'warn');
          return;
        }
        const res = skipVotes.vote(track.id, user.login, cfg.voteSkip.votesRequired);
        if (res.status === 'duplicate' || res.status === 'already_skipping' || res.status === 'invalid') {
          return;
        }
        renderSkipVotes();
        ctx.statusChanged();
        if (res.status === 'voted') {
          toast(`⏭ Vote skip : ${res.count}/${res.required} (${user.displayName})`, 'ok');
          return;
        }
        if (res.status === 'threshold_reached') {
          const skipped = await ctx.api.spotifySkip();
          if (skipped?.ok) {
            toast(`⏭ Musique passée par le chat (${res.count}/${res.required})`, 'ok');
          } else {
            skipVotes.cancelSkipping(track.id);
            toast(`Skip Spotify : ${ERROR_LABELS[skipped?.error] || 'erreur'}`, 'error');
          }
          return;
        }
      }

      // 1. Channel Points redemption (always accepted even if free chat is disabled)
      if (matchesChannelPointReward(msg, cfg.channelPoints)) {
        const query = extractSpotifyQuery(text, { command: cfg.command, allowDirectLinks: true }) || text;
        if (!query) return;
        await enqueueQuery(query, user, { bypassDuplicate: true });
        return;
      }

      // 2. Sub / Gift Sub credit redemption
      if (cfg.subCredits?.enabled && subCredits.countFor(msg.login) > 0) {
        const creditQuery = extractSpotifyQuery(text, { command: cfg.command, allowDirectLinks: true });
        if (creditQuery) {
          const credit = subCredits.consume(msg.login);
          if (credit) {
            await enqueueQuery(creditQuery, user, { bypassDuplicate: true, creditToRefund: credit });
            return;
          }
        }
      }

      // 3. Classic chat requests
      if (cfg.chatEnabled === false) return;

      const query = extractSpotifyQuery(text, {
        command: cfg.command,
        allowDirectLinks: !!cfg.allowDirectLinks,
      });
      if (!query) return;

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
    const onNotice = (e) => handleNotice(e.detail);
    const onClearChat = (e) => {
      if (e.detail.login) {
        subCredits.revokeUser(e.detail.login);
        if (skipVotes.revokeVoter(e.detail.login)) {
          renderSkipVotes();
          ctx.statusChanged();
        }
      }
    };
    ctx.chat.addEventListener('message', onMessage);
    ctx.chat.addEventListener('notice', onNotice);
    ctx.chat.addEventListener('clearchat', onClearChat);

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
        const bgOpacity = Math.min(1, Math.max(0, Number(cfg?.backgroundOpacity ?? 0.5)));
        root.style.setProperty('--spotify-bg-opacity', String(bgOpacity));
        root.classList.toggle('no-bg', bgOpacity <= 0.01);
        renderPlayback();
        renderSkipVotes();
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
          credits: subCredits.list(),
          skipVotes: skipVotes.getState(cfg?.voteSkip?.votesRequired),
        };
      },
      destroy() {
        ctx.chat.removeEventListener('message', onMessage);
        ctx.chat.removeEventListener('notice', onNotice);
        ctx.chat.removeEventListener('clearchat', onClearChat);
        unsubState?.();
        clearInterval(tickTimer);
        tracker.clear();
        skipVotes.clear();
        subCredits.clear();
        root.replaceChildren();
      },
    };
  },
};
