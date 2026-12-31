---
name: vcore
description: Configure and troubleshoot VCORE Cowork Desktop itself. Use for active profile paths, AI providers, device settings, automation, skill setup, SQLite backups, migrations and maintenance.
---

# VCORE Cowork Desktop

For a bare /vcore, offer setup, provider checks, automation, skills, pairing and database health. Do not change anything without a requested outcome.

## Locate the active installation

In a local Agent chat, discover vcore_setup_guide and vcore_settings with tool_search. Read the relevant guide topic and inspect vcore_settings with action=list. Use action=get, area=installation for the running executable, active data directory, database, skills and memory paths. Treat those as authoritative. Portable upgrades, separate profiles, VCORE_DATA_DIR and VCORE_DB_PATH can put them in different locations.

The usual Windows database is %LOCALAPPDATA%\VCORE\CoworkDesktop\data\cowork.db. The skills store is next to the database. A workspace .skills folder contains materialized copies. Keep application settings separate from project files. If the host tool is unavailable in a shared or remote chat, explain the local Settings route. Never substitute another profile or bypass tool permissions.

## Configure settings

Use vcore_settings with action=list on the relevant area, then get by id. Change only requested fields with update. Read back the target and report what was verified. Check the area index for profile, users, provider-groups, mail, downloads, notifications, mode and remote-workspaces. Pair devices via /pair. Let the user handle one-time pairing codes. A network mode change can disconnect this session.

For providers read vcore_setup_guide section ai-backends. Identify an existing provider by endpoint, modelId and name before creating. Use area=providers, action=create with data containing name, providerType, modelId and any required baseUrl and apiType. Set useFullUrl only for a complete request endpoint. Leave isDefault and fallbackBackendIds alone unless requested. For multiple models sharing an endpoint inspect provider-groups. Test the requested provider by id when authorized to contact it. Check hasApiKey or hasOAuth, never echo keys or dump credentials. Use Settings > AI Backends for new secrets and OAuth. Omit unchanged secrets on updates. A first provider requires setup in the UI if there is no working agent yet.

Use automation for timers, schedules and jobs. List before editing. Use /theme with a palette description for a preview and Settings > Appearance for manual changes. To save a learned procedure use area=skills, action=create with name, description and content. Keep it opt-in.

## Database operations

Get area=database for migration status. Before data repair create a consistent snapshot with action=run, area=database, data={"operation":"backup"}. The backup contains private data. Keep it local. Check area=maintenance before an explicitly requested WAL sweep (action=run, area=maintenance). A sweep also soft-deletes failed messages older than 90 days. Disclose that effect before running it. It does not back up or upgrade the schema.

Use the settings and automation APIs for supported data changes so encryption and validation stay intact. Schema upgrades run when the new desktop opens the profile. In a source checkout add a new numbered migration under crates/vcore-db/migrations and test against an isolated copy. Never edit applied migrations or _sqlx_migrations. For unsupported repairs identify target rows, scope and rollback first. Do not modify a live database directly or replace the database of the running agent. Verify integrity and migration status after recovery.
