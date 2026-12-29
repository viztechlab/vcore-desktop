// Run from the repository root after building the desktop with custom-protocol.
// Uses only test profile 9 and a fresh LOCALAPPDATA. PERF_SMOKE=1 also tests
// scroll restoration, synthetic media and a transient background command.
const { chromium } = require('../ui/node_modules/playwright-core'),
  { spawn, execFileSync } = require('node:child_process'),
  fs = require('fs'),
  path = require('path');
const sleep = (t) => new Promise((r) => setTimeout(r, t)),
  name = process.argv[2] || String(Date.now()),
  root = path.resolve('.vcore/perf-' + name),
  port = 18789;
const ps = (cmd) =>
  execFileSync('powershell.exe', ['-NoProfile', '-Command', cmd], { windowsHide: true }).toString().trim();
async function main() {
  if (!/^[a-zA-Z0-9_-]+$/.test(name)) throw Error('Invalid benchmark name');
  if (process.platform !== 'win32') throw Error('The desktop benchmark requires Windows');
  if (fs.existsSync(root)) throw Error('use fresh name');
  fs.mkdirSync(root, { recursive: true });
  const app = spawn(
    process.env.BENCH_EXE ||
      process.env.LOCALAPPDATA + '/vcore-desktop-target/debug/vcore-cowork-desktop.exe',
    ['--test-profile=9'],
    { windowsHide: true, env: { ...process.env, LOCALAPPDATA: root }, stdio: 'ignore' },
  );
  let b;
  try {
    let cdp;
    for (let i = 0; i < 25 && !cdp; i++) {
      await sleep(900);
      if (app.exitCode != null) throw Error('exit ' + app.exitCode);
      cdp = ps(
        "$x=(Get-CimInstance Win32_Process -Filter \"Name='msedgewebview2.exe' AND ParentProcessId=" +
          app.pid +
          "\").CommandLine;if($x -match '--remote-debugging-port=(\\d+)'){$Matches[1]}",
      );
    }
    if (!cdp) throw Error('no webview');
    b = await chromium.connectOverCDP('http://127.0.0.1:' + cdp, { timeout: 8000 });
    const page = b.contexts()[0].pages()[0];
    page.on('pageerror', (e) => console.log(e.message.slice(0, 120)));
    const data = [];
    async function sample(label) {
      await sleep(5000);
      const stats = await page.evaluate(() => [
        document.querySelectorAll('*').length,
        document.querySelectorAll('[data-message-id]').length,
        document.visibilityState,
        Math.round(performance.memory.usedJSHeapSize / 1048576),
      ]);
      const ram = ps(
        '$p=' +
          app.pid +
          ";$child=Get-CimInstance Win32_Process -Filter \"Name='msedgewebview2.exe'\";$ids=@($p)+@(($child|Where-Object ParentProcessId -eq $p).ProcessId);$ids+=@(($child|Where-Object {$ids -contains $_.ParentProcessId}).ProcessId);1..3|ForEach-Object{[math]::Round(((Get-CimInstance Win32_PerfFormattedData_PerfProc_Process -Filter \"Name like 'msedgewebview2%' OR Name like 'vcore%'\"|Where-Object {$ids -contains $_.IDProcess}|Measure-Object WorkingSetPrivate -Sum).Sum/1MB),1);Start-Sleep -Milliseconds 800}",
      );
      console.log(label, stats, ram);
      data.push({ label, stats, ram });
      fs.writeFileSync(root + '/results.json', JSON.stringify(data));
    }
    await sample('start');
    const res = await fetch('http://127.0.0.1:' + port + '/api/ai-cowork/threads', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Memory benchmark', threadType: 'ai' }),
    });
    if (!res.ok) throw Error(res.status);
    const { id } = await res.json();
    const messages = Array.from({ length: 600 }, (_, i) => ({
      id: 'm' + i,
      threadId: id,
      senderType: i % 2 ? 'assistant' : 'user',
      senderName: i % 2 ? 'Assistant' : 'User',
      status: 'completed',
      metadataJson: {},
      createdAt: new Date(1750000000000 + i * 1000).toISOString(),
      content:
        'Message ' +
        i +
        ' — ' +
        'A simulated conversation with **formatted text** and inline code. '.repeat(4),
    }));
    await page.route('**/threads/' + id + '/messages*', (r) => r.fulfill({ json: messages }));
    await page.evaluate((id) => localStorage.setItem('vcore.lastThread', id), id);
    await page.reload();
    await sample('chat');
    console.log(
      'virtual',
      await page.evaluate(() => ({
        mounted: document.querySelectorAll('[data-measure]').length,
        anchor: document.querySelector('[data-message-id="m599"]')?.textContent?.includes('599'),
      })),
    );
    // MainWindowHandle can point at a helper after minimizing. Resolve the
    // test window once by its nonempty title and verify ownership before use.
    const hwnd = ps(
      `Add-Type -Name W -Namespace Bench -MemberDefinition '[DllImport("user32.dll")] public static extern bool EnumWindows(Callback cb,IntPtr data); public delegate bool Callback(IntPtr hwnd,IntPtr data); [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h); [DllImport("user32.dll",CharSet=CharSet.Unicode)] public static extern int GetWindowTextLength(IntPtr h); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h,out uint proc);'; $script:found=0;$null=[Bench.W]::EnumWindows({param($h,$d) [uint32]$owner=0;$null=[Bench.W]::GetWindowThreadProcessId($h,[ref]$owner);if($owner -eq ${app.pid} -and [Bench.W]::IsWindowVisible($h) -and [Bench.W]::GetWindowTextLength($h) -gt 0){$script:found=$h.ToInt64()};return $true},[IntPtr]::Zero);$script:found`,
    );
    if (!/^[1-9]\d*$/.test(hwnd)) throw Error('Missing test window');
    const changeWindow = (n) =>
      ps(
        `Add-Type -Name W -Namespace Bench -MemberDefinition '[DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h); [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h,int n);';$h=[IntPtr]${hwnd};$null=[Bench.W]::ShowWindow($h,${n});[Bench.W]::IsIconic($h)`,
      );
    await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('window_minimize'));
    await sleep(1000);
    if (changeWindow(6) !== 'True') throw Error('Test window is not minimized');
    await sleep(5000);
    await sample('minimized');
    console.log(
      'idle marker',
      await page.evaluate(() => document.documentElement.hasAttribute('data-visual-idle')),
    );
    console.log(
      await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('memory_report').catch(() => null)),
    );
    if (process.env.PERF_SMOKE) {
      const restore = () => changeWindow(9);
      restore();
      await page.waitForFunction(() => !document.documentElement.hasAttribute('data-visual-idle'), null, {
        polling: 150,
        timeout: 12000,
      });
      console.log('Restored normal visual mode');
      for (const i of [0, 300, 599]) {
        await page.evaluate(
          (i) => document.querySelector('[data-virtual-id="m' + i + '"]').scrollIntoView({ block: 'center' }),
          i,
        );
        await page.waitForFunction(
          (i) => document.querySelector('[data-virtual-id="m' + i + '"]')?.innerText.includes('Message ' + i),
          i,
          { timeout: 7000, polling: 150 },
        );
        console.log('scroll ok', i);
      }
      const base = 'http://127.0.0.1:' + port + '/api/ai-cowork/terminal/sessions';
      const terminal = await (
        await fetch(base, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            threadId: id,
            background: true,
            command: 'powershell.exe -NoProfile -Command "Start-Sleep -Seconds 4; Write-Output (42 * 9821)"',
          }),
        })
      ).json();
      if (!terminal.id) throw Error('terminal create failed');
      try {
        // A silent Web Audio track and generated frames exercise actual RTP delivery
        // without recording the microphone, screen or any personal data.
        await page.evaluate(async () => {
          const audio = new AudioContext();
          const src = audio.createConstantSource();
          const destination = audio.createMediaStreamDestination();
          src.offset.value = 0;
          src.connect(destination);
          src.start();
          await audio.resume();
          const canvas = document.createElement('canvas');
          canvas.width = 128;
          canvas.height = 72;
          const ctx = canvas.getContext('2d');
          const video = new MediaStreamTrackGenerator({ kind: 'video' });
          const writer = video.writable.getWriter();
          const timer = setInterval(async () => {
            ctx.fillStyle = 'rgb(' + Math.random() * 250 + ',0,0)';
            ctx.fillRect(0, 0, 128, 72);
            const frame = new VideoFrame(canvas, { timestamp: Math.round(performance.now() * 1000) });
            try {
              await writer.write(frame);
            } finally {
              frame.close();
            }
          }, 180);
          const sender = new RTCPeerConnection(),
            receiver = new RTCPeerConnection();
          for (const track of [...destination.stream.getAudioTracks(), video]) sender.addTrack(track);
          const candidates = [];
          sender.onicecandidate = (e) => {
            if (e.candidate) candidates.push(e.candidate);
          };
          await sender.setLocalDescription(await sender.createOffer());
          await receiver.setRemoteDescription(sender.localDescription);
          await receiver.setLocalDescription(await receiver.createAnswer());
          await sender.setRemoteDescription(receiver.localDescription);
          await new Promise((r) => setTimeout(r, 700));
          for (const candidate of candidates) await receiver.addIceCandidate(candidate);
          window.stats = async () => {
            const count = { audio: 0, video: 0 };
            (await receiver.getStats()).forEach((r) => {
              if (r.type === 'inbound-rtp') count[r.kind] += r.packetsReceived;
            });
            return count;
          };
          window.cleanup = () => {
            clearInterval(timer);
            sender.close();
            receiver.close();
            src.stop();
            video.stop();
            audio.close();
          };
        });
        await page.evaluate(() => window.__TAURI_INTERNALS__.invoke('window_minimize'));
        await sleep(2000);
        const first = await page.evaluate(() => window.stats());
        await sleep(5500);
        const last = await page.evaluate(() => window.stats());
        console.log('RTP received while minimized', first, last);
        await page.evaluate(() => window.cleanup());
        if (last.audio <= first.audio || last.video <= first.video) throw Error('Media delivery stalled');
        const output = await (await fetch(base + '/' + terminal.id + '/output')).text();
        if (!output.includes('412482')) throw Error('Missing background output');
        console.log('Background terminal passed');
      } finally {
        await fetch(base + '/' + terminal.id, { method: 'DELETE' });
        restore();
      }
    }
  } finally {
    try {
      if (b) await b.close();
    } finally {
      app.kill();
    }
  }
}
main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
