import assert from 'node:assert/strict';
import {
  createDripState,
  initialSeed,
  snapStreamBoundary,
  stepDrip,
  syncDripArrival,
} from '../src/lib/stream-drip.ts';

// --- Markdown-safe boundaries -------------------------------------------------
{
  const text = 'hello **bold';
  const cut = snapStreamBoundary(text, text.length, false);
  assert.ok(cut <= 6, `bold opener should hold the partial word (got ${cut})`);
  assert.ok(!text.slice(0, cut).includes('**'));
}

{
  const text = 'hello **bold** world';
  const cut = snapStreamBoundary(text, 12, false); // inside **bold**
  assert.equal(cut <= 6, true);
}

{
  const text = 'run `npm install` now';
  const cut = snapStreamBoundary(text, text.length - 6, false);
  assert.ok(!text.slice(0, cut).includes('`'), `partial inline code held (got ${JSON.stringify(text.slice(0, cut))})`);
  const complete = snapStreamBoundary(text, text.length, false);
  assert.equal(complete, text.length);
}

{
  const text = 'see [docs](https://example.com/a';
  const cut = snapStreamBoundary(text, text.length, false);
  assert.ok(cut <= 4, `partial link held at [ (got ${cut})`);
  const doneText = 'see [docs](https://example.com/a)';
  const done = snapStreamBoundary(doneText, doneText.length, false);
  assert.equal(done, doneText.length);
}

{
  const text = 'look ![alt text';
  const cut = snapStreamBoundary(text, text.length, false);
  assert.ok(cut <= 5, `partial image held at ! (got ${cut})`);
}

{
  const text = '| a | b |\n| --- | --- |\n| 1 |';
  const cut = snapStreamBoundary(text, text.length, false);
  assert.ok(!text.slice(0, cut).includes('| 1 |'), 'partial table row held until newline');
  const release = snapStreamBoundary(text, text.length, true);
  assert.equal(release, text.length, 'quiet release lifts the table hold');
}

{
  const text = '```ts\nconst a = 1;\n```\n';
  const cut = snapStreamBoundary(text, text.length, false);
  assert.ok(cut <= text.length);
  const openFence = '```ts\nconst a = 1;';
  assert.equal(snapStreamBoundary(openFence, openFence.length, false), openFence.length, 'code inside an open fence streams');
}

{
  const text = 'a\u{1F600}b';
  const cut = snapStreamBoundary(text, 2, false);
  assert.equal(cut, 1, 'surrogate pair is never split');
}

// --- Initial seed & drip pacing ----------------------------------------------
{
  assert.equal(initialSeed('hello world'), 5);
  assert.equal(initialSeed(''), 0);
  const heading = initialSeed('## Fixed the bug');
  assert.ok(heading > 0 && heading <= '## Fixed the bug'.length);
}

{
  const full = 'The quick brown fox jumps over the lazy dog. '.repeat(4);
  const state = createDripState('The', 0);
  let now = 0;
  let revealed = 0;
  let last = state.shown;
  let prevShown = -1;
  let steps = 0;
  const chunk = Math.ceil(full.length / 8);
  for (let idx = 0; idx < 8; idx++) {
    const arrived = full.slice(0, Math.min(full.length, (idx + 1) * chunk));
    now += 0.064;
    syncDripArrival(state, arrived, now);
    for (let f = 0; f < 4; f++) {
      now += 0.016;
      const changed = stepDrip(state, arrived, true, now);
      assert.ok(state.shown >= last, 'reveal is monotonic');
      assert.ok(state.shown <= arrived.length, 'reveal never passes arrived text');
      assert.ok(changed === (state.shown !== last) || !changed);
      last = state.shown;
      steps++;
    }
    revealed = state.shown;
  }
  assert.ok(steps > 0);
  assert.ok(Number.isFinite(state.rate) && state.rate > 0);
  // Finish the turn: drain must reach the full text within ~90 ms.
  let done = false;
  for (let f = 0; f < 12 && !done; f++) {
    now += 0.016;
    stepDrip(state, full, false, now);
    done = state.phase === 'done' && state.shown === full.length;
  }
  assert.ok(done, `drain should finish quickly (shown ${state.shown}/${full.length})`);
  assert.equal(state.shownText, full);
  assert.ok(revealed <= full.length);
  assert.ok(prevShown < 0);
}

{
  // Long snapshot on mount must not replay old text.
  const long = 'x'.repeat(400);
  const state = createDripState(long, 0);
  assert.equal(state.shown, long.length);
}

console.log('stream-drip tests passed');
