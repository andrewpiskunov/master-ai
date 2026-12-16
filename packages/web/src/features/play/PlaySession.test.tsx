import { userEvent } from "@testing-library/user-event";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Routes, Route, useNavigate } from "react-router-dom";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { PlaySession } from "./PlaySession.js";
import { streamComplete } from "../../api/stream.js";
import { api } from "../../api/client.js";
import { systemsApi } from "../../api/systems.js";
import { windowWidth } from "../../hooks/media-query.test-utils.js";
import { GameSystemSchema } from "@master-ai/shared";
import { ToastProvider } from "../../ui/toast.js";

vi.mock("../../api/client.js");
vi.mock("../../api/systems.js");
vi.mock("../../api/speech.js", () => ({ speechApi: { get: async () => ({ settings: null, hasApiKey: false, local: false, fingerprint: null }) } }));
vi.mock("../../api/stream.js");
const playerScreen = vi.hoisted(() => ({ image: null, captionVisible: false, error: "", open: vi.fn(), show: vi.fn(), clear: vi.fn() }));
vi.mock("./usePlayerScreen.js", () => ({ usePlayerScreen: () => playerScreen }));

const sessionDoc = {
  id: "d1", campaignId: "c1", type: "session", title: "Сессия 1", status: null,
  contentJson: { type: "doc", content: [
    { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text: "Завязка" }] },
    { type: "paragraph", content: [{ type: "text", text: "Партия в порту." }] },
  ] },
  fields: { sessionNumber: 1 }, createdAt: "x", updatedAt: "x",
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(api.getDocument).mockResolvedValue(sessionDoc);
  vi.mocked(api.getCampaign).mockResolvedValue({ id: "c1", name: "Корона", system: null, description: "", realism: "balanced", llmProvider: "cli" as const, llmSettings: {}, createdAt: "x" });
  vi.mocked(api.listCampaignDocuments).mockResolvedValue([]);
  vi.mocked(api.getDocumentConversation).mockResolvedValue([]);
  vi.mocked(api.assistantStatus).mockResolvedValue({ running: false, partial: "", error: null });
});

describe("PlaySession (smoke)", () => {
  it("рендерит режим игры: вкладки чата и «Следующая сессия»", async () => {
    render(
      <ToastProvider>
        <MemoryRouter initialEntries={["/campaigns/c1/sessions/d1/play"]}>
          <Routes><Route path="/campaigns/:campaignId/sessions/:documentId/play" element={<PlaySession />} /></Routes>
        </MemoryRouter>
      </ToastProvider>,
    );
    expect(await screen.findByText("Сценарий")).toBeInTheDocument();
    expect(screen.getByText("Карточки")).toBeInTheDocument();
    expect(screen.getByText("Бой")).toBeInTheDocument();
    expect(Array.from(document.querySelectorAll(".play-panel [role=tab]"), (button) => button.textContent)).toEqual(["Сценарий", "Карточки", "Изображения", "Бой", "Правила"]);
    await userEvent.click(screen.getByLabelText("Меню сессии"));
    expect(screen.getByRole("menuitem", { name: /Следующая сессия/ })).toBeInTheDocument();
  });
});

function renderSession() {
  return render(<ToastProvider><MemoryRouter initialEntries={["/campaigns/c1/sessions/d1/play"]}>
    <Routes><Route path="/campaigns/:campaignId/sessions/:documentId/play" element={<PlaySession />} /></Routes>
  </MemoryRouter></ToastProvider>);
}

it("переносит журнал после инструментов без сброса чата, журнала и выбранной вкладки", async () => {
  const resize = windowWidth(1440);
  renderSession();
  const journal = await screen.findByRole("heading", { name: "Журнал событий" });
  const tabs = screen.getByRole("tablist", { name: "Материалы" });
  const input = screen.getByLabelText("Сообщение ИИ-мастеру");
  fireEvent.change(input, { target: { value: "План встречи" } });
  fireEvent.click(screen.getByRole("tab", { name: "Карточки" }));
  expect(journal.compareDocumentPosition(tabs)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  fireEvent.click(screen.getByRole("button", { name: "Добавить событие" }));
  const draft = screen.getByLabelText("Что произошло?");
  fireEvent.change(draft, { target: { value: "Нашли карту" } });
  resize(1800);
  expect(screen.getByLabelText("Что произошло?")).toHaveValue("Нашли карту");
  expect(tabs.compareDocumentPosition(journal)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(screen.getByRole("heading", { name: "Журнал событий" })).toBe(journal);
  resize(1799);
  expect(screen.getByLabelText("Что произошло?")).toBe(draft);
  expect(draft).toHaveValue("Нашли карту");
  expect(journal.compareDocumentPosition(tabs)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  expect(screen.getByRole("tab", { selected: true })).toHaveTextContent("Карточки");
  expect(screen.getByLabelText("Сообщение ИИ-мастеру")).toHaveValue("План встречи");
});

it("показывает лист только мастеру, нумерует копии и записывает выбранную после нажатия", async () => {
  const definition = GameSystemSchema.parse({
    meta: { name: "Остров" }, core: "", turnOrder: { kind: "initiative" },
    sheets: { npc: [{ title: "Бой", fields: [{ id: "hp", type: "number", label: "Хиты" }] }] },
    tracks: [{ id: "hp", name: "Хиты", kind: "number", direction: "down", max: null }],
  });
  vi.mocked(systemsApi.definition).mockResolvedValue(definition);
  vi.mocked(api.getCampaign).mockResolvedValue({ ...await api.getCampaign("c1"), systemId: "s" });
  const npc = { ...sessionDoc, id: "npc", title: "Проводник", type: "npc", fields: { sheet: { s: { hp: 6, hp_max: 9 } } } };
  const session = { ...sessionDoc, fields: { ...sessionDoc.fields, pins: [npc.id] } };
  vi.mocked(api.listCampaignDocuments).mockResolvedValue([npc]);
  vi.mocked(api.getDocument).mockImplementation(async (id) => id === "npc" ? npc : session);
  vi.mocked(api.updateDocument).mockImplementation(async (id, patch) => ({ ...(id === "npc" ? npc : session), ...patch, fields: { ...(id === "npc" ? npc : session).fields, ...patch.fields } }));
  renderSession();
  await userEvent.click(await screen.findByText("Карточки"));
  await userEvent.click(await screen.findByRole("button", { name: "Проводник" }));
  expect(await screen.findByText("6 из 9")).toBeVisible();
  expect(systemsApi.get).not.toHaveBeenCalled();
  await userEvent.click(screen.getByLabelText("Меню сессии"));
  await userEvent.click(screen.getByRole("menuitem", { name: "Скрыть секреты от игроков" }));
  expect(screen.queryByText("6 из 9")).toBeNull();
  expect(screen.queryByText("Бой")).toBeNull();
  await userEvent.click(screen.getByLabelText("Меню сессии"));
  await userEvent.click(screen.getByRole("menuitem", { name: "Показать секреты" }));
  await userEvent.click(screen.getByText("Бой"));
  const add = screen.getByLabelText("Добавить из кампании");
  await userEvent.click(add);
  await userEvent.click(screen.getByRole("option", { name: "Проводник" }));
  await userEvent.click(add);
  await userEvent.click(screen.getByRole("option", { name: "Проводник" }));
  expect(screen.getByRole("button", { name: "Проводник 1" })).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Следующий ход" }));
  await userEvent.click(screen.getByRole("button", { name: "Проводник 2" }));
  await userEvent.click(screen.getByRole("button", { name: "Лист · Проводник 2" }));
  expect(screen.getByText("6 из 9")).toBeVisible();
  await userEvent.click(screen.getByText("Вернуться в бой"));
  expect(screen.getByText("Раунд 1")).toBeVisible();
  expect(screen.getByRole("button", { name: "Проводник 2" }).closest(".combat-row")).toHaveAttribute("aria-current", "step");
  await userEvent.click(screen.getByRole("button", { name: "Хиты −1" }));
  expect(vi.mocked(api.updateDocument).mock.calls.every(([id, patch]) => id === "d1" && Object.keys(patch.fields!).join() === "combat" && patch.expectedUpdatedAt === "x")).toBe(true);
  await userEvent.click(screen.getByText("Сверить с карточками"));
  await userEvent.click(screen.getByLabelText("Чьи шкалы записать"));
  await userEvent.click(screen.getByRole("option", { name: "Проводник 2" }));
  await userEvent.click(screen.getByRole("button", { name: "Записать в карточки" }));
  expect(await screen.findByText("Записано карточек: 1.")).toBeVisible();
  expect(api.updateDocument).toHaveBeenLastCalledWith("npc", {
    combatSource: { sessionId: "d1", combatantId: expect.any(String) },
    expectedUpdatedAt: "x", expectedSystemId: "s", fields: { sheet: { s: { hp: 5, hp_max: 9 } } },
  });
  await userEvent.click(screen.getByText("Карточки"));
  expect(await screen.findByText("5 из 9")).toBeVisible();
  expect(playerScreen.show).not.toHaveBeenCalled();
});

describe("native entity links in play mode", () => {
  const npc = { ...sessionDoc, id: "npc", type: "npc", title: "Проводник" };
  function prepare(chat = false) {
    vi.mocked(api.listCampaignDocuments).mockResolvedValue([npc]);
    if (chat) vi.mocked(api.getDocumentConversation).mockResolvedValue([{ id: "m1", role: "assistant", content: "Здесь ждёт Проводник.", createdAt: "x" }]);
    else vi.mocked(api.getDocument).mockResolvedValue({ ...sessionDoc, contentJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Здесь ждёт Проводник." }] }] } });
    renderSession();
  }

  it("в списке карточек показывает цветную точку и подпись типа, по нажатию открывает карточку", async () => {
    prepare();
    await userEvent.click(await screen.findByRole("tab", { name: "Карточки" }));
    const item = await screen.findByRole("button", { name: "Проводник NPC" });
    expect(item.querySelector(".ui-dot")).toBeInTheDocument();
    expect(item.querySelector("small")).toHaveTextContent("NPC");
    await userEvent.click(item);
    expect(document.querySelector(".play-viewer-title")).toHaveTextContent("Проводник");
  });

  it.each([false, true])("gives %s chat/scenario mentions a canonical URL and keeps plain clicks in the document viewer", async (chat) => {
    prepare(chat);
    const link = await screen.findByText("Проводник", { selector: "a.mention" });
    expect(link).toHaveAttribute("href", "/campaigns/c1/documents/npc");
    await userEvent.click(link);
    expect(document.querySelector(".play-viewer-title")).toHaveTextContent("Проводник");
    expect(document.querySelector(".play-viewer")).toBeVisible();
    await userEvent.click(screen.getByLabelText("Меню сессии"));
    expect(screen.getByRole("menuitem", { name: "Выйти из игры" })).toBeInTheDocument();
  });

  it.each([false, true])("leaves context menus, middle-click and modifier clicks to the browser (chat=%s)", async (chat) => {
    prepare(chat);
    const link = await screen.findByText("Проводник", { selector: "a.mention" });
    expect(link).toHaveAttribute("href", "/campaigns/c1/documents/npc");
    for (const [type, options] of [
      ["contextmenu", { button: 2 }], ["auxclick", { button: 1 }],
      ["click", { button: 0, metaKey: true }], ["click", { button: 0, ctrlKey: true }],
      ["click", { button: 0, shiftKey: true }], ["click", { button: 0, altKey: true }],
    ] as const) {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, ...options });
      let preventedByApp: boolean | undefined;
      // Проверяем обработчики приложения, затем останавливаем отсутствующую
      // в JSDOM нативную навигацию на самом последнем уровне всплытия.
      document.addEventListener(type, (nativeEvent) => {
        preventedByApp = nativeEvent.defaultPrevented;
        nativeEvent.preventDefault();
      }, { once: true });
      fireEvent(link, event);
      expect(preventedByApp).toBe(false);
      expect(document.querySelector(".play-viewer-title")).toBeNull();
    }
  });

  it("keeps cycling same-named scenario entities while the native URL points at the first match", async () => {
    vi.mocked(api.listCampaignDocuments).mockResolvedValue([npc, { ...npc, id: "npc2" }]);
    vi.mocked(api.getDocument).mockResolvedValue({ ...sessionDoc, contentJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Проводник." }] }] } });
    renderSession();
    const link = await screen.findByText("Проводник", { selector: "a.play-link" });
    expect(link).toHaveAttribute("href", "/campaigns/c1/documents/npc");
    expect(link).toHaveAttribute("data-doc-ids", "npc,npc2");
    await userEvent.click(link);
    expect(screen.getByRole("button", { name: "Изображения: Проводник" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: "Сценарий" }));
    await userEvent.click(link);
    await userEvent.click(screen.getByRole("button", { name: "Закрепить" }));
    expect(api.updateDocument).toHaveBeenCalledWith("d1", { fields: { pins: ["npc2"] }, expectedUpdatedAt: "x", expectedFields: {} });
  });
});

describe("PlaySession images", () => {
  it("предлагает отдельный экран игроков и не загружает галерею до выбора вкладки", async () => {
    renderSession();
    expect(await screen.findByRole("button", { name: "Экран игроков" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Изображения" })).toBeInTheDocument();
    expect(api.documentImages).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Экран игроков" }));
    expect(playerScreen.open).toHaveBeenCalledOnce();
    expect(api.documentImages).not.toHaveBeenCalled();
  });

  it("открывает изображения сессии во вкладке", async () => {
    vi.mocked(api.documentImages).mockResolvedValue([{ id: "map", name: "Карта", mimeType: "image/png" }]);
    renderSession();
    await userEvent.click(await screen.findByRole("tab", { name: "Изображения" }));
    expect(await screen.findByRole("button", { name: "Открыть Карта" })).toBeInTheDocument();
    expect(api.documentImages).toHaveBeenCalledWith("d1");
  });

  it("открывает галерею сущности из просмотра упоминания в сценарии", async () => {
    const npc = { ...sessionDoc, id: "npc", type: "npc", title: "Проводник" };
    vi.mocked(api.getDocument).mockResolvedValue({ ...sessionDoc, contentJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Вас встречает Проводник." }] }] } });
    vi.mocked(api.listCampaignDocuments).mockResolvedValue([npc]);
    vi.mocked(api.documentImages).mockResolvedValue([{ id: "portrait", name: "Портрет", mimeType: "image/png" }]);
    renderSession();
    await userEvent.click(await screen.findByText("Проводник", { selector: "a.play-link" }));
    await userEvent.click(screen.getByRole("button", { name: "Изображения: Проводник" }));
    expect(await screen.findByRole("button", { name: "Открыть Портрет" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Выбрать сущность: Проводник" })).toBeInTheDocument();
    expect(api.documentImages).toHaveBeenCalledWith("npc");
  });
  it("передаёт выбранное изображение экрану игроков с выключенной подписью", async () => {
    const image = { id: "map", name: "Карта", mimeType: "image/png" as const };
    vi.mocked(api.documentImages).mockResolvedValue([image]);
    renderSession();
    await userEvent.click(await screen.findByRole("tab", { name: "Изображения" }));
    await userEvent.click(await screen.findByRole("button", { name: "Показать игрокам Карта" }));
    expect(playerScreen.show).toHaveBeenCalledWith(image, false);
  });

  it("обновляет открытую галерею после действия с изображением в игровом чате", async () => {
    const image = { id: "map", name: "Карта", mimeType: "image/png" as const };
    vi.mocked(api.documentImages).mockResolvedValueOnce([]).mockResolvedValue([image]);
    vi.mocked(api.startAssistant).mockResolvedValue({ started: true });
    vi.mocked(api.getDocumentConversation).mockResolvedValueOnce([]).mockResolvedValue([
      { id: "answer", role: "assistant", content: "Иллюстрация создана.", createdAt: "x", meta: { imageAttachments: [{ documentId: "d1", documentTitle: "Сессия 1", image }] } },
    ]);
    renderSession();
    await userEvent.click(await screen.findByRole("tab", { name: "Изображения" }));
    expect(await screen.findByText("У этой сущности пока нет изображений")).toBeInTheDocument();
    await userEvent.type(screen.getByRole("textbox", { name: "Сообщение ИИ-мастеру" }), "Создай карту");
    await userEvent.click(screen.getByRole("button", { name: "Отправить" }));
    await waitFor(() => expect(api.documentImages).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole("button", { name: "Показать игрокам Карта" })).toBeInTheDocument();
    expect(api.updateDocument).not.toHaveBeenCalled();
  });

  it("сразу выбирает сущность с изображением, если у сессии нет своей картинки", async () => {
    const image = { id: "portrait", name: "Портрет", mimeType: "image/png" as const };
    vi.mocked(api.listCampaignDocuments).mockResolvedValue([{ ...sessionDoc, id: "npc", type: "npc", title: "Проводник", avatar: image }]);
    vi.mocked(api.documentImages).mockResolvedValue([image]);
    renderSession();
    await userEvent.click(await screen.findByRole("tab", { name: "Изображения" }));
    expect(await screen.findByRole("button", { name: "Выбрать сущность: Проводник" })).toBeInTheDocument();
    expect(api.documentImages).toHaveBeenLastCalledWith("npc");
  });

  it("игнорирует запоздалую загрузку предыдущей сессии после смены маршрута", async () => {
    let resolveOld!: (value: typeof sessionDoc) => void;
    const old = new Promise<typeof sessionDoc>((resolve) => { resolveOld = resolve; });
    vi.mocked(api.getDocument).mockImplementation((id) => id === "d1" ? old : Promise.resolve({ ...sessionDoc, id: "d2", title: "Сессия 2" }));
    function SwitchSession() {
      const navigate = useNavigate();
      return <button type="button" onClick={() => navigate("/campaigns/c1/sessions/d2/play")}>Другая сессия</button>;
    }
    render(<ToastProvider><MemoryRouter initialEntries={["/campaigns/c1/sessions/d1/play"]}>
      <SwitchSession /><Routes><Route path="/campaigns/:campaignId/sessions/:documentId/play" element={<PlaySession />} /></Routes>
    </MemoryRouter></ToastProvider>);
    await userEvent.click(screen.getByRole("button", { name: "Другая сессия" }));
    expect(await screen.findByText("Сессия 2")).toBeInTheDocument();
    await act(async () => resolveOld(sessionDoc));
    expect(screen.getByText("Сессия 2")).toBeInTheDocument();
    expect(screen.queryByText("Сессия 1")).not.toBeInTheDocument();
  });

});

describe("fresh campaign characters in an already open session", () => {
  const pc = { ...sessionDoc, id: "steven", type: "pc", title: "Стивен", avatar: { id: "portrait", name: "Стивен — портрет.png", mimeType: "image/png" as const } };

  it.each(["focus", "visibilitychange"])("loads newly created characters on %s without changing the session", async (event) => {
    vi.mocked(api.listCampaignDocuments).mockResolvedValue([sessionDoc]);
    renderSession();
    await userEvent.click(await screen.findByRole("button", { name: "Говорит · Мастер" }));
    expect(screen.queryByRole("button", { name: "Стивен" })).toBeNull();
    vi.mocked(api.listCampaignDocuments).mockResolvedValue([sessionDoc, pc]);
    fireEvent(event === "focus" ? window : document, new Event(event));
    expect(await screen.findByRole("button", { name: "Стивен" })).toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    expect(screen.getByText("Завязка")).toBeVisible();
    expect(api.updateDocument).not.toHaveBeenCalled();
  });

  it("loads new characters when opening the image tab", async () => {
    vi.mocked(api.listCampaignDocuments).mockResolvedValueOnce([sessionDoc]).mockResolvedValue([sessionDoc, pc]);
    vi.mocked(api.documentImages).mockResolvedValue([]);
    renderSession();
    await userEvent.click(await screen.findByRole("tab", { name: "Изображения" }));
    await userEvent.click(await screen.findByRole("button", { name: "Выбрать сущность: Стивен" }));
    expect(screen.getByRole("button", { name: "Открыть галерею Стивен" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Персонаж игрока" })).toBeInTheDocument();
  });

  it("refreshes characters when reopening the picker inside the image tab", async () => {
    vi.mocked(api.listCampaignDocuments).mockResolvedValue([sessionDoc]);
    vi.mocked(api.documentImages).mockResolvedValue([]);
    renderSession();
    await userEvent.click(await screen.findByRole("tab", { name: "Изображения" }));
    const picker = await screen.findByRole("button", { name: "Выбрать сущность: Сессия 1" });
    vi.mocked(api.listCampaignDocuments).mockResolvedValue([sessionDoc, pc]);
    await userEvent.click(picker);
    expect(await screen.findByRole("button", { name: "Открыть галерею Стивен" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Персонаж игрока" })).toBeInTheDocument();
  });
});

describe("mentions inside the in-session document viewer", () => {
  const npc = { ...sessionDoc, id: "npc", type: "npc", title: "Хелена Бауэр" };
  const location = { ...sessionDoc, id: "hospital", type: "location", title: "Больница Мерси" };
  const scene = { ...sessionDoc, id: "scene", type: "scene", title: "Дело у постели", contentJson: { type: "doc", content: [
    { type: "paragraph", content: [{ type: "text", text: "Дело у постели. Больница Мерси; Хелена Бауэр. Сессия 1." }] },
  ] } };

  async function openScene() {
    vi.mocked(api.getDocument).mockResolvedValue({ ...sessionDoc, contentJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Дело у постели." }] }] } });
    vi.mocked(api.listCampaignDocuments).mockResolvedValue([sessionDoc, scene, npc, location]);
    renderSession();
    await userEvent.click(await screen.findByRole("link", { name: "Дело у постели" }));
    return within(document.querySelector<HTMLElement>(".play-viewer-body")!);
  }

  it("links characters, locations and the session, and navigates between cards with history", async () => {
    const viewer = await openScene();
    const person = viewer.getByRole("link", { name: "Хелена Бауэр" });
    expect(person).toHaveClass("mention-npc");
    expect(person).toHaveAttribute("href", "/campaigns/c1/documents/npc");
    expect(viewer.getByRole("link", { name: "Больница Мерси" })).toHaveClass("mention-location");
    expect(viewer.getByRole("link", { name: "Сессия 1" })).toHaveAttribute("href", "/campaigns/c1/documents/d1");
    expect(viewer.queryByRole("link", { name: "Дело у постели" })).toBeNull();
    await userEvent.click(person);
    expect(document.querySelector(".play-viewer-title")).toHaveTextContent("Хелена Бауэр");
    await userEvent.click(screen.getByRole("button", { name: "Назад" }));
    expect(document.querySelector(".play-viewer-title")).toHaveTextContent("Дело у постели");
    await userEvent.click(viewer.getByRole("link", { name: "Больница Мерси" }));
    expect(document.querySelector(".play-viewer-title")).toHaveTextContent("Больница Мерси");
    await userEvent.click(screen.getByLabelText("Меню сессии"));
    expect(screen.getByRole("menuitem", { name: "Выйти из игры" })).toBeInTheDocument();
  });

  it("keeps right-click and modified clicks native inside viewed cards", async () => {
    const viewer = await openScene();
    const person = viewer.getByRole("link", { name: "Хелена Бауэр" });
    for (const [type, options] of [
      ["contextmenu", { button: 2 }], ["auxclick", { button: 1 }],
      ["click", { button: 0, metaKey: true }], ["click", { button: 0, ctrlKey: true }],
      ["click", { button: 0, shiftKey: true }],
    ] as const) {
      const event = new MouseEvent(type, { bubbles: true, cancelable: true, ...options });
      let preventedByApp: boolean | undefined;
      document.addEventListener(type, (nativeEvent) => {
        preventedByApp = nativeEvent.defaultPrevented;
        nativeEvent.preventDefault();
      }, { once: true });
      fireEvent(person, event);
      expect(preventedByApp).toBe(false);
      expect(document.querySelector(".play-viewer-title")).toHaveTextContent("Дело у постели");
    }
  });
});

describe("editing existing campaign cards during play", () => {
  it("reviews an NPC edit and refreshes the open in-session viewer after saving", async () => {
    const npc = { ...sessionDoc, id: "npc", type: "npc", title: "Проводник", contentJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Старое описание проводника" }] }] }, fields: { health: 7 }, updatedAt: "2026-01-01T00:00:00Z" };
    const updated = { ...npc, title: "Иван Проводник", contentJson: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Новое описание проводника" }] }] } };
    vi.mocked(api.getDocument).mockImplementation(async (id) => id === "npc" ? npc : sessionDoc);
    vi.mocked(api.listCampaignDocuments).mockResolvedValue([sessionDoc, npc]);
    vi.mocked(api.updateDocument).mockResolvedValue(updated);
    vi.mocked(api.getDocumentConversation).mockResolvedValue([{ id: "edit", role: "assistant", content: 'Правка: Проводник.\n```edit-doc\nid: npc\ntitle: Проводник\nrename: Иван Проводник\n---\nНовое описание проводника\n```', createdAt: "x" }]);
    renderSession();
    const link = await screen.findByRole("link", { name: "Проводник" }); fireEvent.click(link);
    expect(document.querySelector(".play-viewer")).toHaveTextContent("Старое описание проводника");
    await userEvent.click(screen.getByRole("button", { name: "Обновить «Иван Проводник»" }));
    const modal = await screen.findByRole("dialog", { name: "Изменить карточку" });
    expect(modal).toHaveTextContent("Старое описание проводника"); expect(api.updateDocument).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Сохранить изменения" }));
    await waitFor(() => expect(document.querySelector(".play-viewer")).toHaveTextContent("Новое описание проводника"));
    expect(document.querySelector(".play-viewer")).toHaveTextContent("Иван Проводник");
    expect(api.updateDocument).toHaveBeenCalledWith("npc", expect.objectContaining({ expectedUpdatedAt: "2026-01-01T00:00:00Z" }));
    expect(screen.queryByText("Изменяйте документы вне режима игры")).not.toBeInTheDocument();
  });
});

describe("Параллельная игра", () => {
  const combat = (hp: number) => ({ combatants: [{ id: "p", name: "Рита", hp, maxHp: 10 }] });
  const start = { ...sessionDoc, fields: { combat: combat(10) } };
  const latest = { ...sessionDoc, updatedAt: "y", fields: { combat: combat(3), pins: ["npc"] } };
  const npc = { ...sessionDoc, id: "npc", title: "Барон", type: "npc" };

  async function open() {
    vi.mocked(api.getDocument).mockResolvedValueOnce(start).mockResolvedValue(latest);
    vi.mocked(api.listCampaignDocuments).mockResolvedValue([npc, start]);
    renderSession();
    await userEvent.click(await screen.findByText("Бой"));
    await userEvent.click(await screen.findByRole("button", { name: "Рита" }));
    expect(await screen.findByRole("spinbutton", { name: "Хиты" })).toHaveValue(10);
  }

  it.each([true, false])("при конфликте даёт выбрать состояние боя, оставляем своё — %s", async (keep) => {
    await open();
    vi.mocked(api.updateDocument).mockRejectedValueOnce({ status: 409 }).mockImplementation(async (_, patch) =>
      ({ ...latest, fields: { ...latest.fields, ...patch.fields } }));
    await userEvent.click(screen.getByRole("button", { name: "Хиты −1" }));
    expect(await screen.findByRole("alertdialog")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(api.updateDocument).toHaveBeenCalledOnce();
    await userEvent.click(screen.getByText("Выбрать версию"));
    const dialog = await screen.findByRole("alertdialog");
    expect(api.updateDocument).toHaveBeenCalledWith("d1", {
      expectedUpdatedAt: "x", expectedFields: { combat: start.fields.combat }, fields: { combat: expect.any(Object) },
    });
    await userEvent.click(within(dialog).getByText(keep ? "Оставить мои" : "Взять свежие"));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(screen.getByRole("spinbutton", { name: "Хиты" })).toHaveValue(keep ? 9 : 3);
    expect(api.updateDocument).toHaveBeenCalledTimes(keep ? 2 : 1);
    if (keep) expect(api.updateDocument).toHaveBeenLastCalledWith("d1", {
      expectedUpdatedAt: "y", expectedFields: { combat: latest.fields.combat }, fields: { combat: expect.any(Object) },
    });
    await userEvent.click(screen.getByText("Карточки"));
    expect(screen.getByRole("button", { name: "Барон" })).toBeVisible();
  });

  it("при возврате фокуса обновляет бой и закрепления, ничего не записывая", async () => {
    await open();
    vi.mocked(api.listCampaignDocuments).mockResolvedValue([latest, npc]);
    fireEvent.focus(window);
    await waitFor(() => expect(screen.getByRole("spinbutton", { name: "Хиты" })).toHaveValue(3));
    await userEvent.click(screen.getByText("Карточки"));
    expect(screen.getByRole("button", { name: "Барон" })).toBeVisible();
    expect(api.updateDocument).not.toHaveBeenCalled();
  });

  it("отбрасывает запоздалый ответ «Из чата» после завершения боя", async () => {
    await open();
    let reply!: () => void;
    vi.mocked(streamComplete).mockImplementation((_, chunk) => new Promise((resolve) => {
      reply = () => { chunk('{"combatants":[{"name":"Поздний"}]}'); resolve(""); };
    }));
    vi.mocked(api.updateDocument).mockResolvedValue({ ...sessionDoc, fields: { combat: null } });
    await userEvent.click(screen.getByRole("button", { name: "Из чата" }));
    await waitFor(() => expect(streamComplete).toHaveBeenCalledOnce());
    await userEvent.click(screen.getByText("Завершить"));
    expect(screen.getByText("Завершить бой?")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Завершить" }));
    await act(async () => reply());
    expect(screen.getByText("Бой ещё не начался")).toBeVisible();
    expect(api.updateDocument).toHaveBeenCalledTimes(1);
    expect(api.updateDocument).toHaveBeenCalledWith("d1", expect.objectContaining({ fields: { combat: null } }));
  });
});
