"""Standalone supervisor. No SSH descriptors or DSH process lifetime dependency."""
import json
import os
import selectors
import signal
import subprocess
import sys
import time
from pathlib import Path

folder = Path(sys.argv[1])
options = json.loads(sys.stdin.buffer.read())
limit = 8 * 1024 * 1024
started = time.time()
total = 0


def report(status, code=None):
    file = folder / "progress.tmp"
    file.write_text(json.dumps(dict(status=status, exitCode=code, started=started,
                                    heartbeat=time.time(), bytes=total, truncated=total > limit)))
    file.replace(folder / "progress")


def supervise():
    global total
    report("starting")
    with (folder / "output").open("wb", buffering=0) as output:
        proc = subprocess.Popen(options["argv"], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                stderr=subprocess.STDOUT, start_new_session=True)
        with selectors.DefaultSelector() as events:
            events.register(proc.stdout, selectors.EVENT_READ)
            stopping = None
            last = 0
            while True:
                now = time.time()
                if not stopping and ((folder / "cancel").exists() or now - started >= options["timeout"]):
                    stopping = now
                if stopping:
                    try:
                        os.killpg(proc.pid, signal.SIGTERM if now - stopping < 3 else signal.SIGKILL)
                    except ProcessLookupError:
                        pass
                if now - last >= 1:
                    report("stopping" if stopping else "running")
                    last = now
                if events.select(0.25):
                    chunk = os.read(proc.stdout.fileno(), 65536)
                    if not chunk and proc.poll() is not None:
                        break
                    if not chunk:
                        time.sleep(0.1)
                    if total < limit:
                        output.write(chunk[:limit-total])
                    total += len(chunk)
        code = proc.wait()
        report(("cancelled" if (folder / "cancel").exists() else "timed-out") if stopping else
               ("failed" if code else "succeeded"), code)


try:
    supervise()
except Exception as error:
    (folder / "failure").write_text(str(error)[:500])
    report("failed", 1)
