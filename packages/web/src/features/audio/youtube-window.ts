import { YouTubeDeck, type VideoDeck, type VideoEvents } from "./youtube.js";

// Отдельное окно с официальным плеером YouTube. Игра управляет им по каналу
// вкладки: громкость, приглушение речи и смена треков работают как раньше.
type Command =
  | { type: "hello" }
  | { type: "close" }
  | { type: "load"; request: string; videoId: string; at: number; paused: boolean; volume: number }
  | { type: "play" | "pause" | "stop"; request: string }
  | { type: "seek" | "volume"; request: string; value: number };
type Reply =
  | { type: "ready" | "closed" }
  | { type: "state"; request: string; playing: boolean }
  | { type: "time"; request: string; seconds: number; duration: number }
  | { type: "ended" | "blocked"; request: string }
  | { type: "error"; request: string; message: string };

const key = "master-ai:youtube-window";
const channelName = (id: string) => key + ":" + id;
const validId = (id: string) => /^[0-9a-f-]{36}$/.test(id);

function tabId() {
  try {
    const saved = sessionStorage.getItem(key);
    if (saved && validId(saved)) return saved;
  } catch { /* Без хранилища окно потеряется только после перезагрузки игры. */ }
  const id = crypto.randomUUID();
  try { sessionStorage.setItem(key, id); } catch { /* См. выше. */ }
  return id;
}

class RemoteDeck implements VideoDeck {
  private request = crypto.randomUUID();
  private timer?: ReturnType<typeof setTimeout>;
  private volume = 0.5;
  private started = false;
  private heard = false;
  private disposed = false;
  private stopped = false;

  get playing() { return this.heard && !this.stopped; }
  get paused() { return this.stopped; }

  constructor(private post: (command: Command) => void, private events: VideoEvents) {}

  start(videoId: string, at = 0, paused = this.stopped) {
    this.started = true;
    this.stopped = paused;
    this.post({ type: "load", request: this.request, videoId, at, paused, volume: this.volume });
    // Окно само следит за загрузкой ролика. Здесь ловим лишь зависшее окно.
    if (!paused) this.timer = setTimeout(() => this.fail("Окно YouTube не отвечает. Откройте его заново."), 15_000);
  }

  receive(reply: Reply) {
    if (this.disposed || !("request" in reply) || reply.request !== this.request) return;
    clearTimeout(this.timer);
    this.heard = true;
    if (reply.type === "time") this.events.time?.(reply.seconds, reply.duration);
    else if (reply.type === "state") {
      this.stopped = !reply.playing;
      this.events.state?.(reply.playing);
    } else if (reply.type === "ended") {
      this.stopped = true;
      this.events.ended?.();
    } else if (reply.type === "blocked") {
      this.stopped = true;
      this.events.state?.(false);
      this.events.blocked?.();
    } else if (reply.type === "error") this.fail(reply.message);
  }

  private fail(message: string) {
    if (this.disposed) return;
    this.destroy();
    this.events.error(message);
  }

  play() { this.stopped = false; this.send("play"); }
  pause() { this.stopped = true; this.send("pause"); }
  seek(value: number) { if (this.started) this.post({ type: "seek", request: this.request, value }); }

  setVolume(value: number) {
    this.volume = value;
    if (this.started) this.post({ type: "volume", request: this.request, value });
  }

  private send(type: "play" | "pause") {
    if (this.started) this.post({ type, request: this.request });
  }

  destroy() {
    if (this.disposed) return;
    this.disposed = true;
    this.stopped = true;
    clearTimeout(this.timer);
    if (this.started) this.post({ type: "stop", request: this.request });
  }
}

// Одно окно на вкладку игры. Оно переживает смену сессии и перезагрузку игры.
class YouTubeWindow {
  private id?: string;
  private channel?: BroadcastChannel;
  private popup: Window | null = null;
  private timer?: ReturnType<typeof setInterval>;
  private deck?: RemoteDeck;
  private listeners = new Set<() => void>();
  isOpen = false;

  subscribe = (listener: () => void) => {
    this.connect();
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };
  snapshot = () => this.isOpen;

  private connect() {
    if (this.channel || typeof BroadcastChannel === "undefined") return;
    this.id = tabId();
    this.channel = new BroadcastChannel(channelName(this.id));
    this.channel.onmessage = ({ data }: MessageEvent<Reply>) => {
      if (data?.type === "ready") this.change(true);
      else if (data?.type === "closed") this.change(false);
      else if (data) this.deck?.receive(data);
    };
    this.post({ type: "hello" });
  }

  private post = (command: Command) => {
    try { this.channel?.postMessage(command); } catch { /* Окно закрыли вместе с каналом. */ }
  };

  private change(open: boolean) {
    if (!open) { clearInterval(this.timer); this.popup = null; }
    if (this.isOpen === open) return;
    this.isOpen = open;
    for (const listener of this.listeners) listener();
  }

  // Браузер разрешает новое окно только в ответ на нажатие.
  show() {
    this.connect();
    if (!this.channel) return false;
    if (!this.popup || this.popup.closed) {
      this.popup = window.open("/music-window/" + this.id, key + "-" + this.id, "popup=yes,width=500,height=360");
    }
    if (!this.popup) return false;
    this.popup.focus();
    clearInterval(this.timer);
    // Сообщение о закрытии браузер может не доставить.
    this.timer = setInterval(() => { if (this.popup?.closed) this.change(false); }, 1000);
    return true;
  }

  close() {
    // После перезагрузки игры ссылки на окно нет, поэтому оно закрывается само.
    this.post({ type: "close" });
    this.popup?.close();
    this.change(false);
  }

  createDeck(events: VideoEvents): VideoDeck {
    this.deck = new RemoteDeck(this.post, events);
    return this.deck;
  }
}

export const youtubeWindow = new YouTubeWindow();

// Сторона самого окна. Один плеер на все треки: после первого щелчка
// следующие ролики включаются и в свёрнутом окне.
export function connectPlayerWindow(id: string, container: HTMLElement, show: (state: "waiting" | "playing" | "blocked") => void) {
  if (!validId(id) || typeof BroadcastChannel === "undefined") return;
  const channel = new BroadcastChannel(channelName(id));
  let deck: YouTubeDeck | undefined;
  let request = "";
  const send = (reply: Reply) => channel.postMessage(reply);

  function create() {
    return new YouTubeDeck(container, {
      state: (playing) => { send({ type: "state", request, playing }); if (playing) show("playing"); },
      time: (seconds, duration) => send({ type: "time", request, seconds, duration }),
      ended: () => send({ type: "ended", request }),
      blocked: () => { send({ type: "blocked", request }); show("blocked"); },
      error: (message) => { deck = undefined; send({ type: "error", request, message }); show("waiting"); },
    });
  }
  channel.onmessage = ({ data }: MessageEvent<Command>) => {
    if (data.type === "hello") { send({ type: "ready" }); return; }
    if (data.type === "close") { window.close(); return; }
    if (data.type === "load") {
      request = data.request;
      deck ??= create();
      deck.setVolume(data.volume);
      show("playing");
      void deck.start(data.videoId, data.at, data.paused);
      return;
    }
    if (!deck || data.request !== request) return;
    if (data.type === "play") deck.play();
    else if (data.type === "pause" || data.type === "stop") deck.pause();
    else if (data.type === "seek") deck.seek(data.value);
    else if (data.type === "volume") deck.setVolume(data.value);
  };
  const leave = () => send({ type: "closed" });
  window.addEventListener("pagehide", leave);
  send({ type: "ready" });
  return {
    play: () => deck?.play(),
    disconnect() {
      window.removeEventListener("pagehide", leave);
      deck?.destroy();
      channel.close();
    },
  };
}
