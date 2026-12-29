/**
 * vcore-workspace - interactive terminal sessions over WebSocket + REST.
 *
 * Exposes real PTYs (node-pty) on the shared folder so BOTH the VCORE AI Cowork
 * terminal panel AND the agent (the `terminal` tool) can drive the user's own
 * shell - the same shell they would open themselves, in the folder they shared.
 *
 * Sessions are SHARED: a session has an id, survives client disconnects, keeps
 * a scrollback buffer, and any number of WebSocket clients can attach. That is
 * what lets the agent create/write a session while the user watches (and takes
 * over) the SAME terminal, like VS Code's `sendText` into the integrated
 * terminal.
 *
 * WS protocol (unchanged shape):
 *   - Binary frames  : raw terminal bytes, both directions.
 *   - Text frames    : JSON control messages.
 *       client -> server : { type: 'input', data } | { type: 'resize', cols, rows } | { type: 'ping' }
 *       server -> client : { type: 'ready', id, pid, shell, cwd } | { type: 'exit', code } | { type: 'pong' } | { type: 'error', message }
 *   Attach to an EXISTING session with `?session=<id>`; without it a NEW session
 *   is created (the panel's original behaviour), and that one is killed when its
 *   last client disconnects. Agent-created sessions (`persist: true`) stay alive.
 *
 * Why a PTY and not a pipe: a shell that is not attached to a TTY disables line
 * editing, colours and prompts, and most interactive CLIs (npm init, git rebase
 * -i, editors) refuse to run at all. node-pty allocates a real ConPTY on Windows
 * and a forkpty elsewhere, so the terminal behaves exactly like one the user
 * opened.
 *
 * node-pty is a NATIVE module. It is loaded lazily and its absence is not fatal:
 * the HTTP API keeps working and the terminal endpoints answer with a clear
 * error, so an EXE built without the native binary degrades instead of crashing.
 */
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { audit } = require('./audit');

/** Max concurrent terminal sessions per EXE process (a runaway client cannot fork-bomb). */
const MAX_SESSIONS = 16;
/** Max bytes buffered for a client that is not reading (backpressure guard). */
const MAX_BUFFERED_BYTES = 4 * 1024 * 1024;
/** Max scrollback kept per session for re-attach + agent reads (~512 KB). */
const MAX_OUTPUT_BYTES = 512 * 1024;
/** Max a read() will block waiting for new output. */
const MAX_WAIT_MS = 30_000;

let ptyModule = null;
let ptyLoadError = null;
function loadPty() {
    if (ptyModule || ptyLoadError) return ptyModule;
    try {
        // eslint-disable-next-line global-require
        ptyModule = require('node-pty');
    } catch (e) {
        ptyLoadError = e;
    }
    return ptyModule;
}

/** True when the native PTY module is available in this build. */
function ptyAvailable() {
    return !!loadPty();
}

/**
 * The shell to spawn when a caller does not name one.
 *
 * Windows defaults to PowerShell - deliberately, following VS Code, which
 * defaults to PowerShell on Windows because cmd.exe cannot do shell integration
 * (no rc file, no pre-exec hook), so a cmd default silently loses the busy
 * badge, live exit code and cwd. Prefer PowerShell 7 (`pwsh`), then Windows
 * PowerShell, then cmd as the last resort.
 *
 * A per-call `shell` wins over this, and the terminal panel's profile dropdown
 * lets the user PIN another profile as their default (stored in the browser per
 * remote machine) - that dropdown is the only place the default is set.
 */
function defaultShell() {
    if (process.platform === 'win32') {
        const sys = process.env.SystemRoot || 'C:\\Windows';
        const pf = process.env.ProgramFiles || 'C:\\Program Files';
        const candidates = [
            path.join(pf, 'PowerShell', '7', 'pwsh.exe'),
            path.join(sys, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
        ];
        for (const c of candidates) {
            try { if (fs.existsSync(c)) return c; } catch { /* next */ }
        }
        return process.env.ComSpec || 'powershell.exe';
    }
    return process.env.SHELL || '/bin/bash';
}

// ── Shell integration (OSC 133 / OSC 7) ───────────────────────────────────
//
// VS Code learns three things from shell integration: a command's exit code,
// the shell's live cwd, and whether a command is currently RUNNING (so it can
// label a terminal "busy" / "waiting"). VS Code gets them from OSC sequences
// the shell prints around every command:
//
//   ESC ] 133 ; A            prompt start
//   ESC ] 133 ; B            prompt end (the command line begins)
//   ESC ] 133 ; C            command started (pre-exec)
//   ESC ] 133 ; D ; <exit>   command finished, with its exit code
//   ESC ] 7 ; file://<host><path>   cwd changed
//
// We inject the SAME hooks, NON-destructively: the injected bash/zsh rc file
// SOURCES the user's own rc FIRST (aliases, prompt and env all kept), and only
// then adds the hooks. cmd.exe has no hook at all, so it keeps the sentinel
// path in runInSession() and reports an UNKNOWN busy state.
//
// The sequences are left IN the byte stream (xterm.js ignores unknown OSC), so
// a later panel build can turn them into command decorations.

/** Matches OSC 133 <code>[;<params>] terminated by BEL or ST. */
// eslint-disable-next-line no-control-regex
const OSC133_RE = /\x1b\]133;([A-Za-z])(?:;([^\x07\x1b]*))?(?:\x07|\x1b\\)/g;
/** Matches OSC 7 file://<host><path> terminated by BEL or ST. */
// eslint-disable-next-line no-control-regex
const OSC7_RE = /\x1b\]7;file:\/\/([^\x07\x1b]*)(?:\x07|\x1b\\)/g;

/** Decode the cwd out of an OSC 7 payload (`file://host/path`). */
function decodeOscCwd(rest) {
    try {
        const slash = rest.indexOf('/');
        if (slash === -1) return '';
        let p = decodeURIComponent(rest.slice(slash));
        // Windows paths arrive as `/C:/Users/...`; drop the leading slash.
        if (process.platform === 'win32' && /^\/[A-Za-z]:/.test(p)) p = p.slice(1);
        return p;
    } catch { return ''; }
}

/** bash integration rc file - sources the user's own rc, then adds the hooks. */
const BASH_INTEGRATION_RC = [
    '# vcore terminal shell integration (bash). Non-destructive: your rc runs first.',
    '[ -f "$HOME/.bashrc" ] && . "$HOME/.bashrc"',
    '__vcore_prompt() {',
    '  local __vc=$?',
    "  printf '\\033]133;D;%s\\007' \"$__vc\"",
    "  printf '\\033]133;A\\007'",
    "  printf '\\033]7;file://%s%s\\007' \"${HOSTNAME:-localhost}\" \"$PWD\"",
    '}',
    'if [ -n "${PROMPT_COMMAND:-}" ]; then PROMPT_COMMAND="__vcore_prompt;${PROMPT_COMMAND}"; else PROMPT_COMMAND="__vcore_prompt"; fi',
    // PS0 is expanded right after a command is READ, before it RUNS - the
    // pre-exec hook, with none of the DEBUG-trap recursion problems.
    "PS0='\\033]133;C\\007'",
    'PS1="${PS1:-\\$ }\\[\\033]133;B\\007\\]"',
].join('\n') + '\n';

/** zsh: ZDOTDIR is redirected to us, so our rc sources the user's then hooks. */
const ZSH_INTEGRATION_ENV = '[ -f "$HOME/.zshenv" ] && source "$HOME/.zshenv"\n';
const ZSH_INTEGRATION_RC = [
    '# vcore terminal shell integration (zsh). Non-destructive: your rc runs first.',
    '[ -f "$HOME/.zshrc" ] && source "$HOME/.zshrc"',
    '__vcore_prompt() {',
    '  local __vc=$?',
    "  printf '\\033]133;D;%s\\007' \"$__vc\"",
    "  printf '\\033]133;A\\007'",
    "  printf '\\033]7;file://%s%s\\007' \"${HOST:-localhost}\" \"$PWD\"",
    '}',
    '__vcore_preexec() { printf "\\033]133;C\\007"; }',
    'autoload -Uz add-zsh-hook 2>/dev/null && { add-zsh-hook precmd __vcore_prompt; add-zsh-hook preexec __vcore_preexec; }',
    "PROMPT=\"${PROMPT}\"$'\\e]133;B\\e\\\\'",
].join('\n') + '\n';

/** PowerShell: wrap the prompt function and hook Enter via PSReadLine. */
const PS_INTEGRATION_SCRIPT = [
    // Hide progress bars (Invoke-WebRequest, Copy-Item, ...) - they otherwise
    // flood the captured output the agent has to read.
    '$ProgressPreference = [System.Management.Automation.ActionPreference]::SilentlyContinue',
    '$__vcoreOrig = $function:prompt',
    'function global:prompt {',
    '  $ec = $LASTEXITCODE; if ($null -eq $ec) { $ec = 0 }',
    '  $e = [char]27; $b = [char]7',
    '  [Console]::Write("$e]133;D;$ec$b")',
    '  [Console]::Write("$e]133;A$b")',
    '  [Console]::Write("$e]7;file://$env:COMPUTERNAME/$($PWD.Path.Replace([char]92,[char]47))$b")',
    '  $out = if ($__vcoreOrig) { & $__vcoreOrig } else { "PS $($PWD.Path)> " }',
    '  return "$out$e]133;B$b"',
    '}',
    // Reset the native exit code as the line is ACCEPTED: a command that runs
    // only CMDLETS then reports 0 instead of a STALE $LASTEXITCODE from an
    // earlier native command - the reason a successful `where.exe` / `git
    // --version` was reported as exit -1.
    'try { Set-PSReadLineKeyHandler -Key Enter -ScriptBlock { $global:LASTEXITCODE = 0; [Console]::Write("$([char]27)]133;C$([char]7)"); [Microsoft.PowerShell.PSConsoleReadLine]::AcceptLine() } } catch {}',
].join('\n');

/** Detected shell, and whether we could install integration for it. */
function integrationFamily(shell) {
    const s = String(shell || '').toLowerCase();
    if (s.includes('powershell') || s.includes('pwsh')) return 'powershell';
    if (s.includes('cmd')) return 'cmd';
    if (s.includes('zsh')) return 'zsh';
    if (s.includes('bash') || s.includes('sh')) return 'bash';
    return process.platform === 'win32' ? 'cmd' : 'bash';
}

/** Dir holding the injected rc files (one per EXE process). */
let integrationDir = null;
function ensureIntegrationDir() {
    if (!integrationDir) {
        integrationDir = path.join(os.tmpdir(), 'vcore-term-' + process.pid);
        try { fs.mkdirSync(integrationDir, { recursive: true }); } catch { /* best effort */ }
    }
    return integrationDir;
}

/**
 * Shell + extra args/env so it emits OSC 133. Falls back to `integration:false`
 * (no args) when the rc cannot be written, so the shell still starts - the
 * sentinel path in runInSession() keeps working without it.
 */
function integrationFor(shell) {
    // Escape hatch: VCORE_TERM_INTEGRATION=0 disables the injected hooks, so a
    // shell whose prompt the hooks disturb can fall back to the sentinel path.
    if (process.env.VCORE_TERM_INTEGRATION === '0') return { args: [], env: {}, integration: false };
    const fam = integrationFamily(shell);
    try {
        if (fam === 'bash') {
            const rc = path.join(ensureIntegrationDir(), 'vcore-bashrc');
            fs.writeFileSync(rc, BASH_INTEGRATION_RC);
            return { args: ['--rcfile', rc], env: {}, integration: true };
        }
        if (fam === 'zsh') {
            const dir = ensureIntegrationDir();
            fs.writeFileSync(path.join(dir, '.zshenv'), ZSH_INTEGRATION_ENV);
            fs.writeFileSync(path.join(dir, '.zshrc'), ZSH_INTEGRATION_RC);
            return { args: [], env: { ZDOTDIR: dir }, integration: true };
        }
        if (fam === 'powershell') {
            return { args: ['-NoLogo', '-NoExit', '-Command', PS_INTEGRATION_SCRIPT], env: {}, integration: true };
        }
    } catch { /* fall through to no integration */ }
    // cmd.exe (and any failure) - no hook; the sentinel path still gives `run`
    // its exit code, but the passive busy state stays unknown.
    return { args: [], env: {}, integration: false };
}

/** Shell profiles to offer in the panel (and to `terminal` action=create). */
function listShells() {
    const out = [];
    const push = (name, p) => {
        if (!p) return;
        try { if (fs.existsSync(p) && !out.some((s) => s.path === p)) out.push({ name, path: p }); } catch { /* skip */ }
    };
    if (process.platform === 'win32') {
        const sys = process.env.SystemRoot || 'C:\\Windows';
        push('PowerShell', path.join(sys, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'));
        push('PowerShell 7', path.join(process.env.ProgramFiles || 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe'));
        push('Command Prompt', process.env.ComSpec || path.join(sys, 'System32', 'cmd.exe'));
        push('Git Bash', 'C:\\Program Files\\Git\\bin\\bash.exe');
        push('WSL', path.join(sys, 'System32', 'wsl.exe'));
    } else {
        push('Zsh', '/bin/zsh');
        push('Bash', '/bin/bash');
        push('Sh', '/bin/sh');
    }
    // The user's own shell always comes first, renamed to "Default" and moved
    // up rather than added again (its path is often already in the list).
    const own = defaultShell();
    if (own) {
        const idx = out.findIndex((s) => s.path === own);
        const entry = idx >= 0 ? { ...out[idx], name: 'Default' } : { name: 'Default', path: own };
        if (idx >= 0) out.splice(idx, 1);
        out.unshift(entry);
    }
    return out;
}

/**
 * Attach the terminal WebSocket endpoint to an existing HTTP server and expose
 * the session registry to the REST layer via the returned handle.
 *
 * The WS side is implemented on the raw `upgrade` event rather than a ws
 * library: the EXE is zero-dependency by design, and the RFC 6455 handshake plus
 * frame codec for this narrow use is a few dozen lines. Keeping it here also
 * means the token check runs BEFORE the socket is accepted.
 *
 * @param {import('http').Server} server
 * @param {() => { tokens: string[], folder: string }} getState
 * @param {(line: string) => void} logLine
 * @param {(ticket: string, pathname: string, key: string) => boolean} redeemTicket
 */
function attachTerminal(server, getState, logLine, redeemTicket, resolveCwd) {
    /** Live sessions, keyed by id. */
    const sessions = new Map();

    // ── Session lifecycle ────────────────────────────────────────────────

    /**
     * Create a new PTY session. `persist: true` (agent-created) keeps it alive
     * after its last client disconnects; otherwise the last disconnect closes it
     * (the panel's original behaviour).
     */
    function createSession(opts = {}) {
        const pty = loadPty();
        if (!pty) return { error: 'node-pty is not available in this build' + (ptyLoadError ? ' (' + ptyLoadError.message + ')' : '') };
        if (sessions.size >= MAX_SESSIONS) return { error: 'Too many terminal sessions (max ' + MAX_SESSIONS + ').' };
        const state = getState();
        const shell = opts.shell || defaultShell();
        const cwd = opts.cwd || state.folder;
        const integ = integrationFor(shell);
        let term;
        try {
            term = pty.spawn(shell, integ.args, {
                name: 'xterm-256color',
                cols: Math.max(2, Math.min(1000, parseInt(opts.cols, 10) || 80)),
                rows: Math.max(2, Math.min(1000, parseInt(opts.rows, 10) || 24)),
                cwd,
                env: { ...process.env, ...integ.env, TERM: 'xterm-256color', VCORE_REMOTE: '1' },
            });
        } catch (e) {
            return { error: 'Failed to start shell: ' + e.message };
        }
        const session = {
            id: crypto.randomBytes(8).toString('hex'),
            term,
            shell,
            cwd,
            pid: term.pid,
            startedAt: new Date().toISOString(),
            buffer: '',
            offset: 0,       // total chars ever produced (buffer is the tail)
            clients: new Set(),
            waiters: [],
            closed: false,
            exited: false,
            exitCode: null,
            persist: opts.persist === true,
            // Shell integration: true when OSC 133 hooks were installed, so the
            // shell reports its live cwd, each command's exit code and whether a
            // command is RUNNING (the source of `busy`). false for cmd.exe.
            integration: integ.integration,
            // 'prompt' = sitting at a prompt, 'running' = a command is executing.
            phase: 'prompt',
            busy: false,
            lastExitCode: null,
            lastCommandDurationMs: null,
            /** When output last arrived - the progress clock behind `idleMs`. */
            lastOutputAt: Date.now(),
            /** OSC 133 completion counter and the last C (pre-exec) offset. */
            dSeq: 0,
            lastC: 0,
            /**
             * When the CURRENT command started (epoch ms, null when idle). The
             * panel shows a live elapsed time next to a busy tab, and only this
             * instant makes that timer survive a page reload: the browser's own
             * "seen it running since" clock restarts at zero every time the
             * panel remounts, which read as the timer resetting.
             */
            _cmdStart: null,
            /** Set when a client asks the panel to REVEAL this session. */
            focusRequestedAt: opts.focus ? Date.now() : 0,
            /** User asked a pending `run` to stop waiting and report progress. */
            releaseRequested: false,
            // Sharing scope: the workspace the chat is pinned to
            // (e.g. 'remote:<id>:D:/workspace'). Sessions with the same scope are
            // shared (two chats on the SAME folder); a different folder is a
            // different pool. '' = the machine's default shared root.
            scope: String(opts.scope ?? ''),
        };
        sessions.set(session.id, session);
        term.onData((data) => onData(session, data));
        term.onExit(({ exitCode }) => onExit(session, exitCode));
        logLine('terminal: session ' + session.id + ' started (' + shell + ', persist=' + session.persist + ')');
        audit({ action: 'terminal', event: 'open', session: session.id, shell, persist: session.persist }, logLine);
        return { session };
    }

    function onData(session, data) {
        if (session.closed) return;
        const base = session.offset;
        session.offset += data.length;
        session.lastOutputAt = Date.now();
        session.buffer += data;
        if (session.buffer.length > MAX_OUTPUT_BYTES) {
            session.buffer = session.buffer.slice(session.buffer.length - MAX_OUTPUT_BYTES);
        }
        if (session.integration) parseControl(session, data, base);
        for (const socket of session.clients) sendBinary(socket, Buffer.from(data, 'utf8'), session);
        wake(session);
    }

    /**
     * Read the OSC 133 / OSC 7 control sequences out of a chunk and update the
     * session's live state (`phase`, `busy`, `lastExitCode`, `cwd`). `base` is
     * the absolute char offset of `data[0]` in the output stream, so the C
     * (pre-exec) position can be recorded exactly - a `run` slices its output
     * from there.
     */
    function parseControl(session, data, base) {
        let m;
        // Did any marker change what the panel shows (phase / busy / exit code)?
        // Only then is a state frame worth a socket write.
        let changed = false;
        OSC7_RE.lastIndex = 0;
        while ((m = OSC7_RE.exec(data)) !== null) {
            const p = decodeOscCwd(m[1]);
            if (p) session.cwd = p;
        }
        OSC133_RE.lastIndex = 0;
        while ((m = OSC133_RE.exec(data)) !== null) {
            const code = m[1];
            const param = m[2] || '';
            if (code === 'C') {
                session.phase = 'running';
                session.busy = true;
                session._cmdStart = Date.now();
                // Absolute offset just after the C marker: the command's own
                // output starts here (the echoed command line is BEFORE it).
                session.lastC = base + m.index + m[0].length;
                changed = true;
            } else if (code === 'D') {
                const ec = parseInt(param, 10);
                session.lastExitCode = Number.isFinite(ec) ? ec : null;
                // Monotonic completion counter: a `run` records it before writing
                // and treats an INCREASE as "my command finished" - robust even
                // when the command is so fast we never observe the C (running)
                // state, and it avoids matching a stale prompt.
                session.dSeq = (session.dSeq || 0) + 1;
                if (session._cmdStart) {
                    session.lastCommandDurationMs = Date.now() - session._cmdStart;
                    session._cmdStart = null;
                }
                session.phase = 'prompt';
                session.busy = false;
                changed = true;
            } else if (code === 'A' || code === 'B') {
                // A/B bracket the prompt itself; treat the prompt as idle.
                session.phase = 'prompt';
                session.busy = false;
                changed = true;
            }
        }
        // Push it: the panel must not have to poll to paint a running command.
        if (changed) broadcastState(session);
    }

    function onExit(session, code) {
        session.exited = true;
        session.exitCode = code;
        session.busy = false;
        for (const socket of session.clients) sendText(socket, { type: 'exit', code });
        broadcastState(session);
        wake(session);
        // Keep the session briefly so a final read() can pick up the exit, then drop it.
        const t = setTimeout(() => closeById(session.id, 'process exited'), 5_000);
        if (t.unref) t.unref();
    }

    /** Resolve everyone waiting in read(); they re-snapshot on wake. */
    function wake(session) {
        const waiters = session.waiters;
        session.waiters = [];
        for (const w of waiters) w();
    }

    function closeById(id, reason) {
        const session = sessions.get(id);
        if (!session || session.closed) return false;
        session.closed = true;
        sessions.delete(id);
        wake(session);
        for (const socket of session.clients) {
            sendText(socket, { type: 'exit', code: session.exitCode });
            try { socket.end(); } catch { /* gone */ }
        }
        session.clients.clear();
        try { session.term.kill(); } catch { /* already gone */ }
        logLine('terminal: session ' + id + ' closed (' + reason + ')');
        audit({ action: 'terminal', event: 'close', session: id, reason }, logLine);
        return true;
    }

    /** The session for `id` when it exists AND belongs to `scope` (undefined = any). */
    function scoped(id, scope) {
        const s = sessions.get(id);
        if (!s) return null;
        if (scope !== undefined && scope !== null && String(s.scope) !== String(scope)) return null;
        return s;
    }

    function listSessions(scope) {
        return [...sessions.values()]
            .filter((s) => scope === undefined || scope === null || String(s.scope) === String(scope))
            .map((s) => ({                id: s.id,
                shell: s.shell,
                cwd: s.cwd,
                pid: s.pid,
                startedAt: s.startedAt,
                clients: s.clients.size,
                persist: s.persist,
                exited: s.exited,
                exitCode: s.exitCode,
                scope: s.scope,
                // Shell integration + live command state (for the panel badge and
                // for the agent to know whether a command is still running).
                integration: !!s.integration,
                phase: s.phase,
                busy: !!s.busy,
                lastExitCode: s.lastExitCode,
                lastCommandDurationMs: s.lastCommandDurationMs,
                // Start of the command that is running RIGHT NOW, so a reattached
                // panel can keep counting instead of starting from zero.
                cmdStartedAt: s._cmdStart || null,
                // Progress: ms since this shell last produced output. With
                // `busy` true and idleMs large, a command has gone quiet.
                idleMs: Date.now() - (s.lastOutputAt || Date.now()),
                lastOutputAt: s.lastOutputAt || null,
                focusRequestedAt: s.focusRequestedAt || 0,
            }));
    }

    /**
     * Structured "unknown session" error. A bare `Session not found: <id>` made a
     * stale id a mystery (report #3/#11): include a CODE and the sessions the
     * caller can still use, and distinguish "gone" from "different chat folder"
     * (the scope mismatch that silently returned an empty list before).
     */
    function notFound(id, scope) {
        const active = listSessions(scope).map((s) => s.id);
        if (sessions.get(id)) {
            return {
                error: 'Session not found in this chat folder: ' + id,
                code: 'SESSION_SCOPE_MISMATCH',
                sessionId: id,
                activeSessions: active,
                hint: 'That terminal belongs to a different chat folder on this machine. Use one of activeSessions.',
            };
        }
        return {
            error: 'Session not found: ' + id,
            code: 'SESSION_NOT_FOUND',
            sessionId: id,
            activeSessions: active,
            hint: 'It was closed, its shell exited, or this app restarted. Use one of activeSessions (or omit sessionId on run to reuse an idle terminal).',
        };
    }

    function writeInput(id, data, scope) {
        const session = scoped(id, scope);
        if (!session) return notFound(id, scope);
        if (session.exited || session.closed) return { error: 'Session has exited.' };
        try { session.term.write(String(data)); } catch (e) { return { error: 'Write failed: ' + e.message }; }
        return { ok: true };
    }

    /** Snapshot of output since `since` (absolute char offset). */
    function snapshot(session, since) {
        const bufStart = session.offset - session.buffer.length;
        const from = Math.max(since, bufStart);
        return {
            data: session.buffer.slice(from - bufStart),
            offset: session.offset,
            truncated: since < bufStart,
            exited: session.exited,
            exitCode: session.exitCode,
            // Live state, so a reader learns as much from a `read` as from the
            // session list: is a command still running, and what did the last
            // one return.
            cwd: session.cwd,
            integration: !!session.integration,
            phase: session.phase,
            busy: !!session.busy,
            lastExitCode: session.lastExitCode,
            // ms since the shell last produced output - the progress clock.
            idleMs: Date.now() - (session.lastOutputAt || Date.now()),
        };
    }

    /**
     * Read output produced after `since`. When nothing new is available and
     * `waitMs > 0`, blocks (long-poll) until data arrives, the session exits, or
     * the wait elapses - so an agent can "wait for the command to react".
     */
    function readOutput(id, since, waitMs, scope) {
        const session = scoped(id, scope);
        if (!session) return Promise.resolve(notFound(id, scope));
        const s0 = Math.max(0, Number(since) || 0);
        if (session.offset > s0 || session.exited || session.closed) return Promise.resolve(snapshot(session, s0));
        const ms = Math.min(Math.max(Number(waitMs) || 0, 0), MAX_WAIT_MS);
        if (!ms) return Promise.resolve(snapshot(session, s0));
        return new Promise((resolve) => {
            let done = false;
            const finish = () => {
                if (done) return;
                done = true;
                clearTimeout(timer);
                resolve(snapshot(session, s0));
            };
            const timer = setTimeout(finish, ms);
            if (timer.unref) timer.unref();
            session.waiters.push(finish);
        });
    }

    // ── Structured "run a command" (exit code without shell integration) ──
    // VS Code gets an exit code from shell integration (OSC 133). cmd.exe has no
    // hook for that, so instead we wrap the command with a printable sentinel and
    // parse it - works on cmd / PowerShell / bash alike. Runs in the EXISTING
    // session, so it keeps its state (cwd, env, an authenticated login).
    const EXIT_MARKER = '__VCORE_EXIT__';

    /** cmd | powershell | posix - decides the sentinel syntax. */
    function shellFamily(shell) {
        const s = String(shell || '').toLowerCase();
        if (s.includes('powershell') || s.includes('pwsh')) return 'powershell';
        if (s.includes('cmd')) return 'cmd';
        if (s.includes('bash') || s.includes('zsh') || s.endsWith('sh') || s.includes('/sh')) return 'posix';
        return process.platform === 'win32' ? 'cmd' : 'posix';
    }

    /** Wrap a command so its exit code is echoed as `<marker><code>`. */
    function wrapWithSentinel(command, family) {
        const cmd = String(command);
        if (family === 'powershell') {
            // Reset $LASTEXITCODE first so a CMDLET-only command reports 0, not a
            // stale native code from an earlier command (the false -1).
            return `$global:LASTEXITCODE = 0; & { ${cmd} }; $__vc = $LASTEXITCODE; if ($null -eq $__vc) { $__vc = 0 }; Write-Output ("${EXIT_MARKER}" + $__vc)`;
        }
        if (family === 'cmd') {
            // `%errorlevel%` is expanded when the line is PARSED, so a plain
            // `& echo %errorlevel%` reports the PREVIOUS command's code. `call
            // echo ...%^errorlevel%` defers the expansion to a second pass, so it
            // reads the code the command just set.
            return `( ${cmd} ) & call echo ${EXIT_MARKER}%^errorlevel%`;
        }
        return `( ${cmd} ); printf '${EXIT_MARKER}%s\\n' "$?"`;
    }

    /** A window of the session buffer, by ABSOLUTE offsets (clamped). */
    function sliceFrom(session, from, to) {
        const bufStart = session.offset - session.buffer.length;
        const a = Math.max(from, bufStart);
        const b = Math.min(to, session.offset);
        if (b <= a) return '';
        return session.buffer.slice(a - bufStart, b - bufStart);
    }

    /** Run `command` in the session and resolve with its output + exit code. */
    async function runInSession(session, command, timeoutMs) {
        // The first OSC 133 D comes from shell startup, before any command.
        // Wait for that prompt so the first run cannot finish with empty output.
        if (session.integration && !session.dSeq) {
            const until = Date.now() + 5000;
            while (!session.dSeq && !session.exited && !session.closed && Date.now() < until) {
                await new Promise(resolve => setTimeout(resolve, 25));
            }
            if (!session.dSeq) return { error: 'Shell is not ready yet. Retry the command.' };
        }
        const family = shellFamily(session.shell);
        const startOffset = session.offset;
        const integration = !!session.integration;
        // With integration we write the RAW command and let OSC 133 delimit its
        // output: the shell echoes the typed line BEFORE the C (pre-exec) marker,
        // so the buffer from C to D holds ONLY the command's own output - no
        // echoed wrapper, no sentinel line, no prompt, and a REAL exit code from
        // D. Without integration the sentinel wrapper is the only exit-code path.
        if (!integration) {
            session.phase = 'running';
            session.busy = true;
        }
        const dSeqAtStart = session.dSeq || 0;
        const finish = (out) => {
            session.phase = 'prompt';
            session.busy = false;
            session._cmdStart = null;
            if (out && out.exitCode != null) session.lastExitCode = out.exitCode;
            return out;
        };
        const line = integration ? command : wrapWithSentinel(command, family);
        try { session.term.write(line + '\r'); } catch (e) { return finish({ error: 'Write failed: ' + e.message }); }
        // The command is on its way into the shell NOW. With integration the C
        // marker re-stamps this a few ms later (and clears it at D); without
        // integration this is the only start clock the panel can report.
        session._cmdStart = Date.now();
        const deadline = Date.now() + Math.min(Math.max(Number(timeoutMs) || 60000, 1000), 600000);
        // Exit codes can be NEGATIVE (`$LASTEXITCODE = -1`, some cmd errorlevels),
        // so the marker reads `__VCORE_EXIT__-1` as often as `__VCORE_EXIT__0`.
        // Matching only `\d+` dropped the negative ones and hung the run until its
        // timeout even though the command HAD finished.
        const re = /__VCORE_EXIT__(-?\d+)/g;
        // Where the command's OWN output starts (just after the C marker).
        let cmdStart = integration && session.lastC > startOffset ? session.lastC : null;
        for (;;) {
            const snap = snapshot(session, startOffset);
            if (integration) {
                if (session.lastC > startOffset) cmdStart = session.lastC;
                // Completion: the shell emitted a NEW D (it returned to a prompt)
                // since we started - catches a command too fast to observe running.
                if ((session.dSeq || 0) > dSeqAtStart) {
                    return finish({
                        output: sliceFrom(session, cmdStart == null ? startOffset : cmdStart, snap.offset),
                        offset: snap.offset,
                        exitCode: session.lastExitCode,
                        timedOut: false,
                        exited: false,
                    });
                }
            } else {
                let last = null;
                let m;
                re.lastIndex = 0;
                while ((m = re.exec(snap.data)) !== null) last = m;
                if (last) {
                    const markerIdx = snap.data.lastIndexOf(last[0]);
                    return finish({
                        output: snap.data.slice(0, markerIdx),
                        offset: snap.offset,
                        exitCode: Number(last[1]),
                        timedOut: false,
                        exited: session.exited,
                    });
                }
            }
            if (session.exited || session.closed) {
                return finish({ output: snap.data, offset: snap.offset, exitCode: session.exitCode, timedOut: false, exited: true });
            }
            // The USER clicked "continue" in the chat (force a progress check):
            // stop waiting now, hand back what we have, and leave the command
            // RUNNING so the assistant can `read` it and report instead of
            // blocking the whole run.
            if (session.releaseRequested) {
                session.releaseRequested = false;
                return finish({ output: integration ? sliceFrom(session, cmdStart == null ? startOffset : cmdStart, snap.offset) : snap.data, offset: snap.offset, exitCode: null, timedOut: false, released: true, exited: false });
            }
            const remaining = deadline - Date.now();
            if (remaining <= 0) {
                return finish({ output: integration ? sliceFrom(session, cmdStart == null ? startOffset : cmdStart, snap.offset) : snap.data, offset: snap.offset, exitCode: null, timedOut: true, exited: false });
            }
            await readOutput(session.id, session.offset, Math.min(remaining, 2000));
        }
    }

    // ── WebSocket upgrade ────────────────────────────────────────────────

    server.on('upgrade', (req, socket, _head) => {
        let url;
        try {
            url = new URL(req.url, 'http://localhost');
        } catch {
            socket.destroy();
            return;
        }
        if (url.pathname !== '/api/terminal/ws') {
            // Not ours - leave the socket alone so another upgrade handler
            // (e.g. the browser frame stream) can serve it.
            return;
        }

        // Auth: a one-shot `?ticket=` (what the VCORE API uses - the bearer
        // token stays in an Authorization header on the ticket request so it
        // never appears in a socket URL, which endpoint protection reads as a
        // reverse shell) or an Authorization header.
        const state = getState();
        const header = String(req.headers['authorization'] || '');
        const bearer = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
        const ticket = url.searchParams.get('ticket') || '';
        const ok = ticket
            ? redeemTicket(ticket, url.pathname, '')
            : Array.isArray(state.tokens) && !!bearer && state.tokens.some((t) => timingSafeEqualStr(bearer, t));
        if (!ok) {
            socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
            socket.destroy();
            return;
        }

        const requestedId = url.searchParams.get('session') || '';
        // The workspace the panel/agent is attached to. A different folder is a
        // different pool, so an attach must match it.
        const scope = url.searchParams.get('scope') ?? '';
        const existing = requestedId ? sessions.get(requestedId) : null;
        if (requestedId && !existing) {
            socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
            socket.destroy();
            return;
        }
        if (existing && String(existing.scope) !== String(scope)) {
            socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
            socket.destroy();
            return;
        }

        const pty = loadPty();
        if (!pty) {
            socket.write('HTTP/1.1 501 Not Implemented\r\nConnection: close\r\n\r\n');
            socket.destroy();
            logLine('terminal: node-pty is not available in this build (' + (ptyLoadError && ptyLoadError.message) + ')');
            return;
        }

        // Complete the RFC 6455 handshake.
        const key = req.headers['sec-websocket-key'];
        if (!key) {
            socket.destroy();
            return;
        }
        const accept = crypto.createHash('sha1')
            .update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
            .digest('base64');
        socket.write(
            'HTTP/1.1 101 Switching Protocols\r\n' +
            'Upgrade: websocket\r\n' +
            'Connection: Upgrade\r\n' +
            'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n',
        );
        socket.setNoDelay(true);

        let session = existing;
        if (!session) {
            // Start a panel-created shell in the CHAT's folder (passed by the
            // proxy), not the machine's default root - a portable EXE otherwise
            // resolves an empty cwd to its %TEMP% extraction dir. `shell` lets
            // the panel open a specific profile (PowerShell, Git Bash, ...).
            let cwd;
            const folderParam = url.searchParams.get('folder') || '';
            if (folderParam && typeof resolveCwd === 'function') {
                try { cwd = resolveCwd(folderParam); } catch { cwd = undefined; }
            }
            const shellParam = url.searchParams.get('shell') || '';
            // PERSIST: a panel terminal must SURVIVE the panel being hidden or
            // remounted (surface switch, or the user closing the panel header) -
            // it is destroyed ONLY when the user closes its TAB, which the API
            // forwards as a DELETE. With persist:false the last client
            // disconnect killed the shell, so merely hiding the panel silently
            // lost the terminal.
            const created = createSession({ persist: true, scope, cwd, ...(shellParam ? { shell: shellParam } : {}) });
            if (created.error) {
                sendText(socket, { type: 'error', message: created.error });
                socket.end();
                return;
            }
            session = created.session;
        }
        attachSocket(socket, session, req);
    });

    /**
     * The live command state of ONE session, as a control frame.
     *
     * Why push it: a panel tab's dot is `busy`, and the only way it learned that
     * was a 3 s poll of /api/terminal/sessions filtered by the chat's scope. When
     * that poll's scope did not line up with the session (a folder picked after
     * the panel mounted, two chats on one machine) the list came back without the
     * tab's session and the dot stayed GREEN for the whole build - the reported
     * "the dot never changes while the repack runs". The state now rides the SAME
     * socket that carries the output: if the user can see the bytes, they get the
     * dot, and it arrives the instant OSC 133 says the command started or ended.
     *
     * `lastExitCode` is what makes a FAILED command visible: 0 (or null) is a
     * normal idle tab, anything else is the "last command failed" warning.
     */
    function stateMessage(session) {
        return {
            type: 'state',
            id: session.id,
            phase: session.phase,
            busy: !!session.busy,
            lastExitCode: session.lastExitCode,
            // When the running command began (remote clock), so a reload keeps
            // counting instead of restarting at zero.
            cmdStartedAt: session._cmdStart || null,
            lastCommandDurationMs: session.lastCommandDurationMs,
            exited: !!session.exited,
            exitCode: session.exitCode,
        };
    }

    /** Send the state to EVERY client attached to `session`. */
    function broadcastState(session) {
        if (!session.clients || session.clients.size === 0) return;
        const msg = stateMessage(session);
        for (const socket of session.clients) sendText(socket, msg);
    }

    function attachSocket(socket, session, req) {
        session.clients.add(socket);
        sendText(socket, { type: 'ready', id: session.id, pid: session.pid, shell: session.shell, cwd: session.cwd });
        // Same breath as `ready`: the live phase. A tab that attaches to a
        // session whose build is ALREADY running shows the running dot at once,
        // without waiting for the panel's next poll.
        sendText(socket, stateMessage(session));
        // Replay the scrollback so a late client sees the current tail. Clear
        // first so a partial stream does not render as a broken screen.
        if (session.buffer) sendBinary(socket, Buffer.from('\x1b[2J\x1b[H' + session.buffer, 'utf8'), session);
        if (session.exited) sendText(socket, { type: 'exit', code: session.exitCode });
        audit({ action: 'terminal', event: 'attach', session: session.id, client: session.clients.size, peer: req?.socket?.remoteAddress || '' }, logLine);

        let frameBuf = Buffer.alloc(0);
        socket.on('data', (chunk) => {
            frameBuf = Buffer.concat([frameBuf, chunk]);
            for (;;) {
                const frame = decodeFrame(frameBuf);
                if (!frame) break;
                frameBuf = frameBuf.subarray(frame.totalLength);
                if (frame.opcode === 0x8) { detach(); return; }
                if (frame.opcode === 0x9) { socket.write(encodeFrame(0xA, frame.payload)); continue; }
                if (frame.opcode === 0x1) { handleControl(session, socket, frame.payload.toString('utf8')); continue; }
                if (frame.opcode === 0x2) { try { session.term.write(frame.payload.toString('utf8')); } catch { /* gone */ } }
            }
        });
        socket.on('error', () => detach());
        socket.on('close', () => detach());

        function detach() {
            if (!session.clients.has(socket)) return;
            session.clients.delete(socket);
            audit({ action: 'terminal', event: 'detach', session: session.id, client: session.clients.size }, logLine);
            // A NON-persistent session dies with its last client. Panel and
            // agent sessions are persistent, so they keep running until they are
            // explicitly closed (a tab's X / DELETE) or the EXE stops - there is
            // deliberately NO idle timeout, so a dev server can run as long as
            // the user wants.
            if (!session.persist && session.clients.size === 0) closeById(session.id, 'last client disconnected');
        }
    }

    /** Handle a JSON control message from the client. */
    function handleControl(session, socket, text) {
        let msg;
        try {
            msg = JSON.parse(text);
        } catch {
            return;
        }
        if (!msg || typeof msg !== 'object') return;
        if (msg.type === 'input' && typeof msg.data === 'string') {
            try { session.term.write(msg.data); } catch { /* gone */ }
            return;
        }
        if (msg.type === 'resize') {
            const cols = Math.max(2, Math.min(1000, parseInt(msg.cols, 10) || 80));
            const rows = Math.max(2, Math.min(1000, parseInt(msg.rows, 10) || 24));
            try { session.term.resize(cols, rows); } catch { /* pty gone */ }
            return;
        }
        if (msg.type === 'ping') sendText(socket, { type: 'pong' });
    }

    /** Close every session (called when the HTTP server stops). */
    function closeAll() {
        for (const id of [...sessions.keys()]) closeById(id, 'server stopping');
    }

    /**
     * Ask the panel to REVEAL a session: the next poll sees a newer
     * focusRequestedAt and switches to that tab (VS Code "reveal terminal").
     */
    function focusSession(id, scope) {
        const s = scoped(id, scope);
        if (!s) return notFound(id, scope);
        s.focusRequestedAt = Date.now();
        return { ok: true, id, focusRequestedAt: s.focusRequestedAt };
    }

    /**
     * Ask a PENDING `run` on this session to stop waiting and report progress
     * now (the chat's "continue" action). The command is NOT killed - it keeps
     * running; the run just returns early so the assistant stays responsive.
     */
    function releaseSession(id, scope) {
        const s = scoped(id, scope);
        if (!s) return notFound(id, scope);
        s.releaseRequested = true;
        wake(s);
        return { ok: true, id };
    }

    return {
        closeAll,
        count: () => sessions.size,
        createSession,
        listSessions,
        writeInput,
        readOutput,
        focusSession,
        releaseSession,
        listShells,
        runInSession: (id, command, timeoutMs, scope) => {
            const s = scoped(id, scope);
            if (!s) return Promise.resolve(notFound(id, scope));
            return runInSession(s, command, timeoutMs);
        },
        closeSession: (id, scope) => {
            if (!scoped(id, scope)) return false;
            return closeById(id, 'closed by request');
        },
        /** Structured "unknown session" error (for routes that answer 404). */
        sessionError: (id, scope) => notFound(id, scope),
    };
}

// ── Minimal RFC 6455 frame codec ──────────────────────────────────────────
// Only what this endpoint needs: unmasked server->client frames, masked
// client->server frames, no extensions, no fragmentation reassembly beyond
// what a single frame carries (terminal input is always small).

/** Encode a server->client frame (never masked). */
function encodeFrame(opcode, payload) {
    const len = payload.length;
    let header;
    if (len < 126) {
        header = Buffer.alloc(2);
        header[1] = len;
    } else if (len < 65536) {
        header = Buffer.alloc(4);
        header[1] = 126;
        header.writeUInt16BE(len, 2);
    } else {
        header = Buffer.alloc(10);
        header[1] = 127;
        header.writeBigUInt64BE(BigInt(len), 2);
    }
    header[0] = 0x80 | opcode; // FIN + opcode
    return Buffer.concat([header, payload]);
}

function sendText(socket, obj) {
    if (socket.destroyed) return;
    try { socket.write(encodeFrame(0x1, Buffer.from(JSON.stringify(obj), 'utf8'))); } catch { /* gone */ }
}

function sendBinary(socket, buf, session) {
    if (socket.destroyed) return;
    // Backpressure guard: if the client stopped reading, drop the frame rather
    // than buffering without bound (a `yes` in the terminal would OOM us).
    if (session && socket.writableLength > MAX_BUFFERED_BYTES) return;
    try { socket.write(encodeFrame(0x2, buf)); } catch { /* gone */ }
}

/**
 * Decode one client frame from `buf`. Returns null when the buffer does not
 * yet hold a complete frame. Client frames MUST be masked (RFC 6455).
 */
function decodeFrame(buf) {
    if (buf.length < 2) return null;
    const opcode = buf[0] & 0x0f;
    const masked = (buf[1] & 0x80) !== 0;
    let len = buf[1] & 0x7f;
    let offset = 2;
    if (len === 126) {
        if (buf.length < 4) return null;
        len = buf.readUInt16BE(2);
        offset = 4;
    } else if (len === 127) {
        if (buf.length < 10) return null;
        len = Number(buf.readBigUInt64BE(2));
        offset = 10;
    }
    let mask = null;
    if (masked) {
        if (buf.length < offset + 4) return null;
        mask = buf.subarray(offset, offset + 4);
        offset += 4;
    }
    if (buf.length < offset + len) return null;
    const payload = Buffer.from(buf.subarray(offset, offset + len));
    if (mask) {
        for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
    }
    return { opcode, payload, totalLength: offset + len };
}

/** Constant-time string compare (length-safe). */
function timingSafeEqualStr(a, b) {
    const ab = Buffer.from(String(a));
    const bb = Buffer.from(String(b));
    if (ab.length !== bb.length) return false;
    return crypto.timingSafeEqual(ab, bb);
}

module.exports = { attachTerminal, ptyAvailable, listShells, integrationFor };
