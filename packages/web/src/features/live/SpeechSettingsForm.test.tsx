import { StrictMode } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { SpeechSettingsView } from "@master-ai/shared";
import { ApiError } from "../../api/client.js";
import { speechApi } from "../../api/speech.js";
import { SettingsPage } from "./SpeechSettingsForm.js";
import { savedSpeech } from "./capture/media.test-utils.js";

vi.mock("../../api/speech.js");
const giga = savedSpeech.models[0];
const local: SpeechSettingsView = {
  ...savedSpeech, active: giga.id, settings: null, models: [
    giga,
    { ...giga, id: "parakeet-v3", name: "Parakeet TDT v3", installed: false },
    { ...giga, id: "whisper-turbo", name: "Whisper Large v3 Turbo", installed: false },
  ],
};

const button = (name: string) => screen.getByRole("button", { name });
const row = (name: RegExp) => within(screen.getByRole("row", { name }));
const show = async (view: SpeechSettingsView = local) => {
  vi.mocked(speechApi.get).mockResolvedValue(view);
  render(<StrictMode><SettingsPage /></StrictMode>);
  await screen.findByRole("table");
};

beforeEach(() => vi.resetAllMocks());

it("показывает активную вкладку, ход загрузки в строке, отмену и подтверждение удаления", async () => {
  await show();
  expect(screen.getByRole("heading", { name: "Настройки" })).toBeVisible();
  expect(row(/GigaAM/).getByText("✓ Используется")).toBeVisible();
  expect(screen.getByText(/NVIDIA · CC-BY-4.0/)).toBeVisible();
  expect(screen.getByLabelText("Язык")).toHaveValue("ru");
  vi.mocked(speechApi.download).mockResolvedValue({
    ...local, progress: { model: "parakeet-v3", bytes: 42, total: 100, checking: false },
  });
  vi.mocked(speechApi.cancel).mockResolvedValue(local);
  fireEvent.click(row(/Parakeet/).getByText("Скачать"));
  expect(await screen.findByText("42%")).toBeVisible();
  expect(row(/Parakeet/).getByRole("progressbar")).toHaveValue(42);
  expect(row(/Whisper/).getByText("Скачать")).toBeDisabled();
  fireEvent.click(button("Отменить загрузку"));
  await screen.findAllByText("Скачать");
  expect(speechApi.cancel).toHaveBeenCalledOnce();
  fireEvent.click(button("Удалить GigaAM v4"));
  expect(speechApi.remove).not.toHaveBeenCalled();
  fireEvent.click(button("Нет"));
  vi.mocked(speechApi.remove).mockResolvedValue({ ...local, active: null, fingerprint: null,
    models: local.models.map((model) => ({ ...model, installed: false })) });
  fireEvent.click(button("Удалить GigaAM v4"));
  fireEvent.click(button("Удалить?"));
  await screen.findByRole("row", { name: /GigaAM.*Скачать/ });
  expect(speechApi.remove).toHaveBeenCalledWith(giga.id);
});

it("обновляет ход загрузки до готовности, не меняет модель при смене вкладки", async () => {
  await show({ ...local, progress: { model: "parakeet-v3", bytes: 90, total: 100, checking: true } });
  vi.mocked(speechApi.get).mockResolvedValue({ ...local, models: local.models.map((m) =>
    m.id === "parakeet-v3" ? { ...m, installed: true } : m) });
  await screen.findByText("Использовать");
  expect(row(/GigaAM/).getByText("✓ Используется")).toBeVisible();
  fireEvent.click(button("Облако"));
  expect(screen.queryByText("✓ Используется")).toBeNull();
  fireEvent.click(button("На этом компьютере"));
  expect(speechApi.select).not.toHaveBeenCalled();
  expect(button("Использовать")).toHaveClass("ui-primary");
  vi.mocked(speechApi.select).mockResolvedValue({ ...local, active: "parakeet-v3", models: local.models.map((m) => ({ ...m, installed: true })) });
  fireEvent.click(button("Использовать"));
  await screen.findByRole("row", { name: /Parakeet.*Используется/ });
  expect(speechApi.select).toHaveBeenCalledWith("parakeet-v3");
});

it("при действующем совместимом сервисе выделяет только новую модель до её выбора", async () => {
  const view = { ...savedSpeech, models: local.models };
  await show(view);
  fireEvent.click(button("На этом компьютере"));
  const installed = { ...view, models: view.models.map((m) => m.id === "parakeet-v3" ? { ...m, installed: true } : m) };
  vi.mocked(speechApi.download).mockResolvedValue(installed);
  fireEvent.click(row(/Parakeet/).getByText("Скачать"));
  const useParakeet = await row(/Parakeet/).findByText("Использовать");
  expect(useParakeet).toHaveClass("ui-primary");
  expect(row(/GigaAM/).getByText("Использовать")).not.toHaveClass("ui-primary");
  expect(speechApi.select).not.toHaveBeenCalled();
  vi.mocked(speechApi.select).mockResolvedValueOnce({ ...installed, active: "parakeet-v3" })
    .mockResolvedValueOnce({ ...installed, active: "gigaam-v4" });
  fireEvent.click(useParakeet);
  await row(/Parakeet/).findByText("✓ Используется");
  fireEvent.click(row(/GigaAM/).getByText("Использовать"));
  expect(await row(/Parakeet/).findByText("Использовать")).not.toHaveClass("ui-primary");
});

it("один список языков для обеих вкладок, неподходящую модель нельзя скачать", async () => {
  await show();
  fireEvent.click(screen.getByLabelText("Язык"));
  expect(screen.getAllByRole("option")).toHaveLength(15);
  vi.mocked(speechApi.language).mockResolvedValue({
    ...local, language: "ja", active: null, fingerprint: null,
    models: local.models.map((m) => ({ ...m, compatible: m.id === "whisper-turbo" })),
  });
  fireEvent.click(screen.getByRole("option", { name: "日本語" }));
  await screen.findAllByText("Не поддерживает ваш язык");
  expect(row(/Parakeet/).getByText("Скачать")).toBeDisabled();
  expect(row(/GigaAM/).getByText("Использовать")).toBeDisabled();
  expect(row(/Whisper/).getByText("Скачать")).toBeEnabled();
  fireEvent.click(button("Облако"));
  expect(screen.getByLabelText("Язык")).toHaveValue("ja");
});

it("если сборки нет, показывает причину и оставляет доступ к облаку", async () => {
  await show({ ...local, active: null, fingerprint: null, unavailable: "Нет сборки для этой системы." });
  expect(screen.getByRole("alert")).toHaveTextContent("Нет сборки");
  expect(button("Использовать")).toBeDisabled();
  fireEvent.click(button("Облако"));
  expect(button("Настроить")).toBeEnabled();
});

it("OpenAI проверяет ключ, оставляет ошибку в окне и после исправления включает сервис", async () => {
  await show();
  fireEvent.click(button("Облако"));
  fireEvent.click(button("Добавить API-ключ"));
  const dialog = within(screen.getByRole("dialog", { name: "OpenAI" }));
  expect(dialog.getByLabelText("Модель")).toHaveValue("gpt-4o-transcribe");
  fireEvent.click(dialog.getByLabelText("Модель"));
  expect(screen.getAllByRole("option").map((n) => n.textContent)).toEqual(["gpt-4o-transcribe", "gpt-4o-mini-transcribe", "whisper-1"]);
  fireEvent.keyDown(window, { key: "Escape" });
  expect(dialog.queryByLabelText("Адрес сервера")).toBeNull();
  vi.mocked(speechApi.save).mockRejectedValueOnce(new ApiError(422, "Проверьте ключ"));
  fireEvent.change(dialog.getByLabelText("Ключ API"), { target: { value: "wrong" } });
  fireEvent.click(button("Сохранить"));
  expect(await dialog.findByRole("alert")).toHaveTextContent("Проверьте ключ");
  const settings = { baseUrl: "https://api.openai.com", path: "/v1/audio/transcriptions", model: "gpt-4o-transcribe", language: "ru" };
  vi.mocked(speechApi.save).mockResolvedValue({ ...local, active: "cloud", settings, hasApiKey: true, local: false });
  fireEvent.change(dialog.getByLabelText("Ключ API"), { target: { value: "updated" } });
  fireEvent.click(button("Сохранить"));
  expect(await screen.findByText(/https:\/\/api.openai.com/)).toBeVisible();
  expect(speechApi.save).toHaveBeenLastCalledWith({ settings, apiKey: "updated" }, expect.any(AbortSignal));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(row(/OpenAI/).getByRole("button", { name: "Изменить" })).toBeVisible();
  expect(row(/OpenAI/).getByText("✓ Используется")).toBeVisible();
});

it("показывает свой адрес как совместимый сервис, предупреждает о смене ключа и даёт удалить его", async () => {
  await show({ ...savedSpeech, hasApiKey: true });
  expect(button("Облако")).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByText("Звук остаётся на компьютере.")).toBeVisible();
  fireEvent.click(button("Изменить"));
  expect(screen.getByLabelText("Ключ API")).toHaveValue("");
  fireEvent.change(screen.getByLabelText("Адрес сервера"), { target: { value: "https://example.com" } });
  expect(screen.getByText(/сохранённый ключ удалится/)).toBeVisible();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  fireEvent.click(button("Изменить"));
  fireEvent.click(screen.getByLabelText("Удалить сохранённый ключ"));
  vi.mocked(speechApi.save).mockResolvedValue(savedSpeech);
  fireEvent.click(button("Сохранить"));
  expect(speechApi.save).toHaveBeenCalledWith({ settings: savedSpeech.settings, apiKey: null }, expect.any(AbortSignal));
  await screen.findByRole("button", { name: "Изменить" });
});
