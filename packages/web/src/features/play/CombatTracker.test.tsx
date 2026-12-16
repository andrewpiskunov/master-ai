import { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { describe, it, expect, vi } from "vitest";
import { GameSystemSchema, type CombatState } from "@master-ai/shared";
import { CombatTracker } from "./CombatTracker.js";

const empty = { round: 1, turn: 0, combatants: [] };

function Tracker({ order }: { order: "free" | "initiative" | "sides" }) {
  const [combat, setCombat] = useState<unknown>({ combatants: [
    { name: "Лис", side: "Герои", hp: 5, maxHp: 10 },
    { name: "Кот", side: "Противники" },
  ] });
  const system = { id: "s", definition: GameSystemSchema.parse({
    meta: { name: "Остров" }, core: "", turnOrder: { kind: order, description: "Правило хода" },
    tracks: [
      { id: "life", name: "Жизнь", kind: "number", max: 3, direction: "down", atLimit: "Выбит" },
      { id: "fear", name: "Страх", kind: "boxes", max: 3, direction: "up", atLimit: "Паника" },
      { id: "doom", name: "Беда", kind: "clock", max: 4, direction: "up" },
    ],
  }) };
  return <CombatTracker combat={combat} onChange={setCombat} system={system} />;
}

describe("Шкалы и порядок ходов", () => {
  it("оставляет старые хиты, ограничивает числа, скрывает нетронутые шкалы и показывает предел", async () => {
    render(<Tracker order="initiative" />);
    expect(screen.queryByText("Страх")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Хиты −1" }));
    expect(screen.getByRole("spinbutton", { name: "Хиты" })).toHaveValue(4);
    await userEvent.click(screen.getAllByRole("button", { name: "Жизнь −5" })[0]);
    expect(screen.getByText("Выбит")).toBeVisible();
    const expand = screen.getByRole("button", { name: "Лис" });
    await userEvent.click(expand);
    await userEvent.click(screen.getByRole("button", { name: "Страх · клетка 3" }));
    await userEvent.click(screen.getByRole("button", { name: "Беда · деление 2" }));
    await userEvent.click(expand);
    expect(screen.getByText("Паника")).toBeVisible();
    expect(screen.getByRole("button", { name: "Беда · деление 2" })).toHaveAttribute("aria-pressed", "true");
    await userEvent.click(screen.getByRole("button", { name: "Страх · клетка 3" }));
    expect(screen.queryByText("Паника")).toBeNull();
  });

  it("при свободном порядке нет инициативы, новый раунд сбрасывает отметки", async () => {
    render(<Tracker order="free" />);
    expect(screen.queryByLabelText(/Инициатива/)).toBeNull();
    const mark = screen.getAllByRole("checkbox", { name: "Сходил" })[0];
    await userEvent.click(mark);
    expect(mark).toBeChecked();
    await userEvent.click(screen.getByRole("button", { name: "Новый раунд" }));
    expect(mark).not.toBeChecked();
    expect(screen.getByText("Раунд 2")).toBeVisible();
  });

  it("передаёт ход своей стороне", async () => {
    render(<Tracker order="sides" />);
    expect(screen.getByText("Ход · Герои")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Кот" }));
    const side = screen.getByLabelText("Сторона · Кот");
    fireEvent.change(side, { target: { value: "Лес" } });
    fireEvent.blur(side);
    await userEvent.click(screen.getByRole("button", { name: "Другая сторона" }));
    expect(screen.getByText("Ход · Лес")).toBeVisible();
  });
});

describe("CombatTracker (smoke)", () => {
  it("добавляет участника через форму", async () => {
    const onChange = vi.fn();
    render(<CombatTracker combat={empty} onChange={onChange} />);
    await userEvent.type(screen.getByPlaceholderText("Имя участника"), "Гоблин");
    await userEvent.type(screen.getByLabelText("Инициатива"), "12");
    await userEvent.click(screen.getByRole("button", { name: "Добавить" }));
    const next = onChange.mock.calls.at(-1)![0] as CombatState;
    expect(next.combatants).toHaveLength(1);
    expect(next.combatants[0]).toMatchObject({ name: "Гоблин", init: 12 });
  });

  it("добавляет бойца из персонажей кампании", async () => {
    const onChange = vi.fn();
    render(<CombatTracker combat={empty} onChange={onChange} candidates={[{ id: "n1", title: "Мэрла Вейн", type: "npc" }]} />);
    await userEvent.selectOptions(screen.getByTitle("Добавить из существующих персонажей кампании"), "n1");
    const next = onChange.mock.calls.at(-1)![0] as CombatState;
    expect(next.combatants[0].name).toBe("Мэрла Вейн");
    expect(next.combatants[0].documentId).toBe("n1");
  });

  it("кнопка «Из чата» вызывает onAiFill", async () => {
    const onAiFill = vi.fn();
    render(<CombatTracker combat={empty} onChange={vi.fn()} onAiFill={onAiFill} />);
    await userEvent.click(screen.getByRole("button", { name: /Из чата/ }));
    expect(onAiFill).toHaveBeenCalledOnce();
  });

  it("показывает участников и раунд", () => {
    const state = { round: 3, turn: 0, combatants: [{ id: "c1", name: "Утопленник", init: 8, hp: 10, maxHp: 10, conditions: "" }] };
    render(<CombatTracker combat={state} onChange={vi.fn()} />);
    expect(screen.getByText("Утопленник")).toBeInTheDocument();
    expect(screen.getByText("Раунд 3")).toBeInTheDocument();
  });
});
