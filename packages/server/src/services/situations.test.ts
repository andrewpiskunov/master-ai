import { describe, expect, it } from "vitest";
import { LiveSceneSchema, tableCues, tableScene, type LiveScene } from "@master-ai/shared";
import { readSituation } from "./situations.js";
import { examples } from "./situation-examples.js";

describe("Подбор ситуации по текущей речи", () => {
  it("каждое описание в каталоге имеет хотя бы один достижимый пример", () => {
    for (const [key, lines] of Object.entries(examples)) {
      const combat = tableCues.find((entry) => entry.key === key)?.scene === "combat";
      expect(lines.some((line) => readSituation(line, "", { combat }).details?.focus === key), key).toBe(true);
    }
  });

  it("отличает результаты бросков от слов о семье и не перескакивает на воссоединение", () => {
    for (const value of ["семь", "десять", "двадцать", "7", "12", "20"]) {
      expect(readSituation("Выпало " + value), value).toEqual({});
      expect(readSituation("У меня " + value), value).toEqual({});
    }
    expect(readSituation("Наконец семья снова вместе").details?.focus).toBe("reunion");
  });

  it("ведёт одну сцену от приёма до схватки без преждевременной инициативы", () => {
    let scene = LiveSceneSchema.parse({});
    function hear(text: string) {
      const { cue, details } = readSituation(text, "", {}, scene);
      scene = LiveSceneSchema.parse({ ...(cue ? tableScene(cue) : scene), details });
      return { key: cue?.key, moment: cue?.moment, ...details };
    }
    expect(hear("Вы входите в тронный зал королевского дворца")).toMatchObject({ key: "palace", place: "Дворец" });
    expect(hear("Король принимает вас на аудиенции")).toMatchObject({ key: "audience", place: "Дворец" });
    expect(hear("Канцлер обвиняет вас в государственной измене")).toMatchObject({
      key: "accusation", place: "Дворец", danger: 2, mood: "tense",
    });
    expect(hear("За окнами барабанит дождь")).toMatchObject({
      key: undefined, weather: "rain", activity: "accusation", place: "Дворец", danger: 2,
    });
    expect(hear("Стражники окружают вас и обнажают мечи")).toMatchObject({
      key: "surround", place: "Дворец", danger: 4, moment: "scene_change",
    });
    expect(hear("Советник отдаёт приказ атаковать")).toMatchObject({
      key: "combat", moment: "combat_start", place: "Дворец", weather: "rain",
    });
    expect(hear("У меня критическое попадание")).toMatchObject({ key: undefined, focus: "critical", activity: "combat" });
    expect(hear("Среди наших героев никто не выжил")).toMatchObject({ key: "loss", moment: "combat_end" });
    expect(hear("Мы добрались до рыбацкой деревни")).toMatchObject({ key: "village", place: "Деревня", danger: 0 });
  });

  it.each([
    ["Гоблины нападают", "combat"],
    ["Древний дракон бросается на отряд", "boss"],
    ["Громадный дракон расправляет крылья над башней", "boss_arrival"],
    ["Из засады на вас напали разбойники", "ambush"],
    ["Мы входим в заброшенную библиотеку", "library"],
    ["Над морем бушует шторм", "storm"],
    ["К нам приближается звездолёт с орбиты", "space"],
    ["Начинаем расследовать убийство барона", "investigation"],
    ["На ветру кружатся хлопья снега", "snow"],
    ["Наш звездолёт покидает орбиту", "space"],
    ["Чиновник шантажирует графа", "blackmail"],
    ["Принц надевает на голову корону", "coronation"],
    ["Горожане встречают новобрачных аплодисментами", "wedding"],
    ["Слуга требует выкуп за молчание", "blackmail"],
    ["По подоконнику застучали капли", "rain"],
    ["На дворе ливень", "rain"],
    ["Мы оказались посреди бескрайних песков", "desert"],
    ["Огромные волны захлёстывают палубу корабля", "storm"],
    ["В стене отворился потайной ход", "secret_door"],
    ["Под ногами щёлкнула нажимная плита", "trap"],
    ["На месте преступления сыщик изучает следы", "investigation"],
    ["Мы крадемся к сейфу, чтобы похитить драгоценности", "heist"],
    ["Восставший из мёртвых воин снова дышит", "resurrection"],
    ["Крейсер вышел на орбиту планеты", "space"],
    ["Витрины в свете неоновых вывесок мегаполиса", "neon"],
    ["Договорились и ударили по рукам", "deal"],
    ["Снаружи хлынул ливень", "rain"],
    ["Впереди открывается залитая солнцем долина", "valley"],
    ["На постаменте вы находите древний артефакт", "item"],
    ["Наша повозка увязла в трясине", "swamp"],
    ["Все оплакивают погибшего короля", "grief"],
    ["Покидаем таверну и поднимаемся к воротам старинной крепости", "castle"],
    ["Вокруг сияют неоновые огни", "neon"],
    ["В городе начинается фестиваль урожая", "festival"],
    ["Ночь сменяется рассветом", "dawn"],
    ["Посреди зала открывается портал", "portal"],
    ["Герои пришли на местный рынок", "market"],
    ["Кто-то открыл потайную дверь", "secret_door"],
    ["Три стражника внезапно окружают отряд", "surround"],
    ["Началась погоня", "chase"],
    ["За вами погоня!", "chase"],
    ["Всадники догоняют беглеца", "pursuit"],
  ])("узнаёт «%s»", (text, key) => {
    const { cue, details } = readSituation(text);
    expect(cue?.key ?? details?.focus).toBe(key);
  });

  it.each([
    "Дракон спит", "Если дракон нападёт, то я убегаю", "Стражник не обнажил меч",
    "А что если нас окружат?", "В следующей сессии будет коронация", "Выходим из дворца",
    "Мы ещё обсуждаем штурм", "Вспоминаю прошлую свадьбу", "Гоблины могут напасть",
    "Напомни, что сказал король", "Кто читает правила?", "Хочу включить музыку для погони",
    "Я покупаю книгу о магии", "Включи трек для свадьбы", "Сгенерируй картинку дракона",
    "Кидаю кубик, у меня пятнадцать", "Я налью себе чаю", "Надо отдохнуть",
    "Мы зашли туда, где медный флюгер", "Он пал", "Мы все в порядке",
    "Все гоблины погибли", "Я просто посмотрел на него", "Расскажи о ритуале",
    "Покажите на карте библиотеку", "Желаю вам удачной охоты", "Этого босса мы уже победили год назад",
    "Вижу на карте лес", "На картине свадьба", "А где находится болото", "Стражник отдал приказ о прекращении боя",
    "Запиши в журнал что мы собираемся в храм", "Смотрю на свой плащ", "Какая у нас инициатива",
    "Поставь музыку когда начнётся бой", "Сколько денег стоит замок", "Герои вошли в комнату",
    "Я осматриваю его плащ", "Я смотрю в окно", "Я смотрю под ноги", "Мира падает со стула",
    "Я открываю дверь", "Я осматриваю дверь со всех сторон", "Я возвращаюсь на место", "Перед вами появляется торговец",
    "Я накинул плащ на себя", "Я смотрю на сундук", "Я помню, как мы вошли в замок", "Он знает про проклятие",
    "Отдай монету", "Над ним кружат чёрные птицы и горит одно окно", "Всё идёт по плану", "Уровень здоровья падает", "На ней золотая корона",
    "Вы пришли на местный рынок?", "Это его старый друг", "Стражник просто держит меч",
    "У меня выпало пятнадцать", "У подруги выпало 11", "За столом молчание", "Я потерял карандаш",
    "У нас дома за окном дождь, пока мы играем", "Мы дома играем, за окном идёт снег",
    "Открывает книгу о драконьих яйцах", "Листаю альбом с рисунками дворца",
    "Герои окружили врага", "Враги окружены", "Враг ранен, но ещё жив",
    "Дождя нет", "Микрофон шипит", "Вчера разразилась ужасная гроза",
  ])("пропускает «%s»", (text) => {
    expect(readSituation(text)).toEqual({});
  });

  it("одновременно отличает действие, место и время", () => {
    const move = readSituation("На рассвете мы приехали в деревушку.");
    expect(move.cue?.key).toBe("village");
    expect(move.details).toMatchObject({ time: "dawn", site: "village" });
    expect(readSituation("На рассвете в лесу на нас напали разбойники.").details).toMatchObject({
      activity: "combat", site: "forest", time: "dawn",
    });
    const court = readSituation("Вы вошли во дворец. Король обвиняет вас в измене.");
    expect(court.details).toMatchObject({ activity: "accusation", site: "palace" });
    const fight = readSituation("В библиотеке вас атакует дракон.");
    expect(fight.details).toMatchObject({ activity: "boss", site: "library" });
    expect(readSituation("На улице пошёл снег. В прошлой сессии все умерли.").details?.weather).toBe("snow");
  });

  it("учитывает незаконченные фразы и отсекает прошлый контекст", () => {
    expect(readSituation("измене", "Он обвиняет нас в государственной").cue?.key).toBe("accusation");
    expect(readSituation("нападут стражники", "а если")).toEqual({});
    expect(readSituation("я поправил плащ", "мы во дворце.")).toEqual({});
  });

  it("оставляет обстановку на время разговора, снимает завершившуюся непогоду и очищает фон при переходе", () => {
    const scene = LiveSceneSchema.parse({ scene: "dialogue", moods: ["tense"],
      details: { site: "palace", place: "Дворец", time: "night", weather: "rain", activity: "accusation",
        focus: "rain", danger: 2, important: false } });
    const stop = readSituation("Дождь прекратился.", "", {}, scene);
    expect(stop.cue).toBeUndefined();
    expect(stop.details).toMatchObject({ place: "Дворец", time: "night", activity: "accusation" });
    expect(stop.details?.weather).toBeUndefined();
    const next = readSituation("Корабль вышел на орбиту планеты.", "", {}, scene);
    expect(next.details?.site).toBe("space");
    expect(next.details?.weather).toBeUndefined();
    expect(next.details?.time).toBeUndefined();
    expect(readSituation("На улице по-прежнему идёт дождь.", "", {}, scene).cue).toBeUndefined();
  });

  it("оставляет старые и условные сюжеты в прошлом, даже если факты и вопросы помещаются в одной записи", () => {
    expect(readSituation("Кто это? Стражники окружают нас!").cue?.key).toBe("surround");
    expect(readSituation("На картине свадьба. Мы входим в библиотеку.").cue?.key).toBe("library");
    expect(readSituation("Напомни, как мы все погибли")).toEqual({});
    expect(readSituation("Я хочу нарисовать как все герои погибли")).toEqual({});
    expect(readSituation("Обсуждаем подготовку к бою. На улице начинается сильная гроза.").details?.weather).toBe("storm");
    expect(readSituation("Предлагаю вам атаковать")).toEqual({});
    expect(readSituation("У входа в храм мы обсуждаем план. Сейчас мы уже в лесу.").details?.site).toBe("forest");
  });

  it("во время боя поддерживает атмосферу, различает появление босса и запрет на бой", () => {
    const scene: LiveScene = tableScene(tableCues.find((c) => c.key === "combat")!);
    expect(readSituation("Начался ливень", "", { combat: true }, scene).cue).toBeUndefined();
    expect(readSituation("Я допрашиваю стражника", "", { combat: true }, scene).cue).toBeUndefined();
    expect(readSituation("В бой вступает дракон", "", { combat: true }, scene).cue?.key).toBe("boss");
    expect(readSituation("Король запрещает атаковать").cue).toBeUndefined();
  });
});
