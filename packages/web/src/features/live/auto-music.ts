import type { LiveAnalysis } from "@master-ai/shared";
import type { PlayerState } from "../audio/player-remote.js";

// Здесь подключается подбор трека из shared/lib/auto-music.
export function autoMusic(_campaignId: string, _analysis: LiveAnalysis, _player: PlayerState): string | null {
  return null;
}
