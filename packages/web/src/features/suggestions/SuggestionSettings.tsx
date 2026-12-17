import { canAutomate, suggestionGroups, suggestionMode, suggestionStats, withSuggestionMode,
  type LiveSettings, type Suggestion, type SuggestionGroup, type SuggestionMode } from "@master-ai/shared";
import { Segments, Switch } from "../../ui/Controls.js";

const notes: Partial<Record<SuggestionGroup, { ask: string; auto?: string }>> = {
  combat: { ask: "Хиты, состояния и участники. Трекер всегда меняете вы." },
  check: { ask: "Проверка с исходами, когда игрок заявляет действие." },
  card: { ask: "Новые персонажи и места, дополнения к карточкам.", auto: "Новые карточки создаются сразу. Дополнения всё равно ждут вас." },
  idea: { ask: "2–3 хода, если игроки растерялись или ушли от плана." },
  music: { ask: "Плеер предложит музыку новой сцены.", auto: "Музыка сама меняется вслед за сценой." },
  image: { ask: "Описание видно до запуска, генерация начинается по кнопке.",
    auto: "Не чаще раза в 5 минут, начиная со следующей сцены. Генератор получит описание сцены. Возможны расходы." },
  note: { ask: "Факты собираются в одну карточку.", auto: "Факты попадают в журнал сразу." },
};
const modes = { auto: "Сразу", ask: "Предлагать", off: "Не нужно" } as const;

export function SuggestionSettings({ settings, saving, save, items = [] }: {
  settings: LiveSettings; saving: boolean; save(next: LiveSettings): void; items?: Suggestion[];
}) {
  const stats = suggestionStats(items);
  return <div className="ui-col offer-settings" aria-busy={saving}>
    <div className="ui-between">Показывать подсказки<Switch label="Показывать подсказки" checked={settings.hints}
      disabled={saving} onChange={(hints) => save({ ...settings, hints })} /></div>
    {!settings.hints && <small>Помощник молчит. Работает только то, что выполняется сразу.</small>}
    {(Object.keys(suggestionGroups) as SuggestionGroup[]).map((group) => {
      const mode = suggestionMode(settings, group);
      const count = stats.get(group);
      const options = canAutomate(group) ? modes : { ask: modes.ask, off: modes.off };
      const decided = count && count.accepted + count.dismissed;
      return <div key={group} className="offer-mode">
        <div className="ui-between"><span>{suggestionGroups[group]}</span>
          <Segments<SuggestionMode> label={suggestionGroups[group]} options={options as Record<SuggestionMode, string>} value={mode}
            onChange={(next) => { if (!saving && next !== mode) save(withSuggestionMode(settings, group, next)); }} /></div>
        {mode !== "off" && <small>{mode === "auto" ? notes[group]?.auto : notes[group]?.ask}</small>}
        {!!decided && <small>В этой сессии пригодилось {count.accepted} из {decided}.</small>}
      </div>;
    })}
  </div>;
}
