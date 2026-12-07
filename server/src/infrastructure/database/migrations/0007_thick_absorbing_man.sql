CREATE TABLE `role_permissions` (
	`role` text NOT NULL,
	`capability` text NOT NULL,
	PRIMARY KEY(`role`, `capability`)
);
--> statement-breakpoint
CREATE TABLE `tags` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `tags_name_unique` ON `tags` (`name`);--> statement-breakpoint
CREATE TABLE `task_dependencies` (
	`task_id` integer NOT NULL,
	`depends_on_task_id` integer NOT NULL,
	`gate_status` text DEFAULT 'Done' NOT NULL,
	PRIMARY KEY(`task_id`, `depends_on_task_id`)
);
--> statement-breakpoint
CREATE TABLE `task_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`task_id` integer NOT NULL,
	`actor` text NOT NULL,
	`actor_kind` text NOT NULL,
	`kind` text NOT NULL,
	`field` text,
	`old_value` text,
	`new_value` text,
	`body` text,
	`ts` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `tasks` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project` text NOT NULL,
	`phase` integer NOT NULL,
	`title` text NOT NULL,
	`description` text,
	`assignee` text,
	`status` text NOT NULL,
	`tag_id` integer,
	`external_ref` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_tasks_project_external_ref` ON `tasks` (`project`,`external_ref`);