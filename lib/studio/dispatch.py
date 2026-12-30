def dispatch(req):
    op = req["op"]
    if op in ("ctestPlan", "ctestStart", "ctestReview"):
        return ctest_action(req)
    if op == "resources":
        return counters()
    if op == "watch":
        return watch(req)
    if op in ("checkpoint", "history", "delta", "undo"):
        import fcntl
        with (STATE / "history.lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX)
            return history(req)
    if op in ("trees", "treeCreate", "treeOpen", "treeRemove"):
        return worktree(req)
    if op in ("containers", "jobs", "launch", "cancel", "log", "forget"):
        return jobs(req)
    if op in ("runtimeInspect", "dockerInspect"):
        return runtime_action(req)
    if op in ("services", "ports", "serviceStart", "serviceStop", "serviceRestart"):
        return services_action(req)
    if op == "language":
        return language(req)
    if op == "debug":
        executable = rel(req["program"])
        target = rel(req["path"])
        require(executable.is_file() and target.is_file(), "File does not exist")
        require(re.fullmatch(r"[\w./-]+", req["path"]), "Use a simple source file path")
        line = int(req["line"])
        steps = int(req.get("steps") or 0)
        require(line > 0 and 0 <= steps <= 20, "Invalid breakpoint or step count")
        if shutil.which("lldb"):
            commands = ["breakpoint set -f " + target.name + " -l " + str(line), "run"] + ["next"] * steps
            commands += ["bt", "frame variable"]
            argv = ["lldb", "-b", "-x"] + [v for cmd in commands for v in ("-o", cmd)]
        else:
            commands = ["break " + req["path"] + ":" + str(line), "run"] + ["next"] * steps
            commands += ["bt", "info locals", "info args"]
            argv = ["gdb", "-nx", "-batch"] + [v for cmd in commands for v in ("-ex", cmd)]
        return dict(output=run(argv + ["--", str(executable)]).decode(errors="replace"))
    return git_action(req)


try:
    STATE = None
    if REQUEST["op"] not in ("resources", "watch", "language", "debug", "containers", "runtimeInspect", "dockerInspect", "ports"):
        STATE = state_for(REQUEST["scope"], create=REQUEST["op"] not in ("ctestPlan", "ctestReview"))
    result = dispatch(REQUEST)
    print(json.dumps(dict(ok=True, **result)))
except Exception as error:
    print(json.dumps(dict(ok=False, error=str(error)[:4000] or type(error).__name__,
                          replan=getattr(error, "replan", False))))
