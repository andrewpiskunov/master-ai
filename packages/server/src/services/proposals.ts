import { randomUUID } from "node:crypto";
import { and, eq } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import { docToMarkdown, ProposalTargetSchema, type CardReview, type Document, type DraftProposal, type Proposal, type ProposalStatus } from "@master-ai/shared";
import { documents, proposals } from "../db/schema.js";
import type { DocumentService } from "./documents.js";

// Инлайн-разметка (**жирный**, *курсив*) → текстовые узлы ProseMirror.
function inlineNodes(text: string): Array<Record<string, unknown>> {
  const out: Array<Record<string, unknown>> = [];
  const re = /\*\*([^*]+)\*\*|\*([^*]+)\*/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out.push({ type: "text", text: text.slice(last, m.index) });
    if (m[1] !== undefined) out.push({ type: "text", text: m[1], marks: [{ type: "bold" }] });
    else out.push({ type: "text", text: m[2], marks: [{ type: "italic" }] });
    last = re.lastIndex;
  }
  if (last < text.length) out.push({ type: "text", text: text.slice(last) });
  return out.length ? out : [{ type: "text", text }];
}

// Markdown-текст → JSON-документ ProseMirror (заголовки, списки, жирный/курсив, абзацы).
// Соответствует схеме StarterKit того же редактора, поэтому шаблоны рендерятся как структура.
export function textToDoc(md: string): unknown {
  const lines = md.replace(/\r\n/g, "\n").split("\n");
  const content: Array<Record<string, unknown>> = [];
  for (let i = 0; i < lines.length; ) {
    const t = lines[i].trim();
    if (t === "") { i++; continue; }
    if (t.startsWith("### ")) { content.push({ type: "heading", attrs: { level: 3 }, content: inlineNodes(t.slice(4)) }); i++; continue; }
    if (t.startsWith("## ")) { content.push({ type: "heading", attrs: { level: 2 }, content: inlineNodes(t.slice(3)) }); i++; continue; }
    if (t.startsWith("# ")) { content.push({ type: "heading", attrs: { level: 2 }, content: inlineNodes(t.slice(2)) }); i++; continue; }
    if (/^[-*]\s+/.test(t)) {
      const items: Array<Record<string, unknown>> = [];
      for (; i < lines.length && /^[-*]\s+/.test(lines[i].trim()); i++) {
        items.push({ type: "listItem", content: [{ type: "paragraph", content: inlineNodes(lines[i].trim().replace(/^[-*]\s+/, "")) }] });
      }
      content.push({ type: "bulletList", content: items });
      continue;
    }
    if (/^\d+\.\s+/.test(t)) {
      const items: Array<Record<string, unknown>> = [];
      for (; i < lines.length && /^\d+\.\s+/.test(lines[i].trim()); i++) {
        items.push({ type: "listItem", content: [{ type: "paragraph", content: inlineNodes(lines[i].trim().replace(/^\d+\.\s+/, "")) }] });
      }
      content.push({ type: "orderedList", content: items });
      continue;
    }
    content.push({ type: "paragraph", content: inlineNodes(t) });
    i++;
  }
  return { type: "doc", content: content.length ? content : [{ type: "paragraph" }] };
}

interface ProposalRow {
  id: string; campaignId: string; conversationId: string; type: string;
  title: string; content: string; fields: string; action: string; status: string; createdAt: string;
}

function toProposal(r: ProposalRow): Proposal {
  const fields = JSON.parse(r.fields);
  const target = r.action === "update" && ProposalTargetSchema.safeParse(fields?.proposalTarget);
  if (target && target.success) delete fields.proposalTarget;
  return {
    ...r, fields, action: (r.action as Proposal["action"]) ?? "create", status: r.status as ProposalStatus,
    ...(target && target.success && { target: target.data }),
  };
}

export class ProposalConflict extends Error {}

type Snapshot = Pick<Document, "id" | "campaignId" | "type" | "title" | "updatedAt">;

function reviewKey(review: CardReview) {
  const changes = review.changes.map(({ before, after, events }) =>
    JSON.stringify([before, after, events.map((e) => [e.id, e.title]).sort()]));
  return JSON.stringify([review.sessionId, changes.sort()]);
}

type TextNode = { type: string; text?: string; content?: TextNode[] };

// Меняет фразу прямо в дереве: так сохраняются ссылки, списки и разметка мастера.
// Фраза может пересекать границу разметки («**Долг**: 50»), поэтому ищем её в тексте всего абзаца.
export function applyChange(root: TextNode, { before, after }: { before: string; after: string }): boolean {
  if (!before) {
    (root.content ??= []).push({ type: "paragraph", content: [{ type: "text", text: after }] });
    return true;
  }
  const found: { block: TextNode; at: number }[] = [];
  function visit(block: TextNode) {
    const text = (block.content ?? []).map((n) => n.text ?? "").join("");
    for (let at = text.indexOf(before); at >= 0; at = text.indexOf(before, at + 1)) found.push({ block, at });
    block.content?.forEach(visit);
  }
  visit(root);
  if (found.length !== 1) return false;

  // Совпадающие края не трогаем, иначе значение унаследует разметку подписи.
  const size = Math.min(before.length, after.length);
  let head = 0;
  while (head < size && before[head] === after[head]) head++;
  let tail = 0;
  while (tail < size - head && before.at(-1 - tail) === after.at(-1 - tail)) tail++;
  const { block, at } = found[0];
  const start = at + head;
  const end = at + before.length - tail;
  let insert = after.slice(head, after.length - tail);
  let pos = 0;
  for (const node of block.content!) {
    if (node.text === undefined) continue;
    const { text } = node;
    const from = Math.max(start - pos, 0);
    const to = Math.min(end - pos, text.length);
    if (start < end ? from < to : insert && from <= text.length) {
      node.text = text.slice(0, from) + insert + text.slice(to);
      insert = "";
    }
    pos += text.length;
  }
  block.content = block.content!.filter((n) => n.text !== "");
  return true;
}

export function cardContent(doc: Document): TextNode {
  const root = structuredClone(doc.contentJson ?? { type: "doc", content: [] }) as TextNode;
  if (root.type !== "doc" || !Array.isArray(root.content)) throw new ProposalConflict("Проверьте содержимое карточки.");
  return root;
}

function reviewContent(doc: Document, review: CardReview) {
  const root = cardContent(doc);
  if (!review.changes.every((change) => applyChange(root, change))) {
    throw new ProposalConflict(`В «${doc.title}» не удалось однозначно найти фразу. Уточните событие и повторите разбор.`);
  }
  return root;
}

export class ProposalService {
  constructor(private db: BetterSQLite3Database) {}

  create(input: { campaignId: string; conversationId: string; draft: DraftProposal; snapshot?: Snapshot[]; review?: CardReview }): Proposal {
    const { campaignId, draft, review } = input;
    let fields = draft.fields ?? {};
    let { type } = draft;
    if (draft.action === "update") {
      const snapshot = input.snapshot ?? this.db.select().from(documents).where(eq(documents.campaignId, campaignId)).all();
      let matches = snapshot.filter((d) => d.campaignId === campaignId
        && d.title.toLowerCase() === draft.title.toLowerCase() && (!draft.documentId || draft.documentId === d.id));
      // Модель путает тип чаще, чем название. Он нужен, только чтобы различить одноимённые карточки.
      if (matches.length > 1) matches = matches.filter((d) => d.type === draft.type);
      if (matches.length !== 1) throw new ProposalConflict(`Уточните, какую карточку «${draft.title}» нужно изменить.`);
      type = matches[0].type;
      // У update поля не переносятся в документ. Привязку формирует только сервер по снимку до запроса.
      fields = { proposalTarget: ProposalTargetSchema.parse({ documentId: matches[0].id, updatedAt: matches[0].updatedAt, review }) };
    }
    const row: ProposalRow = {
      id: randomUUID(),
      campaignId: input.campaignId,
      conversationId: input.conversationId,
      type,
      title: input.draft.title,
      content: input.draft.content,
      fields: JSON.stringify(fields),
      action: input.draft.action ?? "create",
      status: "pending",
      createdAt: new Date().toISOString(),
    };
    this.db.insert(proposals).values(row).run();
    return toProposal(row);
  }

  createReviews(campaignId: string, conversationId: string, items: { doc: Document; review: CardReview }[]) {
    return this.db.transaction(() => {
      const previous = this.db.select().from(proposals)
        .where(and(eq(proposals.campaignId, campaignId), eq(proposals.action, "update"))).all().map(toProposal);
      const result: Proposal[] = [];
      for (const { doc, review } of items) {
        const key = reviewKey(review);
        const same = previous.find((p) => p.target?.documentId === doc.id && p.target.review
          && (p.target.updatedAt === doc.updatedAt || p.status === "approved")
          && reviewKey(p.target.review) === key);
        if (same) {
          if (same.status === "pending") result.push(same);
          continue;
        }
        const content = docToMarkdown(reviewContent(doc, review));
        result.push(this.create({
          campaignId, conversationId, snapshot: [doc], review,
          draft: { action: "update", documentId: doc.id, type: doc.type, title: doc.title, content },
        }));
      }
      return result;
    });
  }

  listByCampaign(campaignId: string, status?: ProposalStatus): Proposal[] {
    const where = status
      ? and(eq(proposals.campaignId, campaignId), eq(proposals.status, status))
      : eq(proposals.campaignId, campaignId);
    return (this.db.select().from(proposals).where(where).all() as ProposalRow[]).map(toProposal);
  }

  get(id: string): Proposal | undefined {
    const r = this.db.select().from(proposals).where(eq(proposals.id, id)).get() as ProposalRow | undefined;
    return r ? toProposal(r) : undefined;
  }

  approve(id: string, documents: DocumentService): Document | undefined {
    return this.db.transaction(() => {
      const p = this.get(id);
      if (!p || p.status !== "pending") return undefined;
      let doc: Document | undefined;
      if (p.action === "update") {
        if (!p.target) throw new ProposalConflict("У предложения нет версии карточки. Запросите правку заново.");
        const { documentId, updatedAt, review } = p.target;
        const existing = documents.get(documentId);
        if (!existing || existing.campaignId !== p.campaignId || existing.type !== p.type || existing.updatedAt !== updatedAt) {
          throw new ProposalConflict(`Карточка «${p.title}» изменилась или удалена. Отклоните предложение и запросите правку заново.`);
        }
        const contentJson = review ? reviewContent(existing, review) : textToDoc(p.content);
        doc = documents.update(documentId, { contentJson }, updatedAt);
      } else {
        const existing = documents.listByCampaign(p.campaignId)
          .find((d) => d.title.toLowerCase() === p.title.toLowerCase() && d.type === p.type);
        doc = existing ?? documents.create({
          campaignId: p.campaignId, type: p.type, title: p.title, contentJson: textToDoc(p.content), fields: p.fields,
        });
      }
      if (!doc) throw new ProposalConflict("Карточка не найдена. Обновите список документов.");
      this.db.update(proposals).set({ status: "approved" }).where(eq(proposals.id, id)).run();
      return doc;
    });
  }

  reject(id: string): Proposal | undefined {
    const p = this.get(id);
    if (!p || p.status !== "pending") return undefined;
    this.db.update(proposals).set({ status: "rejected" }).where(eq(proposals.id, id)).run();
    return this.get(id);
  }
}
