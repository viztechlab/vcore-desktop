# Migrations

Every `*.sql` file in this folder is applied ONCE, in filename order, when a
slot starts (dev and live). The applied names live in `_vcore_migrations`
inside the artifact database, and this README is never executed.

The schema belongs here, not in `app/server.ts`: a `CREATE TABLE` in code
runs on every start and drifts from a database that was created fresh.

## Example (`001-users.sql`)

```sql
CREATE TABLE IF NOT EXISTS users (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    name       TEXT    NOT NULL,
    email      TEXT    NOT NULL UNIQUE,
    created_at TEXT    NOT NULL DEFAULT CURRENT_TIMESTAMP
);
```

Rules:

- One file per change, numbered: `001-users.sql`, `002-add-phone.sql`.
- Never edit a file that has already been applied; add a new one.
- A failing migration aborts the start, so the old release keeps serving.
