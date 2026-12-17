import { vi } from "vitest";
import { SuggestionSchema, type Suggestion, type SuggestionData } from "@master-ai/shared";
import { liveApi } from "../../api/live.js";

let count = 0;
export function suggestion(data: SuggestionData, extra: Partial<Suggestion> = {}): Suggestion {
  return SuggestionSchema.parse({ id: "offer-" + ++count, sessionId: "s", at: new Date().toISOString(), status: "new", source: "speech", data, ...extra });
}

// Хранилище вместо сервера. Вызывается там, где api/live.js заменён через vi.mock.
export function fakeSuggestions(...items: Suggestion[]) {
  const store = {
    items,
    add(data: SuggestionData, extra?: Partial<Suggestion>) {
      const item = suggestion(data, extra);
      store.items = [...store.items, item];
      return item;
    },
    set(id: string, patch: Partial<Suggestion>) {
      store.items = store.items.map((item) => item.id === id ? { ...item, ...patch } : item);
      return store.items.find((item) => item.id === id)!;
    },
  };
  vi.mocked(liveApi.suggestions).mockImplementation(async () => store.items);
  vi.mocked(liveApi.decide).mockImplementation(async (_, id, status) => store.set(id, { status }));
  vi.mocked(liveApi.accept).mockImplementation(async (_, id, input) => {
    const { data } = store.items.find((item) => item.id === id)!;
    const image = data.kind === "image" || input?.portrait ? { image: { state: "running" as const } } : {};
    return store.set(id, { status: "accepted", result: { ...(data.kind === "entity" && { documentId: input?.documentId ?? "made" }),
      ...(input?.documentId && { existing: true }), ...image } });
  });
  vi.mocked(liveApi.stopImage).mockImplementation(async (_, id) => store.set(id, { status: "new", result: {} }));
  return store;
}
