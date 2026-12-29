/**
 * Copy the artifact runtime next to `server.js`.
 *
 * Three files travel together, because the slot runner refuses to start a
 * `kind: node` artifact without the guard and its policy:
 *
 *   tools/artifact-runtime/slot.js             -> artifact-slot.js
 *   tools/artifact-runtime/node-guard.js        -> node-guard.js
 *   tools/artifact-runtime/node-packages.json   -> node-packages.json
 *
 * The guard keeps its name: `slot.js` resolves it as `node-guard.js` beside
 * itself, so a renamed copy would silently fail at start.
 *
 * The desktop app runs the SAME runner as the API host: one source, two hosts,
 * no fork. electron-builder packages an explicit file list, so the copies have
 * to exist before `dist` runs - wiring this into the `dist` script is what keeps
 * the bundled runtime from silently drifting from the source.
 *
 * Run: node scripts/sync-artifact-slot.js
 */
const fs = require('fs');
const path = require('path');

const sourceDir = path.resolve(__dirname, '..', '..', '..', '..', 'tools', 'artifact-runtime');
const destDir = path.resolve(__dirname, '..');
const files = [
    { from: 'slot.js', to: 'artifact-slot.js' },
    { from: 'node-guard.js', to: 'node-guard.js' },
    { from: 'node-packages.json', to: 'node-packages.json' },
    { from: 'db.js', to: 'db.js' },
];

for (const file of files) {
    const src = path.join(sourceDir, file.from);
    if (!fs.existsSync(src)) {
        console.error('artifact runtime source not found: ' + src);
        process.exit(1);
    }
    const dest = path.join(destDir, file.to);
    fs.copyFileSync(src, dest);
    console.log(file.to + ' <- tools/artifact-runtime/' + file.from + ' (' + fs.statSync(dest).size + ' bytes)');
}
