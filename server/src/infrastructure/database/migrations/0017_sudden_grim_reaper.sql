CREATE TABLE `task_blockers` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`task_id` integer NOT NULL,
	`project` text NOT NULL,
	`reason` text NOT NULL,
	`severity` text NOT NULL,
	`responsible` text,
	`raised_by` text NOT NULL,
	`raised_by_kind` text NOT NULL,
	`status` text NOT NULL,
	`resolution` text,
	`created_at` text NOT NULL,
	`resolved_at` text,
	`escalated_to` text,
	`escalated_at` text,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "chk_task_blockers_severity" CHECK("task_blockers"."severity" IN ('low','medium','high')),
	CONSTRAINT "chk_task_blockers_status" CHECK("task_blockers"."status" IN ('open','resolved')),
	CONSTRAINT "chk_task_blockers_escalation" CHECK(("task_blockers"."status" = 'resolved' AND "task_blockers"."resolution" IS NOT NULL AND "task_blockers"."resolved_at" IS NOT NULL) OR ("task_blockers"."status" = 'open' AND "task_blockers"."resolution" IS NULL AND "task_blockers"."resolved_at" IS NULL))
);
--> statement-breakpoint
CREATE INDEX `idx_task_blockers_task_status` ON `task_blockers` (`task_id`,`status`);--> statement-breakpoint
CREATE INDEX `idx_task_blockers_status_created` ON `task_blockers` (`status`,`created_at`);--> statement-breakpoint
CREATE TABLE `task_deliveries` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`task_id` integer NOT NULL,
	`project` text NOT NULL,
	`to_agent` text NOT NULL,
	`session` text,
	`state` text NOT NULL,
	`error` text,
	`latency_ms` integer,
	`created_by` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	`acked_at` text,
	`processed_at` text,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "chk_task_deliveries_state" CHECK("task_deliveries"."state" IN ('accepted','failed','acked','processed','completed'))
);
--> statement-breakpoint
CREATE INDEX `idx_task_deliveries_task` ON `task_deliveries` (`task_id`,`id`);--> statement-breakpoint
CREATE INDEX `idx_task_deliveries_agent` ON `task_deliveries` (`to_agent`);--> statement-breakpoint
CREATE TABLE `task_handoffs` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`task_id` integer NOT NULL,
	`project` text NOT NULL,
	`from_agent` text NOT NULL,
	`to_agent` text NOT NULL,
	`note` text NOT NULL,
	`state` text NOT NULL,
	`created_by` text NOT NULL,
	`created_at` text NOT NULL,
	`resolved_at` text,
	`resolved_by` text,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "chk_task_handoffs_state" CHECK("task_handoffs"."state" IN ('pending','accepted','declined','cancelled'))
);
--> statement-breakpoint
CREATE INDEX `idx_task_handoffs_task_state` ON `task_handoffs` (`task_id`,`state`);--> statement-breakpoint
CREATE UNIQUE INDEX `uq_task_handoffs_pending` ON `task_handoffs` (`task_id`) WHERE "task_handoffs"."state" = 'pending';--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_coordination_escalations` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`subject_kind` text NOT NULL,
	`subject_id` integer,
	`reason` text NOT NULL,
	`tier` integer NOT NULL,
	`raised_by` text NOT NULL,
	`raised_at` text NOT NULL,
	`resolved_at` text,
	`details` text,
	CONSTRAINT "chk_coord_subject_kind" CHECK("__new_coordination_escalations"."subject_kind" IN ('delivery','ack','claim','panel','authority','round','blocker')),
	CONSTRAINT "chk_coord_tier" CHECK("__new_coordination_escalations"."tier" IN (1,2,3))
);
--> statement-breakpoint
INSERT INTO `__new_coordination_escalations`("id", "subject_kind", "subject_id", "reason", "tier", "raised_by", "raised_at", "resolved_at", "details") SELECT "id", "subject_kind", "subject_id", "reason", "tier", "raised_by", "raised_at", "resolved_at", "details" FROM `coordination_escalations`;--> statement-breakpoint
DROP TABLE `coordination_escalations`;--> statement-breakpoint
ALTER TABLE `__new_coordination_escalations` RENAME TO `coordination_escalations`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE UNIQUE INDEX `uq_coord_blocker_subject_tier` ON `coordination_escalations` (`subject_kind`,`subject_id`,`tier`) WHERE "coordination_escalations"."subject_kind" = 'blocker';