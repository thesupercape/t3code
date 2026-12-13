#!/usr/bin/env python3
"""Repeatable live-safe speed benchmark for macOS T3 Code build and install steps.

Never stops, restarts, quits, or focuses T3 Code or any other app.
Opens live SQLite databases read-only (?mode=ro) or via copy-on-write APFS clones
into a temporary directory that is always removed on exit.
Refuses to run any step if free disk space would drop near the 10 GiB hard floor.
"""
import argparse
import ctypes
import hashlib
import http.client
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import sqlite3
import subprocess
import sys
import tempfile
import time

sys.dont_write_bytecode = True

SCRIPT_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPT_DIR.parent
DEFAULT_CANDIDATE_APP = Path.home() / "Codex_Workroom/task_evidence/499-t3-latest-release/package/extracted/T3 Code (Beta).app"
DEFAULT_T3_HOME = Path.home() / ".t3"
MIN_FREE_BYTES = 12 * 1024**3  # 2 GiB safety cushion above the 10 GiB hard floor


def free_bytes(path):
    return shutil.disk_usage(path).free


def require_disk_headroom(path, label, min_free=MIN_FREE_BYTES):
    avail = free_bytes(path)
    if avail < min_free:
        raise RuntimeError(
            f"Refusing {label}: free disk space {avail / 1024**3:.2f} GiB < {min_free / 1024**3:.2f} GiB safety floor"
        )
    return avail


def clonefile_path(src, dst):
    lib = ctypes.CDLL("/usr/lib/libSystem.B.dylib", use_errno=True)
    fn = lib.clonefile
    fn.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_int]
    fn.restype = ctypes.c_int
    if fn(os.fsencode(src), os.fsencode(dst), 0) != 0:
        err = ctypes.get_errno()
        raise OSError(err, f"clonefile failed for {src}: {os.strerror(err)}")


def bench_idle_gate_sqlite(t3_home, port):
    started = time.monotonic()
    userdata = t3_home / "userdata"
    current = userdata / "statev2.sqlite"
    legacy = userdata / "state.sqlite"
    details = {}

    if current.is_file():
        with sqlite3.connect(current.resolve().as_uri() + "?mode=ro", uri=True, timeout=5) as db:
            db.execute("PRAGMA query_only=ON")
            runs = db.execute(
                "SELECT COUNT(*) FROM orchestration_v2_projection_runs "
                "WHERE status IS NULL OR status NOT IN ('completed','interrupted','failed','cancelled','rolled_back')"
            ).fetchone()[0]
            reqs = db.execute(
                "SELECT COUNT(*) FROM orchestration_v2_projection_runtime_requests "
                "WHERE status='pending' AND json_extract(payload_json,'$.responseCapability.type') IS NOT 'message'"
            ).fetchone()[0]
            details["v2ActiveRuns"] = runs
            details["v2BlockingRequests"] = reqs

    if legacy.is_file():
        with sqlite3.connect(legacy.resolve().as_uri() + "?mode=ro", uri=True, timeout=5) as db:
            db.execute("PRAGMA query_only=ON")
            busy = db.execute(
                "SELECT COUNT(*) FROM projection_thread_sessions "
                "WHERE status IN ('starting','running') OR active_turn_id IS NOT NULL"
            ).fetchone()[0]
            approvals = db.execute(
                "SELECT COUNT(*) FROM projection_pending_approvals WHERE status='pending'"
            ).fetchone()[0]
            inputs = db.execute(
                "SELECT COUNT(*) FROM projection_threads WHERE pending_user_input_count > 0"
            ).fetchone()[0]
            details["legacyBusySessions"] = busy
            details["legacyPendingApprovals"] = approvals
            details["legacyPendingInputs"] = inputs

    env_id_file = userdata / "environment-id"
    expected_env = env_id_file.read_text().strip() if env_id_file.is_file() else None
    http_ok = False
    try:
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=3)
        try:
            conn.request("GET", "/.well-known/t3/environment")
            resp = conn.getresponse()
            body = json.loads(resp.read(65536))
            http_ok = resp.status == 200 and (not expected_env or body.get("environmentId") == expected_env)
        finally:
            conn.close()
    except (OSError, ValueError, http.client.HTTPException):
        http_ok = False
    details["httpEnvironmentMatch"] = http_ok
    return {
        "step": "idle_gate_sqlite",
        "elapsedSeconds": round(time.monotonic() - started, 3),
        "details": details,
    }


def bench_staging_and_app_backup(candidate_app, work_dir):
    require_disk_headroom(work_dir, "staging_and_app_backup")
    staged = work_dir / "staged-app" / candidate_app.name
    staged.parent.mkdir(parents=True, exist_ok=True)
    storage_py = SCRIPT_DIR / "macos-storage.py"

    t0 = time.monotonic()
    subprocess.run(["/usr/bin/python3", str(storage_py), "clone", str(candidate_app), str(staged)], check=True)
    clone_sec = round(time.monotonic() - t0, 3)

    t1 = time.monotonic()
    plist = plistlib.loads((staged / "Contents/Info.plist").read_bytes())
    exe = staged / "Contents/MacOS" / plist["CFBundleExecutable"]
    if not exe.is_file():
        raise RuntimeError("staged app executable missing")
    asar = staged / "Contents/Resources/app.asar"
    raw = asar.read_bytes()
    match = re.search(rb'"t3codeCommitHash"\s*:\s*"([0-9a-fA-F]{12})"', raw)
    digest = hashlib.sha256(raw).hexdigest()
    validate_sec = round(time.monotonic() - t1, 3)

    shutil.rmtree(staged.parent, ignore_errors=True)
    return {
        "step": "staging_and_app_backup",
        "elapsedSeconds": round(clone_sec + validate_sec, 3),
        "cloneSeconds": clone_sec,
        "validateAndHashSeconds": validate_sec,
        "commitPrefix": match.group(1).decode().lower() if match else None,
        "asarSha256": digest[:16],
    }


def bench_backup_db_snapshot(t3_home, work_dir, *, run_quick_check=True):
    require_disk_headroom(work_dir, "backup_db_snapshot")
    userdata = t3_home / "userdata"
    out_dir = work_dir / "db-snapshot"
    out_dir.mkdir(parents=True, exist_ok=True)
    storage_py = SCRIPT_DIR / "macos-storage.py"
    try:
        # Step A: Measure pure APFS clone of state.sqlite + statev2.sqlite (+ WALs)
        t0 = time.monotonic()
        cloned_dbs = []
        for name in ("state.sqlite", "statev2.sqlite"):
            src = userdata / name
            if not src.is_file():
                continue
            dst = out_dir / name
            wal_src = Path(str(src) + "-wal")
            wal_dst = Path(str(dst) + "-wal")
            # Retry briefly if live T3 writes to WAL during the sub-millisecond clone window
            for attempt in range(5):
                if dst.exists():
                    dst.unlink()
                if wal_dst.exists():
                    wal_dst.unlink()
                s1 = src.stat()
                w1 = wal_src.stat() if wal_src.exists() else None
                clonefile_path(src, dst)
                if w1 and w1.st_size > 0:
                    clonefile_path(wal_src, wal_dst)
                s2 = src.stat()
                w2 = wal_src.stat() if wal_src.exists() else None
                same_db = (s1.st_ino, s1.st_size, s1.st_mtime_ns) == (s2.st_ino, s2.st_size, s2.st_mtime_ns)
                same_wal = (w1 is None and w2 is None) or (
                    w1 is not None and w2 is not None and (w1.st_ino, w1.st_size, w1.st_mtime_ns) == (w2.st_ino, w2.st_size, w2.st_mtime_ns)
                )
                if same_db and same_wal:
                    cloned_dbs.append(dst)
                    break
                time.sleep(0.1)
            else:
                # Even if live T3 is busy writing continuously during the benchmark, keep the last clone for timing
                cloned_dbs.append(dst)
        apfs_clone_sec = round(time.monotonic() - t0, 3)

        # Step B: Measure WAL checkpoint on the private clones (NEVER touches live DB)
        t1 = time.monotonic()
        for dst in cloned_dbs:
            wal_dst = Path(str(dst) + "-wal")
            if wal_dst.exists() and wal_dst.stat().st_size > 0:
                subprocess.run(["/usr/bin/python3", str(storage_py), "checkpoint", str(dst)], check=True)
        checkpoint_sec = round(time.monotonic() - t1, 3)

        # Step C: Measure backup verification on the private clones
        quick_sec = None
        verify_cmd_sec = None
        if run_quick_check:
            t2 = time.monotonic()
            for dst in cloned_dbs:
                with sqlite3.connect(dst.as_uri() + "?mode=ro&immutable=1", uri=True) as db:
                    res = db.execute("PRAGMA quick_check").fetchall()
                    if res != [("ok",)]:
                        raise RuntimeError(f"quick_check failed on {dst.name}: {res}")
            quick_sec = round(time.monotonic() - t2, 3)

            # Check if storage verify has a fast mode or run quick check timing separately
            storage_src = storage_py.read_text()
            if "quick_check" in storage_src or "--quick" in storage_src:
                t3 = time.monotonic()
                for dst in cloned_dbs:
                    subprocess.run(["/usr/bin/python3", str(storage_py), "verify", str(dst)], check=True)
                verify_cmd_sec = round(time.monotonic() - t3, 3)

        return {
            "step": "backup_db_snapshot",
            "apfsCloneSeconds": apfs_clone_sec,
            "privateCheckpointSeconds": checkpoint_sec,
            "quickCheckSeconds": quick_sec,
            "storageVerifySeconds": verify_cmd_sec,
            "databases": [d.name for d in cloned_dbs],
        }
    finally:
        shutil.rmtree(out_dir, ignore_errors=True)


def bench_preflight(candidate_app, t3_home, work_dir, *, allow_slow_vacuum=False):
    preflight_py = SCRIPT_DIR / "macos-release-preflight.py"
    src = preflight_py.read_text()
    has_apfs_clone = "clonefile" in src or "apfs" in src.lower()
    if not has_apfs_clone and not allow_slow_vacuum:
        return {
            "step": "preflight",
            "skipped": True,
            "reason": "baseline uses 17.9 GB physical VACUUM INTO (requires ~56 GiB free and takes 8-18 min; see Dec 12 logs)",
        }

    require_disk_headroom(work_dir, "preflight_cold")
    cache_dir = work_dir / "preflight-cache"
    out_cold = work_dir / "preflight-cold"
    out_warm = work_dir / "preflight-warm"
    try:
        cmd_cold = [
            "/usr/bin/python3", str(preflight_py),
            "--app", str(candidate_app),
            "--home", str(t3_home),
            "--output", str(out_cold),
        ]
        if "--cache-dir" in src:
            cmd_cold += ["--cache-dir", str(cache_dir)]
        if "--mode" in src:
            cmd_cold += ["--mode", "headless"]
        t0 = time.monotonic()
        res_cold = subprocess.run(cmd_cold, text=True, capture_output=True)
        cold_sec = round(time.monotonic() - t0, 3)
        if res_cold.returncode != 0:
            raise RuntimeError(f"cold preflight failed ({res_cold.returncode}): {res_cold.stderr[-800:]}")
        cold_receipt = json.loads((out_cold / "receipt.json").read_text())

        warm_sec = None
        warm_reused = False
        if "--cache-dir" in src:
            cmd_warm = [
                "/usr/bin/python3", str(preflight_py),
                "--app", str(candidate_app),
                "--home", str(t3_home),
                "--output", str(out_warm),
                "--cache-dir", str(cache_dir),
            ]
            if "--mode" in src:
                cmd_warm += ["--mode", "headless"]
            t1 = time.monotonic()
            res_warm = subprocess.run(cmd_warm, text=True, capture_output=True)
            warm_sec = round(time.monotonic() - t1, 3)
            if res_warm.returncode != 0:
                raise RuntimeError(f"warm preflight failed ({res_warm.returncode}): {res_warm.stderr[-800:]}")
            warm_receipt = json.loads((out_warm / "receipt.json").read_text())
            warm_reused = bool(warm_receipt.get("reused"))

        return {
            "step": "preflight",
            "coldSeconds": cold_sec,
            "warmCachedSeconds": warm_sec,
            "warmReused": warm_reused,
            "coldMode": cold_receipt.get("mode"),
            "snapshotMethod": cold_receipt.get("snapshotMethod"),
            "healthy": cold_receipt.get("healthy"),
        }
    finally:
        shutil.rmtree(out_cold, ignore_errors=True)
        shutil.rmtree(out_warm, ignore_errors=True)
        shutil.rmtree(cache_dir, ignore_errors=True)


def bench_dry_run(candidate_app, t3_home, work_dir, commit, branch):
    launch_sh = SCRIPT_DIR / "launch-t3-code-macos.sh"
    backup_root = work_dir / "dry-run-backups"
    artifact_dir = work_dir / "dry-run-artifacts"
    env = {k: v for k, v in os.environ.items() if not k.startswith("T3CODE_")}
    env["T3CODE_PREPARED_APP"] = str(candidate_app)
    cmd = [
        "/bin/bash", str(launch_sh),
        "--dry-run", "--skip-build",
        "--source-root", str(REPO_ROOT),
        "--expected-branch", branch,
        "--expected-commit", commit,
        "--backup-root", str(backup_root),
        "--artifact-dir", str(artifact_dir),
        "--t3-home", str(t3_home),
    ]
    t0 = time.monotonic()
    res = subprocess.run(cmd, env=env, text=True, capture_output=True)
    elapsed = round(time.monotonic() - t0, 3)
    return {
        "step": "dry_run",
        "elapsedSeconds": elapsed,
        "exitCode": res.returncode,
        "stderr": res.stderr.strip()[-400:] if res.returncode != 0 else "",
    }


def bench_dry_run_until_stop(candidate_app, t3_home, work_dir, commit, branch):
    launch_sh = SCRIPT_DIR / "launch-t3-code-macos.sh"
    if "--dry-run-until-stop" not in launch_sh.read_text():
        return {"step": "dry_run_until_stop", "skipped": True}
    require_disk_headroom(work_dir, "dry_run_until_stop")
    backup_root = work_dir / "until-stop-backups"
    artifact_dir = work_dir / "until-stop-artifacts"
    env = {k: v for k, v in os.environ.items() if not k.startswith("T3CODE_")}
    env["T3CODE_PREPARED_APP"] = str(candidate_app)
    cmd_base = [
        "/bin/bash", str(launch_sh),
        "--dry-run-until-stop", "--allow-busy-dry-run", "--skip-build",
        "--source-root", str(REPO_ROOT),
        "--expected-branch", branch,
        "--expected-commit", commit,
        "--backup-root", str(backup_root),
        "--t3-home", str(t3_home),
    ]
    try:
        t0 = time.monotonic()
        r_cold = subprocess.run(cmd_base + ["--artifact-dir", str(artifact_dir) + "-1"], env=env, text=True, capture_output=True)
        cold_sec = round(time.monotonic() - t0, 3)
        t1 = time.monotonic()
        r_warm = subprocess.run(cmd_base + ["--artifact-dir", str(artifact_dir) + "-2"], env=env, text=True, capture_output=True)
        warm_sec = round(time.monotonic() - t1, 3)
        return {
            "step": "dry_run_until_stop",
            "coldSeconds": cold_sec,
            "coldExitCode": r_cold.returncode,
            "warmSeconds": warm_sec,
            "warmExitCode": r_warm.returncode,
            "coldStderr": r_cold.stderr.strip()[-400:] if r_cold.returncode != 0 else "",
            "warmStderr": r_warm.stderr.strip()[-400:] if r_warm.returncode != 0 else "",
        }
    finally:
        shutil.rmtree(backup_root, ignore_errors=True)
        shutil.rmtree(Path(str(artifact_dir) + "-1"), ignore_errors=True)
        shutil.rmtree(Path(str(artifact_dir) + "-2"), ignore_errors=True)


def cached_pnpm_dir():
    pkg = json.loads((REPO_ROOT / "package.json").read_text())
    m = re.match(r"^pnpm@(\d+\.\d+\.\d+(?:-[\w.-]+)?)", pkg.get("packageManager", ""))
    if not m:
        return None
    ver = m.group(1)
    root = Path.home() / ".vite-plus/package_manager/pnpm" / ver / "pnpm"
    for cand in (root / "bin", root):
        pnpm_exe = cand / "pnpm"
        if pnpm_exe.is_file() and os.access(pnpm_exe, os.X_OK):
            if pnpm_exe.read_bytes()[:2] == b"# ":
                shim_dir = Path.home() / ".cache/t3code-pnpm-shims" / ver
                shim_dir.mkdir(parents=True, exist_ok=True)
                shim = shim_dir / "pnpm"
                native = cand / "pnpm-native"
                if native.is_file() and os.access(native, os.X_OK):
                    shim.write_text(f'#!/bin/sh\nexec "{native}" "$@"\n')
                else:
                    shim.write_text(f'#!/bin/sh\nexec /bin/sh "{pnpm_exe}" "$@"\n')
                shim.chmod(0o755)
                return str(shim_dir)
            return str(cand)
    return None


def bench_build(work_dir, target="dir"):
    require_disk_headroom(work_dir, "build")
    artifact_dir = work_dir / "build-artifact"
    vp_bin = Path.home() / ".vite-plus/bin/vp"
    env = {k: v for k, v in os.environ.items() if not k.startswith("T3CODE_")}
    pnpm_dir = cached_pnpm_dir()
    path_parts = [p for p in (pnpm_dir, str(vp_bin.parent), str(Path.home() / ".local/bin"), str(Path.home() / ".cargo/bin"), "/opt/homebrew/bin") if p]
    env["PATH"] = ":".join(path_parts) + ":" + env.get("PATH", "")
    env["VITE_OTIS_ENABLED"] = "false"
    env["VITE_OTIS_CALL_ENABLED"] = "false"
    env["T3CODE_WEB_SOURCEMAP"] = "0"
    vite_cache = Path.home() / ".local/share/t3-nightly/vite-cache"
    if vite_cache.is_dir():
        env["VITE_CACHE_PATH"] = str(vite_cache)
    rm_bin = REPO_ROOT / "native/resource-monitor/target/aarch64-apple-darwin/release/t3-resource-monitor"
    if rm_bin.is_file():
        env["T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR"] = "1"
    try:
        t0 = time.monotonic()
        res_build = subprocess.run(
            [str(vp_bin), "run", "build:desktop"],
            cwd=REPO_ROOT, env=env, text=True, capture_output=True,
        )
        build_sec = round(time.monotonic() - t0, 3)
        if res_build.returncode != 0:
            raise RuntimeError(f"build:desktop failed: {(res_build.stderr or res_build.stdout)[-800:]}")

        t1 = time.monotonic()
        res_pkg = subprocess.run(
            [
                str(vp_bin), "run", "dist:desktop:artifact",
                "--platform", "mac", "--target", target, "--arch", "arm64",
                "--output-dir", str(artifact_dir), "--skip-build",
            ],
            cwd=REPO_ROOT, env=env, text=True, capture_output=True,
        )
        pkg_sec = round(time.monotonic() - t1, 3)
        if res_pkg.returncode != 0:
            raise RuntimeError(f"dist:desktop:artifact failed: {(res_pkg.stderr or res_pkg.stdout)[-800:]}")

        return {
            "step": "build",
            "target": target,
            "buildDesktopSeconds": build_sec,
            "packageArtifactSeconds": pkg_sec,
            "totalSeconds": round(build_sec + pkg_sec, 3),
        }
    finally:
        shutil.rmtree(artifact_dir, ignore_errors=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--candidate-app", type=Path, default=DEFAULT_CANDIDATE_APP)
    parser.add_argument("--t3-home", type=Path, default=DEFAULT_T3_HOME)
    parser.add_argument("--port", type=int, default=3773)
    parser.add_argument("--with-build", action="store_true", help="Also benchmark warm build:desktop + package")
    parser.add_argument("--with-until-stop", action="store_true", help="Run full --dry-run-until-stop cold & warm")
    parser.add_argument("--build-target", choices=["dir", "dmg"], default="dir")
    parser.add_argument("--skip-quick-check", action="store_true")
    parser.add_argument("--skip-preflight", action="store_true")
    parser.add_argument("--json-out", type=Path)
    args = parser.parse_args()

    commit = subprocess.check_output(["/usr/bin/git", "-C", str(REPO_ROOT), "rev-parse", "HEAD"], text=True).strip()
    branch = subprocess.check_output(["/usr/bin/git", "-C", str(REPO_ROOT), "rev-parse", "--abbrev-ref", "HEAD"], text=True).strip()

    with tempfile.TemporaryDirectory(prefix="t3-speed-bench-") as tmp:
        work_dir = Path(tmp)
        start_free = require_disk_headroom(work_dir, "benchmark start")
        results = {
            "commit": commit,
            "branch": branch,
            "freeSpaceGiBStart": round(start_free / 1024**3, 2),
            "steps": [],
        }

        results["steps"].append(bench_idle_gate_sqlite(args.t3_home, args.port))
        if args.candidate_app.is_dir():
            results["steps"].append(bench_staging_and_app_backup(args.candidate_app, work_dir))
            if not args.skip_preflight:
                results["steps"].append(bench_preflight(args.candidate_app, args.t3_home, work_dir))
            results["steps"].append(bench_dry_run(args.candidate_app, args.t3_home, work_dir, commit, branch))
            if args.with_until_stop:
                results["steps"].append(bench_dry_run_until_stop(args.candidate_app, args.t3_home, work_dir, commit, branch))
        results["steps"].append(bench_backup_db_snapshot(args.t3_home, work_dir, run_quick_check=not args.skip_quick_check))
        if args.with_build:
            results["steps"].append(bench_build(work_dir, target=args.build_target))

        end_free = free_bytes(work_dir)
        results["freeSpaceGiBEnd"] = round(end_free / 1024**3, 2)

    output = json.dumps(results, indent=2)
    if args.json_out:
        args.json_out.parent.mkdir(parents=True, exist_ok=True)
        args.json_out.write_text(output + "\n")
    print(output)


if __name__ == "__main__":
    main()
