#!/usr/bin/env python3
"""Unit tests for the one-command local installer (scripts/install-t3-elora.py)."""
import importlib.util
import json
from pathlib import Path
import sqlite3
import tempfile
import unittest
from unittest.mock import patch

SCRIPTS = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("install_t3_elora", SCRIPTS / "install-t3-elora.py")
installer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(installer)


class InstallT3EloraTests(unittest.TestCase):
    def test_verify_prepared_bundle_checks_sha_commit_and_signature(self):
        with tempfile.TemporaryDirectory(prefix="t3-install-bundle-") as tmp:
            app = Path(tmp) / "extracted/T3 Code (Beta).app"
            (app / "Contents/Resources").mkdir(parents=True)
            (app / "Contents/Info.plist").write_bytes(
                b'<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>'
                b"<key>CFBundleShortVersionString</key><string>0.1.16</string>"
                b"</dict></plist>"
            )
            asar = app / "Contents/Resources/app.asar"
            asar.write_bytes(b'{"t3codeCommitHash":"40b6cb5bb988"}')
            sha = installer.sha256_file(asar)
            full_sha = "40b6cb5bb988bc7b2f837d1588b3354962fc4ef6"
            with patch.object(installer, "verify_codesign"):
                info = installer.verify_prepared_bundle(app, full_sha, sha)
                self.assertEqual(info["version"], "0.1.16")
                self.assertEqual(info["embeddedCommit"], "40b6cb5bb988")
                with self.assertRaisesRegex(RuntimeError, "SHA-256 mismatch"):
                    installer.verify_prepared_bundle(app, full_sha, "0" * 64)
                with self.assertRaisesRegex(RuntimeError, "does not match"):
                    installer.verify_prepared_bundle(app, "a" * 40, sha)

    def test_continuity_baseline_captures_threads_messages_and_settings_readonly(self):
        with tempfile.TemporaryDirectory(prefix="t3-install-base-") as tmp:
            home = Path(tmp) / "t3-home"
            userdata = home / "userdata"
            userdata.mkdir(parents=True)
            (userdata / "environment-id").write_text("env-abc\n")
            (userdata / "orla-thread.json").write_text(json.dumps({"threadId": "thread-orla"}))
            (userdata / "settings.json").write_text(
                json.dumps(
                    {
                        "defaultModelSelection": {"model": "gemini-4-neon"},
                        "providerInstances": {"codex-christine": {"enabled": True}},
                    }
                )
            )
            with sqlite3.connect(userdata / "statev2.sqlite") as db:
                db.execute("CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT, deleted_at TEXT)")
                db.execute("CREATE TABLE orchestration_v2_projection_messages (thread_id TEXT, message_id TEXT)")
                db.execute("CREATE TABLE effect_sql_migrations (migration_id INTEGER)")
                db.execute("INSERT INTO orchestration_v2_projection_threads VALUES ('thread-orla', NULL)")
                db.execute("INSERT INTO orchestration_v2_projection_messages VALUES ('thread-orla', 'm1')")
                db.execute("INSERT INTO effect_sql_migrations VALUES (141)")
            base = installer.capture_continuity_baseline(home, {"commit": "a" * 40}, 3773)
            self.assertEqual(base["environmentId"], "env-abc")
            self.assertEqual(base["migrationMax"], 141)
            self.assertEqual(base["defaultModel"], "gemini-4-neon")
            self.assertEqual(base["enabledProviders"], ["codex-christine"])
            self.assertIn(installer.digest_str("thread-orla"), base["threadDigests"])

    def test_summarize_interrupted_recovery_lists_resumed_and_held_turns(self):
        with tempfile.TemporaryDirectory(prefix="t3-install-rec-") as tmp:
            run_dir = Path(tmp)
            manifest = run_dir / "recovery-manifest.json"
            manifest.write_text("{}")
            (run_dir / "host-running-before.json").write_text(
                json.dumps(
                    {
                        "runs": [
                            {"threadId": "t1", "runId": "r1", "title": "Active Chat 1", "status": "running"},
                            {"threadId": "t2", "runId": "r2", "title": "Active Chat 2", "status": "running"},
                            {"threadId": "t3", "runId": "r3", "title": "Held Queued", "status": "queued"},
                        ]
                    }
                )
            )
            (run_dir / "host-recovery-result.json").write_text(
                json.dumps(
                    {
                        "runs": [
                            {"threadId": "t1", "runId": "r1", "title": "Active Chat 1", "status": "acknowledged", "receipt": {"runId": "r1-cont"}},
                            {"threadId": "t2", "runId": "r2", "title": "Active Chat 2", "status": "held", "reason": "Delegation hold"},
                            {"threadId": "t3", "runId": "r3", "title": "Held Queued", "status": "skipped"},
                        ]
                    }
                )
            )
            fake_proc = type("Proc", (), {"returncode": 0, "stdout": "ok", "stderr": ""})()
            with patch.object(installer.subprocess, "run", return_value=fake_proc):
                summary = installer.summarize_interrupted_recovery(run_dir, manifest)
            self.assertEqual(summary["interruptedCount"], 2)
            self.assertEqual(len(summary["resumed"]), 1)
            self.assertEqual(summary["resumed"][0]["continuationRunId"], "r1-cont")
            self.assertEqual(len(summary["notResumed"]), 1)
            self.assertEqual(summary["notResumed"][0]["reason"], "Delegation hold")


if __name__ == "__main__":
    unittest.main()
