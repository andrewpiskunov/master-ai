import { useEffect, useRef, useState } from "react";
import { Image, X } from "lucide-react";
import type { ImageAttachment } from "@master-ai/shared";
import { api } from "../../api/client.js";
import { Button, IconButton } from "../../ui/Controls.js";
import { imageError } from "../images/useImageDraft.js";
import { ThumbnailImage } from "../images/ThumbnailImage.js";
import type { Voice } from "./useVoice.js";

export function ImageApproval({ voice }: { voice: Voice }) {
  const { settings } = voice;
  if (!settings) return null;
  return <div className="ui-col scene-approval">
    <label className="ui-line">
      <input type="checkbox" checked={!!settings.autoImages} disabled={voice.saving}
        onChange={(e) => void voice.save({ ...settings, autoImages: e.target.checked })} />
      Автоматически создавать иллюстрации важных сцен
    </label>
    <small>Начиная со следующей сцены, не чаще раза в 5 минут. Генератор получит описание сцены. Возможны расходы.</small>
  </div>;
}

type Frame = { prompt: string; pending?: boolean; busy?: boolean; started?: boolean; image?: ImageAttachment; error?: string };

// Хук остаётся смонтированным, когда мастер временно скрывает панель от игроков.
export function useSceneIllustration(sessionId: string, voice: Voice, hidden: boolean, refresh?: () => void, gallery?: () => void) {
  const [frame, setFrame] = useState<Frame>();
  const last = useRef<{ turn?: string; offer?: string; text?: string; at?: number }>({});
  const draft = useRef<{ id: string; approved: boolean }>();
  const decided = useRef<string>();
  const automaticAtStart = useRef(false);
  const active = useRef(false);
  const request = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>();
  const { turn, offer, settings } = voice;

  function keepDecision() {
    decided.current = turn?.id;
    draft.current = undefined;
  }

  function reset() {
    clearTimeout(timer.current);
    keepDecision();
    active.current = false;
    request.current++;
    setFrame(undefined);
  }
  useEffect(() => () => { clearTimeout(timer.current); request.current++; }, []);

  async function generate(prompt: string, automatic = false) {
    if (active.current || !prompt.trim()) return;
    keepDecision();
    const token = ++request.current;
    active.current = true;
    last.current.at = Date.now();
    setFrame({ prompt, busy: true });
    function fail(error: unknown) {
      if (request.current !== token) return;
      active.current = false;
      setFrame({ prompt, error: imageError(error) });
    }
    async function poll() {
      try {
        const status = await api.imageGenerationStatus(sessionId);
        if (request.current !== token) return;
        if (status.running) {
          timer.current = setTimeout(() => void poll(), 1500);
          return;
        }
        active.current = false;
        if (status.image) {
          setFrame({ prompt, image: status.image });
          refresh?.();
        } else setFrame({ prompt, error: status.error || "Иллюстрация не создана." });
      } catch (error) { fail(error); }
    }
    try {
      const instruction = "Иллюстрация для игроков. Покажи только видимое в этой сцене, без надписей и секретов мастера.\n";
      await api.startImageGeneration(sessionId, instruction + prompt.trim(), { sceneOnly: true, automatic });
      if (request.current !== token) return;
      setFrame({ prompt, busy: true, started: true });
      void poll();
    } catch (error) { fail(error); }
  }

  useEffect(() => {
    const changed = turn && turn.id !== last.current.turn;
    const suggestion = offer && offer.id !== last.current.offer &&
      offer.plan.actions.find((a) => a.kind === "illustrate");
    last.current.turn = turn?.id;
    last.current.offer = offer?.id;
    if (changed) automaticAtStart.current = !!settings?.autoImages;
    if (turn && decided.current === turn.id) return;
    if (changed || suggestion || !turn) draft.current = undefined;
    if ((!turn && !offer || changed) && !active.current && !frame?.image) setFrame(undefined);
    if (hidden || !settings || active.current || (!settings.hints && !settings.autoImages)) return;
    if (changed && turn.spoken && turn.cue.illustrate && !suggestion) {
      draft.current = { id: turn.id, approved: !!settings.autoImages && turn.spoken.source === "gm" };
    }
    // Обычные проверки, начало любого боя и каждое упоминание места не требуют кадра.
    const text = suggestion && suggestion.kind === "illustrate" ? suggestion.text :
      turn && (changed || draft.current?.id === turn.id) && turn.cue.illustrate &&
        turn.text.trim().split(/\s+/).length >= 5 ? turn.text : "";
    if (!text) return;
    const key = text.toLowerCase().replace(/[\s\p{P}]+/gu, " ").trim();
    if (key === last.current.text) return;
    last.current.text = key;
    const prompt = text.slice(0, 1000);
    const approved = settings.autoImages && (!turn || automaticAtStart.current) &&
      Date.now() - (last.current.at ?? -Infinity) >= 300_000;
    if (approved && !draft.current) void generate(prompt, true);
    else setFrame({ prompt, pending: approved && draft.current?.approved });
  }, [turn, offer, settings, hidden]);

  // Музыка реагирует сразу. Для платной генерации дожидаемся конца описания,
  // включая ещё не распознанный хвост. Любая ручная правка снимает автозапуск.
  useEffect(() => {
    if (!frame?.pending) return;
    if (hidden || !settings?.autoImages || voice.phase !== "live") {
      draft.current = undefined;
      setFrame({ prompt: frame.prompt });
      return;
    }
    if (voice.sending || voice.retrying) return;
    const pending = frame;
    function afterPause() {
      if (voice.speaking) timeout = setTimeout(afterPause, 850);
      else void generate(pending.prompt, true);
    }
    let timeout = setTimeout(afterPause, 850);
    return () => clearTimeout(timeout);
  }, [frame, voice.sending, voice.retrying, voice.phase, hidden, settings?.autoImages]);

  if (!frame) return null;
  return <section className="table-actions ui-panel scene-illustration" aria-label="Иллюстрация сцены">
    <div className="ui-between">
      <strong className="ui-line" role="status"><Image size={16} />
        {frame.image ? "Иллюстрация готова" : frame.busy ? "Создаю иллюстрацию…" : "Создать иллюстрацию этой сцены?"}
      </strong>
      {!frame.busy && <IconButton label="Скрыть иллюстрацию" onClick={reset}><X size={15} /></IconButton>}
    </div>
    {frame.image ? <div className="live-row">
      <ThumbnailImage imageId={frame.image.id} alt={frame.image.name} size={128} width={92} />
      {gallery && <Button onClick={gallery}>Открыть в галерее</Button>}
      <small>Сохранено в сессии. Показ игрокам включается отдельно.</small>
    </div> : frame.busy ? <Button disabled={!frame.started} onClick={async () => {
      const current = request.current;
      try {
        await api.stopImageGeneration(sessionId);
        if (current === request.current) reset();
      } catch (error) {
        if (current === request.current) setFrame({ ...frame, error: imageError(error) });
      }
    }}>Остановить генерацию</Button> : <>
      <textarea aria-label="Описание иллюстрации" rows={3} maxLength={9800} value={frame.prompt}
        onChange={(e) => { keepDecision(); setFrame({ prompt: e.target.value }); }} />
      {frame.pending && <small role="status">Создам после паузы. Правка отключит автозапуск для этого кадра.</small>}
      <div className="live-row">
        <Button variant="primary" disabled={!frame.prompt.trim()} onClick={() => void generate(frame.prompt)}>Создать иллюстрацию</Button>
        <Button variant="link" onClick={reset}>Пропустить</Button>
      </div>
    </>}
    {frame.error && <small role="alert">{frame.error}</small>}
    <ImageApproval voice={voice} />
  </section>;
}
