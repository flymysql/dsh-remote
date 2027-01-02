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
import shutil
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
    now = time.time()
    kept = head_written + len(tail_buf)
    payload = dict(
        status=status,
        exitCode=code,
        **details,
        started=started,
        heartbeat=now,
        bytes=total,
        headBytes=head_written,
        tailBytes=len(tail_buf),
        omittedBytes=max(0, total - kept),
        truncated=total > limit,
    )
    file = folder / "progress.tmp"
    file.write_text(json.dumps(payload))
    state_tmp = folder / "state.json.tmp"
    state_tmp.write_text(json.dumps(payload))
    if not tail_dirty:
        file.replace(folder / "progress")
        state_tmp.replace(folder / "state.json")
        return
    tmp = folder / "tail.tmp"
    tmp.write_bytes(tail_buf)
    # Keep the original byte offset and the rolling tail in the same
    # snapshot. The immutable metadata file is shared with the log reader.
    with (folder / "meta").open("r+b") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        tmp.replace(folder / "tail")
        file.replace(folder / "progress")
        state_tmp.replace(folder / "state.json")
    tail_dirty = False


def _write_ephemeral_files(entries):
    created = []
    root = folder.resolve()
    for item in entries or []:
        rel = str(item.get("relPath") or "").strip()
        if not rel or rel.startswith("/") or ".." in Path(rel).parts:
            raise ValueError("Invalid ephemeral file path")
        target = (folder / rel).resolve()
        if root not in target.parents:
            raise ValueError("Ephemeral file escapes task directory")
        target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
        mode = int(item.get("mode") if item.get("mode") is not None else 0o600) & 0o600
        fd = os.open(target, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, mode)
        try:
            os.write(fd, str(item.get("content") or "").encode("utf-8"))
        finally:
            os.close(fd)
        created.append(target)
    return created


def _cleanup_ephemeral_files(paths):
    for p in reversed(paths):
        try:
            p.unlink()
        except FileNotFoundError:
            pass
    subdir = options.get("agentConfigSubdir")
    if subdir:
        target = (folder / str(subdir)).resolve()
        if folder.resolve() in target.parents:
            shutil.rmtree(target, ignore_errors=True)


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
    ephemeral_paths = []
    try:
        ephemeral_paths = _write_ephemeral_files(options.get("ephemeralFiles"))
        child_env = options.get("recipeEnv")
        if "agentEnv" in options:
            child_env = dict(os.environ)
            for k, v in (options.get("agentEnv") or {}).items():
                child_env[str(k)] = str(v)
            subdir = options.get("agentConfigSubdir")
            env_var = options.get("agentConfigEnvVar")
            if subdir and env_var:
                child_env[str(env_var)] = str(folder / str(subdir))
            # Expose the 0700 task-private control queue so headless agents can
            # consume non-interrupting steer messages at tool-call boundaries.
            control_queue = folder / "control-queue.jsonl"
            if not control_queue.exists():
                fd = os.open(control_queue, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
                os.close(fd)
            child_env["DSH_REMOTE_CONTROL_QUEUE"] = str(control_queue)
            child_env["DSH_REMOTE_STATE_FILE"] = str(folder / "state.json")
        stdin_data = options.get("stdinData")
        use_stdin = docker_exec or (isinstance(stdin_data, str) and len(stdin_data) > 0)
        child_cwd = folder / "check" if options.get("ctest") else (options.get("cwd") or None)
        launch_argv = list(options["argv"])
        session_flag = options.get("agentSessionDirFlag")
        if session_flag:
            session_dir = folder / "session"
            session_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
            launch_argv.extend([str(session_flag), str(session_dir)])
        idle_timeout = options.get("idleTimeout")
        idle_limit = int(idle_timeout) if isinstance(idle_timeout, (int, float)) and idle_timeout > 0 else 0
        max_restarts = int(options.get("maxRestarts") or 3) if "agentEnv" in options else 0
        restarts = 0
        last_activity = started
        timeout_reason = None
        journal_enabled = "agentEnv" in options
        journal_max_bytes = int(options.get("journalMaxBytes") or (2 * 1024 * 1024))
        journal_path = folder / "events.jsonl"
        journal_rotated = folder / "events.1.jsonl"
        journal_seq = 0
        journal_buf = b""

        def append_journal_line(raw_bytes):
            nonlocal journal_seq
            text_line = raw_bytes.decode("utf-8", errors="replace").strip()
            if not text_line:
                return
            journal_seq += 1
            rec = (json.dumps(dict(seq=journal_seq, ts=time.time(), raw=text_line)) + "\n").encode("utf-8")
            try:
                if journal_max_bytes > 0 and journal_path.exists() and journal_path.stat().st_size >= journal_max_bytes:
                    try:
                        os.replace(journal_path, journal_rotated)
                    except OSError:
                        pass
                fd = os.open(journal_path, os.O_WRONLY | os.O_CREAT | os.O_APPEND, 0o600)
                try:
                    os.write(fd, rec)
                finally:
                    os.close(fd)
            except OSError:
                pass

        with (folder / "output").open("wb", buffering=0) as output:
            stopping = None
            code = 0
            while True:
                try:
                    proc = subprocess.Popen(launch_argv, env=child_env,
                                            stdin=subprocess.PIPE if use_stdin else subprocess.DEVNULL,
                                            stdout=subprocess.PIPE, stderr=subprocess.PIPE if docker_exec else subprocess.STDOUT,
                                            cwd=child_cwd, start_new_session=True)
                except OSError:
                    if ("recipeEnv" not in options and "agentEnv" not in options) or options.get("ctest"):
                        raise
                    report("failed", launchFailed=True)
                    return
                if not docker_exec and use_stdin and proc.stdin is not None:
                    try:
                        proc.stdin.write(stdin_data.encode("utf-8"))
                    except BrokenPipeError:
                        pass
                    finally:
                        proc.stdin.close()
                with selectors.DefaultSelector() as events:
                    events.register(proc.stdout, selectors.EVENT_READ)
                    if docker_exec:
                        events.register(proc.stderr, selectors.EVENT_READ)
                        control = b""
                    sent_signal = None
                    last = 0
                    while events.get_map() or proc.poll() is None:
                        now = time.time()
                        hard_expired = now - started >= options["timeout"]
                        idle_expired = bool(idle_limit and (now - last_activity >= idle_limit))
                        if not stopping and ((folder / "cancel").exists() or hard_expired or idle_expired):
                            stopping = now
                            if not (folder / "cancel").exists():
                                timeout_reason = "idle" if (idle_expired and not hard_expired) else "hard"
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
                            report("stopping" if stopping else "running", restarts=restarts)
                            last = now
                        for event, _ in events.select(0.25):
                            chunk = os.read(event.fd, 65536)
                            if not chunk:
                                events.unregister(event.fd)
                                continue
                            last_activity = time.time()
                            if event.fileobj is proc.stderr:
                                control = (control + chunk)[-500:]
                                continue
                            if journal_enabled:
                                journal_buf += chunk
                                while b"\n" in journal_buf:
                                    jline, journal_buf = journal_buf.split(b"\n", 1)
                                    append_journal_line(jline[:65536])
                                if len(journal_buf) >= 65536:
                                    append_journal_line(journal_buf[:65536])
                                    journal_buf = journal_buf[65536:]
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
                if journal_enabled and journal_buf:
                    append_journal_line(journal_buf)
                    journal_buf = b""
                # Exit code 100 signals a planned checkpoint restart (orchestrate pattern).
                if not docker_exec and not stopping and code == 100 and restarts < max_restarts:
                    restarts += 1
                    last_activity = time.time()
                    report("running", restarts=restarts)
                    continue
                break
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
            if restarts:
                details["restarts"] = restarts
            if status == "timed-out" and timeout_reason:
                details["timeoutReason"] = timeout_reason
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
    finally:
        _cleanup_ephemeral_files(ephemeral_paths)


try:
    supervise()
except Exception as error:
    if options.get("ctest"):
        shutil.rmtree(folder / "check", ignore_errors=True)
    (folder / "failure").write_text(str(error)[:500])
    report("unknown" if options.get("dockerExec") else "failed", 1)
