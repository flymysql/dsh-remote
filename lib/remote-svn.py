"""Run with python3 -I -B on the SSH host. No checkout, URL or user config."""
import hashlib
import json
import locale
import os
import stat
import subprocess
import sys
import tempfile
import xml.etree.ElementTree as ET

if hasattr(sys.stdout, 'reconfigure'):
    sys.stdout.reconfigure(encoding='utf-8')


def svn_env():
    # Don't inherit an unsupported locale from the SSH client.
    env = {k: v for k, v in os.environ.items() if not k.startswith('LC_')}
    env.update(LANG='C', LC_MESSAGES='C', LANGUAGE='C')
    for candidate in ('C.UTF-8', 'C.utf8', 'en_US.UTF-8', 'UTF-8'):
        try:
            locale.setlocale(locale.LC_CTYPE, candidate)
            env['LC_CTYPE'] = candidate
            return env
        except locale.Error:
            continue
    env['LC_ALL'] = 'C'
    return env


ENV = svn_env()

LIMIT = 96 * 1024
CODES = {'added': 'A', 'modified': 'M', 'deleted': 'D', 'replaced': 'R',
         'missing': '!', 'conflicted': 'C', 'unversioned': '?', 'obstructed': '~',
         'incomplete': '!'}


def finish(**data):
    print(json.dumps(data, ensure_ascii=False))
    sys.exit(0)


def unavailable(reason):
    finish(available=False, reason=reason)


def svn(*args, limit=2 * 1024 * 1024):
    cmd = ['svn', '--non-interactive', '--no-auth-cache', '--config-dir', config, *args]
    with tempfile.TemporaryFile() as err:
        with subprocess.Popen(cmd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                              stderr=err, env=ENV) as proc:
            data = proc.stdout.read(limit + 1)
            if len(data) > limit:
                proc.kill()
                unavailable('too-large')
            if proc.wait():
                err.seek(0)
                diag = err.read(65536) + data
                if b'E155007' in diag or b'W155007' in diag:
                    unavailable('not-working-copy')
                if b'E000013' in diag or b'Permission denied' in diag:
                    unavailable('permission')
                unavailable('svn-error')
            return data


def changes():
    # Query the bound directory, never an arbitrary target supplied by the UI.
    xml = svn('status', '--ignore-externals', '--xml', '--', '.')
    status = ET.fromstring(xml)
    if status.find('target') is None:
        unavailable('svn-error')
    for entry in status.iter('entry'):
        name = entry.get('path', '')
        wc = entry.find('wc-status')
        if wc is None or not wc.get('item'):
            unavailable('svn-error')
        item = wc.get('item')
        props = wc.get('props')
        conflict = 'conflicted' in (item, props) or wc.get('tree-conflicted') == 'true'
        code = 'C' if conflict else CODES.get(item, 'M' if props == 'modified' else '')
        if not code or item == 'external' or wc.get('file-external') == 'true':
            continue
        yield dict(path=name, item=item, worktreeStatus=code, indexStatus=' ',
                   conflict=conflict, deleted=item in ('deleted', 'missing'),
                   untracked=item == 'unversioned')


def missing_patch(meta):
    # svn diff can exit 0 with no output for a versioned file removed
    # outside SVN. Read only its local BASE. A trailing @ escapes peg syntax.
    target = './' + path + '@'
    entry = ET.fromstring(svn('info', '--xml', '--', target)).find('entry')
    if entry is None or entry.get('kind') not in ('dir', 'file'):
        unavailable('svn-error')
    if entry.get('kind') == 'dir':
        finish(**meta, reason='directory')
    props = ET.fromstring(svn('proplist', '--xml', '-v', '-r', 'BASE', '--', target))
    for prop in props.iter('property'):
        if prop.get('name') == 'svn:special':
            finish(**meta, reason='symlink')
        if prop.get('name') == 'svn:mime-type' and not (prop.text or '').startswith('text/'):
            finish(**meta, reason='binary')
    data = svn('cat', '-r', 'BASE', '--', target, limit=LIMIT)
    if os.path.lexists(path):
        unavailable('changed')
    if b'\0' in data:
        finish(**meta, reason='binary')
    if not data:
        finish(**meta, patch='', empty=True)
    lines = data.decode('utf-8').splitlines()
    patch = '--- ' + path + ' (BASE)\n+++ /dev/null\n@@ -1,%d +0,0 @@\n' % len(lines)
    patch += ''.join('-' + line + '\n' for line in lines)
    if not data.endswith(b'\n'):
        patch += '\\ No newline at end of file\n'
    if len(patch.encode('utf-8')) > LIMIT:
        finish(**meta, reason='too-large')
    finish(**meta, patch=patch)


def inspect():
    os.chdir(workspace)
    info = ET.fromstring(svn('info', '--xml', '--depth', 'empty', '--', '.')).find('entry')
    if info is None:
        unavailable('svn-error')
    # No credential-bearing repository URL crosses the SSH boundary.
    identity = [os.getcwd(), info.findtext('repository/uuid'), info.findtext('relative-url'),
                os.stat('.').st_dev, os.stat('.').st_ino]
    wc = hashlib.sha256(json.dumps(identity).encode()).hexdigest()
    meta = dict(available=True, wc=wc, revision=info.get('revision'))
    if action == 'info':
        finish(**meta)
    files = []
    truncated = False
    for record in changes():
        name = record['path']
        if name != '.' and (any(ord(c) < 32 or c in '\x7f\\' for c in name) or
                            any(p in ('', '.', '..', '.svn') for p in name.split('/'))):
            truncated = True
            continue
        if len(files) >= 500:
            truncated = True
            break
        files.append(record)
    if action == 'status':
        finish(**meta, files=files, truncated=truncated)
    if wc != expected:
        unavailable('changed')
    file = next((f for f in files if f['path'] == path), None)
    if not file:
        unavailable('changed')
    if path == '.':
        finish(**meta, reason='directory')
    current = '.'
    for part in path.split('/'):
        current = os.path.join(current, part)
        try:
            mode = os.lstat(current).st_mode
        except FileNotFoundError:
            if file['item'] == 'missing':
                missing_patch(meta)
            if file['item'] == 'deleted':
                break
            finish(**meta, reason='missing')
        if stat.S_ISLNK(mode):
            finish(**meta, reason='symlink')
        if stat.S_ISDIR(mode):
            if current == './' + path or os.path.lexists(current + '/.svn'):
                finish(**meta, reason='directory')
        elif not stat.S_ISREG(mode) or current != './' + path:
            finish(**meta, reason='special')
        elif os.lstat(current).st_size > LIMIT:
            finish(**meta, reason='too-large')
    if file['item'] == 'missing':
        unavailable('changed')
    if file['untracked']:
        with open(path, 'rb', opener=lambda p, flags: os.open(p, flags | os.O_NOFOLLOW | os.O_NONBLOCK)) as src:
            data = src.read(LIMIT + 1)
        if len(data) > LIMIT:
            finish(**meta, reason='too-large')
        if b'\0' in data:
            finish(**meta, reason='binary')
        lines = data.decode('utf-8').splitlines()
        patch = '--- /dev/null\n+++ ' + path + '\n@@ -0,0 +1,%d @@\n' % len(lines)
        patch += ''.join('+' + line + '\n' for line in lines)
        finish(**meta, patch=patch if lines else '', empty=not lines)
    # With --old . the remaining arguments are literal local paths. Do
    # not append an extra @ as one would for an SVN peg-revision target.
    data = svn('diff', '--internal-diff', '--depth', 'empty', '--old', '.', '--', './' + path, limit=LIMIT)
    if b'\0' in data or b'Cannot display: file marked as a binary type' in data:
        finish(**meta, reason='binary')
    finish(**meta, patch=data.decode('utf-8'))


workspace, action, path, expected = sys.argv[1:]
try:
    with tempfile.TemporaryDirectory() as config:
        inspect()
except PermissionError:
    unavailable('permission')
except (FileNotFoundError, NotADirectoryError):
    unavailable('missing')
except UnicodeDecodeError:
    unavailable('binary')
except (OSError, ET.ParseError):
    unavailable('svn-error')
