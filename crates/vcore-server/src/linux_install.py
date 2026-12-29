"""Executed by the authenticated SSH account. stdin is the verified Linux bundle.

Coexistence rules with the DPCORE / VCORE Cowork website agent:
- Agents installed by either side share ~/.vcore-agent (versioned dirs, state.json,
  config.json with the bearer token and registered roots).
- If a healthy agent with the SAME or a NEWER version is already running, adopt it
  (verify /health and return its port/token) without uploading, extracting,
  restarting or downgrading it.
- Upgrades preserve the existing token and roots. When an older agent is live,
  the replacement is started on the SAME loopback port so an existing DPCORE
  website tunnel keeps working; a failed upgrade restores the old process.
"""
import fcntl, hashlib, http.client, json, os, pathlib, platform, secrets, shutil, signal, subprocess, sys, tempfile, time

AGENT_HOME = pathlib.Path.home() / '.vcore-agent'
STATE_PATH = AGENT_HOME / 'state.json'


def version_key(value):
    try:
        parts = [int(part) for part in str(value).split('.')]
    except Exception:
        return (0, 0, 0, 0)
    while len(parts) < 4:
        parts.append(0)
    return tuple(parts[:4])


def read_json(path):
    try:
        return json.loads(pathlib.Path(path).read_text())
    except Exception:
        return None


def health(port, token):
    try:
        port = int(port)
        if port <= 0:
            return None
        conn = http.client.HTTPConnection('127.0.0.1', port, timeout=5)
        headers = {'Authorization': 'Bearer ' + token} if token else {}
        conn.request('GET', '/health', headers=headers)
        reply = conn.getresponse()
        body = reply.read()
        if reply.status != 200:
            return None
        data = json.loads(body)
        return data if isinstance(data, dict) else None
    except Exception:
        return None


def proc_dir(pid):
    if not isinstance(pid, int) or pid <= 1:
        return None
    proc = pathlib.Path('/proc') / str(pid)
    if not proc.exists():
        return None
    return proc


def managed_dir(pid):
    proc = proc_dir(pid)
    if not proc:
        return None
    try:
        cwd = (proc / 'cwd').resolve(strict=True)
        exe = (proc / 'exe').resolve(strict=True)
        cmdline = (proc / 'cmdline').read_bytes().split(b'\0')
    except Exception:
        return None
    if exe.name != 'node' or b'server.js' not in cmdline:
        return None
    try:
        exe.relative_to(cwd)
    except ValueError:
        return None
    if cwd.parent != AGENT_HOME:
        return None
    return cwd


def read_live():
    state = read_json(STATE_PATH) or {}
    pid = state.get('pid')
    cwd = managed_dir(pid)
    if not cwd:
        return None
    cfg = read_json(cwd / 'config.json') or {}
    try:
        port = int(state.get('port') or cfg.get('port') or 0)
    except Exception:
        port = 0
    token = str(cfg.get('token') or '')
    version = str(state.get('version') or cwd.name)
    return {
        'pid': pid,
        'version': version,
        'port': port,
        'dir': cwd,
        'cfg': cfg,
        'token': token,
    }


def stop_process(pid, timeout=12.0):
    proc = proc_dir(pid)
    if not proc:
        return
    try:
        os.kill(pid, signal.SIGTERM)
    except OSError:
        return
    deadline = time.time() + timeout
    while time.time() < deadline:
        if not (proc / 'exe').exists():
            return
        time.sleep(0.1)
    try:
        os.kill(pid, signal.SIGKILL)
    except OSError:
        pass
    for _ in range(20):
        if not (proc / 'exe').exists():
            return
        time.sleep(0.1)


def installed_dirs():
    out = []
    try:
        for child in AGENT_HOME.iterdir():
            if (
                child.is_dir()
                and (child / 'node').is_file()
                and (child / 'server.js').is_file()
                and all(part.isdigit() for part in child.name.split('.'))
            ):
                out.append(child)
    except Exception:
        pass
    out.sort(key=lambda p: version_key(p.name), reverse=True)
    return out


def build_cfg(base, token, port, roots):
    cfg = dict(base or {})
    cfg['host'] = '127.0.0.1'
    cfg['port'] = int(port or 0)
    cfg['tls'] = False
    cfg['token'] = token
    if roots is not None:
        cfg['roots'] = roots
    elif not isinstance(cfg.get('roots'), list):
        cfg['roots'] = []
    return cfg


def roots_from(cfg):
    roots = (cfg or {}).get('roots')
    return [str(r) for r in roots if isinstance(r, str)] if isinstance(roots, list) else []


def start_version(version_dir, cfg, expected_version, candidate):
    (version_dir / 'config.json').write_text(json.dumps(cfg))
    token = str(cfg.get('token') or '')
    log = (AGENT_HOME / 'agent.log').open('ab')
    child = None
    try:
        child = subprocess.Popen(
            ['./node', 'server.js', '--config', 'config.json'],
            cwd=str(version_dir),
            env=dict(os.environ, VCORE_STATE_PATH=str(candidate)),
            start_new_session=True,
            stdin=subprocess.DEVNULL,
            stdout=log,
            stderr=subprocess.STDOUT,
        )
        for _ in range(100):
            time.sleep(.25)
            if child.poll() is not None:
                raise RuntimeError('Startup failed. Check ~/.vcore-agent/agent.log')
            info = read_json(candidate)
            if info and info.get('pid') == child.pid:
                port = int(info.get('port') or 0)
                reply = health(port, token)
                if reply and str(reply.get('version')) == str(expected_version):
                    return child, info, reply
        raise RuntimeError('No startup response')
    except BaseException:
        if child and child.poll() is None:
            try:
                child.terminate()
                child.wait(timeout=5)
            except Exception:
                try:
                    child.kill()
                except Exception:
                    pass
        raise
    finally:
        log.close()


def adopted_result(live, restarted=False):
    return {
        'ok': True,
        'version': live['version'],
        'adopted': True,
        'restarted': restarted,
        'port': live['port'],
        'token': live['token'],
    }


def main(version, checksum):
    if platform.system() != 'Linux' or platform.machine() != 'x86_64':
        raise RuntimeError('Linux x86_64 required')
    os.umask(0o077)
    AGENT_HOME.mkdir(exist_ok=True)
    lock = (AGENT_HOME / '.install.lock').open('a')
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)

    incoming_key = version_key(version)
    live = read_live()

    # 1) Same or newer healthy agent already running (installed by Desktop or
    #    by the DPCORE website): adopt it, do not upload/reinstall/downgrade.
    if live and version_key(live['version']) >= incoming_key:
        reply = health(live['port'], live['token'])
        if reply and str(reply.get('version')) == str(live['version']):
            print(json.dumps(adopted_result(live)))
            return
        # The newer/equal process exists but is unhealthy: restart that same
        # installed version instead of overwriting it with this older bundle.
        if live['dir'].is_dir():
            stop_process(live['pid'])
            candidate = AGENT_HOME / ('state-' + secrets.token_hex(6) + '.json')
            cfg = build_cfg(live['cfg'], live['token'], live['port'], roots_from(live['cfg']))
            try:
                child, info, _ = start_version(live['dir'], cfg, live['version'], candidate)
                candidate.replace(STATE_PATH)
                live = dict(live, pid=child.pid, port=int(info['port']))
                print(json.dumps(adopted_result(live, restarted=True)))
                return
            except Exception as exc:
                raise RuntimeError(
                    f'Existing newer agent v{live["version"]} is not healthy and could not be restarted: {exc}'
                )

    # 2) A newer version directory is already on disk (for example after a
    #    reboot) but is not running: start that existing version instead of
    #    downgrading to this bundle.
    dirs = installed_dirs()
    if dirs and version_key(dirs[0].name) > incoming_key:
        target = dirs[0]
        if live:
            stop_process(live['pid'])
        base_cfg = read_json(target / 'config.json') or {}
        token = str(
            base_cfg.get('token')
            or (live['token'] if live else '')
            or secrets.token_hex(32)
        )
        roots = roots_from(base_cfg) if isinstance(base_cfg.get('roots'), list) else (roots_from(live['cfg']) if live else [])
        cfg = build_cfg(base_cfg, token, 0, roots)
        candidate = AGENT_HOME / ('state-' + secrets.token_hex(6) + '.json')
        try:
            child, info, _ = start_version(target, cfg, target.name, candidate)
            candidate.replace(STATE_PATH)
            adopted_live = {
                'version': target.name,
                'port': int(info['port']),
                'token': token,
            }
            print(json.dumps(adopted_result(adopted_live, restarted=True)))
            return
        except Exception as exc:
            raise RuntimeError(
                f'Found newer installed agent v{target.name} but it failed to start: {exc}'
            )

    # 3) Install or upgrade this bundle. Preserve token/roots and keep the old
    #    loopback port so a DPCORE website row pointing at it stays connected.
    base_cfg = {}
    old_roots = []
    old_token = ''
    old_port = 0
    if live:
        base_cfg = live['cfg']
        old_roots = roots_from(live['cfg'])
        old_token = live['token']
        old_port = live['port']
    else:
        for directory in dirs:
            cfg_prev = read_json(directory / 'config.json') or {}
            if cfg_prev.get('token'):
                base_cfg = cfg_prev
                old_roots = roots_from(cfg_prev)
                old_token = str(cfg_prev.get('token'))
                break
    token = old_token or secrets.token_hex(32)

    with tempfile.TemporaryDirectory(dir=AGENT_HOME) as tmp:
        archive = pathlib.Path(tmp) / 'agent.tar.gz'
        digest = hashlib.sha256()
        with archive.open('wb') as out:
            for block in iter(lambda: sys.stdin.buffer.read(1024 * 1024), b''):
                digest.update(block)
                out.write(block)
        if digest.hexdigest() != checksum:
            raise RuntimeError('Upload checksum mismatch')
        new = pathlib.Path(tmp) / 'new'
        new.mkdir()
        subprocess.run(
            ['tar', '-xzf', str(archive), '--strip-components=1', '-C', str(new)],
            check=True,
        )
        for file in ('node', 'server.js'):
            if not (new / file).is_file():
                raise RuntimeError('Incomplete agent bundle')
        (new / 'node').chmod(0o700)
        for binary in (new / 'vendor/ms-playwright').glob('*/*/*'):
            if binary.name in {'chrome-headless-shell', 'headless_shell', 'chrome', 'chrome_crashpad_handler'} and binary.is_file() and not binary.is_symlink():
                binary.resolve().relative_to(new.resolve())
                binary.chmod(0o700)
        dest = AGENT_HOME / version
        backup = AGENT_HOME / ('previous-' + secrets.token_hex(6))
        if dest.exists():
            dest.rename(backup)
        candidate = AGENT_HOME / ('state-' + secrets.token_hex(8) + '.json')
        child = None
        stopped_old = False
        try:
            new.rename(dest)
            keep_port = old_port if (live and old_port > 0) else 0
            cfg = build_cfg(base_cfg, token, keep_port, old_roots)
            if keep_port and live:
                stop_process(live['pid'])
                stopped_old = True
            child, info, reply = start_version(dest, cfg, version, candidate)
            candidate.replace(STATE_PATH)
            if live and not stopped_old:
                stop_process(live['pid'])
            print(json.dumps({
                'ok': True,
                'version': version,
                'port': int(info['port']),
                'token': token,
                'retired': bool(live),
            }))
        except BaseException:
            if child and child.poll() is None:
                try:
                    child.terminate()
                    child.wait(timeout=5)
                except Exception:
                    try:
                        child.kill()
                    except Exception:
                        pass
            if candidate.exists():
                candidate.unlink()
            if dest.exists():
                shutil.rmtree(dest, ignore_errors=True)
            if backup.exists():
                backup.rename(dest)
            if stopped_old and live and live['dir'].is_dir():
                try:
                    restore_candidate = AGENT_HOME / ('state-restore-' + secrets.token_hex(6) + '.json')
                    restore_cfg = build_cfg(live['cfg'], live['token'], live['port'], roots_from(live['cfg']))
                    start_version(live['dir'], restore_cfg, live['version'], restore_candidate)
                    restore_candidate.replace(STATE_PATH)
                except Exception:
                    pass
            raise


main(*sys.argv[1:])
