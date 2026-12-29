// Asset path constants for the vendored ONLYOFFICE Document Server tree.
// See scripts/vendor-onlyoffice.js for how apps/web/public/office/ is built.
//
// SINGLE SOURCE OF TRUTH for the office version: OFFICE_VERSION / OFFICE_HASH
// below. To bump the editor, change these two lines then run
// `npm run vendor:office` and restart the web server. Everything else
// (APP_ROOT, BUILD_VERSION, cache-bust query, vendor script VER_DIR) derives
// from them - no other file needs a manual version edit.

/** ONLYOFFICE DocumentServer version (matches the .deb tag, no "v" prefix). */
export const OFFICE_VERSION = '9.4.0';

/** Build hash postfix (cache-buster dir suffix: `${OFFICE_VERSION}-${OFFICE_HASH}`). */
export const OFFICE_HASH = '1';

/** Versioned asset root (web-apps/, sdkjs/, fonts/). NOTE: no "v" prefix -
 *  api.js's extendAppPath injects "/<version>-<hash>" into editor URLs and
 *  skips the injection only when that exact segment is already present. */
export const APP_ROOT =
    `/office/${OFFICE_VERSION}-${OFFICE_HASH}`;

/** DocsAPI bootstrap script (creates window.DocsAPI). */
export const API_JS = '/web-apps/apps/api/documents/api.js';

/** Preload document (loads fonts + sdkjs in a hidden iframe). */
export const PRELOAD_HTML = '/web-apps/apps/api/documents/preload.html';

/** x2t WASM converter root (plain on disk, gzip via Next). */
export const X2T_BASE = '/office/x2t/';

/** OnlyOffice build version string reported to the editor. */
export const BUILD_VERSION = OFFICE_VERSION;
export const BUILD_NUMBER = 10;
