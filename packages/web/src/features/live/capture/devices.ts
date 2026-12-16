import type { SpeechSource } from "@master-ai/shared";

export const players = ["player1", "player2", "player3", "player4"] as const;
export type Player = typeof players[number];
export type InputId = SpeechSource | Player | "call";
export type Devices = Partial<Record<InputId, string>> & { characters?: Partial<Record<Player, string>> };
export const roles = {
  gm: "Мастер", table: "Игроки", call: "Звук звонка",
  player1: "Игрок 1", player2: "Игрок 2", player3: "Игрок 3", player4: "Игрок 4",
};
export const sources = Object.keys(roles) as InputId[];
export const devicesKey = "master-ai:voice-devices";

export function isPlayer(source: InputId): source is Player {
  return source !== "gm" && source !== "table" && source !== "call";
}

export function rememberedDevices(): Devices {
  try {
    const saved = JSON.parse(localStorage.getItem(devicesKey) ?? "null");
    const devices: Devices = {};
    for (const id of sources) {
      if (typeof saved?.[id] !== "string" || !saved[id]) continue;
      devices[id] = saved[id];
      if (isPlayer(id) && typeof saved.characters?.[id] === "string") {
        (devices.characters ??= {})[id] = saved.characters[id];
      }
    }
    if (Object.keys(devices).length) return devices;
  } catch { /* Хранилище браузера может быть недоступно. */ }
  return { gm: "default" };
}

export function callSupported() {
  return typeof navigator.mediaDevices?.getDisplayMedia === "function";
}

export function deviceError(devices: Devices, characterIds: string[]) {
  const selected = sources.filter((id) => devices[id]);
  if (!selected.length) return "Добавьте хотя бы один источник.";
  if (devices.call && !callSupported()) return "Уберите звук звонка или откройте игру в браузере с поддержкой показа вкладок.";
  const mics = selected.filter((id) => id !== "call").map((id) => devices[id]);
  if (new Set(mics).size !== mics.length) return "Выбран один и тот же микрофон. Оставьте одну роль или выберите другое устройство.";
  const ids = selected.filter(isPlayer).map((id) => devices.characters?.[id]);
  if (ids.some((id) => !id || !characterIds.includes(id))) return "Выберите для каждого игрока персонажа этой кампании.";
  if (new Set(ids).size !== ids.length) return "Для каждого микрофона выберите своего персонажа.";
}
