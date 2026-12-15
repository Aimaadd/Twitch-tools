import test from 'node:test';
import assert from 'node:assert/strict';

import {
  clampSeek,
  formatWatchTime,
  normalizePlaybackRate,
  parseStartTime,
  parseYouTubeUrl,
  YouTubeWatchStore,
} from '../src/renderer/overlay/lib/youtube-watch.js';

test('parseYouTubeUrl accepts all YouTube video formats and timestamps', () => {
  const std = parseYouTubeUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=1m30s');
  assert.deepEqual(std, {
    platform: 'youtube',
    videoId: 'dQw4w9WgXcQ',
    start: 90,
    isShort: false,
    isLive: false,
    url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    thumbnail: 'https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg',
  });

  const shortUrl = parseYouTubeUrl('youtu.be/dQw4w9WgXcQ?t=45');
  assert.equal(shortUrl.videoId, 'dQw4w9WgXcQ');
  assert.equal(shortUrl.start, 45);

  const shorts = parseYouTubeUrl('https://m.youtube.com/shorts/abcdefghijk?feature=share');
  assert.equal(shorts.videoId, 'abcdefghijk');
  assert.equal(shorts.isShort, true);
  assert.equal(shorts.isLive, false);

  const live = parseYouTubeUrl('https://www.youtube.com/live/1234567890_?si=xyz');
  assert.equal(live.videoId, '1234567890_');
  assert.equal(live.isLive, true);

  const embed = parseYouTubeUrl('https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=3661');
  assert.equal(embed.videoId, 'dQw4w9WgXcQ');
  assert.equal(embed.start, 3661);

  const music = parseYouTubeUrl('https://music.youtube.com/watch?v=dQw4w9WgXcQ#t=2h1m5s');
  assert.equal(music.videoId, 'dQw4w9WgXcQ');
  assert.equal(music.start, 7265);
});

test('parseYouTubeUrl strictly rejects non-YouTube URLs and invalid inputs', () => {
  const rejected = [
    '',
    '   ',
    'not a url',
    'dQw4w9WgXcQ',
    'https://www.tiktok.com/@user/video/7123456789012345678',
    'https://www.instagram.com/reel/Cx123456789/',
    'https://x.com/user/status/1234567890123456789',
    'https://vimeo.com/123456789',
    'https://www.twitch.tv/videos/123456789',
    'https://www.youtube.com/',
    'https://www.youtube.com/@channelname',
    'https://www.youtube.com/watch?v=short',
    'https://notyoutube.com/watch?v=dQw4w9WgXcQ',
    'javascript:alert(1)',
    'https://youtu.be/dQw4w9WgXcQ extra text',
  ];
  for (const input of rejected) {
    assert.equal(parseYouTubeUrl(input), null, `expected rejection for: ${input}`);
  }
});

test('parseStartTime, formatWatchTime, clampSeek, and normalizePlaybackRate handle edge cases', () => {
  assert.equal(parseStartTime('90'), 90);
  assert.equal(parseStartTime('1m30s'), 90);
  assert.equal(parseStartTime('1h02m03s'), 3723);
  assert.equal(parseStartTime('t=42'), 42);
  assert.equal(parseStartTime('invalid'), 0);

  assert.equal(formatWatchTime(-5), '0:00');
  assert.equal(formatWatchTime(0), '0:00');
  assert.equal(formatWatchTime(65), '1:05');
  assert.equal(formatWatchTime(3661), '1:01:01');

  assert.equal(clampSeek(-10, 120), 0);
  assert.equal(clampSeek(50, 120), 50);
  assert.equal(clampSeek(200, 120), 119.5);
  assert.equal(clampSeek(50, 0), 50);

  assert.equal(normalizePlaybackRate(1.5), 1.5);
  assert.equal(normalizePlaybackRate('2'), 2);
  assert.equal(normalizePlaybackRate(3.5), 1);
  assert.equal(normalizePlaybackRate('fast'), 1);
});

test('YouTubeWatchStore manages personal queue, takeById, and deduplicated capped history', () => {
  const store = new YouTubeWatchStore({ maxQueue: 2, maxHistory: 3 });

  const link1 = parseYouTubeUrl('https://youtu.be/aaaaaaaaaaa');
  const link2 = parseYouTubeUrl('https://youtu.be/bbbbbbbbbbb');
  const link3 = parseYouTubeUrl('https://youtu.be/ccccccccccc');
  const link4 = parseYouTubeUrl('https://youtu.be/ddddddddddd');

  const q1 = store.enqueue(link1);
  const q2 = store.enqueue(link2);
  const q3 = store.enqueue(link3);
  assert.ok(q1 && q2);
  assert.equal(q3, null, 'queue respects maxQueue limit');
  assert.equal(store.getQueue().length, 2);

  const taken = store.takeById(q2.id);
  assert.equal(taken.videoId, 'bbbbbbbbbbb');
  assert.equal(store.getQueue().length, 1);

  const next = store.shiftNext();
  assert.equal(next.videoId, 'aaaaaaaaaaa');
  assert.equal(store.shiftNext(), null);

  // History deduplication & capping
  store.recordHistory(store.createItem(link1));
  store.recordHistory(store.createItem(link2));
  store.recordHistory(store.createItem(link3));
  store.updateHistoryMeta('bbbbbbbbbbb', { title: 'Video B', author: 'Channel B', duration: 600 });
  store.recordHistory(store.createItem(link2)); // moves B to top without duplicating
  assert.deepEqual(
    store.getHistory().map((h) => h.videoId),
    ['bbbbbbbbbbb', 'ccccccccccc', 'aaaaaaaaaaa'],
  );

  store.recordHistory(store.createItem(link4)); // evicts oldest (A)
  assert.deepEqual(
    store.getHistory().map((h) => h.videoId),
    ['ddddddddddd', 'bbbbbbbbbbb', 'ccccccccccc'],
  );

  store.updateHistoryMeta('ddddddddddd', { title: 'Video D', duration: 120 });
  assert.equal(store.getHistory()[0].title, 'Video D');
  assert.equal(store.getHistory()[0].duration, 120);
});
