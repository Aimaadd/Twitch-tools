import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';

import { parseIrcLine, TwitchChat } from '../src/renderer/overlay/lib/twitch-chat.js';
import { matchesChannelPointReward, SubCreditStore } from '../src/renderer/overlay/lib/sub-credits.js';
import { extractSpotifyQuery } from '../src/renderer/overlay/lib/spotify-requests.js';
import { findVideoLinks } from '../src/renderer/overlay/lib/links.js';

const require = createRequire(import.meta.url);
const { UpdaterService } = require('../src/main/updater.js');
const { computeNextReleaseVersion } = require('../scripts/resolve-ci-version.js');

test('TwitchChat parses custom-reward-id on Channel Points PRIVMSG redemptions', () => {
  const chat = new TwitchChat();
  let received = null;
  chat.addEventListener('message', (e) => (received = e.detail));

  const raw =
    '@badges=subscriber/3;custom-reward-id=1679e703-a1d3-483c-bdb5-fccb55e4edc6;display-name=Alice;id=msg-1;user-id=42 :alice!alice@alice.tmi.twitch.tv PRIVMSG #mychannel :un chat samurai dans la neige';
  chat.handleLine(raw);

  assert.ok(received);
  assert.equal(received.login, 'alice');
  assert.equal(received.customRewardId, '1679e703-a1d3-483c-bdb5-fccb55e4edc6');
  assert.equal(received.text, 'un chat samurai dans la neige');

  assert.equal(
    matchesChannelPointReward(received, { enabled: true, rewardId: '1679E703-A1D3-483C-BDB5-FCCB55E4EDC6' }),
    true,
  );
  assert.equal(
    matchesChannelPointReward(received, { enabled: false, rewardId: '1679e703-a1d3-483c-bdb5-fccb55e4edc6' }),
    false,
  );
  assert.equal(
    matchesChannelPointReward(received, { enabled: true, rewardId: 'other-uuid' }),
    false,
  );
});

test('SubCreditStore supports custom direct extractors for Spotify and Video Gift Subs / Resubs', () => {
  const spotifyStore = new SubCreditStore();
  const cfg = {
    creditLifetime: 600,
    maxCreditsPerUser: 5,
    triggers: { sub: false, resub: true, subgift: true, submysterygift: true, creditPerGift: true, rewardRecipient: false },
  };

  // Gift sub grants 1 Spotify credit
  const gift = spotifyStore.handleNotice(
    { msgId: 'subgift', login: 'bob', displayName: 'Bob', recipientLogin: 'charlie', text: '' },
    cfg,
    1000,
    { extractDirect: (t) => extractSpotifyQuery(t, { command: '!sr', allowDirectLinks: true }) },
  );
  assert.equal(gift.granted.length, 1);
  assert.equal(spotifyStore.countFor('bob', 1000), 1);

  // Resub containing a YouTube link directly consumes credit via video extractor
  const videoStore = new SubCreditStore();
  const resub = videoStore.handleNotice(
    { msgId: 'resub', login: 'alice', displayName: 'Alice', text: 'Merci pour le stream https://youtu.be/dQw4w9WgXcQ' },
    cfg,
    1000,
    { extractDirect: (t) => findVideoLinks(t)[0]?.url || null },
  );
  assert.equal(resub.directPrompt?.prompt, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ');
  assert.equal(videoStore.countFor('alice', 1000), 0);
});

test('UpdaterService tracks update lifecycle, GitHub token header, and dev mode safely', async () => {
  // Dev mode returns dev state without crashing
  const devUpdater = new UpdaterService({ isPackaged: false, version: '1.1.0' });
  assert.equal(devUpdater.getState().status, 'dev');
  assert.equal((await devUpdater.checkForUpdates()).ok, false);

  // Mocked packaged autoUpdater
  class MockAutoUpdater extends EventEmitter {
    constructor() {
      super();
      this.requestHeaders = {};
      this.installed = false;
    }
    async checkForUpdates() {
      this.emit('checking-for-update');
      this.emit('update-available', { version: '1.2.0' });
    }
    async downloadUpdate() {
      this.emit('download-progress', { percent: 45.2 });
      this.emit('update-downloaded', { version: '1.2.0' });
    }
    quitAndInstall() {
      this.installed = true;
    }
  }

  const mock = new MockAutoUpdater();
  const updater = new UpdaterService({ isPackaged: true, version: '1.1.0', autoUpdater: mock });
  updater.setToken('ghp_secret123');
  assert.equal(mock.requestHeaders.Authorization, 'token ghp_secret123');

  const states = [];
  updater.on('state', (s) => states.push(s.status));

  await updater.checkForUpdates();
  assert.equal(updater.getState().status, 'available');
  assert.equal(updater.getState().availableVersion, '1.2.0');

  await updater.downloadUpdate();
  assert.equal(updater.getState().status, 'downloaded');
  assert.equal(updater.getState().progress, 100);
  assert.deepEqual(states, ['checking', 'available', 'downloading', 'downloading', 'downloaded']);

  assert.equal(updater.quitAndInstall(), true);
  assert.equal(mock.installed, true);

  // Error 404 hints about private repo/token
  mock.emit('error', new Error('HttpError: 404 Not Found'));
  assert.equal(updater.getState().status, 'error');
  assert.match(updater.getState().message, /token GitHub/i);

  // Portable build missing app-update.yml gives a clear hint
  mock.emit('error', new Error('ENOENT: no such file or directory, open app-update.yml'));
  assert.equal(updater.getState().status, 'error');
  assert.match(updater.getState().message, /Setup/i);

  // checkForUpdates skips without overriding when already downloading or downloaded
  let checkCalls = 0;
  mock.checkForUpdates = async () => {
    checkCalls += 1;
  };
  updater.setState({ status: 'downloading', progress: 30 });
  assert.equal((await updater.checkForUpdates()).ok, true);
  assert.equal(checkCalls, 0);
  updater.setState({ status: 'downloaded', progress: 100 });
  assert.equal((await updater.checkForUpdates()).ok, true);
  assert.equal(checkCalls, 0);
});

test('computeNextReleaseVersion auto-increments patch past highest semver tag on push', () => {
  assert.equal(computeNextReleaseVersion('1.2.4', []), '1.2.4');
  assert.equal(computeNextReleaseVersion('1.3.0', ['v1.2.0', 'v1.2.3']), '1.3.0');
  assert.equal(computeNextReleaseVersion('1.2.3', ['v1.2.0', 'v1.2.3']), '1.2.4');
  assert.equal(computeNextReleaseVersion('1.2.0', ['v1.2.3', 'v1.2.9', 'v1.2.10', 'not-a-tag']), '1.2.11');
  assert.equal(computeNextReleaseVersion('1.2.4', ['v1.2.4']), '1.2.5');
});
