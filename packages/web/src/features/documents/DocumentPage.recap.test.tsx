import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { api, request } from "../../api/client.js";
import { streamComplete } from "../../api/stream.js";
import { ToastProvider } from "../../ui/toast.js";
import { DocumentPage } from "./DocumentPage.js";

vi.mock("../../api/client.js");
vi.mock("../../api/stream.js");
beforeEach(() => vi.resetAllMocks());

async function fill(keyboard = false) {
  const first = {
    id: "s1", campaignId: "c1", type: "session", title: "Завязка", status: "played",
    contentJson: null, fields: { sessionNumber: 1, sessionLog: "Только старый журнал" }, createdAt: "x", updatedAt: "x",
  };
  const other = { ...first, id: "s2", title: "Другая встреча", fields: { sessionNumber: 2 } };
  const current = {
    ...first, id: "s3", title: "Маяк", status: null, fields: { sessionNumber: 3, prevSessionId: first.id },
    contentJson: { type: "doc", content: [
      { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Что было в прошлый раз" }] },
    ] },
  };
  vi.mocked(api.getDocument).mockResolvedValue(current);
  vi.mocked(api.getDocumentConversation).mockResolvedValue([]);
  vi.mocked(api.listDocumentLinks).mockResolvedValue({ outgoing: [], incoming: [] });
  vi.mocked(api.updateDocument).mockResolvedValue(current);
  render(
    <ToastProvider>
      <MemoryRouter initialEntries={["/documents/s3"]}>
        <Routes>
          <Route element={<Outlet context={{ documents: [first, other, current] }} />}>
            <Route path="/documents/:documentId" element={<DocumentPage />} />
          </Route>
        </Routes>
      </MemoryRouter>
    </ToastProvider>,
  );
  const fillButton = await screen.findByRole("button", { name: /Заполнить раздел «Что было/ });
  await act(async () => {
    if (keyboard) fireEvent.click(fillButton, { detail: 0 });
    else fireEvent.mouseDown(fillButton);
  });
}

it("повторный пересказ берёт общий журнал по явной связи и передаёт его в сообщении", async () => {
  // Страница запрашивает ещё и фонотеку.
  vi.mocked(request).mockImplementation(async (url) => url.endsWith("/recap-log")
    ? { log: "События с голосом и финалом", count: 1, omittedImportant: 2 } : []);
  vi.mocked(streamComplete).mockImplementation(async (_, chunk) => {
    chunk("Герои нашли ключ.");
    return "Герои нашли ключ.";
  });
  await fill(true);
  await waitFor(() => expect(streamComplete).toHaveBeenCalledOnce());
  expect(request).toHaveBeenCalledWith("/api/documents/s1/live/recap-log");
  const [input] = vi.mocked(streamComplete).mock.calls[0];
  expect(input.system).toContain("Завязка");
  expect(input.system).not.toContain("Только старый журнал");
  expect(input.system).not.toContain("События с голосом");
  expect(input.messages[0].content).toContain("События с голосом и финалом");
  expect(await screen.findByText("Герои нашли ключ.")).toBeInTheDocument();
  expect(screen.getByText(/«Завязка» · записей в запросе 1.*со звездой — 2/)).toBeInTheDocument();
});

it("при недоступности журнала не отправляет неполный пересказ", async () => {
  vi.mocked(request).mockRejectedValue(new Error("Нет связи"));
  await fill();
  expect(await screen.findByText(/Не удалось заполнить раздел/)).toBeInTheDocument();
  expect(streamComplete).not.toHaveBeenCalled();
});
