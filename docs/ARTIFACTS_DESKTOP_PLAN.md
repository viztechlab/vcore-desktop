# Cowork Artifacts on Desktop

Static audit and implementation proposal, December 26, 2026. This document does not yet state that the feature has passed runtime tests.

## References and conclusions

The experience of creating, trying, releasing, sharing and rolling back an app can be made the same as on Cowork web. Link availability depends on the machine running the app. On local desktop, the app stops when the host exits or the PC shuts down. An always-on internet link needs another host that stays running.

The checkout X:/Projects/DPCORE (a1b590e) does not have the Artifacts module being looked for. The working reference is X:/Projects/VCORE (HEAD 3a39811d5f), compared against the VCORE-DESKTOP working tree (HEAD 30bc42a). The production site version has not been verified. The following web paths are relative to VCORE.

| Area | Comparison source |
| --- | --- |
| Contracts, limits and testing | `docs/contributing/artifacts.md`, especially sections 4, 8, 14–19 and 23 |
| Gallery, dialog, detail controls | `apps/web/app/ai/cowork/artifacts/page.tsx` and `[slug]/page.tsx` below it |
| Registry, permissions and lifecycle | `apps/api/src/modules/ai-cowork/artifacts/` containing the cowork-artifact, artifact-runtime, artifact-build, artifact-proxy and artifact-egress-guard services |
| AI commands | `apps/api/src/modules/ai-cowork/cowork-tools/artifact-tools.ts` and `database/sql/ai-seed/skills/artifact-builder.sql` |
| Local and remote processes | `tools/artifact-runtime/` and `apps/desktop/remote-workspace/server.js` |

## What happens now

| Area | Desktop at the time of the audit | Testable target |
| --- | --- | --- |
| Gallery | `ExtensionsHub.tsx` around line 1500 offers a title and an alias, creates HTML, then Open, Release, Share, Delete. A list failure can appear as an empty list. | Search, All, My Artifacts, Shared with me, Archived, All (Admin) according to permission, thumbnail, owner, type, Dev and Live separated. Errors have Retry. |
| Location | `crates/vcore-workflow/src/artifacts.rs` always writes to the data dir with desktop scope. | Choose My workspace or the user's chat folder. Store the real location when created, including on a remote host. Moving a chat does not move the app. Protect folders containing active artifacts from reset. |
| Creation | The API accepts the node kind but only renames the entry to index.js. The built-in starter is still HTML. | Blank, CRUD, API, Landing. Manifest, README, app/, db/migrations/ and ignore for output. The template determines kind and entry. One folder and one workspace Git history. |
| Preview | `ext_routes.rs` only handles GET /a/:alias, which reads a single file as HTML. | Dev at /a/internal/<slug>/, Live at /a/<slug>/ or an alias. Support subpaths, binary assets, API and SSE. Preview in an isolated iframe and Open in the browser. |
| Release | UPDATE on the metadata turns on public_enabled. The resolver opens the working file without checking release, public or grant in that function. The UI uses publicEnabled as the Released label. | Release produces a fixed snapshot. Anonymous publication is arranged separately. Drafts are never served over Live. There is no proof yet that the current host is reachable from the internet. |
| Permissions | The generic ShareDialog already accepts an artifact. The SQL list does not filter by owner. The release and delete handlers only accept an ID and state. | Identity checks on the server for list, detail, every operation and preview requests, including assets and paired access. Revocation of access applies to the next request. |
| Data | The 0001_init.sql migration already has data_entry, desired_state, auto_start, release, alias history, archive and grant. The DTO only carries part of it. | Dev and Live SQLite separated. Status, migration, Dev reset, backup and manual cleanup. Data entry changes apply to the currently running slot. |
| Deletion | DELETE removes the row without cleaning up the folder. | Archive as the default, Restore and explicit purge. Duplicate produces a new identity without grants, public links, user data or release history by default. |
| AI | There are not yet 20 artifact executors in the desktop registry. | Schema, results, permissions and errors as on the web. The AI can test Dev before offering Release. |

## Recommended design decisions

1. Keep the Studio → Artifacts entry point. Separate the gallery and the detail page from ExtensionsHub. Preserve filters, scroll position and the active slug when returning from a chat or restarting. Add Open folder and Copy path for desktop. Use the existing Explorer and editor. Chat keeps using the same ChatStage.
2. The detail page shows identity, location, Dev and Live status, and the Start, Stop, Preview, Copy link, Build and Release actions. Below it, show diagnostics that can open a file and line, per-slot logs, version, database, thumbnail, alias, sharing and archive. Management controls follow server permissions. Use Combobox, useBackdropDismiss and Escape per the desktop rules.
3. The UI and the tools call the same Rust service. Separate the registry and workspace resolution, process manager, build, release, DB and proxy. Keep the ID-based API adapter for the old UI, and use stable slugs for tools and URLs. Create a DTO mapping table before replacing the client. Every action receives the actor identity from the session, including on the Pairing Gateway.
4. Reuse slot.js, node-guard.js, db.js and node-packages.json. The hashes of the four files in resources/remote-workspace-builder/tools/artifact-runtime match the web version. src-tauri/tauri.conf.json includes the builder. Identical files do not yet prove that Node, the compiler, dependencies and process permissions work on a clean installation.
5. Bundle Node compatible with node:sqlite, backup and --permission along with TypeScript and the allowed packages. Pin the versions and check them when building the installer. Run without a shell, without npm install per artifact, with a minimal environment, a dynamic loopback port and termination of the whole process tree when the host exits. Test Windows process restrictions before enabling Node for untrusted code. If the runtime fails, HTML remains available and Node shows the cause.
6. Separate the content origin from the UI and the administrative API. The iframe uses the sandbox allow-scripts allow-forms without allow-same-origin. Also apply isolation when opened directly in a browser. Do not send host cookies, pairing tokens, workspace credentials or Tauri access to the app process. Restrict static files to the allowed content, check paths including Windows junctions, and block access to data, logs, configuration and private source. Test the outbound connection policy and resource limits.
7. Distinguish local links, links for paired devices and public links. Local links are private by default. Show the link destination and the dependency on an active host. Paired links use a gateway address reachable by the device. Public links require a release and a hosting path that is deliberately enabled. Do not expose the desktop API as a consequence of Release. For internet access, consider a content-only gateway or a remote host once the deployment requirements are clear.

## Implementation order and completion criteria

### 0. Freeze the reference behaviour

- Capture sample web responses for create, list, detail, status, build error, share, failed release, rollback and archive. Prepare fixtures for multi-asset HTML, Node CRUD, a broken build, a failed migration and an offline remote. Record the results per actor and per access path.
- Verify discrepancies between the document and the code. The document says owner-only, whereas canManage in cowork-artifact.service.ts also recognizes global admins and team owners/admins. The Dev proxy still checks visibility. Test each action with a regular session, a grant and a signed link. Do not grant all admin actions from a single flag.
- The document mentions a single dataEntry, but the public proxy only accepts GET/HEAD and rate limits. Follow the proxy behaviour for anonymous access and test that read requests do not cause writes. The contract mentions a commit SHA, while the local release service writes releasedCommit null. Keep it nullable and use a content hash, without creating a commit automatically.

### 1. Registry, migration and permissions

- Inventory old rows, missing folders, invalid entries and folders without rows in read mode. Back up metadata and files before migrating. Read the old layout through an adapter, then migrate each artifact idempotently. Do not overwrite old folders, silently move source, or delete orphans.
- UUID v7 is time-prefixed. The first six characters used for the slug can now be identical for two identical titles. Because files are written before INSERT, the second attempt can overwrite the first entry. Use a random suffix, unique reservation and an exclusive staging folder. On failure, clean up only the files belonging to that operation. Escape the title in the HTML starter.
- Keep valid old slugs and aliases. Validate collisions across slugs, active aliases, history and internal route names. Old aliases redirect to the new one without losing the subpath. Ambiguous aliases go into a repair list.
- Old releases have no snapshot to reconstruct the original version. Mark them as needing review, keep private access to the source, and ask for a new release before sharing. Do not treat old public_enabled values as publication consent. Report affected links before rollout.
- Passes if migrating twice produces the same state, two concurrent creates do not overwrite each other, and a second user cannot modify the artifact through its ID directly.

### 2. One complete HTML flow

- Create the gallery, detail page, target picker and HTML templates. Dev reads app/ and reloads after save. Live reads a static snapshot. Make sure MIME, URLs with slashes, CSS, images, scripts and relative links are correct. Local HTML can be served by Rust without a Node process if it passes the same fixtures.
- Lock mutations per artifact. Copy the input to staging, excluding data, logs, .git, node_modules and previous build output. Validate size and assets, create a hash, test the entry, and activate the pointer atomically. Keep the last three releases, protect the active version, and allow rollback without touching the source. Restore the pointer if the process stops during the swap.
- Passes if an A → B change is immediately visible in Dev, Live stays A after a restart, a failed release stays A, a successful release becomes B, and a rollback returns to A while Dev stays B. All of this can be done in private mode.

### 3. Node, lifecycle and SQLite

- Build TypeScript separately with output in .vcore-build and diagnostics of file, line, column, severity, message. Lint without emit. Dev coalesces bursts of saves and restarts only after a successful build. Live builds from the snapshot, starts the candidate on a temporary port, checks GET / for at most 5 seconds, then switches the target and stops the old process.
- Store desired_state separately from the actual status and from auto_start. Apply a 30-minute sleep, a single wake for concurrent requests, wait 8 seconds and then 503 with Retry-After. Limit crash restarts to three in two minutes. A manual Stop is still honoured after a desktop restart. Rotate logs at 1 MB × 2 per slot. Test Windows sleep/resume and shutdown without orphan processes.
- Use @vcore/db. The Live app.db sits outside the snapshot. app.dev.db is copied from Live at initialization and on explicit reset. Apply migrations in order, back up before a Live migration, and support status and manual backup cleanup. Data entry changes reload the policy of the active slot. Test write queries through the app and the agent.
- Rolling back the app does not restore the schema or the DB contents. Test candidate migrations on a copy first. For incompatible changes, hold writes during the cutover and prepare backup recovery before reopening writes. Do not declare the old version healthy just because the process is still alive.
- Passes if CRUD works on a clean Windows machine without a global Node, Dev data does not enter Live, Live data survives across releases, and a failed migration does not lose transactions.

### 4. Agent integration

Connect them gradually as each service becomes ready. All names in the table use the `artifact_` prefix.

| Group | Name after the prefix |
| --- | --- |
| Registry and access | template_list, list, create, update, share, duplicate, delete |
| Build and diagnostics | build, lint, dev_start, dev_stop, status, logs |
| SQLite | db_status, db_query, db_migrate, db_reset_dev |
| Publication | release, releases, rollback |

- Port the artifact-builder guide and examples of tool results. Follow tool_search discovery, assistant policies and chat permissions. Ask/Plan only accept read operations. Evaluate db_query based on the operations the backend actually allows. Do not introduce a free-form shell command.
- The acceptance scenario from chat is creating an inventory from the CRUD template, editing the source through file tools, linting, building, starting Dev, checking the page and data operations, fixing errors, then releasing on the user's instruction. Make sure the chat reports the correct slot link and does not change sharing.

### 5. Sharing, remote and distribution

- Enable Live grants for allowed recipients. Test revocation on an open tab, an expired token, an old alias, a private window, subresource access and public restrictions. Distinguish permission to open the app from permission to view workspace files.
- Use the remote adapter for named actions on server.js. Verify protocol version, runtime capabilities, build, logs, DB, HTTP/SSE proxy, timeouts and reconnect. Files and the DB stay on the remote host. Do not run a local copy when the host is offline. WebSocket is not part of the initial target.
- Test the installer and upgrades with paths containing spaces and Unicode, offline mode, two paired devices, closing the desktop and restarting. Measure startup time, idle RAM, installer size and snapshot disk usage. Run the repo's Rust and UI gates, modal interaction tests including dragging outside, and a smoke test of the Tauri release build.

## Product decision priorities

**The first milestone** is private HTML from chat through rollback with complete UI and permissions for that flow. Run a small Node packaging test early so installer obstacles are known before the gallery work is finished. **The second milestone** covers Node, CRUD, lifecycle and all local tools. **The third milestone** covers paired, remote and external publication if available. Every milestone needs a direct comparison with the web before it is labelled equivalent.

Improvements once the basic flow is stable include an indicator of changes since the last release based on hash, a summary of file and migration changes before Release, links from diagnostics to the editor, and disk usage per artifact with an estimate of reclaimable space. Defer a new editor, other language runtimes and free package installation so as not to duplicate components or change the web contract.
## Desktop implementation notes, December 26, 2026

The audit section above records the condition before the changes. The implementation is in `ui/src/components/ArtifactsPanel.tsx`, `crates/vcore-server/src/artifacts.rs`, `crates/vcore-tools/src/artifact_tools.rs` and `resources/artifacts/manager.cjs`. The server uses a single Node manager process on demand. Communication goes over stdin/stdout, with a request ID and a separate queue per app. Rust handles the session, workspace target, links and proxy. The manager process uses the desktop SQLite directly. This decision avoids creating a second registry for local source.

| Area | Implementation and limits |
| --- | --- |
| Registry | Four starters, owner from the session, local workspace and thread, slug with a random suffix, alias and redirect history. Legacy HTML can be copied to a new draft. Manual review is required for legacy Node, colliding aliases or orphan folders. |
| Developer | Isolated preview with an iframe sandbox and CSP, a four-hour temporary link, basic HTML lint, TypeScript, Node rebuild and an HTML watcher. The preview is served through the desktop router. A separate network origin and a full OS sandbox are not yet available. Run trusted source only. |
| Release | Snapshot, validation before the swap, three versions, code rollback, archive, restore, purge with slug confirmation. The hash is computed while copying the source. The Live DB stays outside the snapshot. Test migrations on a copy and add a candidate health check for new migrations on an existing DB. Code cutover and DB migration are not yet a single transaction. Manual backup remains important before destructive schema changes. |
| Runtime | Node and TypeScript ship in the Tauri resources. HTML also uses a Node slot so reload behaviour follows the web. 30-minute idle, local auto start, crash retry, log rotation, a V8 old space limit of 256 MB for the managed child. This limit does not cover the whole process RAM. |
| Access | Owners manage, grant recipients open Live. Admins get the audit view. There is no management by team admins on a shared workspace. Public access is GET and HEAD only on a reachable host. The limit of 120 requests per minute is shared per artifact. The pairing gateway still requires device authorization. No tunnel is created automatically. |
| Remote | Choose the remote in the gallery. Requires a new Windows workspace EXE, the /api/artifact/desktop endpoint and the artifact-desktop resource. The old agent must be rebuilt. Source, database and snapshots stay on the destination host. The remote registry per folder is loaded when accessed. There is not yet cross-account sharing, remote public links or SSH for Artifacts. |
| Agent | All 20 names are available through the registry. Write tools are only for the Agent with a host callback. db_query is also restricted to the Agent. Team threads and guest channels do not get that callback. Tools use slugs and the desktop schema. |
| Extras | Pin, Recent for the runtime session, Copy path, Open folder on Windows, a Fix with AI draft for the origin chat, uploading or capturing a local Live thumbnail via Edge, storage size, change indicator, a three-size preview, read-only Dev queries, JSON export/import of local source up to 1 MB and 500 files. Export excludes databases, releases, logs and dotfiles. Review the source before sharing it. |
| Outside the tested result | Production parity, installation on a clean PC, multiple paired devices and a physical remote, prolonged crashes or sleep, external AI models, and CPU/RAM comparison with the website. There is not yet a permanent Windows shortcut, an integrated editor from a diagnostics line, a CPU/RAM resource monitor, or per-file diff history. |

### Repeatable tests

- `node scripts/test-artifacts.cjs` uses a temporary database, four starters, two releases and a rollback, access denial as well as grant revocation, archive, restore, purge, export/import and simulated migration or health check failures. Add `--capture` for headless Edge or `--packaged` for files in target/release.
- `powershell -ExecutionPolicy Bypass -NoProfile -File scripts\cargo-env.ps1 test -p vcore-server --lib artifact_tools_run_in_the_chat_workspace` runs the registry with a Rust callback and a temporary database on disk.
- `node scripts/test-artifact-ui.cjs` requires a vcore-server debug build, Vite, Edge and free ports 5174/8789. The test runs the server, the remote adapter through a local HTTP mock and the UI with synthetic data.
- Do not copy the EXE on its own. Keep the artifacts, artifact-node, agent-modules, remote-workspace-builder folders and the other Tauri resources next to the EXE. When testing runtime changes with a release binary, make sure the staging output contains the latest version.

### Notes for maintainers

- A remote workspace can be bound through remote_threads without a workspace_key starting with remote. Do not fall back to the personal folder when the connection or binding is missing.
- The sandboxed iframe sends Origin null and does not send the `SameSite=Lax` cookie on subresources/POST. The CSRF exception in `lib.rs` is only for `/a/`, and the `pairing_auth_middleware` exception in `pairing.rs` is only for tokenized `/a/(internal/)?<slug>/<uuid>/...` paths (ticket validation, TTL and revocation are still enforced in `artifacts::proxy`). Do not add `allow-same-origin`.
- Public and old-alias redirects in `artifacts::proxy` preserve the subpath and the query string (`/a/<alias>/<subpath>?...`).
- On Windows, wait for the candidate process to exit before cleaning up a failed snapshot. Otherwise EPERM can mask a health check error.
- The web API starter answers 404 at the root. Probe /health for that case.
