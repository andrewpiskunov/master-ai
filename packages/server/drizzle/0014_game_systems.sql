CREATE TABLE `game_systems` (
  `id` text PRIMARY KEY NOT NULL,
  `key` text,
  `status` text DEFAULT 'ready' NOT NULL,
  `definition` text NOT NULL,
  `source_hash` text,
  `created_at` text NOT NULL,
  `updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `game_systems_key` ON `game_systems` (`key`);
--> statement-breakpoint
CREATE TABLE `system_rules` (
  `id` text PRIMARY KEY NOT NULL,
  `system_id` text NOT NULL,
  `position` integer NOT NULL,
  `path` text NOT NULL,
  `page` integer,
  `text` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `system_rules_system` ON `system_rules` (`system_id`, `position`);
--> statement-breakpoint
CREATE VIRTUAL TABLE `system_rules_fts` USING fts5(rule_id UNINDEXED, system_id UNINDEXED, path, body);
--> statement-breakpoint
ALTER TABLE `campaigns` ADD `system_id` text;
