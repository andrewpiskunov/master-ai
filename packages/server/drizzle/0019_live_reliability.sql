-- Надёжность голосового режима: повтор фрагмента без дубликата, удаление расшифровки без возврата, пропущенные анализом реплики.
ALTER TABLE `utterances` ADD `missed` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `utterances` ADD `fragment_id` text;
--> statement-breakpoint
CREATE UNIQUE INDEX `utterances_fragment` ON `utterances` (`session_id`, `fragment_id`);
--> statement-breakpoint
ALTER TABLE `live_scenes` ADD `epoch` integer DEFAULT 0 NOT NULL;
