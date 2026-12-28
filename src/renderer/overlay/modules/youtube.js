import { YouTubePlayer } from '../lib/players.js';
import { computeAnchorAlignment, computeFittedVideoBox, snapAspectRatio } from '../lib/video-layout.js';
import {
  clampSeek,
  formatWatchTime,
  normalizePlaybackRate,
  parseYouTubeUrl,
  YouTubeWatchStore,
} from '../lib/youtube-watch.js';

const START_TIMEOUT_MS = 30_000;
const PROGRESS_REPORT_MS = 900;

const ERROR_LABELS = {
  not_embeddable: "intégration désactivée par l'auteur",
  not_found: 'vidéo introuvable',
  invalid: 'lien YouTube invalide',
  timeout: 'la vidéo YouTube ne démarre pas',
  embed_config: 'lecteur YouTube refusé',
  youtube_api: 'YouTube injoignable',
  playback: 'erreur de lecture YouTube',
};

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export default {
  id: 'youtube',
  label: 'YouTube',

  create(root, ctx) {
    root.classList.add('ytwatch-module');

    const card = el('div', 'ytwatch-card');
    const stage = el('div', 'ytwatch-stage');
    const progress = el('div', 'ytwatch-progress');
    const progressBar = el('div', 'bar');
    progress.append(progressBar);

    const info = el('div', 'ytwatch-info');
    const badge = el('span', 'platform-badge youtube', 'YouTube');
    const title = el('span', 'ytwatch-title');
    const stateBadges = el('div', 'ytwatch-badges');
    const pausedBadge = el('span', 'ytwatch-pill paused-pill', '⏸ Pause');
    const mutedBadge = el('span', 'ytwatch-pill muted-pill', '🔇 Muet');
    const loopBadge = el('span', 'ytwatch-pill loop-pill', '🔁');
    const rateBadge = el('span', 'ytwatch-pill rate-pill');
    stateBadges.append(pausedBadge, mutedBadge, loopBadge, rateBadge);
    const timeLabel = el('span', 'ytwatch-time');
    info.append(badge, title, stateBadges, timeLabel);

    card.append(stage, progress, info);

    const toasts = el('div', 'ytwatch-toasts');
    const placeholder = el('div', 'ytwatch-placeholder');
    placeholder.append(
      el('div', 'ph-icon yt-icon', '▶'),
      el('div', 'ph-text', 'Lecteur YouTube'),
      el('div', 'ph-sub', 'Colle un lien YouTube dans Réglages pour regarder ici'),
    );

    root.append(placeholder, card, toasts);

    const store = new YouTubeWatchStore();
    let cfg = null;
    let editing = false;
    let current = null;
    let player = null;
    let paused = false;
    let currentTime = 0;
    let duration = 0;
    let lastError = '';
    let startTimer = null;
    let lastProgressReport = 0;
    let currentAspectRatio = null;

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
      const chromeHeight = cfg?.showInfo === false ? 0 : progress.offsetHeight + info.offsetHeight;
      const box = computeFittedVideoBox({
        containerWidth: containerW,
        containerHeight: containerH,
        chromeHeight,
        aspectRatio: currentAspectRatio,
        borderX: 2,
        borderY: 2,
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

    function toast(text, kind = 'info') {
      if (kind !== 'error' && cfg && cfg.showToast === false) return;
      const t = el('div', `ytwatch-toast ${kind}`, text);
      toasts.append(t);
      while (toasts.childElementCount > 3) toasts.firstElementChild.remove();
      setTimeout(() => {
        t.classList.add('fading');
        setTimeout(() => t.remove(), 500);
      }, 4500);
    }

    function applyVisualState() {
      const opacity = Math.min(1, Math.max(0.2, Number(cfg?.opacity ?? 1)));
      root.style.setProperty('--ytwatch-opacity', String(opacity));
      root.classList.toggle('playing', !!current);
      root.classList.toggle('paused', !!current && paused);
      root.classList.toggle('muted', !!cfg?.muted);
      root.classList.toggle('looping', !!cfg?.loop);
      root.classList.toggle('compact', cfg?.showInfo === false);

      const rate = normalizePlaybackRate(cfg?.playbackRate);
      if (rate !== 1) {
        rateBadge.textContent = `${rate}×`;
        rateBadge.hidden = false;
      } else {
        rateBadge.hidden = true;
      }
    }

    function updateProgressUi(t, d) {
      currentTime = Number.isFinite(t) && t >= 0 ? t : 0;
      if (Number.isFinite(d) && d > 0) duration = d;
      if (duration > 0) {
        progressBar.style.width = `${Math.min(100, (currentTime / duration) * 100).toFixed(2)}%`;
        timeLabel.textContent = `${formatWatchTime(currentTime)} / ${formatWatchTime(duration)}`;
      } else {
        progressBar.style.width = current ? '100%' : '0%';
        timeLabel.textContent = current?.isLive ? 'EN DIRECT' : formatWatchTime(currentTime);
      }
    }

    function reportStatus(force = false) {
      const now = Date.now();
      if (!force && now - lastProgressReport < PROGRESS_REPORT_MS) return;
      lastProgressReport = now;
      ctx.statusChanged();
    }

    function teardownPlayer() {
      clearTimeout(startTimer);
      startTimer = null;
      player?.destroy();
      player = null;
      stage.replaceChildren();
    }

    function stopPlayback({ clearError = true } = {}) {
      teardownPlayer();
      current = null;
      paused = false;
      currentTime = 0;
      duration = 0;
      if (clearError) lastError = '';
      progressBar.style.width = '0%';
      timeLabel.textContent = '';
      title.textContent = '';
      currentAspectRatio = null;
      fitCard();
      applyVisualState();
      reportStatus(true);
    }

    function playItem(item) {
      teardownPlayer();
      current = item;
      paused = false;
      currentTime = item.start || 0;
      duration = item.duration || 0;
      lastError = '';

      title.textContent = item.title || item.url;
      currentAspectRatio = item.isShort ? 9 / 16 : 16 / 9;
      updateProgressUi(currentTime, duration);
      applyVisualState();
      requestAnimationFrame(fitCard);
      store.recordHistory(item);

      ctx.api.getYouTubeMeta?.(item.videoId).then((res) => {
        if (current !== item || !res?.ok) return;
        if (res.title && !item.title) {
          item.title = res.title;
          title.textContent = res.title;
        }
        if (res.author && !item.author) item.author = res.author;
        store.updateHistoryMeta(item.videoId, {
          title: item.title,
          author: item.author,
          duration: item.duration,
        });
        const r = snapAspectRatio(res.width / res.height);
        if (r) {
          currentAspectRatio = r;
          fitCard();
        }
      });

      const rate = normalizePlaybackRate(cfg?.playbackRate);
      const volume = Math.min(100, Math.max(0, Number(cfg?.volume ?? 60)));

      player = new YouTubePlayer(stage, item, {
        volume,
        muted: !!cfg?.muted,
        playbackRate: rate,
        onStart: (meta) => {
          clearTimeout(startTimer);
          startTimer = null;
          if (current !== item) return;
          if (meta?.title) {
            item.title = meta.title;
            title.textContent = meta.title;
          }
          if (meta?.author) item.author = meta.author;
          const total = meta?.totalDuration || meta?.duration || 0;
          if (total > 0) {
            item.duration = total;
            duration = total;
          }
          store.updateHistoryMeta(item.videoId, {
            title: item.title,
            author: item.author,
            duration: item.duration,
          });
          updateProgressUi(player?.getCurrentTime?.() || currentTime, duration);
          reportStatus(true);
        },
        onPauseChange: (isPaused) => {
          if (current !== item) return;
          paused = isPaused;
          applyVisualState();
          reportStatus(true);
        },
        onProgress: (t, d) => {
          if (current !== item) return;
          updateProgressUi(t, d);
          reportStatus(false);
        },
        onEnd: () => {
          if (current !== item) return;
          if (cfg?.loop) {
            player?.seekTo(0);
            player?.play();
            updateProgressUi(0, duration);
            reportStatus(true);
            return;
          }
          const next = store.shiftNext();
          if (next) playItem(next);
          else stopPlayback();
        },
        onError: (code) => {
          if (current !== item) return;
          const label = ERROR_LABELS[code] || code;
          lastError = `YouTube : ${label}`;
          toast(lastError, 'error');
          const next = store.shiftNext();
          if (next) playItem(next);
          else stopPlayback({ clearError: false });
        },
      });

      startTimer = setTimeout(() => {
        if (current !== item) return;
        lastError = `YouTube : ${ERROR_LABELS.timeout}`;
        toast(lastError, 'error');
        stopPlayback({ clearError: false });
      }, START_TIMEOUT_MS);

      reportStatus(true);
    }

    function playUrl(rawUrl) {
      const link = parseYouTubeUrl(rawUrl);
      if (!link) {
        lastError = 'Seuls les liens YouTube sont acceptés';
        toast(lastError, 'error');
        reportStatus(true);
        return;
      }
      playItem(store.createItem(link));
    }

    function enqueueUrl(rawUrl) {
      const link = parseYouTubeUrl(rawUrl);
      if (!link) {
        lastError = 'Seuls les liens YouTube sont acceptés';
        toast(lastError, 'error');
        reportStatus(true);
        return;
      }
      if (!current) {
        playItem(store.createItem(link));
        return;
      }
      const added = store.enqueue(link);
      if (!added) {
        toast('File YouTube pleine', 'warn');
        return;
      }
      toast('Vidéo YouTube ajoutée à la file', 'ok');
      reportStatus(true);
    }

    function togglePause() {
      if (!player || !current) return;
      paused = player.togglePause();
      applyVisualState();
      reportStatus(true);
    }

    function seekTo(seconds) {
      if (!player || !current) return;
      const target = clampSeek(seconds, duration);
      player.seekTo(target);
      updateProgressUi(target, duration);
      reportStatus(true);
    }

    function seekBy(delta) {
      if (!player || !current) return;
      const d = Number(delta);
      if (!Number.isFinite(d) || d === 0) return;
      const target = clampSeek(player.getCurrentTime() + d, duration);
      player.seekTo(target);
      updateProgressUi(target, duration);
      toast(`${d > 0 ? '+' : ''}${d}s (${formatWatchTime(target)})`, 'info');
      reportStatus(true);
    }

    function playNext() {
      const next = store.shiftNext();
      if (next) playItem(next);
      else if (current) stopPlayback();
    }

    return {
      update(next) {
        cfg = next;
        const volume = Math.min(100, Math.max(0, Number(cfg?.volume ?? 60)));
        const rate = normalizePlaybackRate(cfg?.playbackRate);
        player?.setVolume(volume);
        player?.setMuted(!!cfg?.muted);
        player?.setPlaybackRate(rate);
        applyVisualState();
        requestAnimationFrame(fitCard);
        reportStatus(true);
      },
      setEditMode(on) {
        editing = on;
        root.classList.toggle('editing', editing);
      },
      command(name, payload) {
        switch (name) {
          case 'youtube:play': {
            if (payload?.id) {
              const queued = store.takeById(payload.id);
              if (queued) return playItem(queued);
            }
            return playUrl(payload?.url || '');
          }
          case 'youtube:enqueue':
            return enqueueUrl(payload?.url || '');
          case 'youtube:pause':
            return togglePause();
          case 'youtube:stop':
            return stopPlayback();
          case 'youtube:next':
            return playNext();
          case 'youtube:seek':
            return seekTo(payload?.time);
          case 'youtube:seek-by':
            return seekBy(payload?.delta);
          case 'youtube:remove':
            if (store.removeFromQueue(payload?.id)) reportStatus(true);
            return undefined;
          case 'youtube:clear-queue':
            store.clearQueue();
            reportStatus(true);
            return undefined;
          case 'youtube:toggle-mute': {
            const nextMuted = !cfg?.muted;
            ctx.api.patchConfig({ modules: { youtube: { muted: nextMuted } } });
            toast(nextMuted ? '🔇 YouTube coupé' : '🔊 Son YouTube rétabli', 'info');
            return undefined;
          }
          case 'youtube:toggle-loop': {
            const nextLoop = !cfg?.loop;
            ctx.api.patchConfig({ modules: { youtube: { loop: nextLoop } } });
            return undefined;
          }
          case 'youtube:set-rate': {
            const rate = normalizePlaybackRate(payload?.rate);
            ctx.api.patchConfig({ modules: { youtube: { playbackRate: rate } } });
            return undefined;
          }
          default:
            return undefined;
        }
      },
      getStatus() {
        return {
          current: current
            ? {
                id: current.id,
                videoId: current.videoId,
                url: current.url,
                thumbnail: current.thumbnail,
                title: current.title || '',
                author: current.author || '',
                isLive: !!current.isLive,
                currentTime,
                duration,
                paused,
              }
            : null,
          muted: !!cfg?.muted,
          loop: !!cfg?.loop,
          playbackRate: normalizePlaybackRate(cfg?.playbackRate),
          queue: store.getQueue(),
          history: store.getHistory(),
          error: lastError,
        };
      },
      destroy() {
        resizeObserver?.disconnect();
        teardownPlayer();
        store.clear();
        current = null;
        root.replaceChildren();
      },
    };
  },
};
