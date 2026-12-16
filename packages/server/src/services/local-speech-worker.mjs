import { createRequire } from "node:module";

// Один запрос за раз гарантирует родительская очередь SpeechSlots.
process.on("disconnect", () => process.exit(0));
let recognizer;
process.on("message", ({ config, pcm }) => {
  if (!recognizer) {
    const { OfflineRecognizer } = createRequire(import.meta.url)("sherpa-onnx-node");
    recognizer = new OfflineRecognizer(config);
  }
  let text = "";
  if (pcm) {
    // Буфер из IPC может начинаться с нечётного смещения.
    const samples = new Float32Array(pcm.length / 2);
    for (let i = 0; i < samples.length; i++) samples[i] = pcm.readInt16LE(i * 2) / 32768;
    const stream = recognizer.createStream();
    stream.acceptWaveform({ sampleRate: 16000, samples });
    recognizer.decode(stream);
    text = recognizer.getResult(stream).text.trim();
  }
  process.send(text);
});
