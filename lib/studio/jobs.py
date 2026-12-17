def summary(path):
    meta = load(path / "meta")
    info = load(path / "progress") if (path / "progress").exists() else dict(status="starting", heartbeat=meta["created"])
    if info["status"] in ("running", "starting", "stopping") and time.time() - info["heartbeat"] > 20:
        info["status"] = "unknown"
    if (path / "failure").exists():
        info["error"] = (path / "failure").read_text()
    return dict(meta, **info)


def jobs(req):
    folder = private(STATE / "jobs")
    op = req["op"]
    if op == "containers":
        return dict(containers=run(["docker", "ps", "--format", "{{.Names}}"]).decode().splitlines())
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
        if container:
            cwd = req["directory"]
            require(cwd.startswith("/") and ".." not in cwd.split("/"), "Absolute container directory required")
            argv = ["docker", "exec", "-w", cwd, key(container), "sh", "-c", command]
        ident = key(req.get("jobId") or uuid.uuid4().hex)
        task = folder / ident
        if task.exists():
            return summary(task)
        task.mkdir()
        save(task / "meta", dict(id=ident, created=time.time(), label=str(req.get("label") or "Task")[:100],
                                 timeout=timeout, container=container))
        handle = subprocess.Popen([sys.executable, "-I", "-c", MONITOR, str(task)], stdin=subprocess.PIPE,
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True,
                                  close_fds=True)
        handle.stdin.write(json.dumps(dict(argv=argv, timeout=timeout)).encode())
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
    data = b""
    if (task / "output").exists():
        with (task / "output").open("rb") as f:
            f.seek(offset)
            data = f.read(49152)
    return dict(meta, offset=offset + len(data), chunk=base64.b64encode(data).decode())
