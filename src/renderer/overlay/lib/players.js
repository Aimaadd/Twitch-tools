// Player adapters share one interface:
//   new XPlayer(stage, item, { volume, onStart, onEnd, onError, onProgress })
//   .togglePause() -> boolean (paused), .setVolume(0..100), .destroy()

import { YouTubeEndDetector } from './youtube-watch.js';

export class FilePlayer {
  constructor(stage, item, opts) {
    this.opts = opts;
    this.started = false;
    const video = document.createElement('video');
    video.className = 'player-video';
    video.src = `/media/${encodeURIComponent(item.file)}`;
    video.autoplay = true;
    video.playsInline = true;
    video.volume = opts.volume / 100;
    video.addEventListener('loadedmetadata', () => {
      if (video.videoWidth > 0 && video.videoHeight > 0) {
        opts.onAspectRatio?.(video.videoWidth, video.videoHeight);
      }
    });
    video.addEventListener('playing', () => {
      if (!this.started) {
        this.started = true;
        opts.onStart?.({
          duration: video.duration,
          width: video.videoWidth || 0,
          height: video.videoHeight || 0,
        });
      }
    });
    video.addEventListener('timeupdate', () => opts.onProgress?.(video.currentTime, video.duration));
    video.addEventListener('ended', () => opts.onEnd());
    video.addEventListener('error', () => opts.onError('playback'));
    stage.append(video);
    this.video = video;
    video.play().catch(() => {});
  }

  togglePause() {
    if (this.video.paused) this.video.play().catch(() => {});
    else this.video.pause();
    return this.video.paused;
  }

  setVolume(v) {
    this.video.volume = v / 100;
  }

  destroy() {
    this.video.pause();
    this.video.removeAttribute('src');
    this.video.load();
    this.video.remove();
  }
}

let ytApiPromise = null;

function loadYouTubeApi() {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (ytApiPromise) return ytApiPromise;
  ytApiPromise = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ytApiPromise = null;
      reject(new Error('youtube_api_timeout'));
    }, 15000);
    window.onYouTubeIframeAPIReady = () => {
      clearTimeout(timer);
      resolve(window.YT);
    };
    const script = document.createElement('script');
    script.src = 'https://www.youtube.com/iframe_api';
    script.onerror = () => {
      clearTimeout(timer);
      ytApiPromise = null;
      reject(new Error('youtube_api_failed'));
    };
    document.head.append(script);
  });
  return ytApiPromise;
}

const YT_ERRORS = { 2: 'invalid', 5: 'playback', 100: 'not_found', 101: 'not_embeddable', 150: 'not_embeddable', 153: 'embed_config' };

export class YouTubePlayer {
  constructor(stage, item, opts) {
    this.opts = opts;
    this.item = item;
    this.player = null;
    this.volume = Number.isFinite(opts.volume) ? opts.volume : 50;
    this.muted = !!opts.muted;
    this.playbackRate = Number.isFinite(opts.playbackRate) ? opts.playbackRate : 1;
    this.paused = false;
    this.destroyed = false;
    this.started = false;
    this.poll = null;
    this.endDetector = new YouTubeEndDetector({ isLive: !!item.isLive });
    const host = document.createElement('div');
    host.className = 'player-embed';
    const target = document.createElement('div');
    host.append(target);
    stage.append(host);
    this.host = host;

    loadYouTubeApi()
      .then((YT) => {
        if (this.destroyed) return;
        this.player = new YT.Player(target, {
          videoId: item.videoId,
          width: '100%',
          height: '100%',
          host: 'https://www.youtube.com',
          playerVars: {
            autoplay: 1,
            controls: 0,
            disablekb: 1,
            fs: 0,
            loop: 0,
            rel: 0,
            playsinline: 1,
            iv_load_policy: 3,
            start: item.start || 0,
            origin: location.origin,
          },
          events: {
            onReady: (e) => {
              e.target.setLoop?.(false);
              e.target.setVolume(this.volume);
              if (this.muted) e.target.mute();
              else e.target.unMute();
              if (this.playbackRate !== 1) e.target.setPlaybackRate?.(this.playbackRate);
              e.target.playVideo();
            },
            onStateChange: (e) => this.onState(e.data),
            onError: (e) => opts.onError(YT_ERRORS[e.data] || 'playback'),
          },
        });
      })
      .catch(() => opts.onError('youtube_api'));
  }

  onState(state) {
    const YT = window.YT;
    if (state === YT.PlayerState.PLAYING) {
      if (this.paused) {
        this.paused = false;
        this.opts.onPauseChange?.(false);
      }
      if (!this.started) {
        this.started = true;
        const data = this.player.getVideoData?.() || {};
        const totalDuration = this.player.getDuration?.() || 0;
        this.opts.onStart?.({
          duration: Math.max(0, totalDuration - (this.item.start || 0)),
          totalDuration,
          title: data.title,
          author: data.author,
        });
        this.poll = setInterval(() => {
          if (this.destroyed || !this.player?.getCurrentTime) return;
          const currentTime = this.player.getCurrentTime();
          const duration = this.player.getDuration();
          const playerState = this.player.getPlayerState?.();
          if (
            this.endDetector.check({
              currentTime,
              duration,
              state: playerState,
              paused: this.paused,
            })
          ) {
            this.player.pauseVideo?.();
            this.opts.onEnd();
            return;
          }
          this.opts.onProgress?.(currentTime, duration);
        }, 250);
      }
    } else if (state === YT.PlayerState.PAUSED) {
      if (!this.paused) {
        this.paused = true;
        this.opts.onPauseChange?.(true);
      }
    } else if (state === YT.PlayerState.ENDED) {
      if (this.endDetector.markEnded()) {
        this.opts.onEnd();
      }
    }
  }

  play() {
    if (!this.player) return;
    this.paused = false;
    this.player.playVideo?.();
  }

  pause() {
    if (!this.player) return;
    this.paused = true;
    this.player.pauseVideo?.();
  }

  togglePause() {
    if (!this.player) return false;
    this.paused = !this.paused;
    if (this.paused) this.player.pauseVideo?.();
    else this.player.playVideo?.();
    return this.paused;
  }

  seekTo(seconds) {
    if (!this.player?.seekTo) return;
    const duration = this.getDuration();
    const target = Math.max(0, duration > 0 ? Math.min(seconds, duration) : seconds);
    this.endDetector.noteSeek(target);
    this.player.seekTo(target, true);
    this.opts.onProgress?.(target, duration);
  }

  seekBy(deltaSeconds) {
    if (!this.player?.getCurrentTime) return;
    this.seekTo(this.getCurrentTime() + deltaSeconds);
  }

  getCurrentTime() {
    return this.player?.getCurrentTime?.() || 0;
  }

  getDuration() {
    return this.player?.getDuration?.() || 0;
  }

  setVolume(v) {
    this.volume = v;
    this.player?.setVolume?.(v);
  }

  setMuted(muted) {
    this.muted = !!muted;
    if (!this.player) return;
    if (this.muted) this.player.mute?.();
    else {
      this.player.unMute?.();
      this.player.setVolume?.(this.volume);
    }
  }

  setPlaybackRate(rate) {
    this.playbackRate = rate;
    this.player?.setPlaybackRate?.(rate);
  }

  destroy() {
    this.destroyed = true;
    clearInterval(this.poll);
    try {
      this.player?.destroy();
    } catch {
      // Player may already be torn down.
    }
    this.host.remove();
  }
}

// TikTok's official embed player, used when yt-dlp can't download the video.
export class TikTokEmbedPlayer {
  constructor(stage, item, opts) {
    this.opts = opts;
    this.paused = false;
    this.started = false;
    const params = new URLSearchParams({
      autoplay: '1',
      controls: '0',
      progress_bar: '0',
      play_button: '0',
      volume_control: '0',
      fullscreen_button: '0',
      timestamp: '0',
      loop: '0',
      music_info: '0',
      description: '0',
      rel: '0',
      native_context_menu: '0',
      closed_caption: '0',
    });
    const iframe = document.createElement('iframe');
    iframe.className = 'player-embed';
    iframe.allow = 'autoplay; encrypted-media; fullscreen';
    iframe.src = `https://www.tiktok.com/player/v1/${item.videoId}?${params}`;
    stage.append(iframe);
    this.iframe = iframe;
    opts.onAspectRatio?.(9, 16);

    this.onMessage = (e) => {
      if (e.source !== iframe.contentWindow) return;
      let data = e.data;
      if (typeof data === 'string') {
        try {
          data = JSON.parse(data);
        } catch {
          return;
        }
      }
      if (!data?.['x-tiktok-player']) return;
      if (data.type === 'onPlayerReady') {
        this.post('unMute');
        this.post('play');
      } else if (data.type === 'onStateChange') {
        if (data.value === 1 && !this.started) {
          this.started = true;
          opts.onStart?.({});
        }
        if (data.value === 0) opts.onEnd();
      } else if (data.type === 'onCurrentTime') {
        opts.onProgress?.(data.value?.currentTime, data.value?.duration);
      } else if (data.type === 'onError') {
        opts.onError('playback');
      }
    };
    window.addEventListener('message', this.onMessage);
  }

  post(type, value) {
    this.iframe.contentWindow?.postMessage({ type, value, 'x-tiktok-player': true }, '*');
  }

  togglePause() {
    this.paused = !this.paused;
    this.post(this.paused ? 'pause' : 'play');
    return this.paused;
  }

  setVolume() {}

  destroy() {
    window.removeEventListener('message', this.onMessage);
    this.iframe.remove();
  }
}
