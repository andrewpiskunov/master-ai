import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "node:test";
import { bytesPerSecond, makeWav, readPcm } from "../packages/server/src/services/speech-wav.ts";
import { compare, splitOnPauses, wordErrorRate } from "./compare-speech.mjs";

const tone = (ms) => Buffer.alloc(ms * bytesPerSecond / 1000, 7);
const silence = (ms) => Buffer.alloc(ms * bytesPerSecond / 1000);
const pcm = Buffer.concat([silence(500), tone(400), silence(200), tone(400), silence(800), tone(300)]);
const variant = { name: "Проба", path: "/speech", model: "test", baseUrl: "http://127.0.0.1" };

test("короткая пауза остаётся внутри фрагмента, длинная разделяет, полная тишина не отправляется", () => {
  const parts = splitOnPauses(pcm);
  assert.deepEqual(parts.map(({ startMs }) => startMs), [340, 2140]);
  assert.equal(parts[0].pcm.length, bytesPerSecond * 1.32);
  assert.equal(parts[1].pcm.length, bytesPerSecond * 0.46);
  assert.deepEqual(splitOnPauses(silence(500)), []);
});

test("длинная речь режется без повторов и потерь", () => {
  const input = tone(61123);
  const parts = splitOnPauses(input);
  assert.deepEqual(parts.map(({ startMs }) => startMs), [0, 30000, 60000]);
  assert.deepEqual(Buffer.concat(parts.map((p) => p.pcm)), input);
});

test("WER считает вставки, удаления и замены, игнорируя регистр, ё и пунктуацию", () => {
  assert.equal(wordErrorRate("Лёд! Лёд!", "лед, лед"), 0);
  assert.equal(wordErrorRate("да нет ещё", "да"), 2 / 3);
  assert.equal(wordErrorRate("да нет", "да и нет"), 0.5);
  assert.equal(wordErrorRate("раз два", "раз три"), 0.5);
  assert.throws(() => wordErrorRate("...", ""));
});

test("проверяет запись и все варианты до первого запроса", async () => {
  await assert.rejects(compare(pcm, [variant]), /WAV/);
  await assert.rejects(compare(makeWav(silence(500)), [variant]), /громкость/);
  await assert.rejects(compare(makeWav(pcm), [variant, { ...variant, apiKey: "bad" }]), /keyEnv/);
  await assert.rejects(compare(makeWav(pcm), [{ ...variant, path: "//other" }]), /вариант/);
  await assert.rejects(compare(makeWav(pcm), [{ ...variant, keyEnv: "SPEECH_TEST_UNSET_981" }]), /переменную/);
});

test("локальная заглушка получает одинаковые WAV, отчёт сопоставляет варианты и не раскрывает ключ", async (t) => {
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const form = await new Response(Buffer.concat(chunks), { headers: req.headers }).formData();
    const file = form.get("file");
    requests.push({
      url: req.url, authorization: req.headers.authorization, model: form.get("model"),
      lang: form.get("language"), prompt: form.get("prompt"), format: form.get("response_format"),
      pcm: readPcm(Buffer.from(await file.arrayBuffer())),
    });
    const first = requests.length % 2 === 1;
    if (form.get("model") === "other") res.end(first ? "Да" : "Нет | <дважды>");
    else {
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ text: first ? "Да" : "Нет" }));
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const keyEnv = "COMPARE_SPEECH_LOCAL_TEST_KEY";
  process.env[keyEnv] = "only-for-local-stub";
  t.after(() => { delete process.env[keyEnv]; });
  const baseUrl = "http://127.0.0.1:" + server.address().port;
  const configs = [{ ...variant, baseUrl }, { ...variant, name: "Второй", model: "other", baseUrl, keyEnv }];
  const report = await compare(makeWav(pcm), configs, "Да нет.");
  assert.equal(requests.length, 4);
  assert.deepEqual(requests[0], {
    url: "/speech", authorization: undefined, model: "test", lang: "ru", prompt: "", format: "json",
    pcm: splitOnPauses(pcm)[0].pcm,
  });
  assert.equal(requests[2].authorization, "Bearer only-for-local-stub");
  assert.deepEqual(requests[1].pcm, requests[3].pcm);
  assert.match(report, /Медиана, мс \| P90, мс \| Время \/ звук \| WER/);
  assert.match(report, /\| Проба .* 0\.0% \|/);
  assert.match(report, /\| Второй .* 50\.0% \|/);
  assert.match(report, /\| Нет \| Нет &#124; &lt;дважды&gt; \|/);
  assert.doesNotMatch(report, /only-for-local-stub/);
  assert.doesNotMatch(await compare(makeWav(pcm), [configs[0]]), /WER/);
});
