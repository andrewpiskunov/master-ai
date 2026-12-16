import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MemoryRouter, Outlet, Route, Routes } from "react-router-dom";
import { GameSystemSchema, type Document } from "@master-ai/shared";
import { api } from "../../api/client.js";
import { systemsApi } from "../../api/systems.js";
import { ToastProvider } from "../../ui/toast.js";
import { DocumentPage } from "./DocumentPage.js";
import { PrintReader } from "./PrintReader.js";

vi.mock("../../api/client.js");
vi.mock("../../api/systems.js");

const campaign = { id: "c", name: "Остров", system: "Остров", systemId: "s", description: null, realism: "balanced" as const, llmProvider: "cli" as const, llmSettings: {}, createdAt: "x" };
const definition = GameSystemSchema.parse({
  meta: { name: "Остров" }, core: "", turnOrder: { kind: "free" },
  sheets: { pc: [{ title: "Бой", fields: [
    { type: "number", id: "life", label: "Жизнь" },
    { type: "number", id: "life_max", label: "Максимум" },
    { type: "number", id: "str", label: "Сила" },
    { type: "longtext", id: "story", label: "История" },
    { type: "checkbox", id: "hidden", label: "Скрыт" },
    { type: "select", id: "team", label: "Команда", options: ["Лес", "Город"] },
  ] }] },
  tracks: [{ id: "life", name: "Жизнь", kind: "number", max: null, direction: "down" },
    { id: "fear", name: "Страх", kind: "boxes", max: 4, direction: "up" }],
});
const doc: Document = { id: "d", type: "pc", campaignId: "c", title: "Барон", status: null, contentJson: null,
  createdAt: "x", updatedAt: "y", fields: { tags: ["лес"], sheet: { other: { str: 11 } } } };

function page() {
  const ctx = { campaign, documents: [], reload: vi.fn() };
  return render(<ToastProvider><MemoryRouter initialEntries={["/campaigns/c/documents/d"]}>
    <Routes>
      <Route element={<Outlet context={ctx} />}>
        <Route path="/campaigns/:campaignId/documents/:documentId" element={<DocumentPage />} />
      </Route>
      <Route path="/campaigns/:campaignId/documents/:documentId/print" element={<PrintReader />} />
    </Routes>
  </MemoryRouter></ToastProvider>);
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(systemsApi.definition).mockResolvedValue(definition);
  vi.mocked(api.getCampaign).mockResolvedValue(campaign);
  vi.mocked(api.getDocumentConversation).mockResolvedValue([]);
  vi.mocked(api.assistantStatus).mockResolvedValue({ running: false, error: null, partial: "" });
  let current = doc;
  vi.mocked(api.getDocument).mockImplementation(async () => current);
  vi.mocked(api.updateDocument).mockImplementation(async (_, patch) => current = { ...current, ...patch });
});

describe("Лист в карточке", () => {
  it("добавляет черновик листа к промпту помощника без изменения самого сообщения", async () => {
    vi.mocked(api.startAssistant).mockResolvedValue({ started: true });
    page();
    await userEvent.click(await screen.findByText("Лист · Остров"));
    fireEvent.change(await screen.findByLabelText("Сила"), { target: { value: "16" } });
    await userEvent.type(screen.getByPlaceholderText(/Спросите про документ/), "Кто?");
    await userEvent.click(screen.getByRole("button", { name: /Отправить/ }));
    expect(api.startAssistant).toHaveBeenCalledWith("d", "Кто?", expect.stringContaining("Лист персонажа: Сила: 16"));
  });

  it("сворачивает пустой лист, сохраняет с задержкой и не теряет другую систему, тег и отметку мастера", async () => {
    const view = page();
    await userEvent.click(await screen.findByText("Лист · Остров"));
    const strength = await screen.findByLabelText("Сила");
    fireEvent.change(strength, { target: { value: "16" } });
    expect(screen.getByText("Сохранение…")).toBeVisible();
    expect(api.updateDocument).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Только мастер" }));
    await userEvent.click(screen.getByRole("button", { name: "Страх · клетка 2" }));
    await userEvent.selectOptions(screen.getByLabelText("Команда"), "Лес");
    await userEvent.click(screen.getByLabelText("Скрыт"));
    await waitFor(() => expect(screen.getByText("Сохранено")).toBeVisible(), { timeout: 2000 });
    expect(api.updateDocument).toHaveBeenCalledWith("d", expect.objectContaining({ fields: { gmOnly: true } }));
    expect(api.updateDocument).toHaveBeenLastCalledWith("d", {
      expectedUpdatedAt: "y", expectedSystemId: "s", expectedFields: { sheet: { s: {} } },
      fields: { sheet: { s: { str: 16, fear: 2, team: "Лес", hidden: true } } },
    });
    fireEvent.change(strength, { target: { value: "" } });
    view.unmount();
    expect(vi.mocked(api.updateDocument).mock.calls.at(-1)?.[1].fields?.sheet).toMatchObject({ s: { fear: 2 } });
    expect(vi.mocked(api.updateDocument).mock.calls.at(-1)?.[1].fields?.sheet).not.toHaveProperty("s.str");
  });

  it("раскрывает заполненный лист и перед печатью сохраняет последние изменения", async () => {
    vi.mocked(api.getDocument).mockResolvedValueOnce({ ...doc, fields: { sheet: { s: { life: 12, life_max: 18 } } } });
    page();
    const max = await screen.findByLabelText("Максимум · Жизнь");
    await userEvent.clear(max);
    await userEvent.type(max, "20");
    expect(screen.getByRole("spinbutton", { name: "Жизнь" })).toHaveValue(12);
    await userEvent.click(screen.getByTitle("Печать"));
    expect(await screen.findByText("12 из 20")).toBeVisible();
    expect(document.querySelector(".print-doc")).toHaveTextContent("Жизнь");
    expect(document.querySelector(".print-doc")).not.toHaveTextContent("Сила");
  });

  it("показывает ошибку автосохранения и оставляет ввод на месте", async () => {
    vi.mocked(api.updateDocument).mockRejectedValue(new Error("offline"));
    page();
    await userEvent.click(await screen.findByText("Лист · Остров"));
    fireEvent.change(await screen.findByLabelText("История"), { target: { value: "Дождь" } });
    fireEvent(window, new Event("pagehide"));
    expect(await screen.findByText("Не сохранено")).toBeVisible();
    expect(screen.getByLabelText("История")).toHaveValue("Дождь");
  });
});
