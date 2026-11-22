#!/usr/bin/env python3
"""Own one nightly run, its process group, temporary checkout and final receipt."""
import ctypes
import datetime
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import signal
import stat
import subprocess
import sys
import time
import uuid


def now():
    return datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="seconds")


def private_directory(root):
    root.mkdir(mode=0o700, parents=True, exist_ok=True)
    info = root.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise RuntimeError(f"expected private directory at {root}")


def acquire(root, *, wait=False):
    root = Path(root)
    private_directory(root)
    descriptor = os.open(root / "nightly.lock", os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    try:
        info = os.fstat(descriptor)
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
            raise RuntimeError("nightly lock ownership differs")
        fcntl.flock(descriptor, fcntl.LOCK_EX | (0 if wait else fcntl.LOCK_NB))
    except BaseException:
        os.close(descriptor)
        raise
    return descriptor  # Python opens descriptors close-on-exec.


def atomic_text(path, text):
    temporary = path.with_name("." + path.name + "." + uuid.uuid4().hex)
    fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, "w") as stream:
        stream.write(text)
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(temporary, path)


def finish(folder, ledger, *, recovered=False):
    ledger["finishedAt"] = now()
    if ledger["result"] == "landed":
        when = ledger["landedAt"]
        verb = "was already installed" if ledger.get("action") == "already-installed" else "was installed"
        detail = f'{ledger["commit"]} {verb} at {when}.'
    else:
        detail = " ".join(str(ledger.get("reason", "")).split())
    atomic_text(folder / "result.json", json.dumps(ledger, indent=2) + "\n")
    status = folder.parent / "last-status.txt"
    if recovered and status.exists():
        # Reconciling an old crash after a reboot must preserve a later night's line.
        last = status.read_text().split(maxsplit=1)[0]
        if datetime.datetime.fromisoformat(last.replace("Z", "+00:00")) >= datetime.datetime.fromisoformat(
                ledger["startedAt"].replace("Z", "+00:00")):
            return ledger
    atomic_text(status, f'{ledger["finishedAt"]} T3 nightly {ledger["result"]}. {detail}\n')
    return ledger


class ResourceUsage(ctypes.Structure):
    # Darwin's <sys/resource.h> rusage_info_v4, in its published field order.
    _fields_ = [("uuid", ctypes.c_ubyte * 16)] + [
        (name, ctypes.c_uint64) for name in """
        user_time system_time pkg_idle_wkups interrupt_wkups pageins wired_size resident_size
        phys_footprint proc_start_abstime proc_exit_abstime child_user_time child_system_time
        child_pkg_idle_wkups child_interrupt_wkups child_pageins child_elapsed_abstime
        diskio_bytesread diskio_byteswritten cpu_time_qos_default cpu_time_qos_maintenance
        cpu_time_qos_background cpu_time_qos_utility cpu_time_qos_legacy
        cpu_time_qos_user_initiated cpu_time_qos_user_interactive billed_system_time
        serviced_system_time logical_writes lifetime_max_phys_footprint instructions cycles
        billed_energy serviced_energy interval_max_phys_footprint runnable_time
        """.split()
    ]


proc = ctypes.CDLL("/usr/lib/libproc.dylib") if sys.platform == "darwin" else None


def work_counters(pid):
    info = ResourceUsage()
    if proc is None or proc.proc_pid_rusage(pid, 4, ctypes.byref(info)):
        return ()
    return (info.diskio_bytesread, info.diskio_byteswritten, info.logical_writes,
            info.pageins, info.lifetime_max_phys_footprint)


def group_usage(group):
    rows = subprocess.check_output(["/bin/ps", "-ax", "-o", "pgid=,pid=,stat="], text=True)
    members = []
    for row in rows.splitlines():
        pgid, pid, state = row.split()
        if int(pgid) == group and not state.startswith("Z"):
            members.append(int(pid))
    return tuple(sorted(members))


def progress(group, folder):
    logs = []
    for file in folder.iterdir():
        if file.suffix in {".log", ".json", ".jsonl", ".txt", ".stdout"}:
            try:
                info = file.stat()
            except FileNotFoundError:
                continue
            logs.append((file.name, info.st_size, info.st_mtime_ns))
    return tuple((pid, work_counters(pid)) for pid in group_usage(group)), tuple(sorted(logs))


def signal_group(group, sig):
    try:
        os.killpg(group, sig)
    except ProcessLookupError:
        pass


def monitor(worker, folder, sample=300):
    previous = progress(worker.pid, folder)
    stalled = False
    unchanged = False
    while worker.poll() is None:
        try:
            worker.wait(timeout=sample)
        except subprocess.TimeoutExpired:
            current = progress(worker.pid, folder)
            if current == previous and unchanged:
                signal_group(worker.pid, signal.SIGKILL if stalled else signal.SIGTERM)
                stalled = True
            unchanged = current == previous
            previous = current
    if stalled:
        stage = "controller"
        try:
            stage = json.loads((folder / "current-step.json").read_text())["step"]
        except (OSError, ValueError, KeyError):
            pass
        raise RuntimeError(f"{stage} made no progress in its output, processes, memory or I/O")
    return worker.returncode


def drain(group, folder, sample=300):
    if not group_usage(group):
        return
    # An installer can still be executing its EXIT/rollback trap after Node exits.
    previous = progress(group, folder)
    terminated = False
    while group_usage(group):
        until = time.monotonic() + sample
        while time.monotonic() < until:
            time.sleep(min(2, max(0, until - time.monotonic())))
            if not group_usage(group):
                return
        current = progress(group, folder)
        if current == previous:
            signal_group(group, signal.SIGKILL if terminated else signal.SIGTERM)
            terminated = True
        previous = current


def git(repository, *args):
    result = subprocess.run(["/usr/bin/git", "-C", str(repository), *map(str, args)],
                            capture_output=True, text=True)
    if result.returncode != 0:
        raise RuntimeError(result.stderr.strip() or f"git {args[0]} exited {result.returncode}")
    return result.stdout.strip()


def cleanup(folder, repository):
    tree = folder / "worktree"
    if tree.exists():
        git(repository, "worktree", "remove", "--force", tree)
    controls = folder / "control-source"
    if controls.exists():
        shutil.rmtree(controls)


def interrupted_ledger(folder, ledger, cause):
    journal = folder / "journal.json"
    if journal.is_file():
        try:
            progress_record = json.loads(journal.read_text())
            if progress_record.get("runId") == ledger["runId"]:
                ledger.update(progress_record)
        except (ValueError, OSError):
            pass
    ledger.update(result="failed", reason=cause)
    return ledger


def birth(pid):
    result = subprocess.run(["/bin/ps", "-p", str(pid), "-o", "lstart="],
                            capture_output=True, text=True, env=dict(os.environ, LC_ALL="C"))
    return result.stdout.strip() if result.returncode == 0 else None


def recover(folder, repository):
    owner = json.loads((folder / "supervisor.json").read_text())
    if (folder.name != "run-" + owner["runId"] or folder.is_symlink() or
            (folder / "OWNER").read_text() != owner["runId"] or owner["repository"] != str(repository)):
        raise RuntimeError(f"interrupted nightly ownership uncertain in {folder}")
    group = owner.get("group")
    if group and group_usage(group):
        # This is the PGID captured at spawn. A reused PID must never receive the signal.
        started = birth(group)
        if started == owner["groupBirth"] or (started is None and subprocess.run(
                ["/usr/sbin/lsof", "-nP", "-a", "-g", str(group), "--", str(folder / "controller.log")],
                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL).returncode == 0):
            signal_group(group, signal.SIGTERM)
            drain(group, folder)
        elif started is None:
            raise RuntimeError(f"cannot identify surviving members of the interrupted group for {folder.name}")
    cleanup(folder, repository)
    ledger = dict(runId=owner["runId"], directory=str(folder), startedAt=owner["startedAt"])
    finish(folder, interrupted_ledger(folder, ledger, "nightly supervisor exited before writing a receipt"),
           recovered=True)


def crash_guard(descriptor, folder, repository):
    # EOF also reaches this independent waiter on SIGKILL. It takes the lock only for cleanup.
    reader, writer = os.pipe()
    pid = os.fork()
    if pid:
        os.close(reader)
        return writer, pid
    try:
        os.close(writer)
        os.close(descriptor)
        os.setsid()
        if not os.read(reader, 1):
            recovered_lock = acquire(folder.parent, wait=True)
            try:
                if not (folder / "result.json").exists():
                    recover(folder, repository)
            finally:
                os.close(recovered_lock)
    except BaseException as error:
        os.write(2, f"nightly crash cleanup: {error}\n".encode())
    finally:
        os._exit(0)


def nightly(config_path, root, repository, branch, base, options=()):
    private_directory(root)
    run_id = str(uuid.uuid4())
    folder = root / ("run-" + run_id)
    folder.mkdir(mode=0o700)
    (folder / "OWNER").write_text(run_id)
    tree = folder / "worktree"
    controls = folder / "control-source"
    ledger = dict(runId=run_id, directory=str(folder), startedAt=now(), result="failed")
    owner = dict(runId=run_id, repository=str(repository), startedAt=ledger["startedAt"])
    descriptor = None
    guard_pipe = guard_pid = None
    try:
        descriptor = acquire(root)
        for marker in root.glob("run-*/supervisor.json"):
            if not (marker.parent / "result.json").exists():
                recover(marker.parent, repository)
        atomic_text(folder / "supervisor.json", json.dumps(owner))
        guard_pipe, guard_pid = crash_guard(descriptor, folder, repository)
        info = config_path.lstat()
        if (not config_path.is_absolute() or not stat.S_ISREG(info.st_mode)
                or info.st_uid != os.getuid() or info.st_mode & 0o077):
            raise RuntimeError(f"expected private nightly configuration at {config_path}")
        config = json.loads(config_path.read_text())
        if (config["repository"], config["branch"], config["artifactRoot"]) != (str(repository), branch, str(root)):
            raise RuntimeError("nightly configuration differs from the registered source, branch or receipt directory")
        if not re.fullmatch(r"[0-9a-f]{40}", base) or git(repository, "rev-parse", "refs/heads/" + branch) != base:
            raise RuntimeError("nightly branch moved after its controller was selected")
        if any(option != "--preview" for option in options):
            raise RuntimeError("unknown nightly wrapper option")
        git(repository, "worktree", "add", "--detach", tree, base)
        shutil.copytree(tree / "scripts", controls / "scripts", symlinks=True)
        env = dict(os.environ, T3_NIGHTLY_LOCKED="1", T3_NIGHTLY_RUN_ID=run_id,
                   T3_NIGHTLY_WORKTREE=str(tree), T3_NIGHTLY_BASE=base, PYTHONDONTWRITEBYTECODE="1")
        with (folder / "controller.log").open("xb") as log:
            # A killed supervisor must publish the child's identity before it can start the controller.
            start_reader, start_writer = os.pipe()
            worker = None
            try:
                wait_for_owner = ("import os,sys; fd=int(sys.argv[1]); go=os.read(fd,1); os.close(fd); "
                                  "os.execv(sys.argv[2],sys.argv[2:]) if go else sys.exit(1)")
                worker = subprocess.Popen([sys.executable, "-c", wait_for_owner, str(start_reader), config["node"],
                                           str(controls / "scripts/t3-nightly-sync.mjs"), str(config_path), *options],
                                          cwd=tree, env=env, stdin=subprocess.DEVNULL, stdout=log, stderr=log,
                                          pass_fds=(start_reader,), start_new_session=True)
                owner.update(group=worker.pid, groupBirth=birth(worker.pid))
                if not owner["groupBirth"]:
                    raise RuntimeError("could not identify the new controller process")
                atomic_text(folder / "supervisor.json", json.dumps(owner))
                os.write(start_writer, b"1")
            finally:
                os.close(start_reader)
                os.close(start_writer)
            try:
                code = monitor(worker, folder)
            finally:
                if worker.poll() is None:
                    signal_group(worker.pid, signal.SIGTERM)
                drain(worker.pid, folder)
                worker.wait()
        journal = folder / "journal.json"
        if code != 0 and not journal.exists():
            raise RuntimeError(f"nightly controller exited {code}; see controller.log")
        candidate = json.loads(journal.read_text())
        allowed = {"held", "failed", "landed"}
        if "--preview" in options:
            allowed.add("previewed")
        if config.get("maintenanceMode") == "prepare-only":
            allowed.add("prepared")
        if (candidate.get("runId") != run_id or not candidate.get("finishedAt")
                or candidate.get("result") not in allowed
                or (candidate["result"] == "landed" and (not candidate.get("landedAt")
                    or not re.fullmatch(r"[0-9a-f]{40}", candidate.get("commit", ""))))
                or (candidate["result"] in ("held", "failed") and not candidate.get("reason"))
                or (code and candidate["result"] != "failed")):
            raise RuntimeError(f"nightly controller exited {code} without a verified terminal journal")
        ledger = candidate
    except BlockingIOError as error:
        ledger["reason"] = "another nightly owns the lock" if descriptor is None else str(error)
    except Exception as error:
        interrupted_ledger(folder, ledger, str(error))
    finally:
        try:
            if descriptor is not None:
                try:
                    cleanup(folder, repository)
                except Exception as error:
                    ledger.update(result="failed", reason=f"temporary checkout cleanup failed: {error}")
            finish(folder, ledger)
            if guard_pipe is not None:
                os.write(guard_pipe, b"1")
        finally:
            if descriptor is not None:
                os.close(descriptor)
            if guard_pipe is not None:
                os.close(guard_pipe)
                os.waitpid(guard_pid, 0)
    return ledger


if __name__ == "__main__":
    def interrupted(signum, frame):
        raise InterruptedError(f"nightly interrupted by signal {signum}")
    signal.signal(signal.SIGTERM, interrupted)
    signal.signal(signal.SIGINT, interrupted)
    config_path, artifact_root, source, ref, pinned, *options = sys.argv[1:]
    outcome = nightly(Path(config_path), Path(artifact_root), Path(source), ref, pinned, options)
    sys.exit(1 if outcome["result"] == "failed" else 0)
