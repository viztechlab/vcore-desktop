-- Add is_active flag to cowork_assistants (parity with DPCORE assistant toggle).
ALTER TABLE cowork_assistants ADD COLUMN is_active INTEGER NOT NULL DEFAULT 1;
