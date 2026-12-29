const fs = require('fs');
const path = require('path');
const { app } = require('electron');

// Module rects are fractions (0..1) of the full display resolution so the layout
// survives resolution / DPI scaling changes.
const DEFAULTS = {
  twitch: {
    channel: '',
  },
  display: {
    id: null,
    hideFromCapture: false,
    captureCompatible: true,
  },
  hotkeys: {
    editMode: 'Control+Shift+F9',
    toggleOverlay: 'Control+Shift+F10',
    skipVideo: 'Control+Shift+F11',
    pauseVideo: 'Control+Shift+F12',
    skipImage: 'Control+Shift+F8',
    skipSpotify: 'Control+Shift+F7',
    youtubePause: 'Control+Shift+F6',
    youtubeStop: '',
    youtubeSeekBack: '',
    youtubeSeekForward: '',
    youtubeMute: '',
  },
  updates: {
    githubToken: '',
  },
  modules: {
    chat: {
      enabled: true,
      rect: { x: 0.01, y: 0.3, w: 0.2, h: 0.55 },
      fontSize: 18,
      maxMessages: 40,
      messageLifetime: 0,
      backgroundOpacity: 0.35,
      showBadges: true,
      thirdPartyEmotes: true,
      hideCommands: false,
      hiddenUsers: ['nightbot', 'streamelements', 'moobot', 'fossabot', 'wizebot'],
    },
    video: {
      enabled: true,
      rect: { x: 0.62, y: 0.04, w: 0.36, h: 0.5 },
      chatEnabled: true,
      trigger: 'link',
      command: '!video',
      permission: 'everyone',
      platforms: { youtube: true, tiktok: true, instagram: true, x: true },
      channelPoints: { enabled: false, rewardId: '' },
      subCredits: {
        enabled: false,
        creditLifetime: 600,
        maxCreditsPerUser: 5,
        triggers: {
          sub: false,
          resub: false,
          subgift: true,
          submysterygift: true,
          creditPerGift: true,
          rewardRecipient: false,
        },
      },
      maxDuration: 180,
      volume: 50,
      maxQueue: 15,
      maxPerUser: 2,
      userCooldown: 30,
      showQueue: true,
      autoResize: true,
      skipCommand: '!skip',
      clearCommand: '!vclear',
      cookiesFromBrowser: '',
    },
    subImage: {
      enabled: true,
      rect: { x: 0.32, y: 0.14, w: 0.36, h: 0.56 },
      provider: 'pollinations',
      apiKey: '',
      model: 'flux',
      customEndpoint: '',
      aspectRatio: '1:1',
      command: '!img',
      displayDuration: 25,
      creditLifetime: 600,
      maxQueue: 10,
      maxCreditsPerUser: 5,
      channelPoints: { enabled: false, rewardId: '' },
      triggers: {
        sub: true,
        resub: true,
        subgift: true,
        submysterygift: true,
        creditPerGift: true,
        rewardRecipient: false,
      },
      showPrompt: true,
      showToast: true,
      blockedWords: [],
      skipCommand: '!imgskip',
      clearCommand: '!imgclear',
      grantCommand: '!imggive',
    },
    spotify: {
      enabled: true,
      rect: { x: 0.01, y: 0.915, w: 0.17, h: 0.065 },
      clientId: '',
      chatEnabled: true,
      command: '!sr',
      allowDirectLinks: false,
      permission: 'everyone',
      channelPoints: { enabled: false, rewardId: '' },
      subCredits: {
        enabled: false,
        creditLifetime: 600,
        maxCreditsPerUser: 5,
        triggers: {
          sub: false,
          resub: false,
          subgift: true,
          submysterygift: true,
          creditPerGift: true,
          rewardRecipient: false,
        },
      },
      maxDuration: 420,
      userCooldown: 60,
      allowExplicit: true,
      hideWhenPaused: false,
      pauseOnVideo: true,
      backgroundOpacity: 0.5,
      showToast: true,
      skipCommand: '!srskip',
      voteSkip: {
        enabled: true,
        command: '!voteskip',
        votesRequired: 3,
        permission: 'everyone',
      },
    },
    youtube: {
      enabled: true,
      rect: { x: 0.62, y: 0.56, w: 0.36, h: 0.38 },
      volume: 60,
      muted: false,
      playbackRate: 1,
      loop: false,
      opacity: 1,
      showInfo: true,
      autoResize: true,
      showToast: true,
    },
  },
};

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function deepMerge(base, patch) {
  const out = Array.isArray(base) ? [...base] : { ...base };
  for (const [key, value] of Object.entries(patch || {})) {
    if (isPlainObject(value) && isPlainObject(base?.[key])) {
      out[key] = deepMerge(base[key], value);
    } else {
      out[key] = value;
    }
  }
  return out;
}

class ConfigStore {
  constructor() {
    this.file = path.join(app.getPath('userData'), 'config.json');
    this.data = structuredClone(DEFAULTS);
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8').replace(/^\uFEFF/, ''));
      this.data = deepMerge(DEFAULTS, raw);
    } catch {
      // First launch or corrupted file: keep defaults.
    }
    this.saveTimer = null;
  }

  get() {
    return this.data;
  }

  patch(partial) {
    this.data = deepMerge(this.data, partial);
    this.scheduleSave();
    return this.data;
  }

  resetLayout() {
    for (const [id, mod] of Object.entries(DEFAULTS.modules)) {
      this.data.modules[id].rect = { ...mod.rect };
    }
    this.scheduleSave();
    return this.data;
  }

  scheduleSave() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.saveNow(), 300);
  }

  saveNow() {
    clearTimeout(this.saveTimer);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2));
  }
}

module.exports = { ConfigStore, DEFAULTS };
