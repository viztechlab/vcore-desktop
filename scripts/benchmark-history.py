"Managed, disposable history comparison. Run from the repository root."
import base64
import json
import os
from pathlib import Path
import secrets
import socket
import sqlite3
import subprocess
import tempfile
import time
from urllib.request import Request, urlopen


def benchmark(root, opencode):
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    base = f"http://127.0.0.1:{port}"
    password = secrets.token_hex(16)
    auth = "Basic " + base64.b64encode(("opencode:" + password).encode()).decode()
    db = root / ("opencode.db" if opencode else "cowork.db")
    env = dict(os.environ, VCORE_DB_PATH=str(db), VCORE_DATA_DIR=str(root),
               VCORE_PORT=str(port), VCORE_MODE="desktop", OPENCODE_DB=str(db),
               OPENCODE_TEST_HOME=str(root), XDG_CONFIG_HOME=str(root),
               XDG_DATA_HOME=str(root), XDG_STATE_HOME=str(root), XDG_CACHE_HOME=str(root),
               OPENCODE_DISABLE_AUTOUPDATE="true", OPENCODE_DISABLE_MODELS_FETCH="true",
               OPENCODE_SERVER_PASSWORD=password, OPENCODE_PASSWORD=password)
    cmd = [str(Path(os.getenv("VCORE_BENCH_EXE", "target/debug/vcore-server.exe")).resolve())]
    if opencode:
        cmd = [str(Path("resources/opencode-cli/opencode-cli.exe").resolve()), "serve",
               "--hostname", "127.0.0.1", "--port", str(port)]
    proc = subprocess.Popen(cmd, cwd=root, env=env, stdout=subprocess.DEVNULL)
    try:
        for _ in range(300):
            if proc.poll() is not None:
                raise RuntimeError("Benchmark server exited")
            try:
                with urlopen(base + ("/" if opencode else "/health"), timeout=1):
                    break
            except OSError:
                time.sleep(.1)
        else:
            raise RuntimeError("Server failed to start")
        for count in ((1000,) if os.getenv("VCORE_HISTORY_SMOKE") else (100, 1000, 10000)):
            sid = f"history-{count}"
            if opencode:
                with urlopen(Request(base + "/api/session", b"{}", {
                    "Content-Type": "application/json", "Authorization": auth
                }), timeout=15) as resp:
                    sid = json.load(resp)["data"]["id"]
            con = sqlite3.connect(db)
            try:
                with con:
                    con.execute("PRAGMA foreign_keys=ON")
                    if not opencode:
                        con.execute("""INSERT INTO cowork_threads(id,title,owner_id,created_at,updated_at)
                          SELECT ?,?,id,'now','now' FROM users LIMIT 1""", (sid, sid))
                    for i in range(count):
                        mid = f"msg_{count:010d}{i:016d}"
                        value = f"{i} " + "x" * 500
                        if os.getenv("VCORE_HISTORY_SMOKE") and i == 50:
                            value += " needleinside"
                        if opencode:
                            data = dict(id=mid, time=dict(created=i), type="user", text=value)
                            con.execute("INSERT INTO session_message VALUES(?,?,?,?,?,?,?)",
                                        (mid, sid, "user", i, i, i, json.dumps(data)))
                        else:
                            con.execute("""INSERT INTO cowork_messages
                              (id,thread_id,sender_type,sender_name,content,created_at)
                              VALUES(?,?,'user','Test',?,?)""", (mid, sid, value, f"{i:08d}"))
                if not opencode:
                    assert con.execute("SELECT count(*) FROM cowork_message_parts p JOIN cowork_messages m ON p.message=m.id WHERE m.thread_id=?", (sid,)).fetchone()[0] == count
            finally:
                con.close()
            if os.getenv("VCORE_NATIVE_UI"):
                subprocess.run(["node", "ui/scripts/benchmark-native-history.mjs", base, sid, str(count)],
                               check=True, env=dict(os.environ, BENCH_PASSWORD=password if opencode else ""))
                continue
            if os.getenv("VCORE_HISTORY_SMOKE"):
                def post(op, data):
                    with urlopen(Request(base + "/api/ai-cowork/threads/heavy/" + op,
                                         json.dumps(data).encode(), {"Content-Type": "application/json"})) as response:
                        return json.load(response)

                con = sqlite3.connect(db)
                with con:
                    con.execute("INSERT INTO cowork_threads(id,title,owner_id,created_at,updated_at) SELECT 'heavy','Heavy',id,'now','now' FROM users LIMIT 1")
                    output = "line" * 3000
                    for step in range(240):
                        role = "assistant" if step % 20 else "user"
                        tools = json.dumps([dict(id="tc", name="read", result={"content": output})]) if role == "assistant" else None
                        con.execute("""INSERT INTO cowork_messages
                          (id,thread_id,sender_type,sender_name,content,created_at,tool_calls_json)
                          VALUES(?,'heavy',?,'test',?,?,?)""", (str(step), role, str(step), f"{step:08d}", tools))
                con.close()
                heavy = post("message-sync", dict(window=100, min_turns=10, lazy_tools=True, limit=500))
                assert len(heavy["rows"]) == 200 and heavy["older"]
                tool = heavy["rows"][-1]["toolCallsJson"][0]
                assert len(tool["result"]["content"]) < 500
                detail = post("history", dict(target="239", ordinal=0, id="tc"))
                assert detail["result"]["content"] == output
                assert len(post("history", {})) == 12
                print("Heavy turn window and tool detail passed")
                subprocess.run(["node", "ui/scripts/history-window.test.mjs", base, sid], check=True)
                continue
            subprocess.run(["node", "ui/scripts/benchmark-history.mjs", base, sid, str(count)],
                           check=True, env=dict(os.environ, BENCH_AUTH=auth if opencode else ""))
    finally:
        proc.terminate()
        proc.wait(timeout=20)


if __name__ == "__main__":
    for use_opencode in ((False,) if os.getenv("VCORE_HISTORY_SMOKE") else (True, False)):
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as directory:
            benchmark(Path(directory), use_opencode)
