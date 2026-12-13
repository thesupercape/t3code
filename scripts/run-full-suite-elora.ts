// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-console, t3code/no-global-process-runtime -- standalone CLI runner with no Effect runtime
// Sharded, parallel full-suite test runner tuned for Elora's 14 cores without dropping coverage.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";

const ROOT = NodePath.resolve(import.meta.dirname, "..");
const VP_BIN = NodePath.join(ROOT, "node_modules/vite-plus/bin/vp");

const HEAVY_TOOLING_TESTS = [
  "scripts/knip-schemas.test.ts",
  "scripts/check-changed.test.ts",
  "scripts/lib/cached-tests.test.ts",
];

interface Job {
  readonly name: string;
  readonly cwd: string;
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly env?: Record<string, string>;
  readonly weight: number;
}

interface JobResult {
  readonly name: string;
  readonly ok: boolean;
  readonly exitCode: number;
  readonly elapsedSeconds: number;
  readonly summaryLine: string;
}

function assertNoActiveT3Install(): void {
  if (NodeOS.platform() !== "darwin") return;
  const out = NodeChildProcess.execFileSync("/bin/ps", ["-axo", "pid=,command="], {
    encoding: "utf8",
  });
  for (const line of out.split("\n")) {
    if (
      line.includes("launch-t3-code-macos.sh") &&
      !line.includes("--dry-run") &&
      !line.includes("--build-only") &&
      !line.includes("--prepare-only")
    ) {
      throw new Error(
        "Refusing to start full test suite while a live T3 Code install (launch-t3-code-macos.sh) is running.",
      );
    }
  }
}

function discoverNativeNodeTests(): ReadonlyArray<string> {
  const res = NodeChildProcess.spawnSync(
    "git",
    ["grep", "-l", "node:test", "--", "*.test.cjs", "*.test.mjs"],
    { cwd: ROOT, encoding: "utf8" },
  );
  if (res.status !== 0 && res.status !== 1) {
    throw new Error(`git grep for node:test failed: ${res.stderr}`);
  }
  return (res.stdout || "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && NodeFS.existsSync(NodePath.join(ROOT, line)));
}

function discoverRootVitestFiles(nativeTests: ReadonlySet<string>): {
  readonly fast: ReadonlyArray<string>;
  readonly tooling: ReadonlyArray<string>;
} {
  // Packages whose own test scripts run them (or apps/mobile-nitro handled separately).
  const packageOwnedPrefixes = [
    "apps/desktop/",
    "apps/marketing/",
    "apps/mobile/",
    "apps/mobile-nitro/",
    "apps/server/",
    "apps/web/",
    "native/kde-snap-shot/",
    "packages/",
    ".repos/",
  ];
  const all = NodeChildProcess.execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  )
    .split("\0")
    .filter(
      (file) =>
        /\.(?:test|spec|story)\.[cm]?[jt]sx?$/.test(file) &&
        !nativeTests.has(file) &&
        !packageOwnedPrefixes.some((prefix) => file.startsWith(prefix)) &&
        NodeFS.existsSync(NodePath.join(ROOT, file)),
    )
    .sort();
  const toolingSet = new Set(HEAVY_TOOLING_TESTS);
  return {
    fast: all.filter((f) => !toolingSet.has(f)),
    tooling: all.filter((f) => toolingSet.has(f)),
  };
}

function discoverWorkspaceTestPackages(): ReadonlyArray<{
  readonly name: string;
  readonly dir: string;
}> {
  const excluded = new Set(["t3", "@t3tools/monorepo", "@t3tools/web"]);
  const out: Array<{ readonly name: string; readonly dir: string }> = [];
  for (const base of ["apps", "packages"]) {
    const baseDir = NodePath.join(ROOT, base);
    if (!NodeFS.existsSync(baseDir)) continue;
    for (const entry of NodeFS.readdirSync(baseDir).sort()) {
      const pkgPath = NodePath.join(baseDir, entry, "package.json");
      if (!NodeFS.existsSync(pkgPath)) continue;
      const pkg = JSON.parse(NodeFS.readFileSync(pkgPath, "utf8")) as {
        name?: string;
        scripts?: Record<string, string>;
      };
      if (pkg.name && pkg.scripts?.test && !excluded.has(pkg.name)) {
        out.push({ name: pkg.name, dir: NodePath.join(base, entry) });
      }
    }
  }
  return out;
}

function extractSummaryLine(output: string): string {
  const lines = output
    .replace(/\u001b\[[0-9;]*m/g, "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    if (
      lines[i]!.startsWith("Tests ") ||
      lines[i]!.startsWith("Test Files ") ||
      lines[i]!.startsWith("ℹ pass ")
    ) {
      return lines[i]!;
    }
  }
  return lines.at(-1) ?? "";
}

function runJob(job: Job, scratchRoot: string, verbose: boolean): Promise<JobResult> {
  return new Promise((resolve) => {
    const started = performance.now();
    const jobTmp = NodeFS.mkdtempSync(NodePath.join(scratchRoot, "job-"));
    const env: Record<string, string> = {
      ...Object.fromEntries(
        Object.entries(process.env).filter(
          ([k, v]) =>
            v !== undefined &&
            !["T3_CACHED_TEST_INCLUDE", "VITE_HTTP_URL", "VITE_WS_URL", "NODE_OPTIONS"].includes(k),
        ) as Array<[string, string]>,
      ),
      TMPDIR: NodeFS.realpathSync(jobTmp),
      VP_REMOTE_CACHE: "off",
      ...job.env,
    };
    const child = NodeChildProcess.spawn(job.command, [...job.args], {
      cwd: job.cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const chunks: Array<string> = [];
    child.stdout?.on("data", (chunk: Buffer) => {
      chunks.push(chunk.toString("utf8"));
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      chunks.push(chunk.toString("utf8"));
    });
    child.on("close", (code) => {
      const elapsedSeconds = Number(((performance.now() - started) / 1000).toFixed(2));
      const combined = chunks.join("");
      const ok = code === 0;
      const summaryLine = extractSummaryLine(combined);
      try {
        NodeFS.rmSync(jobTmp, { recursive: true, force: true });
      } catch {
        // Ignore cleanup races on transient temp files.
      }
      const tag = ok ? "PASS" : "FAIL";
      console.log(
        `[${tag}] ${job.name.padEnd(32)} ${elapsedSeconds.toFixed(1).padStart(7)}s  ${summaryLine}`,
      );
      if (!ok || verbose) {
        const tail = combined.trimEnd().split(/\r?\n/).slice(-35).join("\n");
        if (tail) console.log(tail + "\n");
      }
      resolve({ name: job.name, ok, exitCode: code ?? 1, elapsedSeconds, summaryLine });
    });
  });
}

async function runPool(
  jobs: ReadonlyArray<Job>,
  concurrency: number,
  scratchRoot: string,
  verbose: boolean,
) {
  const queue = [...jobs];
  const results: Array<JobResult> = [];
  let inFlight = 0;

  return new Promise<Array<JobResult>>((resolve) => {
    const pump = () => {
      while (queue.length > 0) {
        const idx = queue.findIndex((j) => inFlight === 0 || inFlight + j.weight <= concurrency);
        if (idx < 0) break;
        const [job] = queue.splice(idx, 1);
        inFlight += job!.weight;
        void runJob(job!, scratchRoot, verbose).then((res) => {
          results.push(res);
          inFlight -= job!.weight;
          if (queue.length === 0 && inFlight === 0) {
            resolve(results);
          } else {
            pump();
          }
        });
      }
      if (queue.length === 0 && inFlight === 0) {
        resolve(results);
      }
    };
    pump();
  });
}

async function main() {
  const { values } = NodeUtil.parseArgs({
    args: process.argv[2] === "--" ? process.argv.slice(3) : process.argv.slice(2),
    options: {
      fast: { type: "boolean", default: false },
      "no-browser": { type: "boolean", default: false },
      "skip-tooling": { type: "boolean", default: false },
      concurrency: { type: "string" },
      "server-shards": { type: "string", default: "8" },
      "web-browser-shards": { type: "string", default: "2" },
      report: { type: "string" },
      verbose: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });

  if (values.help) {
    console.log(
      "Usage: node scripts/run-full-suite-elora.ts [--fast] [--no-browser] [--skip-tooling] [--concurrency N] [--server-shards 8] [--web-browser-shards 2] [--report path]",
    );
    process.exit(0);
  }

  assertNoActiveT3Install();

  const cores = NodeOS.availableParallelism();
  const defaultConcurrency = Math.max(2, Math.min(6, Math.floor(cores * 0.45)));
  const concurrency = values.concurrency ? Number(values.concurrency) : defaultConcurrency;
  const serverShards = Number(values["server-shards"]);
  const webBrowserShards = Number(values["web-browser-shards"]);
  const includeBrowser = !values.fast && !values["no-browser"];
  const includeTooling = !values.fast && !values["skip-tooling"];

  const nativeTests = discoverNativeNodeTests();
  const rootFiles = discoverRootVitestFiles(new Set(nativeTests));
  const workspacePackages = discoverWorkspaceTestPackages();

  const jobs: Array<Job> = [];

  // Longest critical-path shards first so the pool finishes tightly packed.
  for (let i = 1; i <= serverShards; i++) {
    jobs.push({
      name: `server shard ${i}/${serverShards}`,
      cwd: NodePath.join(ROOT, "apps/server"),
      command: process.execPath,
      args: [VP_BIN, "test", "run", "--shard", `${i}/${serverShards}`],
      weight: 1,
    });
  }

  if (includeBrowser) {
    for (let i = 1; i <= webBrowserShards; i++) {
      jobs.push({
        name: `web browser ${i}/${webBrowserShards}`,
        cwd: NodePath.join(ROOT, "apps/web"),
        command: process.execPath,
        args: [
          VP_BIN,
          "test",
          "run",
          "--passWithNoTests",
          "--project",
          "browser",
          "--shard",
          `${i}/${webBrowserShards}`,
        ],
        env: { T3_WEB_BROWSER_PORT: String(24_100 + i * 17) },
        weight: 2,
      });
    }
  }

  jobs.push({
    name: "web unit",
    cwd: NodePath.join(ROOT, "apps/web"),
    command: process.execPath,
    args: [VP_BIN, "test", "run", "--passWithNoTests", "--project", "unit", "--maxWorkers=4"],
    weight: 1,
  });

  if (includeTooling && rootFiles.tooling.length > 0) {
    jobs.push({
      name: `root tooling (${rootFiles.tooling.length} files)`,
      cwd: ROOT,
      command: process.execPath,
      args: [VP_BIN, "test", "run", "--maxWorkers=3", ...rootFiles.tooling],
      weight: 1,
    });
  }

  // Heavy workspace packages get their own scheduled jobs for better load balance.
  const dedicatedPackages = new Set([
    "@t3tools/mobile",
    "@t3tools/desktop",
    "@t3tools/client-runtime",
    "@t3tools/shared",
  ]);
  for (const pkg of workspacePackages.filter((p) => dedicatedPackages.has(p.name))) {
    jobs.push({
      name: `pkg ${pkg.name}`,
      cwd: NodePath.join(ROOT, pkg.dir),
      command: process.execPath,
      args: [VP_BIN, "run", "test"],
      weight: 1,
    });
  }

  // apps/mobile-nitro has tests + vite.config.ts without a package test script.
  if (NodeFS.existsSync(NodePath.join(ROOT, "apps/mobile-nitro/vite.config.ts"))) {
    jobs.push({
      name: "pkg @t3tools/mobile-nitro",
      cwd: NodePath.join(ROOT, "apps/mobile-nitro"),
      command: process.execPath,
      args: [VP_BIN, "test", "run", "--passWithNoTests"],
      weight: 1,
    });
  }

  // Remaining smaller packages run together via vp run --parallel.
  const otherPackages = workspacePackages.filter((p) => !dedicatedPackages.has(p.name));
  if (otherPackages.length > 0) {
    jobs.push({
      name: `packages (${otherPackages.length} pkgs)`,
      cwd: ROOT,
      command: process.execPath,
      args: [
        VP_BIN,
        "run",
        "--parallel",
        "--concurrency-limit",
        "4",
        ...otherPackages.flatMap((p) => ["--filter", p.name]),
        "test",
      ],
      weight: 2,
    });
  }

  if (rootFiles.fast.length > 0) {
    jobs.push({
      name: `root fast (${rootFiles.fast.length} files)`,
      cwd: ROOT,
      command: process.execPath,
      args: [VP_BIN, "test", "run", "--maxWorkers=4", ...rootFiles.fast],
      weight: 1,
    });
  }

  if (nativeTests.length > 0) {
    jobs.push({
      name: `node:test (${nativeTests.length} files)`,
      cwd: ROOT,
      command: process.execPath,
      args: ["--test", ...nativeTests],
      weight: 1,
    });
  }

  const scratchRoot = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-elora-suite-"));
  const started = performance.now();
  console.log(
    `Elora test suite: ${jobs.length} parallel jobs (concurrency=${concurrency}, cores=${cores}, browser=${includeBrowser}, tooling=${includeTooling}, node=${process.version})`,
  );

  try {
    const results = await runPool(jobs, concurrency, scratchRoot, values.verbose);
    const totalSeconds = Number(((performance.now() - started) / 1000).toFixed(2));
    const failed = results.filter((r) => !r.ok);
    console.log(
      `\nSuite finished in ${totalSeconds.toFixed(1)}s (${(totalSeconds / 60).toFixed(2)} min): ` +
        `${results.length - failed.length}/${results.length} jobs passed, ${failed.length} failed.`,
    );
    if (values.report) {
      NodeFS.mkdirSync(NodePath.dirname(NodePath.resolve(values.report)), { recursive: true });
      NodeFS.writeFileSync(
        values.report,
        JSON.stringify(
          {
            nodeVersion: process.version,
            cores,
            concurrency,
            includeBrowser,
            includeTooling,
            totalSeconds,
            passedJobs: results.length - failed.length,
            failedJobs: failed.length,
            results,
          },
          null,
          2,
        ) + "\n",
      );
    }
    if (failed.length > 0) {
      console.error("Failed jobs:", failed.map((f) => f.name).join(", "));
      process.exitCode = 1;
    }
  } finally {
    NodeFS.rmSync(scratchRoot, { recursive: true, force: true });
  }
}

await main();
