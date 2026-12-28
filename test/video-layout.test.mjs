import test from 'node:test';
import assert from 'node:assert/strict';

import {
  computeAnchorAlignment,
  computeFittedVideoBox,
  extractYouTubeDimensions,
  snapAspectRatio,
} from '../src/renderer/overlay/lib/video-layout.js';

test('snapAspectRatio snaps rounded oEmbed ratios to exact standard ratios and clamps extremes', () => {
  assert.equal(snapAspectRatio(200 / 113), 16 / 9);
  assert.equal(snapAspectRatio(113 / 200), 9 / 16);
  assert.equal(snapAspectRatio(200 / 150), 4 / 3);
  assert.equal(snapAspectRatio(150 / 200), 3 / 4);
  assert.equal(snapAspectRatio(1.005), 1);
  assert.equal(snapAspectRatio(21 / 9), 21 / 9);
  assert.equal(snapAspectRatio(0.1), 0.35);
  assert.equal(snapAspectRatio(5.0), 3.0);
  assert.equal(snapAspectRatio(0), null);
  assert.equal(snapAspectRatio(-1), null);
  assert.equal(snapAspectRatio(NaN), null);
});

test('computeFittedVideoBox eliminates black bars for landscape, portrait, and 4:3 videos', () => {
  // 16:9 video in a tall portrait box (240x400) with 40px chrome -> fits full width
  const landscapeInPortrait = computeFittedVideoBox({
    containerWidth: 240,
    containerHeight: 400,
    chromeHeight: 40,
    aspectRatio: 16 / 9,
  });
  assert.deepEqual(landscapeInPortrait, {
    stageWidth: 240,
    stageHeight: 135,
    cardWidth: 240,
    cardHeight: 175,
    aspectRatio: 16 / 9,
  });

  // 9:16 Short in a wide landscape box (640x360) with 40px chrome -> fits full height
  const shortInLandscape = computeFittedVideoBox({
    containerWidth: 640,
    containerHeight: 360,
    chromeHeight: 40,
    aspectRatio: 9 / 16,
  });
  assert.deepEqual(shortInLandscape, {
    stageWidth: 180,
    stageHeight: 320,
    cardWidth: 180,
    cardHeight: 360,
    aspectRatio: 9 / 16,
  });

  // 4:3 video with 2px borders in compact mode (no chrome)
  const fourByThree = computeFittedVideoBox({
    containerWidth: 402,
    containerHeight: 402,
    chromeHeight: 0,
    borderX: 2,
    borderY: 2,
    aspectRatio: 4 / 3,
  });
  assert.deepEqual(fourByThree, {
    stageWidth: 400,
    stageHeight: 300,
    cardWidth: 402,
    cardHeight: 302,
    aspectRatio: 4 / 3,
  });

  // Tiny / invalid bounds
  assert.equal(
    computeFittedVideoBox({ containerWidth: 0, containerHeight: 300, aspectRatio: 16 / 9 }),
    null,
  );
  assert.equal(
    computeFittedVideoBox({ containerWidth: 300, containerHeight: 300, aspectRatio: 0 }),
    null,
  );
  const tiny = computeFittedVideoBox({ containerWidth: 60, containerHeight: 50, chromeHeight: 40, aspectRatio: 16 / 9 });
  assert.ok(tiny.cardWidth <= 60);
  assert.ok(tiny.cardHeight <= 50);
});

test('computeAnchorAlignment anchors fitted cards toward the nearest screen edge', () => {
  assert.deepEqual(computeAnchorAlignment({ x: 0.78, y: 0.04, w: 0.2, h: 0.2 }), {
    alignItems: 'flex-end',
    justifyContent: 'flex-start',
  });
  assert.deepEqual(computeAnchorAlignment({ x: 0.7, y: 0.65, w: 0.25, h: 0.3 }), {
    alignItems: 'flex-end',
    justifyContent: 'flex-end',
  });
  assert.deepEqual(computeAnchorAlignment({ x: 0.02, y: 0.05, w: 0.2, h: 0.2 }), {
    alignItems: 'flex-start',
    justifyContent: 'flex-start',
  });
  assert.deepEqual(computeAnchorAlignment({ x: 0.35, y: 0.35, w: 0.3, h: 0.3 }), {
    alignItems: 'center',
    justifyContent: 'center',
  });
  assert.deepEqual(computeAnchorAlignment(null), {
    alignItems: 'center',
    justifyContent: 'center',
  });
});

test('extractYouTubeDimensions validates oEmbed payload and snaps dimensions', () => {
  assert.deepEqual(
    extractYouTubeDimensions({ width: 113, height: 200, title: 'Short', author_name: 'Alice' }),
    {
      width: 113,
      height: 200,
      aspectRatio: 9 / 16,
      title: 'Short',
      author: 'Alice',
    },
  );
  assert.equal(extractYouTubeDimensions({ width: 0, height: 200 }), null);
  assert.equal(extractYouTubeDimensions({ width: 'bad', height: 200 }), null);
  assert.equal(extractYouTubeDimensions(null), null);
});
