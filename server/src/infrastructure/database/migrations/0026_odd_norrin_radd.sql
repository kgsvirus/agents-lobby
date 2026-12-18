PRAGMA foreign_keys=OFF;--> statement-breakpoint
-- The SQLite table rebuild cannot run while triggers reference the table
-- being replaced (SQLite fails the RENAME with "no such table" inside the
-- trigger body). Drop the three backlog-referencing triggers first and
-- recreate them verbatim below (0012 / 0014 definitions, unchanged).
DROP TRIGGER IF EXISTS t15_backlog_history;--> statement-breakpoint
DROP TRIGGER IF EXISTS T5a_tasks;--> statement-breakpoint
DROP TRIGGER IF EXISTS T5b_tasks;--> statement-breakpoint
CREATE TABLE `__new_backlog_items` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`number` integer NOT NULL,
	`position` integer NOT NULL,
	`title` text NOT NULL,
	`description` text,
	`acceptance_criteria` text,
	`type` text NOT NULL,
	`estimate` integer,
	`status` text NOT NULL,
	`done_override_actor` text,
	`done_override_reason` text,
	`done_override_at` text,
	`created_by` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`dropped_at` text,
	`dropped_reason` text,
	FOREIGN KEY (`project_id`) REFERENCES `registered_projects`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "chk_backlog_type" CHECK("__new_backlog_items"."type" IN ('feature','bug','chore','research','deploy')),
	CONSTRAINT "chk_backlog_estimate" CHECK("__new_backlog_items"."estimate" IS NULL OR ("__new_backlog_items"."estimate" >= 1 AND "__new_backlog_items"."estimate" <= 13)),
	CONSTRAINT "chk_backlog_status" CHECK("__new_backlog_items"."status" IN ('open','ready','done','dropped')),
	CONSTRAINT "chk_backlog_override_trio" CHECK(("__new_backlog_items"."done_override_actor" IS NULL AND "__new_backlog_items"."done_override_reason" IS NULL AND "__new_backlog_items"."done_override_at" IS NULL) OR ("__new_backlog_items"."done_override_actor" IS NOT NULL AND "__new_backlog_items"."done_override_reason" IS NOT NULL AND "__new_backlog_items"."done_override_at" IS NOT NULL)),
	CONSTRAINT "chk_backlog_ready_ac" CHECK("__new_backlog_items"."status" <> 'ready' OR ("__new_backlog_items"."acceptance_criteria" IS NOT NULL AND length(trim("__new_backlog_items"."acceptance_criteria")) > 0))
);
--> statement-breakpoint
INSERT INTO `__new_backlog_items`("id", "project_id", "number", "position", "title", "description", "acceptance_criteria", "type", "estimate", "status", "done_override_actor", "done_override_reason", "done_override_at", "created_by", "created_at", "updated_at", "dropped_at", "dropped_reason") SELECT "id", "project_id", "number", "position", "title", "description", "acceptance_criteria", "type", "estimate", "status", "done_override_actor", "done_override_reason", "done_override_at", "created_by", "created_at", "updated_at", "dropped_at", "dropped_reason" FROM `backlog_items`;--> statement-breakpoint
DROP TABLE `backlog_items`;--> statement-breakpoint
ALTER TABLE `__new_backlog_items` RENAME TO `backlog_items`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `idx_backlog_project_number` ON `backlog_items` (`project_id`,`number`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_backlog_project_position` ON `backlog_items` (`project_id`,`position`);--> statement-breakpoint
CREATE TRIGGER t15_backlog_history
BEFORE DELETE ON backlog_items
WHEN OLD.status IN ('done','dropped')
BEGIN
  SELECT RAISE(ABORT, 'backlog history is protected');
END;--> statement-breakpoint
CREATE TRIGGER T5a_tasks
BEFORE INSERT ON tasks
WHEN NEW.backlog_item_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM backlog_items WHERE id = NEW.backlog_item_id AND project_id = NEW.project_id
  )
BEGIN
  SELECT RAISE(ABORT, 'task backlog item belongs to another project');
END;--> statement-breakpoint
CREATE TRIGGER T5b_tasks
BEFORE UPDATE ON tasks
WHEN NEW.backlog_item_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM backlog_items WHERE id = NEW.backlog_item_id AND project_id = NEW.project_id
  )
BEGIN
  SELECT RAISE(ABORT, 'task backlog item belongs to another project');
END;