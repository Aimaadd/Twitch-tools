const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { EventEmitter } = require('events');

const REDIRECT_PORT = 43821;
const REDIRECT_PATH = '/spotify/callback';
const REDIRECT_URI = `http://127.0.0.1:${REDIRECT_PORT}${REDIRECT_PATH}`;
const SCOPES = 'user-read-currently-playing user-read-playback-state user-modify-playback-state';
const POLL_INTERVAL_MS = 3000;
const AUTH_TIMEOUT_MS = 5 * 60_000;
const REQUEST_TIMEOUT_MS = 15_000;
const VIDEO_RESUME_DELAY_MS = 1200;

function base64url(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function parseSpotifyTrackId(raw) {
  const str = String(raw || '').trim();
  if (!str) return null;
  const uriMatch = /\bspotify:track:([A-Za-z0-9]{22})\b/i.exec(str);
  if (uriMatch) return uriMatch[1];
  const urlMatch = /(?:https?:\/\/)?open\.spotify\.com\/(?:intl-[a-z-]+\/)?track\/([A-Za-z0-9]{22})/i.exec(str);
  if (urlMatch) return urlMatch[1];
  return null;
}

function pickCover(images) {
  if (!Array.isArray(images) || !images.length) return '';
  // Prefer a ~300px image if available so the mini-player stays lightweight and sharp.
  const medium = images.find((img) => img.width && img.width >= 200 && img.width <= 400);
  return (medium || images[0])?.url || '';
}

function normalizeTrack(item) {
  if (!item || !item.id || !item.uri) return null;
  return {
    id: item.id,
    uri: item.uri,
    name: item.name || 'Titre inconnu',
    artists: Array.isArray(item.artists) ? item.artists.map((a) => a.name).filter(Boolean).join(', ') : '',
    album: item.album?.name || '',
    cover: pickCover(item.album?.images),
    durationMs: Number(item.duration_ms) || 0,
    explicit: !!item.explicit,
    url: item.external_urls?.spotify || `https://open.spotify.com/track/${item.id}`,
  };
}

function callbackPageHtml(ok, title, subtitle) {
  const color = ok ? '#1DB954' : '#ff4d4f';
  return `<!doctype html>
<html lang="fr"><head><meta charset="utf-8"><title>${title}</title>
<style>
  body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0e0e10;color:#efeff1;font-family:'Segoe UI',system-ui,sans-serif;}
  .box{max-width:440px;padding:28px 32px;border-radius:16px;background:#18181b;border:1px solid rgba(255,255,255,.1);text-align:center;}
  .dot{width:48px;height:48px;border-radius:50%;margin:0 auto 14px;display:grid;place-items:center;font-size:24px;background:${color};color:#fff;}
  h1{margin:0 0 8px;font-size:20px;}
  p{margin:0;color:#adadb8;font-size:14px;line-height:1.5;}
</style></head>
<body><div class="box"><div class="dot">${ok ? '✓' : '✕'}</div><h1>${title}</h1><p>${subtitle}</p></div></body></html>`;
}

class SpotifyService extends EventEmitter {
  constructor({ authFile, fetchImpl = globalThis.fetch, openExternal = null, videoResumeDelayMs = VIDEO_RESUME_DELAY_MS } = {}) {
    super();
    this.authFile = authFile;
    this.fetchImpl = fetchImpl;
    this.openExternal = openExternal;
    this.videoResumeDelayMs = videoResumeDelayMs;

    this.auth = null;
    this.authState = 'disconnected';
    this.authMessage = '';
    this.playback = null;

    this.pollingEnabled = false;
    this.pollTimer = null;
    this.pollingInFlight = false;
    this.retryAfterUntil = 0;

    this.videoActive = false;
    this.pausedForVideo = false;
    this.pausedDeviceId = '';
    this.videoResumeTimer = null;
    this.videoTransition = Promise.resolve();

    this.refreshing = null;
    this.authServer = null;
    this.authTimeout = null;

    this.loadAuth();
  }

  loadAuth() {
    if (!this.authFile) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.authFile, 'utf8'));
      if (raw?.refreshToken && raw?.clientId) {
        this.auth = raw;
        this.authState = 'connected';
        this.authMessage = '';
      }
    } catch {
      // First launch or missing file.
    }
  }

  saveAuth() {
    if (!this.authFile) return;
    fs.mkdirSync(path.dirname(this.authFile), { recursive: true });
    fs.writeFileSync(this.authFile, JSON.stringify(this.auth, null, 2));
  }

  clearAuth(state = 'disconnected', message = '') {
    this.auth = null;
    this.playback = null;
    this.authState = state;
    this.authMessage = message;
    this.resetVideoDucking();
    if (this.authFile) {
      fs.rmSync(this.authFile, { force: true });
    }
    this.stopPolling();
    this.emitState();
  }

  getState() {
    return {
      connected: this.authState === 'connected' && !!this.auth?.refreshToken,
      authState: this.authState,
      authMessage: this.authMessage,
      redirectUri: REDIRECT_URI,
      user: this.auth?.user || null,
      playback: this.playback,
    };
  }

  emitState() {
    this.emit('state', this.getState());
  }

  async fetchWithTimeout(url, options = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    try {
      return await this.fetchImpl(url, { ...options, signal: controller.signal });
    } finally {
      clearTimeout(timer);
    }
  }

  // --- OAuth 2.0 PKCE ----------------------------------------------------

  stopAuthServer() {
    clearTimeout(this.authTimeout);
    this.authTimeout = null;
    if (this.authServer) {
      try {
        this.authServer.close();
      } catch {
        // Ignore close errors.
      }
      this.authServer = null;
    }
  }

  async startAuth(rawClientId) {
    const clientId = String(rawClientId || '').trim();
    if (!clientId) {
      return { ok: false, error: 'missing_client_id', message: 'Renseigne ton Client ID Spotify avant de te connecter.' };
    }

    this.stopAuthServer();
    const codeVerifier = base64url(crypto.randomBytes(64));
    const codeChallenge = base64url(crypto.createHash('sha256').update(codeVerifier).digest());
    const state = base64url(crypto.randomBytes(16));

    try {
      await new Promise((resolve, reject) => {
        const server = http.createServer(async (req, res) => {
          const url = new URL(req.url, `http://127.0.0.1:${REDIRECT_PORT}`);
          if (url.pathname !== REDIRECT_PATH) {
            res.writeHead(404).end('Not found');
            return;
          }

          const err = url.searchParams.get('error');
          const code = url.searchParams.get('code');
          const returnedState = url.searchParams.get('state');

          if (err || !code || returnedState !== state) {
            const msg = err === 'access_denied' ? 'Autorisation annulée.' : 'Réponse OAuth invalide.';
            res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(callbackPageHtml(false, 'Connexion Spotify échouée', msg));
            this.authState = 'error';
            this.authMessage = msg;
            this.emitState();
            this.stopAuthServer();
            return;
          }

          const exchanged = await this.exchangeCode({ clientId, code, codeVerifier });
          if (exchanged.ok) {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(callbackPageHtml(true, 'Spotify connecté !', 'Tu peux fermer cet onglet et retourner dans Twitch Overlay.'));
          } else {
            res.writeHead(400, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(callbackPageHtml(false, 'Erreur Spotify', exchanged.message || 'Impossible de récupérer le token.'));
          }
          this.stopAuthServer();
        });

        server.once('error', reject);
        server.listen(REDIRECT_PORT, '127.0.0.1', () => {
          this.authServer = server;
          resolve();
        });
      });
    } catch (err) {
      return { ok: false, error: 'callback_server', message: `Port ${REDIRECT_PORT} indisponible : ${err.message}` };
    }

    this.authTimeout = setTimeout(() => {
      this.stopAuthServer();
      if (this.authState === 'authorizing') {
        this.authState = this.auth?.refreshToken ? 'connected' : 'disconnected';
        this.authMessage = 'Délai de connexion expiré.';
        this.emitState();
      }
    }, AUTH_TIMEOUT_MS);

    const params = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      scope: SCOPES,
      redirect_uri: REDIRECT_URI,
      state,
      code_challenge_method: 'S256',
      code_challenge: codeChallenge,
    });
    const authorizeUrl = `https://accounts.spotify.com/authorize?${params}`;

    this.authState = 'authorizing';
    this.authMessage = 'En attente de validation dans le navigateur…';
    this.emitState();

    if (this.openExternal) {
      await this.openExternal(authorizeUrl);
    }
    return { ok: true, authorizeUrl };
  }

  async exchangeCode({ clientId, code, codeVerifier }) {
    try {
      const body = new URLSearchParams({
        client_id: clientId,
        grant_type: 'authorization_code',
        code,
        redirect_uri: REDIRECT_URI,
        code_verifier: codeVerifier,
      });
      const res = await this.fetchWithTimeout('https://accounts.spotify.com/api/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.access_token) {
        const message = data?.error_description || data?.error || `HTTP ${res.status}`;
        this.authState = 'error';
        this.authMessage = `Échec OAuth : ${message}`;
        this.emitState();
        return { ok: false, message };
      }

      this.auth = {
        clientId,
        accessToken: data.access_token,
        refreshToken: data.refresh_token || this.auth?.refreshToken || '',
        expiresAt: Date.now() + (Number(data.expires_in) || 3600) * 1000,
        user: null,
      };
      this.authState = 'connected';
      this.authMessage = '';

      await this.fetchProfile();
      this.saveAuth();
      this.emitState();
      if (this.pollingEnabled) this.startPolling();
      return { ok: true };
    } catch (err) {
      const message = String(err?.message || err);
      this.authState = 'error';
      this.authMessage = `Erreur réseau : ${message}`;
      this.emitState();
      return { ok: false, message };
    }
  }

  async fetchProfile() {
    try {
      const res = await this.apiFetch('/me');
      if (!res.ok) return;
      const data = await res.json().catch(() => null);
      if (data && this.auth) {
        this.auth.user = {
          id: data.id || '',
          displayName: data.display_name || data.id || 'Spotify',
          product: data.product || '',
        };
      }
    } catch {
      // Optional metadata; ignore failures.
    }
  }

  disconnect() {
    this.stopAuthServer();
    this.clearAuth('disconnected', '');
    return { ok: true };
  }

  async refreshAccessToken() {
    if (this.refreshing) return this.refreshing;
    if (!this.auth?.refreshToken || !this.auth?.clientId) return null;

    this.refreshing = (async () => {
      try {
        const body = new URLSearchParams({
          client_id: this.auth.clientId,
          grant_type: 'refresh_token',
          refresh_token: this.auth.refreshToken,
        });
        const res = await this.fetchWithTimeout('https://accounts.spotify.com/api/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body,
        });
        const data = await res.json().catch(() => null);
        if (!res.ok || !data?.access_token) {
          if (res.status === 400 || res.status === 401) {
            this.clearAuth('error', 'Session Spotify expirée — reconnecte-toi.');
          }
          return null;
        }
        this.auth = {
          ...this.auth,
          accessToken: data.access_token,
          refreshToken: data.refresh_token || this.auth.refreshToken,
          expiresAt: Date.now() + (Number(data.expires_in) || 3600) * 1000,
        };
        this.saveAuth();
        return this.auth.accessToken;
      } catch {
        return null;
      } finally {
        this.refreshing = null;
      }
    })();

    return this.refreshing;
  }

  async getValidToken(forceRefresh = false) {
    if (!this.auth?.refreshToken) return null;
    if (!forceRefresh && this.auth.accessToken && Date.now() < (this.auth.expiresAt || 0) - 60_000) {
      return this.auth.accessToken;
    }
    return this.refreshAccessToken();
  }

  async apiFetch(endpoint, options = {}, retried = false) {
    const token = await this.getValidToken(retried);
    if (!token) {
      return new Response(null, { status: 401 });
    }
    const headers = {
      ...(options.headers || {}),
      Authorization: `Bearer ${token}`,
    };
    const res = await this.fetchWithTimeout(`https://api.spotify.com/v1${endpoint}`, { ...options, headers });
    if (res.status === 401 && !retried) {
      return this.apiFetch(endpoint, options, true);
    }
    return res;
  }

  // --- Playback polling --------------------------------------------------

  setPollingEnabled(enabled) {
    this.pollingEnabled = !!enabled;
    if (this.pollingEnabled && this.auth?.refreshToken) this.startPolling();
    else this.stopPolling();
  }

  startPolling() {
    if (this.pollTimer) return;
    this.pollNow();
    this.pollTimer = setInterval(() => this.pollNow(), POLL_INTERVAL_MS);
  }

  stopPolling() {
    clearInterval(this.pollTimer);
    this.pollTimer = null;
  }

  async pollNow() {
    if (this.pollingInFlight || !this.auth?.refreshToken) return;
    if (Date.now() < this.retryAfterUntil) return;
    this.pollingInFlight = true;
    try {
      const res = await this.apiFetch('/me/player/currently-playing?additional_types=track');
      if (res.status === 429) {
        const retrySec = Math.max(5, Number(res.headers.get('retry-after')) || 10);
        this.retryAfterUntil = Date.now() + retrySec * 1000;
        return;
      }
      if (res.status === 204) {
        if (this.playback !== null) {
          this.playback = null;
          this.emitState();
        }
        return;
      }
      if (!res.ok) return;

      const data = await res.json().catch(() => null);
      const track = data?.currently_playing_type === 'track' ? normalizeTrack(data.item) : null;
      if (!track) {
        if (this.playback !== null) {
          this.playback = null;
          this.emitState();
        }
        return;
      }

      this.playback = {
        playing: !!data.is_playing,
        track,
        progressMs: Number(data.progress_ms) || 0,
        fetchedAt: Date.now(),
      };
      this.emitState();
    } catch {
      // Ignore transient network errors during polling.
    } finally {
      this.pollingInFlight = false;
    }
  }

  // --- Queue & Skip ------------------------------------------------------

  async resolveTrack(rawQuery) {
    const query = String(rawQuery || '').trim();
    if (!query) return { ok: false, error: 'empty_query' };

    const trackId = parseSpotifyTrackId(query);
    if (trackId) {
      const res = await this.apiFetch(`/tracks/${encodeURIComponent(trackId)}`);
      if (res.status === 404) return { ok: false, error: 'not_found' };
      if (!res.ok) return { ok: false, error: 'failed', detail: `HTTP ${res.status}` };
      const data = await res.json().catch(() => null);
      const track = normalizeTrack(data);
      return track ? { ok: true, track } : { ok: false, error: 'not_found' };
    }

    const params = new URLSearchParams({ q: query, type: 'track', limit: '1' });
    const res = await this.apiFetch(`/search?${params}`);
    if (res.status === 429) return { ok: false, error: 'rate_limit' };
    if (!res.ok) return { ok: false, error: 'failed', detail: `HTTP ${res.status}` };
    const data = await res.json().catch(() => null);
    const track = normalizeTrack(data?.tracks?.items?.[0]);
    return track ? { ok: true, track } : { ok: false, error: 'not_found' };
  }

  async queueTrack(rawQuery, { maxDuration = 0, allowExplicit = true } = {}) {
    if (!this.auth?.refreshToken) return { ok: false, error: 'not_connected' };

    try {
      const resolved = await this.resolveTrack(rawQuery);
      if (!resolved.ok) return resolved;

      const { track } = resolved;
      if (!allowExplicit && track.explicit) {
        return { ok: false, error: 'explicit', track };
      }
      const maxMs = Math.max(0, Number(maxDuration) || 0) * 1000;
      if (maxMs > 0 && track.durationMs > maxMs) {
        return { ok: false, error: 'too_long', track };
      }

      const res = await this.apiFetch(`/me/player/queue?uri=${encodeURIComponent(track.uri)}`, { method: 'POST' });
      if (res.status === 204 || res.ok) {
        return { ok: true, track };
      }
      if (res.status === 403) return { ok: false, error: 'premium_required' };
      if (res.status === 404) return { ok: false, error: 'no_device' };
      if (res.status === 429) return { ok: false, error: 'rate_limit' };
      const errData = await res.json().catch(() => null);
      const reason = errData?.error?.reason || '';
      if (reason === 'PREMIUM_REQUIRED') return { ok: false, error: 'premium_required' };
      if (reason === 'NO_ACTIVE_DEVICE') return { ok: false, error: 'no_device' };
      return { ok: false, error: 'failed', detail: errData?.error?.message || `HTTP ${res.status}` };
    } catch (err) {
      if (err?.name === 'AbortError') return { ok: false, error: 'timeout' };
      return { ok: false, error: 'failed', detail: String(err?.message || err).slice(0, 200) };
    }
  }

  async skip() {
    if (!this.auth?.refreshToken) return { ok: false, error: 'not_connected' };
    try {
      const res = await this.apiFetch('/me/player/next', { method: 'POST' });
      if (res.status === 204 || res.ok) {
        setTimeout(() => this.pollNow(), 400);
        return { ok: true };
      }
      if (res.status === 403) return { ok: false, error: 'premium_required' };
      if (res.status === 404) return { ok: false, error: 'no_device' };
      return { ok: false, error: 'failed', detail: `HTTP ${res.status}` };
    } catch (err) {
      return { ok: false, error: 'failed', detail: String(err?.message || err).slice(0, 200) };
    }
  }

  // --- Auto pause / resume during overlay videos -------------------------

  resetVideoDucking() {
    clearTimeout(this.videoResumeTimer);
    this.videoResumeTimer = null;
    this.videoActive = false;
    this.pausedForVideo = false;
    this.pausedDeviceId = '';
  }

  enqueueVideoTransition(fn) {
    this.videoTransition = this.videoTransition.then(fn, fn);
    return this.videoTransition;
  }

  scheduleVideoResume() {
    clearTimeout(this.videoResumeTimer);
    this.videoResumeTimer = setTimeout(() => {
      this.videoResumeTimer = null;
      if (!this.videoActive) {
        this.enqueueVideoTransition(() => this.resumeAfterVideo());
      }
    }, this.videoResumeDelayMs);
  }

  setVideoActive(active) {
    const next = !!active;
    if (next === this.videoActive) return this.videoTransition;
    this.videoActive = next;
    clearTimeout(this.videoResumeTimer);
    this.videoResumeTimer = null;

    if (next) {
      return this.enqueueVideoTransition(() => this.pauseForVideo());
    }
    if (this.videoResumeDelayMs <= 0) {
      return this.enqueueVideoTransition(() => this.resumeAfterVideo());
    }
    this.scheduleVideoResume();
    return this.videoTransition;
  }

  async getPlayerState() {
    try {
      const res = await this.apiFetch('/me/player');
      if (res.status === 204) return { active: false, playing: false, deviceId: '' };
      if (!res.ok) return null;
      const data = await res.json().catch(() => null);
      if (!data) return null;
      return {
        active: true,
        playing: !!data.is_playing,
        deviceId: data.device?.id || '',
      };
    } catch {
      return null;
    }
  }

  async pauseForVideo() {
    if (!this.videoActive || !this.auth?.refreshToken || this.pausedForVideo) return { ok: false, skipped: true };

    const state = await this.getPlayerState();
    const isPlaying = state ? state.playing : !!this.playback?.playing;
    const deviceId = state?.deviceId || '';
    if (!isPlaying || !this.videoActive) return { ok: false, skipped: true };

    try {
      let endpoint = deviceId ? `/me/player/pause?device_id=${encodeURIComponent(deviceId)}` : '/me/player/pause';
      let res = await this.apiFetch(endpoint, { method: 'PUT' });
      if (res.status === 404 && deviceId) {
        res = await this.apiFetch('/me/player/pause', { method: 'PUT' });
      }
      if (res.status === 204 || res.ok) {
        this.pausedForVideo = true;
        this.pausedDeviceId = deviceId;
        if (this.playback) {
          this.playback = { ...this.playback, playing: false, fetchedAt: Date.now() };
          this.emitState();
        }
        if (!this.videoActive) {
          this.scheduleVideoResume();
        }
        return { ok: true };
      }
      return { ok: false, error: res.status === 403 ? 'premium_required' : res.status === 404 ? 'no_device' : 'failed' };
    } catch {
      return { ok: false, error: 'failed' };
    }
  }

  async resumeAfterVideo() {
    if (this.videoActive || !this.pausedForVideo) return { ok: false, skipped: true };
    const deviceId = this.pausedDeviceId;
    this.pausedForVideo = false;
    this.pausedDeviceId = '';

    if (!this.auth?.refreshToken) return { ok: false, skipped: true };

    // Avoid disturbing playback if the user manually resumed Spotify while the video was playing.
    const state = await this.getPlayerState();
    if (state?.playing) return { ok: true, alreadyPlaying: true };

    try {
      let res = await this.apiFetch('/me/player/play', { method: 'PUT' });
      if (res.status === 404 && deviceId) {
        res = await this.apiFetch(`/me/player/play?device_id=${encodeURIComponent(deviceId)}`, { method: 'PUT' });
      }
      if (res.status === 204 || res.ok) {
        if (this.playback) {
          this.playback = { ...this.playback, playing: true, fetchedAt: Date.now() };
          this.emitState();
        }
        setTimeout(() => this.pollNow(), 400).unref?.();
        return { ok: true };
      }
      return { ok: false, error: res.status === 403 ? 'premium_required' : res.status === 404 ? 'no_device' : 'failed' };
    } catch {
      return { ok: false, error: 'failed' };
    }
  }

  destroy() {
    clearTimeout(this.videoResumeTimer);
    this.videoResumeTimer = null;
    this.stopPolling();
    this.stopAuthServer();
  }
}

module.exports = {
  SpotifyService,
  parseSpotifyTrackId,
  normalizeTrack,
  REDIRECT_URI,
};
