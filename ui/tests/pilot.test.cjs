// Run after npm run build. All traffic stays on loopback. Chrome generates fake mic input.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require('playwright-core');
const { Server } = require('socket.io');

test('Pilot bar submits via Enter and Send, streams synthetic audio, stops and recovers', async t => {
  const dist = path.resolve(__dirname, '../dist');
  const idle = { status: 'idle', epoch: 1, liveActive: false };
  const commands = [];
  const interrupts = [];
  let nativeInterrupted = false;
  let slow = false;
  let work = null;
  const chunks = [];
  const transcriptions = [];
  let nativeStarts = 0;
  const settings = {enabled:true, liveConversation:true, conversationEngine:'auto', providerId:'gemini', voiceMode:'local-whisper', voiceLanguage:'id'};
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost').pathname;
    if (url.includes('edge') && url.includes('voices')) {
      res.writeHead(200, {'Content-Type':'application/json'});
      res.end('[]');
      return;
    }
    if (url === '/api/ai-cowork/voice/capabilities') {
      res.writeHead(200, {'Content-Type':'application/json'});
      res.end(JSON.stringify({ liveBackends:[{id:'gemini'}],sttAvailable:true,ttsAvailable:false,ttsBackends:[],sttBackends:[] }));
      return;
    }
    if (url === '/api/ai-cowork/voice/transcribe') {
      let raw = '';
      req.on('data', data => { raw += data; });
      req.on('end', () => {
        transcriptions.push(JSON.parse(raw));
        setTimeout(() => {
          res.writeHead(200, {'Content-Type':'application/json'});
          res.end(JSON.stringify({text:'scroll down',mode:'local_whisper'}));
        }, 600);
      });
      return;
    }
    if (!url.startsWith('/api/pilot/')) {
      const file = path.resolve(dist, url === '/' ? 'index.html' : '.' + url);
      if (!file.startsWith(dist + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
        res.writeHead(404).end();
        return;
      }
      res.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : file.endsWith('.css') ? 'text/css' : 'text/html');
      fs.createReadStream(file).pipe(res);
      return;
    }
    let raw = '';
    req.on('data', data => { raw += data; });
    req.on('end', () => {
      const payload = JSON.parse(raw || '{}');
      let out = idle;
      switch (url.slice('/api/pilot/'.length)) {
        case 'settings':
          out = { settings };
          break;
        case 'state':
          out = work ?? idle;
          break;
        case 'interrupt':
          if (payload.epoch === 2) {
            assert.equal(payload.round, 4);
            nativeInterrupted = true;
            out = { ...idle, epoch:2, liveActive:true, status:'listening', statusText:'Interrupted' };
            break;
          }
          interrupts.push(payload.epoch);
          out = { ...idle, epoch: payload.epoch + 1, statusText:'Interrupted' };
          work = null;
          cowork.emit('pilot:state', { payload: out });
          break;
        case 'run':
          commands.push(payload.input);
          if (slow) {
            work = { ...idle, epoch:commands.length * 2, status:'working', statusText:'Looking at screen…' };
            cowork.emit('pilot:state', { payload: work });
            const snapshot = work;
            setTimeout(() => {
              res.writeHead(200, { 'Content-Type': 'application/json' });
              res.end(JSON.stringify(snapshot));
            }, 450);
            return;
          }
          out = { ...idle, status: 'done', statusText: 'Scroll sent' };
          break;
        case 'live/start':
          nativeStarts++;
          assert.equal(payload.providerId,'gemini');
          assert.equal(payload.voice, 'Aoede');
          out = { status: 'listening', statusText: 'Live', liveActive: true, liveInputRate: 24000, epoch: 2 };
          break;
        case 'live/audio':
          chunks.push(payload);
          out = { ok: true };
          break;
        case 'stop':
          out = { ...idle, epoch: 3 };
          break;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(out));
    });
  });
  const sockets = new Server(server);
  const cowork = sockets.of('/cowork');
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => sockets.close());
  const browser = await chromium.launch({
    channel: process.env.CHROME_CHANNEL || 'chrome',
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
  });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 460, height: 112 } });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const origin = 'http://127.0.0.1:' + server.address().port;
  await page.route('**/*', route => route.request().url().startsWith(origin + '/') ? route.continue() : route.abort());
  await page.addInitScript(() => {
    window.__VCORE_PILOT_WINDOW__ = 'bar';
    window.playCount = 0;
    localStorage.setItem('vcore.voicePrefs.v1',JSON.stringify({ttsEngine:'edge_neural',liveVoice:'Aoede',vadSilenceMs:600,soundCues:false}));
    window.spoken = [];
    window.cancelCount = 0;
    speechSynthesis.cancel = () => { window.cancelCount++; };
    speechSynthesis.speak = utter => {
      window.spoken.push(utter.text);
      setTimeout(() => utter.onend?.(), 5000);
    };
    AnalyserNode.prototype.getByteTimeDomainData = function(data) { data.fill(window.loud ? 176 : 128); };
    const start = AudioBufferSourceNode.prototype.start;
    AudioBufferSourceNode.prototype.start = function(...args) {
      window.playCount++;
      return start.apply(this, args);
    };
  });
  await page.goto(origin);
  const input = page.locator('input');
  await input.fill('scroll down');
  await input.press('Enter');
  await page.getByPlaceholder('✓ Scroll sent').waitFor();
  await input.fill('scroll up');
  await page.locator('button[title^="Run (Enter)"]').click();
  await input.fill('');
  const waitFor = async condition => {
    for (let i = 0; i < 60 && !condition(); i++) await new Promise(resolve => setTimeout(resolve, 100));
    assert.ok(condition());
  };
  await waitFor(() => commands.length === 2 && cowork.sockets.size > 0);
  assert.deepEqual(commands, ['scroll down', 'scroll up']);
  await page.setViewportSize({ width:460, height:504 });
  await page.getByTitle('Quick Pilot settings').click();
  await page.getByLabel('Voice output engine', {exact:true}).getByText('Edge Neural (Free)').waitFor();
  await page.getByLabel('Speech-to-Text engine', {exact:true}).getByText('Local Whisper').waitFor();
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('vcore.voicePrefs.v1')).language), 'id-ID');
  await page.getByLabel('Mic sensitivity', {exact:true}).click();
  await page.getByText('High', {exact:true}).click();
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('vcore.voicePrefs.v1')).vadSensitivity), 'high');
  const peer = await page.context().newPage();
  await peer.goto(origin + '/api/pilot/settings');
  await peer.evaluate(() => {
    const key = 'vcore.voicePrefs.v1';
    localStorage.setItem(key, JSON.stringify({...JSON.parse(localStorage.getItem(key)), vadSensitivity:'low',ttsEngine:'system',sttEngine:'backend',sttBackendId:'fixture',language:'en-US'}));
  });
  await page.getByLabel('Mic sensitivity', {exact:true}).getByText('Low').waitFor();
  await page.getByLabel('Voice output engine', {exact:true}).getByText('System Voices').waitFor();
  await page.getByLabel('Speech-to-Text engine', {exact:true}).getByText('AI Backend').waitFor();
  await page.getByLabel('Speech-to-Text engine', {exact:true}).click();
  await page.getByText('Local Whisper', {exact:true}).click();
  await page.getByLabel('Language', {exact:true}).click();
  await page.getByText('Indonesian', {exact:true}).click();
  await peer.waitForFunction(() => {
    const p = JSON.parse(localStorage.getItem('vcore.voicePrefs.v1'));
    return p.sttEngine === 'local_whisper' && p.language === 'id-ID';
  });
  await peer.close();
  await page.bringToFront();
  await page.mouse.click(2,2);
  await page.getByText('Quick Pilot Settings', {exact:true}).waitFor({state:'hidden'});
  await page.setViewportSize({ width:420, height:112 });
  await page.locator('button[title^="Start Conversation"]').click();
  await waitFor(() => chunks.length >= 2);
  assert.equal(chunks[0].epoch, 2);
  // Conversation mode collapses the bar into the compact orb; expand it so the
  // inline controls (interrupt, mic mute, stop) are reachable.
  // The orb has a breathing animation, so Playwright's stability check never settles.
  await page.getByTitle(/Click to expand/).click({ force: true });
  cowork.emit('pilot:state', {payload:{status:'working', liveActive:true, epoch:2, round:4, statusText:'Thinking…'}});
  await page.getByTitle('Interrupt work (Space)').click();
  await waitFor(() => nativeInterrupted);
  const afterInterrupt = chunks.length;
  await waitFor(() => chunks.length > afterInterrupt);
  assert.ok(Buffer.from(chunks[0].pcm16Base64, 'base64').length > 100);
  cowork.emit('pilot:bar', { payload: { action: 'audio', data: { epoch: 2, pcm: 'AAABAA==' } } });
  await page.waitForFunction(() => window.playCount === 1);
  const playNative = () => cowork.emit('pilot:bar', { payload: { action:'audio', data:{ epoch:2, pcm:Buffer.alloc(96000).toString('base64') } } });
  const interrupt = page.getByTitle('Interrupt reply (Space)');
  playNative();
  await interrupt.click();
  playNative();
  await page.waitForTimeout(180);
  assert.equal(await page.evaluate(() => window.playCount), 2);
  cowork.emit('pilot:bar', { payload: { action:'audio-end', data:{ epoch:2 } } });
  playNative();
  await interrupt.waitFor();
  await page.evaluate(() => { window.loud = true; });
  await interrupt.waitFor({ state:'hidden', timeout:1500 });
  await page.evaluate(() => { window.loud = false; });
  await page.getByTitle('Mute microphone', {exact:true}).click();
  await page.getByTitle('Unmute microphone').click();
  await page.locator('button[title^="Stop immediately"]').click();
  await input.waitFor();
  const count = chunks.length;
  await new Promise(resolve => setTimeout(resolve, 400));
  assert.equal(chunks.length, count);
  await input.fill('scroll down again');
  await input.press('Enter');
  await waitFor(() => commands.length === 3);
  await page.locator('button[title^="Speak command"]').click();
  await page.waitForTimeout(350);
  assert.equal(await page.getByRole('button', {name:'Send voice command'}).innerText(), 'Send');
  assert.equal(await page.getByTitle('Start Conversation').count(), 0);
  await page.getByRole('button', {name:'Discard recording'}).click();
  await input.waitFor();
  await page.getByTitle('Speak command').click();
  await page.waitForTimeout(350);
  await page.keyboard.press('Escape');
  await input.waitFor();
  assert.equal(transcriptions.length, 0);
  assert.equal(commands.length, 3);
  await page.getByTitle('Speak command').click();
  await page.waitForTimeout(650);
  await page.getByRole('button', {name:'Send voice command'}).click();
  await page.getByText('Transcribing…').waitFor();
  await page.getByText('You said “scroll down”').waitFor();
  await waitFor(() => commands.length === 4);
  assert.equal(transcriptions[0].engine, 'local_whisper');
  assert.equal(transcriptions[0].language, 'id-ID');
  // Auto on a regular vision backend must stay in the normal Chat pipeline.
  cowork.emit('pilot:settings', { ...settings, providerId:'local:qwen3-vl-2b', voiceMode:'vcore-stt', voiceLanguage:'en' });
  await page.waitForTimeout(120);
  await page.locator('button[title^="Start Conversation"]').click();
  // Expand the compact orb so the inline status text and controls are visible.
  await page.getByTitle(/Click to expand/).click({ force: true });
  await page.getByText('Listening…').waitFor();
  await page.evaluate(() => { window.loud = true; });
  for (let i=1;i<=2;i++) {
    await page.getByText('Hearing you…').waitFor();
    await page.waitForTimeout(650);
    await page.evaluate(() => { window.loud = false; });
    await page.getByText('Transcribing…').waitFor();
    await page.waitForFunction(n => window.spoken.length === n, i);
    assert.equal(transcriptions[i].engine, 'local_whisper');
    assert.equal(transcriptions[i].language, 'id-ID');
    await interrupt.waitFor();
    if (i === 1) {
      await page.setViewportSize({ width:460, height:536 });
      await page.getByTitle('Quick Pilot settings').click();
      const toggle = page.getByRole('switch', {name:'Interrupt when speaking'});
      await toggle.click();
      await page.evaluate(() => { window.loud = true; });
      await page.waitForTimeout(550);
      assert.equal(await interrupt.isVisible(), true);
      assert.equal(await toggle.getAttribute('aria-checked'), 'false');
      await toggle.click();
      await page.keyboard.press('Escape');
      await page.getByText('Hearing you…').waitFor({timeout:1800});
      assert.equal(await page.evaluate(() => window.cancelCount), 1);
    } else {
      await page.keyboard.press('Space');
      await page.getByText('Listening…').waitFor();
      assert.equal(await page.evaluate(() => window.cancelCount), 2);
      await page.getByTitle('Mute speaker', {exact:true}).click();
      await page.getByTitle('Unmute speaker').click();
    }
  }
  assert.equal(nativeStarts,1);
  assert.equal(commands.length,6);
  slow = true;
  for (let i=1; i<=3; i++) {
    await page.evaluate(() => { window.loud = true; });
    await page.getByText('Hearing you…').waitFor();
    await page.waitForTimeout(650);
    await page.evaluate(() => { window.loud = false; });
    await page.getByText('Looking at screen…').waitFor();
    if (i === 1) await page.keyboard.press('Space');
    if (i === 2) await page.getByTitle('Interrupt work (Space)').click();
    if (i === 3) await page.evaluate(() => { window.loud = true; });
    await waitFor(() => interrupts.length === i);
    const epoch = (6+i)*2;
    assert.equal(interrupts[i-1], epoch);
    cowork.emit('pilot:state', {payload:{...idle, epoch, status:'reply', replyText:'Obsolete reply'}});
    await page.getByText(i===3 ? 'Hearing you…' : 'Listening…').waitFor();
    assert.equal(await page.evaluate(() => window.spoken.length), 2);
  }
  await page.evaluate(() => { window.loud = false; });
  await page.locator('button[title^="Stop immediately"]').click();
  await input.waitFor();
  await page.locator('button[title^="Speak command"]').click();
  await page.waitForTimeout(550);
  await page.getByRole('button', {name:'Send voice command'}).click();
  await page.getByText('Transcribing…').waitFor();
  await page.locator('button[title^="Stop immediately"]').click();
  await page.waitForTimeout(850);
  assert.equal(commands.length,9);
  assert.deepEqual(errors, []);
});
