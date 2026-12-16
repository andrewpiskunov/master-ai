CREATE TABLE `app_settings` (
  `key` text PRIMARY KEY NOT NULL,
  `value` text NOT NULL,
  `updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `live_scenes` (
  `session_id` text PRIMARY KEY NOT NULL REFERENCES `documents` (`id`) ON DELETE CASCADE,
  `settings` text DEFAULT '{}' NOT NULL,
  `scene` text DEFAULT '{}' NOT NULL,
  `updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `utterances` (
  `id` text PRIMARY KEY NOT NULL,
  `session_id` text NOT NULL REFERENCES `documents` (`id`) ON DELETE CASCADE,
  `source` text NOT NULL,
  `speaker` text,
  `started_at` text NOT NULL,
  `ended_at` text NOT NULL,
  `text` text NOT NULL,
  `relevant` integer
);
--> statement-breakpoint
CREATE INDEX `utterances_session` ON `utterances` (`session_id`, `started_at`);
--> statement-breakpoint
CREATE TABLE `live_events` (
  `id` text PRIMARY KEY NOT NULL,
  `session_id` text NOT NULL REFERENCES `documents` (`id`) ON DELETE CASCADE,
  `at` text NOT NULL,
  `title` text NOT NULL,
  `important` integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE INDEX `live_events_session` ON `live_events` (`session_id`, `at`);
