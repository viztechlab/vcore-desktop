# Database Studio for VCORE Desktop

Research and proposed scope | 2027-01-02 | No product changes

## Recommendation

Add **Database** to VCORE AI Studio. Open **VCORE Local** automatically on first use, bound to the running profile's app database. Start with an explorer, a table browser and a SQL editor that work offline. Add a collapsible Cowork assistant that can explain the same query the user is looking at. Keep the live app database protected. Offer **Open editable copy** for experiments and separate saved connections for real operational work.

Use VCORE Web for document ownership, assistant review and recovery, Beekeeper for the mechanics of working with tables and queries, and Chat2DB for selecting AI context and turning results into diagrams or dashboards. The most valuable first workflow is answering a question about local data without locating a file, configuring a driver or giving an agent unrestricted access.

## Evidence and scope

Static review of the following revisions. The external repositories were shallow-cloned under X:\Projects. This compares source paths and documented behavior. No apps were launched, live user data queried, throughput measured or edition entitlements tested. A dash means no matching implementation was established in the inspected scope. It does not establish product-wide absence. Features can vary by driver, edition and configuration.

| Reference | Revision | What was inspected |
| --- | --- | --- |
| VCORE Website | db5eab68f7 | [Studio page](../../VCORE/apps/web/app/admin/database-studio/page.tsx), adjacent _components, [service](../../VCORE/apps/api/src/modules/database-studio/database-studio.service.ts), controller, [SQL tools](../../VCORE/apps/api/src/modules/ai-cowork/cowork-tools/sql-tools.ts), [operations guide](../../VCORE/docs/database-studio.md) |
| Beekeeper Studio | [0f0ba0b](https://github.com/beekeeper-studio/beekeeper-studio/tree/0f0ba0b990f88e26a2a83b6dff4e8c5e3a2b83c2/apps/studio/src/components) | TabQueryEditor.vue, tableview/TableTable.vue, RowFilterBuilder.vue, TabTableBuilder.vue, sidebar/core, quicksearch, export, backup, saved_connection.ts and src-commercial/backend/handlers |
| Chat2DB Community | [96428d5](https://github.com/OtterMind/Chat2DB/tree/96428d5a6598fc3a78f7fb47553f47ce4e71b02a) | [AI input](../../Chat2DB/chat2db-community-client/src/blocks/AI/components/AIChatInput/mentionSelection.ts), [controllers](../../Chat2DB/chat2db-community-server/chat2db-community-web/src/main/java/ai/chat2db/community/web/api/controller), AiToolServiceImpl, DbDiffServiceImpl, DbImportPreviewServiceImpl, SqliteSqlGuards |
| VCORE Desktop | 0293af06 | Studio navigation, DB startup, settings tools, asset backup, migrations, artifact queries and [Cowork parity](COWORK_TOOL_PARITY.md) |

Use original implementations. Beekeeper distinguishes [GPL and commercial sources](https://github.com/beekeeper-studio/beekeeper-studio/tree/0f0ba0b990f88e26a2a83b6dff4e8c5e3a2b83c2), including commercial import, export and backup handlers. Chat2DB 5.3+ has [additional license conditions](https://github.com/OtterMind/Chat2DB/blob/96428d5a6598fc3a78f7fb47553f47ce4e71b02a/LICENSE). Treat these as design references. Review terms separately before reusing any code or assets.

## Feature decisions

P0 is the first usable local release. P1 adds assisted analysis and editable copies. P2 adds external engines and administration. P3 is optional after usage validates the need. The last column identifies which behavior to carry forward and why.

### Connections, navigation and documents

| Capability | VCORE Web | Beekeeper | Chat2DB | Desktop choice |
| --- | --- | --- | --- | --- |
| First connection | Current app DB via __current__ | Saved connections, SQLite files | Datasources and environments | P0 Web. Resolve the active profile automatically. Never require a path or password for Local. |
| External connections | Admin-configured SQL Server targets | Broad driver support including SQLite, PostgreSQL, MySQL and SQL Server | Pluggable drivers and datasource administration | P1 Beekeeper file picker for SQLite. P2 SQL Server first for VCORE users, then PostgreSQL and MySQL on demand. |
| Connection identity | Connection and database per document | Saved connection model, SSH options | Environment and datasource metadata | P0 Web binding plus persistent target and access badge. P2 named environments, test connection, TLS and secret references. Defer SSH until needed. |
| Object discovery | Explorer, object search and lazy columns | Quick search and entity navigation | Table pins and namespace APIs | P0 Beekeeper quick search across names, expand columns on demand. P1 Chat2DB pins per target. |
| Object inspection | Definitions, indexes, relationships, stats | Table structure and builder | DDL, routines, triggers, views | P0 Web details for tables, views, indexes, triggers and DDL. Hide unsupported object types. |
| Query workspace | Persistent, ordered documents with open/active state | Tabs, favorites, edit history | Saved operations and logs | P0 Web restore drafts and tabs per profile. Add Beekeeper favorites and searchable history. Restore text without rerunning it. |
| SQL files | Drop, import and export .sql, separate chat attachments | Editor and file workflows | AI attachment parsing | P0 Web. Drop into editor opens a draft. A separate explicit action shares content with AI. |
| Lost connection | Running execution registry and result recovery | Transaction/session status | Task and transaction APIs | P0 Web run ID and status on remount. P2 reconcile remote outcomes before offering retry. |

### Query and data work

| Capability | VCORE Web | Beekeeper | Chat2DB | Desktop choice |
| --- | --- | --- | --- | --- |
| SQL editing | CodeMirror MSSQL, table and column completion | SQL editor, quick search, parameter dialog | Formatting and validation APIs | P0 Web editor with SQLite dialect and cached completion. P1 Beekeeper typed bind prompts. Avoid string substitution. |
| Run granularity | F5 selection or whole tab, GO batches | Current, selection, tab, file output | SQL and table execution endpoints | P0 Beekeeper Ctrl+Enter selection or current statement. Preserve Web F5 with explicit scope. Validate every statement. GO only for SQL Server. |
| Results and errors | Multiple grids, Messages, Stop | Results and cancellation UI | DML execution and cell value APIs | P0 Web grids by statement, elapsed time, row count, truncation flag and exact failing statement. Stop must interrupt work. |
| Table browsing | Grid sort and filter on fetched results | Paged table, filter builder, copy view to SQL | Dedicated table execution and count | P0 Beekeeper. Push filters and sorting into SQLite, label page versus full result, show generated SQL. Avoid automatic full counts. |
| Row inspection | Resizable columns and CSV | Cell editor and foreign key metadata | Cell values and table metadata | P0 distinguish NULL, empty text, binary and large integers. P1 open referenced row in new scoped tab. |
| Row mutation | Single-table PK eligibility, pending insert/update/delete, Apply | Key-aware table editor | Generate or copy update SQL | P1 Web staging plus Chat2DB SQL preview. Require reliable unique identity and unchanged original values. Editable copies or authorized external DBs only. |
| Transactions | Same session per batch | Manual commit, rollback, active indicator and keep-alive | Active transaction controller | P1 atomic Apply. P2 Beekeeper manual transactions on dedicated sessions with timeout and close warning. No idle writer on Local. |
| Export | CSV results and SQL files | Export manager and run to file | Copy update and IN values SQL | P0 Web CSV for visible approved data. P1 stream filtered export with scope, estimated size if known, cancel and partial-file cleanup. |
| Import | SQL text ingestion | Import handlers with edition boundaries | CSV, Excel, JSON options, sheets, preview and execute | P1 Chat2DB CSV preview, mapping, type failures and rollback on copy. P2 Excel and JSON. Keep opening a script separate from importing rows. |
| Schema changes | Object definition editing | Visual table builder | DDL and Liquibase-backed DB diff | P2 Beekeeper builder with generated DDL review. P3 Chat2DB source/target comparison. Never auto-apply a diff against Local. |

### AI, analysis and recovery

| Capability | VCORE Web | Beekeeper | Chat2DB | Desktop choice |
| --- | --- | --- | --- | --- |
| Assistant context | Thread binding, active document, reusable contexts | AI shell plugin integration | Table mentions, model selection, attachments | P1 Web target binding plus Chat2DB explicit table chips. Reuse Desktop backends and ChatStage. Show exactly what will leave the device. |
| Understand schema | Relationships, definitions, indexes, search | Entity browser | List sources, databases, schemas and table definitions | P1 Web scoped catalog tools. Resolve mentions to object IDs on one target. Avoid broad schema uploads. |
| Generate and repair SQL | Tab edits, patch, diff, Keep and Revert | Query edit history | Streaming chat and SQL tools | P1 Web review for Generate, Explain, Fix and Optimize. Apply to draft only. Reject stale edits after a tab change or revision conflict. |
| AI execution | Capped read path, separate opt-in sql_execute | AI shell entry point | Query classification and policy-dependent confirmation | P1 preview only by default. Separate approved read with bounded output. Never inherit unrestricted execution from chat settings. |
| Execution plan | Operator tree with estimated and actual metrics | - | SQL validation and execution | P0 Web presentation adapted to SQLite EXPLAIN QUERY PLAN. Show scans, searches and temp sorts. No invented costs or actual rows. |
| Performance | Slow queries, missing indexes and stats via SQL Server | Query workspace | Operation logs | P1 local run timings and plan comparison. P2 Web diagnostics only when driver and privileges support them. |
| Relationship map | Relationship metadata | FK-aware browser | ER info and saved positions | P1 Chat2DB table-centered map with one-hop expansion. Label inferred links separately. P2 saved layouts. |
| Charts and dashboards | - in Studio | Visualize entry point | Chart and dashboard CRUD | P2 Chat2DB chart from a result. P3 saved dashboards with explicit refresh and parameters. No background reruns by default. |
| Backup | Server-side backup, progress, browse, download and history | Engine-specific backup clients | - in reviewed controllers | P0 Desktop portable snapshot plus Web history outside the target DB. Clearly mark sensitive full backups. |
| Restore | Preview files, confirm database, stream progress | Engine-specific restore clients | - in reviewed controllers | P1 inspect backup and open separately. P2 Web preview with controlled offline replacement, recovery copy and rollback. |
| Governance | Admin-only, user history, AI reads excluded from audit | Connection-level settings | Local-first, operation logs, AI policy | P0 Desktop owner scope with separate redacted human and AI events. Profile isolation is required even on a single machine. |

## Proposed working experience

~~~text
VCORE AI Studio  /  Database
VCORE Local  [SQLite] [Read only]   New query   Open file   Backup   Ask AI
Explorer          | Query 1   | cowork_threads | History     | Assistant
  Search objects  | SQL editor or table browser              | Target + context
  Tables          | Run current   Run selection   Plan  Stop | Review SQL diff
  Views           | Results 1   Messages   Plan              | Keep / Revert
  Indexes         | Paged grid and row inspector             | Approve read
  Triggers        | 100 displayed   More available   34 ms   |
~~~

The numbers illustrate UI states. Use a full-width workspace with resizable panels. Collapse the assistant first on narrow windows. Opening a table must leave the SQL draft intact. Use the existing themed Combobox, backdrop dismissal hook and Escape behavior. Do not add a second chat renderer.

1. **Investigate a local issue.** Open Database, search for cowork_threads, inspect permitted columns, sort recent rows and choose Copy view to SQL. Run a selection and inspect the plan. If a field is protected, explain the restriction and offer allowed columns. No AI provider is required.
2. **Ask a question.** Select permitted thread metadata and request a count by day. The assistant sees the chosen schema and dialect. It proposes an aggregate in a new tab. Review the diff, run locally and optionally share only the aggregate. Switching to another connection invalidates the prior approval.
3. **Try a fix.** Choose Open editable copy, review included tables and create a sanitized working database. Stage two edits, review generated SQL and affected keys, then Apply. A conflict rolls back both changes. The copy has a distinct name and no automatic write-back.
4. **Use a company database.** Add SQL Server, test credentials, select a catalog and pin the target to the tab. Show environment and write permissions beside Run. Opening a production tab must never retarget an existing local draft or queued AI request.

## Desktop gaps and implementation boundaries

| Existing code | Reuse | Missing or hazardous |
| --- | --- | --- |
| [ExtensionsHub](../ui/src/components/ExtensionsHub.tsx), [App](../ui/src/App.tsx) | StudioTab, SECTION_META, navigation pills, lazy views, compact ChatStage | Add database to the hub. Extend studioTabReq only for direct launch. Keep state across hub switches. Test navigation overflow and room launch persistence. |
| [UI dependencies](../ui/package.json) | React CodeMirror wrapper and app themes | Add SQL dialect support. Evaluate a virtualized grid against keyboard editing, accessibility and large cells before choosing a dependency. |
| [Configuration](../crates/vcore-core/src/config.rs), [startup](../src-tauri/src/lib.rs) | Running config.db_path, normally data_dir/cowork.db, with VCORE_DB_PATH override | Resolve a logical Local ID in Rust. Never assume a fixed AppData path. Missing file is an error. Invalidate sessions when profile identity changes. |
| [DbPool](../crates/vcore-db/src/lib.rs) | Understand WAL, migration and foreign key behavior | DbPool::open can create files, run migrations, seed defaults and reconcile messages. Never call it to inspect arbitrary files. Do not share its application pool for editor SQL. |
| [Settings tools](../crates/vcore-server/src/settings_tools.rs), [asset files](../crates/vcore-server/src/asset_files.rs) | Migration status and VACUUM INTO followed by pack_backup, including hash-checked external channel asset parts | Extract a shared backup service with progress and cleanup. A raw DB copy can omit WAL changes or asset content. A portable app backup is sensitive and unsuitable as a sanitized sandbox. |
| [Artifact tools](../crates/vcore-tools/src/artifact_tools.rs), [Artifacts panel](../ui/src/components/ArtifactsPanel.tsx) | Existing single-statement parameter and result UX | artifact_db_query targets a slug and slot. Keep its permissions separate. No alias to the app database. |
| [Pairing](../crates/vcore-server/src/pairing.rs) | Existing separation between Tauri and shared HTTP services | The pairing gateway mounts build_http_routes. Prefer main-window-only Tauri commands with owner checks for local DB actions. Do not publish generic SQL through the shared router. |

### Proposed execution contract

- **Target.** Bind profile, connection ID, database, document ID, revision and access mode to each run. The server resolves the target and checks authority again. Web allows explicit tool target over active document over thread. Desktop should require visible confirmation for switching targets. Snapshot the binding at submission, including for background work.
- **Local policy.** Open a dedicated read-only SQLite connection with no create or extension loading. Authorize at the engine boundary using a reviewed table, column, function and metadata allowlist. Deny unapproved PRAGMAs, attached files, writes and side effects. Check views and nested expressions. A SQL prefix test is insufficient. If the driver cannot enforce these controls, limit Local to structured browsing or a sanitized projection until it can.
- **Data scope.** Start with approved operational metadata. Exclude refresh_tokens, api_tokens, external_credentials, cowork_credentials, backend secrets, private message bodies and asset payloads from generic reads and AI. Review new schema objects before enabling them. Avoid returning secrets to the UI even transiently. Protect against opening the active DB through a different path, link or file identity.
- **Session.** Use a bounded worker per active execution or pinned transaction. Return ordered column descriptors and row arrays so duplicate aliases survive. Preserve 64-bit integers, NULL and binary metadata. Bind parameters, quote validated identifiers, use driver-aware statement boundaries and reject ambiguous batches. Avoid splitting strings or trigger bodies on semicolons.
- **Suggested initial limits.** 100 rows per table page, 1,000 rows or 5 MiB per interactive result, 15 seconds per local run and 50 approved rows per AI read. Bound the whole batch as well. Tune with fixtures. Stop and timeout must release the reader promptly without interrupting chat or another tab. Prefer stable keyset paging with a unique tie-breaker. Flag unstable ordering when no key exists.
- **Persistence.** Keep drafts, favorites, pins, run metadata and backup history in a separate protected profile store so a restore cannot erase its own record. Separate deliberate SQL saves from automatic logs. Do not log literal secrets, raw rows, bind values or provider payloads. Provide clear history and configurable retention. Never replay SQL on restart.
- **Editable targets.** Use parameterized DML and verified primary keys, including composite keys. Recheck original values and expected affected counts inside one transaction. Disable edits on ambiguous joins, derived values or missing keys. Show generated SQL and require fresh confirmation if the target changes. Keep production writes opt-in.
- **Recovery.** Separate a full owner-authorized backup from an allowlisted copy for editing. Store backup location, profile, schema version, completion status and integrity outcome. Before restore, validate file and migration compatibility, preview the destination, retain a rollback snapshot, stop all app writers, handle WAL sidecars and reopen under maintenance control. Verify assets and startup before accepting replacement. Do not edit applied migrations.

SQLite references for implementation review include [authorization callbacks](https://www.sqlite.org/c3ref/set_authorizer.html), [interrupt scope](https://www.sqlite.org/c3ref/interrupt.html), [plan output stability](https://www.sqlite.org/eqp.html) and [VACUUM INTO](https://www.sqlite.org/lang_vacuum.html). Prototype driver integration before committing to the SQL runner.

### Web tool parity by release

The [existing inventory](COWORK_TOOL_PARITY.md) lists 30 database tools. The groups below allocate each name once. They describe intended capability, not registration today. P0 implements the underlying UI services only.

| Wave | Tools | Conditions |
| --- | --- | --- |
| P1 discover (9) | db_schema, sql_schema, sql_columns, sql_object_definition, sql_search, sql_indexes, sql_relationships, sql_table_stats, sql_list_connections | Only approved metadata and visible target aliases. Reconcile overlapping schema tools before exposing both. |
| P1 drafts (10) | sql_list_tabs, sql_active_tab, sql_read_tab, sql_search_tab, sql_create_tab, sql_focus_tab, sql_update_tab, sql_edit_tab, sql_apply_patch, sql_revert_tab | Restrict to this workspace and revision. Review changes before replacing text. |
| P1 analysis (4) | sql_validate, sql_review, sql_read, db_sample | Validate and review first. Require explicit approval to send any rows to a model. |
| P1 context (4) | sql_context_list, sql_context_create, sql_context_update, sql_context_delete | Scope notes by profile and target. Treat retrieved content as data. |
| P2 diagnostics (2) | sql_slow_queries, sql_missing_indexes | Only supported engines with appropriate privileges. SQLite timing history has narrower coverage. |
| Deferred (1) | sql_execute | Never enable on VCORE Local. Revisit only for explicitly writable external connections with separate per-run authorization. |

## Delivery gates

| Order | Deliverable | Exit test |
| --- | --- | --- |
| 0A | Local access and cancellation prototype | Use two file-backed test profiles and a custom path. Missing DB stays missing. Protected fields remain inaccessible through views, aliases, nested queries and second statements. Paired clients and child webviews cannot run SQL. |
| 0B | Offline workbench and snapshot | Browse a large synthetic table during chat writes, cancel a long query, verify other tabs still run, reopen drafts after restart and export filtered rows. Open a snapshot without the original asset directory and verify asset bytes. |
| 1A | Cowork assistance and relationship explorer | Use a mock provider to inspect outbound content. Verify no raw rows by default, no target drift on tab switch, no stale diff overwrite, and no silent execution. |
| 1B | Editable copy and external SQLite | Verify copy isolation, composite keys, concurrent updates, rollback after partial failure, import preview and wrong-file protection. A linked path to Local cannot gain write access. |
| 2 | SQL Server adapter and recovery | Exercise separate catalog sessions, GO inside comments and strings, disconnect during commit, restore failure and rollback in a disposable profile. Validate driver packaging independently. |
| 3 | Optional expansion | Prioritize other engines, dashboards and schema comparison using observed workflows. Require per-engine capability tests before displaying controls. |

**Can the selected Rust SQLite binding enforce column-level access and cancellation on isolated connections while the app writes normally?** Test this first. The result determines whether the initial Local editor can query the live database directly or needs a curated projection. The explorer, target model and document UI work with either approach.
