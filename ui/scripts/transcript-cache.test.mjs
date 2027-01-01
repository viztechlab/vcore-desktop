import assert from 'node:assert/strict';
import { TranscriptCache } from '../src/lib/transcript-cache.ts';
for (const count of [100, 1000, 10000]) {
  const cache = new TranscriptCache();
  let records = Array.from({ length: count }, (_, i) => ({ id: String(i), rev: i + 1, content: 'x'.repeat(300) }));
  let sent = 0;
  const source = async (known, limit) => {
    const set = new Set(known);
    const pending = records.filter((r) => !set.has(r.rev));
    const rows = pending.slice(-limit);
    sent += rows.length;
    return {
      rows,
      order: (pending.length > rows.length ? rows : records).map((r) => [r.id, r.rev]),
      more: rows.length < pending.length,
    };
  };
  let first = 0;
  const start = performance.now();
  const all = await cache.load('one', 'test', source, (rows) => (first = rows.length));
  assert.equal(all.length, count);
  assert.equal(first, 20);
  assert.equal(sent, count);
  const cold = performance.now() - start;
  records = records.slice(1);
  records[3] = { ...records[3], rev: count + 1, content: 'edited' };
  const now = performance.now();
  const delta = await cache.load('one', 'test', source);
  assert.equal(delta.length, count - 1);
  assert.equal(delta[3].content, 'edited');
  assert.equal(sent, count + 1);
  console.log({ count, first, coldMs: cold, deltaMs: performance.now() - now, changed: 1 });
  await cache.load('two', 'test', source);
  assert.equal(sent, count * 2);
}
