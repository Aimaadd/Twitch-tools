import {
  extractCommandPrompt,
  matchesChannelPointReward,
  parseGrantCommand,
  REASON_LABELS,
  SubCreditStore,
} from '../lib/sub-credits.js';

const MAX_PARALLEL_GENERATIONS = 2;
const FADE_OUT_MS = 350;

const ERROR_LABELS = {
  empty_prompt: 'prompt vide',
  blocked: 'prompt bloqué par la modération',
  missing_api_key: 'clé API manquante (voir Réglages)',
  auth: 'clé API invalide ou refusée',
  rate_limit: 'limite API atteinte, réessaie plus tard',
  timeout: 'délai dépassé',
  invalid_endpoint: 'URL personnalisée invalide',
  invalid_image: 'réponse image invalide',
  failed: 'génération impossible',
};

const REFUNDABLE_ERRORS = new Set([
  'missing_api_key',
  'auth',
  'rate_limit',
  'timeout',
  'invalid_endpoint',
  'invalid_image',
  'failed',
]);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function isModOrBroadcaster(roles) {
  return !!(roles?.broadcaster || roles?.moderator);
}

export default {
  id: 'subImage',
  label: 'Images IA',

  create(root, ctx) {
    root.classList.add('subimg-module');

    const placeholder = el('div', 'subimg-placeholder');
    placeholder.append(
      el('div', 'ph-icon', '✦'),
      el('div', 'ph-text', 'Images IA (Subs)'),
      el('div', 'ph-sub', "Les images des abonnés s'afficheront ici pendant 25 s"),
    );

    const card = el('div', 'subimg-card');
    const header = el('div', 'subimg-header');
    const badge = el('span', 'subimg-badge');
    const userLabel = el('span', 'subimg-user');
    const timerLabel = el('span', 'subimg-timer');
    header.append(badge, userLabel, timerLabel);

    const stage = el('div', 'subimg-stage');
    const img = el('img', 'subimg-img');
    img.alt = '';
    stage.append(img);

    const progress = el('div', 'subimg-progress');
    const progressBar = el('div', 'bar');
    progress.append(progressBar);

    const promptBox = el('div', 'subimg-prompt');
    card.append(header, stage, progress, promptBox);

    const toasts = el('div', 'subimg-toasts');
    root.append(placeholder, card, toasts);

    let cfg = null;
    let editing = false;
    const credits = new SubCreditStore();
    const queue = [];
    let current = null;
    let generating = 0;
    let displayTimer = null;
    let fadeTimer = null;
    let tickTimer = null;
    let shownAt = 0;
    let showDurationMs = 25_000;

    function toast(text, kind = 'info', durationMs = 6000) {
      if (kind === 'credit' && cfg && !cfg.showToast) return;
      const t = el('div', `subimg-toast ${kind}`, text);
      toasts.append(t);
      while (toasts.childElementCount > 3) toasts.firstElementChild.remove();
      setTimeout(() => {
        t.classList.add('fading');
        setTimeout(() => t.remove(), 500);
      }, durationMs);
    }

    function statusChanged() {
      root.classList.toggle('showing', !!current);
      ctx.statusChanged();
    }

    function describe(item) {
      return {
        id: item.id,
        prompt: item.prompt,
        user: item.user.displayName,
        login: item.user.login,
        reason: item.reason,
        state: item.state,
        remainingSec:
          item === current && shownAt > 0
            ? Math.max(0, Math.ceil((shownAt + showDurationMs - Date.now()) / 1000))
            : 0,
      };
    }

    // --- Generation queue ------------------------------------------------

    function pumpGenerations() {
      for (const item of queue) {
        if (generating >= MAX_PARALLEL_GENERATIONS) break;
        if (item.state !== 'queued') continue;
        generate(item);
      }
    }

    async function generate(item) {
      item.state = 'generating';
      generating++;
      statusChanged();
      toast(`✦ Génération de l'image de ${item.user.displayName}…`, 'info', 4500);

      let res;
      try {
        res = await ctx.api.generateImage(item.prompt);
      } catch {
        res = { ok: false, error: 'failed' };
      }
      generating--;

      if (!queue.includes(item)) {
        if (res.ok) ctx.api.releaseImage(res.file);
      } else if (res.ok) {
        item.state = 'ready';
        item.file = res.file;
        item.prompt = res.prompt || item.prompt;
      } else {
        item.state = 'failed';
        item.error = res.error;
        if (item.refundable && REFUNDABLE_ERRORS.has(res.error)) {
          credits.grant(item.user.login, item.user.displayName, item.reason, 1, cfg);
        }
        const label = ERROR_LABELS[res.error] || res.detail || res.error || 'erreur';
        toast(`Image de ${item.user.displayName} : ${label}`, 'error', 7000);
      }

      statusChanged();
      pumpGenerations();
      advance();
    }

    // --- Display lifecycle -----------------------------------------------

    function advance() {
      if (current) return;
      while (queue.length && queue[0].state === 'failed') queue.shift();
      const next = queue[0];
      if (!next || next.state !== 'ready') {
        statusChanged();
        return;
      }
      queue.shift();
      show(next);
    }

    let lastReportedSec = -1;

    function updateCountdown() {
      if (!current) return;
      const elapsed = Date.now() - shownAt;
      const remaining = Math.max(0, showDurationMs - elapsed);
      const ratio = showDurationMs > 0 ? remaining / showDurationMs : 0;
      const sec = Math.ceil(remaining / 1000);
      progressBar.style.width = `${(ratio * 100).toFixed(2)}%`;
      timerLabel.textContent = `${sec}s`;
      if (sec !== lastReportedSec) {
        lastReportedSec = sec;
        statusChanged();
      }
    }

    function show(item) {
      current = item;
      showDurationMs = Math.max(3, Number(cfg?.displayDuration) || 25) * 1000;
      shownAt = Date.now();
      lastReportedSec = Math.ceil(showDurationMs / 1000);

      card.classList.remove('leaving');
      badge.textContent = REASON_LABELS[item.reason] || 'Sub';
      badge.className = `subimg-badge ${item.reason}`;
      userLabel.textContent = item.user.displayName;
      promptBox.textContent = `« ${item.prompt} »`;
      promptBox.hidden = cfg?.showPrompt === false;

      progressBar.style.width = '100%';
      timerLabel.textContent = `${Math.ceil(showDurationMs / 1000)}s`;

      img.onerror = () => {
        if (current !== item) return;
        toast(`Impossible d'afficher l'image de ${item.user.displayName}`, 'error');
        finish(item, true);
      };
      img.src = `/media/${encodeURIComponent(item.file)}`;

      tickTimer = setInterval(updateCountdown, 200);
      displayTimer = setTimeout(() => finish(item, false), showDurationMs);
      statusChanged();
    }

    function finish(item, immediate = false) {
      if (current !== item) return;
      clearTimeout(displayTimer);
      clearTimeout(fadeTimer);
      clearInterval(tickTimer);
      displayTimer = null;
      tickTimer = null;

      const cleanup = () => {
        if (current !== item) return;
        img.onerror = null;
        img.removeAttribute('src');
        if (item.file) ctx.api.releaseImage(item.file);
        current = null;
        shownAt = 0;
        card.classList.remove('leaving');
        statusChanged();
        setTimeout(advance, 300);
      };

      if (immediate) {
        cleanup();
      } else {
        card.classList.add('leaving');
        fadeTimer = setTimeout(cleanup, FADE_OUT_MS);
      }
    }

    function removeItems(predicate) {
      for (let i = queue.length - 1; i >= 0; i--) {
        if (predicate(queue[i])) {
          const [item] = queue.splice(i, 1);
          if (item.file) ctx.api.releaseImage(item.file);
        }
      }
      if (current && predicate(current)) finish(current, true);
      statusChanged();
      advance();
    }

    function enqueue(prompt, user, reason, { refundable = true } = {}) {
      const maxQueue = Number(cfg?.maxQueue) || 0;
      const activeQueued = queue.filter((i) => i.state !== 'failed').length;
      if (maxQueue > 0 && activeQueued >= maxQueue) {
        if (refundable) credits.grant(user.login, user.displayName, reason, 1, cfg);
        toast(`File d'images pleine, réessaie dans un instant (${user.displayName})`, 'warn');
        statusChanged();
        return;
      }

      const item = {
        id: crypto.randomUUID(),
        prompt,
        user,
        reason,
        refundable,
        state: 'queued',
        file: null,
      };
      queue.push(item);
      pumpGenerations();
      statusChanged();
    }

    // --- Twitch IRC handlers ---------------------------------------------

    function handleNotice(notice) {
      if (!cfg) return;
      const { granted, directPrompt } = credits.handleNotice(notice, cfg);
      if (directPrompt) {
        enqueue(
          directPrompt.prompt,
          { login: directPrompt.login, displayName: directPrompt.displayName },
          directPrompt.reason,
          { refundable: true },
        );
      } else if (granted.length) {
        const cmd = (cfg.command || '!img').trim();
        for (const g of granted) {
          const plural = g.count > 1 ? `${g.count} images IA` : '1 image IA';
          toast(`★ ${g.displayName} (${REASON_LABELS[g.reason] || 'Sub'}) : ${plural} ! Tape ${cmd} <prompt>`, 'credit', 8000);
        }
      }
      if (granted.length || directPrompt) statusChanged();
    }

    function grantManualCredit(rawUser, rawCount = 1) {
      if (!cfg) return;
      const displayName = String(rawUser || '').trim().replace(/^@+/, '');
      if (!displayName) return;
      const count = Math.max(1, Math.min(20, Math.floor(Number(rawCount) || 1)));
      const added = credits.grant(displayName, displayName, 'gift', count, cfg, Date.now(), { ignoreCap: true });
      if (added > 0) {
        const cmd = (cfg.command || '!img').trim();
        const plural = added > 1 ? `${added} images IA` : '1 image IA';
        toast(`★ ${displayName} (${REASON_LABELS.gift}) : ${plural} ! Tape ${cmd} <prompt>`, 'credit', 8000);
        statusChanged();
      }
    }

    function handleMessage(msg) {
      if (!cfg) return;
      const text = msg.text.trim();
      const lower = text.toLowerCase();
      const isMod = isModOrBroadcaster(msg.roles);

      if (isMod && cfg.skipCommand && lower === cfg.skipCommand.toLowerCase()) {
        if (current) finish(current, true);
        return;
      }
      if (isMod && cfg.clearCommand && lower === cfg.clearCommand.toLowerCase()) {
        removeItems(() => true);
        return;
      }
      if (isMod && cfg.grantCommand) {
        const granted = parseGrantCommand(text, cfg.grantCommand);
        if (granted) {
          grantManualCredit(granted.user, granted.count);
          return;
        }
      }

      if (matchesChannelPointReward(msg, cfg.channelPoints)) {
        const prompt = extractCommandPrompt(text, cfg.command) || text;
        if (!prompt) return;
        enqueue(prompt, { login: msg.login, displayName: msg.displayName }, 'points', { refundable: false });
        return;
      }

      const prompt = extractCommandPrompt(text, cfg.command);
      if (!prompt) return;

      const credit = credits.consume(msg.login);
      if (!credit) return;

      enqueue(prompt, { login: msg.login, displayName: msg.displayName }, credit.reason, { refundable: true });
    }

    const onNotice = (e) => handleNotice(e.detail);
    const onMessage = (e) => handleMessage(e.detail);
    const onClearChat = (e) => {
      if (!e.detail.login) return;
      credits.revokeUser(e.detail.login);
      removeItems((i) => i.user.login === e.detail.login);
    };

    ctx.chat.addEventListener('notice', onNotice);
    ctx.chat.addEventListener('message', onMessage);
    ctx.chat.addEventListener('clearchat', onClearChat);

    // Periodically prune expired credits so Settings stays fresh.
    const pruneInterval = setInterval(() => {
      const before = credits.list().length;
      credits.prune();
      if (credits.list().length !== before) statusChanged();
    }, 15_000);

    return {
      update(next) {
        cfg = next;
        promptBox.hidden = cfg?.showPrompt === false;
      },
      setEditMode(on) {
        editing = on;
        root.classList.toggle('editing', editing);
      },
      command(name, payload) {
        switch (name) {
          case 'image:skip':
            if (current) finish(current, true);
            return;
          case 'image:clear':
            return removeItems(() => true);
          case 'image:remove':
            return removeItems((i) => i.id === payload?.id);
          case 'image:test': {
            const prompt = String(payload?.prompt || '').trim();
            if (!prompt) return;
            return enqueue(prompt, { login: '__streamer__', displayName: 'Toi' }, 'test', { refundable: false });
          }
          case 'image:simulate-sub': {
            const user = String(payload?.user || 'ViewerTest').trim() || 'ViewerTest';
            const kind = payload?.kind === 'subgift' ? 'subgift' : 'sub';
            return handleNotice({
              msgId: kind,
              login: user.toLowerCase(),
              displayName: user,
              text: '',
              originId: '',
              massGiftCount: 0,
              recipientLogin: '',
              recipientDisplayName: '',
            });
          }
          case 'image:grant-credit':
            return grantManualCredit(payload?.user, payload?.count);
          case 'image:revoke-credit':
            if (payload?.login) {
              credits.revokeUser(payload.login);
              statusChanged();
            }
            return;
          default:
            return undefined;
        }
      },
      getStatus() {
        return {
          current: current ? describe(current) : null,
          queue: queue.filter((i) => i.state !== 'failed').map(describe),
          credits: credits.list(),
        };
      },
      destroy() {
        ctx.chat.removeEventListener('notice', onNotice);
        ctx.chat.removeEventListener('message', onMessage);
        ctx.chat.removeEventListener('clearchat', onClearChat);
        clearInterval(pruneInterval);
        clearTimeout(displayTimer);
        clearTimeout(fadeTimer);
        clearInterval(tickTimer);
        if (current?.file) ctx.api.releaseImage(current.file);
        for (const item of queue) if (item.file) ctx.api.releaseImage(item.file);
        queue.length = 0;
        credits.clear();
        current = null;
        root.replaceChildren();
      },
    };
  },
};
