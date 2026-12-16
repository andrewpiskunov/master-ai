import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { BookDetails } from "@master-ai/shared";
import { buildApp } from "../app.js";
import { createDb } from "../db/client.js";
import { FakeProvider } from "../llm/fake.js";
import { GameSystemService } from "./game-systems.js";

let db: ReturnType<typeof createDb>;
let app: ReturnType<typeof buildApp>;
let svc: GameSystemService;
let id: string;
beforeEach(() => {
  db = createDb(":memory:");
  app = buildApp({ db: db.db, llm: new FakeProvider([]) });
  svc = new GameSystemService(db.db);
  id = svc.create({ name: "Переправа", edition: "" }).id;
});
afterEach(async () => {
  await app.close();
  db.sqlite.close();
});

function send(payload: Buffer, name = "книга.txt", type = "application/octet-stream") {
  return app.inject({ method: "POST", url: `/api/systems/${id}/books?name=${encodeURIComponent(name)}`,
    headers: { "content-type": type }, payload });
}

// Однобайтовый шрифт с собственной таблицей соответствия кодам Unicode.
function pdf(mode: "text" | "password" | "scan" = "text") {
  const title = "Туман";
  const text = "В тумане фонарь виден с дальнего берега.";
  const letters = [...new Set(title + text)];
  const hex = (n: number) => n.toString(16).padStart(2, "0");
  const encoded = (s: string) => [...s].map((c) => hex(letters.indexOf(c) + 1)).join("");
  const cmap = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap
/CMapName /Demo def /CMapType 2 def
1 begincodespacerange <01> <FF> endcodespacerange
${letters.length} beginbfchar
${letters.map((c, i) => "<" + hex(i + 1) + "> <" + hex(c.charCodeAt(0)).padStart(4, "0") + ">").join("\n")}
endbfchar endcmap CMapName currentdict /CMap defineresource pop end end`;
  const content = mode === "scan" ? "0 0 400 500 re f" :
    `BT /F 18 Tf 40 700 Td <${encoded(title)}> Tj /F 10 Tf 0 -25 Td <${encoded(text)}> Tj ET`;
  const stream = (s: string) => `<< /Length ${s.length} >>\nstream\n${s}\nendstream`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /ToUnicode 6 0 R >>",
    stream(content), stream(cmap),
  ];
  if (mode === "password") objects.push(`<< /Filter /Standard /V 1 /R 2 /P -4 /O <${"00".repeat(32)}> /U <${"01".repeat(32)}> >>`);
  let file = "%PDF-1.4\n";
  let xref = "xref\n0 " + (objects.length + 1) + "\n0000000000 65535 f \n";
  objects.forEach((value, i) => {
    xref += String(file.length).padStart(10, "0") + " 00000 n \n";
    file += `${i + 1} 0 obj\n${value}\nendobj\n`;
  });
  const encrypt = mode === "password" ? "/Encrypt 7 0 R /ID [<abcd> <abcd>]" : "";
  return Buffer.from(file + xref + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R ${encrypt} >>\nstartxref\n${file.length}\n%%EOF`);
}

it("определяет PDF по содержимому, извлекает кириллицу через ToUnicode и даёт проверить черновик", async () => {
  const res = await send(pdf());
  expect(res.statusCode, res.body).toBe(201);
  const draft: BookDetails = res.json();
  expect(draft).toMatchObject({ format: "pdf", pageCount: 1, title: "книга", status: "draft", toc: [{ page: 1, path: ["Туман"] }] });
  expect(svc.rule(id, draft.toc[0].id)?.text).toBe("В тумане фонарь виден с дальнего берега.");
});

it.each([
  [Buffer.from("%PDF-1.4\nсломан"), /повреждён/],
  [pdf("password"), /паролем/],
  [pdf("scan"), /скан/],
  [Buffer.from("# Заголовок"), /Нет разделов/],
] as const)("объясняет ошибку без записи книги, случай %#", async (payload, message) => {
  const res = await send(payload);
  expect(res.statusCode, res.body).toBe(400);
  expect(res.json().error).toMatch(message);
  expect(svc.get(id)?.books).toEqual([]);
});

it("читает windows-1251 даже при text/plain, а также UTF-8 с BOM", async () => {
  const cp: BookDetails = (await send(Buffer.from([0xca, 0xee, 0xf2]), "Кот.txt", "text/plain")).json();
  expect(svc.rule(id, cp.toc[0].id)?.text).toBe("Кот");
  const utf: BookDetails = (await send(Buffer.from("\uFEFF# Туман\nТекст"), "Замок.md", "text/markdown")).json();
  expect(utf.toc[0].path).toEqual(["Туман"]);
});

it("ограничивает размер текста и проверяет имя", async () => {
  expect((await send(Buffer.alloc(20 * 1024 * 1024 + 1, 65))).statusCode).toBe(413);
  expect((await send(Buffer.from("текст"), " ")).statusCode).toBe(400);
  expect(svc.get(id)?.books).toEqual([]);
});

it("удаляет черновик при разрыве в момент отправки оглавления", async () => {
  app.addHook("onSend", async (_req, reply, payload) => {
    if (reply.statusCode === 201) reply.raw.emit("close");
    return payload;
  });
  await expect(send(Buffer.from("На горизонте виден дым."))).rejects.toThrow(/destroyed/);
  expect(svc.get(id)?.books).toEqual([]);
  expect(db.sqlite.prepare("SELECT count(*) FROM system_rules").pluck().get()).toBe(0);
});

it("пока работает поток, сервер отвечает, вторую загрузку отклоняет, при отключении не оставляет книгу", async () => {
  let close!: () => void;
  let received!: () => void;
  const started = new Promise<void>((resolve) => { received = resolve; });
  app.addHook("preHandler", async (req, reply) => {
    if (req.method === "POST" && !close) {
      close = () => reply.raw.emit("close");
      received();
    }
  });
  const first = send(pdf());
  const pending = first.then((res) => res.statusCode);
  await started;
  expect((await app.inject("/api/systems")).statusCode).toBe(200);
  expect((await send(Buffer.from("Вторая"))).statusCode).toBe(409);
  close();
  await expect(pending).rejects.toThrow(/destroyed/);
  await vi.waitFor(async () => {
    expect((await send(Buffer.from("Новая"))).statusCode).toBe(201);
  });
  expect(svc.get(id)?.books).toHaveLength(1);
  expect(svc.get(id)?.books[0].format).toBe("txt");
});
