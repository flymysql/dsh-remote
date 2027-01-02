def summary(path):
    meta = load(path / "meta")
    info = load(path / "progress") if (path / "progress").exists() else dict(status="starting", heartbeat=meta["created"])
    # Only immutable metadata can identify a submission. In particular, a
    # progress update cannot turn an ordinary job into a reviewed CTest job.
    require("submissionDigest" not in info, "Invalid SSH submission metadata")
    if "submissionDigest" in meta:
        require(meta.get("id") == path.name and re.fullmatch(r"[0-9a-f]{32}", path.name)
                and isinstance(meta["submissionDigest"], str) and re.fullmatch(r"[0-9a-f]{64}", meta["submissionDigest"])
                and meta.get("kind") == "task" and meta.get("command") == ""
                and type(meta.get("timeout")) is int and 1 <= meta["timeout"] <= 604800
                and meta.get("container") is None and meta.get("containerId") is None
                and not {"ctest", "recipe"}.intersection(meta)
                and not (meta.keys() | {"ctest", "recipe", "container", "containerId"}).intersection(info),
                "Invalid SSH submission metadata")
    if info["status"] in ("running", "starting", "stopping") and time.time() - info["heartbeat"] > 20:
        info["status"] = "unknown"
        info["error"] = "No supervisor heartbeat for 20 seconds. Check the remote process."
    elif info["status"] in ("running", "starting") and (path / "cancel").exists():
        info["status"] = "stopping"
    if (path / "failure").exists():
        info["error"] = (path / "failure").read_text()
    if info["status"] == "unknown":
        info["exitConfirmed"] = False
        info.setdefault("error", "Process exit unconfirmed. Check the remote process.")
    elif meta.get("container") and info["status"] in ("cancelled", "timed-out"):
        # Pre-2.4 ordinary tasks had no in-container acknowledgement.
        info["exitConfirmed"] = (bool(meta.get("containerId"))
                                 and meta.get("containerControl") == "stdin-v1")
        if not info["exitConfirmed"]:
            info["warning"] = "Docker client stopped. Processes inside the container may still be running."
    return dict(meta, **info)


def _read_job_log(task, offset, follow, limit=49152):
    """Offsets count original output bytes, never the synthetic gap notice."""
    import codecs
    import fcntl

    def part(path, start, size):
        if size <= 0:
            return b""
        with path.open("rb") as stream:
            stream.seek(start)
            return stream.read(size)

    def complete(data):
        # Leave at most three bytes for the next page, including a live
        # partial write. Preserve arbitrary bytes inside a binary log.
        return data[:codecs.utf_8_decode(data, "replace", False)[1]]

    # The monitor replaces tail and progress as a pair under this lock.
    # Older jobs only have output or omit the split-buffer metadata.
    with (task / "meta").open("rb") as lock:
        fcntl.flock(lock, fcntl.LOCK_SH)
        meta = summary(task)
        head, tail = task / "output", task / "tail"
        head_len = head.stat().st_size if head.exists() else 0
        tail_len = tail.stat().st_size if tail.exists() else 0
        # A disabled tail has no file, but its omitted bytes still advance the
        # original log cursor. Legacy head-only logs lack split-buffer metadata.
        split = tail_len or meta.get("tailBytes") == 0
        gap = max(0, int(meta.get("omittedBytes") or 0)) if split else 0
        tail_start = head_len + gap
        end = tail_start + tail_len

        def reply(cursor, data, skipped=0):
            return dict(meta, offset=cursor, skippedBytes=skipped, chunk=base64.b64encode(data).decode())

        if offset >= end:
            return reply(offset, b"")
        cursor = offset
        prefix = b""
        # Leave room for the gap notice and UTF-8 alignment.
        notice_space = 128
        # Without a retained tail, jumping over the gap would hide the only
        # readable bytes. Return the head and its trailing omission notice.
        if follow and end - offset > limit and (tail_len or not gap):
            # A live viewer or a handoff needs the latest page immediately.
            cursor = max(tail_start if gap else 0, end - limit + notice_space)
        elif gap and offset < tail_start:
            # Ordinary readers can page through the head, then jump the gap.
            if offset < head_len:
                prefix = complete(part(head, offset, min(limit, head_len - offset)))
                # Cross the gap only with room for a complete UTF-8 character.
                if len(prefix) > limit - notice_space - 4:
                    return reply(offset + len(prefix), prefix)
            cursor = tail_start

        skipped = cursor - offset - len(prefix)
        remaining = limit - len(prefix) - (notice_space if skipped else 0)
        # Without a gap the two files form one byte stream. A character may
        # straddle the file boundary, so decode only after joining the bytes.
        data = part(head, cursor, min(remaining, head_len - cursor))
        if tail_len and cursor + len(data) >= tail_start:
            data += part(tail, cursor + len(data) - tail_start, remaining - len(data))
        if cursor + len(data) < end or meta["status"] in ("running", "starting", "stopping"):
            data = complete(data)
        next_offset = cursor + len(data)
        if skipped:
            # The oldest retained byte may be a UTF-8 continuation byte.
            for _ in range(3):
                if not data or not 0x80 <= data[0] <= 0xbf:
                    break
                data = data[1:]
                skipped += 1
            reason = "before latest page"
            if gap and cursor == tail_start:
                reason = "between head and tail" if tail_len else "at end of log"
            prefix += f"\n\n--- [unidock log truncated: {skipped} bytes omitted {reason}] ---\n\n".encode()
        return reply(next_offset, prefix + data, skipped)


# Docker starts each exec in its own session. Refuse to run if the shell is
# not the process-group leader. Only this live group receives signals, never
# a PID saved in a file or looked up later by container name. The watcher is
# the only reader of the control pipe, including on monitor disconnect. The
# command's merged logs go to stdout, leaving stderr for the exit handshake.
DOCKER_EXEC = r"""
[ "$$" -gt 1 ] && kill -0 "-$$" 2>/dev/null || { echo "No private Docker process group" >&2; exit 125; }
trap 'sleep 1; echo dsh-stop >&2; kill -KILL "-$$"; exit 125' TERM
exec 3<&0
sh -c "$1" </dev/null 3<&- 2>&1 &
service=$!
( IFS= read -r _ <&3 || :; kill -TERM "-$$" ) </dev/null &
exec 3<&-
wait "$service"
status=$?
trap "" TERM
kill -TERM "-$$" || exit 125
sleep 1
echo "dsh-exit:$status" >&2
kill -KILL "-$$"
exit 125
"""


def require_control_target(meta, req):
    if "expectedContainer" in req:
        require((meta.get("container") or None) == req["expectedContainer"], "Task container changed")
    if "expectedId" in req:
        require((meta.get("containerId") or None) == req["expectedId"], "Task container changed")
    if "expectedKind" in req:
        require((meta.get("kind") or "task") == req["expectedKind"], "Task kind changed")


def require_service_control(meta):
    if meta.get("kind") == "service" and meta.get("container"):
        require(meta.get("containerId") and meta.get("containerControl") == "stdin-v1",
                "Cannot confirm shutdown of a legacy Docker service. Check the container manually.")


def verify_submission(req, command, timeout, recipe, ctest):
    ident = req.get("jobId")
    require(isinstance(ident, str) and re.fullmatch(r"[0-9a-f]{32}", ident), "Invalid SSH submission job ID")
    require("\0" not in command, "Invalid task command")
    require(recipe is None and ctest is None and req.get("kind", "task") == "task"
            and not {"recipe", "ctest", "container", "containerId"}.intersection(req),
            "Submission digest requires an ordinary SSH task")
    # Match JSON.stringify on the host, including UTF-8 and argument order.
    payload = json.dumps([ident, req["scope"], command, timeout], ensure_ascii=False, separators=(",", ":"))
    require(req["submissionDigest"] == digest(payload.encode("utf-8")), "SSH submission digest mismatch")


def _sweep_stale_ephemeral(task, info):
    """Remove leftover ephemeral credential files from SIGKILL'd remote-agent tasks."""
    if info.get("status") in ("starting", "running", "stopping"):
        return
    pi_agent_dir = task / "pi-agent"
    if pi_agent_dir.exists():
        shutil.rmtree(pi_agent_dir, ignore_errors=True)


def jobs(req, *, recipe=None, ctest=None, agent=None):
    op = req["op"]
    if op == "containers":
        return dict(containers=run(["docker", "ps", "--format", "{{.Names}}"]).decode().splitlines())
    folder = private(STATE / "jobs")
    if op == "jobs":
        rows = []
        for d in folder.iterdir():
            if not (d / "meta").is_file():
                continue
            info = summary(d)
            _sweep_stale_ephemeral(d, info)
            rows.append(info)
        return dict(jobs=sorted(rows, key=lambda item: item["created"], reverse=True)[:100])
    if op == "launch":
        command = req["command"]
        require(isinstance(command, str) and 0 < len(command.strip()) <= 8192, "Invalid task command")
        if "submissionDigest" in req:
            raw = req.get("timeout", 86400)
            require(type(raw) is int or isinstance(raw, str) and re.fullmatch(r"[0-9]+", raw), "Invalid task timeout")
            timeout = int(raw)
            verify_submission(req, command, timeout, recipe, ctest)
        else:
            timeout = int(req.get("timeout") or 86400)
        require(1 <= timeout <= 604800, "Use a timeout from 1 to 604800 seconds")
        argv = ["/bin/sh", "-c", command]
        container = req.get("container")
        container_id = req.get("containerId")
        kind = "service" if req.get("kind") == "service" else "task"
        docker_exec = bool(container)
        cwd = req.get("directory") or ""
        if container:
            require(cwd.startswith("/") and ".." not in cwd.split("/"), "Absolute container directory required")
            if kind == "task":
                require(container_id, "Review the Docker target before running this task.")
            container_id = verify_container_target(container, expected_id=container_id)["id"]
            argv = ["docker", "exec", "-i", "-w", cwd, container_id,
                    "sh", "-c", DOCKER_EXEC, "dsh-" + kind, command]
        ident = key(req.get("jobId") or uuid.uuid4().hex)
        task = folder / ident
        if task.exists():
            prior = summary(task)
            if ctest is not None:
                require(prior.get("ctest") == ctest, "CTest task identity mismatch")
            if "submissionDigest" in req or "submissionDigest" in prior:
                require(req.get("submissionDigest") == prior.get("submissionDigest") and prior.get("timeout") == timeout,
                        "SSH task identity mismatch")
            return prior
        task.mkdir(mode=0o700)
        owned = True if req.get("owned") is True or kind == "service" else False
        port = req.get("port")
        save(task / "meta", dict(
            id=ident,
            created=time.time(),
            label=str(req.get("label") or "Task")[:100],
            command=command if kind == "service" else "",
            timeout=timeout,
            container=container,
            containerId=container_id,
            directory=cwd if container else "",
            port=port if isinstance(port, int) and 1024 <= port <= 65535 else None,
            kind=kind,
            owned=owned,
            **({"submissionDigest": req["submissionDigest"]} if "submissionDigest" in req else {}),
            **({"ctest": ctest} if ctest is not None else {}),
            **({"containerControl": "stdin-v1"} if docker_exec else {}),
            **({"agentDriver": str(agent["driver"]), "agentProvider": agent.get("providerSummary") or dict(source="remote-own")} if agent is not None else {}),
            **({"agentSessionDir": str(agent["sessionDir"]) if agent.get("sessionDir") else str(task / "session")} if agent is not None and (agent.get("sessionDir") or agent.get("agentSessionDirFlag")) else {}),
        ))
        monitor_opts = dict(argv=argv, timeout=timeout, dockerExec=docker_exec)
        if recipe is not None:
            monitor_opts.update(argv=recipe["argv"], recipeEnv=recipe["env"])
        if agent is not None:
            monitor_opts.update(
                argv=agent["argv"],
                stdinData=agent.get("stdin") or "",
                agentEnv=agent.get("env") or {},
                ephemeralFiles=agent.get("files") or [],
            )
            if agent.get("agentConfigSubdir"):
                monitor_opts["agentConfigSubdir"] = agent["agentConfigSubdir"]
            if agent.get("agentConfigEnvVar"):
                monitor_opts["agentConfigEnvVar"] = agent["agentConfigEnvVar"]
            if agent.get("agentSessionDirFlag"):
                monitor_opts["agentSessionDirFlag"] = agent["agentSessionDirFlag"]
            if isinstance(agent.get("idleTimeout"), int) and agent["idleTimeout"] > 0:
                monitor_opts["idleTimeout"] = agent["idleTimeout"]
            if isinstance(agent.get("journalMaxBytes"), int) and agent["journalMaxBytes"] > 0:
                monitor_opts["journalMaxBytes"] = agent["journalMaxBytes"]
            if agent.get("cwd"):
                monitor_opts["cwd"] = agent["cwd"]
        if isinstance(req.get("headLimit"), int) and req["headLimit"] >= 0:
            monitor_opts["headLimit"] = req["headLimit"]
        if isinstance(req.get("tailLimit"), int) and req["tailLimit"] >= 0:
            monitor_opts["tailLimit"] = req["tailLimit"]
        if ctest is not None:
            monitor_opts["ctest"] = ctest["digest"]
        try:
            handle = subprocess.Popen([sys.executable, "-I", "-c", MONITOR, str(task)], stdin=subprocess.PIPE,
                                      stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True,
                                      close_fds=True)
            handle.stdin.write(json.dumps(monitor_opts).encode())
            handle.stdin.close()
        except Exception:
            if ctest is not None:
                save(task / "progress", dict(status="failed", heartbeat=time.time(), launchFailed=True))
            raise
        return summary(task)
    task = folder / key(req["id"])
    if op == "log":
        offset = max(0, int(req.get("offset", 0)))
        info = summary(task)
        _sweep_stale_ephemeral(task, info)
        if req.get("metadataOnly") is True:
            return dict(info, offset=offset, chunk="")
        return _read_job_log(task, offset, req.get("tail") is True)
    if op == "journal":
        offset = max(0, int(req.get("offset", 0)))
        limit = max(1, min(1000, int(req.get("limit", 200))))
        info = summary(task)
        _sweep_stale_ephemeral(task, info)
        all_lines = []
        for jname in ("events.1.jsonl", "events.jsonl"):
            jpath = task / jname
            if jpath.is_file():
                try:
                    for raw_line in jpath.read_text("utf-8", errors="replace").splitlines():
                        if raw_line.strip():
                            all_lines.append(raw_line)
                except OSError:
                    pass
        page = all_lines[offset:offset + limit]
        return dict(
            id=info["id"],
            agentDriver=info.get("agentDriver") or "",
            status=info.get("status") or "",
            offset=offset,
            totalLines=len(all_lines),
            nextOffset=offset + len(page),
            hasMore=(offset + len(page)) < len(all_lines),
            lines=page,
        )
    meta = summary(task)
    if op in ("cancel", "forget"):
        require_control_target(meta, req)
    if op == "cancel":
        require_service_control(meta)
        require(meta["status"] in ("running", "starting", "stopping"), "Task is not running")
        (task / "cancel").touch()
        return dict(meta, status="stopping")
    if op == "forget":
        require(meta["status"] in ("failed", "succeeded", "cancelled", "timed-out"), "Task has not finished")
        require(meta.get("exitConfirmed") is not False, "Process exit unconfirmed. Keep the job record.")
        shutil.rmtree(task)
        return dict(removed=meta["id"])
    raise ValueError("Unknown job operation")
