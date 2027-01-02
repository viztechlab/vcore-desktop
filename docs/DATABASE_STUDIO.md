# Database Studio

Open **VCORE AI Studio > Database** in the main Desktop window. The Database entry is unavailable in a paired browser. In **Local** and **Join** modes, Studio always opens your own personal local profile database (`My Personal DB` in Join mode - never the remote Host's database). In **Host** mode, opening the Host database requires the Host administrator's access token.

## Local workflow

The default connection, **VCORE Local** (or **My Personal DB** when joined to a Host), uses the active local profile's SQLite database with full read access to all tables, columns, views, indexes, triggers, and metadata. Open a table or run the initial Thread activity SQL with `Ctrl+Enter` (selection or statement at cursor) or `F5` / `Ctrl+Shift+Enter` (all statements in the tab). Stop interrupts local work on its own connection. Interactive grid results default to 10,000 rows per page (configurable `100`-`50,000`, 32 MiB cap); use **Export > Stream full query to file** to stream up to 500,000 rows directly from Rust to disk (CSV, JSON, JSONL, or SQL `INSERT`). SQL text has a 1 MiB limit.

- **Open editable copy** creates a full working copy of your local SQLite database under the profile's `database-studio` folder using SQLite's online Backup API (preserving all tables, columns, views, indexes, triggers, and foreign keys). A copy has no synchronization or write-back to the live app database.
- **Backup & Restore** (available for every database variant) opens a 3-tab manager (**Backup**, **Restore**, **History**) with an inline folder/file browser and direct **Download** to your PC via the native Save As dialog:
  - **SQL Server**: native `BACKUP DATABASE` (optional compression & `RESTORE VERIFYONLY`) / `RESTORE DATABASE` with `xp_dirtree` host browser, `RESTORE FILELISTONLY` plan preview, `sys.master_files` collision checks, optional `.mdf`/`.ldf` overrides, and local or remote `OPENROWSET(BULK)` chunked download.
  - **PostgreSQL & MySQL families**: automatically uses `pg_dump`/`pg_restore`/`psql` (supporting `.sql` and custom `.dump` archives) or `mysqldump`/`mysql` when installed, with a built-in pure-Rust SQL dump and restore fallback when CLI tools are absent.
  - **SQLite & Microsoft Access**: SQLite uses WAL-safe online Backup API + `PRAGMA integrity_check`; Microsoft Access (`.accdb` / `.mdb`) verifies the Jet/ACE header and performs atomic file backup/restore; both create an automatic pre-restore safety copy before overwriting.
  - **VCORE Local**: creates portable profile snapshots (`VACUUM INTO` + channel assets) with one-click Download and safe **Restore copy** (live app DB is never overwritten in-place).
  - **ODBC**: logical SQL dump and script restore.
- Use the plus button next to the connection picker to add an existing SQLite file or paste a connection URL (`postgres://`, `mysql://`, `mssql://`, `sqlite://`). Enable writes explicitly for SQLite files. Changes run in one transaction per batch (or inside an explicit manual transaction via **Begin TX** / **Commit** / **Rollback**).

## Grid, filtering, inline editing and navigation

- **Compact virtualized grid**: defaults to compact 25px rows (toggleable to 30px cozy rows) with auto-measured, drag-resizable columns, column visibility/pinning, row virtualization, right-aligned tabular numbers, and distinct badges for `NULL`, booleans, and binary cells.
- **Filtering & sorting**: clicking column headers on paged tables pushes `ORDER BY` into SQL. **Where** opens a multi-condition `AND`/`OR` filter builder (`=`, `!=`, `>`, `<`, `>=`, `<=`, `LIKE`, `NOT LIKE`, `IN`, `IS NULL`, `IS NOT NULL`, `BETWEEN`) with a toggle to raw SQL `WHERE` mode. The quick filter input filters loaded rows locally.
- **Staged inline editing**: on writable tables with primary keys, double-click any cell to edit inline, stage new rows (`+ Row`), or mark rows for deletion via right-click. Dirty cells are highlighted until you click **Preview SQL**, **Apply changes**, or **Discard**. Predicates use cross-dialect `IS NULL` / `=` matching.
- **Context menu & FK jump**: right-click any cell to copy as value, `SQL INSERT`, `SQL UPDATE`, `SQL IN (...)`, JSON, Markdown, or CSV; inspect formatted JSON/text in a detail dialog; filter by cell value; or jump directly to the referenced foreign-key row.
- **Quick Search (`Ctrl+P` / `Ctrl+K`)**: fuzzy search across tables, views, stored procedures, functions, saved queries, and connections. Pin frequently used objects to the top of Explorer.

## Connections, pooling, routines and security

The searchable picker groups connection presets by transport. Remote connections reuse pooled Rust sessions (`PgPool`, `MySqlPool`, and a persistent Windows .NET SQL Server/ODBC worker) instead of re-handshaking on every query.

| Transport | Choices | Catalog & Features |
| --- | --- | --- |
| SQLite | Local, working copy, file | Tables, views, indexes, triggers, columns (PK/nullable/default), FKs, manual TX (writable copies/files), parameterized binds, streaming export |
| PostgreSQL protocol | PostgreSQL, CockroachDB, Redshift, YugabyteDB, Aurora PostgreSQL, Neon, Supabase | Pooled sessions, tables, views, **stored procedures & functions** (with params & DDL), indexes, triggers, PKs, FKs, manual TX, SSH tunnel, streaming export |
| MySQL protocol | MySQL, MariaDB, TiDB, Aurora MySQL, SingleStore | Pooled sessions, tables, views, **stored procedures & functions**, indexes, triggers, PKs, FKs, manual TX, SSH tunnel, streaming export |
| SQL Server | SQL Server, Azure SQL | Persistent Windows .NET SQL worker with pooling, tables, views, **stored procedures & functions**, indexes, triggers, PKs, FKs, Windows or SQL auth, SSH tunnel, streaming export |
| Microsoft Access | Microsoft Access (`.accdb`, `.mdb`) | Windows 64-bit DSN-less ODBC / ACE OLE DB worker (no manual DSN setup), tables, views/queries, columns, primary keys, indexes, optional encrypted DB password, atomic backup/restore/download |
| ODBC | Other Windows 64-bit DSNs | Persistent Windows ODBC worker; metadata and SQL support vary by driver |

- **Stored procedures & functions**: listed under **Procedures** and **Functions** in Explorer. Click any routine to inspect parameters, return type, and source DDL, or click **Generate CALL / EXEC** to open an execution template in a SQL tab.
- **Encrypted passwords**: opt in to **Remember password** to encrypt credentials with AES-256-GCM using the profile's master key in `data_dir/database-studio/studio_state.db`. Passwords are never written to browser `localStorage` or command lines.
- **Environment tags & SSH tunnels**: tag connections as `LOCAL`, `DEV`, `STAGING`, or `PROD` (Prod displays a top warning accent). Optional OpenSSH local port-forwarding tunnels route traffic through a bastion host.
- **Manual transactions**: writable SQLite files/copies, PostgreSQL, and MySQL support **Begin TX**, keeping a pinned session open until **Commit** or **Rollback** (auto-rolled back after 15 minutes of inactivity or connection close).
- **Bind parameters**: queries containing `:name`, `@name`, `$1`, or `?` prompt for typed values (`string`, `number`, `boolean`, `null`).

## Schema tools, import/export, BI and Cowork AI

- **Persistence**: tabs, saved queries, pinned objects, ER diagram positions, BI dashboards, and searchable query history persist in `data_dir/database-studio/studio_state.db` per profile and administrator (no 5 MiB browser storage limit).
- **Interactive ER Diagram**: pan/zoom canvas with draggable table cards, Bezier FK arrows, 1-hop neighborhood focus, auto-layout, saved positions, and SVG export.
- **Structural Schema Diff**: compares tables, columns, and routines between two connections and generates reviewable `CREATE TABLE` / `ALTER TABLE` migration SQL drafts.
- **Table Designer**: create new tables or alter existing tables (columns, types, `NOT NULL`, `DEFAULT`, PKs, indexes) with live DDL preview.
- **Smart Import Wizard**: opens `.sql` drafts or imports CSV, JSON, JSONL, and multi-sheet Excel files with column mapping, numeric/boolean inference, and empty-as-`NULL` options.
- **BI Charts & Dashboards**: Bar, Horizontal Bar, Line, Area, Pie/Donut, Scatter, and KPI summary views with `SUM`/`AVG`/`COUNT`/`MIN`/`MAX` aggregation and persistent per-connection dashboards (manual refresh only).
- **AI assistant & Database Studio tools**: the AI assistant panel opens by default (and persists your layout - Explorer/AI open states plus splitter widths and editor height - per profile). It runs in Agent mode with 20 dedicated `sql_*` tools scoped exclusively to active Database Studio sessions (never exposed in normal Chat, Room, or Team threads):
  - Read-only discovery & analysis: `sql_schema`, `sql_columns`, `sql_object_definition`, `sql_relationships`, `sql_indexes`, `sql_search`, `sql_table_stats`, `sql_list_connections`, `sql_review`, `sql_validate`, `sql_explain`, `sql_read`, `sql_list_tabs`, `sql_active_tab`.
  - Live editor & execution: `sql_create_tab`, `sql_update_tab`, `sql_edit_tab`, `sql_focus_tab`, `sql_revert_tab`, and `sql_execute` (prompts for approval in Ask/Auto permission modes; updates the SQL editor and executes queries directly into the results grid when permission is set to **Allow All**).

## Maintenance

Keep commands behind the main WebView label and server-side mode checks. The pairing gateway shares the HTTP router; never register a generic SQL route on that router. Never open an arbitrary database with `DbPool::open`.

Run `powershell -ExecutionPolicy Bypass -NoProfile -File scripts\cargo-env.ps1 test -p vcore-server database_studio` for Rust unit coverage and `node scripts/database-studio.test.mjs` from `ui/` for Playwright UI coverage.
