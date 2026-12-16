import { render, screen, waitFor, within } from "@testing-library/react";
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
  api: { llmUsage: vi.fn(), llmConfig: vi.fn(), llmModels: vi.fn(), updateCampaign: vi.fn() },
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

it("добавляет расшифровку только при явном выборе для экспорта в JSON", async () => {
  renderPage();
  const link = screen.getByRole("link", { name: "Экспорт в JSON" });
  const box = screen.getByRole("checkbox", { name: /расшифровку и события/ });
  expect(box).not.toBeChecked();
  expect(link).toHaveAttribute("href", "/api/campaigns/c1/export-json");
  await userEvent.click(box);
  expect(link).toHaveAttribute("href", "/api/campaigns/c1/export-json?transcript=1");
  await userEvent.click(box);
  expect(link).toHaveAttribute("href", "/api/campaigns/c1/export-json");
});

describe("Выбор системы", () => {
  it("скрывает черновики, подставляет название и оставляет подпись при отключении", async () => {
    const system = { id: "island", name: "Остров", key: "island", builtin: true, edition: "", ruleCount: 0, updatedAt: "" };
    vi.mocked(systemsApi.list).mockResolvedValue([{ ...system, status: "ready" }, { ...system, id: "test", name: "Черновик", status: "draft" }]);
    vi.mocked(api.updateCampaign).mockResolvedValueOnce({ ...campaign, systemId: "island", system: "Остров" })
      .mockResolvedValueOnce({ ...campaign, system: "Остров" });
    renderPage();
    await screen.findByRole("option", { name: "Остров" });
    expect(screen.queryByText("Черновик")).not.toBeInTheDocument();
    const select = screen.getByLabelText("Система для правил и ИИ");
    await userEvent.selectOptions(select, "island");
    expect(api.updateCampaign).toHaveBeenCalledWith("c1", { systemId: "island", system: null });
    expect(screen.getByLabelText("Подпись системы в каталоге")).toHaveValue("Остров");
    await userEvent.selectOptions(select, "");
    expect(api.updateCampaign).toHaveBeenLastCalledWith("c1", { systemId: null, system: "Остров" });
    expect(select).toHaveValue("");
  });
});

describe("ManageCampaign: фактический CLI", () => {
  it("показывает Codex и его команду вместо жёстко заданного Claude", async () => {
    renderPage();
    expect(await within(screen.getByRole("group", { name: "Нейросеть" })).findByRole("button", { name: "Codex (CLI)" })).toHaveClass("active");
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
    await screen.findByRole("option", { name: "small" });
    expect(screen.getByLabelText("Модель")).toHaveValue("big");
    expect(screen.queryByLabelText("Модель, своё название")).not.toBeInTheDocument();
    await userEvent.selectOptions(screen.getByLabelText("Модель"), "small");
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
    await userEvent.selectOptions(models, "gpt-6-luna");
    await waitFor(() => expect(api.updateCampaign).toHaveBeenLastCalledWith("c1", { llmSettings: { fast: { provider: "cli", model: "gpt-6-luna" } } }), { timeout: 2000 });
    await userEvent.selectOptions(models, "Другая модель…");
    const input = screen.getByLabelText("Быстрая модель, своё название");
    await userEvent.clear(input);
    await userEvent.type(input, "mini model");
    await waitFor(() => expect(api.updateCampaign).toHaveBeenLastCalledWith("c1", { llmSettings: { fast: { provider: "cli", model: "minimodel" } } }), { timeout: 2000 });
    await userEvent.click(group().getByRole("button", { name: "Как у кампании" }));
    expect(api.updateCampaign).toHaveBeenLastCalledWith("c1", { llmSettings: {} });
  });

  it("включает режим Fast отдельно и сбрасывает его при смене провайдера", async () => {
    renderPage();
    expect(screen.queryByRole("checkbox", { name: "Режим Fast в Codex" })).not.toBeInTheDocument();
    await userEvent.click(await group().findByRole("button", { name: "Codex (CLI)" }));
    const toggle = screen.getByRole("checkbox", { name: "Режим Fast в Codex" });
    expect(toggle).not.toBeChecked();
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
    expect(screen.queryByRole("checkbox", { name: /Режим Fast/ })).not.toBeInTheDocument();
    expect(screen.queryByLabelText("Быстрая модель")).not.toBeInTheDocument();
  });
});
