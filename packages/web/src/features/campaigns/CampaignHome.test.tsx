import { render, screen, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { CampaignHome } from "./CampaignHome.js";
import { systemsApi } from "../../api/systems.js";
import { audioApi } from "../../api/audio.js";
import { api } from "../../api/client.js";

vi.mock("../../api/systems.js");
vi.mock("../../api/client.js");
vi.mock("../../api/audio.js");
vi.mock("../../api/speech.js");

const summary = "План: " + "Идём через гавань к старому маяку. ".repeat(5) + "Ищем Ильву Соль.";
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(systemsApi.list).mockResolvedValue([{ id: "rules", name: "D&D 5e", key: "dnd", builtin: true,
    status: "ready", ruleCount: 1719, edition: "2014 · SRD 5.1", updatedAt: "" }]);
  vi.mocked(audioApi.list).mockResolvedValue([]);
  vi.mocked(audioApi.links).mockResolvedValue([]);
  vi.mocked(api.llmConfig).mockRejectedValue(new Error());
});

function show(playedOnly = false) {
  const createDocument = vi.fn();
  const base = { campaignId: "c", updatedAt: "2026-12-10", type: "session" };
  const documents = [
    { ...base, id: "s1", title: "Туман", status: "played", fields: { sessionNumber: 1 },
      contentJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "@Лада" }] }] } },
    { ...base, id: "p", type: "npc", title: "Лада" },
    ...playedOnly ? [] : [{ ...base, id: "s2", title: "Пристань", status: "planned", fields: { sessionNumber: 2 },
      contentJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: summary }] }] } }],
  ];
  const context = { campaign: { id: "c", name: "Остров", systemId: "rules", system: "Любая фэнтезийная НРИ", llmSettings: {} }, campaignId: "c", documents, createDocument };
  render(<MemoryRouter initialEntries={["/campaigns/c"]}>
    <Routes><Route path="/campaigns/c" element={<Outlet context={context} />}>
      <Route index element={<CampaignHome />} />
    </Route></Routes>
  </MemoryRouter>);
  return createDocument;
}

it("открывает план, запускает игру и показывает связи выбранной сессии", async () => {
  show();
  expect(await screen.findByRole("link", { name: "D&D 5e · 2014" })).toHaveAttribute("href", "/systems?system=rules");
  expect(screen.queryByText("Любая фэнтезийная НРИ")).toBeNull();
  expect(systemsApi.list).toHaveBeenCalledOnce();
  expect(screen.getByText(summary.slice(6))).toBeVisible();
  expect(screen.getByRole("link", { name: "Начать игру" })).toHaveAttribute("href", "/campaigns/c/sessions/s2/play");
  expect(screen.getByRole("link", { name: "Сессия 2 · Пристань" })).toHaveAttribute("href", "/campaigns/c/documents/s2");
  const previous = within(screen.getByText("В прошлый раз").closest("section")!);
  expect(previous.getByRole("link", { name: "Разобрать запись" })).toHaveAttribute("href", "/campaigns/c/sessions/s1/review");
  const all = within(screen.getByText(/Все сессии/).closest("section")!);
  expect(all.getByText(/Упомяните документы/)).toBeVisible();
  const session = all.getByRole("button", { name: /Туман/ });
  session.focus();
  await userEvent.keyboard("{Enter}");
  expect(session).toHaveAttribute("aria-pressed", "true");
  expect(all.getByRole("link", { name: /Лада/ })).toHaveAttribute("href", "/campaigns/c/documents/p");
  expect(all.getAllByRole("link", { name: "Запустить" })).toHaveLength(2);
});

it("не выдаёт сыгранную встречу за следующую, оставляет повторный запуск и создание сессии", async () => {
  const create = show(true);
  expect(screen.queryByText("Начать игру")).toBeNull();
  expect(screen.getByRole("link", { name: "Запустить" })).toHaveAttribute("href", "/campaigns/c/sessions/s1/play");
  await userEvent.click(screen.getByText("Создать сессию"));
  expect(create).toHaveBeenCalledWith("session");
});

it("не подменяет недоступную систему подписью каталога", async () => {
  vi.mocked(systemsApi.list).mockRejectedValue(new Error());
  show();
  await screen.findByText("Не удалось загрузить систему");
  expect(screen.getByRole("link", { name: "Правила системы" })).toHaveAttribute("href", "/systems?system=rules");
  expect(screen.queryByText("Любая фэнтезийная НРИ")).toBeNull();
});
