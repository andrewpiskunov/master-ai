import { createBrowserRouter, createRoutesFromElements, RouterProvider, Route } from "react-router-dom";
import { HomePage } from "../features/campaigns/HomePage.js";
import { DocumentPage } from "../features/documents/DocumentPage.js";
import { PrintReader } from "../features/documents/PrintReader.js";
import { PlaySession } from "../features/play/PlaySession.js";
import { PlayerScreen } from "../features/play/PlayerScreen.js";
import { CampaignExport } from "../features/campaigns/CampaignExport.js";
import { CampaignWorkspace } from "../features/campaigns/CampaignWorkspace.js";
import { CampaignHome } from "../features/campaigns/CampaignHome.js";
import { TranscriptReview } from "../features/live/TranscriptReview.js";
import { WorkshopView } from "../features/assistant/WorkshopView.js";
import { KnowledgeBase } from "../features/campaigns/KnowledgeBase.js";
import { PlayMaterials } from "../features/play/PlayMaterials.js";
import { ManageCampaign } from "../features/campaigns/ManageCampaign.js";
import { LinkMap } from "../features/campaigns/LinkMap.js";
import { SystemsPage } from "../features/systems/SystemsPage.js";
import { MusicPage } from "../features/audio/MusicPage.js";
import { MusicWindow } from "../features/audio/MusicWindow.js";
import { SettingsPage } from "../features/live/SpeechSettingsForm.js";
import { Layout } from "../ui/Layout.js";
import { ToastProvider } from "../ui/toast.js";

let router: ReturnType<typeof createBrowserRouter>;

export function App() {
  router ??= createBrowserRouter(createRoutesFromElements(
        <>
          <Route element={<Layout />}>
            <Route path="/" element={<HomePage />} />
            <Route path="/systems" element={<SystemsPage />} />
            <Route path="/music" element={<MusicPage />} />
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="/campaigns/:campaignId" element={<CampaignWorkspace />}>
              <Route index element={<CampaignHome />} />
              <Route path="workshop" element={<WorkshopView />} />
              <Route path="knowledge" element={<KnowledgeBase />} />
              <Route path="play" element={<PlayMaterials />} />
              <Route path="manage" element={<ManageCampaign />} />
              <Route path="map" element={<LinkMap />} />
              <Route path="documents/:documentId" element={<DocumentPage />} />
              <Route path="sessions/:documentId/review" element={<TranscriptReview />} />
            </Route>
          </Route>
          <Route path="/campaigns/:campaignId/documents/:documentId/print" element={<PrintReader />} />
          <Route path="/campaigns/:campaignId/sessions/:documentId/play" element={<PlaySession />} />
          <Route path="/player-screen/:channelId" element={<PlayerScreen />} />
          <Route path="/music-window/:windowId" element={<MusicWindow />} />
          <Route path="/campaigns/:campaignId/export" element={<CampaignExport />} />
        </>,
  ), { future: { v7_relativeSplatPath: true } });
  return <ToastProvider><RouterProvider router={router} future={{ v7_startTransition: true }} /></ToastProvider>;
}
