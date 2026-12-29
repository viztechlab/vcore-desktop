// Windows only. Run with an isolated debug build with custom-protocol.
// node scripts/pilot-tasks-smoke.cjs target/pilot-smoke/debug/vcore-cowork-desktop.exe
const { chromium } = require('../ui/node_modules/playwright-core');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const api = 'http://127.0.0.1:18789';
const root = path.resolve(__dirname, '..');
const exe = path.resolve(process.argv[2] || path.join(root, 'target/pilot-smoke/debug/vcore-cowork-desktop.exe'));
async function waitFor(fn, timeout = 60000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {
    const result = await fn();
    if (result) return result;
    await delay(300);
  }
  throw new Error('Pilot smoke test timed out');
}
async function main() {
  assert.equal(process.platform, 'win32');
  assert(fs.existsSync(exe), 'Build the debug desktop first');
  fs.mkdirSync(path.join(root,'.vcore'),{recursive:true});
  const dir = fs.mkdtempSync(path.join(root,'.vcore','pilot-smoke-'));
  const mock = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const data = JSON.parse(body);
    const desktop = data.tools?.find(t => t.function?.name === 'desktop');
    const delta = desktop ? { role: 'assistant', tool_calls: [{ index: 0, id: 'test-call', type: 'function',
      function: { name: 'desktop', arguments: JSON.stringify({ steps: [{ action: 'delegate', effect: 'run', text: '#General\nSummarize a dummy report' }] }) } }] }
      : { role: 'assistant', content: 'Dummy report finished.' };
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const send = (delta, reason = null) => res.write('data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason: reason }] }) + '\n\n');
    send(delta);
    send({}, desktop ? 'tool_calls' : 'stop');
    res.end('data: [DONE]\n\n');
  });
  let child, browser, page;
  try {
    const ports = [];
    for (const port of [18789, 0]) {
      const probe = http.createServer().listen(port, '127.0.0.1');
      await once(probe, 'listening');
      ports.push(probe.address().port);
      probe.close();
      await once(probe, 'close');
    }
    const debug = 'http://127.0.0.1:' + ports[1];
    mock.listen(0,'127.0.0.1');
    await once(mock,'listening');
    child = spawn(exe,['--test-profile=9'],{cwd:root,windowsHide:true,stdio:'ignore',env:{
      ...process.env,LOCALAPPDATA:dir,WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:'--remote-debugging-port=' + ports[1],
      VCORE_WEBVIEW2_CDP_PORT:String(ports[1])}});
    await waitFor(async () => {
      assert.equal(child.exitCode,null,'Desktop exited');
      return fs.existsSync(path.join(dir,'VCORE','TestProfiles','9','data','startup.log')) &&
        await fetch(api + '/api/pilot/settings').then(r=>r.ok).catch(()=>false);
    });
    console.log('Isolated profile ready.');
    const provider = await fetch(api + '/api/ai-cowork/providers', { signal:AbortSignal.timeout(20000),method:'POST', headers:{'Content-Type':'application/json'},
      body:JSON.stringify({ name:'Pilot fixture', providerType:'openai', apiType:'chat-completions', modelId:'fixture',
        apiKey:'dummy',isActive:true,isDefault:true,isVision:true,baseUrl:'http://127.0.0.1:'+mock.address().port+'/v1' }) });
    assert(provider.ok,await provider.text());
    console.log('Provider ready. Waiting for WebView2 on',ports[1]);
    await waitFor(() => fetch(debug + '/json/version').then(r=>r.ok).catch(()=>false));
    console.log('WebView2 targets', (await (await fetch(debug + '/json/list')).json()).map(t => t.url));
    browser=await chromium.connectOverCDP(debug,{timeout:20000});
    const pages=()=>browser.contexts().flatMap(c=>c.pages());
    console.log('WebView2 pages',pages().map(p=>p.url()));
    const main=await waitFor(()=>pages().find(p=>/^https?:\/\/tauri\.localhost\//.test(p.url())));
    console.log('Connected to WebView2.');
    await main.waitForFunction(()=>!!window.__TAURI_INTERNALS__?.invoke);
    await main.evaluate(()=>window.__TAURI_INTERNALS__.invoke('pilot_bar_open'));
    page=await waitFor(async()=>{for(const p of pages())if(await p.evaluate(()=>window.__VCORE_PILOT_WINDOW__==='bar').catch(()=>false))return p});
    page.setDefaultTimeout(30000);
    page.on('pageerror',e=>console.error('Pilot UI',e.message));
    const button = name => page.getByRole('button',{name,exact:true});
    const call = args=>page.evaluate(args=>window.__TAURI_INTERNALS__.invoke('pilot_system',{args,token:null}),args);
    await button('VCORE tasks').waitFor();
    await button('Quick Pilot settings').click();
    const toggle=page.getByRole('switch',{name:'Allow Access to VCORE System'});
    assert.equal(await toggle.getAttribute('aria-checked'),'true');
    await toggle.click();
    await button('VCORE tasks').waitFor({state:'hidden'});
    await waitFor(async()=>!(await (await fetch(api+'/api/pilot/settings')).json()).settings.allowVcoreSystem);
    await assert.rejects(call({op:'targets'}),/access.*off/i);
    await toggle.click();
    await button('VCORE tasks').waitFor();
    await button('Quick Pilot settings').click();
    console.log('Access default, revocation and restore passed.');
    for (const prompt of ['/task Write a release note','/task Improve the release note']) {
      const input=page.locator('input').first();
      await input.fill(prompt);
      await input.press('Enter');
      await button('Send task').waitFor();
      assert.equal(await page.getByLabel('Task instructions').inputValue(),prompt.slice(6));
      await button('Send task').click();
      await button('New task').waitFor();
      await waitFor(async()=> (await call({op:'tasks'}))[0]?.status==='completed');
      await button('Close').first().click();
    }
    const tasks=await call({op:'tasks'});
    assert.equal(tasks.length,2);
    assert.equal(tasks[0].thread,tasks[1].thread);
    assert.equal(tasks[0].answer,'Dummy report finished.');
    assert.equal((await call({op:'targets'})).targets.filter(t=>t.helper).length,1);
    console.log('Two tasks reused one helper and returned the expected result.');
    const created=await fetch(api+'/api/ai-cowork/threads',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({
      title:'Smoke Marketing',threadType:'ai',settings:{mode:'agent',permissionMode:'deny-readonly'}
    })});
    assert(created.ok);
    const named=await created.json();
    await page.locator('input').first().fill('Di thread Smoke Marketing, susun agenda rapat');
    await page.locator('input').first().press('Enter');
    await button('Send task').waitFor();
    await page.getByText(/deny-readonly/).first().waitFor();
    await button('Send task').click();
    await button('New task').waitFor();
    await waitFor(async()=> (await call({op:'tasks'}))[0]?.status==='completed');
    assert.equal((await call({op:'tasks'}))[0].thread,named.id);
    console.log('Named non-coding task preserved thread and read-only permission.');
    await button('Open thread').first().click();
    await waitFor(()=>main.evaluate(id=>Object.keys(localStorage).some(key=>key.startsWith('vcore.pilot.visible.') && localStorage[key]===id),named.id));
    console.log('Explicit Open thread passed.');
  } catch(e) {
    console.error(String(e)); if(browser)console.error(browser.contexts().flatMap(c=>c.pages().map(p=>p.url()))); if(page)console.error(await page.locator('body').innerText({timeout:2000}).catch(()=>'')); throw e;
  } finally {
    await browser?.close().catch(()=>{});
    if(child && child.exitCode===null){child.kill();await Promise.race([once(child,'exit'),delay(4000)]);}

    mock.close();
    if(path.dirname(dir)===path.join(root,'.vcore') && path.basename(dir).startsWith('pilot-smoke-'))
      try { await delay(1500); fs.rmSync(dir,{recursive:true,force:true,maxRetries:4,retryDelay:300}); }
      catch {console.warn('Cleanup pending for temporary profile',dir);}
  }
}
main().catch(e=>{console.error(e);process.exitCode=1});
