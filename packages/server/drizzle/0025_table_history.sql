CREATE INDEX `messages_conversation_time` ON `messages` (`conversation_id`, `created_at`);
--> statement-breakpoint
CREATE INDEX `messages_game_log` ON `messages` (`conversation_id`, `created_at`)
WHERE CASE WHEN json_valid(meta) THEN json_type(meta, '$.log.title') = 'text' END;
