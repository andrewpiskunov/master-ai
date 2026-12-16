import { z } from "zod";

// Описание игровой системы — данные, а не код: новая система не требует программирования.

// Выжимка правил уходит ИИ в каждом запросе, поэтому её размер ограничен.
export const MAX_SYSTEM_CORE = 6_000;

export const SystemKeySchema = z.string().regex(/^[a-z][a-z0-9_]*$/, "Допустимы латинские буквы, цифры и подчёркивание").max(60);
const Key = SystemKeySchema;
// «1d20», «2d6», «1d100».
const Dice = z.string().regex(/^[1-9]\d?d[1-9]\d{0,2}$/, "Кубы записываются как 2d6").max(8);

// Исход проверки в терминах системы: «Частичный успех», «Критический провал».
export const CheckOutcomeSchema = z.object({
  id: Key,
  name: z.string().min(1).max(80),
  description: z.string().max(400).default(""),
});

const checkBase = {
  id: Key,
  name: z.string().min(1).max(80),
  // Когда мастер назначает эту проверку.
  when: z.string().max(600).default(""),
  // Поля листа или правила, от которых зависит бросок: «Ловкость + мастерство».
  basis: z.string().max(400).default(""),
  outcomes: z.array(CheckOutcomeSchema).min(1).max(8),
};

export const SystemCheckSchema = z.discriminatedUnion("kind", [
  // Бросок с модификатором против сложности (D&D 5e).
  z.object({ ...checkBase, kind: z.literal("modifier"), dice: Dice }),
  // Пул кубов, считаем успехи (Мир тьмы). Размер пула зависит от basis.
  z.object({ ...checkBase, kind: z.literal("pool"), die: z.number().int().min(2).max(100), successAt: z.number().int().min(1).max(100) }),
  // Результат по диапазонам суммы (Root). outcome — id исхода.
  z.object({
    ...checkBase, kind: z.literal("bands"), dice: Dice,
    bands: z.array(z.object({ min: z.number().int().nullable(), max: z.number().int().nullable(), outcome: Key })).min(2).max(8),
  }),
  // Бросок не выше значения («Зов Ктулху»).
  z.object({ ...checkBase, kind: z.literal("under"), dice: Dice }),
]);
export type SystemCheck = z.infer<typeof SystemCheckSchema>;

// Шкала персонажа: хиты числом, здоровье клетками, угроза часами.
export const SystemTrackSchema = z.object({
  id: Key,
  name: z.string().min(1).max(80),
  kind: z.enum(["number", "boxes", "clock"]),
  // null — у каждого персонажа свой максимум.
  max: z.number().int().min(1).max(999).nullable(),
  // down — расходуется от максимума к нулю, up — заполняется от нуля.
  direction: z.enum(["down", "up"]),
  // Что происходит, когда шкала исчерпана или заполнена.
  atLimit: z.string().max(400).default(""),
});
export type SystemTrack = z.infer<typeof SystemTrackSchema>;

export const SheetFieldSchema = z.object({
  // Поле с id шкалы хранит её текущее значение, поле <id>_max — личный максимум.
  id: Key,
  label: z.string().min(1).max(80),
  type: z.enum(["number", "text", "longtext", "checkbox", "select"]),
  options: z.array(z.string().min(1).max(80)).max(40).optional(),
});
export const SheetSectionSchema = z.object({
  title: z.string().min(1).max(80),
  fields: z.array(SheetFieldSchema).min(1).max(60),
});
export type SheetSection = z.infer<typeof SheetSectionSchema>;

const unique = (ids: string[]) => new Set(ids).size === ids.length;

export const LexiconEntrySchema = z.object({
  term: z.string().trim().min(1).max(120),
  words: z.array(z.string().trim().min(1).max(80)).min(1).max(40),
});

export const GameSystemFields = z.object({
  meta: z.object({
    name: z.string().trim().min(1).max(120),
    edition: z.string().max(120).default(""),
    language: z.string().min(2).max(10).default("ru"),
    license: z.string().max(200).default(""),
    // Обязательная строка авторства: показывается рядом с правилами.
    attribution: z.string().max(2_000).default(""),
  }),
  core: z.string().max(MAX_SYSTEM_CORE),
  checks: z.array(SystemCheckSchema).max(40).default([]),
  tracks: z.array(SystemTrackSchema).max(20).default([]),
  sheets: z.object({
    pc: z.array(SheetSectionSchema).max(20).default([]),
    npc: z.array(SheetSectionSchema).max(20).default([]),
  }).default({}),
  turnOrder: z.object({
    // initiative — по числу, sides — сторонами, free — свободный порядок.
    kind: z.enum(["initiative", "sides", "free"]),
    description: z.string().max(400).default(""),
  }),
  // Образцы ответов ИИ в терминах системы.
  examples: z.array(z.object({ situation: z.string().min(1).max(600), answer: z.string().min(1).max(1_500) })).max(10).default([]),
  lexicon: z.array(LexiconEntrySchema).max(300).default([]),
});

export const GameSystemSchema = GameSystemFields.superRefine((system, ctx) => {
  const issue = (message: string, path: (string | number)[]) => ctx.addIssue({ code: z.ZodIssueCode.custom, message, path });
  if (!unique(system.checks.map((c) => c.id))) issue("Повторяются id проверок", ["checks"]);
  if (!unique(system.tracks.map((t) => t.id))) issue("Повторяются id шкал", ["tracks"]);
  for (const kind of ["pc", "npc"] as const) {
    if (!unique(system.sheets[kind].flatMap((s) => s.fields.map((f) => f.id)))) issue("Повторяются id полей листа", ["sheets", kind]);
  }
  system.checks.forEach((check, i) => {
    const outcomes = new Set(check.outcomes.map((o) => o.id));
    if (outcomes.size !== check.outcomes.length) issue("Повторяются id исходов", ["checks", i, "outcomes"]);
    if (check.kind === "bands" && check.bands.some((b) => !outcomes.has(b.outcome))) issue("Диапазон ссылается на неизвестный исход", ["checks", i, "bands"]);
  });
});
export type GameSystem = z.infer<typeof GameSystemSchema>;
export type SystemDraft = {
  definition: GameSystem;
  warnings: string[];
  sources: Pick<SystemRule, "bookTitle" | "path" | "page">[];
};

// Запись в списке систем: без правил и полного описания.
export const GameSystemSummarySchema = z.object({
  id: z.string(),
  // Ключ встроенной системы («dnd5e»); у своей системы — null.
  key: z.string().nullable(),
  name: z.string(),
  edition: z.string(),
  builtin: z.boolean(),
  // draft — мастер ещё не подтвердил импорт, использовать в кампании нельзя.
  status: z.enum(["draft", "ready"]),
  ruleCount: z.number().int(),
  updatedAt: z.string(),
});
export type GameSystemSummary = z.infer<typeof GameSystemSummarySchema>;

// Раздел правил. path — заголовки от главы до раздела: ["Бой", "Захват"].
export const SystemRuleSchema = z.object({
  id: z.string(),
  systemId: z.string(),
  bookId: z.string().nullable(),
  bookTitle: z.string().nullable(),
  path: z.array(z.string()).min(1),
  // Страница источника, если она известна.
  page: z.number().int().nullable(),
  text: z.string(),
});
export type SystemRule = z.infer<typeof SystemRuleSchema>;

export type RuleHeading = Omit<SystemRule, "text"> & { suggestedExclude?: boolean };
export type RuleHit = RuleHeading & { snippet: string };
export type SystemBook = {
  id: string;
  systemId: string;
  title: string;
  fileName: string;
  format: "pdf" | "md" | "txt";
  pageCount: number | null;
  status: "draft" | "ready";
  createdAt: string;
  ruleCount: number;
};
export const SystemTemplateSchema = z.enum(["empty", "d20", "bands", "pool", "under", "best"]);
export type SystemTemplate = z.infer<typeof SystemTemplateSchema>;

const ruleId = z.string().min(1).max(100);
export const BookReviewSchema = z.object({
  revision: z.number().int().nonnegative(),
  title: z.string().trim().min(1).max(300),
  excluded: z.array(ruleId),
  opened: ruleId.nullable(),
  chapter: ruleId.nullable().optional(),
  edit: z.object({
    id: ruleId,
    heading: z.string().trim().min(1).max(500),
    level: z.number().int().min(1).max(100),
    page: z.number().int().positive().safe().nullable(),
    text: z.string().min(1).max(2_000_000).refine((text) => !!text.trim()),
    splitAt: z.number().int().positive().optional(),
    merge: z.boolean().optional(),
  }).strict().optional(),
  reset: z.boolean().optional(),
}).strict();
export type BookReview = z.infer<typeof BookReviewSchema>;
export type BookDetails = SystemBook & {
  toc: RuleHeading[];
  review?: Pick<BookReview, "revision" | "excluded" | "opened" | "chapter">;
};
export type GameSystemDetails = { id: string; builtin: boolean; definition: GameSystem; toc: RuleHeading[]; books: SystemBook[] };
