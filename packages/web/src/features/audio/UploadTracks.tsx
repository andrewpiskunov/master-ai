import { useEffect, useRef, useState } from "react";
import { Upload } from "lucide-react";
import type { AudioTrack } from "@master-ai/shared";
import { Button, EmptyState, ErrorMessage, Row, Segments } from "../../ui/Controls.js";
import { Modal } from "../../ui/Modal.js";
import { YouTubeLinks } from "./YouTubeLinks.js";
import { MusicCollections } from "./MusicCollections.js";
import { audioApi } from "../../api/audio.js";
import { estimateEnergy, measureLoudness } from "./energy.js";
import { kindNames } from "./track-info.js";

type Job = { id: number; name: string; progress?: number; error?: string; done?: boolean };
type Queued = { file: File; id: number; kind: AudioTrack["kind"] };

export function UploadTracks({ onUpload, open, onClose, tracks = [] }: {
  tracks?: AudioTrack[];
  open: boolean; onClose: () => void; onUpload: (track: AudioTrack) => void;
}) {
  const [mode, setMode] = useState<"file" | "youtube" | "collection">("file");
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

  useEffect(() => {
    function over(e: DragEvent) {
      if (!e.dataTransfer?.types.includes("Files")) return;
      e.preventDefault();
      setDrag(true);
    }
    function leave(e: DragEvent) {
      if (!e.relatedTarget) setDrag(false);
    }
    function drop(e: DragEvent) {
      setDrag(false);
      if (!e.dataTransfer?.files.length) return;
      e.preventDefault();
      setMode("file");
      add(e.dataTransfer.files);
    }
    window.addEventListener("dragover", over);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragover", over);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  }, [kind, onUpload]);

  const progress = !!jobs.length && <div className="ui-panel audio-jobs">
    {jobs.map(({ id, name, done, progress, error }) => <Row key={id}>
      <span>{name}</span>
      {error ? <ErrorMessage>{error}</ErrorMessage> : done ? "Готово" : progress == null ? "В очереди" :
        <><progress aria-label={name} max={100} value={progress} />{progress}%</>}
    </Row>)}
    <Button variant="link" onClick={() => setJobs((list) => list.filter((job) => !job.done && !job.error))}>Скрыть завершённые</Button>
  </div>;

  return <>
    {drag && <div className="audio-drop">Перетащите файлы сюда · {kindNames[kind]}</div>}
    {!open && progress}
    {open && <Modal title="Добавить трек" className={mode === "collection" ? "collection-modal" : "audio-upload"} onClose={onClose}
      footer={<Button onClick={onClose}>Готово</Button>}>
      <div className="ui-stack">
        <Segments label="Источник" value={mode} onChange={setMode} options={{ file: "С компьютера", youtube: "YouTube", collection: "Подборки" }} />
        {mode === "collection" && <MusicCollections tracks={tracks} onAdd={onUpload} />}
        <div hidden={mode !== "file"}>
          <div className="ui-stack">
            <Segments label="Вид загружаемых файлов" value={kind} onChange={setKind} options={kindNames} />
            <div className="ui-panel">
              <EmptyState icon={<Upload size={24} />} action={<Button onClick={() => input.current?.click()}>Выбрать файлы</Button>}>
                Перетащите аудиофайлы сюда
                <small className="ui-col">MP3, M4A, AAC, OGG, Opus, FLAC и WAV · до 300 МБ каждый</small>
              </EmptyState>
              <input hidden ref={input} type="file" multiple accept="audio/*,.mp3,.m4a,.aac,.ogg,.opus,.flac,.wav"
                aria-label="Звуковые файлы" onChange={(e) => {
                  if (e.target.files) add(e.target.files);
                  e.target.value = "";
                }} />
            </div>
            {progress}
          </div>
        </div>
        <div hidden={mode !== "youtube"}><YouTubeLinks onAdd={onUpload} /></div>
      </div>
    </Modal>}
  </>;
}
