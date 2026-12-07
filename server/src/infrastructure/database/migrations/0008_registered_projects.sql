CREATE TABLE `registered_projects` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`path` text NOT NULL,
	`created_at` text NOT NULL,
	`created_by` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `registered_projects_name_unique` ON `registered_projects` (`name`);--> statement-breakpoint
CREATE UNIQUE INDEX `registered_projects_path_unique` ON `registered_projects` (`path`);