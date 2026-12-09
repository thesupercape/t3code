import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const scope = "pre-existing lint errors, no new ones";
const approvalFile = NodePath.join(import.meta.dirname, "t3-nightly-lint-approval.json");

function errorId({ rule, file, message }) {
  if (
    typeof rule !== "string" ||
    !rule.trim() ||
    typeof file !== "string" ||
    !file ||
    NodePath.isAbsolute(file) ||
    NodePath.normalize(file) !== file ||
    file.startsWith("../") ||
    typeof message !== "string" ||
    !message.trim()
  )
    throw Error("Invalid nightly lint error ID.");
  return JSON.stringify([rule, file, message]);
}

export function checkNightlyLint(
  vp,
  { approval = approvalFile, spawn = NodeChildProcess.spawnSync } = {},
) {
  const runCheck = (args) => {
    const result = spawn(vp, args, { stdio: "inherit" });
    if (result.error) throw result.error;
    return result.status ?? 1;
  };

  let approved;
  try {
    approved = JSON.parse(NodeFS.readFileSync(approval, "utf8"));
  } catch (error) {
    if (error.code === "ENOENT") return runCheck(["check"]);
    throw error;
  }
  if (
    !/^[a-f0-9]{40}$/.test(approved?.baseCommit ?? "") ||
    approved.scope !== scope ||
    !approved.approvedBy ||
    !approved.approvalDateCentral ||
    !approved.direction ||
    !Array.isArray(approved.errors)
  )
    throw Error("Invalid nightly lint approval.");

  const remaining = new Map();
  for (const item of approved.errors) {
    const id = errorId(item);
    if (!Number.isSafeInteger(item.count) || item.count < 1 || remaining.has(id))
      throw Error("Invalid nightly lint approval count.");
    remaining.set(id, item.count);
  }

  const format = runCheck(["check", "--no-lint"]);
  if (format !== 0) return format;

  const result = spawn(vp, ["lint", "--format", "json"], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "inherit"],
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error) throw result.error;
  if (result.status !== 0 && result.status !== 1)
    throw Error(`Nightly lint did not finish (exit ${result.status}, signal ${result.signal}).`);

  const report = JSON.parse(result.stdout);
  if (!Array.isArray(report?.diagnostics) || !(report.number_of_files > 0))
    throw Error("Nightly lint did not produce a complete report.");

  let errors = 0;
  let warnings = 0;
  let newErrors = 0;
  for (const diagnostic of report.diagnostics) {
    if (diagnostic.severity === "warning") {
      warnings += 1;
      continue;
    }
    if (diagnostic.severity !== "error") throw Error("Unknown nightly lint diagnostic severity.");
    errors += 1;
    const id = errorId({
      rule: diagnostic.code,
      file: diagnostic.filename,
      message: diagnostic.message,
    });
    const count = remaining.get(id) ?? 0;
    if (count > 0) {
      remaining.set(id, count - 1);
      continue;
    }
    newErrors += 1;
    const span = diagnostic.labels?.[0]?.span;
    console.error(
      `${diagnostic.filename}:${span?.line ?? "?"}:${span?.column ?? "?"}: error ${diagnostic.code}: ${diagnostic.message}`,
    );
  }

  if (result.status !== (errors > 0 ? 1 : 0))
    throw Error("Nightly lint exit status disagrees with its report.");
  console.log(
    `Nightly lint: ${errors - newErrors} approved errors, ${newErrors} new errors, ${warnings} warnings (base ${approved.baseCommit}).`,
  );
  return newErrors > 0 ? 1 : 0;
}

if (process.argv[1] === import.meta.filename) {
  try {
    process.exitCode = checkNightlyLint(process.argv[2]);
  } catch (error) {
    console.error(`Nightly lint failed: ${error.message}`);
    process.exitCode = 1;
  }
}
