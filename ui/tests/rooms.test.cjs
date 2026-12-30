const path = require('node:path'),
  fs = require('node:fs'),
  { spawn } = require('node:child_process'),
  { chromium } = require('playwright-core'),
  esbuild = require('esbuild');
// From the project root after building ui and vcore-server. Tests use disposable
// local databases and Chrome fake media. Set VCORE_TEST_SERVER for a custom binary.
const net = require('node:net'),
  os = require('node:os');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vcore-room-'));
const file = (name) => path.join(dir, name);
const exe =
  process.env.VCORE_TEST_SERVER ||
  path.resolve(
    process.env.CARGO_TARGET_DIR || 'target',
    'debug',
    process.platform === 'win32' ? 'vcore-server.exe' : 'vcore-server',
  );
if (!fs.existsSync(exe)) throw Error('Set VCORE_TEST_SERVER to the built vcore-server binary');
async function free() {
  const s = net.createServer();
  await new Promise((resolve) => s.listen(0, '127.0.0.1', resolve));
  const port = s.address().port;
  await new Promise((resolve) => s.close(resolve));
  return port;
}
async function ready(port, child) {
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw Error('Test server exited');
    try {
      if ((await fetch('http://127.0.0.1:' + port + '/health')).ok) return;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw Error('Server unavailable');
}
(async () => {
  const hostPort = await free(),
    joinPort = await free(),
    tlsPort = await free();

  const start = (port, dir) =>
    spawn(exe, [], {
      windowsHide: true,
      env: {
        ...process.env,
        VCORE_DATA_DIR: dir,
        VCORE_DB_PATH: path.join(dir, 'db.sqlite'),
        VCORE_PORT: String(port),
        VCORE_MODE: 'local',
      },
    });
  const server = start(hostPort, dir),
    guest = start(joinPort, fs.mkdtempSync(file('guest-')));
  server.stderr.on('data', (s) => console.log(String(s)));
  server.stdout.on('data', (s) => {
    if (String(s).includes('ERROR')) console.log(String(s));
  });
  const source =
    "import {createRoot} from 'react-dom/client';import {Rooms} from './src/rooms/Rooms';import {MusicProvider} from './src/components/TeamMedia';localStorage.setItem('vcore.apiBase',location.origin);createRoot(document.getElementById('root')).render(<MusicProvider><Rooms/></MusicProvider>)";
  let b;
  try {
    await Promise.all([ready(hostPort, server), ready(joinPort, guest)]);
    esbuild.buildSync({
      stdin: { contents: source, loader: 'tsx', resolveDir: process.cwd() + '/ui' },
      jsx: 'automatic',
      bundle: true,
      outfile: file('room-demo.js'),
      loader: { '.woff2': 'empty', '.ttf': 'empty' },
      external: ['/assets/*'],
    });
    b = await chromium.launch({
      channel: 'chrome',
      headless: true,
      args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
    });
    async function create(port) {
      const page = await b.newPage({ viewport: { width: 1040, height: 765 } });
      page.setDefaultTimeout(6500);
      page.on('pageerror', (e) => console.error('page', e.message));
      page.on('console', (m) => {
        if (['warning', 'error'].includes(m.type())) console.log(m.type(), m.text().slice(0, 175));
      });
      page.on('response', (r) => {
        if (r.status() >= 400) console.log('failed', r.url(), r.status());
      });
      await page.route('**/*', async (r) => {
        const url = new URL(r.request().url());
        if (url.hostname !== '127.0.0.1') return r.abort();
        if (url.pathname === '/')
          return r.fulfill({
            contentType: 'text/html',
            body: '<!doctype html><style>body{padding:18px}</style><div id="root"></div>',
          });
        if (url.pathname.startsWith('/api')) return r.continue();
        if (fs.existsSync('ui/dist' + url.pathname)) return r.fulfill({ path: 'ui/dist' + url.pathname });
        return r.abort();
      });
      await page.goto('http://127.0.0.1:' + port + '/');
      for (const file of fs.readdirSync('ui/dist/assets').filter((f) => f.endsWith('.css')))
        await page.addStyleTag({ path: 'ui/dist/assets/' + file });
      await page.addStyleTag({ path: file('room-demo.css') });
      await page.addScriptTag({ path: file('room-demo.js') });
      return page;
    }
    async function post(port, path, body) {
      const r = await fetch('http://127.0.0.1:' + port + '/api/' + path, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await r.json();
      if (!r.ok) throw Error(JSON.stringify(data));
      return data;
    }
    const localList=await post(hostPort,'studio',{cmd:'list',via:'local'});
    const localRoom=localList.rooms[0].id;
    const localConfig={cmd:'arcade',via:'local',room:localRoom,op:'configure',create:true,
      roms:file('offline/roms'),bios:file('offline/bios')};
    const offline=await post(hostPort,'studio',localConfig);
    if(offline.scope!=='local'||!offline.editor)throw Error('Local library unavailable');
    fs.writeFileSync(path.join(localConfig.roms,'nes/offline.nes'),Buffer.alloc(32));
    // A plain list reuses the on-disk catalog, including after switching modes.
    await post(hostPort, 'studio', {cmd:'arcade', via:'local', room:localRoom, op:'scan'});
    await post(hostPort, 'mode', { mode: 'host', port: tlsPort });
    await post(joinPort, 'mode', { mode: 'join', joinUrl: '127.0.0.1:' + tlsPort });
    const ticket = await post(hostPort, 'studio', { cmd: 'ticket', name: 'Guest' });
    await post(joinPort, 'channels/join', ticket);
    const page = await create(hostPort),
      other = await create(joinPort);
    const btn = (name) => page.getByRole('button', { name, exact: true });
    const snap = (name) => page.screenshot({ path: file(name + '.png') });
    try {
      await page.locator('.rs-row button').filter({ hasText: 'General' }).click();
      await page.locator('.rs-stage').waitFor();
      await other.locator('.rs-row button').filter({ hasText: 'General' }).click();
      await other.locator('.rs-stage').waitFor();
      // Desks are painted on the scene canvas (no DOM desk buttons): seat the
      // host through the room API instead of clicking a chair.
      const hostList = await post(hostPort, 'studio', { cmd: 'list', via: 'local' });
      await post(hostPort, 'studio', {
        cmd: 'desks',
        via: 'local',
        room: hostList.rooms[0].id,
        target: 'owner',
        index: 0,
      });
      await page.waitForTimeout(900);
      await other.waitForTimeout(900);
      await btn('Chat').click();
      await page.getByPlaceholder('Message room').fill('Testing live chat');
      await btn('Send').click();
      await other.getByRole('button', { name: 'Chat' }).click();
      await other.locator('.rs-post').filter({ hasText: 'Testing live chat' }).waitFor();
      for (const width of [1040, 720, 500, 1040]) {
        await page.setViewportSize({width, height:765});
        const toolbar = page.locator('.rs-toolbar');
        const layouts = width === 1040 ? '.rs-tabs' : '.rs-layout-picker';
        await toolbar.locator(layouts).waitFor();
        const fits = await toolbar.evaluate((el, selector) => {
          const center = (element) => {
            const box = element.getBoundingClientRect();
            return box.y + box.height / 2;
          };
          return el.scrollWidth <= el.clientWidth &&
            [selector, '.rs-room-actions', '.rs-room-title'].every(
              child => Math.abs(center(el.querySelector(child)) - center(el)) < 2,
            );
        }, layouts);
        if (!fits) throw Error('Room header overflow at ' + width);
      }
      await snap('off');
      await page.getByTitle('Open jukebox').click();
      await btn('Close Music').click();
      await page.getByTitle('People', {exact:true}).click();
      await page.locator('.rs-people').waitFor();
      await page.getByLabel('Search users or assistants').fill('Guest');
      await page.getByRole('button', {name:'Clear search'}).click();
      await page.waitForTimeout(350);
      await snap('people');
      await page.getByTitle('Manage room', {exact:true}).click();
      await page.getByRole('switch',{name:'Audio and screen sharing',checked:true}).waitFor();
      await btn('Reset seats').click();
      await btn('Cancel').click();
      await snap('manage');
      await page.evaluate(()=>document.documentElement.setAttribute('data-theme','light'));
      await page.waitForTimeout(300);
      await snap('manage-light');
      await page.evaluate(()=>document.documentElement.removeAttribute('data-theme'));
      await page.locator('.rs-toolbar').getByTitle('Chat', {exact:true}).click();
      await btn('Cinema').click();
      await other.getByText('Cinema', { exact: true }).click();
      await page.locator('.rs-cinema').waitFor();
      if (await page.locator('.rs-cinema button[aria-pressed]').count() !== 24) throw Error('Expected 24 seats');
      await page.getByRole('button', {name: /^D6:/}).click();
      await page.getByRole('button', {name:'D6: your seat'}).waitFor();
      await snap('cinema');
      console.log('Cinema capture', file('cinema.png'));
      await page.getByTitle('Lights off - darken the hall').click();
      await page.getByTitle('Lights on', {exact:true}).click();
      await page.getByTitle('Zoom in (Ctrl+Scroll)', { exact: true }).click();
      await page.getByTitle('Fit cinema').click();
      await other.getByText('Join audio', { exact: true }).click();
      await btn('Mic off').click();
      await btn('Mic on').waitFor();
      await page.getByRole('button', { name: /^Screens/ }).click();
      await btn('Share my screen').click();
      await btn('Stop sharing').waitFor();
      await page.keyboard.press('Escape');
      await other.waitForFunction(
        () => {
          const v = document.querySelector('.rs-screen video');
          return v && v.videoWidth > 0 && v.currentTime > 0;
        },
        undefined,
        { timeout: 18000 },
      );
      console.log('Two-way signaling + remote video passed');
      await other.screenshot({ path: file('remote.png') });
      await other.getByRole('button', { name: /^Screens/ }).click();
      const screens = other.getByRole('dialog', { name: 'Shared screens' });
      await screens.getByRole('checkbox').check();
      await screens.locator('video').evaluate((v) => {
        if (v.srcObject.getAudioTracks().length) throw Error('Duplicate audio in screen preview');
      });
      await other.keyboard.press('Escape');
      if (!process.env.VCORE_TEST_GAMING_ONLY) {
      await page.getByText('Music', { exact: true }).click();
      await btn('Global audio').click();
      await btn('Upload global audio').waitFor();
      await page.getByText('Global library is empty').waitFor();
      const credit = page.getByRole('tooltip');
      if (await credit.isVisible()) throw Error('Credits visible before hover');
      await page.getByRole('button',{name:/Download default songs/}).hover();
      await credit.waitFor();
      await btn('Upload global audio').hover();
      await credit.waitFor({state:'hidden'});
      await snap('global-library');
      await btn('Upload global audio').focus();
      await page.keyboard.press('Tab');
      await credit.waitFor();
      await page.keyboard.press('Shift+Tab');
      await credit.waitFor({state:'hidden'});
      const wav = Buffer.alloc(160044);
      wav.write('RIFF');
      wav.writeUInt32LE(160036, 4);
      wav.write('WAVEfmt ', 8);
      wav.writeUInt32LE(16, 16);
      wav.writeUInt16LE(1, 20);
      wav.writeUInt16LE(1, 22);
      wav.writeUInt32LE(8000, 24);
      wav.writeUInt32LE(16000, 28);
      wav.writeUInt16LE(2, 32);
      wav.writeUInt16LE(16, 34);
      wav.write('data', 36);
      wav.writeUInt32LE(160000, 40);
      const importButton = page.getByRole('button', {name:/Download default songs/});
      const uploads = page.locator('.vc-media input[accept="audio/*"]');
      await uploads.setInputFiles({name:'manual.wav', mimeType:'audio/wav', buffer:wav});
      await page.getByText('manual.wav',{exact:true}).waitFor();
      await uploads.setInputFiles({name:'copy.wav',mimeType:'audio/wav',buffer:wav});
      await page.locator('.vc-media [role=alert]').filter({hasText:'Duplicate track'}).waitFor();
      await page.getByTitle('Dismiss error').click();
      if (await importButton.count()) throw Error('Manual upload must hide import');
      await page.getByRole('searchbox').fill('no such song');
      await page.getByText('No matching tracks').waitFor();
      if (await importButton.count()) throw Error('Search result treated as empty library');
      await page.getByRole('searchbox').clear();
      await btn('Remove manual.wav').click();
      await btn('Remove').click();
      await importButton.waitFor();
      console.log('Global import visibility and host removal passed');
      // A silent local fixture exercises default metadata without external requests.
      const fixture = {name:'carefree.mp3', mimeType:'audio/mpeg', buffer:wav};
      await uploads.setInputFiles(fixture);
      await page.getByText('Carefree',{exact:true}).waitFor();
      if (await importButton.count()) throw Error('Default upload must hide import');
      await btn('Calm').click();
      await page.getByText('No matching tracks').waitFor();
      if (await importButton.count()) throw Error('Empty genre treated as empty library');
      await btn('All').click();
      await page
        .locator('.vc-media input[accept="audio/*"]')
        .setInputFiles([
          { name: 'sample.wav', mimeType: 'audio/wav', buffer: Buffer.concat([wav,Buffer.alloc(2)]) },
          { name: 'second.wav', mimeType: 'audio/wav', buffer: Buffer.concat([wav,Buffer.alloc(4)]) },
        ]);
      await page.getByText('second.wav', {exact:true}).waitFor();
      await btn('Set mood for sample.wav').click();
      await page.getByRole('group',{name:'Track mood'}).getByText('Focus',{exact:true}).click();
      await page.locator('.vc-list small').getByText('Focus',{exact:true}).waitFor();
      await btn('Focus').click();
      if (await page.locator('.vc-list').getByText('Carefree').count()) throw Error('Genre mismatch');
      await btn('Shuffle').click();
      await page.getByRole('button',{name:'Shuffle', pressed:true}).waitFor();
      await page.getByText('sample.wav').last().click();
      await page.locator('.vc-card').getByText('sample.wav').waitFor();
      await page.getByRole('searchbox').fill('sample');
      await btn('Next track').click();
      await page.locator('.vc-card').getByText('second.wav').waitFor();
      await page.getByRole('searchbox').clear();
      await snap('playlist');
      await btn('Previous track').click();
      await page.locator('.vc-card').getByText('sample.wav').waitFor();
      await other.getByText('Music', { exact: true }).click();
      await other.getByRole('button', { name: 'Global audio' }).click();
      await other.locator('.vc-list').getByText('sample.wav').waitFor();
      await other.locator('.vc-list').getByText('second.wav').waitFor();
      await other.getByRole('button',{name:'Shuffle', pressed:true}).waitFor();
      await other.locator('.vc-list small').getByText('Focus',{exact:true}).waitFor();
      if (await other.getByRole('button',{name:/Remove sample/}).count()) throw Error('Guest can see remove');
      if (await other.getByText('Upload global audio').count()) throw Error('Guest can see host upload');
      await other.locator('.vc-media').getByText('Listen', { exact: true }).click();
      await other.waitForFunction(
        () => document.querySelector('audio[data-music]')?.currentTime > 0,
        undefined,
        { timeout: 10000 },
      );
      console.log('Synced playback passed');
      await other.getByTitle('Request track',{exact:true}).first().click();
      await btn('Queue').click();
      await other.getByRole('button',{name:'Queue',exact:true}).click();
      await other.getByText('Requests · 1').waitFor();
      if(await other.getByTitle('Approve',{exact:true}).count())throw Error('Guest can approve requests');
      await page.getByTitle('Approve',{exact:true}).click();
      await page.getByTitle('Play now',{exact:true}).click();
      await page.getByText('Up next · 0').waitFor();
      const action = 'channels/studio~local~' + hostList.rooms[0].id + '/action';
      const music = (cmd, data = {}) => post(hostPort,action,{op:'music',cmd,...data});
      const snapshot = await music('state');
      const available = snapshot.tracks.filter(t=>t[0]!==snapshot.id);
      for(const [id] of available) await music('request',{id});
      const simultaneous = await Promise.allSettled(available.map(([id])=>
        music('dequeue',{id,anchor:snapshot.anchor})));
      const afterSkip = await music('state');
      if(simultaneous.filter(r=>r.status==='fulfilled').length!==1 || afterSkip.social.queue.length!==1)
        throw Error('Two controllers consumed the same playback anchor');
      await music('dismiss',{id:afterSkip.social.queue[0].id});
      console.log('Concurrent advances consumed exactly one queue entry');
      await btn('Playlists').click();
      await page.getByPlaceholder('New playlist').fill('Studio test');
      await page.locator('.vm-tools').getByText('Create',{exact:true}).click();
      await page.getByText('Studio test').click();
      await btn('Add tracks').click();
      await page.locator('.vm-tools input[type=checkbox]').first().check();
      await btn('Add selected (1)').click();
      await page.getByTitle('Play playlist').click();
      await btn('Mixer').click();
      await btn('Vocal').click();
      await page.getByRole('button',{name:'Vocal',pressed:true}).waitFor();
      await btn('Focus timer').click();
      await btn('Start room session').click();
      await page.locator('.vm-tools h2').waitFor();
      await btn('End for everyone').click();
      await btn('Start personal timer').click();
      await page.getByText('Personal timer',{exact:true}).waitFor();
      await btn('Leave session').click();
      await btn('Close Music').click();
      await page.locator('.vm-mini').getByTitle('Open music').click();
      await btn('Library').click();
      await page.getByTitle('Like track',{exact:true}).first().click();
      await btn('Liked').click();
      if(await page.locator('.vm-track').count()!==1)throw Error('Liked filter');
      console.log('Queue, playlist, mixer, focus, mini player and likes passed');
      await btn('Close Music').click();
      await other.getByRole('button', { name: 'Close Music' }).click();
      // The standalone room fixture has no sidebar slot, so dismiss its floating players.
      for(const client of [page,other])await client.locator('.vm-mini').getByTitle('Leave music').click();
      }
      await page.getByRole('button', { name: /^Screens/ }).click();
      await btn('Stop sharing').click();
      await page.keyboard.press('Escape');
      await btn('Gaming Room').click();
      await other.getByText('Gaming Room', { exact: true }).click();
      // Minimal iNES hardware test fixture. Reset writes a marker to battery RAM and spins.
      const rom = Buffer.alloc(16 + 16384 + 8192);
      rom.set([78, 69, 83, 26, 1, 1, 2], 0);
      rom.set([0x78, 0xd8, 0xa9, 0x45, 0x8d, 0, 0x60, 0x4c, 0x07, 0xc0], 16);
      rom.set([0, 192, 0, 192, 0, 192], 16 + 16384 - 6);
      await page.locator('.ga-art img').evaluate(img=>img.decode());
      await snap('arcade');
      await page.setViewportSize({width:1520,height:860});
      await snap('arcade-wide');
      await page.setViewportSize({width:1040,height:765});
      const localArc=(op,data={})=>post(hostPort,'studio',{cmd:'arcade',via:'local',room:hostList.rooms[0].id,op,...data});
      await other.getByRole('button',{name:'Game library',exact:true}).click();
      await other.getByText('Waiting for the host').waitFor();
      await btn('Game library').click();
      await page.evaluate(root=>{
        window.__TAURI_INTERNALS__={invoke:async cmd=>cmd==='pick_directory_dialog'?root:null};
      },file('RetroBat'));
      await btn('Set up folders').click();
      await btn('Choose RetroBat folder').click();
      const roms=file('RetroBat/roms'),bios=file('Firmware');
      await page.waitForFunction(roms=>document.getElementById('arc-path-roms').value===roms,roms);
      if(await page.locator('#arc-path-bios').inputValue()!==file('RetroBat/bios'))throw Error('Parent folder mapping');
      await page.getByLabel('BIOS folder',{exact:true}).fill(bios);
      await btn('Create folders').click();
      await page.getByText(/Folders ready/).waitFor();
      await snap('arcade-setup');
      await page.evaluate(()=>delete window.__TAURI_INTERNALS__);
      fs.writeFileSync(path.join(roms,'nes/test.nes'),rom);
      fs.writeFileSync(path.join(roms,'nes/gamelist.xml'),'<gameList><game><path>./test.nes</path><name>Hardware test</name><genre>Diagnostics</genre></game></gameList>');
      fs.writeFileSync(path.join(roms,'nds/System probe.nds'),Buffer.alloc(16));
      await btn('Rescan').click();
      await btn('Library').click();
      // The 1060px library needs a wider viewport to expose the backdrop.
      await page.setViewportSize({width: 1320, height: 765});
      const searchBox=await page.getByLabel('Search the library').boundingBox();
      await page.mouse.move(searchBox.x+30,searchBox.y+12);
      await page.mouse.down();
      await page.mouse.move(30,240,{steps:6});
      await page.mouse.up();
      await btn('Close Game library').waitFor();
      await page.mouse.click(30,240);
      await btn('Close Game library').waitFor({state:'hidden'});
      await btn('Game library').click();
      await page.setViewportSize({width: 1040, height: 765});
      await page.locator('.al-list').getByText('System probe').click();
      if(await btn('Play on this screen').isEnabled())throw Error('Missing firmware not enforced');
      await page.locator('.al-list').getByText('Hardware test').click();
      await snap('arcade-library');
      const second=await post(hostPort,'studio',{cmd:'create',via:'local',name:'Second room',access:'OPEN',areas:[]});
      const shared=await localArc('list',{room:second.id});
      if(shared.roots.roms!==roms||shared.roots.bios!==bios||shared.games.length!==2)throw Error('Room-specific paths');
      console.log('Global paths verified across two rooms');
      await btn('Close Game library').click();
      await other.locator('.al-list').getByText('Hardware test').click();
      if(await other.locator('#arc-path-roms').count())throw Error('Guest folder editor');
      await other.getByRole('button',{name:'Request game',exact:true}).click();
      await btn('Review').click();
      await btn('Play on this screen').click();
      await page.waitForFunction(
        () => !!document.querySelector('.rs-games iframe')?.contentWindow?.EJS_emulator?.gameManager,
        undefined,
        { timeout: 16000 },
      );
      await btn('Game saves').click();
      await btn('Quick save').click();
      await page.getByText('Saved slot 1 to your account').waitFor();
      await btn('Quick load').click();
      await page.getByText('Loaded slot 1').waitFor();
      await page.getByPlaceholder('Label (e.g. Before boss fight)').fill('Session checkpoint');
      await btn('Save snapshot').click();
      await page.getByText('Session checkpoint',{exact:true}).waitFor();
      await page.locator('.vc-card').filter({hasText:'Session checkpoint'}).getByRole('button',{name:'Load',exact:true}).click();
      await btn('Confirm').click();
      await page.getByText('Loaded Session checkpoint').waitFor();
      await btn('Close Game saves').click();
      const joining=other.waitForRequest(r=>r.url().endsWith('/api/studio') && r.method()==='POST' && r.postDataJSON().cmd==='ports');
      await other.getByRole('button',{name:'P2 · Join',exact:true}).click();
      const guestSeat=(await joining).postDataJSON();
      const guestArc=(op,data={})=>post(joinPort,'studio',{...guestSeat,cmd:'arcade',op,...data});
      const index=await guestArc('list');
      if(index.editor||index.roots||index.games.length!==2)throw Error('Guest catalog visibility');
      for(const op of ['rom','bios','batteryRead','configure']){
        const denied=await guestArc(op,{id:index.games[0].id,version:index.version}).then(()=>'',e=>String(e));
        if(!denied.includes('Only the host'))throw Error('Unexpected guest access '+op+denied);
      }
      await page.locator('.ga-chip').filter({hasText:'Guest'}).waitFor();
      await snap('gaming');
      await other.waitForFunction(
        () => document.querySelector('.rs-screen video')?.videoWidth > 0,
        undefined,
        { timeout: 12000 },
      );
      await page.evaluate(() => {
        window.inputs = [];
        window.addEventListener('room-pad', (e) => inputs.push(e.detail));
      });
      await other.getByTitle('On-screen controller').click();
      await other.locator('[data-virtual-pad]').getByText('A', { exact: true }).click({delay: 120});
      await page.waitForFunction(() => inputs.some(([port, key, down]) => port === 1 && key === 8 && down));
      const cross = await other.locator('[data-virtual-pad] [aria-label="D-pad"]').boundingBox();
      await other.mouse.move(cross.x + cross.width / 2, cross.y + cross.height * 0.12);
      await other.mouse.down();
      await page.waitForFunction(() => inputs.some(([p, k, v]) => p === 1 && k === 4 && v));
      await other.mouse.up();
      await page.waitForFunction(() => inputs.filter(([p, k]) => p === 1 && k === 4).at(-1)?.[2] === false);
      console.log('Local core, account saves, remote game stream and P2 input passed');
      await other.evaluate(()=>{
        const pad={index:0,id:'test pad',mapping:'standard',connected:true,buttons:[],axes:[1,-1,0,0]};
        Object.defineProperty(navigator,'getGamepads',{configurable:true,value:()=>[pad]});
        window.dispatchEvent(new Event('gamepadconnected'));
      });
      await page.waitForFunction(()=>inputs.some(([p,k,v])=>p===1&&k===16&&v===32767)&&inputs.some(([p,k,v])=>p===1&&k===19&&v===32767));
      await other.evaluate(()=>{
        delete navigator.getGamepads;
        window.dispatchEvent(new Event('gamepaddisconnected'));
      });
      await page.waitForFunction(()=>inputs.some(([p,k,v])=>p===1&&k===16&&v===0));
      console.log('Analog full scale and disconnect passed');
      await other.keyboard.down('ArrowRight');
      await page.waitForFunction(()=>inputs.some(([p,k,v])=>p===1 && k===7 && v));
      await btn('Couch').click();
      await page.locator('.ga-sheet .vc-row').filter({hasText: 'Guest'}).getByText('Block',{exact:true}).click();
      await page.waitForFunction(()=>inputs.some(([p,k,v])=>p===1 && k===7 && !v));
      await other.keyboard.up('ArrowRight');
      await btn('Allow').click();
      await btn('Close Couch').click();
      await other.locator('.ga-chip[data-self=true][data-block=false]').waitFor();
      await other.keyboard.down('ArrowLeft');
      await page.waitForFunction(()=>inputs.some(([p,k,v])=>p===1 && k===6 && v));
      await other.getByRole('button',{name:'Cinema',exact:true}).click();
      await page.waitForFunction(()=>inputs.some(([p,k,v])=>p===1 && k===6 && !v));
      await other.keyboard.up('ArrowLeft');
      await btn('Stream settings').click();
      await btn('30 fps').click();
      await btn('480p').click();
      await page.locator('.ga-sheet .vc-card').filter({hasText:'connected'}).waitFor();
      console.log('Block and tab release, link stats and live settings passed');
      await btn('Close Stream quality').click();
      await other.getByRole('button',{name:'Gaming Room',exact:true}).click();
      await other.locator('.rs-call').getByText(/Leave/).click();
      await other.getByText('Watch game',{exact:true}).click();
      await other.waitForFunction(()=>document.querySelector('.ga-tv video')?.videoWidth>0,undefined,{timeout:18000});
      await other.keyboard.press('KeyQ');
      await page.waitForFunction(()=>inputs.some(([p,k,v])=>p===1&&k===10&&v),undefined,{timeout:10000});
      console.log('Rejoin with live picture and controller passed');
      // Both renderers are on this PC. This measures the controller path, not input-to-photon delay.
      await page.evaluate(()=>{
        window.arrivals=[];
        window.addEventListener('room-pad',({detail:[p,k,down]})=>{
          if(p===1 && k===9 && down)arrivals.push(performance.timeOrigin+performance.now());
        });
      });
      await other.evaluate(()=>{
        window.departures=[];
        window.addEventListener('keydown',e=>{
          if(e.code==='KeyC')departures.push(performance.timeOrigin+performance.now());
        },true);
      });
      for(let n=0;n<24;n++)await other.keyboard.press('KeyC',{delay:20});
      await page.waitForFunction(()=>arrivals.length>=24,undefined,{timeout:4000});
      const sent=await other.evaluate(()=>departures);
      const received=await page.evaluate(()=>arrivals);
      const delays=received.map((t,i)=>t-sent[i]).sort((a,b)=>a-b);
      if(delays.length!==24||sent.length!==24)throw Error('Duplicate input');
      console.log('24 local P2 keydowns to host events, median',delays[12].toFixed(1),'ms, p95',delays[22].toFixed(1),'ms');
      await page.getByTitle('Fullscreen (Alt+F)').click();
      await page.waitForFunction(()=>document.fullscreenElement?.classList.contains('ga-tv'));
      await page.evaluate(()=>document.exitFullscreen());
      await page.keyboard.press('Enter');
      await page.waitForFunction(()=>inputs.some(([p,k,v])=>p===0&&k===3&&v),undefined,{timeout:5000});
      if(await page.evaluate(()=>document.activeElement?.matches('.rs-compose textarea')))throw Error('Start moved focus to chat');
      const refused=await post(joinPort,'studio',{...guestSeat,index:0,target:''}).then(()=>'',e=>String(e));
      if(!refused.includes('Cannot move another member'))throw Error('Expected P1 seat protection, got '+refused);
      await other.locator('.ga-chip[data-self=true]').click();
      await other.getByRole('button',{name:'Leave seat',exact:true}).click();
      await other.getByRole('button',{name:'Close Input devices',exact:true}).click();
      await other.getByRole('button',{name:'P2 · Join',exact:true}).waitFor();
      await btn('P2 · Join').click();
      await page.waitForFunction(()=>document.querySelectorAll('.ga-chip[data-self=true]').length===2);
      console.log('Fullscreen, P1 Start and two host seats passed');
      await btn('Stop the game').click();
      await page.getByText('No game running').waitFor();
      const hash=value=>require('node:crypto').createHash('sha256').update(value).digest('hex');
      const game=hash('fceumm:'+hash(rom));
      const battery=await localArc('batteryRead',{game});
      if(!battery.data || Buffer.from(battery.data,'base64')[0]!==69)throw Error('No battery marker');
      const sameOwner = await localArc('batteryRead', {game, room: second.id});
      if (sameOwner.revision !== battery.revision || sameOwner.data !== battery.data) throw Error('Account battery save unavailable in second room');
      const changed=Buffer.from(battery.data,'base64');
      changed[19]=57;
      await localArc('batteryWrite',{...battery,game,data:changed.toString('base64')});
      await btn('Game library').click();
      await page.locator('.al-list').getByText('Hardware test').click();
      await page.getByRole('button', { name: /^(Continue|Play on this screen)$/ }).click();
      // The drawer can open before the WASM core is ready to read save files.
      await btn('Game saves').click();
      await page.getByRole('button', { name: 'Quick save', disabled: false }).waitFor();
      await btn('Close Game saves').click();
      await page.waitForFunction(()=>document.querySelector('.rs-games iframe')?.contentWindow?.EJS_emulator?.gameManager?.getSaveFile()?.[19]===57,undefined,{timeout:12000});
      await btn('Stop the game').click();
      await page.getByText('No game running').waitFor();
      const stale=await localArc('batteryWrite',{...battery,game}).then(()=>'',e=>String(e));
      if(!stale.includes('newer battery save'))throw Error('Stale save replaced recent progress');
      console.log('Account battery save, restore and guest restrictions passed');
      // Marker bytes exercise filename matching and host-only transport, never boot a DS.
      for(const name of ['BIOS7.BIN','bios9.bin','firmware.bin'])fs.writeFileSync(path.join(bios,name),Buffer.from([9,7]));
      const updated=await localArc('scan');
      const ds=updated.systems.find(row=>row.spec.key==='nds');
      if(ds.missing||ds.found.length!==3)throw Error('Expected all DS firmware names');
      const marker=await localArc('bios',{id:updated.games.find(g=>g.system==='nds').id,version:updated.version,number:0});
      if(marker.data!==Buffer.from([9,7]).toString('base64'))throw Error('Wrong firmware data');
      console.log('Firmware detection and host read passed');
      await post(hostPort,'mode',{mode:'local'});
      const offlineAgain=await post(hostPort,'studio',{cmd:'arcade',via:'local',room:localRoom,op:'list'});
      if(offlineAgain.games[0]?.title!=='offline'||offlineAgain.roots.roms!==localConfig.roms)throw Error('Local path persistence');
      console.log('Separate Local and Host libraries passed');
    } catch (e) {
      console.log(dir);
      console.log(await other.evaluate(()=>[document.querySelector('.rs-scene')?.innerText,
        ...Array.from(document.querySelectorAll('video'),v=>[v.parentElement.className,v.paused,v.currentTime,v.videoWidth,v.srcObject?.getTracks().map(t=>t.kind+' '+t.muted)])]));
      await other.screenshot({path:file('guest-error.png')});
      console.log((await page.locator('body').innerText()).slice(0, 550));
      await snap('error');
      throw e;
    }
  } finally {
    await b?.close();
    server.kill();
    guest.kill();
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
