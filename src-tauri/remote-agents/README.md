Agent artifacts are NOT bundled with the desktop app (they are hundreds of MB).
Generate them on demand from Settings -> Remote Workspaces -> Agent only ("Generate agent"),
which builds locally from the builder source bundled in the app
(resources/remote-workspace-builder -> <data_dir>/remote-workspace-builder, npm dependencies
installed there automatically on first use) and stores the verified artifacts in the app
data dir: <data_dir>/remote-agents.

Only Node.js 22+ and npm are needed on the build computer; no DPCORE/VCORE checkout or
VCORE_DPCORE_SOURCE is required.

You can also pre-generate them with scripts/stage-remote-agents.ps1, which now writes to the
same app data dir. Binary releases stay outside Git.
