import { z } from "zod";
import { AudioSceneSchema } from "./audio.js";

// Декларативные предложения, без произвольных полей, кода и идентификаторов БД.
const target = z.string().trim().min(1).max(120);
const cut = (limit: number) => z.string().trim().min(1).transform((s) => s.slice(0, limit));
// Что может появиться за столом впервые. Героев игроков и служебные документы создаёт сам мастер.
export const NewEntityTypeSchema = z.enum(["npc", "location", "item", "faction", "scene"]);
export type NewEntityType = z.infer<typeof NewEntityTypeSchema>;
export const TableActionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("track"), target, track: z.string().trim().min(1).max(80), value: z.number().int().min(0).max(100000) }).strict(),
  z.object({ kind: z.literal("condition"), target, text: z.string().trim().max(250) }).strict(),
  z.object({ kind: z.literal("initiative"), target, value: z.number().int().min(-100).max(100) }).strict(),
  z.object({ kind: z.literal("next") }).strict(),
  z.object({ kind: z.literal("music"), scene: AudioSceneSchema }).strict(),
  z.object({ kind: z.literal("pin"), title: target }).strict(),
  z.object({ kind: z.literal("encounter"), names: z.array(target).max(20) }).strict(),
  z.object({ kind: z.literal("illustrate"), text: z.string().trim().min(10).max(800) }).strict(),
  z.object({ kind: z.literal("record"), text: z.string().trim().min(1).max(160) }).strict(),
  // Текст длиннее предела обрезаем: из-за лишней фразы нового персонажа не теряем.
  z.object({ kind: z.literal("create"), type: NewEntityTypeSchema, title: target, text: cut(1000), detail: cut(600).optional().catch(undefined) }),
  z.object({ kind: z.literal("update"), title: target, text: cut(600) }),
  z.object({ kind: z.literal("idea"), title: target, options: z.array(cut(300)).min(1).transform((items) => items.slice(0, 3)) }),
]);
export type TableAction = z.infer<typeof TableActionSchema>;
export const TablePlanSchema = z.object({ version: z.string(), actions: z.array(TableActionSchema).min(1).max(8) });
export type TablePlan = z.infer<typeof TablePlanSchema>;

export function readTableActions(raw: unknown) {
  const valid: TableAction[] = [];
  if (Array.isArray(raw)) for (const item of raw.slice(0, 20)) {
    const parsed = TableActionSchema.safeParse(item);
    if (!parsed.success || valid.some((a) => JSON.stringify(a) === JSON.stringify(parsed.data))) continue;
    valid.push(parsed.data);
    if (valid.length >= 8) break;
  }
  return valid;
}

export function tableReply(source: string) {
  let actions: TableAction[] = [];
  const text = source.replace(/^[ \t]*```table\s*([\s\S]*?)(?:```|(?![\s\S]))/gmi, (block, data) => {
    if (block.endsWith("```") && !actions.length && data.length <= 12000) {
      try { actions = readTableActions(JSON.parse(data)); }
      catch { /* Повреждённое предложение не должно скрывать ответ. */ }
    }
    return "";
  });
  return { text: text.trim(), actions };
}
