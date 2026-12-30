# Third-Party Notices

VCORE Cowork Desktop is MIT-licensed (see [LICENSE](LICENSE)). The components below are bundled with, or distributed alongside, this project under their own licenses. Their copyright notices and license texts are included in the repository next to the components (per-skill `LICENSE`/`OFL.txt` files, EmulatorJS license files copied at build time by `ui/scripts/emulator.mjs`, and in-place credits on individual assets).

If you redistribute a build of this app, keep these notices with it. For the full per-package inventory of routine dependencies, consult `ui/package-lock.json` and `Cargo.lock` (or run `cargo about generate licenses`).

## Bundled skill packs

| Component | Source | License |
| --- | --- | --- |
| Taste Skill 2.6 (`skills/builtin/design-taste-frontend`, `taste-copywriting`) | Leonxlnx/taste-skill | MIT - `LICENSE` in each folder |
| web-quality-skills (`skills/builtin/antislop-human`, `antislop-ui`) | Addy Osmani | MIT - `LICENSE-web-quality-skills` in each folder |
| Fonts shipped inside the design-taste skill (Familjen Grotesk, Figtree, Instrument Sans, Public Sans, Anton, Bricolage Grotesque, Jost, Newsreader, and others) | Google Fonts / respective designers | SIL Open Font License 1.1 - `OFL.txt` next to each font |

## Emulation (arcade room)

The arcade room bundles [EmulatorJS](https://emulatorjs.org/) (`@emulatorjs/emulatorjs` 4.2.3) and ~30 libretro cores (`@emulatorjs/core-*` 4.2.3, e.g. `fceumm`, `mgba`, `snes9x`, `genesis_plus_gx`, `fbneo`, `mame2003_plus`, `melonds`, `pcsx_rearmed`, `mupen64plus_next`). Each core keeps its upstream license (MIT, GPL-family, and others depending on the core); `ui/scripts/emulator.mjs` copies every core's license file into the build output (`ui/public/emulator/licenses/`). **GPL-family cores carry copyleft obligations for the cores themselves** - keep their notices and source offers with any redistribution of those binaries.

## Data snapshots

| Component | Source | License |
| --- | --- | --- |
| Model catalog snapshot `crates/vcore-core/catalog/provider-models.json` | [models.dev](https://models.dev) | MIT (data) - credited in `crates/vcore-core/src/catalog.rs`; provider logo SVGs keep their in-file copyright headers |

## Bundled & on-demand external runtimes

| Component | Source | License | Distribution |
| --- | --- | --- | --- |
| **OpenCode CLI** (`opencode-cli.exe`) | [sst/opencode](https://github.com/sst/opencode) | MIT | Staged at build time by `scripts/ensure-opencode-cli.ps1` (git-ignored) and bundled in Windows release packages to power the local free OpenCode backend. |
| **Node.js** (`artifact-node/node.exe`) | [nodejs/node](https://github.com/nodejs/node) | MIT | Bundled runtime for local Artifacts execution. |
| **ONLYOFFICE Document Server & `onlyoffice-x2t-wasm`** | [ONLYOFFICE/DocumentServer](https://github.com/ONLYOFFICE/DocumentServer), [cryptpad/onlyoffice-x2t-wasm](https://github.com/cryptpad/onlyoffice-x2t-wasm) | **GNU AGPLv3** | Not committed to git; fetched on demand when the user enables the client-side Office editor (`src-tauri/src/office_editor.rs`, `scripts/vendor-onlyoffice.cjs`). Subject to AGPLv3 terms and upstream source availability. |
| **OfficeCLI** (`officecli`) | [iOfficeAI/OfficeCLI](https://github.com/iOfficeAI/OfficeCLI) | Apache-2.0 | Optional external CLI (detected on `PATH` or downloaded on demand by remote-workspace scripts; not bundled in this repo). |
| **whisper.cpp** (via `whisper-rs`) | [ggerganov/whisper.cpp](https://github.com/ggerganov/whisper.cpp) | MIT | Local speech-to-text engine; model weights are downloaded on demand by the user. |

## Bundled binaries (remote-workspace builder)

| Component | Location | Notes |
| --- | --- | --- |
| `audio_sniffer-x64.dll` (system-audio capture filter) | `resources/remote-workspace-builder/tools/audio-capturer/` | Prebuilt binary shipped with the remote-workspace agent builder. Verify the upstream license/terms before redistributing builds that include the builder snapshot. |
| `vcore-task-runner.exe` | `tools/task-runner/` | First-party helper binary built from this repository. |

## Behavioural references

The following projects influenced behaviour/UX and are acknowledged in the README (except for the unmodified `opencode-cli.exe` binary staged at build time as noted above, no source code from them is vendored in this repository): [OpenCode](https://github.com/sst/opencode), [OpenChamber](https://github.com/btriapitsyn/openchamber), [AionUI](https://github.com/iOfficeAI/AionUi), [OpenSky](https://github.com/RebornQ/opensky).

## Routine dependencies (summary by family)

- **Frontend (`ui/package.json`)**: React 19, Vite 8, TypeScript, Tailwind CSS 4, CodeMirror 6 packages, `@xterm/xterm` + addons, `socket.io-client`, `react-markdown`/`remark-gfm`, `lucide-react`, `jszip`, `docx-preview`/`pptx-preview`, `pdfjs-dist` (MPL-2.0 - see its in-package license), `playwright-core` (Apache-2.0), `@e965/xlsx`, `qrcode`.
- **Rust workspace (`Cargo.toml`/`Cargo.lock`)**: Tauri 2, Axum 0.7, SQLx (SQLite), Tokio, `socketioxide`, `rustls`, `reqwest`, `serde`, `portable-pty`, `ignore`/`grep`, `notify`, `russh`/`russh-sftp`, `mediasoup`, `whisper-rs` (bindings - see upstream), and related crates. Exact versions and licenses are pinned in `Cargo.lock`.
