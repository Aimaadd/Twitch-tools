const DEFAULT_COLORS = [
  '#FF0000', '#0000FF', '#00FF00', '#B22222', '#FF7F50', '#9ACD32', '#FF4500', '#2E8B57',
  '#DAA520', '#D2691E', '#5F9EA0', '#1E90FF', '#FF69B4', '#8A2BE2', '#00FF7F',
];

const SAMPLE_MESSAGES = [
  { displayName: 'Viewer42', color: '#1E90FF', text: 'Exemple de message dans le chat Kappa' },
  { displayName: 'ModDuStream', color: '#00C853', text: 'Glisse ce cadre pour placer le chat 👋' },
  { displayName: 'SuperFan', color: '#FF69B4', text: 'Tire les coins pour le redimensionner' },
];

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function hashColor(login) {
  let h = 0;
  for (const ch of login) h = (h * 31 + ch.charCodeAt(0)) | 0;
  return DEFAULT_COLORS[Math.abs(h) % DEFAULT_COLORS.length];
}

// Lightens colors that would be unreadable on a dark/transparent background.
function readableColor(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return null;
  const n = parseInt(m[1], 16);
  let r = (n >> 16) & 255;
  let g = (n >> 8) & 255;
  let b = n & 255;
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  if (lum < 0.45) {
    const k = 0.45 / Math.max(lum, 0.05);
    const mix = Math.min(0.6, (k - 1) * 0.35);
    r = Math.round(r + (255 - r) * mix);
    g = Math.round(g + (255 - g) * mix);
    b = Math.round(b + (255 - b) * mix);
  }
  return `rgb(${r}, ${g}, ${b})`;
}

function parseEmoteRanges(raw) {
  const ranges = [];
  for (const part of (raw || '').split('/').filter(Boolean)) {
    const [id, positions] = part.split(':');
    for (const pos of (positions || '').split(',')) {
      const [s, e] = pos.split('-').map(Number);
      if (Number.isFinite(s) && Number.isFinite(e)) ranges.push({ id, start: s, end: e });
    }
  }
  return ranges.sort((a, b) => a.start - b.start);
}

function appendWords(container, text, emotes, useThirdParty) {
  for (const token of text.split(/(\s+)/)) {
    if (!token) continue;
    const url = useThirdParty && !/^\s+$/.test(token) ? emotes.emote(token) : null;
    if (url) {
      const img = el('img', 'emote');
      img.src = url;
      img.alt = token;
      container.append(img);
    } else if (/^(https?:\/\/|www\.)\S+/i.test(token)) {
      container.append(el('span', 'link', token));
    } else {
      container.append(document.createTextNode(token));
    }
  }
}

function renderText(container, msg, emotes, useThirdParty) {
  // Twitch emote offsets are expressed in Unicode code points, not UTF-16 units.
  const chars = Array.from(msg.text);
  let cursor = 0;
  for (const r of parseEmoteRanges(msg.emotes)) {
    if (r.start < cursor) continue;
    appendWords(container, chars.slice(cursor, r.start).join(''), emotes, useThirdParty);
    const img = el('img', 'emote');
    img.src = `https://static-cdn.jtvnw.net/emoticons/v2/${r.id}/default/dark/2.0`;
    img.alt = chars.slice(r.start, r.end + 1).join('');
    container.append(img);
    cursor = r.end + 1;
  }
  appendWords(container, chars.slice(cursor).join(''), emotes, useThirdParty);
}

export default {
  id: 'chat',
  label: 'Chat',

  create(root, ctx) {
    root.classList.add('chat-module');
    const list = el('div', 'chat-list');
    root.append(list);
    let cfg = null;
    let editing = false;

    function renderLine(msg, { sample = false, system = '' } = {}) {
      const line = el('div', `chat-line${sample ? ' sample' : ''}${system ? ' system' : ''}`);
      line.dataset.id = msg.id || '';
      line.dataset.login = msg.login || '';

      if (system) line.append(el('div', 'system-text', system));
      if (!msg.text) return line;

      const body = el('div', 'chat-body');
      if (cfg.showBadges && msg.badges?.length) {
        for (const b of msg.badges) {
          const url = ctx.emotes.badge(b.set, b.version);
          if (!url) continue;
          const img = el('img', 'badge');
          img.src = url;
          img.alt = b.set;
          img.onerror = () => img.remove();
          body.append(img);
        }
      }
      const color = readableColor(msg.color) || readableColor(hashColor(msg.login || msg.displayName));
      const name = el('span', 'chat-name', msg.displayName);
      name.style.color = color;
      body.append(name);
      body.append(el('span', 'chat-sep', msg.action ? ' ' : ': '));
      const text = el('span', `chat-text${msg.action ? ' action' : ''}`);
      if (msg.action) text.style.color = color;
      if (sample) text.textContent = msg.text;
      else renderText(text, msg, ctx.emotes, cfg.thirdPartyEmotes);
      body.append(text);
      line.append(body);
      return line;
    }

    function push(line) {
      list.querySelectorAll('.sample').forEach((n) => n.remove());
      list.append(line);
      while (list.childElementCount > Math.max(1, cfg.maxMessages)) list.firstElementChild.remove();
      const lifetime = Number(cfg.messageLifetime) || 0;
      if (lifetime > 0) {
        setTimeout(() => {
          line.classList.add('fading');
          setTimeout(() => line.remove(), 800);
        }, lifetime * 1000);
      }
    }

    function shouldHide(msg) {
      if (cfg.hideCommands && msg.text.trim().startsWith('!')) return true;
      const hidden = (cfg.hiddenUsers || []).map((u) => String(u).trim().toLowerCase());
      return hidden.includes(msg.login);
    }

    function showSamples() {
      if (!editing || list.querySelector('.chat-line:not(.sample)')) return;
      list.replaceChildren(...SAMPLE_MESSAGES.map((m) => renderLine(m, { sample: true })));
    }

    const onMessage = (e) => {
      if (!shouldHide(e.detail)) push(renderLine(e.detail));
    };
    const onNotice = (e) => push(renderLine(e.detail, { system: e.detail.system }));
    const onClearChat = (e) => {
      if (!e.detail.login) list.replaceChildren();
      else list.querySelectorAll(`[data-login="${CSS.escape(e.detail.login)}"]`).forEach((n) => n.remove());
    };
    const onClearMsg = (e) => {
      list.querySelectorAll(`[data-id="${CSS.escape(e.detail.id || '')}"]`).forEach((n) => n.remove());
    };

    ctx.chat.addEventListener('message', onMessage);
    ctx.chat.addEventListener('notice', onNotice);
    ctx.chat.addEventListener('clearchat', onClearChat);
    ctx.chat.addEventListener('clearmsg', onClearMsg);

    return {
      update(next) {
        cfg = next;
        root.style.setProperty('--chat-font-size', `${Number(cfg.fontSize) || 18}px`);
        root.style.setProperty('--chat-bg', `rgba(10, 10, 14, ${Number(cfg.backgroundOpacity) || 0})`);
        root.classList.toggle('no-bg', !(Number(cfg.backgroundOpacity) > 0));
        if (editing) showSamples();
      },
      setEditMode(on) {
        editing = on;
        if (on) showSamples();
        else list.querySelectorAll('.sample').forEach((n) => n.remove());
      },
      destroy() {
        ctx.chat.removeEventListener('message', onMessage);
        ctx.chat.removeEventListener('notice', onNotice);
        ctx.chat.removeEventListener('clearchat', onClearChat);
        ctx.chat.removeEventListener('clearmsg', onClearMsg);
        root.replaceChildren();
      },
    };
  },
};
