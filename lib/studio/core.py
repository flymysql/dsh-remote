"""Short-lived POSIX workspace worker. Sent over SSH stdin, never imported from the checkout."""
import base64
import difflib
import hashlib
import json
import os
import pathlib
import re
import shutil
import signal
import stat
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path

ROOT = Path.cwd().resolve()
os.umask(0o077)
os.environ.update(GIT_TERMINAL_PROMPT="0", GIT_LITERAL_PATHSPECS="1", GIT_OPTIONAL_LOCKS="0", GIT_EDITOR=":")
MAX = 1024 * 1024


def require(ok, message):
    if not ok:
        raise ValueError(message)


def key(value):
    require(isinstance(value, str) and re.fullmatch(r"[a-zA-Z0-9][\w.-]{0,95}", value, re.ASCII), "Invalid identifier")
    return value


def rel(name):
    require(isinstance(name, str) and name and len(name) < 2048 and not re.search(r"[\x00-\x1f\\]", name), "Invalid path")
    target = ROOT
    for part in name.split("/"):
        require(part not in ("", ".", "..") and part.lower() != ".git", "Outside workspace or reserved path")
        target /= part
        require(not target.is_symlink(), "Symbolic links are not supported here")
    return target


def private(folder, create=True):
    if create:
        folder.mkdir(mode=0o700, exist_ok=True)
    elif not os.path.lexists(folder):
        return folder
    s = folder.lstat()
    require(stat.S_ISDIR(s.st_mode) and s.st_uid == os.getuid() and not s.st_mode & 0o077, "Unsafe state directory")
    return folder


def digest(data):
    return hashlib.sha256(data).hexdigest()


def put(file, data, mode=0o600, check=None):
    with tempfile.NamedTemporaryFile(dir=file.parent, delete=False) as tmp:
        tmp.write(data)
    try:
        os.chmod(tmp.name, mode)
        if check:
            check()
        os.replace(tmp.name, file)
    finally:
        if os.path.exists(tmp.name):
            os.unlink(tmp.name)


def save(file, obj):
    put(file, json.dumps(obj).encode())


def load(file):
    return json.loads(file.read_bytes())


def run(argv, data=None, timeout=16, limit=262144):
    with tempfile.TemporaryFile() as out:
        proc = subprocess.run(argv, input=data or b"", stdout=out, stderr=subprocess.PIPE, timeout=timeout)
        require(proc.returncode == 0, (proc.stderr.decode(errors="replace") or "Command failed")[-3000:])
        out.seek(0)
        value = out.read(limit + 1)
        require(len(value) <= limit, "Result too large, narrow the selection")
        return value


def git(*args, data=None):
    return run(["git", "-c", "color.ui=false", "--no-pager", *args], data).decode("utf8", "replace")


def state_for(scope, create=True):
    root = private(Path.home() / ".dsh-remote-studio", create)
    if root == ROOT or root in ROOT.parents:
        parts = ROOT.relative_to(root).parts
        require(len(parts) >= 3 and parts[1] == "worktrees", "State directory is not a workspace")
    return private(root / digest((str(ROOT) + "\0" + key(scope)).encode()), create)
