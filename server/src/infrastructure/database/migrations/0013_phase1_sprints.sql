CREATE TABLE `sprints` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`project_id` integer NOT NULL,
	`number` integer NOT NULL,
	`name` text NOT NULL,
	`goal` text,
	`start_date` text,
	`end_date` text,
	`status` text NOT NULL,
	`started_at` text,
	`ended_at` text,
	`carryover_to_sprint_id` integer,
	`created_by` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `registered_projects`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`carryover_to_sprint_id`) REFERENCES `sprints`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "chk_sprints_status" CHECK("sprints"."status" IN ('planned','active','completed','cancelled')),
	CONSTRAINT "chk_sprints_dates" CHECK((("sprints"."start_date" IS NULL AND "sprints"."end_date" IS NULL) OR ("sprints"."start_date" IS NOT NULL AND "sprints"."end_date" IS NOT NULL AND date("sprints"."start_date") IS NOT NULL AND date("sprints"."start_date") = "sprints"."start_date" AND date("sprints"."end_date") IS NOT NULL AND date("sprints"."end_date") = "sprints"."end_date" AND "sprints"."end_date" >= "sprints"."start_date")))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_sprints_project_number` ON `sprints` (`project_id`,`number`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_sprints_project_active` ON `sprints` (`project_id`) WHERE "sprints"."status" = 'active';--> statement-breakpoint
CREATE TABLE `sprint_items` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`sprint_id` integer NOT NULL,
	`backlog_item_id` integer NOT NULL,
	`added_at` text NOT NULL,
	`added_by` text NOT NULL,
	`removed_at` text,
	`removed_by` text,
	`removed_reason` text,
	`outcome` text,
	`outcome_at` text,
	FOREIGN KEY (`sprint_id`) REFERENCES `sprints`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`backlog_item_id`) REFERENCES `backlog_items`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "chk_sprint_items_removed_reason" CHECK("sprint_items"."removed_reason" IS NULL OR "sprint_items"."removed_reason" IN ('unscheduled','sprint_ended')),
	CONSTRAINT "chk_sprint_items_outcome" CHECK("sprint_items"."outcome" IS NULL OR "sprint_items"."outcome" IN ('completed','carried','dropped')),
	CONSTRAINT "chk_sprint_items_closed" CHECK((("sprint_items"."removed_at" IS NULL AND "sprint_items"."removed_by" IS NULL AND "sprint_items"."removed_reason" IS NULL AND "sprint_items"."outcome" IS NULL AND "sprint_items"."outcome_at" IS NULL) OR ("sprint_items"."removed_at" IS NOT NULL AND "sprint_items"."removed_by" IS NOT NULL AND "sprint_items"."removed_reason" IS NOT NULL AND "sprint_items"."outcome" IS NOT NULL AND "sprint_items"."outcome_at" IS NOT NULL)))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_sprint_items_open_item` ON `sprint_items` (`backlog_item_id`) WHERE "sprint_items"."removed_at" IS NULL;--> statement-breakpoint
-- Terminal sprints are immutable (T1) and delete-protected (T9); memberships
-- cannot be inserted into or updated under a terminal sprint (T3/T2), and a
-- closed membership is undeletable history (T10).
CREATE TRIGGER T1_sprints
BEFORE UPDATE ON sprints
WHEN OLD.status IN ('completed','cancelled')
BEGIN
  SELECT RAISE(ABORT, 'sprint is terminal');
END;
--> statement-breakpoint
CREATE TRIGGER T2_sprint_items
BEFORE UPDATE ON sprint_items
WHEN (SELECT status FROM sprints WHERE id = OLD.sprint_id) IN ('completed','cancelled')
  OR (SELECT status FROM sprints WHERE id = NEW.sprint_id) IN ('completed','cancelled')
BEGIN
  SELECT RAISE(ABORT, 'sprint membership is immutable after the sprint ends');
END;
--> statement-breakpoint
CREATE TRIGGER T3_sprint_items
BEFORE INSERT ON sprint_items
WHEN (SELECT status FROM sprints WHERE id = NEW.sprint_id) IN ('completed','cancelled')
BEGIN
  SELECT RAISE(ABORT, 'a terminal sprint cannot take memberships');
END;
--> statement-breakpoint
CREATE TRIGGER T9_sprints
BEFORE DELETE ON sprints
WHEN OLD.status IN ('completed','cancelled')
BEGIN
  SELECT RAISE(ABORT, 'sprint history is protected');
END;
--> statement-breakpoint
CREATE TRIGGER T10_closed_items
BEFORE DELETE ON sprint_items
WHEN OLD.removed_at IS NOT NULL
BEGIN
  SELECT RAISE(ABORT, 'closed membership history is protected');
END;
