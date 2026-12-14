// Tracks image-generation credits earned by Twitch subscriptions and gift subs.

const ANON_GIFTER = 'ananonymousgifter';
const ORIGIN_TTL_MS = 120_000;

export const REASON_LABELS = {
  sub: 'Nouveau Sub',
  resub: 'Resub',
  subgift: 'Subgift',
  submysterygift: 'Subgifts',
  recipient: 'Sub reçu',
  points: 'Points de chaîne',
  gift: 'Offert',
  test: 'Test',
};

export function matchesChannelPointReward(msg, channelPointsCfg) {
  if (!channelPointsCfg?.enabled) return false;
  const wanted = String(channelPointsCfg.rewardId || '').trim().toLowerCase();
  const got = String(msg?.customRewardId || '').trim().toLowerCase();
  return !!(wanted && got && wanted === got);
}

export function extractCommandPrompt(text, command = '!img') {
  const cmd = String(command || '!img').trim().toLowerCase();
  if (!cmd) return null;
  const trimmed = String(text || '').trim();
  const lower = trimmed.toLowerCase();
  if (!lower.startsWith(`${cmd} `)) return null;
  const prompt = trimmed.slice(cmd.length).trim();
  return prompt || null;
}

export function parseGrantCommand(text, command = '!imggive') {
  const cmd = String(command || '!imggive').trim().toLowerCase();
  if (!cmd) return null;
  const trimmed = String(text || '').trim();
  const lower = trimmed.toLowerCase();
  if (!lower.startsWith(`${cmd} `)) return null;
  const parts = trimmed.slice(cmd.length).trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return null;
  const user = parts[0].replace(/^@+/, '').trim();
  if (!user) return null;
  const rawCount = parts[1] !== undefined ? Number(parts[1]) : 1;
  const count = Number.isFinite(rawCount) && rawCount >= 1 ? Math.min(20, Math.floor(rawCount)) : 1;
  return { user, count };
}

export class SubCreditStore {
  constructor() {
    this.byUser = new Map();
    this.seenOrigins = new Map();
  }

  prune(now = Date.now()) {
    for (const [login, entries] of this.byUser) {
      const alive = entries.filter((e) => e.expiresAt === 0 || e.expiresAt > now);
      if (alive.length) this.byUser.set(login, alive);
      else this.byUser.delete(login);
    }
    for (const [originId, seenAt] of this.seenOrigins) {
      if (now - seenAt > ORIGIN_TTL_MS) this.seenOrigins.delete(originId);
    }
  }

  grant(login, displayName, reason, count = 1, cfg = {}, now = Date.now(), { ignoreCap = false } = {}) {
    const norm = String(login || '').trim().replace(/^@+/, '').toLowerCase();
    if (!norm || norm === ANON_GIFTER) return 0;

    this.prune(now);
    const list = this.byUser.get(norm) || [];
    const cap = ignoreCap ? 50 : Number(cfg.maxCreditsPerUser) > 0 ? Number(cfg.maxCreditsPerUser) : Infinity;
    const lifetimeMs = Math.max(0, Number(cfg.creditLifetime) || 0) * 1000;
    const expiresAt = lifetimeMs > 0 ? now + lifetimeMs : 0;

    const toAdd = Math.max(0, Math.min(Math.floor(count), cap - list.length));
    for (let i = 0; i < toAdd; i++) {
      list.push({
        login: norm,
        displayName: String(displayName || norm).replace(/^@+/, '').trim() || norm,
        reason,
        grantedAt: now,
        expiresAt,
      });
    }
    if (list.length) this.byUser.set(norm, list);
    return toAdd;
  }

  consume(login, now = Date.now()) {
    const norm = String(login || '').trim().toLowerCase();
    this.prune(now);
    const list = this.byUser.get(norm);
    if (!list || !list.length) return null;
    const credit = list.shift();
    if (!list.length) this.byUser.delete(norm);
    return credit;
  }

  countFor(login, now = Date.now()) {
    const norm = String(login || '').trim().toLowerCase();
    this.prune(now);
    return (this.byUser.get(norm) || []).length;
  }

  revokeUser(login) {
    const norm = String(login || '').trim().toLowerCase();
    if (!norm) return;
    this.byUser.delete(norm);
  }

  clear() {
    this.byUser.clear();
    this.seenOrigins.clear();
  }

  list(now = Date.now()) {
    this.prune(now);
    const out = [];
    for (const [login, entries] of this.byUser) {
      const first = entries[0];
      const latestExpiry = entries.reduce((max, e) => (e.expiresAt > max ? e.expiresAt : max), 0);
      out.push({
        login,
        displayName: first.displayName,
        reason: first.reason,
        count: entries.length,
        expiresAt: latestExpiry,
      });
    }
    return out;
  }

  /**
   * Processes a Twitch USERNOTICE event and grants credits according to config.
   * Returns `{ granted: Array<{ login, displayName, reason, count }>, directPrompt }`.
   */
  handleNotice(notice, cfg = {}, now = Date.now(), { extractDirect = null } = {}) {
    this.prune(now);
    const triggers = cfg.triggers || {};
    const msgId = notice?.msgId || '';
    const granted = [];
    let directPrompt = null;

    const add = (login, displayName, reason, count = 1) => {
      const added = this.grant(login, displayName, reason, count, cfg, now);
      if (added > 0) granted.push({ login: String(login).toLowerCase(), displayName: displayName || login, reason, count: added });
      return added;
    };

    if (msgId === 'sub' && triggers.sub !== false) {
      add(notice.login, notice.displayName, 'sub', 1);
    } else if (msgId === 'resub' && triggers.resub !== false) {
      add(notice.login, notice.displayName, 'resub', 1);
    } else if (msgId === 'submysterygift' && triggers.submysterygift !== false) {
      if (notice.originId) this.seenOrigins.set(notice.originId, now);
      const count = triggers.creditPerGift ? Math.max(1, Number(notice.massGiftCount) || 1) : 1;
      add(notice.login, notice.displayName, 'submysterygift', count);
    } else if (msgId === 'subgift') {
      const fromMystery = !!(notice.originId && this.seenOrigins.has(notice.originId));
      if (!fromMystery && triggers.subgift !== false) {
        add(notice.login, notice.displayName, 'subgift', 1);
      }
      if (triggers.rewardRecipient && notice.recipientLogin) {
        add(notice.recipientLogin, notice.recipientDisplayName || notice.recipientLogin, 'recipient', 1);
      }
    }

    // If a sub/resub notice already contains a valid direct payload (e.g. `!img ...`), consume 1 credit immediately.
    if ((msgId === 'sub' || msgId === 'resub') && granted.length > 0 && notice.text) {
      const prompt = extractDirect ? extractDirect(notice.text) : extractCommandPrompt(notice.text, cfg.command);
      if (prompt) {
        const credit = this.consume(notice.login, now);
        if (credit) {
          directPrompt = {
            login: credit.login,
            displayName: credit.displayName,
            reason: credit.reason,
            prompt,
          };
        }
      }
    }

    return { granted, directPrompt };
  }
}
