import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  AudioMoodSchema, AudioSceneSchema, LiveMomentSchema, readTableActions,
  type LiveEvent, type LiveHint, type LiveScene, type LiveSettings, type SystemCheck, type SystemRule, type Utterance,
} from "@master-ai/shared";
import { ruleTokens } from "./russian-stemmer.js";

const short = (limit: number) => z.string().trim().min(1).transform((text) => text.replace(/\s+/g, " ").slice(0, limit));
const number = z.number().int().positive();
const items = z.array(z.unknown()).catch([]);
const answer = z.object({
  summary: short(600).optional().catch(undefined),
  scene: AudioSceneSchema.nullish().catch(undefined),
  moods: items,
  energy: z.number().int().min(1).max(5).nullable().catch(null),
  confidence: z.number().min(0).max(1).optional().catch(undefined),
  moment: LiveMomentSchema.nullable().catch(null),
  present: z.array(z.unknown()).optional().catch(undefined),
  utterances: items, events: items, hints: items, actions: items,
});
const classification = z.object({ n: number, relevant: z.boolean(), speaker: short(120).nullable().catch(null) });
const event = z.object({ n: number, title: short(200), important: z.boolean().catch(false) });
const hint = z.object({
  n: number.optional().catch(undefined),
  // Быстрые модели нередко пропускают заголовок. Из-за него полезную подсказку не теряем.
  title: short(160).optional().catch(undefined), check: short(300).optional(), checkId: z.string().nullable().catch(null),
  outcomes: items, rule: number.nullable().catch(null),
});
const outcome = z.object({ name: short(80), text: short(600) });

function outcomes(raw: unknown[], checks: SystemCheck[]): LiveHint["outcomes"] {
  const values = raw.flatMap((item) => {
    const parsed = outcome.safeParse(item);
    return parsed.success && !/^не\s?применимо/i.test(parsed.data.text) ? [parsed.data] : [];
  });
  if (!checks.length) return values.slice(0, 3);
  // Набор названий должен относиться к одной проверке. Для ходов с тремя
  // диапазонами потеря среднего исхода меняет смысл хода.
  for (const check of checks) {
    const valid = new Map<string, string>();
    for (const { name, text } of values) {
      const match = check.outcomes.find((o) => o.name.toLowerCase() === name.toLowerCase() || o.id === name);
      if (match) valid.set(match.name, text);
    }
    const min = check.kind === "bands" && check.outcomes.length === 3 ? 3 : 2;
    if (valid.size >= min) return [...valid].slice(0, 3).map(([name, text]) => ({ name, text }));
  }
  return [];
}

export function sameEvent(left: string, right: string): boolean {
  const negative = /(?:^|\s)не\s/iu;
  if (negative.test(left) !== negative.test(right)) return false;
  const words = (s: string) => new Set(ruleTokens(s).map(({ stem }) => stem));
  const a = words(left), b = words(right);
  if (!a.size || !b.size) return left.toLowerCase() === right.toLowerCase();
  const common = [...a].filter((word) => b.has(word)).length;
  return common * 2 / (a.size + b.size) >= 0.7;
}

// notes — номера записей журнала: они уже относятся к игре и в классификации не нуждаются.
type Context = { notes?: Set<string>; included: Utterance[]; history?: Utterance[]; rules: SystemRule[]; checks: SystemCheck[]; named: { id: string }[]; force?: boolean };

export function parseLiveResponse(
  text: string, { included, history, rules, checks, named, force, notes }: Context, previous: LiveScene, settings: LiveSettings, createdAt: string,
) {
  const wrapped = /```(?:json)?\s*([\s\S]*?)```/i.exec(text)?.[1] ?? text;
  const raw = wrapped.slice(wrapped.indexOf("{"), wrapped.lastIndexOf("}") + 1);
  const json: unknown = JSON.parse(raw);
  const data = answer.parse(json);
  const changes = new Map<number, Utterance>();
  included.forEach((u, index) => { if (notes?.has(u.id)) changes.set(index + 1, { ...u, relevant: true }); });
  // Для единственной реплики модель иногда пишет номер и отметку прямо в корень ответа.
  for (const item of data.utterances.length ? data.utterances : [json]) {
    const parsed = classification.safeParse(item);
    if (!parsed.success) continue;
    const { n, relevant, speaker } = parsed.data;
    const u = included[n - 1];
    if (!u || u.relevant !== null || changes.has(n)) continue;
    changes.set(n, { ...u, relevant, speaker: u.speakerEdited ? u.speaker : u.speaker ?? (relevant ? speaker : null) });
  }
  const inGame = included.length ? [...changes.values()].some((u) => u.relevant) : !!force;
  const sceneChecked = inGame && (data.scene !== undefined || !!data.summary);
  const moment = inGame ? data.moment : null;
  const moods = data.moods.flatMap((value) => {
    const mood = AudioMoodSchema.safeParse(value);
    return mood.success ? [mood.data] : [];
  });
  const here = data.present && new Set(data.present.filter((n) => number.safeParse(n).success));
  const scene: LiveScene = sceneChecked ? {
    summary: data.summary ?? previous.summary,
    scene: data.scene === undefined ? previous.scene : data.scene,
    moods: [...new Set(moods)].slice(0, 3), energy: data.energy, confidence: data.confidence,
    documents: here ? named.filter((_, i) => here.has(i + 1)).map((d) => d.id).slice(0, 20) : previous.documents,
  } : previous;
  const events: Omit<LiveEvent, "id">[] = [];
  if (settings.journal) for (const item of data.events) {
    const parsed = event.safeParse(item);
    if (!parsed.success) continue;
    const { n, title, important } = parsed.data;
    const u = changes.get(n);
    if (u?.relevant && !notes?.has(u.id)) events.push({ sessionId: u.sessionId, at: u.startedAt, title, important });
  }
  const hints: LiveHint[] = [];
  const reasons = new Map<string, string>();
  const hintMoment = moment ?? (force && inGame ? "action" : null);
  if (settings.hints && hintMoment) for (const item of data.hints) {
    const parsed = hint.safeParse(item);
    if (!parsed.success) continue;
    const { rule, n } = parsed.data;
    const line = force && !included.length ? history?.at(-1) : changes.get(n ?? (included.length === 1 ? 1 : 0));
    if (line && !line.relevant) continue;
    const source = rule && rules[rule - 1];
    const selected = checks.find((c) => c.id === parsed.data.checkId);
    const check = parsed.data.check ?? selected?.name;
    const results = outcomes(parsed.data.outcomes, selected ? [selected] : checks);
    // Чужие и неполные исходы не показываем, но ответ со ссылкой на правило полезен и без них.
    if (!check || (results.length < 2 && !source)) continue;
    const title = parsed.data.title ?? selected?.name ?? (source || undefined)?.path.at(-1) ?? "Подсказка";
    const id = randomUUID();
    if (line) reasons.set(id, (line.speaker ? line.speaker + ": " : "") + line.text);
    hints.push({
      id, moment: hintMoment, title: title.slice(0, 160), check, checkId: selected?.id ?? null,
      outcomes: results.length < 2 ? [] : results, createdAt,
      ...(line?.characterId && { characterId: line.characterId }),
      rule: source ? { id: source.id, title: [source.bookTitle, source.path.join(" → ")].filter(Boolean).join(": "), page: source.page } : null,
    });
    if (hints.length === 2) break;
  }
  if (!included.length && !sceneChecked && !hints.length) throw new Error("Нет сводки и подсказок");
  const actions = settings.hints && inGame ? readTableActions(data.actions) : [];
  return { scene, sceneChecked, moment, hints, reasons, events, actions, changes: [...changes.values()] };
}
