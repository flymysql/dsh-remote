"""Standalone supervisor. No SSH descriptors or DSH process lifetime dependency.

Keeps a bounded 8 MiB log budget split into:
  - First 2 MiB (`output`): startup banner & early context
  - Last 6 MiB (`tail`, kept in a bounded ring on disk/memory): final errors & summaries
Backward compatible with legacy readers that only read `output`.
"""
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
head_limit = int(options.get("headLimit") or (2 * 1024 * 1024))
tail_limit = int(options.get("tailLimit") or (6 * 1024 * 1024))
limit = head_limit + tail_limit
started = time.time()
total = 0
head_written = 0
tail_buf = bytearray()


def flush_tail():
    if not tail_buf:
        return
    tmp = folder / "tail.tmp"
    tmp.write_bytes(bytes(tail_buf))
    tmp.replace(folder / "tail")


def report(status, code=None):
    file = folder / "progress.tmp"
    kept = head_written + len(tail_buf)
    file.write_text(json.dumps(dict(
        status=status,
        exitCode=code,
        started=started,
        heartbeat=time.time(),
        bytes=total,
        headBytes=head_written,
        tailBytes=len(tail_buf),
        omittedBytes=max(0, total - kept),
        truncated=total > limit,
    )))
    file.replace(folder / "progress")


def supervise():
    global total, head_written, tail_buf
    report("starting")
    with (folder / "output").open("wb", buffering=0) as output:
        proc = subprocess.Popen(options["argv"], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                                stderr=subprocess.STDOUT, start_new_session=True)
        with selectors.DefaultSelector() as events:
            events.register(proc.stdout, selectors.EVENT_READ)
            stopping = None
            last = 0
            tail_dirty = False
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
                    if tail_dirty:
                        flush_tail()
                        tail_dirty = False
                    report("stopping" if stopping else "running")
                    last = now
                if events.select(0.25):
                    chunk = os.read(proc.stdout.fileno(), 65536)
                    if not chunk and proc.poll() is not None:
                        break
                    if not chunk:
                        time.sleep(0.1)
                        continue
                    offset = 0
                    if head_written < head_limit:
                        take = min(head_limit - head_written, len(chunk))
                        output.write(chunk[:take])
                        head_written += take
                        offset = take
                    if offset < len(chunk) and tail_limit > 0:
                        rest = chunk[offset:]
                        if len(rest) >= tail_limit:
                            tail_buf = bytearray(rest[-tail_limit:])
                        else:
                            tail_buf.extend(rest)
                            if len(tail_buf) > tail_limit:
                                del tail_buf[:len(tail_buf) - tail_limit]
                        tail_dirty = True
                    total += len(chunk)
        if tail_dirty:
            flush_tail()
        code = proc.wait()
        report(("cancelled" if (folder / "cancel").exists() else "timed-out") if stopping else
               ("failed" if code else "succeeded"), code)


try:
    supervise()
except Exception as error:
    (folder / "failure").write_text(str(error)[:500])
    report("failed", 1)
