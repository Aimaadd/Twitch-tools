const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { app } = require('electron');
const { EventEmitter } = require('events');

const YTDLP_URL = 'https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp.exe';
const RESOLVE_TIMEOUT_MS = 120_000;

class MediaManager extends EventEmitter {
  constructor() {
    super();
    this.binDir = path.join(app.getPath('userData'), 'bin');
    this.bin = path.join(this.binDir, 'yt-dlp.exe');
    this.mediaDir = path.join(os.tmpdir(), 'twitch-overlay-media');
    this.status = { state: 'unknown', version: null, message: '' };
    this.installing = null;
    this.children = new Set();
    this.clearMedia();
  }

  destroy() {
    for (const child of this.children) {
      try {
        child.kill();
      } catch {
        // Ignore already exited processes.
      }
    }
    this.children.clear();
    this.clearMedia();
  }

  setStatus(patch) {
    this.status = { ...this.status, ...patch };
    this.emit('status', this.status);
  }

  clearMedia() {
    fs.rmSync(this.mediaDir, { recursive: true, force: true });
    fs.mkdirSync(this.mediaDir, { recursive: true });
  }

  run(args, { timeout = RESOLVE_TIMEOUT_MS } = {}) {
    return new Promise((resolve) => {
      const child = spawn(this.bin, args, { windowsHide: true });
      this.children.add(child);
      let stdout = '';
      let stderr = '';
      const timer = setTimeout(() => child.kill(), timeout);
      const cleanup = () => {
        clearTimeout(timer);
        this.children.delete(child);
      };
      child.stdout.on('data', (d) => (stdout += d));
      child.stderr.on('data', (d) => (stderr += d));
      child.on('error', (err) => {
        cleanup();
        resolve({ code: -1, stdout, stderr: stderr + String(err) });
      });
      child.on('close', (code) => {
        cleanup();
        resolve({ code, stdout, stderr });
      });
    });
  }

  async ensureInstalled() {
    if (this.installing) return this.installing;
    this.installing = (async () => {
      try {
        if (!fs.existsSync(this.bin)) {
          this.setStatus({ state: 'installing', message: 'Téléchargement de yt-dlp…' });
          fs.mkdirSync(this.binDir, { recursive: true });
          const res = await fetch(YTDLP_URL);
          if (!res.ok) throw new Error(`HTTP ${res.status}`);
          const tmp = `${this.bin}.download`;
          fs.writeFileSync(tmp, Buffer.from(await res.arrayBuffer()));
          fs.renameSync(tmp, this.bin);
        }
        const { code, stdout } = await this.run(['--version'], { timeout: 30_000 });
        if (code !== 0) throw new Error('yt-dlp ne démarre pas');
        this.setStatus({ state: 'ready', version: stdout.trim(), message: '' });
        return true;
      } catch (err) {
        this.setStatus({ state: 'error', message: `yt-dlp indisponible : ${err.message}` });
        return false;
      } finally {
        this.installing = null;
      }
    })();
    return this.installing;
  }

  async update() {
    if (!fs.existsSync(this.bin)) return this.ensureInstalled();
    this.setStatus({ state: 'installing', message: 'Mise à jour de yt-dlp…' });
    await this.run(['-U'], { timeout: 120_000 });
    return this.ensureInstalled();
  }

  /**
   * Downloads a video into the temp media folder so the overlay can play it in a
   * plain <video> element (uniform controls, volume and "ended" detection).
   */
  async resolve(url, { maxDuration = 0, cookiesFromBrowser = '' } = {}) {
    if (this.status.state !== 'ready' && !(await this.ensureInstalled())) {
      return { ok: false, error: 'ytdlp_missing' };
    }

    const args = [
      '--no-playlist',
      '--no-warnings',
      '--no-progress',
      '--restrict-filenames',
      '--socket-timeout', '15',
      '--max-filesize', '400M',
      '-f', 'b[ext=mp4][vcodec!=none][acodec!=none]/b[vcodec!=none][acodec!=none]/b',
      '-o', path.join(this.mediaDir, '%(extractor_key)s_%(id)s_%(epoch)s.%(ext)s'),
      '--no-simulate',
      '-O', 'after_move:%(.{filepath,title,duration,uploader,width,height})j',
    ];
    if (maxDuration > 0) args.push('--match-filter', `duration <=? ${maxDuration}`);
    if (cookiesFromBrowser) args.push('--cookies-from-browser', cookiesFromBrowser);
    args.push(url);

    const { code, stdout, stderr } = await this.run(args);
    const line = stdout.split(/\r?\n/).reverse().find((l) => l.trim().startsWith('{'));

    if (!line) {
      const out = `${stdout}\n${stderr}`;
      if (/does not pass filter/i.test(out)) return { ok: false, error: 'too_long' };
      if (/login|cookies|private|rate-limit|not available/i.test(out)) {
        return { ok: false, error: 'unavailable', detail: lastErrorLine(stderr) };
      }
      return { ok: false, error: 'failed', detail: lastErrorLine(stderr) || `code ${code}` };
    }

    const info = JSON.parse(line);
    return {
      ok: true,
      file: path.basename(info.filepath),
      title: info.title || '',
      duration: info.duration || 0,
      uploader: info.uploader || '',
      width: info.width || 0,
      height: info.height || 0,
    };
  }

  release(file) {
    const full = path.join(this.mediaDir, path.basename(String(file)));
    fs.rm(full, { force: true }, () => {});
  }
}

function lastErrorLine(stderr) {
  const lines = stderr.split(/\r?\n/).filter((l) => /ERROR/i.test(l));
  return (lines.pop() || '').replace(/^ERROR:\s*/i, '').slice(0, 200);
}

module.exports = { MediaManager };
