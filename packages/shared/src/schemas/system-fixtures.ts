export const sheet = [{ title: "Способности", fields: [{ id: "focus", label: "Собранность", type: "number" }] }];
export const darkness = {
  meta: { name: "Мир тьмы" }, core: "", turnOrder: { kind: "initiative" },
  sheets: { pc: sheet, npc: sheet },
  checks: [{ id: "focus", name: "Собраться", kind: "pool", die: 10, successAt: 4, basis: "Собранность",
    outcomes: [{ id: "yes", name: "Есть успехи" }, { id: "no", name: "Нет успехов" }] }],
  tracks: [{ id: "health", name: "Здоровье", kind: "boxes", direction: "up", max: 11 }],
};
export const root = {
  meta: { name: "Root" }, core: "", turnOrder: { kind: "free" }, sheets: { pc: sheet },
  checks: [{ id: "river", name: "Переправа", kind: "bands", dice: "2d6",
    outcomes: [{ id: "loss", name: "Провал" }, { id: "cost", name: "Частичный успех" }, { id: "win", name: "Успех" }],
    bands: [{ min: null, max: 3, outcome: "loss" }, { min: 4, max: 8, outcome: "cost" }, { min: 9, max: null, outcome: "win" }] }],
  tracks: ["fatigue", "fear"].map((id, i) => ({ id, name: i ? "Страх" : "Усталость", kind: "boxes", direction: "up", max: 7 })),
};
