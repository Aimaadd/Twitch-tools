// Pure logic for parsing Twitch chat Spotify song requests, permissions, cooldowns, and requester attribution.

const ROLE_LEVEL = { everyone: 0, subscriber: 1, vip: 2, moderator: 3, broadcaster: 4 };
const SPOTIFY_TRACK_RE = /(?:https?:\/\/)?open\.spotify\.com\/(?:intl-[a-z-]+\/)?track\/[A-Za-z0-9]{22}(?:\?[^\s]*)?|\bspotify:track:[A-Za-z0-9]{22}\b/i;
const DUPLICATE_WINDOW_MS = 5 * 60_000;
const REQUESTER_TTL_MS = 60 * 60_000;
const MAX_RECENT = 10;

export function roleLevel(roles) {
  if (roles?.broadcaster) return 4;
  if (roles?.moderator) return 3;
  if (roles?.vip) return 2;
  if (roles?.subscriber) return 1;
  return 0;
}

export function canRequestSpotify(roles, permission = 'everyone') {
  return roleLevel(roles) >= (ROLE_LEVEL[permission] ?? 0);
}

export function extractSpotifyQuery(text, { command = '!sr', allowDirectLinks = false } = {}) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return null;

  const cmd = String(command || '!sr').trim().toLowerCase();
  const lower = trimmed.toLowerCase();
  if (cmd && lower.startsWith(`${cmd} `)) {
    const query = trimmed.slice(cmd.length).trim();
    return query || null;
  }

  if (allowDirectLinks) {
    const match = SPOTIFY_TRACK_RE.exec(trimmed);
    if (match) return match[0];
  }

  return null;
}

export function matchesVoteSkipCommand(text, command = '!voteskip') {
  const trimmed = String(text || '').trim().toLowerCase();
  const cmd = command == null ? '!voteskip' : String(command).trim().toLowerCase();
  if (!trimmed || !cmd) return false;
  return trimmed === cmd;
}

export class SpotifySkipVoteTracker {
  constructor() {
    this.trackId = '';
    this.voters = new Set();
    this.skippingTrackId = '';
  }

  syncTrack(currentTrackId) {
    const nextId = String(currentTrackId || '');
    if (nextId === this.trackId) return false;
    this.trackId = nextId;
    this.voters.clear();
    if (nextId !== this.skippingTrackId) this.skippingTrackId = '';
    return true;
  }

  vote(trackId, login, votesRequired = 3) {
    const required = Math.max(1, Math.floor(Number(votesRequired) || 1));
    const tid = String(trackId || '');
    if (!tid) return { status: 'no_track', count: 0, required };
    if (tid !== this.trackId) this.syncTrack(tid);
    if (this.skippingTrackId === tid) {
      return { status: 'already_skipping', count: this.voters.size, required };
    }
    const norm = String(login || '').trim().toLowerCase();
    if (!norm) return { status: 'invalid', count: this.voters.size, required };
    if (this.voters.has(norm)) {
      return { status: 'duplicate', count: this.voters.size, required };
    }
    this.voters.add(norm);
    if (this.voters.size >= required) {
      this.skippingTrackId = tid;
      return { status: 'threshold_reached', count: this.voters.size, required };
    }
    return { status: 'voted', count: this.voters.size, required };
  }

  cancelSkipping(trackId) {
    if (!trackId || this.skippingTrackId === String(trackId)) {
      this.skippingTrackId = '';
    }
  }

  revokeVoter(login) {
    const norm = String(login || '').trim().toLowerCase();
    if (!norm) return false;
    return this.voters.delete(norm);
  }

  getState(votesRequired = 3) {
    const required = Math.max(1, Math.floor(Number(votesRequired) || 1));
    return { trackId: this.trackId, count: this.voters.size, required };
  }

  clear() {
    this.trackId = '';
    this.voters.clear();
    this.skippingTrackId = '';
  }
}

export class SpotifyRequestTracker {
  constructor() {
    this.lastRequestAt = new Map();
    this.requestersByTrack = new Map();
    this.recent = [];
  }

  prune(now = Date.now()) {
    for (const [trackId, entry] of this.requestersByTrack) {
      if (now - entry.requestedAt > REQUESTER_TTL_MS) {
        this.requestersByTrack.delete(trackId);
      }
    }
  }

  checkCooldown(login, cooldownSec = 0, isMod = false, now = Date.now()) {
    if (isMod) return { allowed: true, remainingSec: 0 };
    const cdMs = Math.max(0, Number(cooldownSec) || 0) * 1000;
    if (cdMs <= 0) return { allowed: true, remainingSec: 0 };
    const norm = String(login || '').toLowerCase();
    const last = this.lastRequestAt.get(norm) || 0;
    const elapsed = now - last;
    if (elapsed < cdMs) {
      return { allowed: false, remainingSec: Math.ceil((cdMs - elapsed) / 1000) };
    }
    return { allowed: true, remainingSec: 0 };
  }

  isDuplicate(trackId, currentTrackId = '', now = Date.now()) {
    if (!trackId) return false;
    if (currentTrackId && trackId === currentTrackId) return true;
    const entry = this.requestersByTrack.get(trackId);
    return !!(entry && now - entry.requestedAt < DUPLICATE_WINDOW_MS);
  }

  recordQueued(track, user, now = Date.now()) {
    this.prune(now);
    const login = String(user?.login || '').toLowerCase();
    const displayName = user?.displayName || login || 'Chat';
    if (login && login !== '__streamer__') {
      this.lastRequestAt.set(login, now);
    }
    if (track?.id) {
      this.requestersByTrack.set(track.id, { login, displayName, requestedAt: now });
    }
    this.recent.unshift({
      id: track?.id || crypto.randomUUID(),
      name: track?.name || '',
      artists: track?.artists || '',
      cover: track?.cover || '',
      user: displayName,
      at: now,
    });
    if (this.recent.length > MAX_RECENT) this.recent.length = MAX_RECENT;
  }

  getRequester(trackId, now = Date.now()) {
    this.prune(now);
    return this.requestersByTrack.get(trackId)?.displayName || '';
  }

  getRecent() {
    return [...this.recent];
  }

  clear() {
    this.lastRequestAt.clear();
    this.requestersByTrack.clear();
    this.recent.length = 0;
  }
}
