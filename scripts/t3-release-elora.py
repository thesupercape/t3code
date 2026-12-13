#!/usr/bin/env python3
"""One-command incremental build, guarded release, status, and rollback for T3 Code on Elora."""
import argparse
import ctypes
import datetime
import fcntl
import hashlib
import http.client
import importlib.util
import json
import os
from pathlib import Path
import plistlib
import re
import shutil
import signal
import sqlite3
import subprocess
import sys
import time
import uuid

sys.dont_write_bytecode = True

ROOT = Path(__file__).resolve().parent
DEFAULT_CONFIG = Path.home() / ".local/share/t3-nightly/config.json"
DEFAULT_APP_PATH = Path("/Applications/T3 Code (Alpha).app")
ASAR_REL = Path("Contents/Resources/app.asar")
TERMINAL_RUN_STATUSES = ("completed", "interrupted", "failed", "cancelled", "rolled_back")


def utc_now():
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")


def load_module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def sha256_file(path):
    digest = hashlib.sha256()
    with Path(path).open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def atomic_write_json(path, payload):
    path = Path(path)
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.{uuid.uuid4().hex}")
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w") as handle:
        json.dump(payload, handle, indent=2)
        handle.write("\n")
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(tmp, path)


def load_config(config_path):
    path = Path(config_path)
    info = path.lstat()
    if path.is_symlink() or not path.is_file() or info.st_uid != os.getuid() or (info.st_mode & 0o077):
        raise RuntimeError(f"private config file required at {path}")
    return json.loads(path.read_text())


def nightly_home(config):
    return Path(config["artifactRoot"]).parent


def cached_pnpm_bin(vp_path, repo_dir):
    cache_root = Path(vp_path).resolve().parent.parent / "package_manager/pnpm"
    pkg_json = Path(repo_dir) / "package.json"
    if not cache_root.is_dir() or not pkg_json.is_file():
        return None
    pkg = json.loads(pkg_json.read_text())
    match = re.match(r"^pnpm@(\d+\.\d+\.\d+(?:-[\w.-]+)?)", pkg.get("packageManager", ""))
    if not match:
        return None
    ver = match.group(1)
    pkg_root = cache_root / ver / "pnpm"
    for candidate in (pkg_root / "bin", pkg_root):
        pnpm_exe = candidate / "pnpm"
        if pnpm_exe.is_file() and os.access(pnpm_exe, os.X_OK):
            # pnpm 12's wrapper omits #!, causing posix_spawn ENOEXEC in electron-builder on macOS.
            header = pnpm_exe.read_bytes()[:2]
            if header == b"# ":
                shim_dir = Path.home() / ".cache/t3code-pnpm-shims" / ver
                shim_dir.mkdir(parents=True, exist_ok=True)
                shim = shim_dir / "pnpm"
                native = candidate / "pnpm-native"
                if native.is_file() and os.access(native, os.X_OK):
                    shim.write_text(f'#!/bin/sh\nexec "{native}" "$@"\n')
                else:
                    shim.write_text(f'#!/bin/sh\nexec /bin/sh "{pnpm_exe}" "$@"\n')
                shim.chmod(0o755)
                return str(shim_dir)
            return str(candidate)
    return None


def build_env(config, worktree, vite_cache):
    home = config["elora"]["home"]
    parts = [
        str(Path(config["node"]).parent),
        str(Path(config["vp"]).parent),
        f"{home}/.vite-plus/bin",
    ]
    pnpm_dir = cached_pnpm_bin(config["vp"], worktree)
    if pnpm_dir:
        parts.append(pnpm_dir)
    for extra in (
        f"{home}/.local/bin",
        f"{home}/.cargo/bin",
        "/opt/homebrew/bin",
        "/usr/bin",
        "/bin",
        "/usr/sbin",
        "/sbin",
    ):
        if extra not in parts:
            parts.append(extra)
    deduped = []
    for part in parts:
        if part not in deduped:
            deduped.append(part)
    env = dict(os.environ)
    env.update(
        PATH=":".join(deduped),
        GIT_TERMINAL_PROMPT="0",
        GIT_OPTIONAL_LOCKS="0",
        GCM_INTERACTIVE="never",
        VITE_OTIS_ENABLED="false",
        VITE_OTIS_CALL_ENABLED="false",
        T3CODE_WEB_SOURCEMAP="0",
        VITE_CACHE_PATH=str(vite_cache),
        PYTHONDONTWRITEBYTECODE="1",
    )
    return env


def run_step(label, argv, *, cwd=None, env=None, nice=True, capture=False):
    started = time.monotonic()
    cmd = (["/usr/bin/nice", "-n", "19"] + list(map(str, argv))) if nice else list(map(str, argv))
    if capture:
        result = subprocess.run(cmd, cwd=cwd, env=env, text=True, capture_output=True)
    else:
        result = subprocess.run(cmd, cwd=cwd, env=env)
    elapsed = round(time.monotonic() - started, 2)
    if result.returncode != 0:
        detail = ""
        if capture:
            detail = (result.stderr or result.stdout or "").strip()[-1000:]
        raise RuntimeError(f"{label} failed (exit {result.returncode}) after {elapsed}s{': ' + detail if detail else ''}")
    return {"step": label, "elapsedSeconds": elapsed, "stdout": result.stdout.strip() if capture else ""}


def app_commit_prefix(app_path, repo_or_worktree, node_bin):
    asar = Path(app_path) / ASAR_REL
    if not asar.is_file():
        return None
    # Prefer reading package.json via @electron/asar when available, fall back to regex scan.
    scripts_pkg = Path(repo_or_worktree) / "scripts/package.json"
    if scripts_pkg.is_file() and Path(node_bin).is_file():
        script = (
            "const a=require('node:module').createRequire(process.argv[1])('@electron/asar');"
            "console.log(JSON.parse(a.extractFile(process.argv[2],'package.json')).t3codeCommitHash||'')"
        )
        res = subprocess.run([str(node_bin), "-e", script, str(scripts_pkg), str(asar)],
                             capture_output=True, text=True)
        if res.returncode == 0 and re.fullmatch(r"[0-9a-f]{12,40}", res.stdout.strip()):
            return res.stdout.strip()
    raw = asar.read_bytes()
    match = re.search(rb'"t3codeCommitHash"\s*:\s*"([0-9a-fA-F]{12,40})"', raw)
    return match.group(1).decode().lower() if match else None


def verify_codesign(app_path):
    res = subprocess.run(["/usr/bin/codesign", "--verify", "--deep", "--strict", str(app_path)],
                         capture_output=True, text=True)
    return res.returncode == 0


def check_live_health(port=3773, expected_env_id=None):
    info = {"healthy": False, "port": port}
    try:
        conn = http.client.HTTPConnection("127.0.0.1", port, timeout=3)
        try:
            conn.request("GET", "/api/health")
            health = conn.getresponse()
            health.read()
            if health.status != 200:
                return info
            conn.request("GET", "/.well-known/t3/environment")
            env_resp = conn.getresponse()
            env_body = json.loads(env_resp.read(65536))
            if env_resp.status != 200:
                return info
            if expected_env_id and env_body.get("environmentId") != expected_env_id:
                info["environmentMismatch"] = env_body.get("environmentId")
                return info
            conn.request("GET", "/api/auth/session")
            sess = conn.getresponse()
            sess.read()
            if sess.status != 200:
                return info
            info["healthy"] = True
            info["environmentId"] = env_body.get("environmentId")
            return info
        finally:
            conn.close()
    except (OSError, ValueError, http.client.HTTPException):
        return info


def inspect_t3_runs(base_dir):
    db_path = Path(base_dir) / "userdata/statev2.sqlite"
    if not db_path.is_file():
        return {"running": 0, "queued": 0, "held": 0, "otherNonTerminal": 0}
    try:
        uri = db_path.resolve().as_uri() + "?mode=ro"
        with sqlite3.connect(uri, uri=True) as db:
            db.execute("PRAGMA query_only=ON")
            db.execute("BEGIN")
            rows = db.execute(
                f"SELECT coalesce(status, 'null'), count(*) FROM orchestration_v2_projection_runs "
                f"WHERE status IS NULL OR status NOT IN {TERMINAL_RUN_STATUSES!r} GROUP BY status"
            ).fetchall()
            held = 0
            cols = {r[1] for r in db.execute("PRAGMA table_info(orchestration_v2_projection_runs)")}
            if "payload_json" in cols:
                held = db.execute(
                    "SELECT count(*) FROM orchestration_v2_projection_runs "
                    "WHERE status='queued' AND json_extract(payload_json, '$.queueHeld')=1"
                ).fetchone()[0]
        counts = dict(rows)
        running = sum(v for k, v in counts.items() if k in ("running", "starting", "preparing", "waiting"))
        queued = counts.get("queued", 0)
        other = sum(v for k, v in counts.items() if k not in ("running", "starting", "preparing", "waiting", "queued"))
        return {"running": running, "queued": queued, "held": held, "otherNonTerminal": other, "byStatus": counts}
    except sqlite3.Error as error:
        return {"error": str(error)}


def ensure_persistent_worktree(repo_git, worktree, target_sha, *, dry_run=False):
    worktree = Path(worktree)
    if dry_run:
        return {"step": "sync worktree", "worktree": str(worktree), "commit": target_sha, "dryRun": True}
    started = time.monotonic()
    worktree.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    if not worktree.exists():
        run_step("git worktree add", ["/usr/bin/git", "-C", str(repo_git), "worktree", "add", "--detach", str(worktree), target_sha], nice=False)
    else:
        run_step("git checkout target", ["/usr/bin/git", "-C", str(worktree), "checkout", "--force", "--detach", target_sha], nice=False)
        run_step(
            "git clean worktree",
            [
                "/usr/bin/git", "-C", str(worktree), "clean", "-fdx",
                "-e", "node_modules",
                "-e", "native/resource-monitor/target",
                "-e", "native/apple-speech/build",
                "-e", "*.tsbuildinfo",
            ],
            nice=False,
        )
    actual = subprocess.check_output(["/usr/bin/git", "-C", str(worktree), "rev-parse", "HEAD"], text=True).strip()
    if actual != target_sha:
        raise RuntimeError(f"worktree HEAD {actual} != target {target_sha}")
    return {"step": "sync worktree", "worktree": str(worktree), "commit": target_sha, "elapsedSeconds": round(time.monotonic() - started, 2)}


def ensure_dependencies(worktree, vp_path, env, *, dry_run=False):
    lockfile = Path(worktree) / "pnpm-lock.yaml"
    marker = Path(worktree) / "node_modules/.t3-lock-hash"
    expected_hash = sha256_file(lockfile)
    cache_hit = marker.is_file() and (Path(worktree) / "node_modules/.modules.yaml").is_file() and marker.read_text().strip() == expected_hash
    if cache_hit:
        return {"step": "vp install", "skipped": True, "reason": "pnpm-lock.yaml unchanged", "elapsedSeconds": 0.0}
    if dry_run:
        return {"step": "vp install", "skipped": False, "dryRun": True}
    step = run_step("vp install --frozen-lockfile", [vp_path, "install", "--frozen-lockfile"], cwd=worktree, env=env)
    marker.write_text(expected_hash + "\n")
    step["skipped"] = False
    return step


def resource_monitor_tree_hash(worktree):
    res = subprocess.run(
        ["/usr/bin/git", "-C", str(worktree), "rev-parse", "HEAD:native/resource-monitor"],
        capture_output=True, text=True,
    )
    return res.stdout.strip() if res.returncode == 0 else None


def check_resource_monitor_cache(worktree, arch="arm64"):
    target_triple = "aarch64-apple-darwin" if arch == "arm64" else "x86_64-apple-darwin"
    binary = Path(worktree) / "native/resource-monitor/target" / target_triple / "release/t3-resource-monitor"
    marker = Path(worktree) / "native/resource-monitor/target/.t3-resource-monitor-tree-hash"
    tree_hash = resource_monitor_tree_hash(worktree)
    reusable = bool(tree_hash and binary.is_file() and marker.is_file() and marker.read_text().strip() == tree_hash)
    return reusable, tree_hash, marker


def resolve_ref_sha(repo_git, ref):
    return subprocess.check_output(
        ["/usr/bin/git", "-C", str(repo_git), "rev-parse", "--verify", f"{ref}^{{commit}}"],
        text=True,
    ).strip()


def is_ancestor(repo_git, ancestor, descendant):
    if not ancestor:
        return False
    res = subprocess.run(
        ["/usr/bin/git", "-C", str(repo_git), "merge-base", "--is-ancestor", ancestor, descendant],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
    )
    return res.returncode == 0


def acquire_lock(runs_root):
    runs_root = Path(runs_root)
    runs_root.mkdir(mode=0o700, parents=True, exist_ok=True)
    fd = os.open(runs_root / "nightly.lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BaseException:
        os.close(fd)
        raise
    return fd


def check_stop_files(config):
    stop_root = Path(config["stopRoot"])
    for name in ("STOP-ALL", "STOP-t3-nightly-sync"):
        if (stop_root / name).exists():
            raise RuntimeError(f"stopped by {stop_root / name}")


def cmd_status(args, config):
    elora = config["elora"]
    app_path = Path(elora.get("appPath", DEFAULT_APP_PATH))
    base_home = nightly_home(config)
    worktree = base_home / "build-worktree"
    commit = app_commit_prefix(app_path, worktree if worktree.is_dir() else ROOT.parent, config["node"])
    asar_path = app_path / ASAR_REL
    asar_sha = sha256_file(asar_path) if asar_path.is_file() else None
    signed_ok = verify_codesign(app_path) if app_path.is_dir() else False
    health = check_live_health(3773, elora.get("environmentId"))
    runs_info = inspect_t3_runs(elora["baseDir"])

    host_mod = load_module("nightly_host", ROOT / "t3-nightly-macos-host.py")
    quiet_state = {"quiet": False}
    try:
        proof = host_mod.quiet(elora)
        quiet_state = {"quiet": True, "proof": proof}
    except host_mod.QuietHold as hold:
        quiet_state = {"quiet": False, "holdReason": str(hold)}
    except Exception as error:
        quiet_state = {"quiet": False, "error": str(error)}

    last_build = base_home / "last-build.json"
    last_release = base_home / "last-release.json"
    apfs_rollback = Path(elora["backupRoot"]) / "latest-apfs-rollback.json"

    payload = {
        "utc": utc_now(),
        "branch": config["branch"],
        "branchHead": resolve_ref_sha(config["repository"], config["branch"]),
        "installed": {
            "appPath": str(app_path),
            "commitPrefix": commit,
            "appAsarSha256": asar_sha,
            "codesignOk": signed_ok,
            "health": health,
        },
        "quietGate": quiet_state,
        "t3Runs": runs_info,
        "persistentWorktree": {
            "path": str(worktree),
            "exists": worktree.is_dir(),
            "viteCache": str(base_home / "vite-cache"),
        },
        "lastBuild": json.loads(last_build.read_text()) if last_build.is_file() else None,
        "lastRelease": json.loads(last_release.read_text()) if last_release.is_file() else None,
        "apfsRollbackMarker": json.loads(apfs_rollback.read_text()) if apfs_rollback.is_file() else None,
    }
    print(json.dumps(payload, indent=2))
    return 0


def cmd_build(args, config):
    check_stop_files(config)
    started = time.monotonic()
    ref = args.ref or config["branch"]
    repo_git = Path(config["repository"])
    target_sha = resolve_ref_sha(repo_git, ref)
    base_home = nightly_home(config)
    worktree = base_home / "build-worktree"
    vite_cache = base_home / "vite-cache"
    vite_cache.mkdir(mode=0o700, parents=True, exist_ok=True)
    steps = []

    steps.append(ensure_persistent_worktree(repo_git, worktree, target_sha, dry_run=args.dry_run))
    env = build_env(config, worktree if worktree.is_dir() else ROOT.parent, vite_cache)

    if not args.dry_run:
        steps.append(ensure_dependencies(worktree, config["vp"], env, dry_run=False))

    # Determine scoped lint base: live installed commit if ancestor, else parent commit.
    elora = config["elora"]
    app_path = Path(elora.get("appPath", DEFAULT_APP_PATH))
    live_commit = app_commit_prefix(app_path, worktree if worktree.is_dir() else ROOT.parent, config["node"])
    lint_base = None
    if not args.full_lint:
        if live_commit and is_ancestor(repo_git, live_commit, target_sha):
            lint_base = live_commit
        else:
            parent_res = subprocess.run(
                ["/usr/bin/git", "-C", str(repo_git), "rev-parse", "--verify", f"{target_sha}~1"],
                capture_output=True, text=True,
            )
            if parent_res.returncode == 0:
                lint_base = parent_res.stdout.strip()

    lint_cmd = [config["node"], str(worktree / "scripts/t3-nightly-lint.mjs"), config["vp"]]
    if lint_base:
        lint_cmd.extend(["--changed-since", lint_base])

    if args.dry_run:
        plan = {
            "dryRun": True,
            "commit": target_sha,
            "worktree": str(worktree),
            "viteCache": str(vite_cache),
            "lintCommand": lint_cmd,
            "typecheck": [config["vp"], "run", "typecheck"],
            "tests": "skipped" if args.skip_tests else ("full-cached" if args.full_tests else f"focused ({len(config['focusedTests'])} files)"),
            "packageTarget": "dir",
        }
        print(json.dumps(plan, indent=2))
        return 0

    steps.append(run_step("lint & format", lint_cmd, cwd=worktree, env=env))
    steps.append(run_step("typecheck (cached)", [config["vp"], "run", "typecheck"], cwd=worktree, env=env))

    if not args.skip_tests:
        if args.full_tests:
            steps.append(run_step("full cached test suite", [config["vp"], "run", "test:cached"], cwd=worktree, env=env))
        else:
            steps.append(
                run_step(
                    f"focused tests ({len(config['focusedTests'])} files)",
                    [config["vp"], "test", "run", *config["focusedTests"]],
                    cwd=worktree,
                    env=env,
                )
            )
            steps.append(
                run_step(
                    "nightly python tests",
                    [
                        "/usr/bin/python3", "-m", "unittest",
                        "scripts/test_t3_nightly_elora.py",
                        "scripts/test_t3_nightly_supervisor.py",
                        "scripts/test_t3_release_elora.py",
                    ],
                    cwd=worktree,
                    env=env,
                )
            )
            steps.append(
                run_step(
                    "preflight python tests",
                    ["/usr/bin/python3", "scripts/macos-release-preflight.test.py"],
                    cwd=worktree,
                    env=env,
                )
            )

    reuse_rm, rm_hash, rm_marker = check_resource_monitor_cache(worktree, arch="arm64")
    pkg_env = dict(env)
    if reuse_rm:
        pkg_env["T3CODE_DESKTOP_REUSE_RESOURCE_MONITOR"] = "1"

    build_id = f"{datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%d-%H%M%S')}-{target_sha[:12]}"
    artifact_dir = base_home / "builds" / build_id
    artifact_dir.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    preflight_cache_dir = Path(elora["backupRoot"]) / ".preflight-cache"
    steps.append(
        run_step(
            "build, package (dir), sign & preflight",
            [
                "/bin/bash",
                str(worktree / "scripts/launch-t3-code-macos.sh"),
                "--build-only",
                "--skip-checks",
                "--target", "dir",
                "--source-root", str(worktree),
                "--expected-branch", "HEAD",
                "--expected-commit", target_sha,
                "--backup-root", str(base_home / "runs/build-logs"),
                "--preflight-cache-dir", str(preflight_cache_dir),
                "--t3-home", elora["baseDir"],
                "--artifact-dir", str(artifact_dir),
                "--arch", "arm64",
            ],
            cwd=worktree,
            env=pkg_env,
        )
    )
    if rm_hash and not reuse_rm:
        rm_marker.parent.mkdir(parents=True, exist_ok=True)
        rm_marker.write_text(rm_hash + "\n")

    extracted = artifact_dir / "extracted"
    apps = [p for p in extracted.iterdir() if p.name.endswith(".app") and p.is_dir()]
    if len(apps) != 1:
        raise RuntimeError(f"expected 1 staged app in {extracted}, found {len(apps)}")
    staged_app = apps[0]
    if not verify_codesign(staged_app):
        raise RuntimeError(f"staged app failed deep strict signature verification: {staged_app}")
    embedded = app_commit_prefix(staged_app, worktree, config["node"])
    if not embedded or not target_sha.startswith(embedded):
        raise RuntimeError(f"staged app commit {embedded} does not match {target_sha}")

    preflight_receipt_path = artifact_dir / "preflight-receipt.json"
    receipt = {
        "commit": target_sha,
        "app": str(staged_app),
        "appAsarSha256": sha256_file(staged_app / ASAR_REL),
        "preflightReceipt": str(preflight_receipt_path) if preflight_receipt_path.is_file() else None,
        "reusedResourceMonitor": reuse_rm,
        "builtAt": utc_now(),
        "elapsedSeconds": round(time.monotonic() - started, 2),
        "steps": steps,
    }
    atomic_write_json(base_home / "last-build.json", receipt)
    print(json.dumps(receipt, indent=2))
    return 0


def cmd_deploy(args, config, *, built_receipt=None):
    check_stop_files(config)
    base_home = nightly_home(config)
    elora = config["elora"]
    app_path = Path(elora.get("appPath", DEFAULT_APP_PATH))

    if built_receipt is None and (not args.app or not args.commit):
        last_build = base_home / "last-build.json"
        if not last_build.is_file():
            raise RuntimeError("pass --app and --commit, or run `build` first")
        built_receipt = json.loads(last_build.read_text())

    staged_app = Path(args.app or built_receipt["app"])
    commit = args.commit or built_receipt["commit"]
    if not re.fullmatch(r"[0-9a-f]{40}", commit):
        raise RuntimeError(f"expected 40-char commit SHA, got: {commit}")
    if not staged_app.is_dir() or staged_app.is_symlink():
        raise RuntimeError(f"staged app missing or symlinked: {staged_app}")
    if not verify_codesign(staged_app):
        raise RuntimeError(f"staged app failed codesign verification: {staged_app}")

    worktree = base_home / "build-worktree"
    source_root = worktree if worktree.is_dir() else ROOT.parent
    embedded = app_commit_prefix(staged_app, source_root, config["node"])
    if not embedded or not commit.startswith(embedded):
        raise RuntimeError(f"staged app commit {embedded} does not match {commit}")

    host_mod = load_module("nightly_host", ROOT / "t3-nightly-macos-host.py")
    quiet_proof = host_mod.quiet(elora)

    if args.dry_run:
        print(json.dumps({
            "dryRun": True,
            "commit": commit,
            "stagedApp": str(staged_app),
            "appPath": str(app_path),
            "quietProof": quiet_proof,
        }, indent=2))
        return 0

    lock_fd = acquire_lock(config["artifactRoot"])
    try:
        prev_commit = app_commit_prefix(app_path, source_root, config["node"])
        prev_sha = sha256_file(app_path / ASAR_REL) if (app_path / ASAR_REL).is_file() else None
        deploy_env = build_env(config, source_root, base_home / "vite-cache")
        deploy_env.update(
            T3CODE_HOME=elora["baseDir"],
            T3CODE_DEPLOY_CODE_ONLY="1",
            T3CODE_IDLE_GATE_MODE="sqlite",
            T3CODE_PREPARED_APP=str(staged_app),
        )
        if elora.get("localActivityDir"):
            deploy_env["T3_LOCAL_ACTIVITY_DIR"] = elora["localActivityDir"]

        artifact_dir = base_home / "runs" / f"release-{uuid.uuid4().hex[:12]}"
        wait_seconds = str(getattr(args, "wait_seconds", 200))
        downtime_budget = str(getattr(args, "downtime_budget", 240))
        step = run_step(
            "guarded live swap",
            [
                "/bin/bash",
                str(ROOT / "launch-t3-code-macos.sh"),
                "--skip-build",
                "--source-root", str(source_root),
                "--expected-branch", "HEAD",
                "--expected-commit", commit,
                "--backup-root", elora["backupRoot"],
                "--artifact-dir", str(artifact_dir),
                "--app-path", str(app_path),
                "--t3-home", elora["baseDir"],
                "--arch", "arm64",
                "--wait-seconds", wait_seconds,
                "--downtime-budget", downtime_budget,
            ],
            cwd=source_root,
            env=deploy_env,
            nice=False,
        )
        health = check_live_health(3773, elora.get("environmentId"))
        if not health.get("healthy"):
            raise RuntimeError("live app failed post-deploy health check")
        apfs_marker = Path(elora["backupRoot"]) / "latest-apfs-rollback.json"
        rollback_info = json.loads(apfs_marker.read_text()) if apfs_marker.is_file() else {}
        receipt = {
            "commit": commit,
            "appPath": str(app_path),
            "appAsarSha256": sha256_file(app_path / ASAR_REL),
            "previousCommit": prev_commit,
            "previousApp": rollback_info.get("previous_app"),
            "previousAsarSha256": prev_sha,
            "backupDir": rollback_info.get("directory"),
            "deployedAt": utc_now(),
            "elapsedSeconds": step["elapsedSeconds"],
            "health": health,
        }
        atomic_write_json(base_home / "last-release.json", receipt)
        print(json.dumps(receipt, indent=2))
        return 0
    finally:
        os.close(lock_fd)


def _renamex_swap(path_a, path_b):
    lib = ctypes.CDLL("/usr/lib/libSystem.B.dylib", use_errno=True)
    fn = lib.renamex_np
    fn.argtypes = [ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint32]
    fn.restype = ctypes.c_int
    RENAME_SWAP = 2
    if fn(os.fsencode(path_a), os.fsencode(path_b), RENAME_SWAP) != 0:
        err = ctypes.get_errno()
        raise OSError(err, os.strerror(err))


def _stop_t3_app(app_path, port=3773):
    plist = plistlib.loads((Path(app_path) / "Contents/Info.plist").read_bytes())
    exe = str(Path(app_path) / "Contents/MacOS" / plist["CFBundleExecutable"])
    ps_out = subprocess.check_output(["/bin/ps", "-axo", "pid=,ppid=,command="], text=True)
    pids = []
    for line in ps_out.splitlines():
        parts = line.strip().split(None, 2)
        if len(parts) == 3 and parts[2].startswith(exe):
            if " --type=" not in parts[2] and " --process-type=" not in parts[2]:
                pids.append(int(parts[0]))
    for pid in pids:
        try:
            os.kill(pid, signal.SIGTERM)
        except ProcessLookupError:
            pass
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        alive = []
        for pid in pids:
            try:
                os.kill(pid, 0)
                alive.append(pid)
            except ProcessLookupError:
                pass
        if not alive:
            break
        time.sleep(0.5)
    for pid in pids:
        try:
            os.kill(pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
    # Wait briefly for port to release.
    port_deadline = time.monotonic() + 5
    while time.monotonic() < port_deadline:
        res = subprocess.run(["/usr/sbin/lsof", "-nP", "-t", f"-iTCP:{port}", "-sTCP:LISTEN"],
                             capture_output=True, text=True)
        if not res.stdout.strip():
            return
        time.sleep(0.5)
    raise RuntimeError(f"port {port} remained occupied during rollback")


def _launch_t3_app(app_path, elora, port=3773):
    clean_env = {
        k: v for k, v in os.environ.items()
        if not k.startswith(("T3CODE_", "VITE_"))
        and k not in ("ELECTRON_RUN_AS_NODE", "NODE_OPTIONS", "T3_LOCAL_ACTIVITY_DIR")
    }
    cmd = [
        "/usr/bin/open", "-g", "-n", "-a", str(app_path),
        "--env", f"T3CODE_HOME={elora['baseDir']}",
        "--env", f"T3CODE_PORT={port}",
        "--env", "T3CODE_BACKGROUND_LAUNCH=1",
    ]
    if elora.get("localActivityDir"):
        cmd.extend(["--env", f"T3_LOCAL_ACTIVITY_DIR={elora['localActivityDir']}"])
    subprocess.run(cmd, env=clean_env, check=True, timeout=15)


def resolve_rollback_target(config, manifest_path=None):
    base_home = nightly_home(config)
    elora = config["elora"]
    candidates = []
    if manifest_path:
        candidates.append(Path(manifest_path))
    else:
        candidates.extend([
            base_home / "last-release.json",
            Path(elora["backupRoot"]) / "latest-apfs-rollback.json",
        ])
    for path in candidates:
        if not path.is_file():
            continue
        data = json.loads(path.read_text())
        prev_app = data.get("previousApp") or data.get("previous_app")
        if prev_app:
            return {
                "source": str(path),
                "previousApp": Path(prev_app),
                "previousAsarSha256": data.get("previousAsarSha256"),
                "previousCommit": data.get("previousCommit"),
            }
    raise RuntimeError("no verified rollback manifest found")


def cmd_rollback(args, config):
    check_stop_files(config)
    started = time.monotonic()
    elora = config["elora"]
    app_path = Path(elora.get("appPath", DEFAULT_APP_PATH))
    target = resolve_rollback_target(config, args.manifest)
    prev_app = target["previousApp"]

    if prev_app.is_symlink() or not prev_app.is_dir():
        raise RuntimeError(f"previous app missing or symlinked: {prev_app}")
    if not (prev_app / ASAR_REL).is_file():
        raise RuntimeError(f"previous app archive missing: {prev_app / ASAR_REL}")
    actual_prev_sha = sha256_file(prev_app / ASAR_REL)
    if target["previousAsarSha256"] and actual_prev_sha != target["previousAsarSha256"]:
        raise RuntimeError("previous app checksum does not match rollback receipt")
    if not verify_codesign(prev_app):
        raise RuntimeError(f"previous app failed deep strict signature verification: {prev_app}")

    if not args.force_emergency:
        host_mod = load_module("nightly_host", ROOT / "t3-nightly-macos-host.py")
        host_mod.quiet(elora)

    if args.dry_run:
        print(json.dumps({
            "dryRun": True,
            "appPath": str(app_path),
            "previousApp": str(prev_app),
            "previousAsarSha256": actual_prev_sha,
            "manifest": target["source"],
        }, indent=2))
        return 0

    lock_fd = acquire_lock(config["artifactRoot"])
    try:
        _stop_t3_app(app_path, port=3773)
        _renamex_swap(app_path, prev_app)
        if sha256_file(app_path / ASAR_REL) != actual_prev_sha:
            raise RuntimeError("restored app checksum mismatch after swap")
        _launch_t3_app(app_path, elora, port=3773)
        rollback_wait = getattr(args, "wait_seconds", 200)
        deadline = time.monotonic() + rollback_wait
        health = {"healthy": False}
        while time.monotonic() < deadline:
            health = check_live_health(3773, elora.get("environmentId"))
            if health.get("healthy"):
                break
            time.sleep(1)
        if not health.get("healthy"):
            raise RuntimeError(f"rolled-back app did not become healthy within {rollback_wait}s")
        receipt = {
            "status": "rolled-back",
            "appPath": str(app_path),
            "restoredAsarSha256": actual_prev_sha,
            "failedAppRetainedAt": str(prev_app),
            "rolledBackAt": utc_now(),
            "elapsedSeconds": round(time.monotonic() - started, 2),
            "health": health,
        }
        atomic_write_json(nightly_home(config) / "last-rollback.json", receipt)
        print(json.dumps(receipt, indent=2))
        return 0
    finally:
        os.close(lock_fd)


def build_parser():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", default=str(DEFAULT_CONFIG), help="Path to private t3-nightly config.json")
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("status", help="Show live build, quiet-hold state, cache state, and rollback target")

    p_build = sub.add_parser("build", help="Incremental cached build, focused checks, dir package, and local sign")
    p_build.add_argument("--ref", help="Git ref or commit SHA (default: config branch)")
    p_build.add_argument("--full-lint", action="store_true", help="Run full-repo lint instead of scoped changed-file lint")
    p_build.add_argument("--full-tests", action="store_true", help="Run full cached test suite instead of focused tests")
    p_build.add_argument("--skip-tests", action="store_true", help="Skip tests during build (emergency packaging only)")
    p_build.add_argument("--dry-run", action="store_true", help="Print build plan without running commands")

    p_deploy = sub.add_parser("deploy", help="Guarded swap of a staged .app onto Elora")
    p_deploy.add_argument("--app", help="Path to staged .app (default: last-build.json)")
    p_deploy.add_argument("--commit", help="Exact 40-char commit SHA (default: last-build.json)")
    p_deploy.add_argument("--wait-seconds", type=int, default=200, help="Health wait timeout in seconds (default: 200)")
    p_deploy.add_argument("--downtime-budget", type=int, default=240, help="Stop-to-healthy budget in seconds (default: 240)")
    p_deploy.add_argument("--dry-run", action="store_true", help="Verify guards and candidate without swapping")

    p_rel = sub.add_parser("release", help="Build + guarded deploy in one command")
    p_rel.add_argument("--ref", help="Git ref or commit SHA (default: config branch)")
    p_rel.add_argument("--full-lint", action="store_true")
    p_rel.add_argument("--full-tests", action="store_true")
    p_rel.add_argument("--skip-tests", action="store_true")
    p_rel.add_argument("--wait-seconds", type=int, default=200)
    p_rel.add_argument("--downtime-budget", type=int, default=240)
    p_rel.add_argument("--dry-run", action="store_true")

    p_rb = sub.add_parser("rollback", help="One-command verified rollback to previous APFS-cloned app")
    p_rb.add_argument("--manifest", help="Explicit rollback manifest path")
    p_rb.add_argument("--wait-seconds", type=int, default=200, help="Health wait timeout after rollback (default: 200)")
    p_rb.add_argument("--force-emergency", action="store_true", help="Skip quiet-hold check during an active outage")
    p_rb.add_argument("--dry-run", action="store_true", help="Verify rollback bundle without swapping")

    return parser


def main(argv=None):
    args = build_parser().parse_args(argv)
    config = load_config(args.config)
    if args.command == "status":
        return cmd_status(args, config)
    if args.command == "build":
        return cmd_build(args, config)
    if args.command == "deploy":
        return cmd_deploy(args, config)
    if args.command == "release":
        if args.dry_run:
            cmd_build(args, config)
            return 0
        cmd_build(args, config)
        args.app = None
        args.commit = None
        return cmd_deploy(args, config)
    if args.command == "rollback":
        return cmd_rollback(args, config)
    raise RuntimeError(f"unknown command: {args.command}")


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as error:
        print(f"t3-release-elora: {error}", file=sys.stderr)
        sys.exit(1)
