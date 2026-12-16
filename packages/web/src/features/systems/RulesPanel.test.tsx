import { act, fireEvent, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GameSystemSchema, type Campaign, type RuleHit } from "@master-ai/shared";
import { systemsApi } from "../../api/systems.js";
import { RulesPanel } from "./RulesPanel.js";
import { SystemsPage } from "./SystemsPage.js";

vi.mock("../../api/systems.js");
const campaign: Campaign = {
  id: "c1", name: "Башня", system: "Моя подпись", systemId: "demo", description: null, createdAt: "",
  realism: "balanced", llmProvider: "cli", llmSettings: {},
};
const heading = { id: "r1", systemId: "demo", bookId: null, bookTitle: null, path: ["Бой", "Защита"], page: 94 };
const definition = GameSystemSchema.parse({
  meta: { name: "Остров", license: "CC-BY-4.0", attribution: "Авторы правил" },
  core: "Проверяйте удачу.", turnOrder: { kind: "free", description: "Действуйте свободно." },
  checks: [{ id: "luck", name: "Удача", kind: "modifier", dice: "1d20", outcomes: [{ id: "ok", name: "Успех" }] }],
  tracks: [{ id: "luck", name: "Везение", kind: "boxes", max: 8, direction: "up" }],
});

function panel(data = campaign) {
  return render(<MemoryRouter><RulesPanel campaign={data} /></MemoryRouter>);
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(systemsApi.get).mockResolvedValue({ id: "demo", definition, toc: [heading], books: [], builtin: true });
});

afterEach(() => { vi.useRealTimers(); });

describe("Правила в игре", () => {
  it("предлагает выбрать систему по ссылке даже при непустой подписи", () => {
    panel({ ...campaign, systemId: null });
    expect(screen.getByRole("link")).toHaveAttribute("href", "/campaigns/c1/manage");
    expect(systemsApi.get).not.toHaveBeenCalled();
  });

  it("показывает оглавление, авторство и полный текст с повтором после ошибки", async () => {
    vi.mocked(systemsApi.rule).mockRejectedValueOnce(new Error()).mockResolvedValue({ ...heading, text: "**Полный текст**" });
    panel();
    expect(screen.getByRole("status")).toHaveTextContent("Загружаем");
    await userEvent.click(await screen.findByRole("button", { name: /Комплект системы/ }));
    await userEvent.click(screen.getByRole("button", { name: /Бой/ }));
    const button = await screen.findByRole("button", { name: /Бой → Защита стр. 94/ });
    expect(screen.getByText("Авторы правил")).toBeInTheDocument();
    await userEvent.click(button);
    expect(await screen.findByRole("alert")).toHaveTextContent("Откройте раздел ещё раз");
    await userEvent.click(button);
    await userEvent.click(button);
    expect(await screen.findByText("Полный текст")).toBeInTheDocument();
    expect(systemsApi.rule).toHaveBeenLastCalledWith("demo", "r1");
    expect(button).toHaveAttribute("aria-expanded", "true");
  });

  it("ждёт паузу, игнорирует запоздалый результат и возвращается к оглавлению", async () => {
    let finish!: (hits: RuleHit[]) => void;
    vi.mocked(systemsApi.search).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }))
      .mockResolvedValueOnce([{ ...heading, snippet: "Новый результат" }]);
    panel();
    const input = await screen.findByRole("searchbox");
    vi.useFakeTimers();
    const type = (value: string) => fireEvent.change(input, { target: { value } });
    type("за");
    type("захват");
    expect(systemsApi.search).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(systemsApi.search).toHaveBeenCalledTimes(1);
    type("защита");
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(screen.getByText("Новый результат")).toBeInTheDocument();
    await act(async () => finish([{ ...heading, snippet: "Старый результат" }]));
    expect(screen.queryByText("Старый результат")).not.toBeInTheDocument();
    expect(screen.getByText("Новый результат")).toBeInTheDocument();
    type("  ");
    expect(screen.getByText("Оглавление")).toBeInTheDocument();
    expect(screen.queryByText("Новый результат")).not.toBeInTheDocument();
  });

  it("различает ошибку поиска и пустую выдачу", async () => {
    vi.mocked(systemsApi.search).mockRejectedValueOnce(new Error()).mockResolvedValueOnce([]);
    panel();
    const input = await screen.findByRole("searchbox");
    fireEvent.change(input, { target: { value: "лес" } });
    expect(await screen.findByRole("alert")).toHaveTextContent("Поиск не удался");
    fireEvent.change(input, { target: { value: "море" } });
    expect(await screen.findByText(/Совпадений нет/)).toBeInTheDocument();
  });

  it("объясняет отсутствие глав у системы без правил", async () => {
    vi.mocked(systemsApi.get).mockResolvedValue({ id: "demo", definition, toc: [], books: [], builtin: true });
    panel();
    expect(await screen.findByText(/нет разделов правил/)).toBeInTheDocument();
    expect(screen.getByRole("link")).toHaveAttribute("href", "/systems");
    expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
  });
});

it("открывает описание системы из списка", async () => {
  vi.mocked(systemsApi.list).mockResolvedValue([{ id: "demo", name: "Остров", key: "demo", builtin: true, edition: "", status: "ready", ruleCount: 1, updatedAt: "" }]);
  render(<MemoryRouter><SystemsPage /></MemoryRouter>);
  await userEvent.click(await screen.findByRole("button", { name: /Остров/ }));
  expect(await screen.findByText("Проверяйте удачу.")).toBeInTheDocument();
  expect(screen.getByText(/Удача · 1d20/)).toBeInTheDocument();
  expect(screen.getByText("Везение")).toBeInTheDocument();
  expect(screen.getByText("Оглавление")).toBeInTheDocument();
  expect(screen.getByText("Лицензия CC-BY-4.0")).toBeInTheDocument();
});
