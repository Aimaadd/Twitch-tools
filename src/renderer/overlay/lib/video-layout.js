// Pure aspect-ratio and anchor-alignment helpers for video auto-resizing.

export const STANDARD_RATIOS = [16 / 9, 9 / 16, 4 / 3, 3 / 4, 1, 21 / 9];

const MIN_RATIO = 0.35;
const MAX_RATIO = 3.0;
const SNAP_TOLERANCE = 0.015;

export function snapAspectRatio(ratio) {
  const n = Number(ratio);
  if (!Number.isFinite(n) || n <= 0) return null;
  const clamped = Math.min(MAX_RATIO, Math.max(MIN_RATIO, n));
  for (const std of STANDARD_RATIOS) {
    if (Math.abs(clamped - std) / std <= SNAP_TOLERANCE) return std;
  }
  return clamped;
}

export function computeFittedVideoBox({
  containerWidth,
  containerHeight,
  chromeHeight = 0,
  aspectRatio,
  borderX = 0,
  borderY = 0,
}) {
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) return null;
  if (!Number.isFinite(containerHeight) || containerHeight <= 0) return null;
  const ratio = snapAspectRatio(aspectRatio);
  if (!ratio) return null;

  const safeChrome = Math.max(0, Number(chromeHeight) || 0);
  const safeBorderX = Math.max(0, Number(borderX) || 0);
  const safeBorderY = Math.max(0, Number(borderY) || 0);

  const availW = Math.max(40, containerWidth - safeBorderX);
  const availH = Math.max(40, containerHeight - safeChrome - safeBorderY);

  let stageWidth;
  let stageHeight;
  if (availW / availH > ratio) {
    stageHeight = availH;
    stageWidth = Math.min(availW, Math.round(stageHeight * ratio));
  } else {
    stageWidth = availW;
    stageHeight = Math.min(availH, Math.round(stageWidth / ratio));
  }

  return {
    stageWidth,
    stageHeight,
    cardWidth: Math.min(containerWidth, stageWidth + safeBorderX),
    cardHeight: Math.min(containerHeight, stageHeight + safeChrome + safeBorderY),
    aspectRatio: ratio,
  };
}

export function computeAnchorAlignment(rect) {
  if (!rect || !Number.isFinite(rect.x) || !Number.isFinite(rect.y)) {
    return { alignItems: 'center', justifyContent: 'center' };
  }
  const cx = rect.x + (Number(rect.w) || 0) / 2;
  const cy = rect.y + (Number(rect.h) || 0) / 2;
  return {
    alignItems: cx > 0.6 ? 'flex-end' : cx < 0.4 ? 'flex-start' : 'center',
    justifyContent: cy > 0.6 ? 'flex-end' : cy < 0.4 ? 'flex-start' : 'center',
  };
}

export function extractYouTubeDimensions(oembedJson) {
  if (!oembedJson || typeof oembedJson !== 'object') return null;
  const width = Number(oembedJson.width);
  const height = Number(oembedJson.height);
  if (!Number.isFinite(width) || width <= 0 || !Number.isFinite(height) || height <= 0) {
    return null;
  }
  return {
    width,
    height,
    aspectRatio: snapAspectRatio(width / height),
    title: String(oembedJson.title || ''),
    author: String(oembedJson.author_name || ''),
  };
}
