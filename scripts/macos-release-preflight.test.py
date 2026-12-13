import importlib.util
import hashlib
import json
from pathlib import Path
import sqlite3
import sys
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('preflight', Path(__file__).with_name('macos-release-preflight.py'))
preflight = importlib.util.module_from_spec(spec)
spec.loader.exec_module(preflight)


class PreflightTests(unittest.TestCase):
    def test_compact_snapshot_preserves_history_without_allocating_free_pages(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / 'source/userdata'
            source.mkdir(parents=True)
            database = source / 'statev2.sqlite'
            with sqlite3.connect(database) as db:
                db.executescript('CREATE TABLE history (id INTEGER PRIMARY KEY, payload BLOB); PRAGMA user_version=17;')
                db.executemany('INSERT INTO history VALUES (?, zeroblob(1048576))', [(n,) for n in range(80)])
                db.execute('DELETE FROM history WHERE id<>79')
            before = hashlib.sha256(database.read_bytes()).hexdigest()
            with patch.object(preflight.shutil, 'disk_usage') as usage:
                usage.return_value.free = 20 * 1024**3 + 70 * 1024**2
                size = preflight.snapshot(source.parent, root / 'copy')
            self.assertLess(size, 2 * 1024**2)
            with sqlite3.connect(root / 'copy/userdata/statev2.sqlite') as db:
                self.assertEqual(db.execute('PRAGMA user_version').fetchone()[0], 17)
                self.assertEqual(db.execute('SELECT id,length(payload) FROM history').fetchall(), [(79,1048576)])
                self.assertEqual(db.execute('PRAGMA integrity_check').fetchone()[0], 'ok')
            self.assertEqual(hashlib.sha256(database.read_bytes()).hexdigest(), before)
            with patch.object(preflight.shutil, 'disk_usage') as usage:
                usage.side_effect = [SimpleNamespace(free=20 * 1024**3 + 70 * 1024**2),
                                     SimpleNamespace(free=20 * 1024**3 + 63 * 1024**2)]
                with self.assertRaisesRegex(RuntimeError, '20 GiB reserve'):
                    preflight.snapshot(source.parent, root / 'reserve-lost')
            self.assertEqual(hashlib.sha256(database.read_bytes()).hexdigest(), before)

    def test_keeps_real_history_but_cannot_replay_copied_work(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            source = root / 'source/userdata'
            source.mkdir(parents=True)
            database = source / 'statev2.sqlite'
            with sqlite3.connect(database) as db:
                db.executescript("""
                    CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT, deleted_at TEXT, payload_json TEXT);
                    INSERT INTO orchestration_v2_projection_threads VALUES ('real-history', NULL, '{"title":"kept","worktreePath":"/real/worktree"}');
                    CREATE TABLE orchestration_v2_projection_checkpoint_scopes (scope_id TEXT, payload_json TEXT);
                    INSERT INTO orchestration_v2_projection_checkpoint_scopes VALUES ('scope', '{"cwd":"/real/repo"}');
                    CREATE TABLE projection_projects (project_id TEXT, workspace_root TEXT);
                    INSERT INTO projection_projects VALUES ('project', '/real/repo');
                    CREATE TABLE scheduled_tasks (id TEXT);
                    INSERT INTO scheduled_tasks VALUES ('must-not-run');
                    CREATE TABLE orchestration_v2_effect_outbox (id TEXT);
                    INSERT INTO orchestration_v2_effect_outbox VALUES ('must-not-replay');
                """)
            (source / 'environment-id').write_text('known-environment')
            (source / 'connection-catalog.json').write_text('do-not-copy')
            (source / 'secrets').mkdir()
            destination = root / 'isolated'
            with patch.object(preflight.shutil, 'disk_usage') as usage:
                usage.return_value.free = 30 * 1024**3
                preflight.snapshot(source.parent, destination)
            with sqlite3.connect(destination / 'userdata/statev2.sqlite') as db:
                row = db.execute('SELECT thread_id, deleted_at, payload_json FROM orchestration_v2_projection_threads').fetchone()
                self.assertEqual(row[0], 'real-history')
                self.assertIsNotNone(row[1])
                self.assertEqual(json.loads(row[2]), {'title': 'kept', 'worktreePath': None})
                # Startup cleanup on the copy must not reach real repositories' checkpoint refs.
                detached = str(destination / 'detached-workspaces')
                self.assertEqual(db.execute('SELECT workspace_root FROM projection_projects').fetchone()[0], detached + '/project')
                cwd = json.loads(db.execute('SELECT payload_json FROM orchestration_v2_projection_checkpoint_scopes').fetchone()[0])['cwd']
                self.assertEqual(cwd, detached)
                self.assertEqual(db.execute('SELECT count(*) FROM scheduled_tasks').fetchone()[0], 0)
                self.assertEqual(db.execute('SELECT count(*) FROM orchestration_v2_effect_outbox').fetchone()[0], 0)
            with sqlite3.connect(database) as db:
                self.assertIsNone(db.execute('SELECT deleted_at FROM orchestration_v2_projection_threads').fetchone()[0])
                self.assertEqual(db.execute('SELECT workspace_root FROM projection_projects').fetchone()[0], '/real/repo')
                self.assertEqual(db.execute('SELECT count(*) FROM scheduled_tasks').fetchone()[0], 1)
            self.assertFalse((destination / 'userdata/connection-catalog.json').exists())
            self.assertFalse((destination / 'userdata/secrets').exists())
            with patch.object(preflight.shutil, 'disk_usage') as usage:
                usage.return_value.free = 19 * 1024**3
                with self.assertRaisesRegex(RuntimeError, '20 GiB reserve'):
                    preflight.snapshot(source.parent, root / 'refused')
            self.assertFalse((root / 'refused/userdata/statev2.sqlite').exists())

    def test_desktop_drops_harness_bootstrap_and_node_mode(self):
        self.assertEqual(preflight.desktop_environment(dict(ELECTRON_RUN_AS_NODE='1', NODE_OPTIONS='bad', T3CODE_BOOTSTRAP_FD='3', T3CODE_PARENT_PID='10', PATH='kept')), {'PATH': 'kept'})

    @unittest.skipUnless(sys.platform == 'darwin', 'APFS clone test requires Darwin')
    def test_apfs_clone_snapshot_sanitizes_private_copy_without_touching_live_source(self):
        with tempfile.TemporaryDirectory(prefix='t3-preflight-apfs-') as directory:
            root = Path(directory)
            source = root / 'source/userdata'
            source.mkdir(parents=True)
            database = source / 'statev2.sqlite'
            with sqlite3.connect(database) as db:
                db.execute('PRAGMA journal_mode=WAL')
                db.executescript("""
                    CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT, deleted_at TEXT, payload_json TEXT);
                    INSERT INTO orchestration_v2_projection_threads VALUES ('t1', NULL, '{"worktreePath":"/live/wt"}');
                    CREATE TABLE scheduled_tasks (id TEXT);
                    INSERT INTO scheduled_tasks VALUES ('job-1');
                """)
            (source / 'environment-id').write_text('env-apfs\n')
            before_bytes = database.read_bytes()
            destination = root / 'isolated'
            # Simulate 20.5 GiB free — enough for APFS clone, far too small for a physical copy of a large DB.
            with patch.object(preflight.shutil, 'disk_usage') as usage:
                usage.return_value.free = 20 * 1024**3 + 512 * 1024**2
                preflight.snapshot(source.parent, destination, method='apfs')
            self.assertEqual(preflight.snapshot.last_method, 'apfs-clone')
            self.assertEqual(database.read_bytes(), before_bytes)
            with sqlite3.connect(destination / 'userdata/statev2.sqlite') as db:
                row = db.execute('SELECT deleted_at, payload_json FROM orchestration_v2_projection_threads').fetchone()
                self.assertIsNotNone(row[0])
                self.assertIsNone(json.loads(row[1])['worktreePath'])
                self.assertEqual(db.execute('SELECT count(*) FROM scheduled_tasks').fetchone()[0], 0)

    def test_cached_receipt_reuse_writes_output_receipt_and_rejects_stale_or_different_candidate(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory).resolve()
            home = root / 'home'
            (home / 'userdata').mkdir(parents=True)
            (home / 'userdata/environment-id').write_text('env-123\n')
            app = root / 'Candidate.app'
            (app / 'Contents/Resources').mkdir(parents=True)
            asar = app / 'Contents/Resources/app.asar'
            asar.write_bytes(b'candidate-bytes-v1')
            sha = preflight.sha256_file(asar)
            cache_dir = root / 'cache'
            saved_receipt = {
                'healthy': True,
                'port': 55555,
                'copiedDatabaseBytes': 12345,
                'candidateSha256': sha,
                'environmentId': 'env-123',
                'recovery': 'disabled in copied database',
                'sourceHome': str(home),
                'mode': 'headless',
                'health': 200,
                'checkedAtEpoch': time.time(),
            }
            preflight.save_cached_receipt(cache_dir, sha, saved_receipt)

            output = root / 'run-out'
            with patch.object(preflight, 'snapshot', side_effect=AssertionError('must not snapshot on cache hit')):
                reused = preflight.preflight(app, home, output, cache_dir=cache_dir, mode='headless')
            self.assertTrue(reused['reused'])
            self.assertTrue(reused['healthy'])
            self.assertEqual(reused['candidateSha256'], sha)
            self.assertTrue((output / 'receipt.json').is_file())
            self.assertTrue((output / 'desktop.log').is_file())
            disk_receipt = json.loads((output / 'receipt.json').read_text())
            self.assertEqual(disk_receipt['candidateSha256'], sha)
            self.assertTrue(disk_receipt['reused'])

            # Expired TTL must miss the cache.
            self.assertIsNone(
                preflight.load_cached_receipt(cache_dir, sha, home, 'env-123', 'headless', ttl_seconds=-1)
            )
            # Different candidate sha must miss the cache.
            self.assertIsNone(
                preflight.load_cached_receipt(cache_dir, '0' * 64, home, 'env-123', 'headless', ttl_seconds=3600)
            )


if __name__ == '__main__':
    unittest.main()
