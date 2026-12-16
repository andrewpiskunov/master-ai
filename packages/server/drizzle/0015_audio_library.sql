CREATE TABLE `audio_tracks` (
  `id` text PRIMARY KEY NOT NULL,
  `source` text NOT NULL,
  `kind` text DEFAULT 'music' NOT NULL,
  `title` text NOT NULL,
  `artist` text,
  `album` text,
  `file_name` text,
  `external_id` text,
  `mime_type` text,
  `size` integer,
  `duration_ms` integer,
  `attribution` text,
  `tags` text DEFAULT '{}' NOT NULL,
  `tags_confirmed` integer DEFAULT 0 NOT NULL,
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `audio_links` (
  `id` text PRIMARY KEY NOT NULL,
  `campaign_id` text NOT NULL REFERENCES `campaigns` (`id`) ON DELETE CASCADE,
  `track_id` text NOT NULL REFERENCES `audio_tracks` (`id`) ON DELETE CASCADE,
  `document_id` text REFERENCES `documents` (`id`) ON DELETE CASCADE,
  `relation` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `audio_links_campaign` ON `audio_links` (`campaign_id`);
