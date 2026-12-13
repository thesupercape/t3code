#!/usr/bin/env python3
"""Offline unit and fixture tests for scripts/t3-release-elora.py (never touches live T3)."""
import importlib.util
import io
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import tempfile
import unittest
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("t3_release_elora", HERE / "t3-release-elora.py")
rel = importlib.util.module_from_spec(spec)
spec.loader.exec_module(rel)


def make_fake_app(app_dir, commit, content=b"asar-v1"):
    asar = Path(app_dir) / "Contents/Resources/app.asar"
    asar.parent.mkdir(parents=True, exist_ok=True)
    asar.write_bytes(b'{"t3codeCommitHash":"' + commit[:12].encode() + b'"}' + content)
    plist = Path(app_dir) / "Contents/Info.plist"
    plist.write_text('<?xml version="1.0"?><plist><dict><key>CFBundleExecutable</key><string>T3</string></dict></plist>')
    return rel.sha256_file(asar)


class ReleaseEloraTests(unittest.TestCase):
    def _make_git_repo(self, root):
        repo = root / "repo"
        subprocess.run(["/usr/bin/git", "init", "-q", "-b", "christine/guarded-continuations-sol", str(repo)], check=True)
        (repo / "package.json").write_text(json.dumps({"packageManager": "pnpm@12.26.0"}))
        (repo / "pnpm-lock.yaml").write_text("lockfileVersion: '9.0'\n")
        (repo / "native/resource-monitor").mkdir(parents=True)
        (repo / "native/resource-monitor/Cargo.toml").write_text('[package]\nname="rm"\n')
        subprocess.run(["/usr/bin/git", "-C", str(repo), "add", "."], check=True)
        subprocess.run(
            ["/usr/bin/git", "-C", str(repo), "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
             "-c", "commit.gpgsign=false", "commit", "-qm", "init"],
            check=True,
        )
        sha = subprocess.check_output(["/usr/bin/git", "-C", str(repo), "rev-parse", "HEAD"], text=True).strip()
        return repo, sha

    def test_persistent_worktree_preserves_node_modules_and_skips_unchanged_lockfile(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            repo, sha1 = self._make_git_repo(root)
            wt = root / "build-worktree"
            rel.ensure_persistent_worktree(repo / ".git", wt, sha1)
            self.assertTrue((wt / "package.json").is_file())
            # Simulate cached node_modules + Rust target + stray untracked file.
            (wt / "node_modules").mkdir()
            (wt / "node_modules/.modules.yaml").write_text("ok\n")
            (wt / "node_modules/.t3-lock-hash").write_text(rel.sha256_file(wt / "pnpm-lock.yaml") + "\n")
            (wt / "native/resource-monitor/target/aarch64-apple-darwin/release").mkdir(parents=True)
            (wt / "native/resource-monitor/target/aarch64-apple-darwin/release/t3-resource-monitor").write_bytes(b"bin")
            (wt / "native/resource-monitor/target/.t3-resource-monitor-tree-hash").write_text(
                rel.resource_monitor_tree_hash(wt) + "\n"
            )
            (wt / "stray-temp.txt").write_text("remove me")

            # Resetting persistent worktree removes stray files but keeps caches intact.
            rel.ensure_persistent_worktree(repo / ".git", wt, sha1)
            self.assertFalse((wt / "stray-temp.txt").exists())
            self.assertTrue((wt / "node_modules/.modules.yaml").is_file())

            # Unchanged pnpm-lock.yaml skips vp install.
            dep_result = rel.ensure_dependencies(wt, "/nonexistent/vp", {})
            self.assertTrue(dep_result["skipped"])

            # Unchanged native/resource-monitor reuses cached Rust binary.
            reusable, tree_hash, _ = rel.check_resource_monitor_cache(wt, arch="arm64")
            self.assertTrue(reusable)
            self.assertTrue(bool(tree_hash))

            # Modifying pnpm-lock.yaml invalidates lockfile cache.
            (wt / "pnpm-lock.yaml").write_text("lockfileVersion: '9.1'\n")
            dep_miss = rel.ensure_dependencies(wt, "/nonexistent/vp", {}, dry_run=True)
            self.assertFalse(dep_miss["skipped"])

    def test_inspect_t3_runs_distinguishes_running_from_queued(self):
        with tempfile.TemporaryDirectory() as tmp:
            base_dir = Path(tmp)
            db_path = base_dir / "userdata/statev2.sqlite"
            db_path.parent.mkdir(parents=True)
            with sqlite3.connect(db_path) as db:
                db.execute("CREATE TABLE orchestration_v2_projection_runs (run_id TEXT, status TEXT)")
                db.executemany(
                    "INSERT INTO orchestration_v2_projection_runs VALUES (?, ?)",
                    [("r1", "completed"), ("r2", "queued"), ("r3", "running"), ("r4", "queued")],
                )
            summary = rel.inspect_t3_runs(base_dir)
            self.assertEqual(summary["running"], 1)
            self.assertEqual(summary["queued"], 2)
            self.assertEqual(summary["otherNonTerminal"], 0)

    def test_cached_pnpm_bin_finds_matching_package_manager(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            vp_dir = root / "vp/bin"
            vp_dir.mkdir(parents=True)
            vp = vp_dir / "vp"
            vp.touch()
            pnpm_dir = root / "vp/package_manager/pnpm/12.26.0/pnpm"
            pnpm_dir.mkdir(parents=True)
            pnpm_exe = pnpm_dir / "pnpm"
            pnpm_exe.write_text("#!/bin/sh\n")
            pnpm_exe.chmod(0o755)
            repo = root / "repo"
            repo.mkdir()
            (repo / "package.json").write_text(json.dumps({"packageManager": "pnpm@12.26.0"}))
            self.assertEqual(rel.cached_pnpm_bin(vp, repo), str(pnpm_dir))

            # Shebang-less pnpm 12 wrapper must be wrapped in a posix_spawn-safe shim.
            pnpm_exe.write_text("# shebang-less pnpm 12 wrapper\nexit 0\n")
            with patch.object(Path, "home", return_value=root):
                shimmed_dir = rel.cached_pnpm_bin(vp, repo)
            self.assertNotEqual(shimmed_dir, str(pnpm_dir))
            shimmed_exe = Path(shimmed_dir) / "pnpm"
            self.assertTrue(shimmed_exe.read_text().startswith("#!/bin/sh\n"))

    def test_rollback_verifies_checksum_signature_and_swaps_atomically(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            runs = root / "runs"
            runs.mkdir(mode=0o700)
            stop_root = root / "stop"
            stop_root.mkdir()
            backup_root = root / "backups"
            backup_root.mkdir()
            live_app = root / "T3 Code (Alpha).app"
            prev_app = root / ".T3 Code (Alpha).previous.app"
            bad_commit = "b" * 40
            good_commit = "a" * 40
            bad_sha = make_fake_app(live_app, bad_commit, b"bad-new-build")
            good_sha = make_fake_app(prev_app, good_commit, b"good-old-build")

            manifest = root / "last-release.json"
            rel.atomic_write_json(
                manifest,
                {
                    "commit": bad_commit,
                    "appPath": str(live_app),
                    "appAsarSha256": bad_sha,
                    "previousCommit": good_commit,
                    "previousApp": str(prev_app),
                    "previousAsarSha256": good_sha,
                },
            )
            config = {
                "repository": str(root / "repo/.git"),
                "branch": "christine/guarded-continuations-sol",
                "artifactRoot": str(runs),
                "node": "/usr/bin/true",
                "vp": "/usr/bin/true",
                "stopRoot": str(stop_root),
                "focusedTests": ["scripts/launch-t3-code-macos.test.ts"],
                "elora": {
                    "home": str(root),
                    "hostname": "Elora-Mavis.local",
                    "environmentId": "env-test",
                    "baseDir": str(root / ".t3"),
                    "backupRoot": str(backup_root),
                    "appPath": str(live_app),
                },
            }
            args = rel.build_parser().parse_args(["rollback", "--manifest", str(manifest), "--force-emergency"])
            buf = io.StringIO()
            with patch.object(rel, "verify_codesign", return_value=True), \
                 patch.object(rel, "_stop_t3_app") as stop_mock, \
                 patch.object(rel, "_launch_t3_app") as launch_mock, \
                 patch.object(rel, "check_live_health", return_value={"healthy": True, "environmentId": "env-test"}), \
                 patch("sys.stdout", buf):
                rc = rel.cmd_rollback(args, config)
            self.assertEqual(rc, 0)
            stop_mock.assert_called_once()
            launch_mock.assert_called_once()
            # Real APFS renamex_np swapped the bundles!
            self.assertEqual(rel.sha256_file(live_app / rel.ASAR_REL), good_sha)
            self.assertEqual(rel.sha256_file(prev_app / rel.ASAR_REL), bad_sha)
            receipt = json.loads(buf.getvalue())
            self.assertEqual(receipt["status"], "rolled-back")
            self.assertEqual(receipt["restoredAsarSha256"], good_sha)

    def test_rollback_refuses_corrupted_previous_bundle(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            runs = root / "runs"
            runs.mkdir(mode=0o700)
            stop_root = root / "stop"
            stop_root.mkdir()
            live_app = root / "T3 Code (Alpha).app"
            prev_app = root / ".T3 Code (Alpha).previous.app"
            make_fake_app(live_app, "b" * 40, b"new")
            make_fake_app(prev_app, "a" * 40, b"tampered")
            manifest = root / "last-release.json"
            rel.atomic_write_json(
                manifest,
                {
                    "previousApp": str(prev_app),
                    "previousAsarSha256": "0" * 64,
                },
            )
            config = {
                "artifactRoot": str(runs),
                "stopRoot": str(stop_root),
                "elora": {"backupRoot": str(root / "backups"), "appPath": str(live_app)},
            }
            args = rel.build_parser().parse_args(["rollback", "--manifest", str(manifest), "--force-emergency"])
            self.assertEqual(args.wait_seconds, 200)
            with self.assertRaisesRegex(RuntimeError, "checksum"):
                rel.cmd_rollback(args, config)

    def test_build_env_always_includes_vite_plus_bin_and_deploy_defaults_sane_timeouts(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            config = {
                "node": "/usr/local/bin/node",
                "vp": "/custom/bin/vp",
                "elora": {"home": str(root)},
            }
            env = rel.build_env(config, root, root / "vite-cache")
            self.assertIn(f"{root}/.vite-plus/bin", env["PATH"].split(":"))
            deploy_args = rel.build_parser().parse_args(["deploy"])
            self.assertEqual(deploy_args.wait_seconds, 200)
            self.assertEqual(deploy_args.downtime_budget, 240)


if __name__ == "__main__":
    unittest.main()
