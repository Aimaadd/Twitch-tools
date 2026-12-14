// Third-party emotes (7TV, BTTV, FFZ) and chat badges, all fetched from public
// endpoints that don't require a Twitch OAuth token.

const FALLBACK_BADGES = {
  'broadcaster/1': 'https://static-cdn.jtvnw.net/badges/v1/5527c58c-fb7d-422d-b71b-f309dcb85cc1/2',
  'moderator/1': 'https://static-cdn.jtvnw.net/badges/v1/3267646d-33f0-4b17-b3df-f923a41db1d0/2',
  'vip/1': 'https://static-cdn.jtvnw.net/badges/v1/b817aba4-fad8-49e2-b88a-7cc744dfa6ec/2',
  'partner/1': 'https://static-cdn.jtvnw.net/badges/v1/d12a2e27-16f6-41d0-ab77-b780518f00a3/2',
};

async function getJson(url) {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

function add7tv(map, emotes) {
  for (const e of emotes || []) {
    const host = e.data?.host?.url;
    if (host && e.name) map.set(e.name, `https:${host}/2x.webp`);
  }
}

function addBttv(map, emotes) {
  for (const e of emotes || []) {
    if (e.code && e.id) map.set(e.code, `https://cdn.betterttv.net/emote/${e.id}/2x`);
  }
}

function addFfz(map, emotes) {
  for (const e of emotes || []) {
    const img = e.images?.['2x'] || e.images?.['1x'];
    if (e.code && img) map.set(e.code, img);
  }
}

function addBadgeSets(map, sets) {
  for (const set of Array.isArray(sets) ? sets : []) {
    for (const v of set.versions || []) {
      const url = v.image_url_2x || v.image_url_1x;
      if (url) map.set(`${set.set_id}/${v.id}`, url);
    }
  }
}

export class EmoteStore {
  constructor() {
    this.globalEmotes = new Map();
    this.channelEmotes = new Map();
    this.badges = new Map(Object.entries(FALLBACK_BADGES));
    this.channelBadges = new Map();
    this.globalLoaded = false;
  }

  async loadGlobal() {
    if (this.globalLoaded) return;
    this.globalLoaded = true;
    const [stv, bttv, ffz, badges] = await Promise.all([
      getJson('https://7tv.io/v3/emote-sets/global'),
      getJson('https://api.betterttv.net/3/cached/emotes/global'),
      getJson('https://api.betterttv.net/3/cached/frankerfacez/emotes/global'),
      getJson('https://api.ivr.fi/v2/twitch/badges/global'),
    ]);
    addFfz(this.globalEmotes, ffz);
    addBttv(this.globalEmotes, bttv);
    add7tv(this.globalEmotes, stv?.emotes);
    addBadgeSets(this.badges, badges);
  }

  async loadChannel(roomId, login) {
    this.channelEmotes = new Map();
    this.channelBadges = new Map();
    const [stv, bttv, ffz, badges] = await Promise.all([
      getJson(`https://7tv.io/v3/users/twitch/${roomId}`),
      getJson(`https://api.betterttv.net/3/cached/users/twitch/${roomId}`),
      getJson(`https://api.betterttv.net/3/cached/frankerfacez/users/twitch/${roomId}`),
      getJson(`https://api.ivr.fi/v2/twitch/badges/channel?login=${encodeURIComponent(login)}`),
    ]);
    addFfz(this.channelEmotes, ffz);
    addBttv(this.channelEmotes, bttv?.channelEmotes);
    addBttv(this.channelEmotes, bttv?.sharedEmotes);
    add7tv(this.channelEmotes, stv?.emote_set?.emotes);
    addBadgeSets(this.channelBadges, badges);
  }

  emote(word) {
    return this.channelEmotes.get(word) || this.globalEmotes.get(word) || null;
  }

  badge(set, version) {
    const key = `${set}/${version}`;
    return this.channelBadges.get(key) || this.badges.get(key) || this.badges.get(`${set}/1`) || null;
  }
}
