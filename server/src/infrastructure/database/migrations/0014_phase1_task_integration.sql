ALTER TABLE `tasks` ADD `backlog_item_id` integer REFERENCES backlog_items(id) ON DELETE restrict;--> statement-breakpoint
-- T5: a linked task must belong to the backlog item's project. T5a covers
-- INSERT; T5b covers UPDATE, so both relinking and moving a linked task to
-- another project abort.
CREATE TRIGGER T5a_tasks
BEFORE INSERT ON tasks
WHEN NEW.backlog_item_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM backlog_items WHERE id = NEW.backlog_item_id AND project_id = NEW.project_id
  )
BEGIN
  SELECT RAISE(ABORT, 'task backlog item belongs to another project');
END;
--> statement-breakpoint
CREATE TRIGGER T5b_tasks
BEFORE UPDATE ON tasks
WHEN NEW.backlog_item_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM backlog_items WHERE id = NEW.backlog_item_id AND project_id = NEW.project_id
  )
BEGIN
  SELECT RAISE(ABORT, 'task backlog item belongs to another project');
END;
