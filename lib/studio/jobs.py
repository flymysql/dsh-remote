def summary(path):
    meta = load(path / "meta")
    info = load(path / "progress") if (path / "progress").exists() else dict(status="starting", heartbeat=meta["created"])
    if info["status"] in ("running", "starting", "stopping") and time.time() - info["heartbeat"] > 20:
        info["status"] = "unknown"
    if (path / "failure").exists():
        info["error"] = (path / "failure").read_text()
    return dict(meta, **info)


def _read_combined_log(task, offset, max_bytes=49152):
    head_file = task / "output"
    tail_file = task / "tail"
    head = head_file.read_bytes() if head_file.exists() else b""
    tail = tail_file.read_bytes() if tail_file.exists() else b""
    if not tail:
        return head[offset:offset + max_bytes]
    meta = summary(task)
    omitted = max(0, int(meta.get("omittedBytes") or 0))
    if omitted > 0:
        banner = f"\n\n--- [unidock log truncated: {omitted} bytes omitted between head and tail] ---\n\n".encode()
        combined = head + banner + tail
    else:
        combined = head + tail
    return combined[offset:offset + max_bytes]


def jobs(req):
    op = req["op"]
    if op == "containers":
        return dict(containers=run(["docker", "ps", "--format", "{{.Names}}"]).decode().splitlines())
    folder = private(STATE / "jobs")
    if op == "jobs":
        rows = [summary(d) for d in folder.iterdir() if (d / "meta").is_file()]
        return dict(jobs=sorted(rows, key=lambda item: item["created"], reverse=True)[:100])
    if op == "launch":
        command = req["command"]
        require(isinstance(command, str) and 0 < len(command.strip()) <= 8192, "Invalid task command")
        timeout = int(req.get("timeout") or 86400)
        require(1 <= timeout <= 604800, "Use a timeout from 1 to 604800 seconds")
        argv = ["/bin/sh", "-c", command]
        container = req.get("container")
        container_id = req.get("containerId")
        cwd = req.get("directory") or ""
        if container:
            require(cwd.startswith("/") and ".." not in cwd.split("/"), "Absolute container directory required")
            # If caller pinned an expected container ID, verify live identity before executing.
            if container_id:
                verify_container_target(container, expected_id=container_id)
            argv = ["docker", "exec", "-w", cwd, key(container_id or container), "sh", "-c", command]
        ident = key(req.get("jobId") or uuid.uuid4().hex)
        task = folder / ident
        if task.exists():
            return summary(task)
        task.mkdir()
        kind = "service" if req.get("kind") == "service" else "task"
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
        ))
        monitor_opts = dict(argv=argv, timeout=timeout)
        if isinstance(req.get("headLimit"), int) and req["headLimit"] >= 0:
            monitor_opts["headLimit"] = req["headLimit"]
        if isinstance(req.get("tailLimit"), int) and req["tailLimit"] >= 0:
            monitor_opts["tailLimit"] = req["tailLimit"]
        handle = subprocess.Popen([sys.executable, "-I", "-c", MONITOR, str(task)], stdin=subprocess.PIPE,
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True,
                                  close_fds=True)
        handle.stdin.write(json.dumps(monitor_opts).encode())
        handle.stdin.close()
        return summary(task)
    task = folder / key(req["id"])
    meta = summary(task)
    if op == "cancel":
        require(meta["status"] in ("running", "starting", "stopping"), "Task is not running")
        (task / "cancel").touch()
        return dict(meta, status="stopping")
    if op == "forget":
        require(meta["status"] in ("failed", "succeeded", "cancelled", "timed-out"), "Task has not finished")
        shutil.rmtree(task)
        return dict(removed=meta["id"])
    offset = max(0, int(req.get("offset", 0)))
    data = _read_combined_log(task, offset, 49152)
    return dict(meta, offset=offset + len(data), chunk=base64.b64encode(data).decode())
