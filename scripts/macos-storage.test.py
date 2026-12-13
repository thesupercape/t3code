import importlib.util
from pathlib import Path
from contextlib import closing
import sqlite3
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('storage', Path(__file__).with_name('macos-storage.py'))
storage = importlib.util.module_from_spec(spec)
spec.loader.exec_module(storage)


class StorageTests(unittest.TestCase):
    @unittest.skipUnless(sys.platform == 'darwin', 'APFS integration requires Darwin')
    def test_snapshot_refuses_a_source_that_changes_between_clones(self):
        with tempfile.TemporaryDirectory(prefix='t3-changing-snapshot-') as directory:
            original, backup = Path(directory) / 'state.sqlite', Path(directory) / 'rollback.sqlite'
            with closing(sqlite3.connect(original)) as writer:
                writer.execute('CREATE TABLE messages(value TEXT)')
                writer.commit()
                real_clone = storage.clone
                def clone_then_change(source, target):
                    real_clone(source, target)
                    writer.execute("INSERT INTO messages VALUES('changed')")
                    writer.commit()
                with patch.object(storage, 'clone', side_effect=clone_then_change):
                    with self.assertRaisesRegex(RuntimeError, 'changed while copying'):
                        storage.snapshot(original, backup)
                self.assertEqual(writer.execute('SELECT count(*) FROM messages').fetchone()[0], 1)

    @unittest.skipUnless(sys.platform == 'darwin', 'APFS integration requires Darwin')
    def test_snapshot_preserves_an_external_reader_and_pending_wal_without_writing_source(self):
        with tempfile.TemporaryDirectory(prefix='t3-reader-snapshot-') as directory:
            original, backup = Path(directory) / 'state.sqlite', Path(directory) / 'rollback.sqlite'
            with closing(sqlite3.connect(original)) as writer:
                writer.execute('PRAGMA journal_mode=WAL')
                writer.execute('PRAGMA wal_autocheckpoint=0')
                writer.execute('CREATE TABLE messages(value TEXT)')
                writer.execute("INSERT INTO messages VALUES('before')")
                writer.commit()
                with closing(sqlite3.connect(original.as_uri() + '?mode=ro', uri=True)) as reader:
                    reader.execute('BEGIN')
                    self.assertEqual(reader.execute('SELECT count(*) FROM messages').fetchone()[0], 1)
                    writer.execute("INSERT INTO messages VALUES('after')")
                    writer.commit()
                    writer.close()
                    wal = Path(str(original) + '-wal')
                    before = original.read_bytes(), wal.read_bytes()
                    storage.snapshot(original, backup)
                    self.assertEqual((original.read_bytes(), wal.read_bytes()), before)
                    self.assertEqual(reader.execute('SELECT count(*) FROM messages').fetchone()[0], 1)
                    storage.verify(backup)
                    with closing(sqlite3.connect(backup.as_uri() + '?mode=ro&immutable=1', uri=True)) as saved:
                        self.assertEqual(saved.execute('SELECT count(*) FROM messages').fetchone()[0], 2)
                    with self.assertRaisesRegex(RuntimeError, 'already exists'):
                        storage.snapshot(original, backup)

    def test_startup_reserves_separate_database_copy_only_when_needed(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'state.sqlite').write_bytes(b'x' * 8192)
            (root / 'state.sqlite-wal').write_bytes(b'x' * 4096)
            self.assertEqual(storage.startup_allocation(root), 12288 + storage.METADATA_RESERVE)
            with patch.object(storage.os, 'statvfs', return_value=SimpleNamespace(f_bavail=storage.FLOOR + storage.METADATA_RESERVE + 8192, f_frsize=1), create=True):
                with self.assertRaisesRegex(RuntimeError, 'projected free below 20 GiB'):
                    storage.require_capacity(root, storage.startup_allocation(root))
            (root / 'statev2.sqlite').write_bytes(b'current')
            self.assertEqual(storage.startup_allocation(root), storage.METADATA_RESERVE)

    def test_projected_floor(self):
        with patch.object(storage.os, 'statvfs', return_value=SimpleNamespace(f_bavail=storage.FLOOR + 4096, f_frsize=1), create=True):
            with self.assertRaisesRegex(RuntimeError, 'projected free below 20 GiB'):
                storage.require_capacity('.', 8192)
            storage.require_capacity('.', 4096)

    @unittest.skipUnless(sys.platform == 'darwin', 'APFS integration requires Darwin')
    def test_quiescent_clone_remains_a_point_in_time_rollback(self):
        with tempfile.TemporaryDirectory(prefix='t3-synthetic-apfs-') as directory:
            original, backup = Path(directory) / 'state.sqlite', Path(directory) / 'rollback.sqlite'
            db = sqlite3.connect(original)
            db.execute('PRAGMA journal_mode=WAL')
            db.execute('CREATE TABLE messages(id TEXT PRIMARY KEY,value TEXT)')
            db.execute("INSERT INTO messages VALUES('message-1','synthetic original')")
            db.commit()
            db.close()
            storage.checkpoint(original)
            storage.clone(original, backup)
            storage.verify(backup)
            db = sqlite3.connect(original)
            db.execute("UPDATE messages SET value='synthetic newer'")
            db.commit()
            db.close()
            with closing(sqlite3.connect(backup.as_uri() + '?mode=ro&immutable=1', uri=True)) as old, old:
                self.assertEqual(old.execute('SELECT value FROM messages').fetchone()[0], 'synthetic original')
            with self.assertRaisesRegex(RuntimeError, 'already exists'):
                storage.clone(original, backup)

    @unittest.skipUnless(sys.platform == 'darwin', 'APFS integration requires Darwin')
    def test_deferred_checkpoint_snapshot_clones_then_checkpoints_private_copy(self):
        with tempfile.TemporaryDirectory(prefix='t3-defer-apfs-') as directory:
            original, backup = Path(directory) / 'state.sqlite', Path(directory) / 'rollback.sqlite'
            with closing(sqlite3.connect(original)) as writer:
                writer.execute('PRAGMA journal_mode=WAL')
                writer.execute('PRAGMA wal_autocheckpoint=0')
                writer.execute('CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT PRIMARY KEY)')
                writer.execute("INSERT INTO orchestration_v2_projection_threads VALUES('t-1')")
                writer.commit()
                with closing(sqlite3.connect(original.as_uri() + '?mode=ro', uri=True)) as reader:
                    reader.execute('BEGIN')
                    self.assertEqual(
                        reader.execute('SELECT COUNT(*) FROM orchestration_v2_projection_threads').fetchone()[0], 1
                    )
                    writer.execute("INSERT INTO orchestration_v2_projection_threads VALUES('t-2')")
                    writer.commit()
                    writer.close()
                    storage.snapshot(original, backup, defer_checkpoint=True)
                    backup_wal = Path(str(backup) + '-wal')
                    self.assertTrue(backup_wal.exists() and backup_wal.stat().st_size > 0)
                    # Verify refuses until the private WAL is checkpointed.
                    with self.assertRaisesRegex(RuntimeError, 'uncheckpointed WAL'):
                        storage.verify(backup)
                    storage.checkpoint(backup)
                    storage.verify(backup)
                    with closing(sqlite3.connect(backup.as_uri() + '?mode=ro&immutable=1', uri=True)) as saved:
                        self.assertEqual(
                            saved.execute('SELECT COUNT(*) FROM orchestration_v2_projection_threads').fetchone()[0], 2
                        )

    def test_large_database_fast_verify_checks_header_size_schema_and_tables(self):
        with tempfile.TemporaryDirectory() as directory:
            db_path = Path(directory) / 'large.sqlite'
            with closing(sqlite3.connect(db_path)) as db:
                db.execute('CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT PRIMARY KEY)')
                db.execute("INSERT INTO orchestration_v2_projection_threads VALUES('t-1')")
                db.commit()
            with patch.object(storage, 'LARGE_DB_VERIFY_THRESHOLD', 0):
                storage.verify(db_path)
                # Truncating the file causes exact page_size*page_count check to fail.
                raw = db_path.read_bytes()
                truncated = Path(directory) / 'truncated.sqlite'
                truncated.write_bytes(raw[:-512])
                with self.assertRaisesRegex(RuntimeError, 'size mismatch'):
                    storage.verify(truncated)
                bad = Path(directory) / 'bad.sqlite'
                bad.write_bytes(b'NOT_SQLITE' + b'\x00' * 4096)
                with self.assertRaisesRegex(RuntimeError, 'header invalid'):
                    storage.verify(bad)

    def test_space_floor_env_override_enforces_10gib_hard_minimum(self):
        with patch.dict(storage.os.environ, {'T3CODE_SPACE_FLOOR_GIB': '12'}):
            self.assertEqual(storage.effective_floor(), 12 * 1024**3)
        with patch.dict(storage.os.environ, {'T3CODE_SPACE_FLOOR_GIB': '4'}):
            self.assertEqual(storage.effective_floor(), 10 * 1024**3)


if __name__ == '__main__':
    unittest.main()
