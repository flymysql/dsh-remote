# Opt-in, bounded checkpoints. No checkout, reset, stash, or changes to Git's index.
def read_version(path):
    try:
        st = path.lstat()
    except FileNotFoundError:
        return None, None
    require(stat.S_ISREG(st.st_mode) and st.st_size <= MAX, "Not a small regular file")
    with os.fdopen(os.open(path, os.O_NOFOLLOW | os.O_RDONLY | os.O_NONBLOCK), "rb") as f:
        data = f.read(MAX + 1)
        require(len(data) <= MAX, "File grew while reading")
    return [digest(data), st.st_mode & 0o777], data


def inventory():
    listing = run(["git", "ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", "."], limit=4 * MAX)
    names = sorted(set(os.fsdecode(n) for n in listing.split(b"\0") if n))
    require(len(names) <= 30000, "Checkpoint limit is 30000 files")
    return names


def checkpoint(label):
    objects = private(STATE / "objects")
    in_worktree = STATE.parent in ROOT.parents
    files = {}
    total = 0
    skipped = []
    for name in inventory():
        try:
            target = rel(name)
            require(
                target != STATE and STATE not in target.parents
                and (in_worktree or (target != STATE.parent and STATE.parent not in target.parents)),
                "Private state",
            )
            version, data = read_version(target)
        except (OSError, ValueError):
            skipped.append(name)
            continue
        if version is None:
            continue
        total += len(data)
        require(total <= 128 * MAX, "Checkpoint exceeds 128 MiB")
        file = objects / version[0]
        if not file.exists():
            put(file, data)
        files[name] = version
    record = dict(id=uuid.uuid4().hex, time=time.time(), label=str(label)[:100], files=files, skipped=skipped)
    save(STATE / (record["id"] + ".snap"), record)
    recent = snapshots()
    for item in recent[24:]:
        (STATE / (item["id"] + ".snap")).unlink()
    live = {v[0] for item in recent[:24] for v in item["files"].values()}
    for obj in objects.iterdir():
        if obj.name not in live and obj.stat().st_mtime < time.time() - 60:
            obj.unlink()
    return describe(record)


def snapshots():
    return sorted((load(file) for file in STATE.glob("*.snap")), key=lambda r: r["time"], reverse=True)


def describe(record):
    return dict(id=record["id"], time=record["time"], label=record["label"],
                files=len(record["files"]), skipped=len(record["skipped"]))


def blob(version):
    if version is None:
        return b""
    data = (STATE / "objects" / key(version[0])).read_bytes()
    require(digest(data) == version[0], "Corrupt checkpoint")
    return data


def change_groups(left, right):
    # The two sides are the saved snapshots, never a live file being edited.
    src, dst = left.decode().splitlines(True), right.decode().splitlines(True)
    return src, dst, list(difflib.SequenceMatcher(None, src, dst).get_grouped_opcodes(3))


def history(req):
    op = req["op"]
    if op == "checkpoint":
        return checkpoint(req.get("label", "Manual"))
    if op == "history":
        return {"snapshots": list(map(describe, snapshots()))}
    a, b = [load(STATE / (key(req[name]) + ".snap")) for name in ("before", "after")]
    before, after = a["files"], b["files"]
    skipped = set(a["skipped"] + b["skipped"])
    paths = sorted(name for name in (before.keys() | after.keys()) - skipped if before.get(name) != after.get(name))
    selected = req.get("paths")
    if selected is not None:
        require(isinstance(selected, list) and selected and set(selected) <= set(paths), "Selection is stale")
        paths = sorted(set(selected))
    require(len(paths) <= 500, "Select fewer than 500 changed files")
    changes, plan = [], []
    budget = 180000
    for name in paths:
        old, new = before.get(name), after.get(name)
        left, right = blob(old), blob(new)
        kind = "A" if not old else "D" if not new else "M"
        if op == "undo":
            require(req.get("skipAcknowledged") or not skipped, "Skipped files require explicit review")
            target = rel(name)
            require(target.parent.is_dir() and read_version(target)[0] == new, "Changed since checkpoint: " + name)
            if "hunk" in req:
                require(len(paths) == 1 and old and new, "Select a changed text file")
                src, dst, groups = change_groups(left, right)
                i = int(req["hunk"])
                require(0 <= i < len(groups), "Invalid hunk")
                begin, end = groups[i][0], groups[i][-1]
                dst[begin[3]:end[4]] = src[begin[1]:end[2]]
                left = "".join(dst).encode()
                old = [digest(left), new[1]]
            plan.append((target, old, new, left))
            continue
        lines = None
        try:
            if b"\0" not in left + right and len(left) + len(right) <= 256 * 1024:
                src = left.decode().splitlines(True)
                dst = right.decode().splitlines(True)
                lines = list(difflib.unified_diff(src, dst, "a/" + name if old else "/dev/null",
                                                  "b/" + name if new else "/dev/null"))
        except UnicodeError:
            pass
        change = dict(path=name, kind=kind, modeChanged=bool(old and new and old[1] != new[1]))
        if lines is not None:
            change.update(added=sum(s.startswith("+") for s in lines[2:]),
                          removed=sum(s.startswith("-") for s in lines[2:]))
            patch = "".join(s if s.endswith("\n") else s + "\n\\ No newline at end of file\n" for s in lines)
            if len(patch.encode()) <= budget:
                change["patch"] = patch
                if old and new and patch:
                    change["hunks"] = len(re.findall(r"(?m)^@@ -", patch))
                budget -= len(patch.encode())
        changes.append(change)
    restored = []
    for target, old, new, left in plan:
        def check():
            require(read_version(rel(str(target.relative_to(ROOT))))[0] == new, "Revision conflict")
        try:
            if old is None:
                check()
                target.unlink()
            else:
                put(target, left, old[1], check)
            restored.append(str(target.relative_to(ROOT)))
        except (OSError, ValueError) as error:
            raise ValueError("Stopped after restoring %s: %s" % (restored, error))
    return dict(changes=changes, skipped=len(skipped), restored=restored)


def watch(req):
    result = {}
    names = req["paths"]
    require(isinstance(names, list) and len(names) <= 32, "Watch up to 32 paths")
    for name in names:
        target = ROOT if name == "." else rel(name)
        if target.is_dir():
            result[name] = str(target.stat().st_mtime_ns)
        else:
            result[name] = read_version(target)[0]
    return dict(revisions=result)
