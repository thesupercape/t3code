#!/usr/bin/env python3
"""Boot a packaged desktop or headless backend on copied real state before stopping the live app."""

import argparse
from contextlib import closing
import ctypes
import errno
import hashlib
import json
import os
from pathlib import Path
import plistlib
import shutil
import socket
import sqlite3
import subprocess
import sys
import time
import urllib.request


def desktop_environment(environ):
    env = dict(environ)
    for key in list(env):
        if key.startswith(('T3CODE_BOOTSTRAP_', 'VITE_')) or key in (
            'ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS', 'T3CODE_DESKTOP_BOOTSTRAP_FD', 'T3CODE_PARENT_PID',
        ):
            del env[key]
    return env


RESERVE_BYTES = 20 * 1024**3
HARD_MIN_RESERVE_BYTES = 10 * 1024**3
COPY_HEADROOM = 64 * 1024**2
APFS_SANITIZE_HEADROOM = 128 * 1024**2
APFS_CLONE_THRESHOLD_BYTES = 64 * 1024**2
LARGE_DB_VERIFY_THRESHOLD = 512 * 1024**2
DEFAULT_CACHE_TTL_SECONDS = 86400
_CLONEFILE = None


def effective_reserve_bytes():
    override = os.environ.get('T3CODE_SPACE_FLOOR_GIB', '').strip()
    if override:
        return max(HARD_MIN_RESERVE_BYTES, int(override) * 1024**3)
    return RESERVE_BYTES


def _clonefile(src, dst):
    global _CLONEFILE
    if _CLONEFILE is None:
        lib = ctypes.CDLL('/usr/lib/libSystem.B.dylib', use_errno=True)
        fn = lib.clonefile
        fn.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_int]
        fn.restype = ctypes.c_int
        _CLONEFILE = fn
    if _CLONEFILE(os.fsencode(src), os.fsencode(dst), 0) != 0:
        err = ctypes.get_errno()
        raise OSError(err, os.strerror(err))


def snapshot_allocation(database):
    with sqlite3.connect(database.as_uri() + '?mode=ro', uri=True) as live:
        page_size = live.execute('PRAGMA page_size').fetchone()[0]
        pages = live.execute('PRAGMA page_count').fetchone()[0]
        free_pages = live.execute('PRAGMA freelist_count').fetchone()[0]
    return 2 * (pages - free_pages) * page_size + COPY_HEADROOM


def _db_stats(database):
    with sqlite3.connect(database.as_uri() + '?mode=ro', uri=True) as live:
        page_size = live.execute('PRAGMA page_size').fetchone()[0]
        pages = live.execute('PRAGMA page_count').fetchone()[0]
        free_pages = live.execute('PRAGMA freelist_count').fetchone()[0]
    used_bytes = max(0, pages - free_pages) * page_size
    return page_size, pages, free_pages, used_bytes


def _apfs_clone_database(source_db, target_db):
    source_wal = Path(str(source_db) + '-wal')
    target_wal = Path(str(target_db) + '-wal')
    last_error = None
    for _ in range(5):
        for path in (target_db, target_wal, Path(str(target_db) + '-shm')):
            if path.exists():
                path.unlink()
        # Hold a read-only snapshot on the live DB so SQLite cannot checkpoint over
        # main-file pages during the sub-millisecond clonefile() window. Never writes.
        with closing(sqlite3.connect(source_db.as_uri() + '?mode=ro', uri=True)) as live:
            live.execute('PRAGMA query_only=ON')
            live.execute('BEGIN')
            live.execute("SELECT 1 FROM sqlite_master LIMIT 1").fetchone()
            st_before = source_db.stat()
            _clonefile(source_db, target_db)
            if source_wal.exists() and source_wal.stat().st_size > 0:
                _clonefile(source_wal, target_wal)
            st_after = source_db.stat()
            if (st_before.st_ino, st_before.st_size, st_before.st_mtime_ns) == (
                st_after.st_ino, st_after.st_size, st_after.st_mtime_ns
            ):
                return
            last_error = RuntimeError('live database file changed during APFS clone')
        time.sleep(0.1)
    raise last_error or RuntimeError('APFS clone could not capture a stable database file')


def _verify_copied_database(copied, target):
    size = target.stat().st_size
    if size <= LARGE_DB_VERIFY_THRESHOLD:
        if copied.execute('PRAGMA integrity_check').fetchone()[0] != 'ok':
            raise RuntimeError('copied-state snapshot integrity check failed')
        return
    page_size = copied.execute('PRAGMA page_size').fetchone()[0]
    page_count = copied.execute('PRAGMA page_count').fetchone()[0]
    if page_size <= 0 or page_count <= 0 or page_size * page_count != size:
        raise RuntimeError(f'copied-state snapshot size mismatch: {page_size}*{page_count} != {size}')
    if not copied.execute("SELECT 1 FROM sqlite_master LIMIT 1").fetchone():
        raise RuntimeError('copied-state snapshot schema is empty')


def snapshot(home, destination, *, method='auto'):
    userdata = destination / 'userdata'
    userdata.mkdir(parents=True, mode=0o700)
    source = home / 'userdata'
    name = 'statev2.sqlite' if (source / 'statev2.sqlite').exists() else 'state.sqlite'
    source_db = source / name
    source_wal = Path(str(source_db) + '-wal')
    target = userdata / name
    reserve = effective_reserve_bytes()
    free = shutil.disk_usage(destination.parent).free

    page_size, pages, free_pages, used_bytes = _db_stats(source_db)
    file_size = source_db.stat().st_size
    wal_size = source_wal.stat().st_size if source_wal.exists() else 0
    is_small_sparse = used_bytes < LARGE_DB_VERIFY_THRESHOLD and pages > 0 and free_pages > pages * 0.5
    vacuum_alloc = 2 * used_bytes + COPY_HEADROOM
    apfs_alloc = wal_size * 2 + APFS_SANITIZE_HEADROOM

    prefer_apfs = False
    if sys.platform == 'darwin' and method in ('auto', 'apfs'):
        if method == 'apfs':
            prefer_apfs = True
        elif not is_small_sparse and (
            file_size >= APFS_CLONE_THRESHOLD_BYTES or (free - vacuum_alloc < reserve)
        ):
            prefer_apfs = True

    used_method = 'vacuum'
    if prefer_apfs:
        if free - apfs_alloc < reserve:
            raise RuntimeError(f'copied-state preflight would cross the {reserve // 1024**3} GiB reserve')
        try:
            _apfs_clone_database(source_db, target)
            used_method = 'apfs-clone'
        except OSError as error:
            if method == 'apfs' or error.errno not in (errno.ENOTSUP, errno.EXDEV, errno.EINVAL):
                raise
            prefer_apfs = False

    if not prefer_apfs:
        if free - vacuum_alloc < reserve:
            raise RuntimeError(f'copied-state preflight would cross the {reserve // 1024**3} GiB reserve')
        with sqlite3.connect(source_db.as_uri() + '?mode=ro', uri=True) as live:
            reserve_lost = False

            def check_reserve():
                nonlocal reserve_lost
                reserve_lost = shutil.disk_usage(destination.parent).free < reserve + COPY_HEADROOM
                return int(reserve_lost)

            used_pages = max(1, pages - free_pages)
            progress_steps = 1 if used_pages <= 500 else min(10_000, max(100, used_pages // 100))
            live.set_progress_handler(check_reserve, progress_steps)
            try:
                live.execute('VACUUM INTO ?', (str(target),))
            except sqlite3.OperationalError:
                if reserve_lost:
                    raise RuntimeError(f'copied-state preflight would cross the {reserve // 1024**3} GiB reserve') from None
                raise

    copied = sqlite3.connect(target)
    ro_guard = None
    try:
        if used_method == 'apfs-clone':
            # Ephemeral preflight copy: avoid fsync and a ~55s close-time WAL merge
            # into the 18 GB clone; the copy is deleted as soon as preflight exits.
            copied.execute('PRAGMA synchronous=OFF')
            copied.execute('PRAGMA wal_autocheckpoint=0')
        _verify_copied_database(copied, target)
        tables = {row[0] for row in copied.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        # Keep the full database and migration history, but never replay copied work.
        with copied:
            threads = 'orchestration_v2_projection_threads'
            if threads in tables:
                copied.execute(f"UPDATE {threads} SET deleted_at='2000-01-01T00:00:00Z'")
            # Startup cleanup deletes a deleted thread's checkpoint refs in its real repository,
            # so the copy must not name any real folder.
            detached = str(destination / 'detached-workspaces')
            if threads in tables:
                copied.execute(f"UPDATE {threads} SET payload_json=json_set(payload_json, '$.worktreePath', NULL) "
                               "WHERE json_valid(payload_json) AND json_extract(payload_json, '$.worktreePath') IS NOT NULL")
            scopes = 'orchestration_v2_projection_checkpoint_scopes'
            if scopes in tables:
                copied.execute(f"UPDATE {scopes} SET payload_json=json_set(payload_json, '$.cwd', ?) "
                               "WHERE json_valid(payload_json) AND json_extract(payload_json, '$.cwd') IS NOT NULL", (detached,))
            if 'projection_projects' in tables:
                copied.execute("UPDATE projection_projects SET workspace_root=? || '/' || project_id", (detached,))
            if 'projection_threads' in tables:
                copied.execute('UPDATE projection_threads SET worktree_path=NULL')
            for table in ('scheduled_tasks', 'orchestration_v2_effect_outbox',
                          'orchestration_v2_thread_launch_workflows', 'provider_session_runtime',
                          'auth_sessions', 'auth_pairing_links', 'peer_environment_links'):
                if table in tables:
                    copied.execute('DELETE FROM ' + table)
        if used_method == 'apfs-clone' and Path(str(target) + '-wal').exists():
            # Hold a transient read-only lock while closing the RW handle so SQLite
            # skips an unnecessary close-time WAL checkpoint on this throwaway copy.
            ro_guard = sqlite3.connect(target.as_uri() + '?mode=ro', uri=True)
            ro_guard.execute('BEGIN')
            ro_guard.execute('SELECT 1 FROM sqlite_master LIMIT 1').fetchone()
    finally:
        copied.close()
        if ro_guard is not None:
            ro_guard.close()
    for config_name in ('environment-id', 'settings.json', 'client-settings.json'):
        if (source / config_name).is_file():
            shutil.copy2(source / config_name, userdata / config_name)
    # Neither the live connection catalog nor browser sessions or secrets are copied.
    snapshot.last_method = used_method
    return target.stat().st_size


snapshot.last_method = 'vacuum'


def processes():
    rows = {}
    for line in subprocess.check_output(['/bin/ps', '-ww', '-axo', 'pid=,ppid=,command='], text=True).splitlines():
        parts = line.strip().split(None, 2)
        if len(parts) == 3:
            rows[int(parts[0])] = (int(parts[1]), parts[2])
    return rows


def sha256_file(path):
    digest = hashlib.sha256()
    with Path(path).open('rb') as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b''):
            digest.update(chunk)
    return digest.hexdigest()


def read_environment_id(home):
    env_file = Path(home) / 'userdata/environment-id'
    return env_file.read_text().strip() if env_file.is_file() else None


def _validate_receipt(saved, candidate_sha, source_home, environment_id, mode, ttl_seconds):
    if not isinstance(saved, dict) or saved.get('healthy') is not True:
        return False
    if saved.get('candidateSha256') != candidate_sha:
        return False
    if saved.get('sourceHome') != str(source_home):
        return False
    if environment_id and saved.get('environmentId') != environment_id:
        return False
    if saved.get('mode') != mode:
        return False
    checked_at = saved.get('checkedAtEpoch')
    if not isinstance(checked_at, (int, float)) or time.time() - checked_at > ttl_seconds:
        return False
    return True


def load_receipt_file(receipt_path, candidate_sha, source_home, environment_id, mode, ttl_seconds):
    if not receipt_path:
        return None
    path = Path(receipt_path)
    if not path.is_file() or path.is_symlink():
        return None
    try:
        saved = json.loads(path.read_text())
    except (OSError, ValueError):
        return None
    if not _validate_receipt(saved, candidate_sha, source_home, environment_id, mode, ttl_seconds):
        return None
    return saved, path


def load_cached_receipt(cache_dir, candidate_sha, source_home, environment_id, mode, ttl_seconds):
    if not cache_dir:
        return None
    return load_receipt_file(
        Path(cache_dir) / f'{candidate_sha}.json',
        candidate_sha,
        source_home,
        environment_id,
        mode,
        ttl_seconds,
    )


def save_receipt_file(path, receipt):
    path = Path(path)
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    tmp = path.with_name(f'.{path.name}.{os.getpid()}.tmp')
    with tmp.open('w') as handle:
        json.dump(receipt, handle, indent=2)
        handle.write('\n')
        handle.flush()
        os.fsync(handle.fileno())
    tmp.chmod(0o600)
    tmp.replace(path)


def save_cached_receipt(cache_dir, candidate_sha, receipt):
    if not cache_dir:
        return
    save_receipt_file(Path(cache_dir) / f'{candidate_sha}.json', receipt)


def preflight(
    app,
    home,
    output,
    wait_seconds=200,
    backend=None,
    node=None,
    *,
    mode='headless',
    cache_dir=None,
    cache_ttl_seconds=DEFAULT_CACHE_TTL_SECONDS,
    keep_home=False,
    snapshot_method='auto',
    receipt_file=None,
    write_receipt=None,
    cache_only=False,
):
    home, output = home.resolve(), output.resolve()
    app = app.resolve() if app else None
    if output.exists() or output == home or home in output.parents or output in home.parents:
        raise ValueError('preflight requires a fresh directory outside the live home')
    identity = (app / 'Contents/Resources/app.asar') if app else backend.resolve()
    candidate_sha = sha256_file(identity)
    environment_id = read_environment_id(home)
    effective_mode = mode if app else 'headless'

    cached = load_cached_receipt(cache_dir, candidate_sha, home, environment_id, effective_mode, cache_ttl_seconds)
    if cached is None:
        receipt_candidates = []
        if receipt_file:
            receipt_candidates.append(Path(receipt_file))
        if app is not None:
            receipt_candidates.extend([
                app.parent / 'preflight-receipt.json',
                app.parent.parent / 'preflight-receipt.json',
            ])
        for candidate_receipt in receipt_candidates:
            cached = load_receipt_file(
                candidate_receipt, candidate_sha, home, environment_id, effective_mode, cache_ttl_seconds
            )
            if cached is not None:
                break
    if cached is not None:
        saved, cache_path = cached
        output.mkdir(mode=0o700, parents=True)
        receipt = dict(saved)
        receipt['reused'] = True
        receipt['reusedFrom'] = str(cache_path)
        (output / 'receipt.json').write_text(json.dumps(receipt, indent=2) + '\n')
        (output / 'desktop.log').write_text(
            f"preflight receipt reused from {cache_path} for candidate {candidate_sha}\n"
        )
        if write_receipt:
            save_receipt_file(write_receipt, receipt)
        print(json.dumps(receipt))
        return receipt
    if cache_only:
        raise RuntimeError(
            'build-time preflight receipt missing or stale; run build-time preflight before installing'
        )

    output.mkdir(mode=0o700, parents=True)
    isolated = output / 'home'
    size = snapshot(home, isolated, method=snapshot_method)
    used_snapshot_method = getattr(snapshot, 'last_method', 'vacuum')
    executable = (app / 'Contents/MacOS' / plistlib.loads((app / 'Contents/Info.plist').read_bytes())['CFBundleExecutable']) if app else node.resolve()
    with socket.socket() as probe:
        probe.bind(('127.0.0.1', 0))
        port = probe.getsockname()[1]
    log = output / 'desktop.log'
    isolated_env = dict(HOME=str(isolated), CODEX_HOME=str(isolated / 'no-credentials'),
                           T3CODE_HOME=str(isolated), T3CODE_PORT=str(port),
                           T3CODE_BACKGROUND_LAUNCH='1', T3CODE_DISABLE_AUTO_UPDATE='1',
                           T3CODE_NO_BROWSER='true', T3CODE_TAILSCALE_SERVE='false')
    if app and effective_mode == 'desktop':
        env = desktop_environment(os.environ)
        args = ['open', '-g', '-n', '-a', str(app)]
        for key, value in isolated_env.items():
            args += ['--env', key + '=' + value]
        args += ['--stdout', str(log), '--stderr', str(log)]
    else:
        env = {
            key: value
            for key, value in desktop_environment(os.environ).items()
            if key in ('PATH', 'LANG', 'LC_ALL', 'TMPDIR', 'USER', 'LOGNAME', 'TZ')
        }
        env.update(isolated_env)
        if app:
            env['ELECTRON_RUN_AS_NODE'] = '1'
            resolved_backend = app / 'Contents/Resources/app.asar/apps/server/dist/bin.mjs'
        else:
            resolved_backend = backend.resolve()
        args = [
            str(executable), str(resolved_backend), 'serve', '--mode', 'web',
            '--base-dir', str(isolated), '--host', '127.0.0.1', '--port', str(port), '--no-browser',
        ]
    owned = {}
    receipt = dict(
        healthy=False,
        port=port,
        copiedDatabaseBytes=size,
        candidateSha256=candidate_sha,
        environmentId=environment_id,
        recovery='disabled in copied database',
        sourceHome=str(home),
        mode=effective_mode,
        snapshotMethod=used_snapshot_method,
        reused=False,
    )
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        child = None
        if app and effective_mode == 'desktop':
            if any(command == str(executable) for _, command in processes().values()):
                raise RuntimeError('preflight candidate is already running')
            subprocess.run(args, env=env, check=True, timeout=15)
        else:
            with log.open('xb') as stream:
                child = subprocess.Popen(args, env=env, stdout=stream, stderr=subprocess.STDOUT, start_new_session=True)
            rows = processes()
            if child.pid in rows:
                owned[child.pid] = rows[child.pid][1]
        deadline = time.monotonic() + wait_seconds
        while time.monotonic() < deadline:
            if child is not None and child.poll() is not None:
                break
            rows = processes()
            for pid, (parent, command) in rows.items():
                if (app and effective_mode == 'desktop' and command == str(executable)) or parent in owned:
                    owned[pid] = command
            try:
                listener = subprocess.check_output(['/usr/sbin/lsof', '-nP', '-iTCP:' + str(port), '-sTCP:LISTEN', '-Fp'], text=True, stderr=subprocess.DEVNULL)
                pids = {int(line[1:]) for line in listener.splitlines() if line.startswith('p')}
                if len(pids) != 1 or not pids.issubset(owned):
                    raise ValueError('preflight listener is not owned by the candidate')
                for route in ('/api/health', '/api/auth/session', '/.well-known/t3/environment'):
                    with opener.open('http://127.0.0.1:' + str(port) + route, timeout=3) as response:
                        if response.status != 200:
                            raise ValueError('preflight health endpoint failed')
                        if route.endswith('/environment'):
                            descriptor = json.loads(response.read(65536))
                            if descriptor.get('environmentId') != (isolated / 'userdata/environment-id').read_text().strip():
                                raise ValueError('preflight environment differs')
                receipt.update(healthy=True, health=200, listenerPid=next(iter(pids)), checkedAtEpoch=time.time())
                break
            except (OSError, ValueError, subprocess.SubprocessError):
                time.sleep(1)
    finally:
        rows = processes()
        for pid, command in owned.items():
            if pid in rows and rows[pid][1] == command:
                try:
                    os.kill(pid, 15)
                except ProcessLookupError:
                    pass
        deadline = time.monotonic() + 3
        while any(pid in processes() for pid in owned) and time.monotonic() < deadline:
            time.sleep(0.1)
        rows = processes()
        for pid, command in reversed(list(owned.items())):
            if pid in rows and rows[pid][1] == command:
                try:
                    os.kill(pid, 9)
                except ProcessLookupError:
                    pass
        if child is not None:
            try:
                child.wait(timeout=5)
            except subprocess.TimeoutExpired:
                pass
        receipt['ownedPids'] = list(owned)
        (output / 'receipt.json').write_text(json.dumps(receipt, indent=2) + '\n')
        if not keep_home and isolated.exists():
            shutil.rmtree(isolated, ignore_errors=True)
    if receipt['healthy']:
        save_cached_receipt(cache_dir, candidate_sha, receipt)
        if write_receipt:
            save_receipt_file(write_receipt, receipt)
    print(json.dumps(receipt))
    if not receipt['healthy']:
        raise RuntimeError('candidate failed copied-state desktop preflight; live app unchanged')
    return receipt


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    target = parser.add_mutually_exclusive_group(required=True)
    target.add_argument('--app', type=Path)
    target.add_argument('--backend', type=Path)
    parser.add_argument('--node', type=Path)
    parser.add_argument('--home', type=Path, required=True)
    parser.add_argument('--output', type=Path, required=True)
    parser.add_argument('--mode', choices=['headless', 'desktop'], default='headless')
    parser.add_argument('--wait-seconds', type=int, default=200)
    parser.add_argument('--cache-dir', type=Path)
    parser.add_argument('--cache-ttl-seconds', type=int, default=DEFAULT_CACHE_TTL_SECONDS)
    parser.add_argument('--receipt-file', type=Path)
    parser.add_argument('--write-receipt', type=Path)
    parser.add_argument('--cache-only', action='store_true')
    parser.add_argument('--keep-home', action='store_true')
    parser.add_argument('--snapshot-method', choices=['auto', 'apfs', 'vacuum'], default='auto')
    args = parser.parse_args()
    if args.backend and not args.node:
        parser.error('--backend requires --node')
    preflight(
        args.app,
        args.home,
        args.output,
        wait_seconds=args.wait_seconds,
        backend=args.backend,
        node=args.node,
        mode=args.mode,
        cache_dir=args.cache_dir,
        cache_ttl_seconds=args.cache_ttl_seconds,
        keep_home=args.keep_home,
        snapshot_method=args.snapshot_method,
        receipt_file=args.receipt_file,
        write_receipt=args.write_receipt,
        cache_only=args.cache_only,
    )
