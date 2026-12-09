-- 0009: tasks store the registry row (project_id) instead of the project name.
--
-- The wire keeps `project` as the NAME; the repository joins registered_projects
-- for it. New planning tables (0010) link to the same id, so one identity is
-- used everywhere a foreign key is possible.
--
-- The table is rebuilt rather than ALTERed because SQLite cannot add a NOT NULL
-- column with a foreign key and drop the old one in place. No other table has a
-- foreign key to tasks, so the drop is safe; task ids are preserved, which keeps
-- task_dependencies and task_events rows valid.
--
-- The backfill uses a scalar subquery, not a JOIN, so an unregistered project
-- name becomes NULL and the NOT NULL constraint aborts the migration loudly
-- instead of silently dropping the row.
CREATE TABLE `__new_tasks` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`phase` integer NOT NULL,
	`title` text NOT NULL,
	`description` text,
	`assignee` text,
	`status` text NOT NULL,
	`tag_id` integer,
	`external_ref` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT `tasks_project_id_registered_projects_id_fk` FOREIGN KEY (`project_id`) REFERENCES `registered_projects`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
INSERT INTO `__new_tasks` (`id`, `project_id`, `phase`, `title`, `description`, `assignee`, `status`, `tag_id`, `external_ref`, `created_at`, `updated_at`)
SELECT
	`id`,
	(SELECT `id` FROM `registered_projects` WHERE `name` = `tasks`.`project`),
	`phase`,
	`title`,
	`description`,
	`assignee`,
	`status`,
	`tag_id`,
	`external_ref`,
	`created_at`,
	`updated_at`
FROM `tasks`;
--> statement-breakpoint
DROP TABLE `tasks`;
--> statement-breakpoint
ALTER TABLE `__new_tasks` RENAME TO `tasks`;
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_tasks_project_external_ref` ON `tasks` (`project_id`,`external_ref`);
