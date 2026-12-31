"""Standalone supervisor. No SSH descriptors or DSH process lifetime dependency.

Keeps a bounded 8 MiB log budget split into:
  - First 2 MiB (`output`): startup banner & early context
  - Last 6 MiB (`tail`, kept in a bounded ring on disk/memory): final errors & summaries
Backward compatible with legacy readers that only read `output`.
"""
import fcntl
import json
import os
import re
import selectors
import signal
import subprocess
import sys
import time
from pathlib import Path

folder = Path(sys.argv[1])
options = json.loads(sys.stdin.buffer.read())
raw_head = options.get("headLimit")
raw_tail = options.get("tailLimit")
head_limit = max(0, int(2 * 1024 * 1024 if raw_head is None else raw_head))
tail_limit = max(0, int(6 * 1024 * 1024 if raw_tail is None else raw_tail))
limit = head_limit + tail_limit
started = time.time()
total = 0
head_written = 0
tail_buf = bytearray()
tail_dirty = False


def report(status, code=None, **details):
    global tail_dirty
    file = folder / "progress.tmp"
    kept = head_written + len(tail_buf)
    file.write_text(json.dumps(dict(
        status=status,
        exitCode=code,
        **details,
        started=started,
        heartbeat=time.time(),
        bytes=total,
        headBytes=head_written,
        tailBytes=len(tail_buf),
        omittedBytes=max(0, total - kept),
        truncated=total > limit,
    )))
    if not tail_dirty:
        file.replace(folder / "progress")
        return
    tmp = folder / "tail.tmp"
    tmp.write_bytes(tail_buf)
    # Keep the original byte offset and the rolling tail in the same
    # snapshot. The immutable metadata file is shared with the log reader.
    with (folder / "meta").open("r+b") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        tmp.replace(folder / "tail")
        file.replace(folder / "progress")
    tail_dirty = False


def supervise():
    global total, head_written, tail_buf, tail_dirty
    report("starting")
    docker_exec = options.get("dockerExec")
    if options.get("ctest"):
        if (folder / "cancel").exists():
            report("cancelled")
            return
        options.update(ctest_prepare(folder, options["ctest"]))
        if (folder / "cancel").exists():
            shutil.rmtree(folder / "check")
            report("cancelled")
            return
    with (folder / "output").open("wb", buffering=0) as output:
        try:
            proc = subprocess.Popen(options["argv"], env=options.get("recipeEnv"),
                                    stdin=subprocess.PIPE if docker_exec else subprocess.DEVNULL,
                                    stdout=subprocess.PIPE, stderr=subprocess.PIPE if docker_exec else subprocess.STDOUT,
                                    cwd=folder / "check" if options.get("ctest") else None, start_new_session=True)
        except OSError:
            if "recipeEnv" not in options or options.get("ctest"):
                raise
            report("failed", launchFailed=True)
            return
        with selectors.DefaultSelector() as events:
            events.register(proc.stdout, selectors.EVENT_READ)
            if docker_exec:
                events.register(proc.stderr, selectors.EVENT_READ)
                control = b""
            stopping = None
            sent_signal = None
            last = 0
            while events.get_map() or proc.poll() is None:
                now = time.time()
                if not stopping and ((folder / "cancel").exists() or now - started >= options["timeout"]):
                    stopping = now
                    if docker_exec:
                        # EOF reaches the in-container watcher. Killing only the
                        # client can leave the command and its children alive.
                        proc.stdin.close()
                if stopping and docker_exec and now - stopping >= 4:
                    proc.kill()
                    break
                if stopping and not docker_exec:
                    # Each shutdown phase signals the group once. A second
                    # TERM can interrupt cleanup or hit EPERM on macOS as
                    # the last process exits between pipe EOF and wait().
                    sig = signal.SIGTERM if now - stopping < 3 else signal.SIGKILL
                    if sig != sent_signal:
                        try:
                            os.killpg(proc.pid, sig)
                        except ProcessLookupError:
                            pass
                        sent_signal = sig
                if now - last >= 1:
                    report("stopping" if stopping else "running")
                    last = now
                for event, _ in events.select(0.25):
                    chunk = os.read(event.fd, 65536)
                    if not chunk:
                        events.unregister(event.fd)
                        continue
                    if event.fileobj is proc.stderr:
                        control = (control + chunk)[-500:]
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
        code = proc.wait(timeout=1)
        if docker_exec:
            # The supervisor ends its whole group with SIGKILL even on
            # natural exit. Recover the command's status after group cleanup,
            # including when a cancel arrived too late to stop the command.
            natural = re.search(rb"(?:^|\n)dsh-exit:([0-9]{1,3})\n\Z", control)
            if code == 137 and natural and int(natural[1]) <= 255:
                code = int(natural[1])
                stopping = None
            elif not (code == 137 and stopping and re.search(rb"(?:^|\n)dsh-stop\n\Z", control)):
                (folder / "failure").write_text("Docker process exit unconfirmed. Check the container. "
                                                + control.decode(errors="replace"))
                report("unknown", code)
                return
        status = ("cancelled" if (folder / "cancel").exists() else "timed-out") if stopping else (
            "failed" if code else "succeeded")
        details = {}
        if options.get("ctest"):
            try:
                if not stopping:
                    counts = ctest_report(folder / "check", options["ctest"])
                    if not code or counts["failed"]:
                        details["tests"] = counts
            except Exception:
                if not code:
                    details["error"] = "No reliable CTest report"
            finally:
                shutil.rmtree(folder / "check")
        report(status, code, **details)


try:
    supervise()
except Exception as error:
    if options.get("ctest"):
        shutil.rmtree(folder / "check", ignore_errors=True)
    (folder / "failure").write_text(str(error)[:500])
    report("unknown" if options.get("dockerExec") else "failed", 1)
