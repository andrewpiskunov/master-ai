import { tableCues, tableScene, type TableObservation } from "@master-ai/shared";
import { musicScene } from "../audio/music-scene.js";
import type { Segmenter } from "./capture/segmenter.js";
import { wav } from "./capture/wav.js";

type Hypothesis = { start: number; revision: number; previous?: TableObservation; count: number };
type Prediction = { start: number; result: TableObservation; revert(): void; timeout: ReturnType<typeof setTimeout> };
const confirmations = 3;

// Продолжение может добавить имена. Если распознаватель исправил имя или
// место, у новой карточки может быть совсем другая персональная тема.
function consistent(previous?: TableObservation, next?: TableObservation) {
  return !!previous?.signal && previous.signal === next?.signal &&
    (previous.documents ?? []).every((id) => next.documents?.includes(id));
}

// GigaAM принимает целую запись. Пересматриваем растущий фрагмент, пока
// мастер ещё говорит. Никаких записей, подсказок и очереди у прогноза нет.
export class EarlyMusic {
  private hypothesis?: Hypothesis;
  private prediction?: Prediction;
  private busy = false;
  private cooldown = 0;

  constructor(private read: (body: ArrayBuffer) => Promise<TableObservation>) {}

  listen(segmenter: Segmenter) {
    if (this.busy || this.prediction || performance.now() < this.cooldown) return;
    const packet = segmenter.preview();
    if (!packet) return;
    if (this.hypothesis?.start !== packet.startedAt) {
      this.hypothesis = { start: packet.startedAt, revision: musicScene.revision, count: 0 };
    }
    const current = this.hypothesis;
    if (current.revision !== musicScene.revision) return;
    if (current.count + 1 + packet.remaining < confirmations) return;
    void this.process(current, wav(packet.samples));
  }

  private async process(current: Hypothesis, body: ArrayBuffer) {
    this.busy = true;
    const start = performance.now();
    try {
      const result = await this.read(body);
      if (current !== this.hypothesis || current.revision !== musicScene.revision) return;
      const cue = tableCues.find((entry) => entry.key === result.signal);
      current.count = !cue ? 0 : consistent(current.previous, result) ? current.count + 1 : 1;
      current.previous = result;
      if (!cue || cue.moment === "combat_end" || current.count < confirmations) return;
      const revert = musicScene.preview({ ...tableScene(cue, result.documents), details: result.details }, cue.moment);
      if (!revert) return;
      musicScene.invalidate();
      this.prediction = { start: current.start, result, revert, timeout: setTimeout(() => this.reset(), 3500) };
    } catch {
      current.count = 0;
      this.cooldown = performance.now() + 30_000;
    } finally {
      // Слабому процессору оставляем приоритет распознавания целых фраз.
      if (performance.now() - start > 300) this.cooldown = performance.now() + 30_000;
      this.busy = false;
    }
  }

  // После отправки окончательного фрагмента старые гипотезы уже не нужны.
  submitted() { this.hypothesis = undefined; }

  resolve(start: number, result?: TableObservation) {
    if (this.prediction?.start !== start) return;
    clearTimeout(this.prediction.timeout);
    if (!consistent(this.prediction.result, result)) this.prediction.revert();
    this.prediction = undefined;
  }

  reset() {
    this.submitted();
    if (this.prediction) this.resolve(this.prediction.start);
  }
}
