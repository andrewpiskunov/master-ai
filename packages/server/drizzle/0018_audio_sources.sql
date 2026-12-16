-- Треки комплекта и ссылки YouTube: источник, версия описания, скрытие без удаления, громкость записи.
ALTER TABLE `audio_tracks` ADD `source_url` text;
--> statement-breakpoint
ALTER TABLE `audio_tracks` ADD `kit_revision` text;
--> statement-breakpoint
ALTER TABLE `audio_tracks` ADD `hidden` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `audio_tracks` ADD `loudness` real;
--> statement-breakpoint
CREATE UNIQUE INDEX `audio_tracks_external` ON `audio_tracks` (`external_id`);
