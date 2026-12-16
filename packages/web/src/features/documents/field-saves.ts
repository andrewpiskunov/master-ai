import type { Document } from "@master-ai/shared";
import { api } from "../../api/client.js";

// PATCH заменяет fields целиком. Запросы одного документа должны доходить в порядке ввода.
const pending = new Map<string, Promise<Document>>();

export function saveFields(id: string, patch: Parameters<typeof api.updateDocument>[1], keepalive = false) {
  const previous = pending.get(id);
  const write = async () => keepalive ? api.updateDocument(id, patch, true) : api.updateDocument(id, patch);
  const result = previous ? previous.then(write, write) : write();
  pending.set(id, result);
  const finish = () => { if (pending.get(id) === result) pending.delete(id); };
  result.then(finish, finish);
  return result;
}

export function waitForFields(id: string) {
  return pending.get(id);
}

export async function loadAfterSave(id: string) {
  await waitForFields(id)?.catch(() => undefined);
  return api.getDocument(id);
}
