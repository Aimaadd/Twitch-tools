// Pure helpers & state store for the personal YouTube Watch overlay module.
// Strictly accepts YouTube video URLs only.

const YT_HOSTS = ['youtube.com', 'youtu.be', 'youtube-nocookie.com'];
const VIDEO_ID_RE = /^[\w-]{11}$/;
const MAX_QUEUE_SIZE = 50;
const MAX_HISTORY_SIZE = 10;

export const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

function hostMatches(host, list) {
  return list.some((h) => host === h || host.endsWith(`.${h}`));
}

export function parseStartTime(value) {
  if (!value) return 0;
  const cleaned = String(value).trim().toLowerCase().replace(/^t=/, '');
  if (/^\d+$/.test(cleaned)) return Number(cleaned);
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s?)?$/.exec(cleaned);
  if (!m || (!m[1] && !m[2] && !m[3])) return 0;
  return (Number(m[1]) || 0) * 3600 + (Number(m[2]) || 0) * 60 + (Number(m[3]) || 0);
}

/**
 * Parses a YouTube video URL and rejects all non-YouTube URLs or invalid inputs.
 */
export function parseYouTubeUrl(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed || /\s/.test(trimmed)) return null;

  let url;
  try {
    url = new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    return null;
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;

  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  if (!hostMatches(host, YT_HOSTS)) return null;

  const pathname = url.pathname;
  let videoId = '';
  let isShort = false;
  let isLive = false;

  if (host === 'youtu.be') {
    videoId = pathname.slice(1).split('/')[0] || '';
  } else if (url.searchParams.get('v')) {
    videoId = url.searchParams.get('v');
  } else {
    const m = /^\/(shorts|live|embed|v)\/([\w-]{11})(?:\/|$)/.exec(pathname);
    if (m) {
      videoId = m[2];
      isShort = m[1] === 'shorts';
      isLive = m[1] === 'live';
    }
  }

  if (!VIDEO_ID_RE.test(videoId)) return null;

  const hashTime = url.hash ? parseStartTime(url.hash.slice(1)) : 0;
  const start = parseStartTime(url.searchParams.get('t') || url.searchParams.get('start')) || hashTime;

  return {
    platform: 'youtube',
    videoId,
    start,
    isShort,
    isLive,
    url: `https://www.youtube.com/watch?v=${videoId}`,
    thumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
  };
}

export function normalizePlaybackRate(rate) {
  const n = Number(rate);
  if (!Number.isFinite(n)) return 1;
  return PLAYBACK_RATES.includes(n) ? n : 1;
}

export function clampSeek(seconds, duration) {
  const target = Number(seconds);
  if (!Number.isFinite(target) || target <= 0) return 0;
  if (Number.isFinite(duration) && duration > 0) {
    return Math.min(Math.max(0, target), Math.max(0, duration - 0.5));
  }
  return target;
}

export function formatWatchTime(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export class YouTubeWatchStore {
  constructor({ maxQueue = MAX_QUEUE_SIZE, maxHistory = MAX_HISTORY_SIZE } = {}) {
    this.maxQueue = maxQueue;
    this.maxHistory = maxHistory;
    this.queue = [];
    this.history = [];
    this._seq = 0;
  }

  createItem(link) {
    this._seq += 1;
    const id = typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : `yt-${this._seq}`;
    return {
      id,
      videoId: link.videoId,
      url: link.url,
      thumbnail: link.thumbnail,
      start: link.start || 0,
      isShort: !!link.isShort,
      isLive: !!link.isLive,
      title: link.title || '',
      author: link.author || '',
      duration: link.duration || 0,
    };
  }

  enqueue(link) {
    if (this.queue.length >= this.maxQueue) return null;
    const item = this.createItem(link);
    this.queue.push(item);
    return item;
  }

  shiftNext() {
    return this.queue.shift() || null;
  }

  takeById(id) {
    const idx = this.queue.findIndex((item) => item.id === id);
    if (idx === -1) return null;
    return this.queue.splice(idx, 1)[0];
  }

  removeFromQueue(id) {
    return this.takeById(id) !== null;
  }

  clearQueue() {
    this.queue.length = 0;
  }

  recordHistory(item) {
    if (!item?.videoId) return;
    this.history = this.history.filter((entry) => entry.videoId !== item.videoId);
    this.history.unshift({
      videoId: item.videoId,
      url: item.url,
      thumbnail: item.thumbnail,
      title: item.title || '',
      author: item.author || '',
      duration: item.duration || 0,
    });
    if (this.history.length > this.maxHistory) {
      this.history.length = this.maxHistory;
    }
  }

  updateHistoryMeta(videoId, meta = {}) {
    const entry = this.history.find((item) => item.videoId === videoId);
    if (!entry) return;
    if (meta.title) entry.title = meta.title;
    if (meta.author) entry.author = meta.author;
    if (Number.isFinite(meta.duration) && meta.duration > 0) entry.duration = meta.duration;
  }

  getQueue() {
    return this.queue.map((item) => ({ ...item }));
  }

  getHistory() {
    return this.history.map((item) => ({ ...item }));
  }

  clear() {
    this.queue.length = 0;
    this.history.length = 0;
  }
}

/**
 * Detects video completion on YouTube embeds even when YouTube Shorts
 * natively auto-loop inside the iframe without emitting YT.PlayerState.ENDED,
 * or when the final ENDED state event is missed.
 */
export class YouTubeEndDetector {
  constructor({ isLive = false } = {}) {
    this.isLive = !!isLive;
    this.maxTime = 0;
    this.lastTime = -1;
    this.stalledNearEndTicks = 0;
    this.ignoreWrapUntil = 0;
    this.ended = false;
  }

  noteSeek(targetSeconds, now = Date.now()) {
    const t = Number.isFinite(targetSeconds) && targetSeconds >= 0 ? targetSeconds : 0;
    this.maxTime = t;
    this.lastTime = t;
    this.stalledNearEndTicks = 0;
    this.ended = false;
    this.ignoreWrapUntil = now + 1500;
  }

  markEnded() {
    if (this.ended) return false;
    this.ended = true;
    return true;
  }

  check({ currentTime, duration, state, paused = false, now = Date.now() }) {
    if (this.ended) return false;
    if (state === 0) {
      this.ended = true;
      return true;
    }
    if (this.isLive || !Number.isFinite(duration) || duration <= 1) return false;
    if (!Number.isFinite(currentTime) || currentTime < 0) return false;

    if (now >= this.ignoreWrapUntil) {
      const nearEndThreshold = Math.min(2.0, duration * 0.25);
      const wrapJump = Math.min(2.0, duration * 0.4);
      const startZone = Math.min(2.0, duration * 0.35);

      // Native Short loop: playback reached the end and suddenly jumped back to ~0s.
      if (
        this.maxTime >= duration - nearEndThreshold &&
        currentTime < this.maxTime - wrapJump &&
        currentTime <= startZone
      ) {
        this.ended = true;
        return true;
      }

      // Stalled right at the end without firing ENDED (Shorts sometimes report a rounded-up duration).
      if (
        !paused &&
        state === 1 &&
        currentTime >= duration - Math.min(1.5, duration * 0.2) &&
        this.lastTime >= 0 &&
        Math.abs(currentTime - this.lastTime) < 0.02
      ) {
        this.stalledNearEndTicks += 1;
        if (this.stalledNearEndTicks >= 6) {
          this.ended = true;
          return true;
        }
      } else {
        this.stalledNearEndTicks = 0;
      }
    }

    if (currentTime > this.maxTime) this.maxTime = currentTime;
    this.lastTime = currentTime;
    return false;
  }
}
