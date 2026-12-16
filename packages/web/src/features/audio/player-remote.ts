// Связь голосового режима с плеером: живой анализ просит сменить трек, плеер сообщает,
// что играет и не выбрал ли мастер трек сам.
export type PlayerState = {
  trackId: string | null;
  playing: boolean;
  // manual — трек включил мастер, auto — голосовой режим или переход к следующему.
  startedBy: "manual" | "auto" | null;
  // Мастер закрепил текущий трек: автоматика его не меняет.
  locked: boolean;
};
type Remote = { play: (trackId: string) => void };

let remote: Remote | null = null;
let state: PlayerState = { trackId: null, playing: false, startedBy: null, locked: false };
const listeners = new Set<() => void>();

export const playerRemote = {
  // Плеер регистрируется при открытии сессии и снимается при выходе.
  connect(next: Remote) {
    remote = next;
    return () => { if (remote === next) remote = null; };
  },
  play(trackId: string): boolean {
    if (!remote || state.locked) return false;
    remote.play(trackId);
    return true;
  },
  getState: () => state,
  setState(next: PlayerState) {
    state = next;
    listeners.forEach((listener) => listener());
  },
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => { listeners.delete(listener); };
  },
};
