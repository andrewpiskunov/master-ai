import { render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { MemoryRouter, Routes, Route } from "react-router-dom";
import { expect, it, vi } from "vitest";
import { api } from "../../api/client.js";
import { liveApi } from "../../api/live.js";
import { streamComplete } from "../../api/stream.js";
import { ToastProvider } from "../../ui/toast.js";
import { PlaySession } from "./PlaySession.js";

vi.mock("../../api/client.js");
vi.mock("../../api/live.js");
vi.mock("../../api/speech.js", () => ({ speechApi: { get: async () => ({ settings: null, hasApiKey: false, local: false, fingerprint: null }) } }));
vi.mock("../../api/stream.js");

it("использует общий журнал для сбора участников без передачи расшифровки", async () => {
  const at = new Date(0).toISOString();
  vi.mocked(api.getDocument).mockResolvedValue({
    id: "s", type: "session", campaignId: "c", title: "Таверна", fields: {}, contentJson: null, status: null, createdAt: at, updatedAt: at,
  });
  vi.mocked(api.getCampaign).mockResolvedValue({
    id: "c", name: "Остров", description: null, system: null, realism: "balanced", llmProvider: "cli", llmSettings: {}, createdAt: at,
  });
  vi.mocked(api.listCampaignDocuments).mockResolvedValue([]);
  vi.mocked(api.assistantStatus).mockResolvedValue({ running: false, error: null, partial: "" });
  vi.mocked(api.getDocumentConversation).mockResolvedValue([{
    id: "m", createdAt: new Date(100).toISOString(), role: "assistant", content: "Ответ",
    meta: { log: { title: "Вошла стража", important: false } },
  }]);
  vi.mocked(liveApi.state).mockResolvedValue({
    settings: { hints: true, music: false, intervalSec: 20, journal: true },
    scene: { summary: "", scene: null, moods: [], energy: null, documents: [] },
    events: [{ sessionId: "s", id: "e", at, title: "Лада позвала на помощь", important: true }],
    utterances: [{ sessionId: "s", id: "u", startedAt: at, endedAt: at, relevant: true, speaker: null, source: "gm", text: "СЕКРЕТ" }],
    epoch: 0,
  });
  render(<ToastProvider><MemoryRouter initialEntries={["/c/s"]}>
    <Routes><Route path="/:campaignId/:documentId" element={<PlaySession />} /></Routes>
  </MemoryRouter></ToastProvider>);
  await screen.findByText("Вошла стража");
  await userEvent.click(screen.getByRole("button", { name: "Бой" }));
  await userEvent.click(screen.getByRole("button", { name: "Из чата" }));
  await waitFor(() => expect(streamComplete).toHaveBeenCalledTimes(1));
  const prompt = vi.mocked(streamComplete).mock.calls[0][0].messages[0].content;
  expect(prompt).toContain("- [важно] Лада позвала на помощь\n- Вошла стража");
  expect(prompt).not.toContain("СЕКРЕТ");
});
