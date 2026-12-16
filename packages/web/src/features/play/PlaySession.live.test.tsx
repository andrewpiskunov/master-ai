import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { MemoryRouter, Routes, Route } from "react-router-dom";
import { afterEach, expect, it, vi } from "vitest";
import { AudioTagsSchema, type AudioScene, type AudioTrack } from "@master-ai/shared";
import { audioApi } from "../../api/audio.js";
import { api } from "../../api/client.js";
import { liveApi } from "../../api/live.js";
import { streamComplete } from "../../api/stream.js";
import { windowWidth } from "../../hooks/media-query.test-utils.js";
import { ToastProvider } from "../../ui/toast.js";
import { PlaySession } from "./PlaySession.js";

vi.mock("../../api/client.js");
vi.mock("../../api/live.js");
vi.mock("../../api/speech.js", () => ({ speechApi: { get: async () => ({ settings: null, hasApiKey: false, local: false, fingerprint: null }) } }));
vi.mock("../../api/stream.js");

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); });

function openSession() {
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
}

it("сохраняет правку события при сужении и расширении окна", async () => {
  const resize = windowWidth(1800);
  openSession();
  fireEvent.click(await screen.findByLabelText("Изменить событие «Лада позвала на помощь»"));
  const title = screen.getByLabelText("Заголовок события");
  fireEvent.change(title, { target: { value: "Лада зовёт стражу" } });
  for (const width of [1799, 1800]) {
    resize(width);
    expect(screen.getByLabelText("Заголовок события")).toBe(title);
    expect(title).toHaveValue("Лада зовёт стражу");
  }
});

it("использует общий журнал для сбора участников без передачи расшифровки", async () => {
  openSession();
  await screen.findByText("Вошла стража");
  await userEvent.click(screen.getByRole("tab", { name: "Бой" }));
  await userEvent.click(screen.getByRole("button", { name: "Из чата" }));
  await waitFor(() => expect(streamComplete).toHaveBeenCalledTimes(1));
  const prompt = vi.mocked(streamComplete).mock.calls[0][0].messages[0].content;
  expect(prompt).toContain("- [важно] Лада позвала на помощь\n- Вошла стража");
  expect(prompt).not.toContain("СЕКРЕТ");
});

it("без голоса включает подбор, реагирует на трекер боя и новый ответ в чате", async () => {
  function song(scene: AudioScene): AudioTrack {
    return { id: scene, title: scene, artist: null, album: null, kind: "music", source: "file",
      tags: AudioTagsSchema.parse({ scenes: [scene] }), tagsConfirmed: true, createdAt: "", updatedAt: "",
      size: null, attribution: null, sourceUrl: null, externalId: null, durationMs: null, loudness: null, mimeType: "audio/wav" };
  }
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.spyOn(audioApi, "list").mockResolvedValue([song("combat"), song("tavern"), song("travel")]);
  vi.spyOn(audioApi, "links").mockResolvedValue([]);
  const suggest = vi.spyOn(audioApi, "suggest").mockResolvedValue({
    scene: { scene: "tavern", moment: null, moods: [], energy: 3, reason: "По плану" }, tracks: [],
  });
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  openSession();
  vi.mocked(api.updateDocument).mockImplementation(async (id, patch) => ({ ...await api.getDocument(id), ...patch }));
  await screen.findByText("Вошла стража");
  expect(suggest).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Управление музыкой" }));
  const control = screen.getByRole("switch", { name: "Подбирать самой" });
  fireEvent.click(control);
  await screen.findByText("tavern", { selector: ".audio-name" });
  expect(liveApi.settings).toHaveBeenCalledWith("s", { music: true, hints: true, journal: true, intervalSec: 20 });
  fireEvent.click(screen.getByRole("tab", { name: "Бой" }));
  fireEvent.change(screen.getByLabelText("Имя участника"), { target: { value: "Страж" } });
  fireEvent.click(screen.getByRole("button", { name: "Добавить" }));
  await screen.findByText("Бой начался → combat");
  fireEvent.keyDown(window, { key: "Escape" });
  fireEvent.click(screen.getByRole("button", { name: "Завершить" }));
  expect(screen.getByText("Завершить бой?")).toBeVisible();
  expect(document.querySelector(".audio-name")).toHaveTextContent("combat");
  fireEvent.click(screen.getByRole("button", { name: "Завершить" }));
  await screen.findByText("tavern", { selector: ".audio-name" });
  expect(suggest).toHaveBeenCalledOnce();
  vi.setSystemTime(Date.now() + 100_000);
  vi.mocked(api.getDocumentConversation).mockResolvedValue([{ id: "new", role: "assistant", content: "Выходим", createdAt: "x" }]);
  suggest.mockResolvedValue({ scene: { scene: "travel", moment: "scene_change", moods: [], energy: 3, reason: "В путь" }, tracks: [] });
  fireEvent.change(screen.getByLabelText("Сообщение ИИ-мастеру"), { target: { value: "Дальше" } });
  fireEvent.click(screen.getByRole("button", { name: "Отправить" }));
  await screen.findByText("travel");
  expect(suggest).toHaveBeenCalledTimes(2);
  expect(liveApi.analyze).not.toHaveBeenCalled();
});
