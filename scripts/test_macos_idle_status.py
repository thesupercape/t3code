#!/usr/bin/env python3
"""Unit tests for macos-idle-status.py and fast-release preflight/wait rules."""
import importlib.util
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest

SCRIPTS = Path(__file__).resolve().parent


def load_script(name, filename):
    spec = importlib.util.spec_from_file_location(name, SCRIPTS / filename)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


idle_status = load_script("macos_idle_status", "macos-idle-status.py")
preflight = load_script("macos_release_preflight", "macos-release-preflight.py")


class MacosIdleStatusTests(unittest.TestCase):
    def _make_home(self, tmp):
        home = Path(tmp) / "t3-home"
        userdata = home / "userdata"
        userdata.mkdir(parents=True)
        db_path = userdata / "statev2.sqlite"
        with sqlite3.connect(db_path) as db:
            db.execute(
                "CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY, payload_json TEXT)"
            )
            db.execute(
                "CREATE TABLE orchestration_v2_projection_runs (run_id TEXT PRIMARY KEY, thread_id TEXT, status TEXT, payload_json TEXT)"
            )
            db.execute(
                "CREATE TABLE orchestration_v2_projection_messages (message_id TEXT PRIMARY KEY, thread_id TEXT, role TEXT, created_at TEXT)"
            )
            db.execute(
                "CREATE TABLE orchestration_v2_projection_runtime_requests (runtime_request_id TEXT PRIMARY KEY, thread_id TEXT, status TEXT, payload_json TEXT)"
            )
        return home, db_path

    def test_held_and_queued_runs_do_not_block_install(self):
        with tempfile.TemporaryDirectory(prefix="t3-idle-status-") as tmp:
            home, db_path = self._make_home(tmp)
            with sqlite3.connect(db_path) as db:
                db.execute(
                    "INSERT INTO orchestration_v2_projection_threads VALUES (?, ?)",
                    ("thread-it-ally", json.dumps({"id": "thread-it-ally", "title": "IT Ally AP"})),
                )
                db.execute(
                    "INSERT INTO orchestration_v2_projection_runs VALUES (?, ?, ?, ?)",
                    ("run-held", "thread-it-ally", "queued", json.dumps({"queueHeld": True})),
                )
                db.execute(
                    "INSERT INTO orchestration_v2_projection_runs VALUES (?, ?, ?, ?)",
                    ("run-queued", "thread-it-ally", "queued", json.dumps({"queueHeld": False})),
                )
            report = idle_status.inspect_status(home, include_hid=False)
            self.assertFalse(report["busy"])
            self.assertEqual(report["runningTurns"], [])
            self.assertEqual(report["queuedCount"], 2)
            self.assertEqual(report["heldCount"], 1)
            line = idle_status.format_status_line(report)
            self.assertIn("running=0", line)
            self.assertIn("queued=2 (held=1, non-blocking)", line)

    def test_running_turn_reports_chat_title_and_christine_activity(self):
        with tempfile.TemporaryDirectory(prefix="t3-idle-status-") as tmp:
            home, db_path = self._make_home(tmp)
            with sqlite3.connect(db_path) as db:
                db.execute(
                    "INSERT INTO orchestration_v2_projection_threads VALUES (?, ?)",
                    (
                        "thread-12345678-abcd",
                        json.dumps({"id": "thread-12345678-abcd", "title": "Hartlaub Monthly Close", "projectId": "proj-1"}),
                    ),
                )
                db.execute(
                    "INSERT INTO orchestration_v2_projection_runs VALUES (?, ?, ?, ?)",
                    (
                        "run-active-1",
                        "thread-12345678-abcd",
                        "running",
                        json.dumps({"providerInstanceId": "codex-christine", "startedAt": "2026-12-13T19:00:00Z"}),
                    ),
                )
                db.execute(
                    "INSERT INTO orchestration_v2_projection_messages VALUES (?, ?, ?, ?)",
                    ("msg-1", "thread-12345678-abcd", "user", "2026-12-13T18:59:59Z"),
                )
            report = idle_status.inspect_status(home, include_hid=False)
            report["hidIdleSeconds"] = 12
            report["christineActive"] = True
            self.assertTrue(report["busy"])
            self.assertEqual(len(report["runningTurns"]), 1)
            self.assertEqual(report["runningTurns"][0]["title"], "Hartlaub Monthly Close")
            self.assertEqual(report["runningTurns"][0]["userMessageIds"], ["msg-1"])
            line = idle_status.format_status_line(report, waited_seconds=15, max_wait_seconds=60)
            self.assertIn("wait 15s/60s", line)
            self.assertIn("Hartlaub Monthly Close", line)
            self.assertIn("codex-christine", line)
            self.assertIn("Christine active (last input 12s ago)", line)

    def test_preflight_cache_only_reuses_sidecar_receipt_and_fails_on_miss(self):
        with tempfile.TemporaryDirectory(prefix="t3-preflight-sidecar-") as tmp:
            root = Path(tmp)
            home = root / "home"
            (home / "userdata").mkdir(parents=True)
            (home / "userdata/environment-id").write_text("env-test-1\n")
            app = root / "build/extracted/T3 Code (Beta).app"
            (app / "Contents/Resources").mkdir(parents=True)
            asar = app / "Contents/Resources/app.asar"
            asar.write_bytes(b"fake-asar-payload")
            sha = preflight.sha256_file(asar)

            with self.assertRaisesRegex(RuntimeError, "build-time preflight receipt missing"):
                preflight.preflight(app, home, root / "out-miss", cache_only=True)

            sidecar = root / "build/preflight-receipt.json"
            preflight.save_receipt_file(
                sidecar,
                {
                    "healthy": True,
                    "candidateSha256": sha,
                    "sourceHome": str(home.resolve()),
                    "environmentId": "env-test-1",
                    "mode": "headless",
                    "checkedAtEpoch": preflight.time.time(),
                },
            )
            reused = preflight.preflight(app, home, root / "out-hit", cache_only=True)
            self.assertTrue(reused["reused"])
            self.assertEqual(reused["reusedFrom"], str(sidecar.resolve()))


if __name__ == "__main__":
    unittest.main()
