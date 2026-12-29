# Bundled remote-workspace builder

This folder is the self-contained snapshot used by **Settings -> Remote Workspaces -> Agent only ->
Generate agent** in VCORE Cowork Desktop. It is shipped inside the app bundle as
`remote-workspace-builder/` and copied to `<data_dir>/remote-workspace-builder/` on demand, so a
fresh install does **not** need the VCORE web repository, a sibling `DPCORE` checkout, or
`VCORE_DPCORE_SOURCE`.

## What is included

- `scripts/build/build-agent.js`, `build-convert-worker.js`, `convert-prebuilds.js` and
  `scripts/convert-worker/entry.js` - copied from the VCORE web `scripts/` tree.
- `apps/desktop/remote-workspace/` - the remote-workspace client/agent source (no `node_modules`,
  `vendor`, `convert`, `dist`, or caches). `package-lock.json` is kept so npm installs exact
  versions.
- `apps/api/src/common/external-runtimes.ts`,
  `apps/api/src/modules/ai-cowork/cowork-tools/pdf-raster.ts`,
  `apps/api/src/modules/ai-cowork/cowork-tools/conversion/**`, and
  `apps/api/src/modules/reporting/engine/libreoffice-converter.ts` - the sources bundled into the
  client conversion worker (`convert.js`).
- `tools/artifact-runtime/{db.js,node-guard.js,node-packages.json,slot.js}` (copied by
  `sync-artifact-slot.js`), `tools/audio-capturer/audio_sniffer-x64.dll`, and
  `powershell-script/setup-console-reclaim.ps1` for the Windows portable EXE build.
- `package.json` - the minimal root dependency set needed to bundle the conversion worker and
  build agents. It is installed into `<data_dir>/remote-workspace-builder/node_modules` on the
  first Generate agent click (same for `apps/desktop/remote-workspace/node_modules`). Nothing is
  installed into the app install directory.

## Updating from Cowork web

When the web repo changes the agent/builder, refresh this snapshot from `<cowork-web-checkout>`
(copy the same paths, excluding generated `node_modules`/`vendor`/`convert`/`dist`/caches). Keep
`package.json` versions aligned with the root/API `package.json` versions in `VCORE` when a new
dependency is added. `scripts/download-default-music` logic is separate in
`crates/vcore-server/src/music_defaults.rs`.
