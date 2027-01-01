"""Run one AGY turn. The SSH input pipe stays open as a cancellation signal."""
import json
import os
import signal
import subprocess
import sys
import threading


def run():
    config = json.loads(sys.stdin.buffer.readline())
    prompt = sys.stdin.buffer.readline()
    if not prompt.endswith(b"\n"):
        raise ValueError("Incomplete AGY input")
    env = os.environ.copy()
    env["PATH"] = os.pathsep.join([
        env.get("PATH", ""), os.path.expanduser("~/.local/bin"),
        os.path.expanduser("~/.agy/bin"),
    ])
    child = subprocess.Popen(
        ["agy", *config["args"]], cwd=config["root"], env=env,
        stdin=subprocess.PIPE, start_new_session=True,
    )
    finished = threading.Event()

    def stop(*_):
        if finished.is_set() or child.poll() is not None:
            return
        try:
            if os.name == "posix":
                os.killpg(child.pid, signal.SIGKILL)
            else:
                child.kill()
        except ProcessLookupError:
            pass

    def disconnected():
        try:
            os.read(0, 1)
        finally:
            stop()

    if hasattr(signal, "SIGHUP"):
        signal.signal(signal.SIGHUP, stop)
    signal.signal(signal.SIGTERM, stop)
    threading.Thread(target=disconnected, daemon=True).start()
    try:
        child.communicate(prompt)
        return child.returncode
    finally:
        stop()
        finished.set()


if __name__ == "__main__":
    sys.exit(run())
