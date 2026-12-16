import { act } from "@testing-library/react";
import { onTestFinished, vi } from "vitest";

export function windowWidth(width: number) {
  const queries = new Map<string, EventTarget & { matches: boolean }>();
  const matches = (query: string) => {
    const [, bound, pixels] = /^\((min|max)-width: (\d+)px\)$/.exec(query)!;
    return bound === "min" ? width >= Number(pixels) : width <= Number(pixels);
  };
  vi.stubGlobal("matchMedia", (query: string) => {
    if (!queries.has(query)) queries.set(query, Object.assign(new EventTarget(), { matches: matches(query) }));
    return queries.get(query);
  });
  onTestFinished(() => { vi.unstubAllGlobals(); });
  return (next: number) => act(() => {
    width = next;
    for (const [query, media] of queries) {
      const match = matches(query);
      if (media.matches === match) continue;
      media.matches = match;
      media.dispatchEvent(new Event("change"));
    }
  });
}
