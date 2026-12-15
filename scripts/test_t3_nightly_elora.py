import importlib.util
import io
import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

HERE = Path(__file__).parent
spec = importlib.util.spec_from_file_location("host", HERE / "t3-nightly-macos-host.py")
host = importlib.util.module_from_spec(spec)
spec.loader.exec_module(host)


class EloraNightlyTests(unittest.TestCase):
    def test_install_window_in_central_time(self):
        for month in (6, 12):
            for hour, minute, held in [(5, 54, False), (5, 55, True), (6, 0, True), (9, 59, True), (10, 0, False)]:
                now = host.datetime(2026, month, 15, hour + 1, minute, tzinfo=host.ZoneInfo("America/New_York"))
                if held:
                    with self.assertRaises(host.QuietHold):
                        host.check_install_time(now)
                else:
                    host.check_install_time(now)

    def test_nightly_requires_exact_hostname_home_and_account_at_both_entry_points(self):
        home = Path("/Users/christinesmith")
        current = dict(hostname="Elora-Mavis.local", home=str(home))
        account = SimpleNamespace(pw_name=home.name)
        with patch.object(host.socket, "gethostname", return_value=current["hostname"]), \
             patch.object(host.Path, "home", return_value=home), \
             patch.object(host.pwd, "getpwuid", return_value=account), \
             patch.object(host, "command") as command, patch.object(host, "versions") as versions:
            host.require_host_identity(current)
            for settings, user in [
                (dict(current, hostname="Elora.local"), home.name),
                (dict(current, home="/Users/other"), home.name),
                (current, "other"),
            ]:
                account.pw_name = user
                with self.subTest(settings=settings, user=user):
                    with self.assertRaisesRegex(host.guard.Hold, "host identity changed"):
                        host.quiet(settings)
                    with self.assertRaisesRegex(host.guard.Hold, "host identity changed"):
                        host.capture(settings, home)
            command.assert_not_called()
            versions.assert_not_called()

    def test_nightly_accepts_local_host_name_when_mdns_hostname_drifts(self):
        home = Path("/Users/christinesmith")
        current = dict(hostname="Elora-Mavis.local", home=str(home))
        account = SimpleNamespace(pw_name=home.name)
        with patch.object(host.socket, "gethostname", return_value="Elora-Mavis-2.local"),              patch.object(host, "local_host_name", return_value="Elora-Mavis"),              patch.object(host.Path, "home", return_value=home),              patch.object(host.pwd, "getpwuid", return_value=account):
            host.require_host_identity(current)
        with patch.object(host.socket, "gethostname", return_value="Elora-Mavis-2.local"),              patch.object(host, "local_host_name", return_value="Other-Mac"),              patch.object(host.Path, "home", return_value=home),              patch.object(host.pwd, "getpwuid", return_value=account):
            with self.assertRaisesRegex(host.guard.Hold, "host identity changed"):
                host.require_host_identity(current)

    def test_recent_hid_and_low_battery_hold_but_unreadable_power_fails(self):
        for power, idle, reason in [
            ("Now drawing from 'AC Power'\n100%; charged;", 1199, "at the Mac"),
            ("Now drawing from 'Battery Power'\n39%; discharging;", 1300, "39%"),
        ]:
            with self.subTest(power=power), self.assertRaisesRegex(host.QuietHold, reason):
                host.power_and_hid(power, f'"HIDIdleTime" = {idle * 10**9}')
        with self.assertRaisesRegex(host.guard.Hold, "power"):
            host.power_and_hid("unknown", '"HIDIdleTime" = 100')
        self.assertEqual(host.power_and_hid("Now drawing from 'Battery Power'\n40%; discharging;",
                                            '"HIDIdleTime" = 1201000000000')["idleSeconds"], 1201)

    def test_live_exec_only_counts_other_job_and_ignores_daemons_and_stopped(self):
        table = "10 10 S codex\n11 11 S /bin/codex\n12 12 S /bin/codex\n13 13 Z codex\n14 14 S /bin/afplay\n15 15 TN /bin/codex"
        cmds = {11: "/bin/codex exec -m example", 12: "/bin/codex app-server daemon run", 15: "/bin/codex exec -m stopped"}
        agents, audio = host.working_processes(table, 10, lambda pid: cmds[pid])
        self.assertEqual(agents, 1)
        self.assertTrue(audio)
        with self.assertRaisesRegex(host.QuietHold, "Zoom meeting"):
            host.working_processes("20 20 S /Applications/zoom.us.app/Contents/Frameworks/CptHost.app/Contents/MacOS/CptHost", 10, lambda pid: "")

    def test_agent_hold_counts_only_t3_touching_agents_and_fails_closed_on_unknown_cwd(self):
        rows = "\n".join([
            "11 11 S /bin/codex",
            "12 12 S /bin/codex",
            "13 13 S /bin/claude",
            "14 14 S /bin/claude",
            "15 15 S /bin/codex",
            "16 16 S /bin/claude",
        ])
        cmds = {
            11: "/bin/codex exec -C /Users/christinesmith/Codex_Workroom -- bookkeeping",
            12: "/bin/codex exec -C /Users/christinesmith/Developer/t3code-build -- build",
            13: "/bin/claude -p summarize inbox",
            14: "/bin/claude -p inspect /Users/christinesmith/Developer/t3code-orla-1211",
            15: "/bin/codex exec -- unknown-cwd-fail-closed",
            16: "/bin/claude -p child-of-t3",
        }
        cwds = {
            11: "/Users/christinesmith/Codex_Workroom",
            12: "/Users/christinesmith/Developer/t3code-build",
            13: "/Users/christinesmith/Codex_Workroom",
            14: "/Users/christinesmith/Codex_Workroom",
            15: None,
            16: "/Users/christinesmith/Codex_Workroom",
        }
        t3_tree = "40777 1 /Applications/T3 Code (Alpha).app/Contents/MacOS/T3 Code (Beta)\n16 40777 /bin/claude"
        t3_pids = host.t3_descendant_pids(t3_tree)
        self.assertIn(16, t3_pids)
        # 11 and 13 are non-T3 Workroom agents (ignored); 12 (T3 cwd), 14 (T3 arg), 15 (None cwd), 16 (T3 child) count = 4.
        agents, audio = host.working_processes(
            rows, 10, lambda pid: cmds[pid], cwd_for_pid=lambda pid: cwds[pid],
            t3_pids=t3_pids, home="/Users/christinesmith", base_dir="/Users/christinesmith/.t3",
        )
        self.assertEqual(agents, 4)
        self.assertFalse(audio)
        # Only non-T3 agents running -> zero T3 agents counted.
        only_workroom = "11 11 S /bin/codex\n13 13 S /bin/claude"
        agents, _ = host.working_processes(
            only_workroom, 10, lambda pid: cmds[pid], cwd_for_pid=lambda pid: cwds[pid],
            t3_pids=set(), home="/Users/christinesmith", base_dir="/Users/christinesmith/.t3",
        )
        self.assertEqual(agents, 0)

    def test_concurrent_guarded_installer_holds_without_counting_its_own_group(self):
        rows = "10 10 S /bin/bash\n20 20 S /bin/bash"
        installer = "/bin/bash /Users/test/source/scripts/launch-t3-code-macos.sh --skip-build --expected-branch HEAD"
        with self.assertRaisesRegex(host.QuietHold, "installer"):
            host.working_processes(rows, 10, lambda pid: installer)
        self.assertEqual(host.working_processes(rows, 10, lambda pid: installer + " --dry-run"),
                         (0, False))

    def test_quiet_checks_deck_listener_and_fresh_dashboard_capture(self):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            deck = home / ".codexdeck/deck.db"
            deck.parent.mkdir()
            with host.closing(host.sqlite3.connect(deck)) as db:
                db.execute("CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT)")
                db.commit()
            def dashboard(capture, at=990, version="live"):
                return {"page": "/_deck_restart/dashboard/view", "at": at,
                        "have": f"{version}:clear-{capture}"}
            for state, at, pages, flags, error, reason in [
                ("listening", 990, [dashboard("passive")], {}, None, ""),
                ("listening", 990, None, {}, None, ""),
                ("hearing", 990, [], {}, host.QuietHold, "hearing"),
                ("call", 990, [], {}, host.QuietHold, "call"),
                ("listening", 990, [], {"hearing": True}, host.QuietHold, "hearing"),
                ("listening", 990, [], {"call": True}, host.QuietHold, "call"),
                ("listening", 990, [dashboard("busy")], {}, host.QuietHold, "hearing"),
                ("listening", 990, [dashboard("busy", at=900), dashboard("busy", version="old")],
                 {}, None, ""),
                ("listening", 960, [], {}, host.guard.Hold, "heartbeat"),
                ("paused", 990, [], {}, None, ""),
                ("paused", 960, [], {}, host.guard.Hold, "heartbeat"),
                ("error", 990, [], {}, host.guard.Hold, "listening"),
                (None, 990, [], {}, host.guard.Hold, "listener"),
            ]:
                with self.subTest(state=state, at=at, pages=pages, flags=flags):
                    with host.closing(host.sqlite3.connect(deck)) as db:
                        db.execute("DELETE FROM meta")
                        if state is not None:
                            db.execute("INSERT INTO meta VALUES('native_listener',?)",
                                       (json.dumps(dict(state=state, at=at, **flags)),))
                        db.commit()
                    reader = host.read_database
                    other = MagicMock()
                    query = other.__enter__.return_value.execute.return_value
                    query.fetchone.side_effect = [("null", None), (0,), (0,)]
                    query.fetchall.return_value = []
                    response = io.BytesIO(json.dumps({"version": "live", "pages": pages}).encode())
                    with patch.object(Path, "home", return_value=home), \
                         patch.object(host, "require_host_identity"), \
                         patch.object(host.time, "time", return_value=1000), \
                         patch.object(host, "command", side_effect=["Now drawing from 'AC Power'",
                                      '"HIDIdleTime" = 1300000000000', ""]), \
                         patch.object(host, "read_database", side_effect=lambda p: reader(p) if p == deck else other), \
                         patch.object(host.urllib.request, "urlopen", return_value=response,
                                      side_effect=OSError("unavailable") if pages is None else None):
                        settings = dict(hostname=host.socket.gethostname(), home=str(home), baseDir=str(home))
                        if error:
                            with self.assertRaisesRegex(error, reason):
                                host.quiet(settings)
                        else:
                            self.assertTrue(host.quiet(settings)["admitted"])

    def test_stale_paused_dashboard_requires_both_live_non_capture_views(self):
        exe = "/Applications/CodexDeck.app/Contents/MacOS/CodexDeck"
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            (home / ".codexdeck").mkdir()
            for name, path, pid in (("page", "/walkthrough", 42), ("helper", "/next-step", 43)):
                (home / f".codexdeck/native-{name}-version.json").write_text(json.dumps({
                    "observed_at": 990, "process": {"pid": pid, "executable": exe,
                    "bundle": "com.christine.codexdeck.dashboard"},
                    "page": {"page": path, "version": "v1", "ready": "complete"}}))
            def page(surface, have="v1:clear-off", at=990):
                return dict(page=f"/_deck_restart/{surface}/view", at=at, have=have)
            def check(*pages):
                return host.inactive_deck_views(home, {"version": "v1", "pages": pages}, 1000)
            walk, helper = page("walkthrough"), page("helper")
            with patch.object(host, "command", return_value=f"42 {exe}\n43 {exe}") as ps:
                self.assertTrue(check(walk, helper))
                self.assertFalse(check(walk))
                self.assertFalse(check(walk, helper, page("dashboard", "v1:clear-busy")))
                self.assertFalse(check(walk, page("helper", at=900)))
                self.assertFalse(check(walk, page("helper", "old:clear-off")))
                self.assertFalse(check(walk, page("helper", "v1:clear-unknown")))
                with self.assertRaisesRegex(host.QuietHold, "draft"):
                    check(page("walkthrough", "v1:draft-off"), helper)
                ps.return_value += f"\n44 {exe}"
                self.assertFalse(check(walk, helper))

    def test_capture_pins_desktop_settings_and_process_across_candidate_changes(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp).resolve()
            candidate = folder / "candidate"
            anchor = candidate / "apps/server/package.json"
            anchor.parent.mkdir(parents=True)
            anchor.write_text("{}")
            (candidate / "package.json").write_text("{}")
            userdata = folder / "userdata"
            userdata.mkdir()
            setting = userdata / "desktop-settings.json"
            setting.write_text('{"serverExposureMode":"network-accessible"}')
            settings = dict(sourceRoot="/unavailable/long-lived-source", home=str(Path.home()),
                            hostname=host.socket.gethostname(), baseDir=str(folder),
                            listenerAddresses=["127.0.0.1:3773"], node="/node",
                            nativeSocket="/unused", environmentId="fixture")
            config = {"deployTarget": "elora", "candidateRepository": str(candidate)}
            pid, address, started = 21, "*:3773", "start A"
            def command(argv):
                if argv[0] == "/usr/sbin/lsof":
                    return f"p{pid}\nn{address}"
                self.assertEqual(argv, ["git", "-C", str(candidate), "rev-parse", "HEAD"])
                return "a" * 40
            def admit(manifest, capture=False):
                host.guard.check_listener_identity(manifest, f"p{pid}\nn{address}", "3773")
                return manifest
            with patch.object(host, "CONFIGURATION", config, create=True), patch.object(host, "versions"), \
                 patch.object(host, "command", side_effect=command), \
                 patch.object(host.guard, "process_identity", side_effect=lambda pid: {"pid": pid, "started": started}), \
                 patch.object(host.guard, "admit", side_effect=admit):
                first = host.capture(settings, folder)
                self.assertEqual(first["source_root"], str(candidate))
                self.assertEqual(first["ws_require_from"], str(anchor))
                self.assertEqual(first["network_config"]["sha256"], host.guard.file_digest(setting))
                (candidate / "package.json").write_text('{"merged":true}')
                self.assertNotEqual(host.capture(settings, folder)["baseline_file"], first["baseline_file"])
                for pid, started in [(22, "start B"), (21, "start C")]:
                    with self.subTest(pid=pid), self.assertRaises(host.guard.Hold):
                        host.capture(settings, folder)
                installed = host.capture(settings, folder, after_install=True)
                self.assertEqual(installed["processes"], [{"pid": pid, "started": started}])
                self.assertEqual(installed["network_config"], first["network_config"])
                setting.write_text('{"serverExposureMode":"local-only"}')
                address = "127.0.0.1:3773"
                with self.assertRaises(host.guard.Hold):
                    host.capture(settings, folder)
                with self.assertRaises(host.guard.Hold):
                    host.capture(settings, folder, after_install=True)
                later = folder / "next-run"
                later.mkdir()
                del settings["listenerAddresses"]
                pid, started = 77, "start D"
                second = host.capture(settings, later)
                self.assertEqual(second["processes"], [{"pid": 77, "started": "start D"}])
                self.assertEqual(second["listener_addresses"], [address])

    def test_strict_installer_runs_from_pinned_controls_and_requires_proof_and_rollback(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp).resolve()
            commit = "a" * 40
            proof = folder / "installed-proof.json"
            proof.write_text('{"verified":true}')
            proof.chmod(0o600)
            activity_dir = "/Users/christinesmith/Codex_Workroom/machines/elora/t3-activity"
            def launched(argv, env):
                self.assertEqual(host.json.loads((folder / "install-started.json").read_text())["commit"], commit)
            with patch.dict(host.os.environ, {"T3_LOCAL_ACTIVITY_DIR": "/wrong-activity-dir"}), \
                 patch.object(host, "CONFIGURATION", {"candidateRepository": "/candidate"}, create=True), \
                 patch.object(host, "CONFIG", "/config", create=True), patch.object(host, "gate"), \
                 patch.object(host, "preserve_checkpoint"), patch.object(host, "before_install"), \
                 patch.object(host, "command", side_effect=launched) as run, patch.object(host, "capture"), \
                 patch.object(host, "installed", return_value={"commitPrefix": commit[:12]}), \
                 patch.object(host, "retained_rollback", return_value="/verified/rollback"):
                result = host.deploy({"sourceRoot": "/live", "backupRoot": "/backups", "node": "/node",
                                      "baseDir": "/base", "localActivityDir": activity_dir},
                                     "elora", folder, commit, "/package.app")
            argv, env = run.call_args.args
            self.assertEqual(argv[1], str(host.ROOT / "launch-t3-code-macos.sh"))
            self.assertEqual(argv[argv.index("--source-root") + 1], "/candidate")
            self.assertEqual(env["T3CODE_DEPLOY_CODE_ONLY"], "1")
            self.assertEqual(env["T3_LOCAL_ACTIVITY_DIR"], activity_dir)
            self.assertEqual(env["T3CODE_POSTINSTALL_GUARD"], str(host.ROOT / "t3-nightly-macos-host.py"))
            self.assertNotIn("T3CODE_GUARD_MANIFEST", env)
            self.assertTrue(result["recovery"]["verified"])
            self.assertEqual(result["rollback"], "/verified/rollback")

    def test_interrupted_quiet_install_distinguishes_preflight_from_a_handoff(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp).resolve()
            prior = root / "run-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
            prior.mkdir(mode=0o700)
            folder = root / "run-current"
            folder.mkdir()
            commit = "a" * 40
            previous = "b" * 12
            swap = {"phase": "attempting", "commit": commit}
            def write(name, value):
                path = prior / name
                path.write_text(host.json.dumps(value))
                path.chmod(0o600)
            def receipt():
                write("result.json", {"runId": prior.name[4:], "result": "failed", "commit": commit,
                                      "swaps": {"elora": swap}})
            receipt()
            settings = {"backupRoot": str(root), "appPath": str(root / "T3.app")}
            with self.assertRaisesRegex(host.guard.Hold, "protocol"):
                host.unchanged(settings, folder, prior.name, commit)
            swap["protocol"] = "quiet-v1"
            receipt()
            self.assertEqual(host.unchanged(settings, folder, prior.name, commit), {"unchanged": True})
            host.mark_install_started(prior, commit)
            write("quiet-baseline.json", {"commit": commit, "previous": previous, "previousAsar": "old-digest"})
            with patch.object(host, "quiet") as quiet, \
                 patch.object(host, "installed", return_value={"commitPrefix": previous}) as installed, \
                 patch.object(host.guard, "file_digest", return_value="old-digest") as digest:
                self.assertEqual(host.unchanged(settings, folder, prior.name, commit), {"unchanged": True})
                quiet.assert_called_once_with(settings)
                installed.assert_called_once_with(settings, "elora", folder)
                digest.return_value = "changed"
                with self.assertRaisesRegex(host.guard.Hold, "previous"):
                    host.unchanged(settings, folder, prior.name, commit)
                digest.return_value = "old-digest"
                state = root / ".t3code-macos-deployment-state"
                state.write_text("phase=old-moved")
                state.chmod(0o600)
                with self.assertRaisesRegex(host.guard.Hold, "unfinished"):
                    host.unchanged(settings, folder, prior.name, commit)

    def test_rechecks_current_chats_and_previous_release_artifact_without_an_install(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            folder = root / "run-today"
            prior = root / "run-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
            folder.mkdir()
            prior.mkdir(mode=0o700)
            commit = "1" * 40
            def write(name, data):
                file = prior / name
                file.write_text(host.json.dumps(data))
                file.chmod(0o600)
            write("result.json", {"runId": prior.name[4:], "result": "landed", "commit": commit,
                                  "swaps": {"elora": {"phase": "accepted", "commit": commit, "rollback": "backup"}}})
            write("quiet-baseline.json", {"commit": commit, "candidateAsar": "release", "assets": {"asset": "digest"},
                                          "entry": "asset", "chats": {"old": {}}})
            current = {"today-a": {"m1": "new"}, "today-b": {"m2": "digest"}}
            with patch.object(host, "installed", return_value={"commitPrefix": commit[:12]}), \
                 patch.object(host.guard, "file_digest", return_value="release"), \
                 patch.object(host, "latest_messages", return_value=current), \
                 patch.object(host, "verify_web_and_chats", return_value={"servedChats": 2}) as read, \
                 patch.object(host, "retained_rollback", return_value="backup") as retained:
                proof = host.verify_current({}, folder, prior.name, commit)
                self.assertEqual(read.call_args.args[1]["chats"], current)
                self.assertEqual(read.call_args.args[1]["assets"], {"asset": "digest"})
                self.assertTrue(proof["recovery"]["verified"])
                self.assertEqual(proof["rollback"], "backup")
                retained.return_value = None
                self.assertEqual(host.verify_current({}, folder, prior.name, commit), {"superseded": True})
                read.assert_called_once()
                with patch.object(host.guard, "file_digest", return_value="rebuilt"):
                    self.assertEqual(host.verify_current({}, folder, prior.name, commit), {"superseded": True})
            write("result.json", {"runId": prior.name[4:], "commit": commit, "result": "failed"})
            with self.assertRaisesRegex(host.guard.Hold, "accepted"):
                host.verify_current({}, folder, prior.name, commit)

    def test_latest_message_digests_must_match_before_and_after(self):
        expected = {"t": {"m": host.guard.digest("old")}}
        data = {"projection": {"thread": {"id": "t"}, "messages": [{"id": "m", "text": "new"}]}}
        with self.assertRaisesRegex(host.guard.Hold, "message"):
            host.served_chats(expected, lambda path: data)
        data["projection"]["messages"][0]["text"] = "old"
        self.assertEqual(host.served_chats(expected, lambda path: data), 1)

    def test_disposable_detached_checkout_passes_exact_commit_installer(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            run = lambda *args: subprocess.check_output(["git", "-C", root, *args], text=True).strip()
            run("init", "--quiet")
            for file in ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "scripts/build-desktop-artifact.ts"]:
                path = root / file
                path.parent.mkdir(exist_ok=True)
                path.touch()
            run("add", ".")
            run("-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
                "commit", "-qm", "fixture")
            commit = run("rev-parse", "HEAD")
            run("checkout", "-q", "--detach", commit)
            result = subprocess.run(["/bin/bash", str(HERE / "launch-t3-code-macos.sh"),
                                     "--dry-run", "--build-only", "--source-root", str(root.resolve()),
                                     "--expected-branch", "HEAD", "--expected-commit", commit],
                                    text=True, capture_output=True)
            self.assertEqual(result.returncode, 0, result.stderr)


if __name__ == "__main__":
    unittest.main()
