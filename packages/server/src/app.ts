import Fastify, { type FastifyInstance } from "fastify";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import type { Database as SqliteDatabase } from "better-sqlite3";
import { CampaignService } from "./services/campaigns.js";
import { DocumentService } from "./services/documents.js";
import { ConversationService } from "./services/conversations.js";
import { ProposalService } from "./services/proposals.js";
import { BrainstormService } from "./services/brainstorm.js";
import { LinkService } from "./services/links.js";
import { SearchService } from "./services/search.js";
import { UsageService } from "./services/usage.js";
import { TransferService } from "./services/transfer.js";
import { MediaService } from "./services/media.js";
import { WorkshopImageService } from "./services/workshop-images.js";
import { AudioService } from "./services/audio.js";
import { prepareAudioDir } from "./services/audio-files.js";
import { LiveService } from "./services/live.js";
import { Director } from "./services/director.js";
import { SuggestionActions } from "./services/suggestion-actions.js";
import { ImageGenerationJobService } from "./services/image-generation-jobs.js";
import { SpeechStore } from "./services/speech-store.js";
import type { LLMProvider } from "./llm/provider.js";
import { getCliProviderInfo, loadProvider } from "./llm/config.js";
import { providerForCampaign } from "./llm/resolve.js";
import { registerLocalOnly } from "./http/local-only.js";
import type { RouteDependencies } from "./routes/dependencies.js";
import { registerCampaignRoutes } from "./routes/campaign.js";
import { registerDocumentRoutes } from "./routes/document.js";
import { registerLinkRoutes } from "./routes/link.js";
import { registerWorkshopRoutes } from "./routes/workshop.js";
import { registerConversationRoutes } from "./routes/conversation.js";
import { registerAssistantRoutes } from "./routes/assistant.js";
import { registerProposalRoutes } from "./routes/proposal.js";
import { registerLlmRoutes } from "./routes/llm.js";
import { registerTransferRoutes } from "./routes/transfer.js";
import { registerImageRoutes } from "./routes/images.js";
import { registerImageGenerationRoutes } from "./routes/image-generation.js";
import { registerSystemRoutes } from "./routes/systems.js";
import { registerAudioRoutes } from "./routes/audio.js";
import { registerLiveRoutes } from "./routes/live.js";
import { registerSpeechRoutes } from "./routes/speech.js";
import type { LocalSpeech } from "./services/local-speech.js";
import { loadImageGenerator, type ImageGenerator } from "./llm/image-generation.js";

export function buildApp(deps: { db: BetterSQLite3Database; llm?: LLMProvider; sqlite?: SqliteDatabase; imageGenerator?: ImageGenerator; generatedImagesDir?: string; audioDir?: string; audioKitDir?: string; localSpeech?: LocalSpeech }): FastifyInstance {
  const app = Fastify();
  registerLocalOnly(app);

  const llm = deps.llm ?? loadProvider();
  const campaignsSvc = new CampaignService(deps.db);
  // Нейросеть выбирается настройками кампании; без кампании — провайдер по умолчанию.
  const llmFor: RouteDependencies["llmFor"] = (campaignId, task) =>
    providerForCampaign(campaignId ? campaignsSvc.llmConfig(campaignId) : undefined, llm, task);
  const documentsSvc = new DocumentService(deps.db);
  const conversationsSvc = new ConversationService(deps.db);
  const proposalsSvc = new ProposalService(deps.db);
  const usageSvc = new UsageService(deps.db);
  const mediaSvc = new MediaService(deps.db);
  const imageGenerator = deps.imageGenerator ?? loadImageGenerator();
  const workshopImagesSvc = new WorkshopImageService(documentsSvc, mediaSvc, deps.generatedImagesDir, imageGenerator, campaignsSvc);
  // Колбэк учёта токенов; кампании без id (нет контекста) не учитываем.
  const trackUsage: RouteDependencies["trackUsage"] = (campaignId, feature) => ({
    onUsage: (u) => { if (campaignId) usageSvc.record(campaignId, feature, u); },
  });
  const liveSvc = new LiveService(deps.db);
  const brainstormSvc = new BrainstormService({ llmFor, conversations: conversationsSvc, proposals: proposalsSvc, documents: documentsSvc, campaigns: campaignsSvc, usage: usageSvc, media: mediaSvc, imageAttachments: workshopImagesSvc, live: liveSvc });
  const linksSvc = new LinkService(deps.db);
  const directorSvc = new Director(deps.db, { documentsSvc, liveSvc, campaignsSvc, systemsSvc: campaignsSvc.systems });
  const imageJobs = new ImageGenerationJobService();
  const suggestionActions = new SuggestionActions({ documentsSvc, linksSvc, liveSvc, mediaSvc, workshopImagesSvc, directorSvc, imageGenerator, imageJobs });
  app.addHook("onClose", async () => { suggestionActions.stopAll(); });
  const routes: RouteDependencies = {
    sqlite: deps.sqlite,
    cliProvider: getCliProviderInfo(),
    campaignsSvc,
    documentsSvc,
    conversationsSvc,
    proposalsSvc,
    usageSvc,
    mediaSvc,
    workshopImagesSvc,
    systemsSvc: campaignsSvc.systems,
    audioSvc: new AudioService(deps.db, deps.audioDir ?? "./data/audio"),
    liveSvc,
    directorSvc,
    suggestionActions,
    speechStore: new SpeechStore(deps.db, deps.localSpeech),
    brainstormSvc,
    linksSvc,
    searchSvc: new SearchService(deps.db),
    transferSvc: new TransferService(deps.db),
    llmFor,
    trackUsage,
  };

  registerCampaignRoutes(app, routes);
  registerDocumentRoutes(app, routes);
  registerLinkRoutes(app, routes);
  registerWorkshopRoutes(app, routes);
  registerConversationRoutes(app, routes);
  registerAssistantRoutes(app, routes);
  registerProposalRoutes(app, routes);
  registerLlmRoutes(app, routes);
  registerTransferRoutes(app, routes);
  registerImageRoutes(app, routes);
  registerSystemRoutes(app, routes);
  if (deps.audioDir) app.addHook("onReady", () => prepareAudioDir(routes.audioSvc.dir));
  app.addHook("onReady", async () => { routes.audioSvc.syncKit(deps.audioKitDir); });
  registerAudioRoutes(app, routes);
  registerSpeechRoutes(app, routes);
  registerLiveRoutes(app, routes);
  registerImageGenerationRoutes(app, { documentsSvc, mediaSvc, imageGenerator, campaignsSvc, liveSvc, imageJobs });

  return app;
}
