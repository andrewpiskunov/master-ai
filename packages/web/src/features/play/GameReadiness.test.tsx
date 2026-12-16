import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { AudioTrackSchema, type Campaign, type Document } from "@master-ai/shared";
import { api } from "../../api/client.js";
import { audioApi } from "../../api/audio.js";
import { systemsApi } from "../../api/systems.js";
import { speechApi } from "../../api/speech.js";
import { savedSpeech } from "../live/capture/media.test-utils.js";
import { GameReadiness } from "./GameReadiness.js";

vi.mock("../../api/client.js");
vi.mock("../../api/audio.js");
vi.mock("../../api/systems.js");
vi.mock("../../api/speech.js");

const campaign: Campaign = { id: "c", name: "Остров", description: null, system: null, systemId: "s",
  createdAt: "x", realism: "balanced", llmProvider: "cli", llmSettings: { fast: { provider: "cli", model: "свой-клиент" } } };
const hero: Document = { campaignId: "c", id: "p", type: "pc", title: "Лада", createdAt: "x", updatedAt: "x",
  contentJson: null, status: null, fields: { sheet: { s: { hp: 0 } } } };
const speech = { ...savedSpeech, active: "gigaam-v4" as const, settings: null, fingerprint: "готово", hasApiKey: false };

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(speechApi.get).mockResolvedValue(speech);
  vi.mocked(systemsApi.list).mockResolvedValue([{ id: "s", name: "Система", key: null, builtin: false,
    edition: "", status: "ready", ruleCount: 7, updatedAt: "x" }]);
  vi.mocked(api.llmConfig).mockResolvedValue({ cli: { name: "Claude Code", command: "claude", supportsModel: true, supportsFastMode: false } });
  vi.mocked(audioApi.list).mockResolvedValue(["music", "effect", "music"].map((kind, i) => AudioTrackSchema.parse({
    id: String(i), source: "file", kind, title: "Трек", artist: null, album: null, mimeType: null, externalId: null,
    sourceUrl: null, size: null, durationMs: null, loudness: null, attribution: null, tags: {}, tagsConfirmed: true, createdAt: "", updatedAt: "",
  })));
  vi.mocked(audioApi.links).mockResolvedValue([{ id: "x", campaignId: "c", trackId: "2", relation: "excluded", documentId: null }]);
});
function show(data = campaign, documents = [hero]) {
  const createHero = vi.fn();
  render(<MemoryRouter><GameReadiness campaign={data} documents={documents} createHero={createHero} /></MemoryRouter>);
  return createHero;
}

it("сворачивает готовый список для своей модели и установленной речи без запуска и запроса к модели", async () => {
  show();
  await screen.findByText("Всё готово");
  expect(screen.queryAllByRole("listitem")).toHaveLength(0);
  expect(api.llmModels).not.toHaveBeenCalled();
  expect(api.startAssistant).not.toHaveBeenCalled();
  expect(speechApi.prepare).not.toHaveBeenCalled();
  expect(speechApi.save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Всё готово"));
  expect(screen.getByText("Распознавание · GigaAM v4")).toBeVisible();
  fireEvent.click(screen.getByText("Настроить речь"));
  expect(await screen.findByRole("dialog")).toBeVisible();
});

it("показывает несовместимую быструю модель и считает только доступную музыку", async () => {
  show({ ...campaign, llmSettings: { fast: { provider: "cli", model: "gpt-6-luna" } } });
  const warning = await screen.findByText("Быстрая модель не подходит к Claude Code");
  expect(warning.parentElement?.querySelector("a")).toHaveAttribute("href", "/campaigns/c/manage");
  expect(screen.getAllByRole("listitem")).toHaveLength(1);
  fireEvent.click(screen.getByText(/Все проверки/));
  expect(screen.getAllByRole("listitem")).toHaveLength(5);
  expect(screen.getByText("Распознавание · GigaAM v4")).toBeVisible();
  fireEvent.click(screen.getByText("Настроить речь"));
  expect(await screen.findByRole("dialog", { name: "Речевая модель" })).toBeVisible();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByText("Музыка · доступно треков 1")).toBeVisible();
  expect(screen.getByText("Система · разделов правил 7")).toBeVisible();
});

it("пустой отпечаток, сбой фонотеки и отсутствие героя не превращаются в готовность", async () => {
  vi.mocked(speechApi.get).mockResolvedValue({ ...speech, fingerprint: "" });
  vi.mocked(audioApi.list).mockRejectedValue(new Error());
  const create = show(campaign, []);
  await screen.findByText("Настройте распознавание");
  expect(screen.getByText("Не удалось проверить музыку")).toBeVisible();
  fireEvent.click(screen.getByText("Создать героя"));
  expect(create).toHaveBeenCalledOnce();
  expect(speechApi.prepare).not.toHaveBeenCalled();
});

it("помнит свёрнутый список кампании", async () => {
  localStorage.setItem("master-ai:readiness-folded:c", "yes");
  show(campaign, []);
  const list = await screen.findByRole("button", { name: /Готовность к игре/ });
  expect(list).toHaveAttribute("aria-expanded", "false");
  expect(list).toHaveTextContent("Требует внимания");
  fireEvent.click(list);
  expect(screen.getByText(/Готово 4 из 5/)).toBeVisible();
  expect(localStorage.getItem("master-ai:readiness-folded:c")).toBeNull();
});
