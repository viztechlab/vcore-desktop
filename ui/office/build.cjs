const { buildSync } = require('esbuild');
const path = require('node:path');
buildSync({
  absWorkingDir: __dirname,
  entryPoints: { host: 'host.tsx', converter: 'x2t.worker.ts' },
  outdir: path.resolve(process.argv[2]),
  platform: 'browser',
  bundle: true,
  minify: true,
  target: 'es2022',
  define: { 'process.env.NODE_ENV': '"production"' },
});
