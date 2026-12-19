// Detects supported video links inside a chat message.

const URL_RE = /(?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s]*)?/gi;

const YT_HOSTS = ['youtube.com', 'youtu.be', 'youtube-nocookie.com'];
const TIKTOK_HOSTS = ['tiktok.com'];
const IG_HOSTS = ['instagram.com', 'instagr.am'];
const X_HOSTS = ['x.com', 'twitter.com', 'fxtwitter.com', 'vxtwitter.com', 'fixupx.com', 'fixvx.com', 'nitter.net'];

export const PLATFORM_LABELS = {
  youtube: 'YouTube',
  tiktok: 'TikTok',
  instagram: 'Instagram',
  x: 'X',
};

function hostMatches(host, list) {
  return list.some((h) => host === h || host.endsWith(`.${h}`));
}

function parseStart(value) {
  if (!value) return 0;
  if (/^\d+$/.test(value)) return Number(value);
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(value);
  if (!m) return 0;
  return (Number(m[1]) || 0) * 3600 + (Number(m[2]) || 0) * 60 + (Number(m[3]) || 0);
}

export function parseVideoLink(raw) {
  let url;
  try {
    url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
  } catch {
    return null;
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  const path = url.pathname;

  if (hostMatches(host, YT_HOSTS)) {
    let id = '';
    let isShort = false;
    let isLive = false;
    if (host === 'youtu.be') id = path.slice(1).split('/')[0];
    else if (url.searchParams.get('v')) id = url.searchParams.get('v');
    else {
      const m = /^\/(shorts|live|embed|v)\/([\w-]{11})/.exec(path);
      if (m) {
        id = m[2];
        isShort = m[1] === 'shorts';
        isLive = m[1] === 'live';
      }
    }
    if (!/^[\w-]{11}$/.test(id)) return null;
    return {
      platform: 'youtube',
      id,
      isShort,
      isLive,
      start: parseStart(url.searchParams.get('t') || url.searchParams.get('start')),
      url: `https://www.youtube.com/watch?v=${id}`,
    };
  }

  if (hostMatches(host, TIKTOK_HOSTS)) {
    const m = /\/(?:video|v|photo)\/(\d+)/.exec(path);
    const isShort = /^(vm|vt)\./.test(host) || /^\/t\//.test(path);
    if (!m && !isShort) return null;
    return { platform: 'tiktok', id: m ? m[1] : '', url: url.href };
  }

  if (hostMatches(host, IG_HOSTS)) {
    const m = /^\/(?:[\w.]+\/)?(reels?|p|tv)\/([\w-]+)/.exec(path);
    if (!m) return null;
    return { platform: 'instagram', id: m[2], url: `https://www.instagram.com/${m[1] === 'p' ? 'p' : 'reel'}/${m[2]}/` };
  }

  if (hostMatches(host, X_HOSTS)) {
    const m = /\/status(?:es)?\/(\d+)/.exec(path);
    if (!m) return null;
    return { platform: 'x', id: m[1], url: `https://x.com/i/status/${m[1]}` };
  }

  return null;
}

export function findVideoLinks(text) {
  const out = [];
  for (const match of String(text).matchAll(URL_RE)) {
    const parsed = parseVideoLink(match[0].replace(/[),.!?]+$/, ''));
    if (parsed) out.push(parsed);
  }
  return out;
}
