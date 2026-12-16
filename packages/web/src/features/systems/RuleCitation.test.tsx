import { render, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import { systemsApi } from "../../api/systems.js";
import { Markdown } from "../../ui/Markdown.js";

vi.mock("../../api/systems.js");
beforeEach(() => vi.resetAllMocks());

const prefix = "1234abcd-ef0";
const content = `[Море, стр. 27](#rule-${prefix})`;

function open(path: string, text = content) {
  render(<MemoryRouter initialEntries={["/campaigns/c1/" + path]}>
    <Routes><Route path="/campaigns/:campaignId/*" element={<Markdown>{text}</Markdown>} /></Routes>
  </MemoryRouter>);
}

it.each(["workshop", "documents/doc", "sessions/game/play"])("открывает правило в %s и возвращает фокус на ссылку", async (path) => {
  vi.mocked(systemsApi.hasCitation).mockResolvedValue(true);
  vi.mocked(systemsApi.citation).mockResolvedValue({
    id: prefix + "0123", path: ["Путь", "Море"], bookId: "b", bookTitle: "Знаки", systemId: "s",
    text: "**Шторм** гонит волны. ![Фото](https://example.org/a.jpg)", page: 27,
  });
  open(path);
  const link = await screen.findByRole("link", { name: "Море, стр. 27" });
  expect(systemsApi.hasCitation).toHaveBeenCalledWith("c1", prefix);
  expect(systemsApi.citation).not.toHaveBeenCalled();
  link.focus();
  await userEvent.keyboard("{Enter}");
  const dialog = await screen.findByRole("dialog", { name: "Путь → Море" });
  expect(systemsApi.citation).toHaveBeenCalledWith("c1", prefix);
  expect(within(dialog).getByText("Знаки · стр. 27")).toBeInTheDocument();
  expect(within(dialog).getByText("Шторм").tagName).toBe("STRONG");
  expect(within(dialog).queryByRole("img")).toBeNull();
  await userEvent.keyboard("{Escape}");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(link).toHaveFocus();
});

it("оставляет текст для чужой, битой или удалённой ссылки, сохраняет обычные ссылки", async () => {
  vi.mocked(systemsApi.hasCitation).mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  vi.mocked(systemsApi.citation).mockRejectedValue(new Error("Книга удалена"));
  open("workshop", content + " [Ошибка](#rule-xyz) [Старая](#rule-aabbccddeeff) [Сайт](https://example.org)");
  await userEvent.click(await screen.findByRole("link", { name: "Старая" }));
  await waitFor(() => expect(screen.getAllByRole("link")).toHaveLength(1));
  expect(screen.getByRole("link")).toHaveAttribute("href", "https://example.org");
  expect(systemsApi.hasCitation).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(screen.getByText(/Море, стр\. 27/)).toHaveTextContent("Ошибка Старая");
});

it("вне кампании не запрашивает текст правил", () => {
  render(<MemoryRouter><Markdown>{content}</Markdown></MemoryRouter>);
  expect(screen.getByText("Море, стр. 27")).toBeInTheDocument();
  expect(screen.queryByRole("link")).toBeNull();
  expect(systemsApi.hasCitation).not.toHaveBeenCalled();
});
