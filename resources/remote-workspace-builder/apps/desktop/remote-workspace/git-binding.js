/*
 * Repository git binding: the ONE place that decides how a repo on THIS machine
 * authenticates a network git command.
 *
 * Why it lives in `.git/config` and nowhere else: git only consults the
 * repository's own configuration (plus the machine's), and a `git push` typed in
 * a shell has no session to look anything up with. Whatever the answer is, it has
 * to be readable BY GIT at the moment it runs. So the binding IS the config:
 *
 *   https-token  credential.helper = ""            (clear every earlier helper)
 *                credential.helper = !<launcher>   (this machine's VCORE helper)
 *                credential.useHttpPath = true     (git must send the repo path)
 *   ssh-key      core.sshCommand = ssh -i <key> -o IdentitiesOnly=yes -o BatchMode=yes
 *   system       neither: the machine's own chain answers (GCM, ~/.git-credentials,
 *                ssh key), exactly as if VCORE did not exist
 *
 * The token itself is NEVER here. The helper asks the agent over loopback and the
 * agent answers from memory (a grant VCORE pushed); a repo bound to an account
 * whose grant is missing fails loudly instead of silently pushing as somebody
 * else.
 *
 * Ownership is explicit because this file is the USER's repo:
 *   - our helper entries are recognised by the launcher name in the value
 *   - `credential.useHttpPath` is only touched while `vcore.credentialUseHttpPath`
 *     records that WE set it
 *   - `core.sshCommand` is only touched while `vcore.sshCommand` holds the exact
 *     value we wrote, so a command the person set themselves is never destroyed
 * Removal takes out our entries and nothing else.
 *
 * Zero dependencies, CommonJS: this runs inside the workspace agent.
 */
'use strict';

/** Recognises OUR entries anywhere in a config value. */
const HELPER_MARK = 'git-credential-vcore';

const MARK_USE_HTTP_PATH = 'vcore.credentialUseHttpPath';
const MARK_SSH_COMMAND = 'vcore.sshCommand';
/**
 * The `core.sshCommand` the PERSON had before we took the key over.
 *
 * `core.sshCommand` holds ONE value, so binding a key necessarily overwrites
 * whatever was there. Remembering it is what makes unbind a restore instead of a
 * deletion: a repository configured with `ssh -i ~/.ssh/work` must get that exact
 * command back, not an empty key.
 */
const MARK_SSH_PREVIOUS = 'vcore.sshCommandPrevious';

const TRANSPORTS = ['system', 'https-token', 'ssh-key'];

/**
 * Parse a git remote URL into {kind, host, path}.
 *
 * Only what the credential path needs: `ssh://git@host[:port]/owner/repo.git`,
 * the scp-like `git@host:owner/repo.git`, and `https://[user@]host/owner/repo`.
 * `path` keeps the repository path WITHOUT the leading slash and without a
 * trailing `.git`, because that is what a credential query carries and what the
 * agent matches a grant against.
 */
function parseGitRemote(raw) {
    const value = String(raw ?? '').trim();
    if (!value) return null;
    const stripSuffix = (p) => String(p ?? '').replace(/^\/+/, '').replace(/\.git$/i, '').replace(/\/+$/, '');

    // scp-like: git@github.com:owner/repo.git  (no scheme, a colon before any slash)
    const scp = /^(?:([^@/\s]+)@)?([^:/\s]+):(.+)$/.exec(value);
    if (scp && !/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(value)) {
        return { kind: 'ssh', host: scp[2].toLowerCase(), path: stripSuffix(scp[3]), user: scp[1] || null };
    }

    let url;
    try { url = new URL(value); } catch { return { kind: 'other', host: '', path: '', user: null }; }
    const host = String(url.hostname || '').toLowerCase();
    const path = stripSuffix(url.pathname);
    if (url.protocol === 'ssh:') return { kind: 'ssh', host, path, user: url.username || null };
    if (url.protocol === 'https:' || url.protocol === 'http:') {
        return { kind: 'https', host, path, user: url.username || null };
    }
    return { kind: 'other', host, path, user: null };
}

/** True when a config value is one of OUR launchers. */
const isOurHelper = (value) => {
    const v = String(value ?? '');
    return v.startsWith('!') && v.includes(HELPER_MARK);
};

/**
 * The `core.sshCommand` value for an ssh-key binding.
 *
 * `BatchMode=yes` is load-bearing, not cosmetic: a shell has no terminal, so an
 * ssh that stops to ask for a passphrase HANGS the agent's command until its
 * timeout instead of failing. With it, an unusable key fails immediately and
 * says why.
 */
function buildSshCommand({ keyPath } = {}) {
    const key = String(keyPath ?? '').trim();
    if (!key) return 'ssh -o BatchMode=yes';
    if (/[\r\n"]/.test(key)) throw new Error('The SSH key path contains a quote or a newline, which cannot be written into core.sshCommand.');
    return `ssh -i "${key}" -o IdentitiesOnly=yes -o BatchMode=yes`;
}

/** The key path a `core.sshCommand` we wrote points at (null for agent-only). */
function parseSshCommandKey(command) {
    const m = /(?:^|\s)-i\s+"([^"]+)"/.exec(String(command ?? ''));
    return m ? m[1] : null;
}

/**
 * Build the binding API around an injected `git(args, cwd)` runner, so the
 * module stays testable without spawning anything.
 *
 * `git` resolves `{ code, stdout, stderr }` and must never throw.
 */
function createGitBinding({ git, helperCommand }) {
    if (typeof git !== 'function') throw new TypeError('createGitBinding needs a git(args, cwd) runner');

    const config = async (cwd, args) => git(['config', '--local', ...args], cwd);

    /** All values of a multi-valued key (empty array when unset). */
    const getAll = async (cwd, key) => {
        const res = await config(cwd, ['--get-all', key]);
        if (res.code !== 0) return [];
        // An EMPTY value is meaningful here: `credential.helper = ""` is git's
        // way of clearing every helper before it, so it must survive a round trip.
        return String(res.stdout ?? '').replace(/\r?\n$/, '').split(/\r?\n/);
    };

    const getOne = async (cwd, key) => {
        const res = await config(cwd, ['--get', key]);
        return res.code === 0 ? String(res.stdout ?? '').replace(/\r?\n$/, '') : null;
    };

    const setOne = async (cwd, key, value) => {
        const res = await config(cwd, [key, value]);
        if (res.code !== 0) throw new Error(String(res.stderr ?? '').trim() || `Failed to write ${key}.`);
    };

    const unset = async (cwd, key) => {
        const res = await config(cwd, ['--unset-all', key]);
        // exit 5 = the key was not there, which is the state we wanted anyway.
        if (res.code !== 0 && res.code !== 5) throw new Error(String(res.stderr ?? '').trim() || `Failed to clear ${key}.`);
    };

    /** Current binding state of the repo at `cwd`, derived from git itself. */
    const read = async (cwd) => {
        const inside = await git(['rev-parse', '--is-inside-work-tree'], cwd);
        const initialized = inside.code === 0 && String(inside.stdout ?? '').trim() === 'true';
        if (!initialized) {
            return { initialized: false, remoteUrl: null, remote: null, transport: 'system', sshKeyPath: null, helperInstalled: false };
        }
        const urlRes = await git(['remote', 'get-url', 'origin'], cwd);
        const remoteUrl = urlRes.code === 0 ? String(urlRes.stdout ?? '').trim() || null : null;
        const remote = remoteUrl ? parseGitRemote(remoteUrl) : null;

        const helpers = await getAll(cwd, 'credential.helper');
        const helperInstalled = helpers.some(isOurHelper);

        const sshCommand = await getOne(cwd, 'core.sshCommand');
        const sshMarker = await getOne(cwd, MARK_SSH_COMMAND);
        const sshOurs = !!sshCommand && !!sshMarker && sshCommand === sshMarker;

        const transport = helperInstalled ? 'https-token' : sshOurs ? 'ssh-key' : 'system';
        return {
            initialized: true,
            remoteUrl,
            remote,
            transport,
            sshKeyPath: sshOurs ? parseSshCommandKey(sshCommand) : null,
            helperInstalled,
            sshCommandOurs: sshOurs,
            // A repo whose own helper chain we did NOT touch: the machine answers.
            machineHelpers: helpers.filter((v) => v && !isOurHelper(v)),
        };
    };

    /**
     * Write (or clear) the binding. Returns the fresh `read()` so the caller
     * never has to guess what landed on disk.
     */
    const apply = async (cwd, opts = {}) => {
        const transport = String(opts?.transport ?? 'system');
        if (!TRANSPORTS.includes(transport)) {
            throw new Error(`transport must be one of: ${TRANSPORTS.join(', ')}.`);
        }
        const before = await read(cwd);
        if (!before.initialized) throw new Error('That folder is not a git repository.');
        const kind = before.remote?.kind ?? 'other';

        // The mechanism has to match the remote, or the config we write is dead
        // weight: a credential helper is never consulted for an `ssh://` remote,
        // and core.sshCommand is ignored for https.
        if (transport === 'https-token' && kind !== 'https') {
            throw new Error(`This repository's origin is ${kind === 'ssh' ? 'SSH' : 'not an HTTPS URL'}, so a token cannot answer for it. Change the remote to https:// first, or bind an SSH key.`);
        }
        if (transport === 'ssh-key' && kind !== 'ssh') {
            throw new Error(`This repository's origin is ${kind === 'https' ? 'HTTPS' : 'not an SSH URL'}, so an SSH key cannot answer for it. Change the remote to git@host:owner/repo first, or bind the GitHub token.`);
        }
        if (transport === 'https-token' && !helperCommand) {
            throw new Error('The credential helper is not available on this machine yet.');
        }

        // --- credential.helper: our entry, always after an empty reset --------
        //
        // The person's own helpers are KEPT in the list (they simply sit before
        // the reset, which is what makes ours win for this repo) so that removing
        // the binding restores their chain exactly as it was. We only take out
        // our launcher and the empty reset that belongs to it.
        const current = await getAll(cwd, 'credential.helper');
        const others = [];
        for (const value of current) {
            if (!isOurHelper(value)) { others.push(value); continue; }
            if (others[others.length - 1] === '') others.pop();
        }
        const wanted = transport === 'https-token' ? [...others, '', helperCommand] : others;
        if (JSON.stringify(current) !== JSON.stringify(wanted)) {
            await unset(cwd, 'credential.helper');
            for (const value of wanted) {
                const res = await config(cwd, ['--add', 'credential.helper', value]);
                if (res.code !== 0) throw new Error(String(res.stderr ?? '').trim() || 'Failed to write credential.helper.');
            }
        }

        // --- credential.useHttpPath: only ours, never the person's ------------
        const ownedPath = await getOne(cwd, MARK_USE_HTTP_PATH);
        if (transport === 'https-token' && !ownedPath) {
            const existing = await getOne(cwd, 'credential.useHttpPath');
            if (existing === null) {
                await setOne(cwd, 'credential.useHttpPath', 'true');
                await setOne(cwd, MARK_USE_HTTP_PATH, 'true');
            }
            // A value the person set is left alone: their choice wins.
        } else if (transport !== 'https-token' && ownedPath) {
            await unset(cwd, 'credential.useHttpPath');
            await unset(cwd, MARK_USE_HTTP_PATH);
        }

        // --- core.sshCommand: only the exact value we wrote ------------------
        const sshMarker = await getOne(cwd, MARK_SSH_COMMAND);
        if (transport === 'ssh-key') {
            const command = buildSshCommand({ keyPath: opts?.sshKeyPath });
            const currentSsh = await getOne(cwd, 'core.sshCommand');
            const ours = !!currentSsh && !!sshMarker && currentSsh === sshMarker;
            if (!ours && currentSsh !== null) {
                // Theirs: keep it so unbind can put it back.
                await setOne(cwd, MARK_SSH_PREVIOUS, currentSsh);
            } else if (!ours) {
                await unset(cwd, MARK_SSH_PREVIOUS);
            }
            await setOne(cwd, 'core.sshCommand', command);
            await setOne(cwd, MARK_SSH_COMMAND, command);
        } else if (sshMarker) {
            const currentSsh = await getOne(cwd, 'core.sshCommand');
            const previous = await getOne(cwd, MARK_SSH_PREVIOUS);
            if (currentSsh === sshMarker) {
                if (previous) await setOne(cwd, 'core.sshCommand', previous);
                else await unset(cwd, 'core.sshCommand');
            }
            await unset(cwd, MARK_SSH_COMMAND);
            await unset(cwd, MARK_SSH_PREVIOUS);
        }

        return read(cwd);
    };

    return { read, apply };
}

module.exports = {
    HELPER_MARK,
    MARK_USE_HTTP_PATH,
    MARK_SSH_COMMAND,
    MARK_SSH_PREVIOUS,
    TRANSPORTS,
    parseGitRemote,
    buildSshCommand,
    parseSshCommandKey,
    isOurHelper,
    createGitBinding,
};
