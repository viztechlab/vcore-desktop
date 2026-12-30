-- Optional user note captured when a todo is completed, reopened or deleted
-- from the chat card / rail panel (cowork web parity: the note is shown to
-- the agent through the thread notes and to the user on the todo row).
ALTER TABLE cowork_todos ADD COLUMN note TEXT;
ALTER TABLE cowork_todos ADD COLUMN note_by TEXT;
