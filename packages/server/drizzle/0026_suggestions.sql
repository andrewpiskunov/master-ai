CREATE TABLE `suggestions` (
	`id` text PRIMARY KEY NOT NULL,
	`session_id` text NOT NULL REFERENCES `documents` (`id`) ON DELETE CASCADE,
	`at` text NOT NULL,
	`status` text DEFAULT 'new' NOT NULL,
	`source` text NOT NULL,
	`reason` text DEFAULT '' NOT NULL,
	`data` text NOT NULL,
	`result` text DEFAULT '{}' NOT NULL,
	`decided_at` text
);
--> statement-breakpoint
CREATE INDEX `suggestions_session_at` ON `suggestions` (`session_id`, `at`);
--> statement-breakpoint
ALTER TABLE `live_scenes` ADD `notes_at` text;
