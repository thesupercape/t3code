// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console -- standalone CLI check with no Effect runtime
// Quick pre-install check (<10 min): changed-file format/lint/tests plus Elora smoke set.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

const ROOT = NodePath.resolve(import.meta.dirname, "..");
const VP_BIN = NodePath.join(ROOT, "node_modules/vite-plus/bin/vp");
const CODE_RE = /\.(?:[cm]?[jt]sx?|astro)$/;
const TEST_RE = /\.(?:test|spec|story)\.[cm]?[jt]sx?$/;
const NODE_TEST_RE = /^\.github[/\\]scripts[/\\]/;

const FIXED_VITEST_SMOKE = [
  "scripts/launch-t3-code-macos.test.ts",
  "apps/server/src/orchestration-v2/RestartContinuation.test.ts",
  "apps/server/src/orchestration-v2/UpdateCheckpoint.test.ts",
  "apps/server/src/orchestration-v2/ProjectionRecovery.test.ts",
  "apps/server/src/cli/agentProtocol.test.ts",
  "packages/contracts/src/modelSelection.test.ts",
  "packages/shared/src/model.test.ts",
  "apps/web/src/modelSelection.test.ts",
  "apps/web/src/providerModels.test.ts",
];

const FIXED_PYTHON_UNITTEST_SMOKE = [
  "scripts/test_macos_idle_status.py",
  "scripts/test_install_t3_elora.py",
  "scripts/test_t3_nightly_elora.py",
  "scripts/test_t3_release_elora.py",
];

const FIXED_PYTHON_SCRIPT_SMOKE = [
  "scripts/macos-release-preflight.test.py",
  "scripts/macos-release-supervisor.test.py",
];

interface StepResult {
  readonly name: string;
  readonly ok: boolean;
  readonly elapsedSeconds: number;
}

function runStep(name: string, command: string, args: ReadonlyArray<string>): Promise<StepResult> {
  return new Promise((resolve) => {
    const started = performance.now();
    const child = NodeChildProcess.spawn(command, [...args], {
      cwd: ROOT,
      env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const chunks: Array<string> = [];
    child.stdout?.on("data", (d: Buffer) => chunks.push(d.toString("utf8")));
    child.stderr?.on("data", (d: Buffer) => chunks.push(d.toString("utf8")));
    child.on("close", (code) => {
      const elapsedSeconds = Number(((performance.now() - started) / 1000).toFixed(2));
      const ok = code === 0;
      console.log(
        `[${ok ? "PASS" : "FAIL"}] ${name.padEnd(38)} ${elapsedSeconds.toFixed(1).padStart(6)}s`,
      );
      if (!ok) {
        const out = chunks.join("").trimEnd();
        if (out) console.log(out.split(/\r?\n/).slice(-45).join("\n") + "\n");
      }
      resolve({ name, ok, elapsedSeconds });
    });
  });
}

function resolveDefaultBaseRef(): string {
  for (const candidate of ["christine/t3-update-1213", "origin/main", "upstream/main"]) {
    const res = NodeChildProcess.spawnSync("git", ["rev-parse", "--verify", "--quiet", candidate], {
      cwd: ROOT,
      stdio: "ignore",
    });
    if (res.status === 0) return candidate;
  }
  return "HEAD~1";
}

function discoverChangedFiles(baseRef: string): ReadonlyArray<string> {
  const base = NodeChildProcess.execFileSync("git", ["merge-base", "HEAD", baseRef], {
    cwd: ROOT,
    encoding: "utf8",
  }).trim();
  const diff = NodeChildProcess.execFileSync(
    "git",
    ["diff", "--name-only", "--no-renames", base, "--"],
    { cwd: ROOT, encoding: "utf8" },
  );
  const untracked = NodeChildProcess.execFileSync(
    "git",
    ["ls-files", "--others", "--exclude-standard"],
    { cwd: ROOT, encoding: "utf8" },
  );
  return [...new Set([...diff.split("\n"), ...untracked.split("\n")])]
    .map((f) => f.trim())
    .filter((f) => f.length > 0 && NodeFS.existsSync(NodePath.join(ROOT, f)))
    .sort();
}

function discoverAdjacentTests(codeFiles: ReadonlyArray<string>): {
  readonly vitest: ReadonlyArray<string>;
  readonly node: ReadonlyArray<string>;
} {
  const found = new Set<string>(codeFiles.filter((f) => TEST_RE.test(f)));
  for (const file of codeFiles) {
    const dir = NodePath.dirname(file);
    const prefix = `${NodePath.basename(file).replace(CODE_RE, "")}.`;
    const absDir = NodePath.join(ROOT, dir);
    if (!NodeFS.existsSync(absDir)) continue;
    for (const entry of NodeFS.readdirSync(absDir)) {
      if (entry.startsWith(prefix) && TEST_RE.test(entry)) {
        found.add(NodePath.join(dir, entry).replaceAll("\\", "/"));
      }
    }
  }
  const all = [...found].sort();
  return {
    vitest: all.filter((f) => !NODE_TEST_RE.test(f)),
    node: all.filter((f) => NODE_TEST_RE.test(f)),
  };
}

async function main() {
  const { values, positionals } = NodeUtil.parseArgs({
    args: process.argv[2] === "--" ? process.argv.slice(3) : process.argv.slice(2),
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help) {
    console.log("Usage: node scripts/quick-preinstall-check.ts [base-ref]");
    process.exit(0);
  }

  const baseRef = positionals[0] || resolveDefaultBaseRef();
  const started = performance.now();
  const changed = discoverChangedFiles(baseRef);
  const changedCode = changed.filter((f) => CODE_RE.test(f));
  const adjacent = discoverAdjacentTests(changedCode);

  const vitestTargets = [
    ...new Set([
      ...adjacent.vitest,
      ...FIXED_VITEST_SMOKE.filter((f) => NodeFS.existsSync(NodePath.join(ROOT, f))),
    ]),
  ];
  const pyUnittest = FIXED_PYTHON_UNITTEST_SMOKE.filter((f) =>
    NodeFS.existsSync(NodePath.join(ROOT, f)),
  );
  const pyScripts = FIXED_PYTHON_SCRIPT_SMOKE.filter((f) =>
    NodeFS.existsSync(NodePath.join(ROOT, f)),
  );

  console.log(
    `Quick pre-install check (base=${baseRef}, changed=${changed.length} files, vitest=${vitestTargets.length} files, node=${process.version})`,
  );

  const parallelSteps: Array<Promise<StepResult>> = [];
  if (changed.length > 0) {
    parallelSteps.push(
      runStep(`format (${changed.length} changed files)`, process.execPath, [
        VP_BIN,
        "fmt",
        "--check",
        "--no-error-on-unmatched-pattern",
        ...changed,
      ]),
    );
  }
  if (changedCode.length > 0) {
    parallelSteps.push(
      runStep(`lint/type (${changedCode.length} changed code)`, process.execPath, [
        VP_BIN,
        "exec",
        "effect-tsgo",
        "vp",
        "check",
        "--no-fmt",
        "--no-error-on-unmatched-pattern",
        ...changedCode,
      ]),
    );
  }
  if (adjacent.node.length > 0) {
    parallelSteps.push(
      runStep(`node:test (${adjacent.node.length} changed)`, process.execPath, [
        "--test",
        ...adjacent.node,
      ]),
    );
  }
  if (pyUnittest.length > 0) {
    parallelSteps.push(
      runStep(`python unittest (${pyUnittest.length} suites)`, "/usr/bin/python3", [
        "-m",
        "unittest",
        ...pyUnittest,
      ]),
    );
  }
  for (const script of pyScripts) {
    parallelSteps.push(
      runStep(`python ${NodePath.basename(script)}`, "/usr/bin/python3", [script]),
    );
  }
  if (vitestTargets.length > 0) {
    parallelSteps.push(
      runStep(`vitest changed+smoke (${vitestTargets.length} files)`, process.execPath, [
        VP_BIN,
        "test",
        "run",
        "--maxWorkers=4",
        ...vitestTargets,
      ]),
    );
  }

  const results = await Promise.all(parallelSteps);
  const totalSeconds = Number(((performance.now() - started) / 1000).toFixed(2));
  const failed = results.filter((r) => !r.ok);
  console.log(
    `\nQuick pre-install check finished in ${totalSeconds.toFixed(1)}s (${(totalSeconds / 60).toFixed(2)} min, budget <10 min): ` +
      `${results.length - failed.length}/${results.length} passed.`,
  );
  if (failed.length > 0) {
    process.exitCode = 1;
  }
}

await main();
