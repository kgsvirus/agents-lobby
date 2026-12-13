-- #8: retrospective actions are deletable through the audited route. The T11
-- trigger aborted every delete, which made a silent-delete guard but also made
-- the route impossible; the deletion is now audited as the
-- sprint.retro_action.deleted event published with it. The review and
-- retrospective records keep T6/T8: they stay immutable.
DROP TRIGGER `T11_retro_actions`;
