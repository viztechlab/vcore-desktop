# Passed as a fixed program to python3. All input arrives as JSON on stdin.
import hashlib, http.client, json, os, pathlib, subprocess, sys, tempfile
request = json.load(sys.stdin)
op = request["action"]
if op in ("probe","browser","lsp"):
    info = {"installed": False}
    agent_home = pathlib.Path.home() / ".vcore-agent"
    state_path = agent_home / "state.json"
    if state_path.exists():
        try:
            stored = json.loads(state_path.read_text())
            pid = stored.get("pid")
            info = {
                "installed": True,
                "version": stored.get("version"),
                "port": stored.get("port"),
                "pid": pid,
                "alive": False,
                "healthy": False,
            }
            if isinstance(pid, int) and pid > 1:
                proc = pathlib.Path("/proc") / str(pid)
                try:
                    cwd = (proc / "cwd").resolve(strict=True)
                    exe = (proc / "exe").resolve(strict=True)
                    cmdline = (proc / "cmdline").read_bytes().split(b"\0")
                    exe.relative_to(cwd)
                    if cwd.parent == agent_home and exe.name == "node" and b"server.js" in cmdline:
                        info["alive"] = True
                        cfg_path = cwd / "config.json"
                        cfg = json.loads(cfg_path.read_text()) if cfg_path.exists() else {}
                        token = str(cfg.get("token") or "")
                        info["token"] = token
                        port = int(stored.get("port") or cfg.get("port") or 0)
                        if port > 0:
                            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=4)
                            headers = {"Authorization": "Bearer " + token} if token else {}
                            conn.request("GET", "/health", headers=headers)
                            reply = conn.getresponse()
                            body = reply.read()
                            if reply.status == 200:
                                health = json.loads(body)
                                if isinstance(health, dict) and str(health.get("version")) == str(info.get("version")):
                                    info["healthy"] = True
                                    info["capabilities"] = health.get("capabilities", {})
                except Exception:
                    pass
        except Exception as exc:
            info["error"] = str(exc)

    if op != "probe":
        if not info.get("healthy"):
            raise RuntimeError("Remote browser/LSP requires a running Linux workspace agent. Check Settings.")
        args = dict(request["args"])
        method="POST"
        if op == "browser":
            action = args.pop("action")
            if not action.replace("-", "").isalpha():
                raise ValueError("Invalid browser action")
            route = "/api/browser/" + action
        else:
            route = "/api/lsp"
            root = pathlib.Path(request["root"]).resolve(strict=True)
            raw_p = str(request.get("path") or "")
            if ".." in raw_p.replace("\\", "/").split("/"):
                raise ValueError("Path traversal is not allowed")
            target = (pathlib.Path(raw_p).expanduser() if raw_p.startswith(("/", "~")) else (root / raw_p)).resolve(strict=True)
            args["path"] = str(target)
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=60)
        conn.request(method,route,json.dumps(args) if method=="POST" else None,{**headers,"Content-Type":"application/json"})
        response = conn.getresponse()
        data = response.read(4194305)
        if len(data)>4194304: raise ValueError("Remote result too large")
        if response.status >= 400:
            raise RuntimeError("Remote HTTP %d: %s" % (response.status,json.loads(data).get("error","Unavailable")))
        print(data.decode())
        sys.exit()
    print(json.dumps({"agent": info}))
    sys.exit()
if op in ("browse", "new_dir"):
    home = pathlib.Path.home()
    folder = pathlib.Path(request["root"] or home).expanduser()
    if not folder.is_absolute():
        raise ValueError("Enter an absolute path")
    if op == "new_dir":
        folder.mkdir()
        print(json.dumps({"created": True}))
        sys.exit()
    folder = folder.resolve(strict=True)
    entries = [{"name": item.name, "path": str(item)} for item in folder.iterdir() if item.is_dir()]
    entries.sort(key=lambda item: item["name"].casefold())
    print(json.dumps({"path": str(folder), "parent": str(folder.parent) if folder.parent != folder else None,
                      "home": str(home), "roots": ["/"], "entries": entries}))
    sys.exit()
root = pathlib.Path(request["root"]).resolve(strict=True)
def resolve_target(raw_p, strict=False):
    raw_s = str(raw_p or "").strip()
    if ".." in raw_s.replace("\\", "/").split("/"):
        raise ValueError("Path traversal is not allowed")
    if not raw_s:
        return root
    if raw_s.startswith(("/", "~")):
        return pathlib.Path(raw_s).expanduser().resolve(strict=strict)
    resolved = (root / raw_s).resolve(strict=strict)
    resolved.relative_to(root)
    return resolved
path = resolve_target(request.get("path", ""))
if op == "list":
    rows = []
    for entry in path.iterdir():
        if not entry.is_symlink():
            rows.append(dict(name=entry.name, isDir=entry.is_dir()))
        if len(rows) >= 2000:
            break
    result = rows
elif op == "raw":
    import base64
    with path.open("rb") as f:
        data = f.read(2097153)
        if len(data) > 2097152:
            raise ValueError("Remote preview limit is 2 MiB")
    result = dict(base64=base64.b64encode(data).decode())
elif op in ("glob", "grep"):
    import fnmatch
    pattern = request["args"]["pattern"]
    if not pattern:
        raise ValueError("Missing pattern")
    if op == "grep":
        with tempfile.TemporaryFile() as out:
            proc = subprocess.run(["timeout", "15", "grep", "-rInE", "-m", "30",
                                   "--exclude-dir=.git", "--exclude-dir=node_modules",
                                   "--", pattern, str(path)], stdout=out, cwd=root)
            if proc.returncode > 1:
                raise ValueError("Grep failed or timed out")
            out.seek(0)
            result = dict(matches=out.read(64000).decode(errors="replace").splitlines()[:150])
    else:
        hits = []
        for directory, dirs, files in os.walk(path):
            dirs[:] = [d for d in dirs if d not in (".git", "node_modules")]
            for file in files:
                item = pathlib.Path(directory, file)
                try:
                    rel = str(item.relative_to(root))
                except ValueError:
                    rel = str(item)
                if not item.is_symlink() and fnmatch.fnmatch(rel, pattern):
                    hits.append(rel)
                if len(hits) >= 150:
                    break
            if len(hits) >= 150:
                break
        result = dict(matches=hits)
elif op in ("delete", "mkdir", "move"):
    if op == "move":
        source = resolve_target(request["from"], strict=True)
        dest = resolve_target(request["to"])
        if source == root or dest.exists():
            raise ValueError("Invalid move")
        source.rename(dest)
    elif path == root:
        raise ValueError("Select an item")
    elif op == "mkdir":
        path.mkdir(parents=True)
    elif path.is_dir():
        path.rmdir()
    else:
        path.unlink()
    result = dict(ok=True)
elif op == "sc":
    opts = request["args"]
    sc_op = opts["op"]
    def run_git(git_args, timeout_s=30):
        env = dict(os.environ)
        env["GIT_TERMINAL_PROMPT"] = "0"
        proc = subprocess.run(
            ["timeout", str(timeout_s), "git", "--literal-pathspecs"] + git_args,
            cwd=root, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env,
        )
        return proc.returncode, proc.stdout.decode(errors="replace"), proc.stderr.decode(errors="replace")
    def git_ok(git_args, timeout_s=30):
        rc, out, err = run_git(git_args, timeout_s)
        if rc != 0:
            raise ValueError((err or out or "git command failed").strip())
        return out
    def sc_status_obj():
        rc, _, _ = run_git(["rev-parse", "--is-inside-work-tree"])
        if rc != 0:
            return dict(initialized=False, branch=None, upstream=None, remoteUrl=None, remotes=[], ahead=0, behind=0, staged=[], unstaged=[], untracked=[])
        raw = git_ok(["status", "--porcelain=v2", "--branch"])
        st = dict(initialized=True, branch=None, upstream=None, remoteUrl=None, remotes=[], ahead=0, behind=0, staged=[], unstaged=[], untracked=[])
        for line in raw.splitlines():
            if line.startswith("# branch.head "):
                st["branch"] = line[14:].strip()
            elif line.startswith("# branch.upstream "):
                st["upstream"] = line[18:].strip()
            elif line.startswith("# branch.ab "):
                for part in line[12:].split():
                    if part.startswith("+"):
                        st["ahead"] = int(part[1:]) if part[1:].isdigit() else 0
                    elif part.startswith("-"):
                        st["behind"] = int(part[1:]) if part[1:].isdigit() else 0
            elif line.startswith("? "):
                st["untracked"].append(dict(path=line[2:].strip(), status="?"))
            elif line.startswith("1 ") or line.startswith("2 "):
                parts = line.split(" ", 9 if line.startswith("2 ") else 8)
                xy = parts[1] if len(parts) > 1 else ".."
                p = parts[-1].split("\t")[0]
                x = xy[0] if len(xy) > 0 else "."
                y = xy[1] if len(xy) > 1 else "."
                if x != ".":
                    st["staged"].append(dict(path=p, status=x))
                if y != ".":
                    st["unstaged"].append(dict(path=p, status=y))
        rc_r, out_r, _ = run_git(["remote"])
        if rc_r == 0:
            st["remotes"] = [r.strip() for r in out_r.splitlines() if r.strip()]
        rc_u, out_u, _ = run_git(["remote", "get-url", "origin"])
        if rc_u == 0 and out_u.strip():
            st["remoteUrl"] = out_u.strip()
        return st
    if sc_op == "status":
        result = sc_status_obj()
    elif sc_op == "init":
        git_ok(["init"])
        result = sc_status_obj()
    elif sc_op == "branches":
        rc, _, _ = run_git(["rev-parse", "--is-inside-work-tree"])
        if rc != 0:
            result = []
        else:
            _, cur, _ = run_git(["branch", "--show-current"])
            cur = cur.strip()
            _, loc, _ = run_git(["branch", "--format=%(refname:short)"])
            _, rem, _ = run_git(["branch", "-r", "--format=%(refname:short)"])
            items = [dict(name=b.strip(), current=(b.strip() == cur), isRemote=False) for b in loc.splitlines() if b.strip()]
            for b in rem.splitlines():
                b = b.strip()
                if b and not b.endswith("/HEAD"):
                    items.append(dict(name=b, current=False, isRemote=True))
            result = items
    elif sc_op == "log":
        rc, _, _ = run_git(["rev-parse", "--is-inside-work-tree"])
        if rc != 0:
            result = []
        else:
            limit = max(1, min(int(opts.get("limit") or 50), 200))
            brs = [b for b in (opts.get("branches") or []) if b and not b.startswith("-")]
            rev_args = brs if brs else ["--all"]
            rc, out, _ = run_git(["log", f"-n{limit}", "--date=short", "--pretty=format:%H%x1f%h%x1f%P%x1f%an%x1f%ad%x1f%D%x1f%s"] + rev_args)
            commits = []
            if rc == 0:
                for line in out.splitlines():
                    cols = line.split("\x1f")
                    if len(cols) < 7:
                        continue
                    refs = []
                    for r in [x.strip() for x in cols[5].split(",") if x.strip()]:
                        r = r.replace("refs/heads/", "").replace("refs/remotes/", "").replace("refs/tags/", "").replace("tag: ", "")
                        if "->" in r:
                            _, tgt = r.split("->", 1)
                            refs.extend([tgt.strip(), "HEAD"])
                        else:
                            refs.append(r)
                    commits.append(dict(
                        hash=cols[0], shortHash=cols[1],
                        parents=[p for p in cols[2].split() if p],
                        author=cols[3], date=cols[4], refs=refs, subject=cols[6],
                    ))
            result = commits
    elif sc_op == "commit-files":
        h = str(opts.get("hash") or "")
        if not h or h.startswith("-"):
            raise ValueError("Invalid commit hash")
        out = git_ok(["diff-tree", "--no-commit-id", "--name-status", "-r", "--root", "-m", "--first-parent", h])
        files = []
        for line in out.splitlines():
            if not line.strip():
                continue
            parts = line.split("\t")
            if len(parts) >= 2:
                files.append(dict(status=parts[0][:1].upper(), path=parts[-1]))
        result = files
    elif sc_op == "diff":
        rel = request["path"]
        staged = bool(opts.get("staged"))
        args = ["diff", "--no-ext-diff"] + (["--cached"] if staged else []) + ["--", rel]
        _, unified, _ = run_git(args)
        _, orig, _ = run_git(["show", "HEAD:" + rel])
        if staged:
            _, mod, _ = run_git(["show", ":" + rel])
        else:
            p = (root / rel).resolve()
            p.relative_to(root)
            mod = p.read_text(encoding="utf-8", errors="replace") if p.is_file() else ""
        result = dict(path=rel, staged=staged, unified=unified, original=orig, modified=mod)
    elif sc_op == "commit-diff":
        h = str(opts.get("hash") or "")
        rel = request["path"]
        if not h or h.startswith("-"):
            raise ValueError("Invalid commit hash")
        _, unified, _ = run_git(["show", "--format=", h, "--", rel])
        _, orig, _ = run_git(["show", f"{h}~1:{rel}"])
        _, mod, _ = run_git(["show", f"{h}:{rel}"])
        result = dict(path=rel, staged=False, unified=unified, original=orig, modified=mod)
    elif sc_op == "stage":
        paths = opts.get("paths") or []
        git_ok((["add", "--"] + paths) if paths else ["add", "-A"])
        result = sc_status_obj()
    elif sc_op == "unstage":
        paths = opts.get("paths") or []
        git_ok((["reset", "HEAD", "--"] + paths) if paths else ["reset", "HEAD"])
        result = sc_status_obj()
    elif sc_op == "discard":
        paths = opts.get("paths") or []
        if not paths:
            git_ok(["checkout", "--", "."])
            git_ok(["clean", "-fd"])
        else:
            for rel in paths:
                rc_t, _, _ = run_git(["ls-files", "--error-unmatch", "--", rel])
                if rc_t == 0:
                    git_ok(["checkout", "--", rel])
                else:
                    p = (root / rel).resolve()
                    p.relative_to(root)
                    if p.is_file():
                        p.unlink()
        result = sc_status_obj()
    elif sc_op == "commit":
        out = git_ok(["commit", "-m", str(opts.get("message") or "")])
        result = dict(ok=True, output=out)
    elif sc_op == "commit-amend":
        msg = opts.get("message")
        out = git_ok(["commit", "--amend", "-m", msg] if msg else ["commit", "--amend", "--no-edit"])
        result = dict(ok=True, output=out)
    elif sc_op == "branch-create":
        name = str(opts.get("name") or "").strip()
        if not name or name.startswith("-"):
            raise ValueError("Invalid branch name")
        git_ok((["checkout", "-b", name] if opts.get("checkout", True) else ["branch", name]))
        result = sc_status_obj()
    elif sc_op == "branch-switch":
        name = str(opts.get("name") or "").strip()
        if not name or name.startswith("-"):
            raise ValueError("Invalid branch name")
        git_ok(["checkout", name])
        result = sc_status_obj()
    elif sc_op == "branch-delete":
        name = str(opts.get("name") or "").strip()
        if not name or name.startswith("-") or ".." in name or " " in name:
            raise ValueError("Invalid branch name")
        _, cur, _ = run_git(["branch", "--show-current"])
        if cur.strip() == name:
            raise ValueError("Cannot delete the current branch.")
        git_ok(["branch", "-D", name])
        result = sc_status_obj()
    elif sc_op == "merge":
        target = str(opts.get("target") or "").strip()
        if not target or target.startswith("-"):
            raise ValueError("Invalid merge target")
        out = git_ok(["merge", "--no-ff", target])
        result = dict(ok=True, output=out)
    elif sc_op == "remote-set":
        name = str(opts.get("name") or "origin").strip()
        url = str(opts.get("url") or "").strip()
        if not url or name.startswith("-"):
            raise ValueError("Invalid remote")
        rc, _, _ = run_git(["remote", "set-url", name, url])
        if rc != 0:
            git_ok(["remote", "add", name, url])
        result = sc_status_obj()
    elif sc_op == "remote-remove":
        name = str(opts.get("name") or "origin").strip()
        if name.startswith("-"):
            raise ValueError("Invalid remote")
        git_ok(["remote", "remove", name])
        result = sc_status_obj()
    elif sc_op == "fetch":
        out = git_ok(["fetch", "--prune"], 60)
        result = dict(ok=True, output=out)
    elif sc_op == "pull":
        out = git_ok(["pull"], 60)
        result = dict(ok=True, output=out)
    elif sc_op == "push":
        out = git_ok(["push"], 60)
        result = dict(ok=True, output=out)
    elif sc_op == "sync":
        out1 = git_ok(["pull"], 60)
        out2 = git_ok(["push"], 60)
        result = dict(ok=True, output=(out1 + "\n" + out2).strip())
    else:
        raise ValueError("Unsupported sc operation: " + str(sc_op))
elif op in ("inspect", "git"):
    opts = request["args"]
    act = opts["action"]
    if op == "inspect":
        cmd = {"branches": ["branch", "-a"], "status": ["status", "--short"],
               "history": ["log", "-40", "--oneline"], "diff": ["diff"],
               "files": ["show", "--name-status", "--format=", opts.get("hash", "HEAD")],
               "staged": ["diff", "--cached"],
               "commit_diff": ["show", opts.get("hash", "HEAD")],
               "blame": ["blame"]}[act]
        if request["path"]:
            cmd.extend(["--", request["path"]])
    elif act in ("stage", "unstage"):
        cmd = (["add"] if act == "stage" else ["restore", "--staged"]) + ["--"] + opts["paths"]
    else:
        cmd = ["switch"] + (["-c"] if act == "create_branch" else []) + [opts["branch"]]
        if opts["branch"].startswith("-"):
            raise ValueError("Invalid branch")
    with tempfile.TemporaryFile() as out:
        proc = subprocess.run(["timeout","30","git","--literal-pathspecs"]+cmd,cwd=root,stdout=out,stderr=subprocess.STDOUT)
        out.seek(0)
        result = dict(exitCode=proc.returncode, stdout=out.read(64000).decode(errors="replace"))
elif op == "read":
    with path.open(encoding="utf-8", newline="") as f:
        content = f.read(1048577)
    if len(content) > 1048576:
        raise ValueError("File exceeds 1 MiB")
    result = dict(content=content, revision=hashlib.sha256(content.encode()).hexdigest())
elif op in ("write","binary"):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        import base64
        tmp.write(base64.b64decode(request["args"]["base64"]) if op=="binary" else request["content"].encode())
    directory = None
    try:
        # Lock the directory because replacing a file changes its inode.
        if sys.platform.startswith("linux"):
            import fcntl
            directory = os.open(root, os.O_RDONLY | os.O_DIRECTORY)
            fcntl.flock(directory, fcntl.LOCK_EX)
        expected = request.get("revision")
        if expected is not None:
            with path.open("rb") as current:
                digest = hashlib.sha256(current.read(2097153)).hexdigest()
            if digest != expected:
                raise ValueError("File changed during save. Read again before retrying.")
        if path.exists():
            os.chmod(tmp.name, path.stat().st_mode & 0o777)
        os.replace(tmp.name, path)
    finally:
        if directory is not None:
            os.close(directory)
        if os.path.exists(tmp.name):
            os.unlink(tmp.name)
    result = dict(ok=True)
elif op == "fetch":
    import urllib.request, urllib.error, base64, urllib.parse
    a = request["args"]
    if urllib.parse.urlsplit(a["url"]).scheme not in ("http", "https"): raise ValueError("HTTP(S) required")
    class Direct(urllib.request.HTTPRedirectHandler):
        def redirect_request(self,*args): return None
    req = urllib.request.Request(a["url"], a["body"].encode() if a.get("body") else None,
        a.get("headers",{}),method=a.get("method","GET"))
    try:
        response = urllib.request.build_opener(Direct).open(req,timeout=30)
    except urllib.error.HTTPError as e:
        response=e
    with response:
        data=response.read(1048577)
        if len(data)>1048576: raise ValueError("Response too large")
        result=dict(status=response.code,base64=base64.b64encode(data).decode())
elif op == "batch":
    import fcntl
    lock=os.open(root,os.O_RDONLY|os.O_DIRECTORY)
    fcntl.flock(lock,fcntl.LOCK_EX)
    changes=[]
    def replace(p,data):
        if data is None:
            p.unlink()
            return
        p.parent.mkdir(parents=True,exist_ok=True)
        with tempfile.NamedTemporaryFile(dir=p.parent,delete=False) as tmp:
            tmp.write(data.encode())
        try:
            if p.exists(): os.chmod(tmp.name,p.stat().st_mode & 0o777)
            os.replace(tmp.name,p)
        finally:
            if os.path.exists(tmp.name): os.unlink(tmp.name)
    seen=set()
    for c in request["args"]["changes"]:
        p=(root/c["path"]).resolve()
        p.relative_to(root)
        if p in seen: raise ValueError("Duplicate patch path")
        seen.add(p)
        old=p.read_bytes().decode() if p.exists() else None
        if old!=c["before"]: raise ValueError("Conflict: "+c["path"])
        changes.append((p,old,c["after"]))
    done=[]
    try:
        for p,old,new in changes:
            if old==new: continue
            if (p.read_bytes().decode() if p.exists() else None)!=old: raise ValueError("File changed during patch")
            replace(p,new)
            done.append((p,old,new))
    except Exception:
        for p,old,new in reversed(done):
            if (p.read_bytes().decode() if p.exists() else None)==new: replace(p,old)
        raise
    result=dict(ok=True)
elif op in ("processes","kill") or (op=="run" and request["args"].get("background")):
    import uuid,signal,time
    parent=pathlib.Path.home()/".vcore-agent"/"cowork-jobs"/hashlib.sha256(str(root).encode()).hexdigest()
    parent.mkdir(mode=0o700,parents=True,exist_ok=True)
    def birth(pid):
        try: return pathlib.Path("/proc/%s/stat"%pid).read_text().rsplit(")",1)[1].split()[19]
        except FileNotFoundError: return None
    if op=="run":
        key=uuid.uuid4().hex
        folder=parent/key
        folder.mkdir(mode=0o700)
        # Keep a rolling tail rather than letting verbose builds fill the host disk.
        for previous in parent.iterdir():
            try:
                if len(previous.name)!=32 or previous.is_symlink(): continue
                if time.time()-(previous/"exit").stat().st_mtime < 604800: continue
                for name in ("info","out","exit"): (previous/name).unlink()
                previous.rmdir()
            except OSError:
                pass
        code="""
import subprocess,sys,pathlib,os
proc=subprocess.Popen(['sh','-c',sys.argv[1]],stdout=subprocess.PIPE,stderr=subprocess.STDOUT)
tail=b""
while True:
    data=proc.stdout.read1(32768)
    if not data: break
    tail=(tail+data)[-16000:]
    if os.lseek(1,0,1)>262144:
        os.lseek(1,0,0)
        os.write(1,tail)
        os.ftruncate(1,len(tail))
    else:
        os.write(1,data)
rc=proc.wait()
p=pathlib.Path(sys.argv[2])
t=p.with_suffix(".tmp")
t.write_text(str(rc))
t.replace(p)
"""
        with (folder/"out").open("wb") as out:
            proc=subprocess.Popen([sys.executable,"-c",code,request["command"],str(folder/"exit")],
                stdin=subprocess.DEVNULL,stdout=out,stderr=subprocess.STDOUT,cwd=path,start_new_session=True)
        (folder/"info").write_text(json.dumps([proc.pid,birth(proc.pid)]))
        result=dict(id=key,pid=proc.pid,running=True)
    else:
        rows=[]
        for folder in parent.iterdir():
            if folder.name!=request["args"].get("id"):continue
            pid,start=json.loads((folder/"info").read_text())
            exitfile=folder/"exit"
            running=not exitfile.exists() and bool(start) and birth(pid)==start
            if op=="kill" and running: os.killpg(pid,signal.SIGTERM)
            with (folder/"out").open("rb") as f:
                f.seek(max(0,os.fstat(f.fileno()).st_size-16000))
                text=f.read(16000).decode(errors="replace")
            rows.append(dict(id=folder.name,running=running,exit=int(exitfile.read_text() or "-1") if exitfile.exists() else None,stdout=text))
        result=dict(processes=rows)
elif op == "run":
    with tempfile.TemporaryFile() as out:
        proc = subprocess.run(["timeout", "60", "sh", "-c", request["command"]],
                              cwd=path, stdin=subprocess.DEVNULL, stdout=out, stderr=subprocess.STDOUT)
        out.seek(0)
        result = dict(exitCode=proc.returncode, stdout=out.read(64000).decode(errors="replace"))
else:
    raise ValueError("Unsupported SSH operation")
print(json.dumps(result, ensure_ascii=False))
