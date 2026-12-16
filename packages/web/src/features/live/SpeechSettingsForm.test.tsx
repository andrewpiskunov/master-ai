import { render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { SpeechSettingsForm } from "./SpeechSettingsForm.js";

const settings = { baseUrl: "http://127.0.1.1:8080", path: "/speech", model: "turbo", language: "ru" };
const saved = { settings, local: true, hasApiKey: true };
afterEach(() => { vi.unstubAllGlobals(); });

it("предупреждает о передаче звука и смене ключа, проверяет сохранённые настройки", async () => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json(saved))
    .mockResolvedValueOnce(Response.json({ ...saved, settings: { ...settings, baseUrl: "https://voice.example" }, local: false }))
    .mockResolvedValueOnce(Response.json({ ok: true, message: "Готово.", ms: 12 }));
  vi.stubGlobal("fetch", fetch);
  render(<SpeechSettingsForm />);
  expect(await screen.findByText("Звук остаётся на компьютере.")).toBeVisible();
  expect(screen.getByLabelText("Адрес сервера")).not.toBeVisible();
  await userEvent.click(screen.getByText("Распознавание речи"));
  expect(screen.getByLabelText("Ключ API")).toHaveValue("");
  const input = screen.getByLabelText("Адрес сервера");
  await userEvent.clear(input);
  await userEvent.type(input, "https://voice.example");
  expect(screen.getByText("Звук уходит на voice.example.")).toBeVisible();
  expect(screen.getByText(/сохранённый ключ удалится/)).toBeVisible();
  const test = screen.getByRole("button", { name: "Проверить" });
  expect(test).toBeDisabled();
  await userEvent.type(screen.getByLabelText("Ключ API"), "newkey");
  await userEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ settings: { ...settings, baseUrl: "https://voice.example" }, apiKey: "newkey" });
  expect(screen.getByLabelText("Ключ API")).toHaveValue("");
  await userEvent.click(test);
  expect(fetch).toHaveBeenLastCalledWith("/api/speech/test", expect.objectContaining({ method: "POST" }));
  expect(await screen.findByText("Готово. 12 мс.")).toBeVisible();
});

it("оставляет ключ при смене модели, удаляет только по флажку, сообщает об ошибке", async () => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json(saved))
    .mockResolvedValueOnce(Response.json({ ...saved, settings: { ...settings, model: "turbo2" } }))
    .mockResolvedValueOnce(Response.json({ ...saved, hasApiKey: false }))
    .mockResolvedValueOnce(Response.json({ ok: false, message: "Проверьте ключ.", ms: 4 }));
  vi.stubGlobal("fetch", fetch);
  render(<SpeechSettingsForm />);
  expect(await screen.findByLabelText("Модель")).toHaveDisplayValue("Другая модель…");
  await userEvent.type(screen.getByLabelText("Модель, своё название"), "2");
  const save = () => userEvent.click(screen.getByRole("button", { name: "Сохранить" }));
  await save();
  expect(JSON.parse(fetch.mock.calls[1][1].body)).not.toHaveProperty("apiKey");
  await userEvent.click(screen.getByLabelText("Удалить сохранённый ключ"));
  await save();
  expect(JSON.parse(fetch.mock.calls[2][1].body).apiKey).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Проверить" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Проверьте ключ.");
});

it("при сбое загрузки не подставляет локальный сервер", async () => {
  vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error()));
  render(<SpeechSettingsForm />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Не удалось загрузить");
  expect(screen.queryByRole("form")).toBeNull();
});
