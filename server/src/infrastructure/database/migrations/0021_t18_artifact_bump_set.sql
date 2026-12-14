-- 0021: Workflow 1:1 T2 - T18_revision_guard narrowed to the artifact fields
-- (title, description, implementation_ref). DDL-only trigger replacement, no
-- row rewrite; safe for the startup runner to apply on any restart.
--
-- Both arms stay: an artifact change with a stale revision is refused, and a
-- revision bump with no artifact change is refused. The latter means older code
-- that bumps revision unconditionally is refused by this trigger - intended,
-- no transitional tolerance. Rolling back means restoring the backup, not
-- reverting code alone.
--
-- Documented reversal (the old 0016 DDL):
-- CREATE TRIGGER T18_revision_guard
-- BEFORE UPDATE ON tasks
-- WHEN (
--   (NEW.title IS NOT OLD.title
--    OR NEW.description IS NOT OLD.description
--    OR NEW.assignee IS NOT OLD.assignee
--    OR NEW.tag_id IS NOT OLD.tag_id
--    OR NEW.phase IS NOT OLD.phase
--    OR NEW.backlog_item_id IS NOT OLD.backlog_item_id
--    OR NEW.implementation_ref IS NOT OLD.implementation_ref)
--   AND NEW.revision <> OLD.revision + 1
-- ) OR (
--   NEW.title IS OLD.title
--   AND NEW.description IS OLD.description
--   AND NEW.assignee IS OLD.assignee
--   AND NEW.tag_id IS OLD.tag_id
--   AND NEW.phase IS OLD.phase
--   AND NEW.backlog_item_id IS OLD.backlog_item_id
--   AND NEW.implementation_ref IS OLD.implementation_ref
--   AND NEW.revision <> OLD.revision
-- )
-- BEGIN
--   SELECT RAISE(ABORT, 'revision guard');
-- END;
DROP TRIGGER IF EXISTS T18_revision_guard;--> statement-breakpoint
CREATE TRIGGER T18_revision_guard
BEFORE UPDATE ON tasks
WHEN (
  (NEW.title IS NOT OLD.title
   OR NEW.description IS NOT OLD.description
   OR NEW.implementation_ref IS NOT OLD.implementation_ref)
  AND NEW.revision <> OLD.revision + 1
) OR (
  NEW.title IS OLD.title
  AND NEW.description IS OLD.description
  AND NEW.implementation_ref IS OLD.implementation_ref
  AND NEW.revision <> OLD.revision
)
BEGIN
  SELECT RAISE(ABORT, 'revision guard');
END;
