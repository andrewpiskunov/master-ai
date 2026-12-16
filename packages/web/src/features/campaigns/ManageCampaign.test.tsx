import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Campaign } from "@master-ai/shared";
import { ManageCampaign } from "./ManageCampaign.js";
import { api } from "../../api/client.js";
import { systemsApi } from "../../api/systems.js";
import { ToastProvider } from "../../ui/toast.js";

const { useCampaignMock } = vi.hoisted(() => ({ useCampaignMock: vi.fn() }));
vi.mock("./shared.js", () => ({ useCampaign: useCampaignMock }));
vi.mock("../../api/systems.js");
vi.mock("../../api/client.js", () => ({
  api: { sheetPreview: vi.fn(), llmUsage: vi.fn(), llmConfig: vi.fn(), llmModels: vi.fn(), updateCampaign: vi.fn(), importCampaignJson: vi.fn() },
}));

const campaign: Campaign = {
  id: "c1", name: "Тестовая кампания", system: null, description: null,
  realism: "balanced", llmProvider: "cli", llmSettings: {}, createdAt: "2026-01-01T00:00:00Z",
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(systemsApi.list).mockResolvedValue([]);
  useCampaignMock.mockReturnValue({ campaignId: "c1", campaign, reloadCampaign: vi.fn() });
  vi.mocked(api.llmUsage).mockResolvedValue({
    total: { requests: 0, promptTokens: 0, completionTokens: 0, estimated: false, avgDurationMs: 0 },
    byFeature: [], byModel: [],
  });
  vi.mocked(api.llmConfig).mockResolvedValue({ cli: { name: "Codex", command: "codex", supportsModel: true, supportsFastMode: true } });
  vi.mocked(api.llmModels).mockResolvedValue({ models: [] });
  vi.mocked(api.updateCampaign).mockResolvedValue(campaign);
});

function renderPage() {
  return render(
    <ToastProvider>
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <ManageCampaign />
      </MemoryRouter>
    </ToastProvider>,
  );
}

async function choose(select: HTMLElement, name: string | RegExp) {
  await userEvent.click(select);
  await userEvent.click(await screen.findByRole("option", { name }));
}

it("добавляет расшифровку только при явном выборе для экспорта в JSON", async () => {
  renderPage();
  const link = screen.getByRole("link", { name: "Экспорт в JSON" });
  const box = screen.getByRole("switch", { name: /расшифровку и события/ });
  expect(box.closest(".ui-row")).toHaveTextContent("получатели файла смогут прочитать реплики");
  expect(box).not.toBeChecked();
  expect(link).toHaveAttribute("href", "/api/campaigns/c1/export-json");
  await userEvent.click(box);
  expect(link).toHaveAttribute("href", "/api/campaigns/c1/export-json?transcript=1");
  await userEvent.click(box);
  expect(link).toHaveAttribute("href", "/api/campaigns/c1/export-json");
});

it("после импорта называет число записей, которых нет в фонотеке", async () => {
  vi.mocked(api.importCampaignJson).mockResolvedValueOnce({ ...campaign, missingAudio: 2 }).mockResolvedValueOnce({ ...campaign, missingAudio: 0 });
  const { container } = renderPage();
  const input = container.querySelector<HTMLInputElement>("input[type=file]")!;
  // В jsdom у файла нет метода text().
  const file = Object.assign(new File(["{}"], "кампания.json", { type: "application/json" }), { text: async () => "{}" });
  await userEvent.upload(input, file);
  expect(await screen.findByText(/нет в фонотеке: 2/)).toBeInTheDocument();
  await userEvent.upload(input, file);
  await waitFor(() => expect(api.importCampaignJson).toHaveBeenCalledTimes(2));
  expect(screen.getAllByText(/нет в фонотеке/)).toHaveLength(1);
});

describe("Выбор системы", () => {
  it("скрывает черновики, подставляет название и оставляет подпись при отключении", async () => {
    const system = { id: "island", name: "Остров", key: "island", builtin: true, edition: "", ruleCount: 0, updatedAt: "" };
    vi.mocked(systemsApi.list).mockResolvedValue([{ ...system, status: "ready" }, { ...system, id: "test", name: "Черновик", status: "draft" }]);
    vi.mocked(api.updateCampaign).mockResolvedValueOnce({ ...campaign, systemId: "island", system: "Остров" })
      .mockResolvedValueOnce({ ...campaign, system: "Остров" });
    renderPage();
    await userEvent.click(await screen.findByText("Без системы"));
    await screen.findByRole("option", { name: "Остров" });
    expect(screen.queryByText("Черновик")).not.toBeInTheDocument();
    const select = screen.getByLabelText("Система для правил и ИИ");
    await userEvent.click(screen.getByRole("option", { name: "Остров" }));
    expect(api.updateCampaign).toHaveBeenCalledWith("c1", { systemId: "island", system: null });
    expect(screen.getByLabelText("Подпись системы в каталоге")).toHaveValue("Остров");
    await choose(select, "Без системы");
    expect(api.updateCampaign).toHaveBeenLastCalledWith("c1", { systemId: null, system: "Остров" });
    expect(select).toHaveValue("");
  });
});

describe("ManageCampaign: фактический CLI", () => {
  it("показывает Codex и его команду вместо жёстко заданного Claude", async () => {
    renderPage();
    expect(await within(screen.getByRole("group", { name: "Нейросеть" })).findByRole("button", { name: "Codex (CLI)" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(/командой «codex»/)).toBeInTheDocument();
    expect(screen.queryByText(/Claude/)).not.toBeInTheDocument();
  });

  it("называет Codex запасным провайдером при пустом API-ключе", async () => {
    useCampaignMock.mockReturnValue({
      campaignId: "c1", campaign: { ...campaign, llmProvider: "openai" }, reloadCampaign: vi.fn(),
    });
    renderPage();
    expect(await screen.findByText(/Пока ключ не заполнен, используется Codex\./)).toBeInTheDocument();
  });

  it("при недоступной конфигурации показывает общий CLI без ложного названия", async () => {
    vi.mocked(api.llmConfig).mockRejectedValue(new Error("network unavailable"));
    renderPage();
    expect(await screen.findByText("Локальный CLI, настроенный на сервере.")).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Локальный CLI" })).toHaveLength(2);
    expect(screen.queryByText(/Claude/)).not.toBeInTheDocument();
  });

  it("не помечает все CLI-запросы в истории как Claude Code", async () => {
    vi.mocked(api.llmUsage).mockResolvedValue({
      total: { requests: 2, promptTokens: 20, completionTokens: 10, estimated: true, avgDurationMs: 100 },
      byFeature: [{ feature: "live", requests: 2, promptTokens: 20, completionTokens: 10, estimated: true, avgDurationMs: 100 }],
      byModel: [
        { provider: "cli", model: "codex", requests: 1, promptTokens: 10, completionTokens: 5, avgDurationMs: 100 },
        { provider: "cli", model: "claude", requests: 1, promptTokens: 10, completionTokens: 5, avgDurationMs: 100 },
      ],
    });
    renderPage();
    expect(await screen.findByRole("cell", { name: "codex" })).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "Живой анализ" })).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "claude" })).toBeInTheDocument();
    expect(screen.getAllByRole("cell", { name: "CLI" })).toHaveLength(2);
    expect(screen.queryByRole("cell", { name: "Claude Code (CLI)" })).not.toBeInTheDocument();
  });
});

describe("ManageCampaign: ключ API", () => {
  const withKey: Campaign = { ...campaign, llmProvider: "openai", llmSettings: { model: "big", hasApiKey: true } };

  it("показывает, что ключ сохранён, и не стирает его при правке модели", async () => {
    useCampaignMock.mockReturnValue({ campaignId: "c1", campaign: withKey, reloadCampaign: vi.fn() });
    renderPage();
    expect(screen.getByLabelText("API-ключ")).toHaveValue("");
    expect(screen.getByPlaceholderText(/Ключ сохранён/)).toBeInTheDocument();
    expect(screen.queryByText(/Пока ключ не заполнен/)).not.toBeInTheDocument();
    await userEvent.type(screen.getByLabelText("Модель, своё название"), "ger");
    await waitFor(() => expect(api.updateCampaign).toHaveBeenCalledWith("c1", { llmSettings: { model: "bigger" } }), { timeout: 2000 });
  });

  it("предлагает модели, доступные по сохранённому ключу, а при отказе сервиса даёт вписать свою", async () => {
    useCampaignMock.mockReturnValue({ campaignId: "c1", campaign: withKey, reloadCampaign: vi.fn() });
    vi.mocked(api.llmModels).mockResolvedValueOnce({ models: ["big", "small"] });
    const { unmount } = renderPage();
    await userEvent.click(await screen.findByText("big"));
    await screen.findByRole("option", { name: "small" });
    expect(screen.getByLabelText("Модель")).toHaveValue("big");
    expect(screen.queryByLabelText("Модель, своё название")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("option", { name: "small" }));
    await waitFor(() => expect(api.updateCampaign).toHaveBeenCalledWith("c1", { llmSettings: { model: "small" } }), { timeout: 2000 });
    unmount();
    vi.mocked(api.llmModels).mockRejectedValueOnce(new Error("Сервис не отдал список моделей."));
    renderPage();
    expect(await screen.findByText("Сервис не отдал список моделей.")).toBeInTheDocument();
    expect(screen.getByLabelText("Модель, своё название")).toHaveValue("big");
  });

  it("удаляет ключ только по кнопке и одним запросом", async () => {
    useCampaignMock.mockReturnValue({ campaignId: "c1", campaign: withKey, reloadCampaign: vi.fn() });
    renderPage();
    await userEvent.click(screen.getByRole("button", { name: "Удалить ключ" }));
    expect(api.updateCampaign).toHaveBeenCalledWith("c1", { llmSettings: { model: "big", apiKey: "" } });
    await new Promise((resolve) => setTimeout(resolve, 900)); // дольше задержки автосохранения
    expect(api.updateCampaign).toHaveBeenCalledTimes(1);
  });
});

describe("ManageCampaign: быстрая модель", () => {
  const group = () => within(screen.getByRole("group", { name: "Модель для быстрых задач" }));

  it("по умолчанию совпадает с моделью кампании и ничего не сохраняет", async () => {
    renderPage();
    await screen.findAllByRole("button", { name: "Codex (CLI)" });
    expect(group().getByRole("button", { name: "Как у кампании" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByLabelText("Быстрая модель")).not.toBeInTheDocument();
    expect(api.updateCampaign).not.toHaveBeenCalled();
  });

  it("сохраняет модель CLI и возвращается к общей", async () => {
    renderPage();
    await userEvent.click(await group().findByRole("button", { name: "Codex (CLI)" }));
    expect(api.updateCampaign).toHaveBeenLastCalledWith("c1", { llmSettings: { fast: { provider: "cli" } } });
    const models = screen.getByLabelText("Быстрая модель");
    await choose(models, /^gpt-6-luna/);
    await waitFor(() => expect(api.updateCampaign).toHaveBeenLastCalledWith("c1", { llmSettings: { fast: { provider: "cli", model: "gpt-6-luna" } } }), { timeout: 2000 });
    await choose(models, "Другая модель…");
    const input = screen.getByLabelText("Быстрая модель, своё название");
    await userEvent.clear(input);
    await userEvent.type(input, "mini model");
    await waitFor(() => expect(api.updateCampaign).toHaveBeenLastCalledWith("c1", { llmSettings: { fast: { provider: "cli", model: "minimodel" } } }), { timeout: 2000 });
    await userEvent.click(group().getByRole("button", { name: "Как у кампании" }));
    expect(api.updateCampaign).toHaveBeenLastCalledWith("c1", { llmSettings: {} });
  });

  it("включает режим Fast отдельно и сбрасывает его при смене провайдера", async () => {
    renderPage();
    expect(screen.queryByRole("switch", { name: "Режим Fast в Codex" })).not.toBeInTheDocument();
    await userEvent.click(await group().findByRole("button", { name: "Codex (CLI)" }));
    const toggle = screen.getByRole("switch", { name: "Режим Fast в Codex" });
    expect(toggle).not.toBeChecked();
    expect(toggle.closest(".ui-row")).toHaveTextContent("Ответы приходят быстрее");
    await userEvent.click(toggle);
    expect(api.updateCampaign).toHaveBeenLastCalledWith("c1", { llmSettings: { fast: { provider: "cli", fastMode: true } } });
    await userEvent.click(group().getByRole("button", { name: "OpenAI API" }));
    expect(api.updateCampaign).toHaveBeenLastCalledWith("c1", { llmSettings: { fast: { provider: "openai" } } });
  });

  it("для кампании на CLI просит ключ, когда быстрые задачи отданы API", async () => {
    renderPage();
    expect(screen.queryByLabelText("API-ключ")).not.toBeInTheDocument();
    await userEvent.click(group().getByRole("button", { name: "OpenAI API" }));
    expect(screen.getByLabelText("API-ключ")).toBeInTheDocument();
    expect(await screen.findByText(/Пока ключ не заполнен, используется Codex\./)).toBeInTheDocument();
  });

  it("не предлагает модель для команды, которой не может её передать", async () => {
    vi.mocked(api.llmConfig).mockResolvedValue({ cli: { name: "my-llm", command: "my-llm", supportsModel: false, supportsFastMode: false } });
    renderPage();
    await userEvent.click(await group().findByRole("button", { name: "my-llm (CLI)" }));
    expect(screen.getByText(/не умеет выбирать модель для команды «my-llm»/)).toBeInTheDocument();
    expect(screen.queryByRole("switch", { name: /Режим Fast/ })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Быстрая модель")).not.toBeInTheDocument();
  });
});

describe("Листы при смене системы", () => {
  function prepareTransfer() {
    const current = { ...campaign, systemId: "old" };
    useCampaignMock.mockReturnValue({ campaignId: current.id, campaign: current, reloadCampaign: vi.fn(), reload: vi.fn() });
    const base = { key: null, status: "ready" as const, builtin: false, edition: "", ruleCount: 0, updatedAt: "" };
    vi.mocked(systemsApi.list).mockResolvedValue([{ ...base, id: "old", name: "Остров" }, { ...base, id: "new", name: "Копия" }]);
    vi.mocked(api.sheetPreview).mockResolvedValue({ sourceId: "old", targetId: "new", revision: "rev", cards: [
      { id: "pc", title: "Рита", pairs: ["Хиты → Жизнь · 4"], skipped: ["Сила → Сила · уже заполнено"] },
      { id: "npc", title: "Лис", pairs: ["Хиты → Жизнь · 8"], skipped: [] },
    ] });
    vi.mocked(api.updateCampaign).mockResolvedValue({ ...current, systemId: "new" });
    renderPage();
  }

  it.each([true, false])("показывает сравнение до записи, можно отказаться или перенести выбранные листы (%s)", async (copy) => {
    prepareTransfer();
    await screen.findByText("Остров");
    const select = screen.getByLabelText("Система для правил и ИИ");
    await choose(select, "Копия");
    expect(await screen.findByText("Хиты → Жизнь · 4")).toBeVisible();
    expect(screen.getByText(/уже заполнено/)).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Отмена" }));
    expect(select).toHaveValue("old");
    expect(api.updateCampaign).not.toHaveBeenCalled();
    await choose(select, "Копия");
    await userEvent.click(await screen.findByRole("switch", { name: "Лис" }));
    await userEvent.click(screen.getByRole("button", { name: copy ? "Перенести совместимые поля" : "Начать с пустыми" }));
    expect(api.updateCampaign).toHaveBeenCalledWith("c1", {
      systemId: "new", system: null, sheetTransfer: { sourceId: "old", revision: "rev", selected: copy ? ["pc"] : [] },
    });
    expect(select).toHaveValue("new");
  });
});

it("при смене сервиса убирает даже введённый ключ и список старых моделей", async () => {
  useCampaignMock.mockReturnValue({ campaignId: "c1", reloadCampaign: vi.fn(),
    campaign: { ...campaign, llmProvider: "openai", llmSettings: { hasApiKey: true, baseUrl: "https://host/v1" } } });
  vi.mocked(api.llmModels).mockResolvedValue({ models: ["old"] });
  renderPage();
  await userEvent.click(screen.getByLabelText("Модель"));
  await screen.findByRole("option", { name: "old" });
  await userEvent.keyboard("{Escape}");
  fireEvent.change(screen.getByLabelText("API-ключ"), { target: { value: "private" } });
  fireEvent.change(screen.getByLabelText(/Base URL/), { target: { value: "https://host:444/v1" } });
  expect(screen.getByLabelText("API-ключ")).toHaveValue("");
  expect(screen.getByText(/Введите новый API-ключ/)).toBeVisible();
  await userEvent.click(screen.getByLabelText("Модель"));
  expect(screen.getByRole("listbox")).toBeVisible();
  expect(screen.queryByRole("option", { name: "old" })).toBeNull();
  await waitFor(() => expect(api.updateCampaign).toHaveBeenCalledWith("c1", {
    llmSettings: { baseUrl: "https://host:444/v1" },
  }), { timeout: 2500 });
  expect(api.llmModels).toHaveBeenCalledTimes(1);
});

it.each([["Codex", "gpt-6-luna"], ["Claude Code", "sonnet"]])("управляет основной моделью %s независимо от API", async (name, model) => {
  vi.mocked(api.llmConfig).mockResolvedValue({ cli: { name, command: name === "Codex" ? "codex" : "claude",
    supportsModel: true, supportsFastMode: name === "Codex" } });
  useCampaignMock.mockReturnValue({ campaignId: "c1", reloadCampaign: vi.fn(),
    campaign: { ...campaign, llmSettings: { model: "api-only" } } });
  renderPage();
  const select = await screen.findByLabelText("Основная модель");
  expect(select).toHaveValue("");
  const saved = (settings: object) => waitFor(() =>
    expect(api.updateCampaign).toHaveBeenLastCalledWith("c1", { llmSettings: { model: "api-only", ...settings } }),
    { timeout: 2500 });
  await choose(select, new RegExp("^" + model));
  await saved({ cliModel: model });
  await choose(select, "Другая модель…");
  fireEvent.change(screen.getByLabelText("Основная модель, своё название"), { target: { value: "--my model" } });
  await saved({ cliModel: "mymodel" });
  await choose(select, "Из настроек CLI");
  await saved({});
});
