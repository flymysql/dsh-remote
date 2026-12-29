def branch(value):
    require(isinstance(value, str) and re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_/.-]{0,180}", value), "Invalid branch")
    git("check-ref-format", "--branch", value)
    return value


def git_action(req):
    op = req["op"]
    require(Path(git("rev-parse", "--show-toplevel").strip()).resolve() == ROOT, "Open the repository root")
    name = req.get("path")
    if name:
        rel(name)
    if op == "refs":
        return dict(branches=git("branch", "--format=%(refname:short)").splitlines(),
                    current=git("branch", "--show-current").strip(),
                    conflicts=git("diff", "--name-only", "--diff-filter=U").splitlines(),
                    stashes=git("stash", "list", "-n", "30").splitlines())
    if op in ("stage", "unstage", "hunks", "stageHunk", "ours", "theirs", "blame", "fileHistory", "conflict"):
        require(name, "Select a file first")
    if op in ("hunks", "stageHunk"):
        diff = git("diff", "--no-ext-diff", "--no-textconv", "--", name)
        pieces = re.split(r"(?m)(?=^@@ -)", diff)
        revision = digest(diff.encode())
        if op == "hunks":
            return dict(revision=revision, hunks=pieces[1:])
        index = int(req["index"])
        require(req.get("revision") == revision and 0 <= index < len(pieces) - 1, "Reload the diff")
        return dict(output=git("apply", "--cached", "--", data=(pieces[0] + pieces[index + 1]).encode()))
    if op == "conflict":
        stages = {}
        for stage in (1, 2, 3):
            try:
                stages[str(stage)] = git("show", ":" + str(stage) + ":" + name)
            except ValueError:
                stages[str(stage)] = None
        return dict(stages=stages)
    if op in ("cherryPick", "revert", "showCommit"):
        oid = req["ref"]
        require(re.fullmatch("[0-9a-f]{7,64}", oid), "Use a commit hash")
        return dict(output=git({"cherryPick": "cherry-pick", "revert": "revert", "showCommit": "show"}[op],
                               *(["--no-edit"] if op == "revert" else []), oid))
    if op in ("stashApply", "stashPop"):
        number = int(req["index"])
        require(0 <= number <= 99, "Invalid stash")
        return dict(output=git("stash", "apply" if op == "stashApply" else "pop", "stash@{%d}" % number))
    if op == "commit":
        require(req["message"].strip(), "Commit message required")
        require(req.get("revision") == staged()["revision"], "Staged content changed, review it again")
        return dict(output=git("commit", "-m", req["message"]))
    if op == "staged":
        return staged()
    if op == "push":
        current = git("branch", "--show-current").strip()
        require(current and current == req["ref"], "Confirm the current branch")
        return dict(output=git("push", "origin", "HEAD:refs/heads/" + branch(current)))
    if op in ("pr", "mr"):
        cli = "gh" if op == "pr" else "glab"
        require(req["message"].strip(), "Title required")
        return dict(output=run([cli, op, "create", "--draft", "--title", req["message"], "--description" if op == "mr" else "--body",
                                req.get("description", ""), "--target-branch" if op == "mr" else "--base", branch(req["ref"])]).decode())
    if op in ("switch", "newBranch", "deleteBranch", "compare", "merge"):
        ref = branch(req["ref"])
        args = {"switch": ["switch"], "newBranch": ["switch", "-c"], "deleteBranch": ["branch", "-d"],
                "compare": ["diff", "--no-ext-diff", "--no-textconv", "HEAD"], "merge": ["merge", "--no-edit"]}[op]
        return dict(output=git(*args, ref))
    args = {
        "stage": ["add", "--", name], "unstage": ["restore", "--staged", "--", name],
        "ours": ["checkout", "--ours", "--", name], "theirs": ["checkout", "--theirs", "--", name],
        "blame": ["blame", "--", name], "fileHistory": ["log", "--oneline", "-60", "--", name],
        "stash": ["stash", "push", "-u", "-m", req.get("message") or "dsh-remote"],
        "mergeContinue": ["commit", "--no-edit"], "cherryContinue": ["cherry-pick", "--continue"],
        "revertContinue": ["revert", "--continue"],
    }
    return dict(output=git(*args[op]))


def staged():
    data = git("diff", "--cached", "--no-ext-diff", "--no-textconv")
    names = git("diff", "--cached", "--name-only").splitlines()
    return dict(output=data, revision=git("write-tree").strip(),
                message="Update " + ", ".join(names[:3]) + (" and %d more" % (len(names)-3) if len(names)>3 else ""))


def worktree(req):
    require(Path(git("rev-parse", "--show-toplevel").strip()).resolve() == ROOT, "Open the repository root")
    folder = private(STATE / "worktrees")
    common = Path(git("rev-parse", "--git-common-dir").strip()).resolve()

    def check_tree(d, ref):
        # A checkout copied from another repo can have the same branch name.
        location = git("-C", str(d), "rev-parse", "--git-common-dir").strip()
        require((d / location).resolve() == common, "Worktree repository changed")
        require(git("-C", str(d), "branch", "--show-current").strip() == ref, "Worktree changed")

    if req["op"] == "trees":
        rows = []
        for d in folder.iterdir():
            # Ignore unmanaged names. Never send an invalid ref back as a target.
            try:
                if d.is_symlink() or not d.is_dir():
                    continue
                ref = "dsh/" + key(d.name)
            except (ValueError, OSError):
                continue
            row = dict(path=str(d), name=d.name, ref=ref)
            try:
                check_tree(d, ref)
                changes = git("-C", str(d), "status", "--short")
                commits = git("log", "--oneline", "-20", "HEAD.." + ref)
                row.update(changes=changes, commits=commits)
            except (ValueError, OSError, RuntimeError, subprocess.TimeoutExpired):
                row["changed"] = True
            rows.append(row)
        result = dict(trees=rows)
        if req.get("identifyPeer"):
            import pwd
            connection = os.environ.get("SSH_CONNECTION", "").split()
            if len(connection) == 4:
                result["peer"] = dict(account=pwd.getpwuid(os.geteuid()).pw_name,
                                      host=os.uname().nodename, server=" ".join(connection[2:]))
        return result
    name = key(req["name"])
    dest = folder / name
    ref = "dsh/" + name
    require(not dest.is_symlink(), "Invalid checkout")
    if req["op"] == "treeCreate":
        require(not dest.exists(), "Worktree already exists")
        git("worktree", "add", "-b", ref, str(dest), "HEAD")
    else:
        require(dest.is_dir(), "Worktree changed")
        check_tree(dest, ref)
        if req["op"] == "treeOpen":
            git("-C", str(dest), "status", "--short")
            info = dest.stat()
            return dict(path=str(dest), ref=ref, checkout=digest(
                f"{info.st_dev}:{info.st_ino}:{git('-C', str(dest), 'rev-parse', 'HEAD').strip()}".encode()))
        if req["op"] == "treeRemove":
            require(not git("-C", str(dest), "status", "--porcelain", "--ignored"), "Worktree has local files")
            git("merge-base", "--is-ancestor", ref, "HEAD")
            git("worktree", "remove", str(dest))
            git("branch", "-d", ref)
    return dict(path=str(dest), ref=ref)
