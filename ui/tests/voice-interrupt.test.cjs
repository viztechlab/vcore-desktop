// Real Chat voice overlay, fake microphone and a deliberately slow agent.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { build } = require('esbuild');
const { chromium } = require('playwright-core');

test('Chat interrupts thinking via Space, button and loud speech without closing the mic', async t => {
  const bundle = await build({
    stdin: {
      loader: 'tsx', resolveDir: path.resolve(__dirname, '..'),
      contents: `
        import { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { VoiceModeOverlay } from './src/components/VoiceModeOverlay';
        import { sanitizeVoiceTranscript, setVoicePrefs } from './src/lib/voice-engine';
        window.clean = sanitizeVoiceTranscript;
        window.voicePrefs = setVoicePrefs;
        function Fixture() {
          const [busy, setBusy] = useState(false);
          return <VoiceModeOverlay threadId="fixture" messages={[]} liveTools={{}} isStreaming={busy}
            capabilities={{ sttAvailable:true, liveBackends:[], ttsBackends:[], sttBackends:[] }}
            onSend={() => { window.requests++; setBusy(true); }}
            onStop={async () => { window.stops++; setBusy(false); }}
            onClose={() => { window.exited = true; }} />;
        }
        createRoot(document.body).render(<Fixture/>);
      `,
    },
    bundle: true, write: false, jsx: 'automatic', format: 'iife',
    define: { 'import.meta.env': '{}', 'process.env.NODE_ENV': '"production"' },
  });
  const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || 'chrome',
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  let transcript = 'Test request';
  await page.route('**/*', route => {
    const url = route.request().url();
    if (url === 'http://127.0.0.1:8789/') return route.fulfill({contentType:'text/html', body:'<body></body>'});
    if (url.endsWith('/voice/transcribe')) return route.fulfill({json:{ text:transcript, mode:'local_whisper' }});
    return route.abort();
  });
  await page.goto('http://127.0.0.1:8789/');
  await page.evaluate(() => {
    window.requests = window.stops = 0;
    localStorage.setItem('vcore.voicePrefs.v1', JSON.stringify({
      sttEngine:'local_whisper', ttsEngine:'system', voiceModeEngine:'cascaded', vadSilenceMs:600, soundCues:false
    }));
    AnalyserNode.prototype.getByteTimeDomainData = data => data.fill(window.loud ? 176 : 128);
  });
  await page.addScriptTag({content:bundle.outputFiles[0].text});
  const loud = value => page.evaluate(v => { window.loud = v; }, value);
  const interrupt = page.getByTitle('Interrupt assistant (Space)');
  for (let i=1; i<=3; i++) {
    await loud(true);
    await page.getByText('Hearing you…', {exact:true}).first().waitFor();
    await page.waitForTimeout(650);
    await loud(false);
    await interrupt.waitFor();
    assert.equal(await page.evaluate(() => window.requests), i);
    if (i===1) await page.keyboard.press('Space');
    if (i===2) await interrupt.click();
    if (i===3) await loud(true);
    await page.waitForFunction(n => window.stops === n, i);
    await interrupt.waitFor({state:'hidden'});
  }
  await page.getByText('Hearing you…', {exact:true}).first().waitFor();
  assert.ok(!await page.evaluate(() => window.exited));
  assert.deepEqual(await page.evaluate(() => [
    '[suara kecil]', '(Selamat tinggal)', '[suara kecil] [Selamat tinggal] (suara kecil)',
    'Selamat tinggal.', 'suara kecil', '[musik] buka Chrome', 'test [file]'
  ].map(window.clean)), ['', '', '', 'Selamat tinggal.', 'suara kecil', 'buka Chrome', 'test']);
  transcript = '[suara kecil] [Selamat tinggal]';
  await page.evaluate(() => {
    const now = Date.now;
    window.offset = 0;
    Date.now = () => now() + window.offset;
    window.voicePrefs({ idleMinutes:1 });
  });
  await page.waitForTimeout(600);
  await loud(false);
  await page.getByText('Listening…', {exact:true}).first().waitFor();
  assert.equal(await page.evaluate(() => window.requests), 3);
  await page.evaluate(() => { window.offset += 48000; });
  await page.getByRole('button', {name:/Stay connected/}).click();
  await page.waitForTimeout(1200);
  await page.evaluate(() => { window.offset += 20000; });
  await page.waitForTimeout(1200);
  assert.ok(!await page.evaluate(() => window.exited));
  await page.evaluate(() => { window.offset += 45000; });
  await page.waitForFunction(() => window.exited);
  assert.equal(await page.evaluate(() => window.requests), 3);
  assert.deepEqual(errors, []);
});
