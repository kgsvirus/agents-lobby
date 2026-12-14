CREATE TABLE `task_verdicts` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`task_id` integer NOT NULL,
	`revision` integer NOT NULL,
	`implementation_ref` text,
	`implementation_ref_norm` text DEFAULT '' NOT NULL,
	`decision` text NOT NULL,
	`criteria_json` text NOT NULL,
	`notes` text,
	`actor` text NOT NULL,
	`actor_kind` text NOT NULL,
	`ts` text NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "chk_verdict_decision" CHECK("task_verdicts"."decision" IN ('pass','fail')),
	CONSTRAINT "chk_verdict_ref_norm" CHECK("task_verdicts"."implementation_ref_norm" = coalesce("task_verdicts"."implementation_ref", '')),
	CONSTRAINT "chk_verdict_ref_nonempty" CHECK("task_verdicts"."implementation_ref" IS NULL OR length(trim("task_verdicts"."implementation_ref")) > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_verdict_pair_decision` ON `task_verdicts` (`task_id`,`revision`,`implementation_ref_norm`,`decision`);--> statement-breakpoint
ALTER TABLE `task_approvals` ADD `verdict_id` integer REFERENCES task_verdicts(id);--> statement-breakpoint
CREATE TRIGGER t4_verdicts BEFORE UPDATE ON task_verdicts
BEGIN SELECT RAISE(ABORT, 'verdict update'); END;--> statement-breakpoint
CREATE TRIGGER t12_verdicts_delete BEFORE DELETE ON task_verdicts
BEGIN SELECT RAISE(ABORT, 'verdict delete'); END;