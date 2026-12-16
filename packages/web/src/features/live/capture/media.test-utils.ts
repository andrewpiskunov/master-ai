import { vi } from "vitest";

export const savedSpeech = {
  active: "cloud" as const, language: "ru",
  models: [{ id: "gigaam-v4" as const, name: "GigaAM v4", size: 247400177, url: "https://example.com", installed: true, compatible: true }],
  local: true, settings: { baseUrl: "http://127.0.0.1:8080", path: "/speech", language: "ru", model: "turbo" },
  hasApiKey: false, fingerprint: "a".repeat(64),
};

export function fakeStream(id = "a", groupId?: string) {
  const track = { stop: vi.fn(), getSettings: () => ({ deviceId: id, groupId }), onended: null as (() => void) | null };
  return { track, stream: { getAudioTracks: () => [track], getTracks: () => [track] } };
}

export function fakeCall(options: { silent?: boolean; coupled?: boolean; surface?: string } = {}) {
  const audio = { ...fakeStream().track, readyState: "live" };
  const video = {
    readyState: "live", getSettings: () => ({ displaySurface: options.surface ?? "browser" }),
    applyConstraints: vi.fn(async () => {}),
    stop: vi.fn(() => {
      video.readyState = "ended";
      if (options.coupled) audio.readyState = "ended";
    }),
  };
  const getAudioTracks = () => options.silent ? [] : [audio];
  return { audio, video, stream: { getAudioTracks, getVideoTracks: () => [video], getTracks: () => [video, ...getAudioTracks()] } };
}

export function fakeAudio() {
  const close = vi.fn();
  const inputs = [
    { kind: "audioinput", deviceId: "a", label: "Петличка" },
    { kind: "audioinput", deviceId: "b", label: "Стол" },
  ];
  const getUserMedia = vi.fn();
  const media = Object.assign(new EventTarget(), { getUserMedia, enumerateDevices: async () => inputs });
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true, value: media,
  });
  const ports: { onmessage?: (event: { data: { samples: Float32Array; frame: number } }) => void }[] = [];
  const contexts: { currentTime: number; state: string; onstatechange?: () => void }[] = [];
  const resume = vi.fn(async () => {});
  vi.stubGlobal("AudioContext", class {
    constructor() { contexts.push(this); }
    state = "running";
    resume = resume;
    currentTime = 0;
    audioWorklet = { addModule: vi.fn() };
    close = close;
    createMediaStreamSource() { return { connect: vi.fn() }; }
  });
  vi.stubGlobal("AudioWorkletNode", class {
    port = { onmessage: undefined, close: vi.fn() };
    constructor() { ports.push(this.port); }
    connect = vi.fn();
    disconnect = vi.fn();
  });
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = vi.fn(() => "blob:voice");
    static revokeObjectURL = vi.fn();
  });
  const silence = new Float32Array(320);
  const speech = new Float32Array(320).fill(0.1);
  function block(index: number, position: number, voiced = false) {
    ports[index].onmessage?.({ data: { samples: voiced ? speech : silence, frame: position * 320 } });
  }
  function talk(index = 0, start = 0, from = 0, to = 80) {
    for (let i = from; i < to; i++) {
      block(index, start + i, i >= 20 && i < 45);
    }
  }
  return { getUserMedia, close, talk, ports, media, contexts, resume, block };
}

export function resetAudio() {
  localStorage.clear();
  Reflect.deleteProperty(navigator, "mediaDevices");
  Reflect.deleteProperty(navigator, "locks");
  vi.unstubAllGlobals();
}
