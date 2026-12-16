import { useRef, useState } from "react";
import { Upload } from "lucide-react";
import type { AudioTrack } from "@master-ai/shared";
import { audioApi } from "../../api/audio.js";
import { estimateEnergy, measureLoudness } from "./energy.js";
import { kindNames } from "./track-info.js";

type Job = { id: number; name: string; progress?: number; error?: string; done?: boolean };
type Queued = { file: File; id: number; kind: AudioTrack["kind"] };

export function UploadTracks({ onUpload }: { onUpload: (track: AudioTrack) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [drag, setDrag] = useState(false);
  const [jobs, setJobs] = useState<Job[]>([]);
  const [kind, setKind] = useState<AudioTrack["kind"]>("music");
  const queue = useRef<Queued[]>([]);
  const running = useRef(0);
  const nextId = useRef(0);

  function update(id: number, patch: Partial<Job>) {
    setJobs((list) => list.map((job) => job.id === id ? { ...job, ...patch } : job));
  }

  async function run() {
    running.current++;
    while (queue.current.length) await processFile(queue.current.shift()!);
    running.current--;
  }

  async function processFile({ file, id, kind }: Queued) {
    try {
      if (file.size > 300 * 1024 * 1024) throw new Error("Выберите файл до 300 МБ.");
      update(id, { progress: 0 });
      const loudness = await measureLoudness(file);
      const energy = loudness === null ? null : estimateEnergy(loudness);
      onUpload(await audioApi.upload(file, { kind, energy, loudness }, (progress) => update(id, { progress })));
      update(id, { done: true });
    } catch (e) {
      update(id, { error: e instanceof Error ? e.message : "Не удалось загрузить. Повторите попытку." });
    }
  }

  function add(files: FileList) {
    const items = Array.from(files, (file) => ({ file, id: ++nextId.current, kind }));
    setJobs((list) => [...list.filter((job) => !job.done), ...items.map(({ file, id }) => ({ id, name: file.name }))]);
    queue.current.push(...items);
    while (running.current < 2 && queue.current.length) void run();
  }

  return <>
    <div className={`audio-drop${drag ? " dragging" : ""}`}
      onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
      onDragLeave={() => setDrag(false)}
      onDrop={(e) => { e.preventDefault(); setDrag(false); add(e.dataTransfer.files); }}>
      <input hidden ref={input} type="file" multiple accept="audio/*,.mp3,.m4a,.aac,.ogg,.opus,.flac,.wav"
        aria-label="Звуковые файлы" onChange={(e) => {
          if (e.target.files) add(e.target.files);
          e.target.value = "";
        }} />
      <select aria-label="Вид загружаемых файлов" value={kind} onChange={(e) => setKind(e.target.value as AudioTrack["kind"])}>
        {Object.entries(kindNames).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select>
      <button onClick={() => input.current?.click()}><Upload size={16} /> Добавить треки</button>
      <span>или перетащите файлы сюда<small className="muted">MP3, M4A, AAC, OGG, Opus, FLAC и WAV · до 300 МБ каждый</small></span>
    </div>
    {!!jobs.length && <div className="audio-jobs">
      {jobs.map(({ id, name, done, progress, error }) => <div key={id} className="audio-row">
        <span className="audio-name">{name}</span>
        {error ? <span role="alert">{error}</span> : done ? "Готово" : progress == null ? "В очереди" :
          <><progress aria-label={name} max={100} value={progress} />{progress}%</>}
      </div>)}
      <button className="btn-ghost" onClick={() => setJobs((list) => list.filter((job) => !job.done && !job.error))}>Скрыть завершённые</button>
    </div>}
  </>;
}
