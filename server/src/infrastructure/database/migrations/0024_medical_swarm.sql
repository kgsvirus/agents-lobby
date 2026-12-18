CREATE TABLE `usage_daily` (
	`session_id` text NOT NULL,
	`day` text NOT NULL,
	`model` text NOT NULL,
	`input` integer DEFAULT 0 NOT NULL,
	`output` integer DEFAULT 0 NOT NULL,
	`reasoning` integer DEFAULT 0 NOT NULL,
	`cache_read` integer DEFAULT 0 NOT NULL,
	`cache_write` integer DEFAULT 0 NOT NULL,
	PRIMARY KEY(`session_id`, `day`, `model`)
);
--> statement-breakpoint
CREATE TABLE `usage_session_state` (
	`session_id` text PRIMARY KEY NOT NULL,
	`directory` text,
	`watermark_updated` text,
	`status` text NOT NULL,
	`error` text,
	`refreshed_at` text NOT NULL
);
