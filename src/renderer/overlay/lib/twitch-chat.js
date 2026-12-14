// Read-only anonymous Twitch IRC client (no OAuth needed to read a public chat).

const IRC_URL = 'wss://irc-ws.chat.twitch.tv:443';

function unescapeTag(value) {
  return value.replace(/\\(.)/g, (_, c) => ({ s: ' ', ':': ';', '\\': '\\', r: '\r', n: '\n' })[c] ?? c);
}

export function parseIrcLine(line) {
  const msg = { tags: {}, prefix: '', command: '', params: [] };
  let rest = line;

  if (rest.startsWith('@')) {
    const sp = rest.indexOf(' ');
    for (const pair of rest.slice(1, sp).split(';')) {
      const eq = pair.indexOf('=');
      const key = eq === -1 ? pair : pair.slice(0, eq);
      msg.tags[key] = eq === -1 ? '' : unescapeTag(pair.slice(eq + 1));
    }
    rest = rest.slice(sp + 1);
  }
  if (rest.startsWith(':')) {
    const sp = rest.indexOf(' ');
    msg.prefix = rest.slice(1, sp);
    rest = rest.slice(sp + 1);
  }
  const trailingIdx = rest.indexOf(' :');
  let trailing = null;
  if (trailingIdx !== -1) {
    trailing = rest.slice(trailingIdx + 2);
    rest = rest.slice(0, trailingIdx);
  }
  const parts = rest.split(' ').filter(Boolean);
  msg.command = parts.shift() || '';
  msg.params = parts;
  if (trailing !== null) msg.params.push(trailing);
  return msg;
}

function parseBadges(raw) {
  if (!raw) return [];
  return raw.split(',').filter(Boolean).map((b) => {
    const [set, version] = b.split('/');
    return { set, version };
  });
}

function toChatMessage(irc) {
  const t = irc.tags;
  let text = irc.params[1] || '';
  let action = false;
  const actionMatch = /^\u0001ACTION (.*)\u0001$/.exec(text);
  if (actionMatch) {
    text = actionMatch[1];
    action = true;
  }
  const prefixLogin = irc.prefix.includes('!') ? irc.prefix.split('!')[0] : '';
  const login = (t.login || prefixLogin).toLowerCase();
  const badges = parseBadges(t.badges);
  const has = (set) => badges.some((b) => b.set === set);
  return {
    id: t.id || crypto.randomUUID(),
    login,
    displayName: t['display-name'] || login,
    color: t.color || '',
    text,
    action,
    emotes: t.emotes || '',
    badges,
    userId: t['user-id'] || '',
    customRewardId: t['custom-reward-id'] || '',
    roles: {
      broadcaster: has('broadcaster'),
      moderator: has('moderator') || t.mod === '1',
      vip: has('vip') || 'vip' in t,
      subscriber: has('subscriber') || has('founder') || t.subscriber === '1',
    },
    timestamp: Number(t['tmi-sent-ts']) || Date.now(),
  };
}

export function toUserNotice(irc) {
  const t = irc.tags;
  const msg = toChatMessage({ ...irc, params: [irc.params[0], irc.params[1] || ''] });
  return {
    ...msg,
    system: t['system-msg'] || '',
    msgId: t['msg-id'] || '',
    originId: t['msg-param-origin-id'] || '',
    massGiftCount: Number(t['msg-param-mass-gift-count']) || 0,
    recipientLogin: (t['msg-param-recipient-user-name'] || '').toLowerCase(),
    recipientDisplayName: t['msg-param-recipient-display-name'] || t['msg-param-recipient-user-name'] || '',
    subPlan: t['msg-param-sub-plan'] || '',
    months: Number(t['msg-param-cumulative-months'] || t['msg-param-months']) || 1,
  };
}

export class TwitchChat extends EventTarget {
  constructor() {
    super();
    this.ws = null;
    this.channel = '';
    this.state = 'idle';
    this.retry = 0;
    this.reconnectTimer = null;
    this.roomId = '';
  }

  emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  setState(state) {
    if (this.state === state) return;
    this.state = state;
    this.emit('state', state);
  }

  connect(channel) {
    const normalized = String(channel || '').trim().replace(/^#/, '').toLowerCase();
    if (normalized === this.channel && this.ws) return;
    this.disconnect();
    this.channel = normalized;
    if (!normalized) return;
    this.open();
  }

  disconnect() {
    clearTimeout(this.reconnectTimer);
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.close();
      this.ws = null;
    }
    this.channel = '';
    this.roomId = '';
    this.setState('idle');
  }

  open() {
    this.setState('connecting');
    const ws = new WebSocket(IRC_URL);
    this.ws = ws;

    ws.onopen = () => {
      ws.send('CAP REQ :twitch.tv/tags twitch.tv/commands');
      ws.send('PASS SCHMOOPIIE');
      ws.send(`NICK justinfan${Math.floor(10000 + Math.random() * 89999)}`);
      ws.send(`JOIN #${this.channel}`);
    };

    ws.onmessage = (event) => {
      for (const line of String(event.data).split('\r\n')) {
        if (line) this.handleLine(line);
      }
    };

    ws.onclose = () => {
      this.ws = null;
      this.setState('disconnected');
      const delay = Math.min(30_000, 1000 * 2 ** this.retry++);
      this.reconnectTimer = setTimeout(() => this.open(), delay);
    };
  }

  handleLine(line) {
    const irc = parseIrcLine(line);
    switch (irc.command) {
      case 'PING':
        this.ws?.send(`PONG :${irc.params[0] || 'tmi.twitch.tv'}`);
        break;
      case 'RECONNECT':
        this.ws?.close();
        break;
      case 'JOIN':
        this.retry = 0;
        this.setState('connected');
        break;
      case 'ROOMSTATE':
        if (irc.tags['room-id'] && irc.tags['room-id'] !== this.roomId) {
          this.roomId = irc.tags['room-id'];
          this.emit('room', { roomId: this.roomId, channel: this.channel });
        }
        break;
      case 'PRIVMSG':
        this.emit('message', toChatMessage(irc));
        break;
      case 'USERNOTICE': {
        this.emit('notice', toUserNotice(irc));
        break;
      }
      case 'CLEARCHAT':
        this.emit('clearchat', {
          login: (irc.params[1] || '').toLowerCase(),
          userId: irc.tags['target-user-id'] || '',
        });
        break;
      case 'CLEARMSG':
        this.emit('clearmsg', { id: irc.tags['target-msg-id'] });
        break;
      case 'NOTICE':
        if (/msg_channel_suspended|msg_banned/.test(irc.tags['msg-id'] || '')) {
          this.setState('disconnected');
        }
        break;
      default:
        break;
    }
  }
}
