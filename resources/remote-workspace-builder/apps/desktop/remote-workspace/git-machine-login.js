/*
 * "Sign in to GitHub on this machine" - the panel's equivalent of typing
 * `gh auth login` (or answering a credential prompt) in a terminal.
 *
 * WHY THIS EXISTS, given the repository binding already works: a binding answers
 * for ONE repository, and only through VCORE's own helper. Somebody who is about
 * to work in a terminal - clone, push, pull, script - wants what a login gives
 * them: this machine knows the credential, every repository on it can use it, and
 * VCORE does not have to be running. So the panel takes a pasted token and does
 * what git itself would have done with it.
 *
 * WHERE IT GOES: git's own `store` helper, i.e. the same file a person ends up
 * with after `git config --global credential.helper store` and one successful
 * push: `~/.git-credentials`, plain text, mode 0600 on POSIX. This is a DELIBERATE
 * exception to "the token never touches the machine": a login that forgot itself
 * on the next restart would not be a login. The panel says so before it writes.
 *
 * The steps, in git's own vocabulary (so no file format of ours to get wrong):
 *   1. make sure the GLOBAL helper chain starts with `store` - in front of GCM
 *      or any other manager, which would otherwise PROMPT instead of letting our
 *      stored credential answer (see ensureStore),
 *   2. `git -c credential.helper=store credential approve` with
 *      `protocol=https / host / username / password` on stdin - the token is NOT
 *      in argv, so it never shows up in `ps`,
 *   3. logout = `credential reject` for the same host, which erases exactly the
 *      line git wrote, then removing our `store` entry when the file is empty and
 *      we were the ones who added it.
 *
 * Zero dependencies, CommonJS: this runs inside the workspace agent.
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** Marker for the global helper entry WE added, so logout can take it back. */
const MARK_HELPER = 'vcore.machineLogin.storeHelper';
/** The global chain as it was before we touched it (JSON array), for logout. */
const MARK_PREVIOUS = 'vcore.machineLogin.previousHelpers';

/** A `credential.helper` value that uses git's `store` backend. */
const isStoreHelper = (value) => /^store(\s|$)/.test(String(value ?? '').trim());

/**
 * Args that make ONE credential operation talk to `store` and nothing else.
 *
 * The empty `credential.helper` FIRST is load-bearing: git ACCUMULATES helpers
 * across system, global and `-c` scopes, so `-c credential.helper=store` alone
 * leaves a machine-wide `manager` (GCM on Windows) in front of it. GCM then takes
 * the request and waits for a window nobody can answer from here - the command
 * hangs instead of reporting "nothing stored". Same reset the repo binding writes
 * into its own config, for the same reason.
 */
const STORE_ONLY = ['-c', 'credential.helper=', '-c', 'credential.helper=store', 'credential'];

/** Keys git needs in a credential request/response. */
function parseCredentialOutput(text) {
    const out = {};
    for (const line of String(text ?? '').split(/\r?\n/)) {
        const eq = line.indexOf('=');
        if (eq <= 0) continue;
        out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
    }
    return out;
}

/**
 * Build the login API around an injected `git(args, opts)` runner.
 *
 * `git` resolves `{ code, stdout, stderr }` and must accept `{ input, env }`:
 * `input` is what is fed to stdin (the credential request) and `env` is merged
 * over the process environment.
 */
function createMachineLogin({ git }) {
    if (typeof git !== 'function') throw new TypeError('createMachineLogin needs a git(args, opts) runner');

    /** `~/.git-credentials` - the file git's own `store` helper writes. */
    const credentialsFile = () => path.join(os.homedir(), '.git-credentials');

    const globalHelpers = async () => {
        const res = await git(['config', '--global', '--get-all', 'credential.helper']);
        if (res.code !== 0) return [];
        return String(res.stdout ?? '').replace(/\r?\n$/, '').split(/\r?\n/).filter((v) => v !== '');
    };

    /**
     * The chain git ACTUALLY uses, in order, across system + global + local.
     *
     * Needed because the system config (Git for Windows installs
     * `credential.helper = manager` there) sits BEFORE anything we can write to
     * `--global`: appending `store` to the global file leaves GCM first in line,
     * where it prompts for a credential we already hold.
     */
    const effectiveHelpers = async () => {
        const res = await git(['config', '--show-origin', '--get-all', 'credential.helper']);
        if (res.code !== 0) return [];
        return String(res.stdout ?? '')
            .replace(/\r?\n$/, '')
            .split(/\r?\n/)
            .map((line) => {
                const tab = line.indexOf('\t');
                return (tab >= 0 ? line.slice(tab + 1) : line).trim();
            })
            .filter((v) => v !== '');
    };

    /**
     * Put `store` FIRST in the global helper chain.
     *
     * First, not last, and that is the whole trick: a machine usually has a
     * manager in front (GCM on Windows, libsecret/cache elsewhere), and a manager
     * does not quietly decline - it PROMPTS. Asked before `store`, it opens a
     * window (or waits on a TTY) for a credential we already have, which is
     * exactly the "hidden GCM window" hang this repo has hit before.
     *
     * A store helper that has nothing for the host returns nothing and git moves
     * on, so every OTHER host keeps behaving exactly as before.
     *
     * The original order is recoverable by filtering `store` out again, so logout
     * restores the chain the machine had.
     */
    const ensureStore = async () => {
        const helpers = await globalHelpers();
        if (helpers.some(isStoreHelper)) return { added: false };
        // Everything the machine already consults, minus `store` itself, so a
        // host we hold nothing for still reaches GCM / libsecret exactly as
        // before. The empty value FIRST is git's "clear what came before" and is
        // what moves `store` ahead of the system-level manager.
        const others = (await effectiveHelpers()).filter((v) => !isStoreHelper(v));
        await git(['config', '--global', '--unset-all', 'credential.helper']);
        for (const value of ['', 'store', ...others]) {
            const res = await git(['config', '--global', '--add', 'credential.helper', value]);
            if (res.code !== 0) {
                throw new Error(String(res.stderr ?? '').trim() || 'Could not add the credential store helper to the global git config.');
            }
        }
        // Remember that the entry is OURS. git keeps arbitrary keys, so no side
        // file is needed; logout reads it back.
        await git(['config', '--global', MARK_HELPER, 'true']);
        await git(['config', '--global', MARK_PREVIOUS, JSON.stringify(helpers)]);
        return { added: true };
    };

    /** Does this machine already hold a credential for `host`? Never returns it. */
    const status = async (host = 'github.com') => {
        const target = String(host || 'github.com').toLowerCase();
        const res = await git([...STORE_ONLY, 'fill'], {
            input: `protocol=https\nhost=${target}\n\n`,
            env: { GIT_TERMINAL_PROMPT: '0' },
        });
        const parsed = res.code === 0 ? parseCredentialOutput(res.stdout) : {};
        const helpers = await globalHelpers();
        return {
            host: target,
            loggedIn: !!parsed.password,
            username: parsed.username || null,
            storeHelper: helpers.some(isStoreHelper),
        };
    };

    /**
     * Store `token` for `host` on THIS machine, the way `git credential approve`
     * does. The caller has already told the user this is a plain-text file.
     */
    const login = async ({ token, host = 'github.com', username = 'x-access-token' } = {}) => {
        const value = String(token ?? '').trim();
        if (!value) throw new Error('A token is required to sign in.');
        if (/[\r\n]/.test(value)) throw new Error('That token contains a line break, which is not a valid credential.');
        const target = String(host || 'github.com').toLowerCase();
        const user = String(username || 'x-access-token').trim() || 'x-access-token';

        const { added } = await ensureStore();
        const res = await git([...STORE_ONLY, 'approve'], {
            input: `protocol=https\nhost=${target}\nusername=${user}\npassword=${value}\n\n`,
            env: { GIT_TERMINAL_PROMPT: '0' },
        });
        if (res.code !== 0) {
            throw new Error(String(res.stderr ?? '').trim() || 'git could not store the credential on this machine.');
        }
        // Prove it landed instead of trusting the exit code: `fill` reads back
        // what a later `git push` would receive.
        const check = await status(target);
        if (!check.loggedIn) {
            throw new Error('The credential was accepted but could not be read back from this machine.');
        }
        return { ...check, helperAdded: added };
    };

    /** Forget the credential for `host` (and our helper entry when it is now bare). */
    const logout = async ({ host = 'github.com' } = {}) => {
        const target = String(host || 'github.com').toLowerCase();
        await git([...STORE_ONLY, 'reject'], {
            input: `protocol=https\nhost=${target}\n\n`,
            env: { GIT_TERMINAL_PROMPT: '0' },
        });

        // Take our global entry back ONLY when the credentials file is empty:
        // removing `store` while other hosts are still stored there would break
        // them for no reason.
        const after = await status(target);
        if (!after.loggedIn) {
            const marker = await git(['config', '--global', '--get', MARK_HELPER]);
            let fileEmpty = true;
            try {
                fileEmpty = fs.readFileSync(credentialsFile(), 'utf8').trim() === '';
            } catch { /* no file: nothing stored at all */ }
            if (marker.code === 0 && fileEmpty) {
                // Put the global chain back EXACTLY as it was before we added the
                // reset + store pair (a machine that never had a global helper
                // ends up with none again).
                const previousRaw = (await git(['config', '--global', '--get', MARK_PREVIOUS])).stdout.trim();
                let previous = [];
                try { previous = JSON.parse(previousRaw || '[]'); } catch { previous = []; }
                await git(['config', '--global', '--unset-all', 'credential.helper']);
                for (const value of previous) {
                    await git(['config', '--global', '--add', 'credential.helper', value]);
                }
                await git(['config', '--global', '--unset', MARK_HELPER]);
                await git(['config', '--global', '--unset', MARK_PREVIOUS]);
            }
        }
        return status(target);
    };

    return { status, login, logout };
}

module.exports = {
    MARK_HELPER,
    isStoreHelper,
    parseCredentialOutput,
    createMachineLogin,
};
