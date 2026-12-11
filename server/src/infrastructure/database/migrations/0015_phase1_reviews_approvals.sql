-- 0015: sprint review/retro + revision-bound approvals and Boss bypass.
-- Task columns are added with ALTER TABLE (SQLite permits cross-column CHECKs
-- on ADD COLUMN); the two circular composite FKs are authored here because
-- drizzle's builder cannot express them. Everything else is the frozen harness
-- DDL (scratch/p1v8-r1-d2-verification.cjs lines 10-112) reproduced verbatim.
ALTER TABLE `tasks` ADD `revision` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `tasks` ADD `implementation_ref` text CHECK (`implementation_ref` IS NULL OR length(trim(`implementation_ref`)) > 0);--> statement-breakpoint
ALTER TABLE `tasks` ADD `implementation_ref_norm` text DEFAULT '' NOT NULL CHECK (`implementation_ref_norm` = coalesce(`implementation_ref`, ''));--> statement-breakpoint
ALTER TABLE `tasks` ADD `created_by` text;--> statement-breakpoint
-- Design 3.1: backfill created_by from each task's oldest `created` event.
UPDATE `tasks` SET `created_by` = (
  SELECT e.actor FROM `task_events` e
  WHERE e.task_id = `tasks`.id AND e.kind = 'created'
  ORDER BY e.id ASC LIMIT 1
)
WHERE `created_by` IS NULL
  AND EXISTS (SELECT 1 FROM `task_events` e WHERE e.task_id = `tasks`.id AND e.kind = 'created');--> statement-breakpoint
CREATE TABLE `sprint_retro_actions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`sprint_id` integer NOT NULL,
	`text` text NOT NULL,
	`owner` text NOT NULL,
	`status` text NOT NULL,
	`backlog_item_id` integer,
	`created_by` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`sprint_id`) REFERENCES `sprints`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`backlog_item_id`) REFERENCES `backlog_items`(`id`) ON UPDATE no action ON DELETE set null,
	CONSTRAINT "chk_retro_action_status" CHECK("sprint_retro_actions"."status" IN ('open','in_progress','done','dropped'))
);
--> statement-breakpoint
CREATE TABLE `sprint_retrospectives` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`sprint_id` integer NOT NULL,
	`went_well` text NOT NULL,
	`did_not_go_well` text NOT NULL,
	`author` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`sprint_id`) REFERENCES `sprints`(`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_retro_sprint` ON `sprint_retrospectives` (`sprint_id`);--> statement-breakpoint
CREATE TABLE `sprint_reviews` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`sprint_id` integer NOT NULL,
	`outcome` text NOT NULL,
	`completed_summary` text NOT NULL,
	`incomplete_summary` text NOT NULL,
	`stakeholder_feedback` text,
	`review_date` text NOT NULL,
	`participants_json` text NOT NULL,
	`author` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`sprint_id`) REFERENCES `sprints`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "chk_review_date" CHECK(date("sprint_reviews"."review_date") IS NOT NULL AND date("sprint_reviews"."review_date") = "sprint_reviews"."review_date"),
	CONSTRAINT "chk_review_participants" CHECK(json_valid("sprint_reviews"."participants_json") AND json_type("sprint_reviews"."participants_json") = 'array')
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_review_sprint` ON `sprint_reviews` (`sprint_id`);--> statement-breakpoint
CREATE TABLE `task_approvals` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`task_id` integer NOT NULL,
	`revision` integer NOT NULL,
	`implementation_ref` text,
	`implementation_ref_norm` text DEFAULT '' NOT NULL,
	`decision` text NOT NULL,
	`bypass_kind` text,
	`bypass_authorization_id` integer,
	`human_authorizer` text,
	`boss_actor` text,
	`overridden_approval_id` integer,
	`actor` text NOT NULL,
	`actor_kind` text NOT NULL,
	`body` text,
	`ts` text NOT NULL,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`overridden_approval_id`) REFERENCES `task_approvals`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`bypass_authorization_id`, `task_id`, `revision`, `implementation_ref_norm`, `human_authorizer`, `boss_actor`)
		REFERENCES `task_bypass_authorizations`(`id`, `task_id`, `revision`, `implementation_ref_norm`, `authorized_by`, `authorized_boss`),
	CONSTRAINT "chk_approval_decision" CHECK("task_approvals"."decision" IN ('approved','rejected','bypass')),
	CONSTRAINT "chk_approval_bypass_kind" CHECK("task_approvals"."bypass_kind" IS NULL OR "task_approvals"."bypass_kind" IN ('missing','rejected','stale','ref_mismatch','self_approval')),
	CONSTRAINT "chk_approval_bypass_block" CHECK("task_approvals"."decision" <> 'bypass' OR ("task_approvals"."bypass_kind" IS NOT NULL AND "task_approvals"."bypass_authorization_id" IS NOT NULL AND "task_approvals"."human_authorizer" IS NOT NULL AND "task_approvals"."boss_actor" IS NOT NULL)),
	CONSTRAINT "chk_approval_normal_block" CHECK("task_approvals"."decision" = 'bypass' OR ("task_approvals"."bypass_kind" IS NULL AND "task_approvals"."bypass_authorization_id" IS NULL AND "task_approvals"."human_authorizer" IS NULL AND "task_approvals"."boss_actor" IS NULL AND "task_approvals"."overridden_approval_id" IS NULL)),
	CONSTRAINT "chk_approval_kind_matrix" CHECK("task_approvals"."decision" <> 'bypass' OR "task_approvals"."bypass_kind" IS 'missing' OR "task_approvals"."bypass_kind" IS 'self_approval' OR "task_approvals"."overridden_approval_id" IS NOT NULL),
	CONSTRAINT "chk_approval_actor_tie" CHECK("task_approvals"."decision" <> 'bypass' OR ("task_approvals"."actor" = "task_approvals"."boss_actor" AND "task_approvals"."actor_kind" = 'boss')),
	CONSTRAINT "chk_approval_ref_norm" CHECK("task_approvals"."implementation_ref_norm" = coalesce("task_approvals"."implementation_ref", '')),
	CONSTRAINT "chk_approval_ref_nonempty" CHECK("task_approvals"."implementation_ref" IS NULL OR length(trim("task_approvals"."implementation_ref")) > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_approval_id_target` ON `task_approvals` (`id`,`bypass_authorization_id`,`task_id`,`revision`,`implementation_ref_norm`);--> statement-breakpoint
CREATE INDEX `idx_approval_task_revision` ON `task_approvals` (`task_id`,`revision`);--> statement-breakpoint
CREATE INDEX `idx_approval_authorization` ON `task_approvals` (`bypass_authorization_id`);--> statement-breakpoint
CREATE TABLE `task_bypass_authorizations` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`task_id` integer NOT NULL,
	`revision` integer NOT NULL,
	`implementation_ref` text,
	`implementation_ref_norm` text DEFAULT '' NOT NULL,
	`authorized_boss` text NOT NULL,
	`reason` text NOT NULL,
	`authorized_by` text NOT NULL,
	`authorized_at` text NOT NULL,
	`expires_at` text NOT NULL,
	`terminal_kind` text,
	`terminal_at` text,
	`consumed_approval_id` integer,
	`revoked_by` text,
	FOREIGN KEY (`task_id`) REFERENCES `tasks`(`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`consumed_approval_id`, `id`, `task_id`, `revision`, `implementation_ref_norm`)
		REFERENCES `task_approvals`(`id`, `bypass_authorization_id`, `task_id`, `revision`, `implementation_ref_norm`),
	CONSTRAINT "chk_bypass_expiry" CHECK("task_bypass_authorizations"."expires_at" > "task_bypass_authorizations"."authorized_at"),
	CONSTRAINT "chk_bypass_terminal_kind" CHECK("task_bypass_authorizations"."terminal_kind" IS NULL OR "task_bypass_authorizations"."terminal_kind" IN ('consumed','revoked','superseded')),
	CONSTRAINT "chk_bypass_terminal_at" CHECK(("task_bypass_authorizations"."terminal_kind" IS NULL) = ("task_bypass_authorizations"."terminal_at" IS NULL)),
	CONSTRAINT "chk_bypass_consumed_id" CHECK(("task_bypass_authorizations"."terminal_kind" IS 'consumed') = ("task_bypass_authorizations"."consumed_approval_id" IS NOT NULL)),
	CONSTRAINT "chk_bypass_revoked_by" CHECK(("task_bypass_authorizations"."terminal_kind" IS 'revoked') = ("task_bypass_authorizations"."revoked_by" IS NOT NULL)),
	CONSTRAINT "chk_bypass_live_clean" CHECK("task_bypass_authorizations"."terminal_kind" IS NOT NULL OR ("task_bypass_authorizations"."consumed_approval_id" IS NULL AND "task_bypass_authorizations"."revoked_by" IS NULL)),
	CONSTRAINT "chk_bypass_ref_norm" CHECK("task_bypass_authorizations"."implementation_ref_norm" = coalesce("task_bypass_authorizations"."implementation_ref", '')),
	CONSTRAINT "chk_bypass_ref_nonempty" CHECK("task_bypass_authorizations"."implementation_ref" IS NULL OR length(trim("task_bypass_authorizations"."implementation_ref")) > 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `uq_bypass_id_target` ON `task_bypass_authorizations` (`id`,`task_id`,`revision`,`implementation_ref_norm`);--> statement-breakpoint
CREATE UNIQUE INDEX `uq_bypass_identity` ON `task_bypass_authorizations` (`id`,`task_id`,`revision`,`implementation_ref_norm`,`authorized_by`,`authorized_boss`);--> statement-breakpoint
CREATE UNIQUE INDEX `k21_one_live` ON `task_bypass_authorizations` (`task_id`,`revision`,`implementation_ref_norm`) WHERE "task_bypass_authorizations"."terminal_kind" IS NULL;--> statement-breakpoint
CREATE TRIGGER t4_approvals BEFORE UPDATE ON task_approvals
BEGIN SELECT RAISE(ABORT, 'approval update'); END;
--> statement-breakpoint
CREATE TRIGGER t12_approvals_delete BEFORE DELETE ON task_approvals
BEGIN SELECT RAISE(ABORT, 'approval delete'); END;
--> statement-breakpoint
CREATE TRIGGER t13_no_delete BEFORE DELETE ON task_bypass_authorizations
BEGIN SELECT RAISE(ABORT, 'authorization delete'); END;
--> statement-breakpoint
CREATE TRIGGER t16_terminal_immutable BEFORE UPDATE ON task_bypass_authorizations
WHEN OLD.terminal_kind IS NOT NULL
BEGIN SELECT RAISE(ABORT, 'terminal immutable'); END;
--> statement-breakpoint
CREATE TRIGGER t7_transitions BEFORE UPDATE ON task_bypass_authorizations
WHEN NOT (
  (OLD.terminal_kind IS NULL AND NEW.terminal_kind = 'consumed'
     AND NEW.terminal_at < OLD.expires_at
     AND NEW.terminal_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now')
     AND NEW.consumed_approval_id IS NOT NULL AND NEW.revoked_by IS NULL)
  OR (OLD.terminal_kind IS NULL AND NEW.terminal_kind = 'revoked'
     AND NEW.terminal_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now')
     AND NEW.revoked_by IS NOT NULL AND NEW.consumed_approval_id IS NULL)
  OR (OLD.terminal_kind IS NULL AND NEW.terminal_kind = 'superseded'
     AND OLD.expires_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now')
     AND NEW.terminal_at >= OLD.expires_at
     AND NEW.terminal_at <= strftime('%Y-%m-%dT%H:%M:%fZ','now')
     AND NEW.consumed_approval_id IS NULL AND NEW.revoked_by IS NULL)
)
BEGIN SELECT RAISE(ABORT, 'illegal transition'); END;
--> statement-breakpoint
CREATE TRIGGER t7_bindings BEFORE UPDATE ON task_bypass_authorizations
WHEN NOT (
  OLD.task_id IS NEW.task_id AND OLD.revision IS NEW.revision
  AND OLD.implementation_ref IS NEW.implementation_ref
  AND OLD.implementation_ref_norm IS NEW.implementation_ref_norm
  AND OLD.authorized_boss IS NEW.authorized_boss AND OLD.reason IS NEW.reason
  AND OLD.authorized_by IS NEW.authorized_by AND OLD.authorized_at IS NEW.authorized_at
  AND OLD.expires_at IS NEW.expires_at
)
BEGIN SELECT RAISE(ABORT, 'binding mutated'); END;
--> statement-breakpoint
CREATE TRIGGER t17_bypass_insert BEFORE INSERT ON task_approvals
WHEN NEW.decision = 'bypass' AND NOT EXISTS (
  SELECT 1 FROM task_bypass_authorizations a
  WHERE a.id = NEW.bypass_authorization_id
    AND a.task_id = NEW.task_id AND a.revision = NEW.revision
    AND a.implementation_ref_norm = NEW.implementation_ref_norm
    AND a.authorized_by = NEW.human_authorizer AND a.authorized_boss = NEW.boss_actor
    AND a.terminal_kind IS NULL AND a.expires_at > NEW.ts
)
BEGIN SELECT RAISE(ABORT, 'bypass needs a live matching authorization'); END;
--> statement-breakpoint
CREATE TRIGGER T6_reviews BEFORE UPDATE ON sprint_reviews
BEGIN SELECT RAISE(ABORT, 'review update'); END;
--> statement-breakpoint
CREATE TRIGGER T6_retros BEFORE UPDATE ON sprint_retrospectives
BEGIN SELECT RAISE(ABORT, 'retro update'); END;
--> statement-breakpoint
CREATE TRIGGER T8_reviews BEFORE DELETE ON sprint_reviews
BEGIN SELECT RAISE(ABORT, 'review delete'); END;
--> statement-breakpoint
CREATE TRIGGER T8_retros BEFORE DELETE ON sprint_retrospectives
BEGIN SELECT RAISE(ABORT, 'retro delete'); END;
--> statement-breakpoint
CREATE TRIGGER T11_retro_actions BEFORE DELETE ON sprint_retro_actions
BEGIN SELECT RAISE(ABORT, 'retro action delete'); END;
--> statement-breakpoint
-- Seats: approve for human, boss and qa-reviewer only (44 -> 47). plan and the
-- 0012 override model are untouched.
INSERT OR IGNORE INTO role_permissions (role, capability)
SELECT r.role, 'approve'
FROM (SELECT 'human' AS role UNION ALL SELECT 'boss' UNION ALL SELECT 'qa-reviewer') AS r;
