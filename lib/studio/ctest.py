"""One fixed CTest check, executed against the exact bytes the user reviewed."""

CTEST_STEPS = [
    ["cmake", "-S", "src", "-B", "build"],
    ["cmake", "--build", "build"],
    ["ctest", "--test-dir", "build", "--output-on-failure", "--no-tests=error",
     "--output-junit", "../results.xml"],
]
CTEST_COMMAND = " && ".join(" ".join(step) for step in CTEST_STEPS)


def ctest_snapshot(root):
    # Open relative to pinned directory descriptors, never following a link.
    # Keep bytes in memory so hashing and copying do not open a file twice.
    entries = []
    manifest = []
    size = count = 0
    flags = os.O_RDONLY | os.O_NOFOLLOW
    directory = flags | os.O_DIRECTORY
    changed = "Project inputs changed. Review the CTest plan again."

    def stamp(st):
        return (st.st_dev, st.st_ino, st.st_size, st.st_mode, st.st_nlink, st.st_mtime_ns, st.st_ctime_ns)

    def walk(fd, prefix):
        nonlocal size, count
        parent = os.fstat(fd)
        records = []
        names = []
        with os.scandir(fd) as children:
            for entry in children:
                name = entry.name
                if name == ".git" or (not prefix and name == "build"):
                    continue
                require(len(entries) + len(names) < 2048, "CTest supports up to 2048 files and directories")
                names.append(name)
        for name in sorted(names):
            relative = prefix + name
            require(len(entries) < 2048 and len(relative) <= 2048 and relative.count("/") < 48,
                    "CTest input tree is too large or deep")
            lower = name.lower()
            require(not (lower.startswith(".env") or lower in (
                ".ssh", ".aws", ".gnupg", ".netrc", ".npmrc", ".git-credentials",
                "id_rsa", "id_dsa", "id_ecdsa", "id_ed25519",
            ) or lower.endswith((".pem", ".p12", ".pfx", ".key"))), "Sensitive file in CTest inputs")
            st = os.stat(name, dir_fd=fd, follow_symlinks=False)
            is_dir = stat.S_ISDIR(st.st_mode)
            require(st.st_dev == parent.st_dev and
                    (is_dir or (stat.S_ISREG(st.st_mode) and st.st_nlink == 1)),
                    "CTest cannot copy links, mounts or special files")
            child = os.open(name, directory if is_dir else flags | os.O_NONBLOCK, dir_fd=fd)
            try:
                require(stamp(st) == stamp(os.fstat(child)), changed)
                children = None
                if is_dir:
                    manifest.append((relative, "directory"))
                    entries.append((relative, None, False))
                    children = walk(child, relative + "/")
                else:
                    require(size + st.st_size <= 16 * MAX, "CTest inputs exceed 16 MiB")
                    with os.fdopen(child, "rb", closefd=False) as source:
                        data = source.read(st.st_size + 1)
                    require(len(data) == st.st_size, changed)
                    size += len(data)
                    count += 1
                    executable = bool(st.st_mode & stat.S_IXUSR)
                    manifest.append((relative, digest(data), executable))
                    entries.append((relative, data, executable))
                require(stamp(st) == stamp(os.fstat(child)), changed)
                records.append((name, stamp(st), children))
            finally:
                os.close(child)
        require(stamp(parent) == stamp(os.fstat(fd)), changed)
        return records

    # In-place edits to an earlier file do not update its directory's ctime.
    # Revalidate every entry after the complete read, including nested paths.
    def verify(fd, records):
        for name, expected, children in records:
            require(stamp(os.stat(name, dir_fd=fd, follow_symlinks=False)) == expected, changed)
            if children is not None:
                child = os.open(name, directory, dir_fd=fd)
                try:
                    require(stamp(os.fstat(child)) == expected, changed)
                    verify(child, children)
                finally:
                    os.close(child)

    root_fd = os.open(root, directory)
    try:
        initial = stamp(os.fstat(root_fd))
        verify(root_fd, walk(root_fd, ""))
        require(stamp(os.stat(root, follow_symlinks=False)) == initial, changed)
    finally:
        os.close(root_fd)
    require(any(name == "CMakeLists.txt" and data is not None for name, data, _ in entries),
            "Open a project with a top-level CMakeLists.txt")
    return digest(json.dumps(manifest).encode()), entries, count, size


def ctest_plan():
    state = Path.home().resolve() / ".dsh-remote-studio"
    require(ROOT != state and ROOT not in state.parents, "Open a project below the home directory")
    tools = {}
    for name in ("cmake", "ctest"):
        executable = shutil.which(name)
        require(executable and os.path.isabs(executable), "Install CMake and CTest 3.21+ on the SSH host")
        path = Path(executable).resolve(strict=True)
        require(ROOT not in path.parents, "Use CMake and CTest installed outside the project")
        st = path.stat()
        tools[name] = [str(path), st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns]
    source, entries, count, size = ctest_snapshot(ROOT)
    # The build gets only its declared toolchain environment. Do not forward
    # ambient provider tokens or SSH agent sockets to project scripts.
    keep = ("PATH", "HOME", "USER", "LANG", "LC_ALL", "LC_CTYPE", "CC", "CXX", "CFLAGS", "CXXFLAGS",
            "LDFLAGS", "CMAKE_GENERATOR", "CMAKE_TOOLCHAIN_FILE", "CMAKE_PREFIX_PATH")
    env = {name: os.environ[name] for name in keep if name in os.environ}
    directory = ROOT.stat()
    inputs = [source, str(ROOT), directory.st_dev, directory.st_ino, CTEST_COMMAND, tools, env]
    plan = dict(digest=digest(json.dumps(inputs).encode()), files=count, bytes=size, command=CTEST_COMMAND)
    steps = [[tools[step[0]][0], *step[1:]] for step in CTEST_STEPS]
    return plan, entries, source, steps, env


CTEST_RUNNER = """
import json, os, subprocess, sys
for step in json.loads(sys.argv[1]):
    if '--output-junit' in step and os.path.lexists('results.xml'):
        sys.exit('Unexpected CTest report before test execution')
    code = subprocess.call(step)
    if code:
        sys.exit(code if code > 0 else 1)
"""


def ctest_prepare(task, expected):
    # Only the detached supervisor materializes project bytes. If SSH drops
    # before it receives the full request there is no source copy to orphan.
    plan, entries, source, steps, env = ctest_plan()
    require(plan["digest"] == expected, "Project inputs changed before the CTest supervisor started")
    folder = task / "check"
    folder.mkdir()
    src = folder / "src"
    src.mkdir()
    for name, data, executable in entries:
        path = src / name
        if data is None:
            path.mkdir()
        else:
            with path.open("xb") as stream:
                stream.write(data)
            if executable:
                path.chmod(0o700)
    return dict(argv=[sys.executable, "-I", "-c", CTEST_RUNNER, json.dumps(steps)], ctest=source, recipeEnv=env)


def ctest_report(folder, source):
    # The exit status and human-readable log alone are never test evidence.
    import xml.etree.ElementTree as ET
    require(not folder.is_symlink() and ctest_snapshot(folder / "src")[0] == source,
            "CTest build changed its input copy")
    fd = os.open(folder / "results.xml", os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as report:
        st = os.fstat(fd)
        require(stat.S_ISREG(st.st_mode) and st.st_nlink == 1, "Invalid CTest report")
        data = report.read(2 * MAX + 1)
    require(len(data) <= 2 * MAX and b"<!" not in data and b"\0" not in data, "Invalid or oversized CTest report")
    suite = ET.fromstring(data)
    cases = suite.findall("testcase")
    require(suite.tag == "testsuite" and len(cases) == int(suite.get("tests", "-1"))
            and not int(suite.get("errors", 0)), "Incomplete CTest report")
    passed = failed = skipped = disabled = 0
    for case in cases:
        status = case.get("status")
        require(case.get("name") and case.find("error") is None, "Invalid CTest case")
        if status == "fail" and case.find("failure") is not None:
            failed += 1
        elif status == "disabled":
            disabled += 1
        elif status == "notrun" and case.find("skipped") is not None:
            skipped += 1
        elif status == "run" and case.find("failure") is None and case.find("skipped") is None:
            passed += 1
        else:
            raise ValueError("Unknown CTest outcome")
    require([failed, skipped, disabled] == [int(suite.get(k, 0)) for k in ("failures", "skipped", "disabled")],
            "Inconsistent CTest report")
    return dict(total=len(cases), passed=passed, failed=failed, skipped=skipped + disabled)


def ctest_receipt(folder, ident):
    # List entries are independent. A missing or damaged receipt should never
    # select a neighboring run or cause its status to be reused.
    try:
        task = private(folder / ident, create=False)
        for name in ("meta", "progress", "failure"):
            path = task / name
            if os.path.lexists(path):
                st = path.lstat()
                require(stat.S_ISREG(st.st_mode) and st.st_nlink == 1 and st.st_size <= MAX,
                        "Invalid CTest record")
        meta = load(task / "meta")
        if (meta.get("id") != ident or meta.get("kind") != "task" or not isinstance(meta.get("ctest"), dict)
                or meta.get("container") or meta.get("containerId")):
            return None
        job = summary(task)
        if (all(job.get(k) == meta.get(k) for k in ("id", "kind", "ctest", "container", "containerId"))
                and re.fullmatch("[a-f0-9]{64}", job["ctest"].get("digest", ""))):
            return job
    except (ValueError, OSError, KeyError, TypeError, AttributeError, RecursionError):
        return None


def ctest_action(req):
    if req["op"] == "ctestPlan":
        return ctest_plan()[0]
    folder = private(STATE / "jobs", create=False)
    if req["op"] == "ctestStart":
        ident = key(req["jobId"])
        task = folder / ident
        if task.exists():
            prior = summary(private(task, create=False))
            require(prior.get("ctest", {}).get("digest") == req["digest"], "CTest task identity mismatch")
            return prior
        try:
            plan = ctest_plan()[0]
            require(plan["digest"] == req["digest"], "Project inputs changed. Review the CTest plan again.")
        except (ValueError, OSError) as error:
            # A refusal before jobs() is distinct from losing its reply.
            error.replan = True
            raise
        return jobs(dict(op="launch", jobId=ident, label="CTest", timeout=1800, command=CTEST_COMMAND), ctest=plan)

    # Only the Studio host constructs evidenceIds, from the local task index.
    # The primary receipt is read once, even when it also appears in history.
    ident = req.get("id")
    ids = req.get("evidenceIds", [])
    require(isinstance(ids, list) and len(ids) <= 5 and all(
        isinstance(i, str) and re.fullmatch("[a-f0-9]{32}", i) and i != ident for i in ids
    ) and len(set(ids)) == len(ids), "Invalid CTest history")
    job = None
    if ident is not None and "evidenceIds" in req:
        job = ctest_receipt(folder, key(ident))
    elif folder.exists():
        # Without an index preserve the original explicit-id or latest lookup.
        candidates = [folder / key(ident)] if ident is not None else folder.iterdir()
        latest = None
        for task in candidates:
            if task.is_symlink() or not (task / "meta").is_file() or (task / "meta").is_symlink():
                continue
            meta = load(task / "meta")
            if meta.get("ctest") and meta.get("id") == task.name and (latest is None or meta["created"] > latest["created"]):
                latest = meta
        if latest:
            ident = key(latest["id"])
            job = ctest_receipt(folder, ident) if "evidenceIds" in req else summary(folder / ident)
    others = [ctest_receipt(folder, i) for i in ids]
    terminal = ("succeeded", "failed", "cancelled", "timed-out")
    checked = None
    # Polling a live run must not rescan the checkout for older results.
    active = job and job.get("status") in ("starting", "running", "stopping")
    if not active and any(item and item.get("status") in terminal for item in [job, *others]):
        try:
            checked = ctest_plan()[0]["digest"]
        except (ValueError, OSError, RuntimeError):
            pass  # Still show the old result when inputs are no longer readable.
    result = dict(job=job)
    if job:
        reviewed = job["ctest"]["digest"]
        current = checked == reviewed if checked and job.get("status") in terminal else None
        result.update(digest=reviewed, current=current, tests=job.get("tests"))
    if "evidenceIds" in req:
        keys = ("id", "kind", "container", "containerId", "status", "exitCode", "exitConfirmed", "tests")
        result.update(checkedDigest=checked, receipts=[
            dict(digest=item["ctest"]["digest"], **{k: item.get(k) for k in keys}) if item else None
            for item in others
        ])
    return result
