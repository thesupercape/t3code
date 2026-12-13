# Fast T3 Code Releases on Elora

This runbook documents the fast build, test, and one-command local install workflow for Christine's T3 Code installation on Elora.

## Speed targets

- **Update time ("update it" to live):** <= 4 minutes (typically ~60–70 seconds when idle, <= 2 minutes when waiting up to 60 seconds for a running turn).
- **Quick pre-install check:** < 10 minutes (changed-file checks plus fixed smoke set).
- **Full test suite:** < 1 hour (sharded across Elora's 14 cores without dropping coverage).

## Release wait & recovery rules

1. **Held or queued messages never block an install.** Both held (`queueHeld=1`) and queued runs persist in SQLite across restarts.
2. **Running agent turns get at most 60 seconds** (`--max-idle-wait 60`, polled every 5 seconds). While waiting, `scripts/macos-idle-status.py` prints the exact running chat titles, short IDs, statuses, providers, elapsed times, and whether Christine is active at the keyboard/mouse (without printing message text or secrets).
3. **Automatic resumption after restart.** Right before stopping T3, `scripts/launch-t3-code-macos.sh` invokes `scripts/macos-release-supervisor.py capture-host` to record any active turns. After the swap passes health and post-install continuity checks, `scripts/install-t3-elora.py` invokes `scripts/macos-release-supervisor.py recover-host` (`resumeInterrupted: true`) to resume eligible interrupted turns and prints any turns that could not be auto-resumed with their exact hold reasons.
4. **Build-time copied-database preflight.** The ~2-minute 18 GiB private-database startup check runs during `--build-only` (and `scripts/t3-release-elora.py build`), saving its verified receipt to `<artifact-dir>/preflight-receipt.json` and `~/T3-Backups/nightly-elora/.preflight-cache/<asar-sha256>.json`. Install time reuses that receipt in < 1 second (`--require-preflight-cache`).

## Commands

Run with Node 26.14.0 (`~/.vite-plus/js_runtime/node/26.14.0/bin` on `PATH`).

### 1. Quick pre-install check (< 10 min)

```bash
vp run check:preinstall
# or against an explicit base ref:
node scripts/quick-preinstall-check.ts christine/t3-update-1213
```

Runs `scripts/check-changed.ts --compact` (format, lint, typecheck, knip, i18n, adjacent tests, React Compiler coverage for changed files) plus the fixed Elora smoke set (Python release/preflight/supervisor/idle tests and core orchestration/protocol/model Vitest files).

### 2. Full test suite (< 1 hour, full coverage)

Only run when Christine's T3 Code is not being updated (the script refuses to start if a live `launch-t3-code-macos.sh` install is running).

```bash
vp run test:elora
# Fast dev path (omits Chromium browser tests and heavy tooling tests):
vp run test:elora -- --fast
```

### 3. Build + build-time preflight

```bash
scripts/launch-t3-code-macos.sh \
  --build-only --skip-checks --target dir \
  --source-root <worktree> --expected-branch <branch> --expected-commit <40-sha> \
  --backup-root ~/T3-Backups/nightly-elora \
  --preflight-cache-dir ~/T3-Backups/nightly-elora/.preflight-cache \
  --artifact-dir <build-dir> --arch arm64
```

### 4. One-command local install (on Elora)

```bash
python3 scripts/install-t3-elora.py --build-dir <build-dir> --source-root <worktree>
```

Or rehearse without quitting T3 Code:

```bash
python3 scripts/install-t3-elora.py --build-dir <build-dir> --source-root <worktree> --dry-run-until-stop --allow-busy-dry-run
```

Pipeline:

1. Verifies the prepared `.app` bundle (embedded commit, `app.asar` SHA-256, `codesign --verify --deep --strict`).
2. Captures a read-only (`?mode=ro`) continuity baseline (chats, per-chat message counts, Orla, migration ledger, settings).
3. Delegates to `scripts/launch-t3-code-macos.sh` with `--require-preflight-cache`, `--max-idle-wait 60`, `--poll-interval 5`, supervisor recovery manifest, and post-install guard.
4. Automatically rolls back to the previous app if health or post-install continuity checks fail.
5. Automatically resumes any interrupted turns via `scripts/macos-release-supervisor.py` and prints a summary of resumed and held turns.
