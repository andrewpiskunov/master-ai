import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { getDocument, type PDFDocumentProxy } from "pdfjs-dist/legacy/build/pdf.mjs";
import { parseLayout } from "./book-layout.js";
import type { BookPage, Bookmark } from "./book-lines.js";

const pdfDir = dirname(createRequire(import.meta.url).resolve("pdfjs-dist/package.json"));

async function bookmarks(doc: PDFDocumentProxy): Promise<Bookmark[]> {
  const result: Bookmark[] = [];
  const outline = await doc.getOutline().catch(() => null);
  async function visit(entries: NonNullable<typeof outline>, level: number) {
    for (const entry of entries) {
      try {
        const dest = typeof entry.dest === "string" ? await doc.getDestination(entry.dest) : entry.dest;
        if (dest) {
          const index = typeof dest[0] === "number" ? dest[0] : await doc.getPageIndex(dest[0]);
          const top = dest[1]?.name === "XYZ" ? dest[3] : dest[2];
          result.push({ level, title: entry.title, page: index + 1, top: typeof top === "number" ? top : null });
        }
      } catch {
        // Битая ссылка в закладке не мешает прочитать страницы.
      }
      if (entry.items?.length) await visit(entry.items, level + 1);
    }
  }
  if (outline) await visit(outline, 1);
  return result;
}

export async function extractPdf(data: Uint8Array, title: string) {
  const options = {
    data, verbosity: 0, isEvalSupported: false, useWorkerFetch: false, disableFontFace: true,
    cMapUrl: join(pdfDir, "cmaps") + "/", cMapPacked: true,
    standardFontDataUrl: join(pdfDir, "standard_fonts") + "/",
  };
  const task = getDocument(options);
  try {
    const doc = await task.promise;
    const outline = await bookmarks(doc);
    const pages: BookPage[] = [];
    let sparse = 0;
    for (let page = 1; page <= doc.numPages; page++) {
      const current = await doc.getPage(page);
      const viewport = current.getViewport({ scale: 1 });
      const { items } = await current.getTextContent();
      const result: BookPage = { page, width: viewport.width, height: viewport.height, items: [] };
      let letters = 0;
      for (const item of items) {
        if (!("str" in item) || !item.str.trim()) continue;
        const [a, b, c, d, left, bottom] = item.transform;
        const [x, y] = viewport.convertToViewportPoint(left, bottom);
        letters += item.str.replace(/[^\p{L}\d]/gu, "").length;
        result.items.push({
          str: item.str, x, y: viewport.height - y, size: Math.hypot(c, d), font: item.fontName,
          width: item.width, angle: Math.atan2(b, a) - viewport.rotation * Math.PI / 180,
        });
      }
      pages.push(result);
      if (letters < 12) sparse++;
      current.cleanup();
    }
    if (sparse > pages.length / 2) throw Object.assign(new Error(), { name: "ScanError" });
    return { sections: parseLayout(pages, outline, title), pageCount: pages.length };
  } finally {
    await task.destroy();
  }
}
