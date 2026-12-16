import type { ZodIssue } from "zod";

const sounds = "a b v g d e yo zh z i y k l m n o p r s t u f kh ts ch sh shch  y  e yu ya".split(" ");
const letters = Object.fromEntries([..."абвгдеёжзийклмнопрстуфхцчшщъыьэюя"].map((char, i) => [char, sounds[i]]));

export function systemKey(name: string, used: Set<string>, length = 60): string {
  const latin = name.toLowerCase().replace(/[а-яё]/g, (c) => letters[c])
    .replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  const base = (/^\d/.test(latin) ? "n_" + latin : latin || "item").slice(0, length);
  let id = base;
  for (let i = 2; used.has(id); i++) {
    const suffix = "_" + i;
    id = base.slice(0, length - suffix.length) + suffix;
  }
  used.add(id);
  return id;
}

const labels: Record<string, string> = {
  meta: "Система", name: "Название", edition: "Редакция", language: "Язык", license: "Лицензия", attribution: "Авторство",
  core: "Выжимка", checks: "Проверки", when: "Когда применять", basis: "От чего зависит", kind: "Вид",
  dice: "Кубы", die: "Грани", successAt: "Порог успеха", outcomes: "Исходы", description: "Описание",
  bands: "Диапазоны", min: "От", max: "Максимум", outcome: "Исход", tracks: "Шкалы", direction: "Направление",
  atLimit: "На границе", sheets: "Поля листа", pc: "Герои", npc: "Остальные персонажи", title: "Заголовок",
  fields: "Поля", label: "Подпись", type: "Тип", options: "Варианты", turnOrder: "Порядок ходов",
  examples: "Примеры", situation: "Ситуация", answer: "Ответ", lexicon: "Словарик", term: "Термин", words: "Фразы",
  id: "Ключ записи",
};

export function systemLocation(path: (string | number)[]): string {
  return path.map((part) => typeof part === "number" ? String(part + 1) : labels[part] ?? part).join(" → ");
}

export function systemIssue(issue: ZodIssue): string {
  const path = systemLocation(issue.path);
  let hint = "Проверьте значение";
  if (issue.code === "too_small") hint = issue.minimum === 1 && issue.type === "string" ? "Заполните поле" : "Минимум " + issue.minimum;
  if (issue.code === "too_big") hint = "Максимум " + issue.maximum + (issue.type === "string" ? " знаков" : "");
  if (issue.code === "invalid_type") hint = issue.expected === "number" || issue.expected === "integer" ? "Введите целое число" : "Заполните поле в нужном формате";
  if (issue.code === "invalid_string" || issue.code === "custom") hint = issue.message.replace(" id ", " ключи ");
  if (issue.code === "invalid_enum_value" || issue.code === "invalid_union_discriminator") hint = "Выберите вариант из списка";
  return (path || "Описание системы") + " — " + hint + ".";
}
