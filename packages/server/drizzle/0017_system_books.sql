-- Книги мастера и принадлежность разделов книге (NULL — комплект системы).
CREATE TABLE `system_books` (
  `id` text PRIMARY KEY NOT NULL,
  `system_id` text NOT NULL,
  `title` text NOT NULL,
  `file_name` text NOT NULL,
  `format` text NOT NULL,
  `page_count` integer,
  `status` text DEFAULT 'draft' NOT NULL,
  `created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `system_books_system` ON `system_books` (`system_id`);
--> statement-breakpoint
ALTER TABLE `system_rules` ADD `book_id` text;
--> statement-breakpoint
CREATE INDEX `system_rules_book` ON `system_rules` (`book_id`, `position`);
