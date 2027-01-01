import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';

const [base, id, n] = process.argv.slice(2);
const auth = process.env.BENCH_AUTH;
const browser = await chromium.launch({ channel: process.env.VCORE_TEST_BROWSER || 'chrome' });
try {
  const page = await browser.newPage({ extraHTTPHeaders: auth ? { Authorization: auth } : {} });
  await page.route(base + '/bench', (route) => route.fulfill({ contentType: 'text/html', body: '<main></main>' }));
  await page.goto(base + '/bench');
  await page.unrouteAll();
  for (const limit of [20, 100]) {
    const samples = [];
    for (let run = 0; run < 23; run++) {
      const result = await page.evaluate(
        async ({ opencode, id, limit }) => {
          const root = document.querySelector('main');
          root.replaceChildren();
          await new Promise(requestAnimationFrame);
          const start = performance.now();
          const response = await (opencode
            ? fetch('/api/session/' + id + '/message?order=desc&limit=' + limit)
            : fetch('/api/ai-cowork/threads/' + id + '/message-sync', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ known: [], limit, window: limit }),
              }));
          if (!response.ok) throw new Error(String(response.status));
          const bytes = await response.arrayBuffer();
          const data = JSON.parse(new TextDecoder().decode(bytes));
          const rows = opencode ? data.data.reverse().map((m) => m.text) : data.rows.map((m) => m.content);
          const fetched = performance.now();
          for (const text of rows) {
            const item = document.createElement('article');
            item.textContent = text;
            root.append(item);
          }
          const height = root.offsetHeight;
          return {
            read: fetched - start,
            layout: performance.now() - start,
            height,
            bytes: bytes.byteLength,
            older: data.older,
            indices: rows.map((t) => Number(t.split(' ')[0])),
          };
        },
        { opencode: !!auth, id, limit },
      );
      assert.deepEqual(
        result.indices,
        Array.from({ length: limit }, (_, i) => Number(n) - limit + i),
      );
      assert.ok(result.height);
      if (!auth) assert.equal(result.older, Number(n) > limit);
      if (run >= 3) samples.push(result);
    }
    const pct = (field, p) =>
      samples
        .map((s) => s[field])
        .sort((a, b) => a - b)
        [Math.ceil(p * samples.length) - 1].toFixed(2);
    console.log(
      auth ? 'OpenCode' : 'VCORE',
      n,
      limit,
      'bytes',
      samples[0].bytes,
      'read p50 ms',
      pct('read', 0.5),
      'layout p50/p95 ms',
      pct('layout', 0.5),
      pct('layout', 0.95),
    );
  }
} finally {
  await browser.close();
}
