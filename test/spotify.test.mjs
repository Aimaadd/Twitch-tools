import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

import {
  canRequestSpotify,
  extractSpotifyQuery,
  matchesVoteSkipCommand,
  SpotifyRequestTracker,
  SpotifySkipVoteTracker,
} from '../src/renderer/overlay/lib/spotify-requests.js';

const require = createRequire(import.meta.url);
const { SpotifyService, parseSpotifyTrackId, normalizeTrack } = require('../src/main/spotify.js');

const SAMPLE_TRACK = {
  id: '4iV5W9uYEdYUVa79Axb7Rh',
  uri: 'spotify:track:4iV5W9uYEdYUVa79Axb7Rh',
  name: 'Get Lucky',
  artists: [{ name: 'Daft Punk' }, { name: 'Pharrell Williams' }],
  album: {
    name: 'Random Access Memories',
    images: [
      { width: 640, url: 'https://img/640.jpg' },
      { width: 300, url: 'https://img/300.jpg' },
    ],
  },
  duration_ms: 248_000,
  explicit: false,
  external_urls: { spotify: 'https://open.spotify.com/track/4iV5W9uYEdYUVa79Axb7Rh' },
};

test('parseSpotifyTrackId handles standard URLs, localized URLs, and Spotify URIs', () => {
  assert.equal(parseSpotifyTrackId('https://open.spotify.com/track/4iV5W9uYEdYUVa79Axb7Rh?si=abc'), '4iV5W9uYEdYUVa79Axb7Rh');
  assert.equal(parseSpotifyTrackId('https://open.spotify.com/intl-fr/track/4iV5W9uYEdYUVa79Axb7Rh'), '4iV5W9uYEdYUVa79Axb7Rh');
  assert.equal(parseSpotifyTrackId('spotify:track:4iV5W9uYEdYUVa79Axb7Rh'), '4iV5W9uYEdYUVa79Axb7Rh');
  assert.equal(parseSpotifyTrackId('https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M'), null);
  assert.equal(parseSpotifyTrackId('Daft Punk Get Lucky'), null);
});

test('extractSpotifyQuery and permissions work for !sr commands and direct links', () => {
  assert.equal(extractSpotifyQuery('!sr Daft Punk Get Lucky', { command: '!sr' }), 'Daft Punk Get Lucky');
  assert.equal(extractSpotifyQuery('!SR   https://open.spotify.com/track/4iV5W9uYEdYUVa79Axb7Rh', { command: '!sr' }), 'https://open.spotify.com/track/4iV5W9uYEdYUVa79Axb7Rh');
  assert.equal(extractSpotifyQuery('!sr   ', { command: '!sr' }), null);
  assert.equal(
    extractSpotifyQuery('check this https://open.spotify.com/track/4iV5W9uYEdYUVa79Axb7Rh', { command: '!sr', allowDirectLinks: false }),
    null,
  );
  assert.equal(
    extractSpotifyQuery('check this https://open.spotify.com/track/4iV5W9uYEdYUVa79Axb7Rh', { command: '!sr', allowDirectLinks: true }),
    'https://open.spotify.com/track/4iV5W9uYEdYUVa79Axb7Rh',
  );

  assert.equal(canRequestSpotify({}, 'everyone'), true);
  assert.equal(canRequestSpotify({}, 'subscriber'), false);
  assert.equal(canRequestSpotify({ subscriber: true }, 'subscriber'), true);
  assert.equal(canRequestSpotify({ vip: true }, 'moderator'), false);
  assert.equal(canRequestSpotify({ moderator: true }, 'moderator'), true);
});

test('SpotifyRequestTracker tracks cooldowns, duplicates, and requester attribution', () => {
  const tracker = new SpotifyRequestTracker();
  const track = normalizeTrack(SAMPLE_TRACK);
  const t0 = 1_000_000;

  assert.equal(tracker.checkCooldown('alice', 60, false, t0).allowed, true);
  tracker.recordQueued(track, { login: 'alice', displayName: 'Alice' }, t0);

  const cd = tracker.checkCooldown('alice', 60, false, t0 + 15_000);
  assert.equal(cd.allowed, false);
  assert.equal(cd.remainingSec, 45);
  assert.equal(tracker.checkCooldown('alice', 60, true, t0 + 15_000).allowed, true);
  assert.equal(tracker.checkCooldown('alice', 60, false, t0 + 61_000).allowed, true);

  assert.equal(tracker.isDuplicate(track.id, '', t0 + 10_000), true);
  assert.equal(tracker.isDuplicate(track.id, '', t0 + 400_000), false);
  assert.equal(tracker.isDuplicate(track.id, track.id, t0 + 400_000), true);
  assert.equal(tracker.getRequester(track.id, t0 + 10_000), 'Alice');
  assert.equal(tracker.getRecent()[0].name, 'Get Lucky');
});

test('SpotifyService handles PKCE token exchange, refresh, polling, search, queue, and error mapping', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'twitch-spotify-test-'));
  const authFile = path.join(tmpDir, 'spotify-auth.json');
  let queueStatus = 204;
  let playingState = 200;
  let forceUnauthorizedOnce = true;

  const mockFetch = async (url, opts = {}) => {
    if (url === 'https://accounts.spotify.com/api/token') {
      const body = String(opts.body || '');
      if (body.includes('grant_type=authorization_code')) {
        return new Response(
          JSON.stringify({ access_token: 'tok-1', refresh_token: 'ref-1', expires_in: 3600 }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (body.includes('grant_type=refresh_token')) {
        return new Response(
          JSON.stringify({ access_token: 'tok-2', expires_in: 3600 }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
    }

    if (url.endsWith('/v1/me')) {
      return new Response(
        JSON.stringify({ id: 'u1', display_name: 'Aimad', product: 'premium' }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }

    if (url.includes('/v1/me/player/currently-playing')) {
      if (playingState === 204) return new Response(null, { status: 204 });
      return new Response(
        JSON.stringify({ currently_playing_type: 'track', is_playing: true, progress_ms: 42_000, item: SAMPLE_TRACK }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }

    if (url.includes('/v1/tracks/4iV5W9uYEdYUVa79Axb7Rh')) {
      if (forceUnauthorizedOnce) {
        forceUnauthorizedOnce = false;
        return new Response(null, { status: 401 });
      }
      return new Response(JSON.stringify(SAMPLE_TRACK), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }

    if (url.includes('/v1/search?')) {
      const explicit = url.includes('explicit-song');
      return new Response(
        JSON.stringify({ tracks: { items: [{ ...SAMPLE_TRACK, explicit }] } }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }

    if (url.includes('/v1/me/player/queue?')) {
      return new Response(null, { status: queueStatus });
    }

    if (url.endsWith('/v1/me/player/next')) {
      return new Response(null, { status: 204 });
    }

    return new Response(null, { status: 404 });
  };

  try {
    const svc = new SpotifyService({ authFile, fetchImpl: mockFetch });
    assert.equal(svc.getState().connected, false);
    assert.equal((await svc.queueTrack('Get Lucky')).error, 'not_connected');

    const ex = await svc.exchangeCode({ clientId: 'cid-123', code: 'code-xyz', codeVerifier: 'ver-123' });
    assert.equal(ex.ok, true);
    const state = svc.getState();
    assert.equal(state.connected, true);
    assert.equal(state.user.displayName, 'Aimad');
    assert.equal('accessToken' in state, false);
    assert.equal('refreshToken' in state, false);

    // Poll playing track, then 204 idle
    await svc.pollNow();
    assert.equal(svc.getState().playback?.track?.name, 'Get Lucky');
    assert.equal(svc.getState().playback?.track?.cover, 'https://img/300.jpg');
    playingState = 204;
    await svc.pollNow();
    assert.equal(svc.getState().playback, null);

    // Queue via URL (triggers 401 -> automatic refresh -> retry -> 204 success)
    const okRes = await svc.queueTrack('https://open.spotify.com/track/4iV5W9uYEdYUVa79Axb7Rh', { maxDuration: 300 });
    assert.equal(okRes.ok, true);
    assert.equal(okRes.track.artists, 'Daft Punk, Pharrell Williams');

    // Duration & explicit filters
    const tooLong = await svc.queueTrack('Get Lucky', { maxDuration: 60 });
    assert.equal(tooLong.error, 'too_long');
    const explicitRes = await svc.queueTrack('explicit-song', { allowExplicit: false });
    assert.equal(explicitRes.error, 'explicit');

    // Error mapping for 403 Premium / 404 No active device
    queueStatus = 403;
    assert.equal((await svc.queueTrack('Get Lucky')).error, 'premium_required');
    queueStatus = 404;
    assert.equal((await svc.queueTrack('Get Lucky')).error, 'no_device');

    // Skip track
    const skipRes = await svc.skip();
    assert.equal(skipRes.ok, true);

    svc.disconnect();
    assert.equal(svc.getState().connected, false);
    assert.equal(fs.existsSync(authFile), false);
    svc.destroy();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('SpotifyService auto-pauses when a video starts and resumes when it ends', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'twitch-spotify-duck-'));
  const authFile = path.join(tmpDir, 'spotify-auth.json');
  let isPlaying = true;
  let playWithoutDevice404 = true;
  const calls = [];

  const mockFetch = async (url, opts = {}) => {
    if (url === 'https://accounts.spotify.com/api/token') {
      return new Response(
        JSON.stringify({ access_token: 'tok-duck', refresh_token: 'ref-duck', expires_in: 3600 }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }
    if (url.endsWith('/v1/me')) {
      return new Response(JSON.stringify({ id: 'u1', display_name: 'Aimad', product: 'premium' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.endsWith('/v1/me/player')) {
      return new Response(JSON.stringify({ is_playing: isPlaying, device: { id: 'dev-42' } }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    }
    if (url.includes('/v1/me/player/pause')) {
      calls.push({ method: opts.method, url });
      isPlaying = false;
      return new Response(null, { status: 204 });
    }
    if (url.includes('/v1/me/player/play')) {
      calls.push({ method: opts.method, url });
      if (playWithoutDevice404 && !url.includes('device_id=dev-42')) {
        return new Response(null, { status: 404 });
      }
      isPlaying = true;
      return new Response(null, { status: 204 });
    }
    if (url.includes('/v1/me/player/currently-playing')) {
      return new Response(null, { status: 204 });
    }
    return new Response(null, { status: 404 });
  };

  try {
    const svc = new SpotifyService({ authFile, fetchImpl: mockFetch, videoResumeDelayMs: 40 });
    await svc.exchangeCode({ clientId: 'cid-123', code: 'code-xyz', codeVerifier: 'ver-123' });

    // 1. Video starts while Spotify is playing -> pauses Spotify
    await svc.setVideoActive(true);
    assert.equal(isPlaying, false);
    assert.equal(calls.filter((c) => c.url.includes('/player/pause')).length, 1);

    // 2. Video ends, but another video starts 15ms later (within 40ms debounce) -> NO resume blip
    svc.setVideoActive(false);
    await new Promise((r) => setTimeout(r, 15));
    await svc.setVideoActive(true);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(isPlaying, false);
    assert.equal(calls.filter((c) => c.url.includes('/player/play')).length, 0);

    // 3. Final video ends -> resumes Spotify after debounce (with device_id retry on 404)
    svc.setVideoActive(false);
    await new Promise((r) => setTimeout(r, 80));
    await svc.videoTransition;
    assert.equal(isPlaying, true);
    assert.equal(calls.filter((c) => c.url.includes('/player/play?device_id=dev-42')).length, 1);

    // 4. Spotify is ALREADY paused before video starts -> should NOT pause or resume it
    calls.length = 0;
    isPlaying = false;
    await svc.setVideoActive(true);
    svc.setVideoActive(false);
    await new Promise((r) => setTimeout(r, 80));
    await svc.videoTransition;
    assert.equal(isPlaying, false);
    assert.equal(calls.length, 0);

    // 5. User manually resumes Spotify mid-video -> ending video does NOT call /play again
    calls.length = 0;
    isPlaying = true;
    await svc.setVideoActive(true);
    assert.equal(isPlaying, false);
    isPlaying = true; // User clicked Play in Spotify manually
    svc.setVideoActive(false);
    await new Promise((r) => setTimeout(r, 80));
    await svc.videoTransition;
    assert.equal(calls.filter((c) => c.url.includes('/player/play')).length, 0);

    svc.destroy();
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('matchesVoteSkipCommand matches exact case-insensitive command and rejects extras/empty', () => {
  assert.equal(matchesVoteSkipCommand('!voteskip', '!voteskip'), true);
  assert.equal(matchesVoteSkipCommand('  !VoteSkip  ', '!voteskip'), true);
  assert.equal(matchesVoteSkipCommand('!pass', '!pass'), true);
  assert.equal(matchesVoteSkipCommand('!voteskip now', '!voteskip'), false);
  assert.equal(matchesVoteSkipCommand('hello !voteskip', '!voteskip'), false);
  assert.equal(matchesVoteSkipCommand('', '!voteskip'), false);
  assert.equal(matchesVoteSkipCommand('!voteskip', ''), false);
});

test('SpotifySkipVoteTracker counts unique voters, triggers at threshold, guards retries, and resets per track', () => {
  const tracker = new SpotifySkipVoteTracker();

  assert.equal(tracker.vote('', 'alice', 2).status, 'no_track');
  assert.equal(tracker.vote('track-1', '   ', 2).status, 'invalid');

  // Unique votes & duplicate rejection (case-insensitive)
  assert.deepEqual(tracker.vote('track-1', 'Alice', 3), { status: 'voted', count: 1, required: 3 });
  assert.deepEqual(tracker.vote('track-1', 'alice', 3), { status: 'duplicate', count: 1, required: 3 });
  assert.deepEqual(tracker.vote('track-1', 'bob', 3), { status: 'voted', count: 2, required: 3 });

  // Revoke voter (timeout/ban) reduces count
  assert.equal(tracker.revokeVoter('BOB'), true);
  assert.equal(tracker.revokeVoter('nobody'), false);
  assert.deepEqual(tracker.getState(3), { trackId: 'track-1', count: 1, required: 3 });

  // Reach threshold -> triggers skip and guards against concurrent skips
  assert.deepEqual(tracker.vote('track-1', 'charlie', 3), { status: 'voted', count: 2, required: 3 });
  assert.deepEqual(tracker.vote('track-1', 'dave', 3), { status: 'threshold_reached', count: 3, required: 3 });
  assert.deepEqual(tracker.vote('track-1', 'eve', 3), { status: 'already_skipping', count: 3, required: 3 });

  // cancelSkipping allows retry if API call failed
  tracker.cancelSkipping('track-1');
  assert.deepEqual(tracker.vote('track-1', 'eve', 3), { status: 'threshold_reached', count: 4, required: 3 });

  // Switching track resets votes and skipping guard
  assert.equal(tracker.syncTrack('track-1'), false);
  assert.equal(tracker.syncTrack('track-2'), true);
  assert.deepEqual(tracker.getState(1), { trackId: 'track-2', count: 0, required: 1 });

  // votesRequired = 1 skips immediately on first vote
  assert.deepEqual(tracker.vote('track-2', 'alice', 1), { status: 'threshold_reached', count: 1, required: 1 });

  tracker.clear();
  assert.deepEqual(tracker.getState(3), { trackId: '', count: 0, required: 3 });
});
