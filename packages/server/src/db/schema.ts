import { blob, integer, primaryKey, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

export const campaigns = sqliteTable("campaigns", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  system: text("system"),
  description: text("description"),
  realism: text("realism").notNull().default("balanced"),
  // Нейросеть кампании: 'cli' (Claude Code) или 'openai'; настройки — JSON (ключ, модель, baseUrl).
  llmProvider: text("llm_provider").notNull().default("cli"),
  llmSettings: text("llm_settings").notNull().default("{}"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull().default(""),
  coverImageId: text("cover_image_id"),
  // Игровая система из game_systems. Старое поле system остаётся подписью.
  systemId: text("system_id"),
});

// Описание системы (GameSystem) — JSON. source_hash: по нему сервер обновляет встроенные системы.
export const gameSystems = sqliteTable("game_systems", {
  id: text("id").primaryKey(),
  key: text("key"),
  status: text("status").notNull().default("ready"),
  definition: text("definition").notNull(),
  sourceHash: text("source_hash"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const systemBooks = sqliteTable("system_books", {
  id: text("id").primaryKey(),
  systemId: text("system_id").notNull(),
  title: text("title").notNull(),
  fileName: text("file_name").notNull(),
  format: text("format", { enum: ["pdf", "md", "txt"] }).notNull(),
  pageCount: integer("page_count"),
  status: text("status", { enum: ["draft", "ready"] }).notNull().default("draft"),
  createdAt: text("created_at").notNull(),
});

// Разделы правил; path — JSON-массив заголовков. Индекс поиска — таблица system_rules_fts.
export const systemRules = sqliteTable("system_rules", {
  id: text("id").primaryKey(),
  systemId: text("system_id").notNull(),
  bookId: text("book_id"),
  position: integer("position").notNull(),
  path: text("path").notNull(),
  page: integer("page"),
  text: text("text").notNull(),
});

// Описания треков, общие для всех кампаний.
export const audioTracks = sqliteTable("audio_tracks", {
  id: text("id").primaryKey(),
  source: text("source").notNull(),
  kind: text("kind").notNull().default("music"),
  title: text("title").notNull(),
  artist: text("artist"),
  album: text("album"),
  // Имя файла в data/audio или audio-kit либо id видео у внешнего источника.
  fileName: text("file_name"),
  externalId: text("external_id").unique(),
  sourceUrl: text("source_url"),
  kitRevision: text("kit_revision"),
  hidden: integer("hidden").notNull().default(0),
  loudness: real("loudness"),
  mimeType: text("mime_type"),
  size: integer("size"),
  durationMs: integer("duration_ms"),
  attribution: text("attribution"),
  tags: text("tags").notNull().default("{}"),
  tagsConfirmed: integer("tags_confirmed").notNull().default(0),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const audioLinks = sqliteTable("audio_links", {
  id: text("id").primaryKey(),
  campaignId: text("campaign_id").notNull().references(() => campaigns.id, { onDelete: "cascade" }),
  trackId: text("track_id").notNull().references(() => audioTracks.id, { onDelete: "cascade" }),
  documentId: text("document_id").references(() => documents.id, { onDelete: "cascade" }),
  relation: text("relation").notNull(),
});

export const documents = sqliteTable("documents", {
  id: text("id").primaryKey(),
  campaignId: text("campaign_id").notNull(),
  type: text("type").notNull(),
  title: text("title").notNull(),
  status: text("status"),
  // ProseMirror-документ и типозависимые поля храним как JSON-строки
  contentJson: text("content_json").notNull().default("null"),
  fields: text("fields").notNull().default("{}"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export const images = sqliteTable("images", {
  id: text("id").primaryKey(),
  campaignId: text("campaign_id").notNull(),
  name: text("name").notNull(),
  mimeType: text("mime_type").notNull(),
  dataUrl: text("data_url").notNull(),
  createdAt: text("created_at").notNull(),
});

// Производные можно удалить и построить заново; в перенос кампании они не входят.
export const imageThumbnails = sqliteTable("image_thumbnails", {
  imageId: text("image_id").notNull(),
  size: integer("size").notNull(),
  version: text("version").notNull(),
  data: blob("data", { mode: "buffer" }).notNull(),
  etag: text("etag").notNull(),
}, (table) => ({ pk: primaryKey({ columns: [table.imageId, table.size, table.version] }) }));

export const documentImages = sqliteTable("document_images", {
  documentId: text("document_id").notNull(),
  imageId: text("image_id").notNull(),
}, (table) => ({ pk: primaryKey({ columns: [table.documentId, table.imageId] }) }));

export const conversations = sqliteTable("conversations", {
  id: text("id").primaryKey(),
  campaignId: text("campaign_id").notNull(),
  // null — беседа Мастерской (на всю кампанию); иначе — чат ассистента по документу
  documentId: text("document_id"),
  createdAt: text("created_at").notNull(),
});

export const messages = sqliteTable("messages", {
  id: text("id").primaryKey(),
  conversationId: text("conversation_id").notNull(),
  role: text("role").notNull(),
  content: text("content").notNull(),
  // Метаданные игрового чата: актор действия / запись лога событий (JSON).
  meta: text("meta").notNull().default("{}"),
  createdAt: text("created_at").notNull(),
});

export const proposals = sqliteTable("proposals", {
  id: text("id").primaryKey(),
  campaignId: text("campaign_id").notNull(),
  conversationId: text("conversation_id").notNull(),
  type: text("type").notNull(),
  title: text("title").notNull(),
  content: text("content").notNull(),
  fields: text("fields").notNull().default("{}"),
  action: text("action").notNull().default("create"),
  status: text("status").notNull().default("pending"),
  createdAt: text("created_at").notNull(),
});

export const links = sqliteTable("links", {
  id: text("id").primaryKey(),
  campaignId: text("campaign_id").notNull(),
  fromDocId: text("from_doc_id").notNull(),
  toDocId: text("to_doc_id").notNull(),
  kind: text("kind").notNull(),
});

// Расход токенов запросов к нейросети — по кампании и фиче (мастерская, игровой чат…).
export const llmUsage = sqliteTable("llm_usage", {
  id: text("id").primaryKey(),
  campaignId: text("campaign_id").notNull(),
  feature: text("feature").notNull(),
  model: text("model"),
  promptTokens: integer("prompt_tokens").notNull(),
  completionTokens: integer("completion_tokens").notNull(),
  // 1 — цифры оценочные (провайдер не отдал usage, посчитали по длине текста).
  estimated: integer("estimated").notNull().default(0),
  // Способ запроса ('cli' | 'openai') и длительность ответа в миллисекундах.
  provider: text("provider"),
  durationMs: integer("duration_ms"),
  createdAt: text("created_at").notNull(),
});

// Настройки всего приложения, не привязанные к кампании. value — JSON.
export const appSettings = sqliteTable("app_settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(),
  updatedAt: text("updated_at").notNull(),
});

// Голосовой режим сессии: настройки (LiveSettings) и сводка сцены (LiveScene) — JSON.
export const liveScenes = sqliteTable("live_scenes", {
  sessionId: text("session_id").primaryKey().references(() => documents.id, { onDelete: "cascade" }),
  settings: text("settings").notNull().default("{}"),
  scene: text("scene").notNull().default("{}"),
  // Растёт при удалении расшифровки: запоздавший фрагмент не вернёт удалённую речь.
  epoch: integer("epoch").notNull().default(0),
  // До какой записи журнал уже учтён фоновым анализом.
  notesAt: text("notes_at"),
  updatedAt: text("updated_at").notNull(),
});

// Предложения помощника. data и result — JSON, их состав описан в SuggestionSchema.
export const suggestions = sqliteTable("suggestions", {
  id: text("id").primaryKey(),
  sessionId: text("session_id").notNull().references(() => documents.id, { onDelete: "cascade" }),
  at: text("at").notNull(),
  status: text("status").notNull().default("new"),
  source: text("source").notNull(),
  reason: text("reason").notNull().default(""),
  data: text("data").notNull(),
  result: text("result").notNull().default("{}"),
  decidedAt: text("decided_at"),
});

export const utterances = sqliteTable("utterances", {
  id: text("id").primaryKey(),
  sessionId: text("session_id").notNull().references(() => documents.id, { onDelete: "cascade" }),
  source: text("source").notNull(),
  speaker: text("speaker"),
  characterId: text("character_id").references(() => documents.id, { onDelete: "set null" }),
  level: real("level"),
  speakerEdited: integer("speaker_edited", { mode: "boolean" }).notNull().default(false),
  startedAt: text("started_at").notNull(),
  endedAt: text("ended_at").notNull(),
  text: text("text").notNull(),
  // null — реплику ещё не анализировали.
  relevant: integer("relevant", { mode: "boolean" }),
  // Устарела раньше, чем дошла до анализа.
  missed: integer("missed", { mode: "boolean" }).notNull().default(false),
  // Номер фрагмента от браузера: повтор после обрыва связи не создаёт вторую реплику.
  fragmentId: text("fragment_id"),
});

export const liveEvents = sqliteTable("live_events", {
  id: text("id").primaryKey(),
  sessionId: text("session_id").notNull().references(() => documents.id, { onDelete: "cascade" }),
  at: text("at").notNull(),
  title: text("title").notNull(),
  important: integer("important", { mode: "boolean" }).notNull().default(false),
});
