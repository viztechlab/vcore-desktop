"""Linux SSH interactive sessions. No optional Node native modules required."""
import hashlib, json, os, pathlib, pty, select, signal, socket, sys, time, uuid

request = json.load(sys.stdin)
args = request["args"]
root = pathlib.Path(request["root"]).resolve(strict=True)
cwd = (root / request["path"]).resolve(strict=True)
cwd.relative_to(root)
scope = hashlib.sha256(json.dumps([str(root), args["scope"]]).encode()).hexdigest()[:24]
base = pathlib.Path.home() / ".vcore-agent" / "pty" / scope
base.mkdir(parents=True, mode=0o700, exist_ok=True)
action = args["action"]


def serve(listener, shell):
    os.setsid()
    os.chdir(cwd)
    with open(os.devnull, "r+b") as null:
        for i in range(3):
            os.dup2(null.fileno(), i)
    pid, fd = pty.fork()
    if not pid:
        os.environ["TERM"] = "xterm-256color"
        os.execvp(shell, [shell, "-i"])
    buf, seq = b"", 0

    def pump(timeout):
        nonlocal buf, seq
        if select.select([fd], [], [], timeout)[0]:
            data = os.read(fd, 8192)
            if not data:
                raise EOFError()
            seq += len(data)
            buf = (buf + data)[-65536:]

    try:
        last = time.monotonic()
        while time.monotonic() - last < 3600:
            ready = select.select([listener, fd], [], [], 10)[0]
            if fd in ready:
                pump(0)
                last = time.monotonic()
            if listener not in ready:
                continue
            with listener.accept()[0] as conn:
                last = time.monotonic()
                conn.settimeout(5)
                a = json.loads(conn.makefile("rb").readline(262144))
                op = a["action"]
                since = int(a.get("since") or 0)
                if op == "close":
                    conn.sendall(b'{"ok":true}')
                    return
                code = None
                if op == "run":
                    since = seq
                    marker = uuid.uuid4().hex
                    line = a["command"] + "\nprintf '\\036" + marker + ":%s\\037' \"$?\"\n"
                    os.write(fd, line.encode())
                    end = last + min(30, max(0, int(a.get("timeoutMs") or 5000)/1000))
                    tag = b"\x1e" + marker.encode() + b":"
                    while time.monotonic() < end and b"\x1f" not in buf.partition(tag)[2]:
                        pump(0.1)
                    if b"\x1f" in buf.partition(tag)[2]:
                        code = int(buf.partition(tag)[2].split(b"\x1f")[0])
                elif op == "input":
                    os.write(fd, a["data"].encode())
                elif op == "read" and since >= seq:
                    pump(min(30, max(0, int(a.get("waitMs") or 0)/1000)))
                output = buf[max(0, since-seq+len(buf)):].decode(errors="replace")
                if op == "run":
                    output = output.split("printf '\\036"+marker)[0].split("\x1e"+marker)[0]
                try:
                    conn.sendall(json.dumps(dict(output=output[-16000:], seq=seq, exitCode=code,
                                                running=op=="run" and code is None)).encode())
                except BrokenPipeError:
                    pass
    finally:
        pathlib.Path(listener.getsockname()).unlink(missing_ok=True)
        os.close(fd)
        try:
            os.kill(pid, signal.SIGHUP)
        except ProcessLookupError:
            pass


if action == "create":
    shell = args.get("shell") or "bash"
    if shell not in ("sh", "bash", "zsh", "/bin/bash", "/bin/sh", "/bin/zsh") or not cwd.is_dir():
        raise ValueError("Invalid shell or folder")
    sid = uuid.uuid4().hex
    listener = socket.socket(socket.AF_UNIX)
    listener.bind(str(base/sid))
    listener.listen(4)
    if not os.fork():
        try:
            serve(listener, shell)
        finally:
            os._exit(0)
    print(json.dumps(dict(id=sid, shell=shell, cwd=str(cwd))))
elif action == "list":
    print(json.dumps(dict(sessions=[dict(id=p.name) for p in base.iterdir() if p.is_socket()])))
else:
    sid = args["sessionId"]
    if len(sid) != 32 or not all(c in "0123456789abcdef" for c in sid):
        raise ValueError("Invalid session ID")
    if action not in ("input", "run", "read", "close", "focus", "release"):
        raise ValueError("Unknown terminal action")
    with socket.socket(socket.AF_UNIX) as client:
        client.settimeout(40)
        client.connect(str(base/sid))
        client.sendall(json.dumps(args).encode() + b"\n")
        print(client.makefile().read())
