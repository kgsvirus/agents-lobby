CREATE TABLE `backlog_items` (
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
	FOREIGN KEY (`project_id`) REFERENCES `registered_projects`(`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "chk_backlog_type" CHECK("backlog_items"."type" IN ('feature','bug','chore','research')),
	CONSTRAINT "chk_backlog_estimate" CHECK("backlog_items"."estimate" IS NULL OR ("backlog_items"."estimate" >= 1 AND "backlog_items"."estimate" <= 13)),
	CONSTRAINT "chk_backlog_status" CHECK("backlog_items"."status" IN ('open','ready','done','dropped')),
	CONSTRAINT "chk_backlog_override_trio" CHECK(("backlog_items"."done_override_actor" IS NULL AND "backlog_items"."done_override_reason" IS NULL AND "backlog_items"."done_override_at" IS NULL) OR ("backlog_items"."done_override_actor" IS NOT NULL AND "backlog_items"."done_override_reason" IS NOT NULL AND "backlog_items"."done_override_at" IS NOT NULL)),
	CONSTRAINT "chk_backlog_ready_ac" CHECK("backlog_items"."status" <> 'ready' OR ("backlog_items"."acceptance_criteria" IS NOT NULL AND length(trim("backlog_items"."acceptance_criteria")) > 0))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_backlog_project_number` ON `backlog_items` (`project_id`,`number`);--> statement-breakpoint
CREATE UNIQUE INDEX `idx_backlog_project_position` ON `backlog_items` (`project_id`,`position`);--> statement-breakpoint
CREATE TABLE `project_counters` (
	`project_id` integer PRIMARY KEY NOT NULL,
	`next_item_number` integer NOT NULL,
	`next_sprint_number` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `registered_projects`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "chk_project_counters_item" CHECK("project_counters"."next_item_number" >= 1),
	CONSTRAINT "chk_project_counters_sprint" CHECK("project_counters"."next_sprint_number" >= 1)
);
--> statement-breakpoint
CREATE TABLE `role_seat_overrides` (
	`role` text NOT NULL,
	`capability` text NOT NULL,
	`granted` integer NOT NULL,
	`changed_by` text NOT NULL,
	`changed_at` text NOT NULL,
	PRIMARY KEY(`role`, `capability`),
	CONSTRAINT "chk_role_seat_overrides_granted" CHECK("role_seat_overrides"."granted" IN (0,1))
);
--> statement-breakpoint
CREATE TRIGGER t15_backlog_history
BEFORE DELETE ON backlog_items
WHEN OLD.status IN ('done','dropped')
BEGIN
  SELECT RAISE(ABORT, 'backlog history is protected');
END;
--> statement-breakpoint
-- Permission normalization snapshot (P1-v7 sect.3 + P1-v8 D7): only a database
-- whose human row exists was seeded before, so only then does a difference from
-- the v6 default matrix mean an operator decision. Immutable roles are skipped.
INSERT OR IGNORE INTO role_seat_overrides (role, capability, granted, changed_by, changed_at)
SELECT m.role, m.capability, 0, 'migration:0012', strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM (
  SELECT 'human' AS role, 'read' AS capability UNION ALL
  SELECT 'human' AS role, 'create' AS capability UNION ALL
  SELECT 'human' AS role, 'update' AS capability UNION ALL
  SELECT 'human' AS role, 'assign' AS capability UNION ALL
  SELECT 'human' AS role, 'move' AS capability UNION ALL
  SELECT 'human' AS role, 'comment' AS capability UNION ALL
  SELECT 'boss' AS role, 'read' AS capability UNION ALL
  SELECT 'boss' AS role, 'create' AS capability UNION ALL
  SELECT 'boss' AS role, 'update' AS capability UNION ALL
  SELECT 'boss' AS role, 'assign' AS capability UNION ALL
  SELECT 'boss' AS role, 'move' AS capability UNION ALL
  SELECT 'boss' AS role, 'comment' AS capability UNION ALL
  SELECT 'coordinator' AS role, 'read' AS capability UNION ALL
  SELECT 'coordinator' AS role, 'create' AS capability UNION ALL
  SELECT 'coordinator' AS role, 'update' AS capability UNION ALL
  SELECT 'coordinator' AS role, 'assign' AS capability UNION ALL
  SELECT 'coordinator' AS role, 'move' AS capability UNION ALL
  SELECT 'coordinator' AS role, 'comment' AS capability UNION ALL
  SELECT 'scrum-master' AS role, 'read' AS capability UNION ALL
  SELECT 'scrum-master' AS role, 'create' AS capability UNION ALL
  SELECT 'scrum-master' AS role, 'update' AS capability UNION ALL
  SELECT 'scrum-master' AS role, 'assign' AS capability UNION ALL
  SELECT 'scrum-master' AS role, 'move' AS capability UNION ALL
  SELECT 'scrum-master' AS role, 'comment' AS capability UNION ALL
  SELECT 'product-architect' AS role, 'read' AS capability UNION ALL
  SELECT 'product-architect' AS role, 'create' AS capability UNION ALL
  SELECT 'product-architect' AS role, 'update' AS capability UNION ALL
  SELECT 'product-architect' AS role, 'comment' AS capability UNION ALL
  SELECT 'developer' AS role, 'read' AS capability UNION ALL
  SELECT 'developer' AS role, 'update' AS capability UNION ALL
  SELECT 'developer' AS role, 'move' AS capability UNION ALL
  SELECT 'developer' AS role, 'comment' AS capability UNION ALL
  SELECT 'qa-reviewer' AS role, 'read' AS capability UNION ALL
  SELECT 'qa-reviewer' AS role, 'update' AS capability UNION ALL
  SELECT 'qa-reviewer' AS role, 'move' AS capability UNION ALL
  SELECT 'qa-reviewer' AS role, 'comment' AS capability UNION ALL
  SELECT 'devops-maintainer' AS role, 'read' AS capability UNION ALL
  SELECT 'devops-maintainer' AS role, 'move' AS capability UNION ALL
  SELECT 'devops-maintainer' AS role, 'comment' AS capability UNION ALL
  SELECT 'system' AS role, 'read' AS capability UNION ALL
  SELECT 'system' AS role, 'comment' AS capability
) AS m
WHERE m.role NOT IN ('human','system')
  AND EXISTS (SELECT 1 FROM role_permissions h WHERE h.role = 'human')
  AND NOT EXISTS (
    SELECT 1 FROM role_permissions p WHERE p.role = m.role AND p.capability = m.capability
  );
--> statement-breakpoint
INSERT OR IGNORE INTO role_seat_overrides (role, capability, granted, changed_by, changed_at)
SELECT p.role, p.capability, 1, 'migration:0012', strftime('%Y-%m-%dT%H:%M:%fZ','now')
FROM role_permissions p
WHERE p.role NOT IN ('human','system')
  AND EXISTS (SELECT 1 FROM role_permissions h WHERE h.role = 'human')
  AND (p.role, p.capability) NOT IN (
    SELECT column1, column2 FROM (VALUES ('human','read'), ('human','create'), ('human','update'), ('human','assign'), ('human','move'), ('human','comment'), ('boss','read'), ('boss','create'), ('boss','update'), ('boss','assign'), ('boss','move'), ('boss','comment'), ('coordinator','read'), ('coordinator','create'), ('coordinator','update'), ('coordinator','assign'), ('coordinator','move'), ('coordinator','comment'), ('scrum-master','read'), ('scrum-master','create'), ('scrum-master','update'), ('scrum-master','assign'), ('scrum-master','move'), ('scrum-master','comment'), ('product-architect','read'), ('product-architect','create'), ('product-architect','update'), ('product-architect','comment'), ('developer','read'), ('developer','update'), ('developer','move'), ('developer','comment'), ('qa-reviewer','read'), ('qa-reviewer','update'), ('qa-reviewer','move'), ('qa-reviewer','comment'), ('devops-maintainer','read'), ('devops-maintainer','move'), ('devops-maintainer','comment'), ('system','read'), ('system','comment'))
  );
--> statement-breakpoint
-- New plan seats for the planning roles (0013 adds the approve seats). The
-- seed is per-row and override-driven, so this is unconditional.
INSERT OR IGNORE INTO role_permissions (role, capability)
SELECT r.role, 'plan'
FROM (SELECT 'human' AS role UNION ALL SELECT 'boss' UNION ALL SELECT 'scrum-master') AS r;
--> statement-breakpoint
-- Every project registered before 0012 gets its counters row (new registrations
-- insert one in the same transaction as the project row).
INSERT OR IGNORE INTO project_counters (project_id, next_item_number, next_sprint_number)
SELECT id, 1, 1 FROM registered_projects;
