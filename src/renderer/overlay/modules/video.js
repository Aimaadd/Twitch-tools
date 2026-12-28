import { findVideoLinks, parseVideoLink, PLATFORM_LABELS } from '../lib/links.js';
import { FilePlayer, TikTokEmbedPlayer, YouTubePlayer } from '../lib/players.js';
import { matchesChannelPointReward, REASON_LABELS, SubCreditStore } from '../lib/sub-credits.js';
import { computeAnchorAlignment, computeFittedVideoBox, snapAspectRatio } from '../lib/video-layout.js';

const MAX_PARALLEL_DOWNLOADS = 2;
const START_TIMEOUT_MS = 30_000;

const ROLE_LEVEL = { everyone: 0, subscriber: 1, vip: 2, moderator: 3, broadcaster: 4 };

const ERROR_LABELS = {
  too_long: 'vidéo trop longue',
  unavailable: 'vidéo privée ou indisponible',
  not_embeddable: "intégration désactivée par l'auteur",
  not_found: 'vidéo introuvable',
  invalid: 'lien invalide',
  ytdlp_missing: 'yt-dlp indisponible',
  timeout: 'la vidéo ne démarre pas',
  embed_config: 'lecteur YouTube refusé',
  youtube_api: 'YouTube injoignable',
  playback: 'erreur de lecture',
  failed: 'téléchargement impossible',
};

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function formatTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) return '0:00';
  const s = Math.floor(sec);
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

function roleLevel(roles) {
  if (roles.broadcaster) return 4;
  if (roles.moderator) return 3;
  if (roles.vip) return 2;
  if (roles.subscriber) return 1;
  return 0;
}

export default {
  id: 'video',
  label: 'Vidéos',

  create(root, ctx) {
    root.classList.add('video-module');

    const card = el('div', 'video-card');
    const stage = el('div', 'video-stage');
    const info = el('div', 'video-info');
    const platformBadge = el('span', 'platform-badge');
    const title = el('span', 'video-title');
    const requester = el('span', 'video-requester');
    const pausedBadge = el('span', 'paused-badge', '⏸ Pause');
    const progress = el('div', 'video-progress');
    const progressBar = el('div', 'bar');
    const timeLabel = el('span', 'video-time');
    progress.append(progressBar);
    info.append(platformBadge, title, pausedBadge, timeLabel, requester);
    card.append(stage, progress, info);

    const queueBox = el('div', 'video-queue');
    const toasts = el('div', 'video-toasts');
    const placeholder = el('div', 'video-placeholder');
    placeholder.append(el('div', 'ph-icon', '▶'), el('div', 'ph-text', 'Zone vidéo'), el('div', 'ph-sub', 'Les liens du chat seront lus ici'));
    root.append(placeholder, card, queueBox, toasts);

    let cfg = null;
    let editing = false;
    const queue = [];
    let current = null;
    let player = null;
    let paused = false;
    let startTimer = null;
    let watchdog = null;
    let downloading = 0;
    let currentAspectRatio = null;
    const lastRequestAt = new Map();

    function fitCard() {
      if (!current || cfg?.autoResize === false || !currentAspectRatio) {
        card.style.flex = '';
        card.style.width = '';
        card.style.height = '';
        root.style.alignItems = '';
        root.style.justifyContent = '';
        return;
      }
      const containerW = root.clientWidth;
      const containerH = root.clientHeight;
      if (containerW <= 0 || containerH <= 0) return;
      const queueH = queueBox.childElementCount ? queueBox.offsetHeight + 8 : 0;
      const chromeHeight = progress.offsetHeight + info.offsetHeight;
      const box = computeFittedVideoBox({
        containerWidth: containerW,
        containerHeight: Math.max(40, containerH - queueH),
        chromeHeight,
        aspectRatio: currentAspectRatio,
      });
      if (!box) return;
      card.style.flex = 'none';
      card.style.width = `${box.cardWidth}px`;
      card.style.height = `${box.cardHeight}px`;
      const align = computeAnchorAlignment(cfg?.rect);
      root.style.alignItems = align.alignItems;
      root.style.justifyContent = align.justifyContent;
    }

    const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => fitCard()) : null;
    resizeObserver?.observe(root);
    resizeObserver?.observe(queueBox);

    function toast(text, kind = 'info') {
      const t = el('div', `video-toast ${kind}`, text);
      toasts.append(t);
      while (toasts.childElementCount > 3) toasts.firstElementChild.remove();
      setTimeout(() => {
        t.classList.add('fading');
        setTimeout(() => t.remove(), 500);
      }, 5000);
    }

    function statusChanged() {
      renderQueue();
      ctx.statusChanged();
    }

    function describe(item) {
      return {
        id: item.id,
        platform: item.platform,
        url: item.url,
        title: item.title || '',
        user: item.user.displayName,
        state: item.state,
        duration: item.duration || 0,
      };
    }

    function renderQueue() {
      root.classList.toggle('playing', !!current);
      root.classList.toggle('paused', paused);
      const pending = queue.filter((i) => i.state !== 'failed');
      queueBox.replaceChildren();
      if (!cfg?.showQueue || !pending.length) return;
      queueBox.append(el('div', 'queue-title', `À suivre (${pending.length})`));
      for (const item of pending.slice(0, 3)) {
        const row = el('div', `queue-item ${item.state}`);
        row.append(el('span', `platform-dot ${item.platform}`));
        row.append(el('span', 'queue-label', item.title || PLATFORM_LABELS[item.platform]));
        row.append(el('span', 'queue-user', item.user.displayName));
        queueBox.append(row);
      }
      fitCard();
    }

    // --- Downloads -------------------------------------------------------

    function pumpDownloads() {
      for (const item of queue) {
        if (downloading >= MAX_PARALLEL_DOWNLOADS) break;
        if (item.state !== 'queued') continue;
        download(item);
      }
    }

    async function download(item) {
      item.state = 'downloading';
      downloading++;
      statusChanged();
      let res;
      try {
        res = await ctx.api.resolveMedia(item.url);
      } catch {
        res = { ok: false, error: 'failed' };
      }
      downloading--;

      if (!queue.includes(item)) {
        if (res.ok) ctx.api.releaseMedia(res.file);
      } else if (res.ok) {
        Object.assign(item, {
          state: 'ready',
          mode: 'file',
          file: res.file,
          title: res.title,
          duration: res.duration,
          width: res.width || 0,
          height: res.height || 0,
        });
      } else if (item.platform === 'tiktok' && item.videoId && res.error !== 'too_long') {
        Object.assign(item, { state: 'ready', mode: 'tiktok-embed' });
      } else {
        item.state = 'failed';
        item.error = res.error;
        toast(`${PLATFORM_LABELS[item.platform]} de ${item.user.displayName} : ${ERROR_LABELS[res.error] || res.error}`, 'error');
      }
      statusChanged();
      pumpDownloads();
      advance();
    }

    // --- Playback --------------------------------------------------------

    function advance() {
      if (current) return;
      while (queue.length && queue[0].state === 'failed') queue.shift();
      const next = queue[0];
      if (!next || next.state !== 'ready') {
        statusChanged();
        return;
      }
      queue.shift();
      play(next);
    }

    function play(item) {
      current = item;
      paused = false;
      stage.replaceChildren();
      progressBar.style.width = '0%';
      timeLabel.textContent = '';
      platformBadge.textContent = PLATFORM_LABELS[item.platform];
      platformBadge.className = `platform-badge ${item.platform}`;
      title.textContent = item.title || '';
      requester.textContent = `demandé par ${item.user.displayName}`;
      currentAspectRatio =
        item.width > 0 && item.height > 0
          ? snapAspectRatio(item.width / item.height)
          : item.platform === 'tiktok' || item.isShort
            ? 9 / 16
            : 16 / 9;

      const opts = {
        volume: Number(cfg.volume) || 0,
        onAspectRatio: (w, h) => {
          const r = snapAspectRatio(w / h);
          if (current === item && r) {
            currentAspectRatio = r;
            fitCard();
          }
        },
        onStart: (meta) => {
          clearTimeout(startTimer);
          if (meta?.title && !item.title) {
            item.title = meta.title;
            title.textContent = meta.title;
          }
          if (meta?.width > 0 && meta?.height > 0) {
            const r = snapAspectRatio(meta.width / meta.height);
            if (current === item && r) {
              currentAspectRatio = r;
              fitCard();
            }
          }
          const max = Number(cfg.maxDuration) || 0;
          if (max > 0 && meta?.duration > max + 1) {
            fail(item, 'too_long');
            return;
          }
          const limit = (max > 0 ? max : 900) + 20;
          watchdog = setTimeout(() => finish(item), limit * 1000);
          statusChanged();
        },
        onEnd: () => finish(item),
        onError: (code) => fail(item, code),
        onProgress: (t, d) => {
          if (!d) return;
          progressBar.style.width = `${Math.min(100, (t / d) * 100)}%`;
          timeLabel.textContent = `${formatTime(t)} / ${formatTime(d)}`;
        },
      };

      if (item.mode === 'youtube') {
        player = new YouTubePlayer(stage, item, opts);
        ctx.api.getYouTubeMeta?.(item.videoId).then((res) => {
          if (current !== item || !res?.ok) return;
          if (res.title && !item.title) {
            item.title = res.title;
            title.textContent = res.title;
          }
          const r = snapAspectRatio(res.width / res.height);
          if (r) {
            currentAspectRatio = r;
            fitCard();
          }
        });
      } else if (item.mode === 'tiktok-embed') {
        player = new TikTokEmbedPlayer(stage, item, opts);
      } else {
        player = new FilePlayer(stage, item, opts);
      }

      startTimer = setTimeout(() => fail(item, 'timeout'), START_TIMEOUT_MS);
      statusChanged();
      requestAnimationFrame(fitCard);
    }

    function fail(item, code) {
      if (current !== item) return;
      toast(`${PLATFORM_LABELS[item.platform]} de ${item.user.displayName} : ${ERROR_LABELS[code] || code}`, 'error');
      finish(item);
    }

    function finish(item) {
      if (current !== item) return;
      clearTimeout(startTimer);
      clearTimeout(watchdog);
      player?.destroy();
      player = null;
      if (item.file) ctx.api.releaseMedia(item.file);
      current = null;
      paused = false;
      currentAspectRatio = null;
      stage.replaceChildren();
      fitCard();
      statusChanged();
      setTimeout(advance, 400);
    }

    function removeItems(predicate) {
      for (let i = queue.length - 1; i >= 0; i--) {
        if (predicate(queue[i])) {
          const [item] = queue.splice(i, 1);
          if (item.file) ctx.api.releaseMedia(item.file);
        }
      }
      if (current && predicate(current)) finish(current);
      statusChanged();
      advance();
    }

    // --- Requests --------------------------------------------------------

    function enqueue(link, user) {
      const item = {
        id: crypto.randomUUID(),
        platform: link.platform,
        videoId: link.id,
        isShort: !!link.isShort,
        isLive: !!link.isLive,
        start: link.start || 0,
        url: link.url,
        user,
        state: link.platform === 'youtube' ? 'ready' : 'queued',
        mode: link.platform === 'youtube' ? 'youtube' : null,
        title: '',
      };
      queue.push(item);
      if (current || queue.length > 1) toast(`${PLATFORM_LABELS[link.platform]} ajoutée par ${user.displayName}`, 'ok');
      pumpDownloads();
      statusChanged();
      advance();
    }

    const subCredits = new SubCreditStore();

    function handleNotice(notice) {
      if (!cfg?.subCredits?.enabled) return;
      const { granted, directPrompt } = subCredits.handleNotice(notice, cfg.subCredits, Date.now(), {
        extractDirect: (t) => findVideoLinks(t)[0]?.url || null,
      });
      if (directPrompt) {
        const link = parseVideoLink(directPrompt.prompt);
        if (link && cfg.platforms?.[link.platform]) {
          enqueue(link, { login: directPrompt.login, displayName: directPrompt.displayName });
        } else {
          subCredits.grant(directPrompt.login, directPrompt.displayName, directPrompt.reason, 1, cfg.subCredits);
        }
      } else if (granted.length) {
        const hint = cfg.trigger === 'command' ? ` avec ${(cfg.command || '!video').trim()} <lien>` : '';
        for (const g of granted) {
          const plural = g.count > 1 ? `${g.count} vidéos` : '1 vidéo';
          toast(`▶ ${g.displayName} (${REASON_LABELS[g.reason] || 'Sub'}) : ${plural} ! Poste un lien${hint}`, 'ok');
        }
      }
      if (granted.length || directPrompt) statusChanged();
    }

    function handleChatMessage(msg) {
      if (!cfg) return;
      const text = msg.text.trim();
      const lower = text.toLowerCase();
      const level = roleLevel(msg.roles);
      const isMod = level >= ROLE_LEVEL.moderator;
      const user = { login: msg.login, displayName: msg.displayName };

      if (isMod && cfg.skipCommand && lower === cfg.skipCommand.toLowerCase()) return skip();
      if (isMod && cfg.clearCommand && lower === cfg.clearCommand.toLowerCase()) return clearQueue();

      // 1. Channel Points redemption (always accepted even if free chat is disabled)
      if (matchesChannelPointReward(msg, cfg.channelPoints)) {
        const link = findVideoLinks(text)[0];
        if (!link || !cfg.platforms?.[link.platform]) {
          toast(`${user.displayName} : lien vidéo non reconnu (Points de chaîne)`, 'warn');
          return;
        }
        enqueue(link, user);
        return;
      }

      // 2. Sub / Gift Sub credit redemption
      if (cfg.subCredits?.enabled && subCredits.countFor(msg.login) > 0) {
        const creditLink = findVideoLinks(text)[0];
        if (creditLink && cfg.platforms?.[creditLink.platform]) {
          const credit = subCredits.consume(msg.login);
          if (credit) {
            enqueue(creditLink, user);
            return;
          }
        }
      }

      // 3. Classic chat requests
      if (cfg.chatEnabled === false) return;

      let candidate = text;
      if (cfg.trigger === 'command') {
        const cmd = (cfg.command || '!video').toLowerCase();
        if (lower !== cmd && !lower.startsWith(`${cmd} `)) return;
        candidate = text.slice(cmd.length);
      }

      const link = findVideoLinks(candidate)[0];
      if (!link || !cfg.platforms?.[link.platform]) return;

      if (level < (ROLE_LEVEL[cfg.permission] ?? 0)) {
        if (cfg.trigger === 'command') toast(`${user.displayName} : vidéos réservées (${cfg.permission})`, 'warn');
        return;
      }

      const sameVideo = (i) => i.platform === link.platform && i.videoId && i.videoId === link.id;
      if ((current && sameVideo(current)) || queue.some(sameVideo)) return;

      if (!isMod) {
        const maxQueue = Number(cfg.maxQueue) || 0;
        if (maxQueue > 0 && queue.length >= maxQueue) {
          toast(`File pleine, vidéo de ${user.displayName} ignorée`, 'warn');
          return;
        }
        const maxPerUser = Number(cfg.maxPerUser) || 0;
        const mine = queue.filter((i) => i.user.login === user.login).length + (current?.user.login === user.login ? 1 : 0);
        if (maxPerUser > 0 && mine >= maxPerUser) {
          toast(`${user.displayName} a déjà ${mine} vidéo(s) en attente`, 'warn');
          return;
        }
        const cooldown = (Number(cfg.userCooldown) || 0) * 1000;
        const last = lastRequestAt.get(user.login) || 0;
        if (cooldown > 0 && Date.now() - last < cooldown) return;
      }

      lastRequestAt.set(user.login, Date.now());
      enqueue(link, user);
    }

    function skip() {
      if (current) finish(current);
    }

    function clearQueue() {
      removeItems(() => true);
    }

    function togglePause() {
      if (!player) return;
      paused = player.togglePause();
      statusChanged();
    }

    const onMessage = (e) => handleChatMessage(e.detail);
    const onNotice = (e) => handleNotice(e.detail);
    const onClearChat = (e) => {
      // A timed-out / banned viewer loses their pending and playing requests.
      if (e.detail.login) {
        subCredits.revokeUser(e.detail.login);
        removeItems((i) => i.user.login === e.detail.login);
      }
    };
    ctx.chat.addEventListener('message', onMessage);
    ctx.chat.addEventListener('notice', onNotice);
    ctx.chat.addEventListener('clearchat', onClearChat);

    return {
      update(next) {
        cfg = next;
        player?.setVolume(Number(cfg.volume) || 0);
        renderQueue();
        requestAnimationFrame(fitCard);
      },
      setEditMode(on) {
        editing = on;
        root.classList.toggle('editing', editing);
      },
      command(name, payload) {
        switch (name) {
          case 'video:skip':
            return skip();
          case 'video:pause':
            return togglePause();
          case 'video:clear':
            return clearQueue();
          case 'video:remove':
            return removeItems((i) => i.id === payload?.id);
          case 'video:enqueue': {
            const link = parseVideoLink(String(payload?.url || '').trim());
            if (!link) return toast('Lien non reconnu', 'error');
            return enqueue(link, { login: '__streamer__', displayName: 'Toi' });
          }
          default:
            return undefined;
        }
      },
      getStatus() {
        return {
          current: current ? { ...describe(current), paused } : null,
          queue: queue.map(describe),
          credits: subCredits.list(),
        };
      },
      destroy() {
        ctx.chat.removeEventListener('message', onMessage);
        ctx.chat.removeEventListener('notice', onNotice);
        ctx.chat.removeEventListener('clearchat', onClearChat);
        clearTimeout(startTimer);
        clearTimeout(watchdog);
        resizeObserver?.disconnect();
        player?.destroy();
        if (current?.file) ctx.api.releaseMedia(current.file);
        for (const item of queue) if (item.file) ctx.api.releaseMedia(item.file);
        queue.length = 0;
        subCredits.clear();
        current = null;
        root.replaceChildren();
      },
    };
  },
};
