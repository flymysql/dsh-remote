"""Managed service discovery, port inspection, and workspace-owned process listing."""


def _parse_proc_tcp(path_str):
    ports = []
    p = Path(path_str)
    if not p.is_file():
        return ports
    try:
        lines = p.read_text(errors="replace").splitlines()[1:]
    except OSError:
        return ports
    for line in lines:
        parts = line.split()
        if len(parts) < 4 or parts[3] != "0A":  # 0A == TCP_LISTEN
            continue
        local = parts[1]
        hex_ip, _, hex_port = local.partition(":")
        try:
            port = int(hex_port, 16)
        except ValueError:
            continue
        if 1 <= port <= 65535:
            if len(hex_ip) != 8:
                # IPv6 sockets are not proof of an IPv4 loopback listener.
                continue
            try:
                bind = ".".join(str(octet) for octet in int(hex_ip, 16).to_bytes(4, sys.byteorder))
            except ValueError:
                continue
            ports.append(dict(port=port, bind=bind, process="", pid=None, scope="host"))
    return ports


def _discover_listening_ports():
    found = []
    seen = set()

    def accept(host, port):
        if host not in ("*", "127.0.0.1", "0.0.0.0") or port in seen or not 1 <= port <= 65535:
            return False
        seen.add(port)
        return True

    # Prefer `ss -ltnp` on Linux for process name + pid when available.
    if shutil.which("ss"):
        try:
            out = run(["ss", "-ltnp"], timeout=4).decode(errors="replace")
            for line in out.splitlines()[1:]:
                parts = line.split()
                if len(parts) < 4:
                    continue
                addr = parts[3]
                host, _, port_str = addr.rpartition(":")
                if not port_str.isdecimal():
                    continue
                port = int(port_str)
                if not accept(host, port):
                    continue
                proc_match = re.search(r'"([^"]+)",pid=(\d+)', line)
                found.append(dict(
                    port=port,
                    bind=host.strip("[]") or "0.0.0.0",
                    process=proc_match.group(1) if proc_match else "",
                    pid=int(proc_match.group(2)) if proc_match else None,
                    scope="host",
                ))
        except Exception:
            pass
    if not found and sys.platform == "darwin" and shutil.which("lsof"):
        try:
            out = run(["lsof", "-nP", "-iTCP", "-sTCP:LISTEN"], timeout=4).decode(errors="replace")
            for line in out.splitlines()[1:]:
                parts = line.split()
                if len(parts) < 9:
                    continue
                proc_name = parts[0]
                pid = int(parts[1]) if parts[1].isdecimal() else None
                addr = parts[8]
                host, _, port_str = addr.rpartition(":")
                if not port_str.isdecimal():
                    continue
                port = int(port_str)
                if not accept(host, port):
                    continue
                found.append(dict(port=port, bind=host or "127.0.0.1", process=proc_name, pid=pid, scope="host"))
        except Exception:
            pass
    if not found:
        for item in _parse_proc_tcp("/proc/net/tcp"):
            if accept(item["bind"], item["port"]):
                found.append(item)
    return sorted(found, key=lambda x: x["port"])[:64]


def services_action(req):
    op = req["op"]
    folder = private(STATE / "jobs")
    if op == "services":
        rows = []
        for d in folder.iterdir():
            if not (d / "meta").is_file():
                continue
            item = summary(d)
            if item.get("kind") == "service":
                item["owned"] = True
                rows.append(item)
        rows.sort(key=lambda item: item["created"], reverse=True)
        return dict(services=rows[:50], ports=_discover_listening_ports())
    if op == "ports":
        return dict(ports=_discover_listening_ports())
    if op == "serviceStart":
        name = str(req.get("name") or req.get("label") or "").strip()
        require(re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}", name), "Invalid service name")
        launch_req = dict(req, op="launch", label=name, kind="service", owned=True)
        return jobs(launch_req)
    if op in ("serviceStop", "serviceRestart"):
        task = folder / key(req["id"])
        meta = summary(task)
        require(meta.get("kind") == "service" and meta.get("owned") is True,
                "Refusing to stop or restart an unowned or non-service process")
        if "expectedId" in req:
            require(meta.get("containerId") == req["expectedId"], "Service container changed")
        if op == "serviceStop":
            return jobs(dict(op="cancel", id=req["id"]))
        require_service_control(meta)
        if meta["status"] in ("running", "starting", "stopping"):
            (task / "cancel").touch()
            # Allow the supervisor's SIGTERM grace period before binding the
            # same port again. Never start a second copy on an unknown state.
            deadline = time.monotonic() + 6
            while meta["status"] in ("running", "starting", "stopping") and time.monotonic() < deadline:
                time.sleep(0.1)
                meta = summary(task)
        require(meta["status"] in ("succeeded", "failed", "cancelled", "timed-out"),
                "Previous service has not stopped. Check its status before restarting.")
        restart_req = dict(
            op="launch",
            label=meta.get("label") or "service",
            command=meta.get("command") or req.get("command") or "",
            timeout=meta.get("timeout") or 86400,
            container=meta.get("container"),
            containerId=meta.get("containerId"),
            directory=meta.get("directory") or "/workspace",
            port=meta.get("port"),
            kind="service",
            owned=True,
        )
        require(restart_req["command"], "Missing command to restart service")
        return jobs(restart_req)
    raise ValueError("Unsupported service operation")
