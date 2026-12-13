#!/usr/bin/env python3
"""One-command local T3 Code installer for Elora.

Verifies the prepared bundle -> waits up to 60s for active turns (held/queued never block;
reports running chats and Christine's activity) -> swaps via launch-t3-code-macos.sh ->
runs post-install continuity checks with automatic rollback on failure -> resumes any
interrupted turns via macos-release-supervisor.py (or lists them clearly if held).
"""
import argparse
import contextlib
import datetime as dt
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
import time
import uuid
from zoneinfo import ZoneInfo

sys.dont_write_bytecode = True

SCRIPTS_DIR = Path(__file__).resolve().parent
REPO_ROOT = SCRIPTS_DIR.parent
CENTRAL = ZoneInfo("America/Chicago")
ASAR_REL = Path("Contents/Resources/app.asar")
DEFAULT_APP_PATH = Path("/Applications/T3 Code (Alpha).app")
DEFAULT_T3_HOME = Path.home() / ".t3"
DEFAULT_BACKUP_ROOT = Path.home() / "T3-Backups/nightly-elora"
DEFAULT_STOP_DIR = Path.home() / "Codex_Workroom/task_evidence/otis-control"
DEFAULT_RUNTIME_ADAPTER = Path.home() / "Codex_Workroom/Automation_Harnesses/nightly_maintenance"
DEFAULT_LAST_BUILD = Path.home() / ".local/share/t3-nightly/last-build.json"
DEFAULT_RUNS_ROOT = Path.home() / ".local/share/t3-nightly/install-runs"


def now_central():
    return dt.datetime.now(CENTRAL).isoformat(timespec="seconds")


def sha256_file(path):
    digest = hashlib.sha256()
    with Path(path).open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def digest_str(value):
    return hashlib.sha256(str(value).encode()).hexdigest()


def embedded_commit_prefix(app_path):
    asar = Path(app_path) / ASAR_REL
    raw = asar.read_bytes()
    matches = re.findall(rb'"t3codeCommitHash"\s*:\s*"([0-9a-fA-F]{12,40})"', raw)
    if len(matches) != 1:
        raise RuntimeError(f"expected 1 embedded t3codeCommitHash in {asar}, found {len(matches)}")
    return matches[0].decode().lower()


def verify_codesign(app_path):
    res = subprocess.run(
        ["/usr/bin/codesign", "--verify", "--deep", "--strict", str(app_path)],
        capture_output=True,
        text=True,
    )
    if res.returncode != 0:
        raise RuntimeError(f"codesign --verify --deep --strict failed for {app_path}")


def check_stop_controls(stop_dir):
    stop_dir = Path(stop_dir)
    for name in ("STOP-ALL", "STOP-t3-nightly-sync"):
        if os.path.lexists(stop_dir / name):
            raise RuntimeError(f"STOP control present: {stop_dir / name}")


def resolve_prepared_bundle(args):
    """Resolve prepared .app path, full 40-char commit, and expected ASAR SHA-256."""
    receipt = {}
    build_dir = None
    if args.build_dir:
        build_dir = Path(args.build_dir).resolve()
        receipt_path = build_dir / "build-receipt.json"
        if receipt_path.is_file():
            receipt = json.loads(receipt_path.read_text())
    elif not args.app and DEFAULT_LAST_BUILD.is_file():
        receipt = json.loads(DEFAULT_LAST_BUILD.read_text())

    app_path = Path(args.app).resolve() if args.app else None
    if app_path is None:
        if receipt.get("app"):
            app_path = Path(receipt["app"]).resolve()
        elif build_dir is not None:
            extracted = build_dir / "extracted"
            apps = [p for p in extracted.iterdir() if p.is_dir() and p.name.endswith(".app")] if extracted.is_dir() else []
            if len(apps) == 1:
                app_path = apps[0].resolve()
    if app_path is None or not app_path.is_dir() or app_path.is_symlink():
        raise RuntimeError("prepared .app bundle not found; pass --build-dir or --app")

    commit = (args.commit or receipt.get("commit") or "").strip().lower()
    if not re.fullmatch(r"[0-9a-f]{40}", commit):
        raise RuntimeError(f"expected 40-character commit SHA, got {commit!r}")

    expected_sha = (args.asar_sha256 or receipt.get("appAsarSha256") or "").strip().lower() or None
    return app_path, commit, expected_sha, receipt


def verify_prepared_bundle(app_path, expected_commit, expected_sha=None):
    asar = app_path / ASAR_REL
    if not asar.is_file() or asar.is_symlink():
        raise RuntimeError(f"missing app.asar inside {app_path}")
    plist = plistlib.loads((app_path / "Contents/Info.plist").read_bytes())
    version = plist.get("CFBundleShortVersionString", "unknown")
    actual_sha = sha256_file(asar)
    if expected_sha and actual_sha != expected_sha:
        raise RuntimeError(f"app.asar SHA-256 mismatch: {actual_sha} != {expected_sha}")
    embedded = embedded_commit_prefix(app_path)
    if not expected_commit.startswith(embedded):
        raise RuntimeError(f"embedded commit {embedded} does not match expected {expected_commit}")
    verify_codesign(app_path)
    return {
        "app": str(app_path),
        "version": version,
        "commit": expected_commit,
        "embeddedCommit": embedded,
        "appAsarSha256": actual_sha,
    }


def _connect_ro(db_path):
    uri = Path(db_path).resolve().as_uri() + "?mode=ro"
    conn = sqlite3.connect(uri, uri=True, timeout=10)
    conn.execute("PRAGMA query_only=ON")
    return conn


def capture_continuity_baseline(t3_home, app_bundle_info, port):
    """Capture read-only continuity counts and hashes before swap (no chat text/secrets)."""
    userdata = Path(t3_home) / "userdata"
    env_id = (userdata / "environment-id").read_text().strip()
    db_path = userdata / "statev2.sqlite"
    data = {
        "capturedAtCentral": now_central(),
        "t3Home": str(Path(t3_home).resolve()),
        "port": port,
        "environmentId": env_id,
        "target": app_bundle_info,
        "hasV2Db": db_path.is_file(),
    }
    orla_path = userdata / "orla-thread.json"
    orla_id = json.loads(orla_path.read_text()).get("threadId") if orla_path.is_file() else None
    data["orlaDigest"] = digest_str(orla_id) if orla_id else None

    if db_path.is_file():
        with contextlib.closing(_connect_ro(db_path)) as db:
            db.execute("BEGIN")
            tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
            if "orchestration_v2_projection_threads" in tables:
                live_ids = {
                    digest_str(r[0])
                    for r in db.execute(
                        "SELECT thread_id FROM orchestration_v2_projection_threads WHERE deleted_at IS NULL"
                    )
                }
                data["threadDigests"] = sorted(live_ids)
                if "orchestration_v2_projection_messages" in tables:
                    msg_counts = {
                        digest_str(t): n
                        for t, n in db.execute(
                            "SELECT thread_id, count(*) FROM orchestration_v2_projection_messages GROUP BY thread_id"
                        )
                        if digest_str(t) in live_ids
                    }
                    data["messageCounts"] = msg_counts
            if "effect_sql_migrations" in tables:
                row = db.execute("SELECT COUNT(*), MAX(migration_id) FROM effect_sql_migrations").fetchone()
                data["migrationCount"] = row[0]
                data["migrationMax"] = row[1]

    settings_path = userdata / "settings.json"
    if settings_path.is_file():
        settings = json.loads(settings_path.read_text())
        data["defaultModel"] = (settings.get("defaultModelSelection") or {}).get("model")
        data["enabledProviders"] = sorted(
            k for k, v in (settings.get("providerInstances") or {}).items()
            if isinstance(v, dict) and v.get("enabled") is True
        )
    return data


def verify_postinstall(baseline_path, app_path):
    """Post-install continuity & health check called by launch-t3-code-macos.sh before accepting."""
    baseline = json.loads(Path(baseline_path).read_text())
    target = baseline["target"]
    app = Path(app_path)
    actual_sha = sha256_file(app / ASAR_REL)
    if actual_sha != target["appAsarSha256"]:
        raise RuntimeError(f"installed app.asar SHA mismatch: {actual_sha} != {target['appAsarSha256']}")
    embedded = embedded_commit_prefix(app)
    if not target["commit"].startswith(embedded):
        raise RuntimeError(f"installed embedded commit {embedded} != {target['commit']}")
    verify_codesign(app)

    port = int(baseline["port"])
    conn = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    try:
        for route in ("/api/health", "/.well-known/t3/environment", "/api/auth/session"):
            conn.request("GET", route)
            resp = conn.getresponse()
            body = resp.read(65536)
            if resp.status != 200:
                raise RuntimeError(f"post-install check failed: {route} returned HTTP {resp.status}")
            if route == "/.well-known/t3/environment":
                info = json.loads(body)
                if info.get("environmentId") != baseline["environmentId"]:
                    raise RuntimeError("post-install environmentId mismatch")
    finally:
        conn.close()

    after = capture_continuity_baseline(baseline["t3Home"], target, port)
    if baseline.get("threadDigests"):
        before_ids = set(baseline["threadDigests"])
        after_ids = set(after.get("threadDigests") or [])
        if not before_ids.issubset(after_ids):
            raise RuntimeError(f"missing {len(before_ids - after_ids)} pre-install chat(s) after update")
    if baseline.get("messageCounts"):
        after_counts = after.get("messageCounts") or {}
        drops = sum(1 for k, n in baseline["messageCounts"].items() if after_counts.get(k, 0) < n)
        if drops:
            raise RuntimeError(f"{drops} chat(s) lost messages after update")
    if baseline.get("orlaDigest") and baseline["orlaDigest"] not in set(after.get("threadDigests") or []):
        raise RuntimeError("Orla thread missing after update")
    if baseline.get("migrationMax") is not None and (after.get("migrationMax") or 0) < baseline["migrationMax"]:
        raise RuntimeError("SQLite migration ledger regressed after update")
    if baseline.get("defaultModel") and after.get("defaultModel") != baseline["defaultModel"]:
        raise RuntimeError("defaultModelSelection changed after update")
    for prov in baseline.get("enabledProviders") or []:
        if prov not in set(after.get("enabledProviders") or []):
            raise RuntimeError(f"provider {prov} disabled after update")

    print(
        f"PASS post-install checks: commit={embedded}, chats={len(after.get('threadDigests') or [])}, "
        f"migrations={after.get('migrationMax')}, health=200",
        flush=True,
    )
    return 0


def summarize_interrupted_recovery(run_dir, manifest_path):
    """Resume any interrupted active turns via macos-release-supervisor.py and summarize."""
    captured_path = run_dir / "host-running-before.json"
    if not captured_path.is_file():
        return {"interruptedCount": 0, "resumed": [], "notResumed": []}
    captured = json.loads(captured_path.read_text())
    active_runs = [r for r in captured.get("runs", []) if r.get("status") != "queued"]
    if not active_runs:
        return {"interruptedCount": 0, "resumed": [], "notResumed": []}

    recovery_log = run_dir / "host-recovery.log"
    res = subprocess.run(
        ["/usr/bin/python3", str(SCRIPTS_DIR / "macos-release-supervisor.py"), "recover-host", str(manifest_path)],
        capture_output=True,
        text=True,
    )
    recovery_log.write_text((res.stdout or "") + (res.stderr or ""))

    resumed = []
    not_resumed = []
    result_path = run_dir / "host-recovery-result.json"
    if result_path.is_file():
        data = json.loads(result_path.read_text())
        for row in data.get("runs", []):
            status = row.get("status")
            if status == "skipped":
                continue
            entry = {
                "threadId": row.get("threadId"),
                "runId": row.get("runId"),
                "title": row.get("title"),
                "status": status,
            }
            if status in ("acknowledged", "observed"):
                entry["continuationRunId"] = row.get("continuationRunId") or (row.get("receipt") or {}).get("runId")
                resumed.append(entry)
            else:
                entry["reason"] = row.get("reason") or "automatic resume unavailable"
                not_resumed.append(entry)
    else:
        reason = (res.stderr or res.stdout or f"recover-host exited {res.returncode}").strip()
        for row in active_runs:
            not_resumed.append(
                {
                    "threadId": row.get("threadId"),
                    "runId": row.get("runId"),
                    "title": row.get("title"),
                    "status": "held",
                    "reason": reason,
                }
            )
    return {
        "interruptedCount": len(active_runs),
        "resumed": resumed,
        "notResumed": not_resumed,
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--verify-postinstall", type=Path, help=argparse.SUPPRESS)
    parser.add_argument("--build-dir", type=Path, help="Build directory containing build-receipt.json and extracted/*.app")
    parser.add_argument("--app", type=Path, help="Explicit path to prepared .app bundle")
    parser.add_argument("--commit", help="Expected 40-character commit SHA")
    parser.add_argument("--branch", default="HEAD", help="Expected branch in --source-root (default: HEAD)")
    parser.add_argument("--source-root", type=Path, default=REPO_ROOT, help="Git checkout matching --commit")
    parser.add_argument("--asar-sha256", help="Expected app.asar SHA-256")
    parser.add_argument("--app-path", type=Path, default=DEFAULT_APP_PATH, help="Target installed app path")
    parser.add_argument("--t3-home", type=Path, default=DEFAULT_T3_HOME, help="T3 home directory")
    parser.add_argument("--backup-root", type=Path, default=DEFAULT_BACKUP_ROOT, help="Backup root directory")
    parser.add_argument("--preflight-cache-dir", type=Path, help="Build-time preflight receipt cache dir")
    parser.add_argument("--runs-root", type=Path, default=DEFAULT_RUNS_ROOT, help="Install run receipts dir")
    parser.add_argument("--stop-dir", type=Path, default=DEFAULT_STOP_DIR, help="STOP control directory")
    parser.add_argument("--runtime-adapter-dir", type=Path, default=DEFAULT_RUNTIME_ADAPTER, help="T3Runtime adapter dir")
    parser.add_argument("--port", type=int, default=3773, help="T3 server port")
    parser.add_argument("--max-idle-wait", type=int, default=60, help="Max seconds to wait for active turns (default: 60)")
    parser.add_argument("--poll-interval", type=int, default=5, help="Idle poll interval seconds (default: 5)")
    parser.add_argument("--wait-seconds", type=int, default=180, help="Post-swap health timeout seconds")
    parser.add_argument("--downtime-budget", type=int, default=240, help="Live stop-to-healthy budget seconds")
    parser.add_argument("--allow-live-preflight", action="store_true", help="Allow running 18 GB DB preflight if cache misses")
    parser.add_argument("--dry-run-until-stop", action="store_true", help="Rehearse verify, preflight, idle gate, staging, and backup; stop before quitting T3")
    parser.add_argument("--allow-busy-dry-run", action="store_true", help="With --dry-run-until-stop, continue timing if active turns are present")
    args = parser.parse_args(argv)

    if args.verify_postinstall:
        return verify_postinstall(args.verify_postinstall, args.app_path)

    started = time.monotonic()
    started_central = now_central()
    check_stop_controls(args.stop_dir)

    app_bundle, commit, expected_sha, _ = resolve_prepared_bundle(args)
    bundle_info = verify_prepared_bundle(app_bundle, commit, expected_sha)
    print(
        f"[{now_central()}] Verified prepared bundle: version={bundle_info['version']} "
        f"commit={bundle_info['embeddedCommit']} sha256={bundle_info['appAsarSha256'][:12]}",
        flush=True,
    )

    run_id = f"install-{commit[:12]}-{dt.datetime.now(CENTRAL).strftime('%Y%m%d-%H%M%S')}-{uuid.uuid4().hex[:6]}"
    run_dir = (args.runs_root / run_id).resolve()
    run_dir.mkdir(mode=0o700, parents=True, exist_ok=True)
    artifact_dir = run_dir / "artifacts"

    baseline = capture_continuity_baseline(args.t3_home, bundle_info, args.port)
    baseline_path = run_dir / "baseline.json"
    baseline_path.write_text(json.dumps(baseline, indent=2) + "\n")
    os.chmod(baseline_path, 0o600)

    # Prepare supervisor manifest so launch-t3-code-macos.sh captures active turns before stop
    # and we can automatically resume eligible interrupted turns after swap.
    manifest_path = run_dir / "recovery-manifest.json"
    manifest = {
        "releaseId": run_id,
        "stopDirectory": str(args.stop_dir),
        "automationId": "t3-fast-install",
        "runtimeAdapterDirectory": str(args.runtime_adapter_dir),
        "resumeInterrupted": True,
    }
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n")
    os.chmod(manifest_path, 0o600)

    post_guard_wrapper = run_dir / "post-guard.py"
    post_guard_wrapper.write_text(
        f"#!/usr/bin/env python3\n"
        f"import subprocess, sys\n"
        f"sys.exit(subprocess.call([sys.executable, {str(Path(__file__).resolve())!r}, "
        f"'--verify-postinstall', {str(baseline_path)!r}, '--app-path', {str(args.app_path)!r}]))\n"
    )
    os.chmod(post_guard_wrapper, 0o700)

    source_root = args.source_root.resolve()
    branch = args.branch
    if branch == "HEAD":
        branch = subprocess.check_output(
            ["/usr/bin/git", "-C", str(source_root), "rev-parse", "--abbrev-ref", "HEAD"],
            text=True,
        ).strip()

    cmd = [
        "/bin/bash",
        str(SCRIPTS_DIR / "launch-t3-code-macos.sh"),
        "--skip-build",
        "--source-root", str(source_root),
        "--expected-branch", branch,
        "--expected-commit", commit,
        "--backup-root", str(args.backup_root.resolve()),
        "--artifact-dir", str(artifact_dir),
        "--app-path", str(args.app_path.resolve()),
        "--t3-home", str(args.t3_home.resolve()),
        "--port", str(args.port),
        "--arch", "arm64",
        "--max-idle-wait", str(args.max_idle_wait),
        "--poll-interval", str(args.poll_interval),
        "--wait-seconds", str(args.wait_seconds),
        "--downtime-budget", str(args.downtime_budget),
    ]
    if args.preflight_cache_dir:
        cmd.extend(["--preflight-cache-dir", str(args.preflight_cache_dir.resolve())])
    if not args.allow_live_preflight:
        cmd.append("--require-preflight-cache")
    if args.dry_run_until_stop:
        cmd.append("--dry-run-until-stop")
        if args.allow_busy_dry_run:
            cmd.append("--allow-busy-dry-run")

    env = dict(os.environ)
    env.update(
        T3CODE_PREPARED_APP=str(app_bundle),
        T3CODE_DEPLOY_CODE_ONLY="1",
        T3CODE_IDLE_GATE_MODE="sqlite",
        T3CODE_WAIT_FOR_IDLE="1",
        T3CODE_POSTINSTALL_GUARD=str(post_guard_wrapper),
        PYTHONDONTWRITEBYTECODE="1",
    )
    if not args.dry_run_until_stop and (args.runtime_adapter_dir / "t3_runtime.py").is_file():
        env["T3CODE_RELEASE_RECOVERY_MANIFEST"] = str(manifest_path)

    print(
        f"[{now_central()}] Running launcher (max_idle_wait={args.max_idle_wait}s, "
        f"require_preflight_cache={not args.allow_live_preflight}, "
        f"free_gib={shutil.disk_usage('/Applications').free / 2**30:.2f})",
        flush=True,
    )
    launcher_res = subprocess.run(cmd, cwd=source_root, env=env)
    if launcher_res.returncode != 0:
        elapsed = round(time.monotonic() - started, 2)
        result = {
            "status": "FAILED",
            "startedAtCentral": started_central,
            "finishedAtCentral": now_central(),
            "elapsedSeconds": elapsed,
            "launcherExit": launcher_res.returncode,
            "bundle": bundle_info,
            "runDir": str(run_dir),
        }
        (run_dir / "install-result.json").write_text(json.dumps(result, indent=2) + "\n")
        print(f"[{now_central()}] FAILED after {elapsed}s (launcher exit {launcher_res.returncode}). Automatic rollback handled by launcher.", file=sys.stderr)
        return launcher_res.returncode

    recovery_summary = {"interruptedCount": 0, "resumed": [], "notResumed": []}
    if not args.dry_run_until_stop:
        recovery_summary = summarize_interrupted_recovery(run_dir, manifest_path)

    elapsed = round(time.monotonic() - started, 2)
    result = {
        "status": "DRY_RUN_OK" if args.dry_run_until_stop else "INSTALLED",
        "startedAtCentral": started_central,
        "finishedAtCentral": now_central(),
        "elapsedSeconds": elapsed,
        "withinFourMinutes": elapsed <= 240.0,
        "bundle": bundle_info,
        "runDir": str(run_dir),
        "interruptedTurns": recovery_summary,
    }
    (run_dir / "install-result.json").write_text(json.dumps(result, indent=2) + "\n")

    print(
        f"[{now_central()}] {result['status']} in {elapsed:.1f}s "
        f"(<=4 min target: {result['withinFourMinutes']})",
        flush=True,
    )
    if recovery_summary["interruptedCount"]:
        print(
            f"Interrupted turns: {recovery_summary['interruptedCount']} total, "
            f"{len(recovery_summary['resumed'])} auto-resumed, "
            f"{len(recovery_summary['notResumed'])} need attention:",
            flush=True,
        )
        for item in recovery_summary["resumed"]:
            print(f"  RESUMED: \"{item['title']}\" (thread={item['threadId'][:8]}, run={item['runId']} -> {item.get('continuationRunId')})", flush=True)
        for item in recovery_summary["notResumed"]:
            print(f"  NOT RESUMED: \"{item['title']}\" (thread={item['threadId'][:8]}, run={item['runId']}) — {item['reason']}", flush=True)
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        print(f"install-t3-elora.py: {exc}", file=sys.stderr)
        sys.exit(1)
