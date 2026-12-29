const { strictEqual: eq } = require('node:assert');
const { buildSync } = require('esbuild');
const js = buildSync({
  entryPoints: [require.resolve('../src/lib/mergeDraft.ts')],
  bundle: true,
  write: false,
  platform: 'node',
  format: 'cjs',
}).outputFiles[0].text;
const exp = {};
new Function('module', js)(exp);
const { mergeDraft: m } = exp.exports;
eq(m('a\nb\nc', 'A\nb\nc', 'a\nb\nC'), 'A\nb\nC');
eq(m('a\nb\nc', 'A\nb\nc', 'a\nB\nc'), 'A\nB\nc');
eq(m('a\nb\nc', 'a\nB\nc', 'a\nX\nc'), null);
eq(m('a\nb\nc', 'a\nc', 'a\nB\nc'), null);
eq(m('a\nb\nc', 'a\nc', 'a\nb\nC'), 'a\nC');
eq(m('a\nb', 'a\nx\nb', 'a\ny\nb'), null);
eq(m('a\nb', 'x\na\nb', 'a\nb\ny'), 'x\na\nb\ny');
eq(m('a', 'a', 'b'), 'b');
eq(m('a', 'b', 'b'), 'b');
console.log('9 draft merge cases passed');
