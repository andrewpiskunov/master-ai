type Player = {
  playVideo(): void;
  pauseVideo(): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  setVolume(volume: number): void;
  loadVideoById(options: { videoId: string; startSeconds: number }): void;
  cueVideoById(options: { videoId: string; startSeconds: number }): void;
  getCurrentTime(): number;
  getDuration(): number;
  destroy(): void;
};

type YouTubeApi = {
  Player: new (target: HTMLElement, options: {
    host: string; width: string; height: number; videoId: string;
    playerVars: { origin: string; playsinline: number; controls: number; start: number };
    events: {
      onReady(): void;
      onStateChange(event: { data: number }): void;
      onError(event: { data: number }): void;
      onAutoplayBlocked(): void;
    };
  }) => Player;
};

const youtube = window as Window & { YT?: YouTubeApi; onYouTubeIframeAPIReady?: () => void };
let loading: Promise<YouTubeApi> | undefined;

function loadApi() {
  if (youtube.YT?.Player) return Promise.resolve(youtube.YT);
  if (loading) return loading;
  loading = new Promise<YouTubeApi>((resolve, reject) => {
    const script = document.createElement("script");
    function fail() {
      clearTimeout(timer);
      script.remove();
      loading = undefined;
      delete youtube.onYouTubeIframeAPIReady;
      reject();
    }
    const timer = setTimeout(fail, 10000);
    youtube.onYouTubeIframeAPIReady = () => {
      if (!youtube.YT?.Player) return fail();
      clearTimeout(timer);
      delete youtube.onYouTubeIframeAPIReady;
      resolve(youtube.YT);
    };
    script.onerror = fail;
    script.src = "https://www.youtube.com/iframe_api";
    document.head.append(script);
  });
  return loading;
}

function errorMessage(code?: number) {
  if (code === 100) return "Видео удалено или закрыто. Выберите другое.";
  if (code === 101 || code === 150) return "YouTube ограничил встраивание или требует вход. Откройте видео на YouTube или выберите другое.";
  if (code === 153) return "YouTube не видит адрес страницы (153). Проверьте блокировщик и настройки браузера.";
  return "YouTube недоступен. Проверьте интернет и блокировщик.";
}

export type VideoEvents = {
  error(message: string): void;
  state?(playing: boolean): void;
  ended?(): void;
  time?(seconds: number, duration: number): void;
  blocked?(): void;
};

// Видео играет в углу игры или в отдельном окне. Плеер различий не видит.
export interface VideoDeck {
  readonly playing: boolean;
  readonly paused: boolean;
  start(videoId: string, at?: number, paused?: boolean): Promise<void> | void;
  play(): void;
  pause(): void;
  seek(seconds: number): void;
  setVolume(volume: number): void;
  destroy(): void;
}

export class YouTubeDeck implements VideoDeck {
  private player?: Player;
  private timer?: ReturnType<typeof setTimeout>;
  private clock?: ReturnType<typeof setInterval>;
  private ready = false;
  private disposed = false;
  private volume = 0.5;
  private stopped = false;
  private wanted?: { videoId: string; startSeconds: number };

  get playing() { return this.ready && !this.stopped; }
  get paused() { return this.stopped; }

  constructor(private container: HTMLElement, private events: VideoEvents) {}

  async start(videoId: string, at = 0, paused = this.stopped) {
    this.stopped = paused;
    const loading = !!this.wanted;
    this.wanted = { videoId, startSeconds: at };
    if (loading) {
      if (this.ready) this.open();
      return;
    }
    try {
      const api = await loadApi();
      if (this.disposed) return;
      const target = document.createElement("div");
      this.container.replaceChildren(target);
      this.watch();
      const opened = this.wanted;
      this.player = new api.Player(target, {
        host: "https://www.youtube-nocookie.com", width: "100%", height: 200, videoId: opened.videoId,
        playerVars: { origin: location.origin, playsinline: 1, controls: 1, start: Math.floor(opened.startSeconds) },
        events: {
          onReady: () => {
            if (this.disposed) return;
            this.ready = true;
            clearTimeout(this.timer);
            this.setVolume(this.volume);
            if (this.wanted !== opened) this.open();
            else if (!this.stopped) this.play();
            if (this.events.time) this.clock = setInterval(() => {
              if (this.player) this.events.time?.(this.player.getCurrentTime(), this.player.getDuration());
            }, 500);
          },
          onError: ({ data }) => this.fail(data),
          onStateChange: ({ data }) => {
            if (this.disposed) return;
            if (data === 3) return this.watch();
            if (data !== 0 && data !== 1 && data !== 2) return;
            clearTimeout(this.timer);
            this.stopped = data !== 1;
            if (data === 0) this.events.ended?.();
            else this.events.state?.(!this.stopped);
          },
          onAutoplayBlocked: () => {
            if (this.disposed) return;
            this.pause();
            this.events.state?.(false);
            this.events.blocked?.();
          },
        },
      });
    } catch {
      this.fail();
    }
  }

  // Следующий ролик открываем в том же плеере. Свёрнутое окно уже получило
  // право на звук, а новый плеер пришлось бы снова разрешать щелчком.
  private open() {
    if (this.stopped) { this.player?.cueVideoById(this.wanted!); return; }
    this.watch();
    this.player?.loadVideoById(this.wanted!);
  }

  private watch() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.fail(), 12000);
  }

  private fail(code?: number) {
    if (this.disposed) return;
    this.destroy();
    this.events.error(errorMessage(code));
  }

  play() {
    this.stopped = false;
    if (!this.ready) return;
    this.watch();
    this.player?.playVideo();
  }

  pause() {
    this.stopped = true;
    if (!this.ready) return;
    clearTimeout(this.timer);
    this.player?.pauseVideo();
  }

  seek(seconds: number) {
    if (this.ready) this.player?.seekTo(seconds, true);
  }

  setVolume(volume: number) {
    this.volume = volume;
    if (this.ready) this.player?.setVolume(Math.round(volume * 100));
  }

  destroy() {
    if (this.disposed) return;
    this.disposed = true;
    this.stopped = true;
    clearInterval(this.clock);
    clearTimeout(this.timer);
    this.player?.destroy();
    this.player = undefined;
    this.container.replaceChildren();
  }
}
