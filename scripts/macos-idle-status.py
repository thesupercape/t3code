#!/usr/bin/env python3
"""Read-only status reporter for T3 Code install waits.

Reports active non-queued runs (chat title, thread/run IDs, status, provider, elapsed time),
blocking runtime requests, non-blocking held/queued counts, and Christine's HID activity.
Never opens the live SQLite database read-write and never prints message text or secrets.
"""
import argparse
from contextlib import closing
import datetime as dt
import json
from pathlib import Path
import re
import sqlite3
import subprocess
import sys

ACTIVE_BLOCKING_STATUSES = ("preparing", "starting", "running", "waiting")
TERMINAL_OR_NONBLOCKING = (
    "completed",
    "interrupted",
    "failed",
    "cancelled",
    "rolled_back",
    "queued",
)


def hid_idle_seconds():
    """Return macOS keyboard/mouse idle seconds, or None if unavailable."""
    try:
        out = subprocess.check_output(
            ["/usr/sbin/ioreg", "-c", "IOHIDSystem"],
            text=True,
            timeout=5,
            stderr=subprocess.DEVNULL,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    values = re.findall(r'"HIDIdleTime"\s*=\s*(\d+)', out)
    if not values:
        return None
    return min(int(v) for v in values) // 10**9


def _sanitize_title(raw):
    if not isinstance(raw, str):
        return "(untitled chat)"
    collapsed = " ".join(raw.split())
    if not collapsed:
        return "(untitled chat)"
    return collapsed[:77] + "..." if len(collapsed) > 80 else collapsed


def _elapsed_seconds(iso_text, now_utc):
    if not isinstance(iso_text, str) or not iso_text:
        return None
    try:
        started = dt.datetime.fromisoformat(iso_text.replace("Z", "+00:00"))
        return max(0, int((now_utc - started).total_seconds()))
    except ValueError:
        return None


def _connect_ro(db_path):
    db_path = Path(db_path).resolve()
    uri = db_path.as_uri() + "?mode=ro"
    try:
        conn = sqlite3.connect(uri, uri=True, timeout=5)
        conn.execute("PRAGMA query_only=ON")
        conn.execute("SELECT 1 FROM sqlite_master LIMIT 1").fetchone()
        return conn
    except sqlite3.Error:
        if Path(str(db_path) + "-wal").exists() or Path(str(db_path) + "-shm").exists():
            raise
        conn = sqlite3.connect(db_path.as_uri() + "?immutable=1", uri=True, timeout=5)
        conn.execute("PRAGMA query_only=ON")
        return conn


def inspect_status(t3_home, *, include_hid=True):
    """Inspect T3 Code state read-only and return structured wait/activity status."""
    home = Path(t3_home)
    userdata = home / "userdata"
    db_path = userdata / "statev2.sqlite"
    now_utc = dt.datetime.now(dt.timezone.utc)
    idle_sec = hid_idle_seconds() if include_hid else None
    christine_active = (idle_sec is not None and idle_sec < 120)

    report = {
        "checkedAt": now_utc.isoformat(timespec="seconds"),
        "busy": False,
        "runningTurns": [],
        "blockingRequests": [],
        "queuedCount": 0,
        "heldCount": 0,
        "hidIdleSeconds": idle_sec,
        "christineActive": christine_active,
    }

    if not db_path.is_file():
        return report

    with closing(_connect_ro(db_path)) as db:
        db.execute("BEGIN")
        tables = {
            row[0]
            for row in db.execute("SELECT name FROM sqlite_master WHERE type='table'")
        }
        if "orchestration_v2_projection_runs" in tables:
            threads = {}
            if "orchestration_v2_projection_threads" in tables:
                for thread_id, raw in db.execute(
                    "SELECT thread_id, payload_json FROM orchestration_v2_projection_threads"
                ):
                    try:
                        threads[thread_id] = json.loads(raw)
                    except ValueError:
                        threads[thread_id] = {}

            rows = db.execute(
                "SELECT run_id, thread_id, status, payload_json "
                "FROM orchestration_v2_projection_runs "
                "WHERE status IS NULL OR status NOT IN ('completed','interrupted','failed','cancelled','rolled_back')"
            ).fetchall()
            for run_id, thread_id, status, raw in rows:
                try:
                    payload = json.loads(raw) if raw else {}
                except ValueError:
                    payload = {}
                if status == "queued":
                    report["queuedCount"] += 1
                    if payload.get("queueHeld") is True:
                        report["heldCount"] += 1
                    continue
                thread = threads.get(thread_id) or {}
                started_at = payload.get("startedAt") or payload.get("createdAt")
                human_ids = []
                if "orchestration_v2_projection_messages" in tables:
                    human_ids = [
                        r[0]
                        for r in db.execute(
                            "SELECT message_id FROM orchestration_v2_projection_messages "
                            "WHERE thread_id=? AND role='user' ORDER BY created_at, message_id",
                            (thread_id,),
                        )
                    ]
                report["runningTurns"].append(
                    {
                        "runId": run_id,
                        "threadId": thread_id,
                        "projectId": thread.get("projectId"),
                        "title": _sanitize_title(thread.get("title")),
                        "status": status or "unknown",
                        "providerInstanceId": payload.get("providerInstanceId")
                        or thread.get("providerInstanceId"),
                        "startedAt": started_at,
                        "elapsedSeconds": _elapsed_seconds(started_at, now_utc),
                        "userMessageIds": human_ids,
                    }
                )

        if "orchestration_v2_projection_runtime_requests" in tables:
            threads = threads if "orchestration_v2_projection_runs" in tables else {}
            req_rows = db.execute(
                "SELECT runtime_request_id, thread_id, payload_json "
                "FROM orchestration_v2_projection_runtime_requests "
                "WHERE status='pending' AND json_extract(payload_json,'$.responseCapability.type') IS NOT 'message'"
            ).fetchall()
            for req_id, thread_id, raw in req_rows:
                try:
                    payload = json.loads(raw) if raw else {}
                except ValueError:
                    payload = {}
                thread = threads.get(thread_id) or {}
                report["blockingRequests"].append(
                    {
                        "requestId": req_id,
                        "threadId": thread_id,
                        "title": _sanitize_title(thread.get("title")),
                        "kind": payload.get("kind") or "request",
                    }
                )

    report["busy"] = bool(report["runningTurns"] or report["blockingRequests"])
    return report


def format_status_line(report, *, waited_seconds=None, max_wait_seconds=None):
    """Format a concise human-readable wait status line with no secrets or chat text."""
    parts = []
    if waited_seconds is not None and max_wait_seconds is not None:
        parts.append(f"wait {waited_seconds}s/{max_wait_seconds}s")
    if report["runningTurns"]:
        descs = []
        for turn in report["runningTurns"]:
            age = (
                f"{turn['elapsedSeconds']}s"
                if turn.get("elapsedSeconds") is not None
                else "?"
            )
            prov = turn.get("providerInstanceId") or "agent"
            descs.append(
                f'"{turn["title"]}" ({turn["threadId"][:8]}, {turn["status"]}, {prov}, {age})'
            )
        parts.append(f"running={len(report['runningTurns'])}: " + "; ".join(descs))
    else:
        parts.append("running=0")
    if report["blockingRequests"]:
        reqs = [
            f'"{r["title"]}" ({r["threadId"][:8]}, {r["kind"]})'
            for r in report["blockingRequests"]
        ]
        parts.append(f"blockingRequests={len(reqs)}: " + "; ".join(reqs))
    if report["queuedCount"]:
        parts.append(
            f"queued={report['queuedCount']} (held={report['heldCount']}, non-blocking)"
        )
    idle_sec = report.get("hidIdleSeconds")
    if idle_sec is None:
        parts.append("Christine activity=unknown")
    elif report.get("christineActive"):
        parts.append(f"Christine active (last input {idle_sec}s ago)")
    else:
        parts.append(f"Christine idle ({idle_sec}s)")
    return " | ".join(parts)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--home", type=Path, default=Path.home() / ".t3")
    parser.add_argument("--json", action="store_true", dest="as_json")
    parser.add_argument("--no-hid", action="store_true")
    parser.add_argument("--waited", type=int, default=None)
    parser.add_argument("--max-wait", type=int, default=None)
    parser.add_argument("--write-json", type=Path, default=None)
    args = parser.parse_args()
    report = inspect_status(args.home, include_hid=not args.no_hid)
    if args.write_json:
        args.write_json.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        args.write_json.write_text(json.dumps(report, indent=2) + "\n")
    if args.as_json:
        print(json.dumps(report))
    else:
        print(
            format_status_line(
                report, waited_seconds=args.waited, max_wait_seconds=args.max_wait
            )
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
