const { EventEmitter } = require('events');

class UpdaterService extends EventEmitter {
  constructor({ isPackaged = false, version = '1.0.0', autoUpdater = null } = {}) {
    super();
    this.isPackaged = !!isPackaged;
    this.version = String(version || '1.0.0');
    this.autoUpdater = autoUpdater;
    this.token = '';
    this.state = {
      status: this.isPackaged ? 'idle' : 'dev',
      currentVersion: this.version,
      availableVersion: null,
      progress: 0,
      message: this.isPackaged
        ? 'Prêt à vérifier les mises à jour.'
        : 'Mode développement : les mises à jour automatiques fonctionnent sur la version installée (.exe Setup).',
    };

    if (this.isPackaged && !this.autoUpdater) {
      try {
        ({ autoUpdater: this.autoUpdater } = require('electron-updater'));
      } catch (err) {
        this.state = {
          ...this.state,
          status: 'error',
          message: `Module de mise à jour indisponible : ${err.message}`,
        };
      }
    }

    if (this.autoUpdater) {
      this.autoUpdater.autoDownload = false;
      this.autoUpdater.autoInstallOnAppQuit = true;
      this.bindEvents();
    }
  }

  setState(patch) {
    this.state = { ...this.state, ...patch };
    this.emit('state', this.state);
  }

  getState() {
    return this.state;
  }

  setToken(token) {
    this.token = String(token || '').trim();
    if (!this.autoUpdater) return;
    if (this.token) {
      this.autoUpdater.requestHeaders = { Authorization: `token ${this.token}` };
    } else {
      this.autoUpdater.requestHeaders = {};
    }
  }

  bindEvents() {
    this.autoUpdater.on('checking-for-update', () => {
      this.setState({ status: 'checking', message: 'Recherche de mise à jour…', progress: 0 });
    });

    this.autoUpdater.on('update-available', (info) => {
      const ver = info?.version || '';
      this.setState({
        status: 'available',
        availableVersion: ver,
        progress: 0,
        message: ver ? `Version ${ver} disponible !` : 'Une mise à jour est disponible !',
      });
    });

    this.autoUpdater.on('update-not-available', () => {
      this.setState({
        status: 'up-to-date',
        availableVersion: null,
        progress: 0,
        message: `Tu utilises déjà la dernière version (v${this.version}).`,
      });
    });

    this.autoUpdater.on('download-progress', (p) => {
      const pct = Math.max(0, Math.min(100, Math.round(Number(p?.percent) || 0)));
      this.setState({
        status: 'downloading',
        progress: pct,
        message: `Téléchargement de la mise à jour… ${pct}%`,
      });
    });

    this.autoUpdater.on('update-downloaded', (info) => {
      const ver = info?.version || this.state.availableVersion || '';
      this.setState({
        status: 'downloaded',
        availableVersion: ver,
        progress: 100,
        message: `Version ${ver} prête à être installée.`,
      });
    });

    this.autoUpdater.on('error', (err) => {
      const raw = String(err?.message || err || 'Erreur inconnue');
      let hint;
      if (/ENOENT.*app-update\.yml/i.test(raw)) {
        hint = "Utilise l'installeur Setup (.exe) pour activer les mises à jour automatiques (non supporté en mode portable).";
      } else if (/404|401|403/.test(raw)) {
        hint = 'Impossible de lire les Releases GitHub (vérifie que le dépôt est public ou renseigne un token GitHub).';
      } else {
        hint = `Erreur de mise à jour : ${raw.slice(0, 180)}`;
      }
      this.setState({ status: 'error', message: hint });
    });
  }

  async checkForUpdates() {
    if (!this.isPackaged || !this.autoUpdater) {
      return { ok: false, state: this.state };
    }
    if (this.state.status === 'checking' || this.state.status === 'downloading' || this.state.status === 'downloaded') {
      return { ok: true, state: this.state };
    }
    try {
      this.setToken(this.token);
      await this.autoUpdater.checkForUpdates();
      return { ok: true, state: this.state };
    } catch (err) {
      this.setState({ status: 'error', message: `Échec de la vérification : ${String(err?.message || err).slice(0, 180)}` });
      return { ok: false, state: this.state };
    }
  }

  async downloadUpdate() {
    if (!this.isPackaged || !this.autoUpdater) {
      return { ok: false, state: this.state };
    }
    try {
      this.setState({ status: 'downloading', progress: 0, message: 'Démarrage du téléchargement…' });
      await this.autoUpdater.downloadUpdate();
      return { ok: true, state: this.state };
    } catch (err) {
      this.setState({ status: 'error', message: `Échec du téléchargement : ${String(err?.message || err).slice(0, 180)}` });
      return { ok: false, state: this.state };
    }
  }

  quitAndInstall() {
    if (!this.isPackaged || !this.autoUpdater) return false;
    this.autoUpdater.quitAndInstall(false, true);
    return true;
  }
}

module.exports = { UpdaterService };
