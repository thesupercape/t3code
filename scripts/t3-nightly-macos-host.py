#!/usr/bin/env python3
"""Fixed no-model host operations for the macOS nightly controller."""
from contextlib import closing
from datetime import datetime
from zoneinfo import ZoneInfo
import hashlib
import http.client
import importlib.util
import json
import os
import re
from pathlib import Path
import plistlib
import pwd
import shlex
import shutil
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
import urllib.request
import uuid

sys.dont_write_bytecode = True
ROOT = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("activation_guard", ROOT / "macos-activation-guard.py")
guard = importlib.util.module_from_spec(spec)
spec.loader.exec_module(guard)


def command(argv, env=None):
    controls = Path.home() / "Codex_Workroom/task_evidence/otis-control"
    guard.require(not any((controls / name).exists() for name in ("STOP-ALL", "STOP-t3-nightly-sync")),
                  "nightly update is stopped")
    return subprocess.check_output(argv, text=True, env=env).strip()


class QuietHold(Exception):
    """A measured condition that makes an otherwise valid install wait."""


def power_and_hid(power, hid):
    on_ac = "Now drawing from 'AC Power'" in power
    battery = re.search(r"(\d+)%", power)
    guard.require(on_ac or ("Now drawing from 'Battery Power'" in power and battery), "unknown power source")
    if not on_ac and int(battery[1]) < 40:
        raise QuietHold(f"Mac is on battery at {battery[1]}%")
    values = re.findall(r'"HIDIdleTime"\s*=\s*(\d+)', hid)
    guard.require(bool(values), "keyboard and mouse idle time unavailable")
    seconds = min(map(int, values)) // 10**9
    if seconds <= 1200:
        raise QuietHold(f"Christine is at the Mac (last input {seconds} seconds ago; installer needs 20 quiet minutes)")
    return {"idleSeconds": seconds, "power": "AC" if on_ac else f"battery {battery[1]}%"}


T3_ARG_PATTERN = re.compile(
    r"(?:Developer/t3code(?:-[^\s/]+)?|(?:/|^)\.t3(?:/|\s|$)|/Applications/T3\s+Code|"
    r"t3-nightly|launch-t3-code-macos|t3-release-elora|t3-lanes|t3-orla)"
)


def _path_touches_t3(path_text, home="", base_dir="", extra_roots=()):
    if not path_text:
        return False
    normalized = os.path.normpath(path_text)
    if normalized == "/Applications/T3 Code" or normalized.startswith("/Applications/T3 Code"):
        return True
    roots = [os.path.normpath(r) for r in extra_roots if r]
    if base_dir:
        roots.append(os.path.normpath(base_dir))
    if home:
        home_norm = os.path.normpath(home)
        roots.extend([
            os.path.join(home_norm, "Developer/t3code"),
            os.path.join(home_norm, ".t3"),
            os.path.join(home_norm, ".local/share/t3-nightly"),
            os.path.join(home_norm, "Library/Logs/claude-burn/t3-lanes"),
            os.path.join(home_norm, "Library/Logs/claude-burn/t3-orla"),
        ])
        dev_prefix = os.path.join(home_norm, "Developer/t3code-")
        if normalized.startswith(dev_prefix):
            return True
    for root in roots:
        if normalized == root or normalized.startswith(root + os.sep):
            return True
    return bool(re.search(r"(?:^|/)Developer/t3code(?:-[^/]+)?(?:/|$)", normalized))


def is_t3_touching_agent(pid, args, cwd, *, t3_pids=(), home="", base_dir="", extra_roots=()):
    resolved_t3_pids = t3_pids() if callable(t3_pids) else t3_pids
    if pid in resolved_t3_pids:
        return True
    if cwd is None:
        return True  # Fail-closed when process CWD cannot be verified.
    if _path_touches_t3(cwd, home=home, base_dir=base_dir, extra_roots=extra_roots):
        return True
    if T3_ARG_PATTERN.search(args):
        return True
    return False


def t3_descendant_pids(ps_rows, app_path="/Applications/T3 Code (Alpha).app"):
    """Return PIDs of T3 Code and all its descendants from `ps -o pid=,ppid=,comm=` rows."""
    children = {}
    roots = set()
    app_prefix = os.path.normpath(app_path)
    for row in ps_rows.splitlines():
        parts = row.split(None, 2)
        if len(parts) < 3:
            continue
        pid, ppid, comm = int(parts[0]), int(parts[1]), parts[2]
        children.setdefault(ppid, []).append(pid)
        if comm.startswith(app_prefix) or comm.startswith("/Applications/T3 Code"):
            roots.add(pid)
    descendants = set()
    stack = list(roots)
    while stack:
        current = stack.pop()
        if current in descendants:
            continue
        descendants.add(current)
        stack.extend(children.get(current, ()))
    return descendants


def working_processes(rows, own_group, arguments, cwd_for_pid=None, *,
                      t3_pids=(), home="", base_dir="", extra_roots=()):
    agents = 0
    audio = False
    for row in rows.splitlines():
        pid, group, state, comm = row.split(None, 3)
        name = Path(comm).name
        if int(group) == own_group or "Z" in state or "T" in state:
            continue
        if name == "CptHost":
            raise QuietHold("a Zoom meeting is in progress")
        if name in {"afplay", "say", "private-audio-player"}:
            audio = True
        if name not in {"codex", "claude", "bash"}:
            continue
        pid_int = int(pid)
        argv = arguments(pid_int)
        if not argv.startswith(comm + " "):
            continue
        args = argv[len(comm) + 1:]
        if name == "bash" and re.match(r"/[^\n]*?/scripts/launch-t3-code-macos\.sh(?:\s|$)", args) and (
                "--skip-build" in args.split() and "--dry-run" not in args.split()):
            raise QuietHold("another guarded desktop installer is running")
        is_codex_exec = name == "codex" and re.match(r"exec(?:\s|$)", args) is not None
        # A stream-json input listener may be idle between requests.
        is_claude_print = (name == "claude" and "--input-format stream-json" not in args and
                           re.match(r"(?:-[\w-]+\s+[^ ]+\s+)*(?:--print|-p)(?:\s|$)", args) is not None)
        if is_codex_exec or is_claude_print:
            cwd = cwd_for_pid(pid_int) if cwd_for_pid is not None else None
            if is_t3_touching_agent(pid_int, args, cwd, t3_pids=t3_pids,
                                    home=home, base_dir=base_dir, extra_roots=extra_roots):
                agents += 1
    return agents, audio


def read_database(path):
    return closing(sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True))


def inactive_deck_views(home, observed, now):
    """The walkthrough/display and helper do not load the dashboard microphone.
    Require a current native receipt AND capture report for each running window.
    """
    def fresh(at):
        return type(at) in (float, int) and 0 <= now - at <= 35

    exe = "/Applications/CodexDeck.app/Contents/MacOS/CodexDeck"
    try:
        version = observed["version"]
        if not isinstance(version, str) or not version:
            return False
        required = {}
        for name, paths in (("page", {"/walkthrough": "walkthrough", "/display": "display"}),
                            ("helper", {"/next-step": "helper"})):
            receipt = json.loads((home / f".codexdeck/native-{name}-version.json").read_text())
            proc, page = receipt["process"], receipt["page"]
            if (not fresh(receipt["observed_at"]) or proc["executable"] != exe
                    or proc["bundle"] != "com.christine.codexdeck.dashboard"
                    or page["ready"] != "complete" or page["version"] != version
                    or type(proc["pid"]) is not int or proc["pid"] <= 0):
                return False
            required[proc["pid"]] = paths[page["page"]]
        if len(required) != 2:
            return False
        processes = command(["/bin/ps", "-U", home.name, "-o", "pid=,comm="])
        live = {int(pid) for pid, path in (line.split(None, 1) for line in processes.splitlines())
                if path == exe}
        if live != required.keys():
            return False
        seen = set()
        draft = False
        for row in observed["pages"]:
            path = row["page"]
            if not fresh(row["at"]):
                continue
            if path == "/":
                return False
            if not path.startswith("/_deck_restart/"):
                continue
            surface = path.split("/")[2]
            if (surface not in required.values() or surface in seen or
                    row["have"] not in (version + ":clear-off", version + ":draft-off")):
                return False
            seen.add(surface)
            draft |= row["have"] == version + ":draft-off"
        if seen != set(required.values()):
            return False
        if draft:
            raise QuietHold("a Deck draft or dialog is open")
        return True
    except (OSError, ValueError, TypeError, KeyError, IndexError, AttributeError, subprocess.SubprocessError):
        return False


def deck_listener_quiet(home):
    with read_database(home / ".codexdeck/deck.db") as db:
        row = db.execute("SELECT value FROM meta WHERE key='native_listener'").fetchone()
    listener = json.loads(row[0]) if row else None
    guard.require(isinstance(listener, dict), "Deck listener state unavailable")
    state = listener.get("state")
    if state == "call" or listener.get("call") is True:
        raise QuietHold("a Deck call is in progress")
    at = listener.get("at")
    if state == "hearing" or listener.get("hearing") is True:
        raise QuietHold("the Deck is hearing speech")
    guard.require(state in ("listening", "paused"), "Deck listener has not confirmed listening or paused")
    observed = None
    try:
        with urllib.request.urlopen("http://127.0.0.1:8787/versionz?seen=1", timeout=2) as response:
            observed = json.load(response)
    except (OSError, ValueError, http.client.HTTPException):
        pass
    now = time.time()
    if not (type(at) in (int, float) and 0 <= now - at <= 35):
        guard.require(state == "paused" and type(at) in (int, float) and at < now - 35
                      and inactive_deck_views(home, observed, now),
                      "Deck listener heartbeat unavailable or stale")
    if not isinstance(observed, dict) or not isinstance(observed.get("pages"), list):
        return
    version = observed.get("version")
    if not isinstance(version, str) or not version:
        return
    for page in observed["pages"]:
        if not isinstance(page, dict) or not str(page.get("page")).startswith("/_deck_restart/dashboard/"):
            continue
        at = page.get("at")
        if (type(at) in (int, float) and 0 <= time.time() - at <= 35
                and page.get("have") in (version + ":clear-busy", version + ":draft-busy")):
            raise QuietHold("the Deck is hearing speech or recording")


def local_host_name():
    try:
        result = subprocess.run(["/usr/sbin/scutil", "--get", "LocalHostName"],
                                capture_output=True, text=True, check=False)
        return result.stdout.strip() if result.returncode == 0 else ""
    except OSError:
        return ""


def host_matches(expected):
    if socket.gethostname() == expected:
        return True
    if expected.endswith(".local"):
        local = local_host_name()
        if local and local == expected[:-len(".local")]:
            return True
    return False


def require_host_identity(host):
    home = host["home"]
    guard.require(host_matches(host["hostname"]) and str(Path.home()) == home
                  and pwd.getpwuid(os.getuid()).pw_name == Path(home).name,
                  "nightly host identity changed")


def quiet(host):
    require_host_identity(host)
    proof = power_and_hid(command(["/usr/bin/pmset", "-g", "batt"]),
                          command(["/usr/sbin/ioreg", "-c", "IOHIDSystem"]))
    rows = command(["/bin/ps", "-U", Path.home().name, "-o", "pid=,pgid=,state=,comm="])

    def arguments(pid):
        try:
            return command(["/bin/ps", "-ww", "-p", str(pid), "-o", "command="])
        except subprocess.CalledProcessError as error:
            if error.returncode == 1 and not error.output:
                return ""  # The observed process exited before the argument read.
            raise

    def cwd_for_pid(pid):
        try:
            output = command(["/usr/sbin/lsof", "-a", "-p", str(pid), "-d", "cwd", "-Fn"])
        except subprocess.CalledProcessError:
            return None
        for line in output.splitlines():
            if line.startswith("n") and len(line) > 1:
                return line[1:]
        return None

    t3_pids_cache = None

    def resolve_t3_pids():
        nonlocal t3_pids_cache
        if t3_pids_cache is None:
            try:
                tree_rows = command(["/bin/ps", "-U", Path.home().name, "-o", "pid=,ppid=,comm="])
                t3_pids_cache = t3_descendant_pids(tree_rows, host.get("appPath", "/Applications/T3 Code (Alpha).app"))
            except subprocess.CalledProcessError:
                t3_pids_cache = set()
        return t3_pids_cache

    extra_roots = [
        host.get("sourceRoot", ""),
        globals().get("CONFIGURATION", {}).get("candidateRepository", ""),
    ]
    agents, audio = working_processes(
        rows,
        os.getpgrp(),
        arguments,
        cwd_for_pid=cwd_for_pid,
        t3_pids=resolve_t3_pids,
        home=host["home"],
        base_dir=host["baseDir"],
        extra_roots=extra_roots,
    )
    if agents:
        raise QuietHold("one T3 background coding agent is running" if agents == 1 else f"{agents} T3 background coding agents are running")
    if audio:
        raise QuietHold("speech playback is in progress")
    deck_listener_quiet(Path(host["home"]))
    with read_database(Path(host["home"]) / ".codexdeck/spoken-room.db") as db:
        lease_type, until = db.execute("""SELECT json_type(value,'$.lease'),
            json_extract(value,'$.lease.until') FROM control WHERE id=1""").fetchone()
        guard.require(lease_type in ("null", "object"), "unknown speech lease state")
        if lease_type == "object" and float(until) > time.time():
            raise QuietHold("speech playback is in progress")
    with read_database(Path(host["baseDir"]) / "userdata/statev2.sqlite") as db:
        db.execute("BEGIN")
        terminal = "('completed','interrupted','failed','cancelled','rolled_back')"
        runs = db.execute(f"""SELECT count(*) FROM orchestration_v2_projection_runs
            WHERE status IS NULL OR status NOT IN {terminal}""").fetchone()[0]
        turns = db.execute(f"""SELECT count(*) FROM orchestration_v2_projection_provider_turns t
            LEFT JOIN orchestration_v2_projection_run_attempts a ON a.attempt_id=t.run_attempt_id
            LEFT JOIN orchestration_v2_projection_runs r ON r.run_id=a.run_id
            LEFT JOIN orchestration_v2_projection_nodes n ON n.node_id=t.node_id
            LEFT JOIN orchestration_v2_projection_provider_threads pt ON pt.provider_thread_id=t.provider_thread_id
            WHERE t.status IN ('running','pending') AND t.completed_at IS NULL AND NOT
               (coalesce(r.status,'unknown') IN {terminal} AND coalesce(a.status,'unknown') IN {terminal}
                AND coalesce(n.status,'unknown') IN {terminal} AND coalesce(pt.status,'unknown')='idle')""").fetchone()[0]
        if runs or turns:
            raise QuietHold(f"T3 has unfinished work ({runs} runs, {turns} unresolved provider turns).")
        pending = db.execute("""SELECT runtime_request_id,payload_json FROM orchestration_v2_projection_runtime_requests
            WHERE status='pending' ORDER BY runtime_request_id""").fetchall()
        if any(json.loads(payload).get("responseCapability", {}).get("type") != "message" for _, payload in pending):
            raise QuietHold("a T3 request needs a live agent to answer")
    return dict(proof, pendingDigest=guard.digest(pending), pendingCount=len(pending), admitted=True)


def versions(host):
    value = json.loads(command([str(Path(host["home"]) / ".local/bin/codex"),
                                "app-server", "daemon", "version"]))
    guard.require(value.get("status") == "running" and value.get("appServerVersion")
                  and value["appServerVersion"] == value.get("managedCodexVersion"),
                  "managed Codex daemon version is unavailable or differs")


def source_root(host):
    config = globals().get("CONFIGURATION", {})
    if config.get("deployTarget") == "elora":
        return Path(config["candidateRepository"])
    return Path(host["sourceRoot"])


def capture(host, folder, name="elora", *, after_install=False):
    require_host_identity(host)
    versions(host)
    endpoint = "http://127.0.0.1:3773"
    raw = command(["/usr/sbin/lsof", "-nP", "-a", "-iTCP:3773", "-sTCP:LISTEN", "-Fpn"])
    pids = {int(line[1:]) for line in raw.splitlines() if line.startswith("p")}
    guard.require(len(pids) == 1, "one exact listener required")
    pid = next(iter(pids))
    source = source_root(host)
    isolated = globals().get("CONFIGURATION", {}).get("deployTarget") == "elora"
    identity = str(source / "package.json") if isolated else host.get("identityFile", str(source / "package.json"))
    if isolated:
        # Active checkpoint admission reads the database and does not open a native websocket.
        websocket = [source / "apps/server/package.json"]
    else:
        websocket = [ROOT / "node_modules/ws/package.json"] if (ROOT / "node_modules/ws/package.json").is_file() else list((source / "node_modules/.pnpm").glob("ws@8*/node_modules/ws/package.json"))
        guard.require(len(websocket) == 1, "one supported native websocket dependency is required")
    commit = command(["git", "-C", str(source), "rev-parse", "HEAD"])
    identity_digest = guard.file_digest(identity)
    path = folder / "current-manifest.json"
    environment_file = str(Path(host["baseDir"]) / "userdata/environment-id")
    pins = (guard.desktop_listener_pins(environment_file, "3773") if name == "elora"
            else {"listener_addresses": ["127.0.0.1:3773"]})
    processes = [guard.process_identity(pid)]
    if path.exists() or after_install:
        prior = guard.load_manifest(str(path))
        guard.require(all(prior.get(key) == value for key, value in pins.items()),
                      "listener settings changed during the run")
        guard.require(after_install or processes == prior["processes"], "listener process changed during the run")
        if (isolated and not after_install and prior["commit"] == commit and prior["source_root"] == str(source)
                and prior["candidate_identity_sha256"] == identity_digest and prior["expires_at"] > time.time()):
            return guard.admit(prior)
    manifest = dict(version=1, task="T-Z9T3", active_checkpoint=True, hostname=host["hostname"],
                    user=Path.home().name, home=host["home"], expires_at=time.time() + 7200,
                    environment_id=host["environmentId"], endpoint=endpoint,
                    database=str(Path(host["baseDir"]) / "userdata/state.sqlite"),
                    environment_file=environment_file, processes=processes, listener_pid=pid,
                    **pins, source_root=str(source),
                    commit=commit,
                    candidate_identity_file=identity, candidate_identity_sha256=identity_digest,
                    allocation_bytes=1024 * 1024, baseline_file=str(folder / ("baseline-" + uuid.uuid4().hex + ".json")),
                    node=host["node"], ws_require_from=str(websocket[0]), native_socket=host["nativeSocket"])
    path.write_text(json.dumps(manifest))
    path.chmod(0o600)
    state = guard.admit(guard.load_manifest(str(path)), capture=True)
    return state


def gate(host, folder):
    versions(host)
    manifest = guard.load_manifest(str(folder / "current-manifest.json"))
    guard.require(manifest.get("active_checkpoint") is True, "active checkpoint admission required")
    return guard.admit(manifest)


def admission_summary(proof):
    state = proof["state"]
    result = {key: state[key] for key in ("activeRuns", "pendingApprovals", "childAgents", "held")}
    guard.require(all(type(value) is int and value >= 0 for value in result.values()),
                  "active checkpoint counts unavailable")
    return dict(result, admitted=True)


def preserve_checkpoint(folder):
    source = guard.private_file(folder / "current-manifest.json")
    target = folder / "checkpoint-manifest.json"
    if target.exists():
        guard.require(guard.private_file(target).read_bytes() == source.read_bytes(),
                      "prior checkpoint requires reconciliation")
    else:
        with target.open("xb") as stream:
            os.chmod(target, 0o600)
            stream.write(source.read_bytes())
            stream.flush()
            os.fsync(stream.fileno())
        descriptor = os.open(folder, os.O_RDONLY)
        try:
            os.fsync(descriptor)
        finally:
            os.close(descriptor)


def verify_checkpoint(folder):
    proof = json.loads(command(["/usr/bin/python3", str(ROOT / "macos-active-checkpoint.py"),
                                "--manifest", str(folder / "checkpoint-manifest.json"), "--verify"]))
    guard.require(proof.get("verified") is True, "active checkpoint recovery unverified")
    return proof


def reconcile(host, name, folder, prior_name, commit):
    guard.require(re.fullmatch(r"run-[a-f0-9-]{36}", prior_name) is not None,
                  "prior run directory identity differs")
    prior = folder.parent / prior_name
    guard.require(prior.is_dir() and not prior.is_symlink(), "prior run directory unavailable")
    proof = installed(host, name, folder)
    guard.require(re.fullmatch(r"[a-f0-9]{40}", commit) is not None
                  and commit.startswith(proof["commitPrefix"]), "prior installed source differs")
    versions(host)
    if name == "elora" and (prior / "quiet-baseline.json").is_file():
        return dict(proof, recovery=installation_readback(host, prior), rollback=retained_rollback(host, prior))
    return dict(proof, recovery=verify_checkpoint(prior))


def backend_args(host, folder, commit):
    m = json.loads((folder / "current-manifest.json").read_text())
    argv = shlex.split(command(["/bin/ps", "-ww", "-p", str(m["listener_pid"]), "-o", "command="]))
    entries = [item for item in argv if item.endswith("/dist/bin.mjs")]
    guard.require(len(entries) == 1, "exact installed backend entry unavailable")
    return [host["node"], str(ROOT / "deploy-macos-backend.mjs"), "--candidate", str(folder / "candidate"),
            "--commit", commit, "--node", host["node"], "--old-node", argv[0], "--old-entry", entries[0],
            "--expected-old-pid", str(m["listener_pid"]), "--base-dir", host["baseDir"],
            "--backup-root", host["backupRoot"], "--smoke-home", str(folder / "smoke")]


def installed(host, name, folder):
    manifest = guard.load_manifest(str(folder / "current-manifest.json"))
    guard.check_pins(manifest)
    process_command = command(["/bin/ps", "-ww", "-p", str(manifest["listener_pid"]), "-o", "command="])
    argv = shlex.split(process_command)
    if name == "millie":
        entries = [item for item in argv if re.fullmatch(re.escape(host["home"]) + r"/\.local/lib/t3-fork/[0-9a-f]{40}/dist/bin\.mjs", item)]
        guard.require(len(entries) == 1, "installed backend entry is uncertain")
        prefix = Path(entries[0]).parent.parent.name
        guard.require((Path(entries[0]).parent.parent / ".t3-source-commit").read_text().strip() == prefix,
                      "installed backend source marker differs")
    else:
        app = Path(host.get("appPath", "/Applications/T3 Code (Alpha).app"))
        asar = app / "Contents/Resources/app.asar"
        executable = plistlib.loads((app / "Contents/Info.plist").read_bytes())["CFBundleExecutable"]
        guard.require(process_command.startswith(str(app / "Contents/MacOS" / executable) + " ")
                      and str(asar / "apps/server/dist/bin.mjs") + " " in process_command,
                      "installed desktop backend entry is uncertain")
        start = time.mktime(time.strptime(command(["/bin/ps", "-p", str(manifest["listener_pid"]), "-o", "lstart="])))
        guard.require(asar.stat().st_mtime <= start + 1, "desktop archive changed after its backend started")
        script = "const a=require('node:module').createRequire(process.argv[1])('@electron/asar');console.log(JSON.parse(a.extractFile(process.argv[2],'package.json')).t3codeCommitHash)"
        prefix = command([host["node"], "-e", script, str(source_root(host) / "scripts/package.json"), str(asar)])
        guard.require(re.fullmatch(r"[0-9a-f]{12,40}", prefix), "installed desktop source marker unavailable")
    return {"commitPrefix": prefix}


def readback_client(host):
    # Job 90's local adapter issues/revokes a scoped read token through the installed T3 CLI.
    sys.path.insert(0, str(Path(host["home"]) / "Codex_Workroom/Automation_Harnesses/nightly_maintenance"))
    from t3_runtime import T3Runtime
    return T3Runtime(home=host["baseDir"], timeout=45)


def latest_messages(host, thread_ids=None):
    with read_database(Path(host["baseDir"]) / "userdata/statev2.sqlite") as db:
        db.execute("BEGIN")
        if thread_ids is None:
            thread_ids = [row[0] for row in db.execute("""SELECT t.thread_id FROM orchestration_v2_projection_threads t
                WHERE t.deleted_at IS NULL AND t.archived_at IS NULL AND EXISTS (SELECT 1 FROM
                orchestration_v2_projection_messages m WHERE m.thread_id=t.thread_id AND m.role='assistant'
                AND m.streaming=0) ORDER BY t.updated_at DESC, t.thread_id LIMIT 2""")]
        guard.require(len(thread_ids) == 2, "two chat histories required for release verification")
        expected = {}
        for thread in thread_ids:
            rows = db.execute("""SELECT message_id,json_extract(payload_json,'$.text') FROM
                orchestration_v2_projection_messages WHERE thread_id=? AND role IN ('user','assistant')
                AND streaming=0 ORDER BY created_at DESC,message_id DESC LIMIT 2""", (thread,)).fetchall()
            guard.require(bool(rows), "chat has no settled recent messages")
            expected[thread] = {identifier: guard.digest(text) for identifier, text in rows}
        return expected


def served_chats(expected, get):
    for thread, digests in expected.items():
        view = get("/api/orchestration/threads/" + urllib.parse.quote(thread, safe="") + "/bounded?deferWork=1")["projection"]
        guard.require(view["thread"]["id"] == thread, "server returned a different chat")
        messages = {row["id"]: guard.digest(row.get("text")) for row in view["messages"] if row["id"] in digests}
        guard.require(digests == messages, "latest served message differs from the saved chat")
    return sum(map(len, expected.values()))


def verify_web_and_chats(host, baseline, after):
    client = readback_client(host)
    descriptor = client.descriptor()
    guard.require(descriptor["origin"] == "http://127.0.0.1:3773", "T3 readback origin changed")
    env = client._http_request("GET", "/.well-known/t3/environment", None, None)
    guard.require(env.get("environmentId") == host["environmentId"]
                  and env.get("capabilities", {}).get("guardedContinuation") is True,
                  "environment identity or guarded continuation differs")
    session = client._http_request("GET", "/api/auth/session", None, None)
    guard.require(isinstance(session.get("authenticated"), bool), "session health endpoint unavailable")
    expected = baseline["chats"]
    guard.require(latest_messages(host, list(expected)) == expected, "latest saved messages changed during update")
    served = served_chats(expected, lambda path: client._request("GET", path))
    guard.require(not client.auth_cleanup_failed, "chat readback session cleanup failed")
    if after:
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), guard.NoRedirect())
        def fetch(path):
            with opener.open(descriptor["origin"] + path, timeout=30) as response:
                return response.read()
        index = fetch("/")
        guard.require(baseline["entry"].encode() in index, "served web entry differs from the built release")
        for asset, digest in baseline["assets"].items():
            guard.require(hashlib.sha256(fetch(asset)).hexdigest() == digest,
                          f"served feature bundle differs: {asset}")
    return dict(servedChats=len(expected), matchingLatestMessages=served, environmentId=env["environmentId"])


def built_features(host, app):
    return json.loads(command([host["node"], str(ROOT / "t3-nightly-web-proof.cjs"),
                               str(source_root(host) / "scripts/package.json"),
                               str(Path(app) / "Contents/Resources/app.asar")]))


def check_install_time(now=None):
    central = (now or datetime.now(ZoneInfo("America/Chicago"))).astimezone(ZoneInfo("America/Chicago"))
    if 6 <= central.hour < 10 or (central.hour == 5 and central.minute >= 55):
        raise QuietHold("Waiting until 10 AM Central to install T3")


def before_install(host, folder, commit, app):
    check_install_time()
    state = quiet(host)
    current = gate(host, folder)
    guard.require(current["state"]["activeRuns"] == 0, "active run appeared during quiet admission")
    before = installed(host, "elora", folder)["commitPrefix"]
    source = CONFIGURATION["candidateRepository"]
    command(["git", "-C", source, "merge-base", "--is-ancestor", before, commit])
    command(["git", "-C", source, "merge-base", "--is-ancestor", "29daa650819f8f1f7ca0f74e8cb3e8abb1f6b3c9", commit])
    baseline = dict(commit=commit, previous=before, previousAsar=guard.file_digest(desktop_asar(host)),
                    candidateAsar=guard.file_digest(Path(app) / "Contents/Resources/app.asar"),
                    pendingDigest=state["pendingDigest"], chats=latest_messages(host), **built_features(host, app))
    verify_web_and_chats(host, baseline, after=False)
    with (folder / "quiet-baseline.json").open("x") as handle:
        os.fchmod(handle.fileno(), 0o600)
        json.dump(baseline, handle)
        handle.flush()
        os.fsync(handle.fileno())


def desktop_asar(host):
    return Path(host.get("appPath", "/Applications/T3 Code (Alpha).app")) / "Contents/Resources/app.asar"


def strict_gate(host, folder):
    check_install_time()
    baseline = json.loads(guard.private_file(folder / "quiet-baseline.json").read_text())
    state = quiet(host)
    if state["pendingDigest"] != baseline["pendingDigest"]:
        raise QuietHold("pending agent requests changed during installer preparation")
    gate(host, folder)
    guard.require(guard.file_digest(desktop_asar(host)) == baseline["previousAsar"],
                  "installed bundle changed during installer preparation")


def installation_readback(host, folder):
    baseline = json.loads(guard.private_file(folder / "quiet-baseline.json").read_text())
    guard.require(guard.file_digest(desktop_asar(host)) == baseline["candidateAsar"],
                  "installed archive differs from guarded release")
    proof = verify_web_and_chats(host, baseline, after=True)
    m = guard.load_manifest(str(folder / "checkpoint-manifest.json"))
    original = json.loads(guard.private_file(m["baseline_file"]).read_text())
    guard.require(original["manifest_sha256"] == m["_manifest_sha256"] and original["environment_id"] == host["environmentId"]
                  and not original["state"]["runs"], "saved idle checkpoint identity differs")
    spec = importlib.util.spec_from_file_location("checkpoint", ROOT / "macos-active-checkpoint.py")
    checkpoint = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(checkpoint)
    result = checkpoint.verify(original["state"], m["database"])
    guard.require(result["verified"], "pre-install checkpoint readback differed")
    return dict(result, **proof, servedFeatureBundles=list(baseline["assets"]))


def retained_rollback(host, folder, *, expected=None):
    baseline = json.loads(guard.private_file(folder / "quiet-baseline.json").read_text())
    root = Path(host["backupRoot"])
    path = root / "latest-apfs-rollback.json"
    if expected and not os.path.lexists(path):
        return None
    marker = json.loads(guard.private_file(path).read_text())
    backup, app = Path(marker["directory"]), Path(marker["previous_app"])
    live = desktop_asar(host).parents[2]
    guard.require(marker.get("marker") == "t3-desktop-apfs-v1" and backup.resolve().parent == root
                  and re.fullmatch(r"\d{8}-\d{6}-\d+", backup.name), "rollback marker identity differs")
    if expected and str(backup) != expected:
        return None
    guard.require(not app.is_symlink() and app == live.parent / ("." + live.stem + ".previous." + backup.name + ".app")
                  and guard.file_digest(app / "Contents/Resources/app.asar") == baseline["previousAsar"]
                  and (backup / "t3-home/userdata/statev2.sqlite").is_file(),
                  "rollback marker or saved previous bundle differs")
    return str(backup)


def prior_receipt(folder, prior_name, commit):
    guard.require(re.fullmatch(r"run-[a-f0-9-]{36}", prior_name) and re.fullmatch(r"[a-f0-9]{40}", commit),
                  "prior installed release identity is invalid")
    prior = folder.parent / prior_name
    guard.require(prior.is_dir() and not prior.is_symlink() and prior.stat().st_uid == os.getuid()
                  and not prior.stat().st_mode & 0o077, "prior release evidence directory changed")
    result = json.loads(guard.private_file(prior / "result.json").read_text())
    guard.require(result.get("runId") == prior_name[4:], "prior receipt does not belong to its directory")
    return prior, result, result.get("swaps", {}).get("elora", {})


def mark_install_started(folder, commit):
    target = folder / "install-started.json"
    with tempfile.NamedTemporaryFile(mode="w", dir=folder) as pending:
        json.dump({"commit": commit, "directory": folder.name, "protocol": "quiet-v1"}, pending)
        pending.flush()
        os.fsync(pending.fileno())
        os.link(pending.name, target)
        directory = os.open(folder, os.O_RDONLY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)


def unchanged(host, folder, prior_name, commit):
    prior, result, swap = prior_receipt(folder, prior_name, commit)
    guard.require(result.get("result") == "failed" and swap.get("phase") == "attempting" and
                  swap.get("protocol") == "quiet-v1" and swap.get("commit") == commit,
                  "prior attempt does not have the strict installer handoff protocol")
    marker = prior / "install-started.json"
    if not os.path.lexists(marker):
        return {"unchanged": True}
    guard.require(json.loads(guard.private_file(marker).read_text()) ==
                  {"commit": commit, "directory": prior_name, "protocol": "quiet-v1"},
                  "prior installer handoff identity changed")
    baseline = json.loads(guard.private_file(prior / "quiet-baseline.json").read_text())
    quiet(host)
    state = Path(host["backupRoot"]) / ".t3code-macos-deployment-state"
    if os.path.lexists(state):
        fields = dict(line.split("=", 1) for line in guard.private_file(state).read_text().splitlines())
        guard.require(fields.get("phase") == "accepted" and
                      fields.get("app_path") == str(desktop_asar(host).parents[2]) and
                      Path(fields.get("run_dir", "")).parent == Path(host["backupRoot"]),
                      "unfinished deployment state requires installer reconciliation")
    proof = installed(host, "elora", folder)
    guard.require(baseline["commit"] == commit and baseline["previous"] == proof["commitPrefix"] and
                  not commit.startswith(proof["commitPrefix"]) and
                  guard.file_digest(desktop_asar(host)) == baseline["previousAsar"],
                  "the previous installed bundle could not be verified")
    return {"unchanged": True}


def verify_current(host, folder, prior_name, commit):
    prior, result, swap = prior_receipt(folder, prior_name, commit)
    guard.require(result.get("result") == "landed" and
                  result.get("commit") == commit and swap.get("phase") == "accepted" and
                  swap.get("commit") == commit and swap.get("rollback"),
                  "prior nightly lacks an accepted release and rollback")
    baseline = json.loads(guard.private_file(prior / "quiet-baseline.json").read_text())
    proof = installed(host, "elora", folder)
    guard.require(baseline["commit"] == commit and commit.startswith(proof["commitPrefix"]),
                  "installed source differs from the accepted release")
    if guard.file_digest(desktop_asar(host)) != baseline["candidateAsar"]:
        return {"superseded": True}
    rollback = retained_rollback(host, prior, expected=swap["rollback"])
    if rollback is None:
        return {"superseded": True}
    baseline["chats"] = latest_messages(host)
    recovery = verify_web_and_chats(host, baseline, after=True)
    return dict(proof, recovery=dict(recovery, verified=True, servedFeatureBundles=list(baseline["assets"])),
                rollback=rollback)


def prepare(host, folder, commit):
    guard.require((folder / "candidate/.t3-source-commit").read_text().strip() == commit, "candidate commit differs")
    node = Path(host["node"])
    env = dict(os.environ, PATH=str(node.parent) + ":" + os.environ.get("PATH", ""),
               VITE_OTIS_ENABLED="false", VITE_OTIS_CALL_ENABLED="false")
    command(backend_args(host, folder, commit) + ["--dry-run"], env)


def deploy(host, name, folder, commit, app=None):
    gate(host, folder)
    preserve_checkpoint(folder)
    env = dict(os.environ, PATH=str(Path(host["node"]).parent) + ":" + os.environ.get("PATH", ""),
               T3_NIGHTLY_CONFIG=str(CONFIG), T3_NIGHTLY_HOST=name, T3_NIGHTLY_FOLDER=str(folder),
               T3CODE_GUARD_MANIFEST=str(folder / "current-manifest.json"),
               T3CODE_PRESTOP_GUARD=str(Path(__file__).resolve()))
    env.pop("T3_LOCAL_ACTIVITY_DIR", None)
    if name == "elora" and CONFIGURATION.get("candidateRepository"):
        before_install(host, folder, commit, app)
        env.pop("T3CODE_GUARD_MANIFEST")
        if "localActivityDir" in host:
            env["T3_LOCAL_ACTIVITY_DIR"] = host["localActivityDir"]
        env.update(T3CODE_HOME=host["baseDir"], T3CODE_DEPLOY_CODE_ONLY="1",
                   T3CODE_PRESERVE_PENDING_REQUESTS="1", T3CODE_PREPARED_APP=app,
                   T3CODE_POSTINSTALL_GUARD=str(Path(__file__).resolve()))
        args = ["/bin/bash", str(ROOT / "launch-t3-code-macos.sh"), "--source-root", CONFIGURATION["candidateRepository"],
                "--expected-branch", "HEAD", "--expected-commit", commit, "--backup-root", host["backupRoot"],
                "--artifact-dir", str(folder / "activation"), "--arch", "arm64", "--skip-build",
                "--wait-seconds", "200", "--downtime-budget", "240"]
        mark_install_started(folder, commit)
        try:
            command(args, env)
        except subprocess.CalledProcessError:
            refusal = folder / "quiet-refusal.txt"
            if refusal.is_file():
                proof = installed(host, name, folder)
                baseline = json.loads(guard.private_file(folder / "quiet-baseline.json").read_text())
                guard.require(proof["commitPrefix"] == baseline["previous"] and
                              guard.file_digest(desktop_asar(host)) == baseline["previousAsar"],
                              "the previous installed bundle changed during a quiet refusal")
                raise QuietHold(guard.private_file(refusal).read_text())
            raise
        proof = installed(host, name, folder)
        guard.require(commit.startswith(proof["commitPrefix"]), "installed commit differs")
        recovery = json.loads(guard.private_file(folder / "installed-proof.json").read_text())
        return dict(proof, recovery=recovery, rollback=retained_rollback(host, folder), maintenanceHold=False)
    if name == "elora":
        env["T3CODE_PREPARED_APP"] = app
        args = ["/bin/bash", str(Path(host["sourceRoot"]) / "scripts/launch-t3-code-macos.sh"),
                "--expected-branch", CONFIGURATION["branch"], "--expected-commit", commit,
                "--backup-root", host["backupRoot"], "--artifact-dir", str(folder / "activation"),
                "--skip-build"]
    else:
        args = backend_args(host, folder, commit) + ["--execute"]
    maintenance_hold = False
    attempted_at = time.time()
    try:
        command(args, env)
    except subprocess.CalledProcessError:
        maintenance_hold = True
    capture(host, folder, name, after_install=True)
    try:
        proof = installed(host, name, folder)
    except guard.Hold:
        if name != "millie" or not maintenance_hold:
            raise
        command(["/usr/bin/python3", str(ROOT / "macos-peer-handoff.py"), "plan", str(CONFIG),
                 str(folder), commit, str(attempted_at)])
        return {"peerRecoveryRequired": True}
    guard.require(commit.startswith(proof["commitPrefix"]), "deployment did not prove the requested installed source")
    versions(host)
    return dict(proof, maintenanceHold=maintenance_hold, recovery=verify_checkpoint(folder))


def accept_recovered(host, folder, commit):
    capture(host, folder, "millie", after_install=True)
    proof = installed(host, "millie", folder)
    guard.require(commit == proof["commitPrefix"], "recovered installed source differs")
    pending = json.loads(guard.private_file(folder / "peer-recovery.json").read_text())
    backup = Path(pending["backup"])
    guard.require(pending["commit"] == commit and backup.parent == Path(host["backupRoot"])
                  and not backup.is_symlink(), "recovered rollback receipt differs")
    versions(host)
    maintenance_hold = False
    try:
        script = "const m=await import(process.argv[1]);await m.retirePreviousRollback(process.argv[2],process.argv[3]);"
        command([host["node"], "--input-type=module", "-e", script, str(ROOT / "deploy-macos-backend.mjs"),
                 host["backupRoot"], str(backup)])
    except subprocess.CalledProcessError:
        maintenance_hold = True
    return dict(proof, maintenanceHold=maintenance_hold, recovery=verify_checkpoint(folder))


def maintenance(host, name):
    root = Path(host["backupRoot"])
    if name == "elora":
        path = root / ".t3code-macos-deployment-state"
        if not path.exists():
            return
        state = dict(line.split("=", 1) for line in guard.private_file(path).read_text().splitlines())
        guard.require(state.get("phase") == "accepted", "unfinished desktop installation requires reconciliation")
        guard.require(Path(state["run_dir"]).parent == root and state["app_path"] == host.get("appPath", "/Applications/T3 Code (Alpha).app"),
                      "accepted retirement receipt changed")
        command(["/usr/bin/python3", str(ROOT / "macos-storage.py"), "retire", state["run_dir"],
                 state["previous_app"], "--app", state["app_path"]])
        path.unlink()
    else:
        path = root / "pending-rollback-retirement.json"
        if not path.exists():
            return
        pending = json.loads(guard.private_file(path).read_text())
        guard.require(Path(pending["current"]).parent == root, "pending retirement root changed")
        script = "const m=await import(process.argv[2]);await m.retirePreviousRollback(process.argv[3],process.argv[4]);"
        command([host["node"], "--input-type=module", "-e", script, "retirement-only", str(ROOT / "deploy-macos-backend.mjs"),
                 str(root), pending["current"]])


def note(line):
    token = os.environ.get("CODEXDECK_TOKEN", "").strip()
    if not token:
        path = Path.home() / ".codexdeck/agent_token"
        if path.exists():
            token = path.read_text().strip()
        else:
            token = json.loads((Path.home() / ".codexdeck/token").read_text()).get("agent", "")
    guard.require(bool(token), "local history authorization unavailable")
    data = json.dumps({"task": "T-Z9T3", "note": line}).encode()
    request = urllib.request.Request("http://127.0.0.1:8787/api/v1/update", data=data,
                                     headers={"X-Deck-Token": token, "Content-Type": "application/json"})
    with urllib.request.urlopen(request, timeout=30) as response:
        value = json.loads(response.read())
        guard.require(response.status == 200 and not value.get("error"), "history note not accepted")


if __name__ == "__main__":
    try:
        if sys.argv[1:] in (["--gate-only"], ["--verify-installed"]):
            CONFIG = Path(os.environ["T3_NIGHTLY_CONFIG"])
            CONFIGURATION = json.loads(guard.private_file(CONFIG).read_text())
            name = os.environ["T3_NIGHTLY_HOST"]
            host, folder = CONFIGURATION[name], Path(os.environ["T3_NIGHTLY_FOLDER"])
            if sys.argv[1:] == ["--verify-installed"]:
                capture(host, folder, name, after_install=True)
                expected = json.loads(guard.private_file(folder / "quiet-baseline.json").read_text())["commit"]
                guard.require(expected.startswith(installed(host, name, folder)["commitPrefix"]), "installed commit differs")
                proof = installation_readback(host, folder)
                with (folder / "installed-proof.json").open("x") as handle:
                    os.fchmod(handle.fileno(), 0o600)
                    json.dump(proof, handle)
            elif name == "elora" and CONFIGURATION.get("candidateRepository"):
                try:
                    strict_gate(host, folder)
                except QuietHold as error:
                    with (folder / "quiet-refusal.txt").open("x") as handle:
                        os.fchmod(handle.fileno(), 0o600)
                        handle.write(str(error))
                    raise
            else:
                gate(host, folder)
        else:
            CONFIG = Path(sys.argv[1])
            CONFIGURATION = json.loads(guard.private_file(CONFIG).read_text())
            name, operation, folder = sys.argv[2], sys.argv[3], Path(sys.argv[4])
            host = CONFIGURATION[name]
            if operation == "note":
                note(sys.argv[5])
            elif operation == "idle":
                print(json.dumps(quiet(host)))
            elif operation == "capture":
                print(json.dumps(admission_summary(capture(host, folder, name))))
            elif operation == "prepare":
                prepare(host, folder, sys.argv[5])
            elif operation == "installed":
                print(json.dumps(installed(host, name, folder)))
            elif operation == "unchanged":
                print(json.dumps(unchanged(host, folder, sys.argv[5], sys.argv[6])))
            elif operation == "verify-current":
                print(json.dumps(verify_current(host, folder, sys.argv[5], sys.argv[6])))
            elif operation == "reconcile":
                print(json.dumps(reconcile(host, name, folder, sys.argv[5], sys.argv[6])))
            elif operation == "maintenance":
                maintenance(host, name)
            elif operation == "deploy":
                print(json.dumps(deploy(host, name, folder, sys.argv[5], sys.argv[6] if len(sys.argv) > 6 else None)))
            elif operation == "accept-recovered":
                print(json.dumps(accept_recovered(host, folder, sys.argv[5])))
            elif operation == "cleanup":
                guard.require(folder.parent == Path(host["home"]) / ".local/share/t3-nightly"
                              and folder.name.startswith("run-") and not folder.is_symlink(),
                              "build cleanup root differs")
                candidate = folder / "candidate"
                guard.require(candidate.is_dir() and not candidate.is_symlink()
                              and (candidate / ".t3-source-commit").is_file(), "owned build marker unavailable")
                shutil.rmtree(candidate)
            else:
                raise guard.Hold("unknown nightly host operation")
        if sys.argv[1:] in (["--gate-only"], ["--verify-installed"]) or operation not in ("idle", "capture", "installed", "unchanged", "verify-current", "reconcile", "deploy", "accept-recovered"):
            print("nightly host step passed")
    except QuietHold as error:
        print(str(error), file=sys.stderr)
        sys.exit(75)
    except Exception as error:
        print(f"nightly host step failed: {error}", file=sys.stderr)
        sys.exit(1)
