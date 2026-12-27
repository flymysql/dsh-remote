"""Read-only Docker discovery and live execution target checks."""


def _docker_digest(row):
    for ref in row.get("RepoDigests") or []:
        value = ref.rsplit("@", 1)[-1]
        if re.fullmatch(r"sha256:[0-9a-f]{64}", value):
            return value
    return ""


def _docker_ports(settings):
    ports = []
    for spec, bindings in (settings.get("Ports") or {}).items():
        port, _, protocol = spec.partition("/")
        if not port.isdecimal() or not 1 <= int(port) <= 65535 or not protocol:
            continue
        for binding in bindings or []:
            host = str(binding.get("HostPort", ""))
            if host.isdecimal() and 1 <= int(host) <= 65535:
                ports.append(dict(containerPort=int(port), protocol=protocol,
                                  hostIp=binding.get("HostIp", ""), hostPort=int(host)))
    return ports


def _docker_container(row):
    config = row.get("Config") or {}
    state = row.get("State") or {}
    mounts = [dict(source=m["Source"], target=m["Destination"], readOnly=not m.get("RW", False))
              for m in row.get("Mounts") or [] if m.get("Type") == "bind"]
    return dict(id=key(row["Id"]), name=(row.get("Name") or "").lstrip("/"),
                image=config.get("Image") or "", imageDigest=_docker_digest(row),
                status=state.get("Status", ""), running=state.get("Running") is True,
                workingDir=config.get("WorkingDir") or "", mounts=mounts,
                ports=_docker_ports(row.get("NetworkSettings") or {}),
                networkMode=(row.get("HostConfig") or {}).get("NetworkMode", ""))


def _docker_inspect(refs):
    rows = json.loads(run(["docker", "inspect", "--type=container", *refs], timeout=10, limit=8 * MAX))
    require(isinstance(rows, list) and len(rows) == len(refs), "Unexpected Docker inspect result")
    containers = [_docker_container(row) for row in rows]
    # Docker normally exposes RepoDigests only on images. Query immutable
    # image IDs in one batch so a moved tag cannot change the reported digest.
    ids = {row["Image"] for row, item in zip(rows, containers)
           if not item["imageDigest"] and re.fullmatch(r"sha256:[0-9a-f]{64}", row.get("Image") or "")}
    if ids:
        try:
            images = json.loads(run(["docker", "image", "inspect", *sorted(ids)], timeout=6, limit=8 * MAX))
            digests = {image["Id"]: _docker_digest(image) for image in images}
        except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError, AttributeError):
            digests = {}
        for row, item in zip(rows, containers):
            if not item["imageDigest"]:
                item["imageDigest"] = digests.get(row.get("Image"), "")
    return containers


def inspect_docker_containers():
    try:
        output = run(["docker", "ps", "-q", "--no-trunc"], timeout=8).decode()
        refs = [key(ref) for ref in output.splitlines()[:64]]
        containers = _docker_inspect(refs) if refs else []
        return dict(available=True, reason="", containers=containers)
    except (OSError, subprocess.SubprocessError, ValueError, KeyError, TypeError, AttributeError) as error:
        return dict(available=False, reason="Docker unavailable: " + str(error)[:500], containers=[])


def verify_container_target(container_ref, expected_id=None):
    container = _docker_inspect([key(container_ref)])[0]
    require(expected_id is None or container["id"] == expected_id,
            "CONTAINER_REPLACED: Container ID changed. Rebind the execution target.")
    require(container["running"] and container["status"] == "running",
            "CONTAINER_NOT_RUNNING: Container is not running.")
    return container


def runtime_action(req):
    require(req["op"] in ("runtimeInspect", "dockerInspect"), "Unknown runtime operation")
    if "containerId" in req or "name" in req:
        container = verify_container_target(req.get("containerId") or req.get("name"), req.get("expectedId"))
        return dict(available=True, reason="", containers=[container])
    return inspect_docker_containers()
