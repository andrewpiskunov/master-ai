ALTER TABLE `utterances` ADD `character_id` text REFERENCES `documents` (`id`) ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE `utterances` ADD `level` real;
--> statement-breakpoint
ALTER TABLE `utterances` ADD `speaker_edited` integer DEFAULT 0 NOT NULL;
