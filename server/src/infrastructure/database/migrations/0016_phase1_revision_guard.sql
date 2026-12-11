-- 0016: revision invariant only (no tables, no columns). T18 makes the
-- revision bump atomic with the bump-matrix change at the store boundary.
CREATE TRIGGER T18_revision_guard
BEFORE UPDATE ON tasks
WHEN (
  (NEW.title IS NOT OLD.title
   OR NEW.description IS NOT OLD.description
   OR NEW.assignee IS NOT OLD.assignee
   OR NEW.tag_id IS NOT OLD.tag_id
   OR NEW.phase IS NOT OLD.phase
   OR NEW.backlog_item_id IS NOT OLD.backlog_item_id
   OR NEW.implementation_ref IS NOT OLD.implementation_ref)
  AND NEW.revision <> OLD.revision + 1
) OR (
  NEW.title IS OLD.title
  AND NEW.description IS OLD.description
  AND NEW.assignee IS OLD.assignee
  AND NEW.tag_id IS OLD.tag_id
  AND NEW.phase IS OLD.phase
  AND NEW.backlog_item_id IS OLD.backlog_item_id
  AND NEW.implementation_ref IS OLD.implementation_ref
  AND NEW.revision <> OLD.revision
)
BEGIN
  SELECT RAISE(ABORT, 'revision guard');
END;
