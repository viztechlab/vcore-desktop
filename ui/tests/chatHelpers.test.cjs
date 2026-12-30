const assert = require('node:assert/strict');
const { test } = require('node:test');
const { buildSync } = require('esbuild');
const { resolve } = require('node:path');

const bundle = buildSync({
  stdin: {
    contents: "export * from './serial'; export * from './array-order'; export * from './escaped-names';",
    resolveDir: resolve(__dirname, '../src/lib'),
  },
  platform: 'node', bundle: true, write: false,
});
const helpers = {};
new Function('module', bundle.outputFiles[0].text)(helpers);
const { sortedCopy, reversedCopy, findLastMatching, escapedNames } = helpers.exports;

test('Mention patterns match the longest literal name, including regex punctuation', () => {
  const names = ['a', 'a.b', 'a+b', '[me]', '(hi)', 'x|y', 'foo?', 'a.b/c', 'hello$', ''];
  const alternatives = escapedNames(names).join('|');
  assert.equal(new RegExp(alternatives).exec('a.b/c hello')[0], 'a.b/c');
  const exact = new RegExp('^(?:' + alternatives + ')$');
  for (const name of names) assert.equal(exact.test(name), Boolean(name));
  assert.equal(exact.test('azb'), false);
});

test('Ordering preserves source arrays, tie order and last matching message identity', () => {
  for (let n = 0; n < 100; n++) {
    const rows = Object.freeze(Array.from({ length: n }, (_, id) => ({ id, rank: (id * 13) % 7 })));
    const compare = (a, b) => a.rank - b.rank;
    assert.deepEqual(sortedCopy(rows, compare), [...rows].sort(compare));
    assert.deepEqual(sortedCopy(new Set(rows), compare), [...rows].sort(compare));
    assert.deepEqual(reversedCopy(rows), [...rows].reverse());
    const matches = row => row.rank === 3;
    assert.equal(findLastMatching(rows, matches), [...rows].reverse().find(matches));
  }
});

test('Chunk operations run in order and stop at the first failed write', async () => {
  const { chunkOffsets, forEachSerial } = helpers.exports;
  assert.deepEqual([...chunkOffsets(0, 3)], []);
  assert.deepEqual([...chunkOffsets(9, 3)], [0, 3, 6]);
  assert.throws(() => [...chunkOffsets(4, 0)], RangeError);
  const calls = [];
  await assert.rejects(forEachSerial(chunkOffsets(10, 3), async offset => {
    calls.push(offset);
    await Promise.resolve();
    if (offset === 6) throw new Error('Write rejected');
    calls.push('done');
  }), /Write rejected/);
  assert.deepEqual(calls, [0, 'done', 3, 'done', 6]);
});
