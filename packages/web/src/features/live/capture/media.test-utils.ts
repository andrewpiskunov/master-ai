import { vi } from "vitest";

export function fakeStream(id = "a") {
  const track = { stop: vi.fn(), getSettings: () => ({ deviceId: id }), onended: null as (() => void) | null };
  return { track, stream: { getAudioTracks: () => [track], getTracks: () => [track] } };
}

export function fakeAudio() {
  const close = vi.fn();
  const inputs = [
    { kind: "audioinput", deviceId: "a", label: "Петличка" },
    { kind: "audioinput", deviceId: "b", label: "Стол" },
  ];
  const getUserMedia = vi.fn();
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true, value: { getUserMedia, enumerateDevices: async () => inputs },
  });
  const ports: { onmessage?: (event: { data: { samples: Float32Array; frame: number } }) => void }[] = [];
  vi.stubGlobal("AudioContext", class {
    resume = vi.fn();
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
  function talk(index = 0, start = 0) {
    for (let i = 0; i < 80; i++) {
      const samples = new Float32Array(320).fill(i >= 20 && i < 45 ? 0.1 : 0);
      ports[index].onmessage?.({ data: { samples, frame: (start + i) * 320 } });
    }
  }
  return { getUserMedia, close, talk, ports };
}

export function resetAudio() {
  Reflect.deleteProperty(navigator, "mediaDevices");
  vi.unstubAllGlobals();
}
