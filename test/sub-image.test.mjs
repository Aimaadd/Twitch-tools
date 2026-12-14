import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

import { parseIrcLine, toUserNotice } from '../src/renderer/overlay/lib/twitch-chat.js';
import { extractCommandPrompt, parseGrantCommand, SubCreditStore } from '../src/renderer/overlay/lib/sub-credits.js';

const require = createRequire(import.meta.url);
const { ImageGenerator, containsBlockedWord, sanitizePrompt } = require('../src/main/image-gen.js');

const FAKE_PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.alloc(200, 0x42),
]);

test('toUserNotice extracts Twitch login (not tmi.twitch.tv) and sub/subgift metadata', () => {
  const subLine =
    '@badges=subscriber/0;display-name=Alice;login=alice;msg-id=sub;msg-param-cumulative-months=1;msg-param-sub-plan=1000;system-msg=Alice\\ssubscribed\\sat\\sTier\\s1. :tmi.twitch.tv USERNOTICE #mychannel';
  const sub = toUserNotice(parseIrcLine(subLine));
  assert.equal(sub.login, 'alice');
  assert.equal(sub.displayName, 'Alice');
  assert.equal(sub.msgId, 'sub');
  assert.equal(sub.system, 'Alice subscribed at Tier 1.');

  const giftLine =
    '@display-name=Bob;login=bob;msg-id=subgift;msg-param-origin-id=orig-42;msg-param-recipient-display-name=Charlie;msg-param-recipient-user-name=charlie;system-msg=Bob\\sgifted\\sa\\ssub :tmi.twitch.tv USERNOTICE #mychannel';
  const gift = toUserNotice(parseIrcLine(giftLine));
  assert.equal(gift.login, 'bob');
  assert.equal(gift.msgId, 'subgift');
  assert.equal(gift.originId, 'orig-42');
  assert.equal(gift.recipientLogin, 'charlie');
  assert.equal(gift.recipientDisplayName, 'Charlie');
});

test('extractCommandPrompt and parseGrantCommand parse chat commands cleanly', () => {
  assert.equal(extractCommandPrompt('!img un chat sur la lune', '!img'), 'un chat sur la lune');
  assert.equal(extractCommandPrompt('!IMG   cyberpunk city  ', '!img'), 'cyberpunk city');
  assert.equal(extractCommandPrompt('!img', '!img'), null);
  assert.equal(extractCommandPrompt('!img   ', '!img'), null);
  assert.equal(extractCommandPrompt('!img2 hello', '!img'), null);

  assert.deepEqual(parseGrantCommand('!imggive @Alice', '!imggive'), { user: 'Alice', count: 1 });
  assert.deepEqual(parseGrantCommand('!IMGGIVE bob 3', '!imggive'), { user: 'bob', count: 3 });
  assert.deepEqual(parseGrantCommand('!imggive @charlie 99', '!imggive'), { user: 'charlie', count: 20 });
  assert.equal(parseGrantCommand('!imggive   ', '!imggive'), null);

  const store = new SubCreditStore();
  const added = store.grant('@Alice', '@Alice', 'gift', 7, { maxCreditsPerUser: 2, creditLifetime: 600 }, 1000, { ignoreCap: true });
  assert.equal(added, 7);
  assert.equal(store.countFor('alice', 1000), 7);
});

test('SubCreditStore handles sub, direct resub prompt, expiration, and revocation', () => {
  const store = new SubCreditStore();
  const cfg = {
    command: '!img',
    creditLifetime: 600,
    maxCreditsPerUser: 5,
    triggers: { sub: true, resub: true, subgift: true, submysterygift: true, creditPerGift: true, rewardRecipient: false },
  };

  const t0 = 1_000_000;
  const subRes = store.handleNotice({ msgId: 'sub', login: 'alice', displayName: 'Alice', text: '' }, cfg, t0);
  assert.equal(subRes.granted.length, 1);
  assert.equal(subRes.directPrompt, null);
  assert.equal(store.countFor('alice', t0), 1);

  // Still valid before expiration, expired after 600s
  assert.equal(store.countFor('alice', t0 + 599_000), 1);
  assert.equal(store.countFor('alice', t0 + 601_000), 0);

  // Direct resub with !img prompt consumes credit immediately
  const resubRes = store.handleNotice(
    { msgId: 'resub', login: 'dana', displayName: 'Dana', text: '!img un dragon violet' },
    cfg,
    t0,
  );
  assert.equal(resubRes.directPrompt?.prompt, 'un dragon violet');
  assert.equal(resubRes.directPrompt?.reason, 'resub');
  assert.equal(store.countFor('dana', t0), 0);

  // Revocation on timeout/ban
  store.handleNotice({ msgId: 'sub', login: 'troll', displayName: 'Troll', text: '' }, cfg, t0);
  assert.equal(store.countFor('troll', t0), 1);
  store.revokeUser('troll');
  assert.equal(store.countFor('troll', t0), 0);
});

test('SubCreditStore deduplicates submysterygift + follow-up subgift notices and respects cap', () => {
  const store = new SubCreditStore();
  const cfg = {
    command: '!img',
    creditLifetime: 600,
    maxCreditsPerUser: 5,
    triggers: { sub: true, resub: true, subgift: true, submysterygift: true, creditPerGift: true, rewardRecipient: true },
  };

  const t0 = 2_000_000;
  const mystery = store.handleNotice(
    { msgId: 'submysterygift', login: 'gifter', displayName: 'Gifter', massGiftCount: 3, originId: 'bomb-1' },
    cfg,
    t0,
  );
  assert.equal(mystery.granted[0].count, 3);
  assert.equal(store.countFor('gifter', t0), 3);

  // 3 individual subgift notices arrive with the same originId -> gifter must NOT be credited again,
  // while recipients ARE credited because rewardRecipient is true.
  for (const r of ['u1', 'u2', 'u3']) {
    store.handleNotice(
      { msgId: 'subgift', login: 'gifter', displayName: 'Gifter', originId: 'bomb-1', recipientLogin: r, recipientDisplayName: r },
      cfg,
      t0 + 100,
    );
  }
  assert.equal(store.countFor('gifter', t0 + 200), 3);
  assert.equal(store.countFor('u1', t0 + 200), 1);
  assert.equal(store.countFor('u2', t0 + 200), 1);
  assert.equal(store.countFor('u3', t0 + 200), 1);

  // Anonymous gifter is ignored
  store.handleNotice(
    { msgId: 'subgift', login: 'ananonymousgifter', displayName: 'AnAnonymousGifter', recipientLogin: 'u4' },
    cfg,
    t0 + 300,
  );
  assert.equal(store.countFor('ananonymousgifter', t0 + 300), 0);
  assert.equal(store.countFor('u4', t0 + 300), 1);
});

test('ImageGenerator validates prompts and supports pollinations, openai, gemini, and custom providers', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'twitch-img-test-'));
  try {
    assert.equal(sanitizePrompt('  hello\n\tworld  '), 'hello world');
    assert.equal(containsBlockedWord('A badWord prompt', ['badword']), true);
    assert.equal(containsBlockedWord('A clean prompt', ['badword']), false);

    // 1. Blocked word rejection
    const noopGen = new ImageGenerator({ mediaDir: tmpDir, fetchImpl: () => { throw new Error('should not fetch'); } });
    const blockedRes = await noopGen.generate('something forbidden here', { blockedWords: ['forbidden'] });
    assert.deepEqual(blockedRes, { ok: false, error: 'blocked' });

    // 2. Pollinations provider with fallback on 401 without apiKey
    const calls = [];
    const pollGen = new ImageGenerator({
      mediaDir: tmpDir,
      fetchImpl: async (url) => {
        calls.push(url);
        if (url.startsWith('https://gen.pollinations.ai/')) {
          return new Response('unauthorized', { status: 401 });
        }
        return new Response(FAKE_PNG, { status: 200, headers: { 'content-type': 'image/png' } });
      },
    });
    const pollRes = await pollGen.generate('cute cat', { provider: 'pollinations', model: 'flux', aspectRatio: '1:1' });
    assert.equal(pollRes.ok, true);
    assert.equal(calls.length, 2);
    assert.ok(fs.existsSync(path.join(tmpDir, pollRes.file)));
    pollGen.release(pollRes.file);

    // 3. OpenAI provider (missing key + b64_json success + moderation block)
    const oaGen = new ImageGenerator({
      mediaDir: tmpDir,
      fetchImpl: async (_url, opts) => {
        const body = JSON.parse(opts.body);
        if (body.prompt.includes('nsfw')) {
          return new Response(JSON.stringify({ error: { code: 'content_policy_violation', message: 'Rejected' } }), {
            status: 400,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(JSON.stringify({ data: [{ b64_json: FAKE_PNG.toString('base64') }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    });
    assert.equal((await oaGen.generate('robot', { provider: 'openai', apiKey: '' })).error, 'missing_api_key');
    assert.equal((await oaGen.generate('nsfw thing', { provider: 'openai', apiKey: 'sk-test' })).error, 'blocked');
    const oaOk = await oaGen.generate('robot', { provider: 'openai', apiKey: 'sk-test', model: 'gpt-image-1', aspectRatio: '16:9' });
    assert.equal(oaOk.ok, true);

    // 4. Gemini provider (generateContent inlineData + SAFETY block)
    const gemGen = new ImageGenerator({
      mediaDir: tmpDir,
      fetchImpl: async (_url, opts) => {
        const body = JSON.parse(opts.body);
        if (body.contents[0].parts[0].text.includes('unsafe')) {
          return new Response(JSON.stringify({ candidates: [{ finishReason: 'SAFETY' }] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: FAKE_PNG.toString('base64') } }] } }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      },
    });
    assert.equal((await gemGen.generate('unsafe', { provider: 'gemini', apiKey: 'AIza-test' })).error, 'blocked');
    const gemOk = await gemGen.generate('landscape', { provider: 'gemini', apiKey: 'AIza-test', model: 'gemini-2.5-flash-image' });
    assert.equal(gemOk.ok, true);

    // 5. Custom provider (direct image response + invalid URL check)
    const customGen = new ImageGenerator({
      mediaDir: tmpDir,
      fetchImpl: async () => new Response(FAKE_PNG, { status: 200, headers: { 'content-type': 'image/png' } }),
    });
    assert.equal((await customGen.generate('test', { provider: 'custom', customEndpoint: 'not-a-url' })).error, 'invalid_endpoint');
    const customOk = await customGen.generate('test', { provider: 'custom', customEndpoint: 'http://127.0.0.1:8000/v1/images/generations' });
    assert.equal(customOk.ok, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
