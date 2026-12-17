import type { Database as SqliteDatabase } from "better-sqlite3";
import type { CliProviderInfo, LlmUsage } from "@master-ai/shared";
import type { LLMProvider } from "../llm/provider.js";
import type { LlmTask } from "../llm/resolve.js";
import type { BrainstormService } from "../services/brainstorm.js";
import type { AudioService } from "../services/audio.js";
import type { LiveService } from "../services/live.js";
import type { Director } from "../services/director.js";
import type { SuggestionActions } from "../services/suggestion-actions.js";
import type { SpeechStore } from "../services/speech-store.js";
import type { CampaignService } from "../services/campaigns.js";
import type { GameSystemService } from "../services/game-systems.js";
import type { ConversationService } from "../services/conversations.js";
import type { DocumentService } from "../services/documents.js";
import type { LinkService } from "../services/links.js";
import type { ProposalService } from "../services/proposals.js";
import type { SearchService } from "../services/search.js";
import type { TransferService } from "../services/transfer.js";
import type { UsageService } from "../services/usage.js";
import type { MediaService } from "../services/media.js";
import type { WorkshopImageService } from "../services/workshop-images.js";

export type IdParams = { Params: { id: string } };

// Каждый модуль маршрутов получает через Pick только нужные ему зависимости.
export interface RouteDependencies {
  sqlite?: SqliteDatabase;
  cliProvider: CliProviderInfo;
  campaignsSvc: CampaignService;
  documentsSvc: DocumentService;
  conversationsSvc: ConversationService;
  proposalsSvc: ProposalService;
  brainstormSvc: BrainstormService;
  linksSvc: LinkService;
  searchSvc: SearchService;
  transferSvc: TransferService;
  usageSvc: UsageService;
  mediaSvc: MediaService;
  workshopImagesSvc: WorkshopImageService;
  systemsSvc: GameSystemService;
  audioSvc: AudioService;
  liveSvc: LiveService;
  directorSvc: Director;
  suggestionActions: SuggestionActions;
  speechStore: SpeechStore;
  llmFor: (campaignId?: string | null, task?: LlmTask) => LLMProvider;
  trackUsage: (campaignId: string | null | undefined, feature: string) => {
    onUsage: (usage: LlmUsage) => void;
  };
}
