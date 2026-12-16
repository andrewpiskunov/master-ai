import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { LocalSpeech } from "./LocalSpeech.js";
import { SpeechSettingsForm, useSpeechSettings } from "./SpeechSettingsForm.js";

const path = "/api/local-speech";
const view = { settings: null, hasApiKey: false, local: true, managed: true, fingerprint: null as string | null };
const ready = { ...view, fingerprint: "a".repeat(64) };
const selection = { server: "cuda", model: "turbo" };
const status = {
  supported: true, managed: true, gpu: "NVIDIA Test", state: "stopped",
  sizes: { cpu: 9_200_000, cuda: 735_600_000, turbo: 574_000_000, small: 190_000_000, base: 59_700_000, large: 1_081_100_000 },
  models: [] as string[], installed: null, progress: null, error: null, hasFiles: false,
};
const installed = { ...status, models: ["turbo"], installed: selection, hasFiles: true };
const progress = { ...selection, phase: "download", bytes: 42_000_000, total: 1_309_600_000 };
const button = (name: string | RegExp) => screen.getByRole("button", { name });
const renderPanel = (data = view) => render(<LocalSpeech view={data} onSwitch={vi.fn()} onInstalled={vi.fn()}>Другие настройки</LocalSpeech>);
function Form() {
  const form = useSpeechSettings();
  return <><SpeechSettingsForm form={form} /><output>{form.ready ? "можно включать" : "рано"}</output></>;
}

function responses(...values: (object | Response)[]) {
  const fetch = vi.fn();
  for (const data of values) fetch.mockResolvedValueOnce(data instanceof Response ? data : Response.json(data));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("предлагает CUDA, показывает размеры и источники до загрузки, отправляет только два ключа, даёт отменить", async () => {
  const fetch = responses(status, { ...status, progress: { ...progress, model: "small" } }, { ...status, hasFiles: true });
  renderPanel();
  expect(await screen.findByText(/Установить распознавание на этот компьютер \(1,3 ГБ\)/)).toBeVisible();
  expect(screen.getByText(/Всего/).textContent?.replace(/\s/g, "")).toBe("Всего1309,6МБ");
  expect(screen.getByText(/распознавание быстрее/)).toBeVisible();
  expect(screen.getByRole("link", { name: "whisper.cpp" })).toHaveAttribute("href", expect.stringContaining("b5907"));
  expect(screen.getByRole("link", { name: "Модель Whisper" })).toHaveAttribute("href", expect.stringContaining("huggingface.co"));
  expect(screen.getByText(/MIT/).textContent?.match(/MIT/g)).toHaveLength(2);
  expect(screen.getByText(/текст реплик получает нейросеть/)).toBeVisible();
  fireEvent.change(screen.getByLabelText(/Модель распознавания/), { target: { value: "small" } });
  expect(fetch).toHaveBeenCalledTimes(1);
  fireEvent.click(button(/Установить.*925,6 МБ/));
  expect(await screen.findByRole("progressbar")).toHaveAttribute("value", "42000000");
  expect(fetch.mock.calls[1][0]).toBe(path + "/install");
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ server: "cuda", model: "small" });
  fireEvent.click(button("Отменить"));
  await screen.findByText("Удалить с компьютера");
  expect(fetch.mock.calls[2][0]).toBe(path + "/cancel");
  expect(screen.queryByRole("progressbar")).toBeNull();
});

it("выбирает процессор без NVIDIA и не предлагает установку на неподдерживаемой системе", async () => {
  responses({ ...status, gpu: null }, { ...status, supported: false, managed: false, gpu: null });
  const first = renderPanel();
  expect(await screen.findByText(/Установить.*583,2 МБ/)).toBeVisible();
  expect(screen.queryByLabelText(/Устройство/)).toBeNull();
  first.unmount();
  render(<LocalSpeech view={{ ...view, managed: false }} onSwitch={vi.fn()} onInstalled={vi.fn()}>Ввести адрес</LocalSpeech>);
  expect(await screen.findByText("Ввести адрес")).toBeVisible();
  expect(screen.getByRole("link", { name: "Настройка вручную" })).toHaveAttribute("href", expect.stringContaining("speech-setup.md"));
  expect(screen.queryByRole("button", { name: /Установить/ })).toBeNull();
});

it("опрашивает ход только до окончания установки или закрытия панели", async () => {
  vi.useFakeTimers();
  const fetch = responses({ ...status, progress }, installed, { ...status, progress });
  const first = renderPanel();
  const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  await tick(1);
  expect(screen.getByRole("progressbar")).toBeVisible();
  await tick(800);
  expect(button("Запустить")).toBeEnabled();
  await tick(5000);
  expect(fetch).toHaveBeenCalledTimes(2);
  first.unmount();
  const second = renderPanel();
  await tick(1);
  expect(screen.getByRole("progressbar")).toBeVisible();
  second.unmount();
  await tick(5000);
  expect(fetch).toHaveBeenCalledTimes(3);
});

it("при сбое запуска CUDA сразу показывает причину и предлагает установить только сервер", async () => {
  const error = "Не удалось запустить CUDA. Попробуйте вариант для процессора.";
  const fetch = responses(installed, Response.json({ error }, { status: 409 }), { ...installed, state: "failed", error },
    { ...installed, installed: { ...selection, server: "cpu" } });
  renderPanel();
  fireEvent.click(await screen.findByText("Запустить"));
  expect(await screen.findByRole("alert")).toHaveTextContent(error);
  fireEvent.click(button("Выбрать процессор"));
  fireEvent.click(button("Скачать и включить (9,2 МБ)"));
  await screen.findByText(/Процессор · Точная/);
  expect(JSON.parse(fetch.mock.calls[3][1].body)).toEqual({ server: "cpu", model: "turbo" });
});

it("показывает время проверки, повторное использование сервера и подтверждение удаления", async () => {
  const fetch = responses(installed, { ok: true, ms: 600 }, { ...installed, state: "running" }, installed, status);
  renderPanel(ready);
  fireEvent.click(await screen.findByText("Проверить"));
  expect(await screen.findByText(/Работает, ответ за 0,6 с/)).toBeVisible();
  expect(fetch.mock.calls[1]).toEqual(["/api/speech/test", expect.objectContaining({ body: JSON.stringify({ fingerprint: ready.fingerprint }) })]);
  fireEvent.click(button("Остановить"));
  await screen.findByText("Запустить");
  fireEvent.click(screen.getByText("Сменить модель или устройство"));
  fireEvent.change(screen.getByLabelText(/Модель распознавания/), { target: { value: "small" } });
  expect(button("Скачать и включить (190 МБ)")).toBeEnabled();
  fireEvent.click(button("Удалить с компьютера"));
  expect(fetch).toHaveBeenCalledTimes(4);
  fireEvent.click(button("Удалить всё"));
  await waitFor(() => expect(screen.queryByText("Запустить")).toBeNull());
  expect(fetch).toHaveBeenLastCalledWith(path, expect.objectContaining({ method: "DELETE" }));
});

it("переключает на скачанную модель без загрузки и удаляет лишнюю только после подтверждения", async () => {
  const both = { ...installed, models: ["small", "turbo"], state: "running" };
  const small = { ...selection, model: "small" };
  const fetch = responses(both, { ...both, selected: small, progress: { ...small, phase: "check", bytes: 0, total: 0 } },
    { ...both, selected: small, installed: small }, { ...both, models: ["small"], selected: small, installed: small });
  renderPanel(ready);
  const select = await screen.findByLabelText(/Модель распознавания/);
  expect([...(select as HTMLSelectElement).options].map((o) => o.text)).toEqual([
    "Точная · large-v3-turbo · выбрана", expect.stringContaining("Самая точная · large-v3 · 1"),
    "Быстрая · small · скачана", expect.stringContaining("Лёгкая · base · 59,7"),
  ]);
  fireEvent.change(select, { target: { value: "small" } });
  fireEvent.click(button("Включить эту модель"));
  expect(await screen.findByText("Быстрая · Проверка SHA-256")).toBeVisible();
  expect(screen.getByText(/распознаёт прежняя/)).toBeVisible();
  expect(await screen.findByText("NVIDIA · Быстрая · small", {}, { timeout: 2000 })).toBeVisible();
  fireEvent.click(button("Удалить модель Точная"));
  expect(fetch).toHaveBeenCalledTimes(3);
  fireEvent.click(button("Удалить модель"));
  await waitFor(() => expect(screen.queryByText(/Точная скачана/)).toBeNull());
  expect(fetch).toHaveBeenLastCalledWith(path + "/models/turbo", expect.objectContaining({ method: "DELETE" }));
});

it("при смене режима подставляет сохранённые настройки другого сервера и скрывает их в локальном режиме", async () => {
  const manual = { ...status, managed: false };
  const saved = { managed: false, local: false, hasApiKey: true, fingerprint: "b".repeat(64),
    settings: { baseUrl: "https://voice.example", path: "/speech", model: "small", language: "ru" } };
  const fetch = responses(ready, installed, manual, saved, manual, installed, ready, installed);
  render(<Form />);
  fireEvent.click(await screen.findByText("Другой сервер"));
  expect(await screen.findByText("Сейчас звук получит voice.example.")).toBeVisible();
  expect(screen.getByLabelText("Ключ API")).toHaveAttribute("placeholder", "Сохранён");
  expect(screen.getByLabelText("Адрес сервера")).toHaveValue("https://voice.example");
  fireEvent.click(button("На этом компьютере"));
  expect(await screen.findByText("Запустить")).toBeVisible();
  expect(screen.queryByLabelText("Адрес сервера")).toBeNull();
  for (const [index, managed] of [[2, false], [5, true]] as const) {
    expect(fetch.mock.calls[index]).toEqual([path, expect.objectContaining({ method: "PUT", body: JSON.stringify({ managed }) })]);
  }
});

it("после установки и удаления сам обновляет готовность к записи", async () => {
  responses(view, status, installed, ready, status, view);
  render(<Form />);
  fireEvent.click(await screen.findByText(/Установить распознавание/));
  expect(await screen.findByText("можно включать")).toBeVisible();
  expect(button("Проверить")).toBeEnabled();
  fireEvent.click(button("Удалить с компьютера"));
  fireEvent.click(button("Удалить всё"));
  expect(await screen.findByText("рано")).toBeVisible();
  expect(screen.getByText(/Установить распознавание/)).toBeVisible();
});
