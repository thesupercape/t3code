import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import { checkNightlyLint } from "./t3-nightly-lint.mjs";

const oldError = {
  code: "t3code(no-untranslated-copy)",
  filename: "apps/web/src/Existing.tsx",
  message: "Untranslated copy.",
  severity: "error",
};
const approved = {
  baseCommit: "a".repeat(40),
  approvedBy: "Jared",
  approvalDateCentral: "2026-12-09",
  direction: "Keep the nightly moving.",
  scope: "pre-existing lint errors, no new ones",
  errors: [{ rule: oldError.code, file: oldError.filename, message: oldError.message, count: 1 }],
};

function run(t, { diagnostics = [oldError], contents = approved, lintExit, checkExit = 0 } = {}) {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "nightly-lint-"));
  t.after(() => NodeFS.rmSync(directory, { recursive: true, force: true }));
  const approval = NodePath.join(directory, "approval.json");
  if (contents !== null) NodeFS.writeFileSync(approval, JSON.stringify(contents));
  const calls = [];
  const check = () =>
    checkNightlyLint("vp", {
      approval,
      spawn(vp, args) {
        NodeAssert.equal(vp, "vp");
        calls.push(args);
        if (args[0] === "check") return { status: checkExit };
        return {
          status: lintExit ?? (diagnostics.some((item) => item.severity === "error") ? 1 : 0),
          stdout: JSON.stringify({ diagnostics, number_of_files: 10 }),
        };
      },
    });
  return { check, calls };
}

NodeTest.test("the Elora nightly accepts only the approved number of pre-existing errors", (t) => {
  const { check, calls } = run(t, {
    diagnostics: [
      { ...oldError, labels: [{ span: { line: 50 } }] },
      {
        ...oldError,
        severity: "warning",
      },
    ],
  });
  NodeAssert.equal(check(), 0);
  NodeAssert.deepEqual(calls, [
    ["check", "--no-lint"],
    ["exec", "effect-tsgo", "vp", "lint", "--format", "json"],
  ]);
});

NodeTest.test(
  "a new lint error refuses the build even when the total error count stays the same",
  (t) => {
    for (const diagnostic of [
      { ...oldError, code: "t3code(no-new-error)" },
      { ...oldError, filename: "apps/web/src/New.tsx" },
      { ...oldError, message: "A different error." },
    ]) {
      NodeAssert.equal(run(t, { diagnostics: [diagnostic] }).check(), 1);
    }
  },
);

NodeTest.test("a second occurrence of an approved error refuses the build", (t) => {
  NodeAssert.equal(run(t, { diagnostics: [oldError, oldError] }).check(), 1);
});

NodeTest.test(
  "a missing approval runs the original strict check and returns its exit status",
  (t) => {
    const { check, calls } = run(t, { contents: null, checkExit: 1 });
    NodeAssert.equal(check(), 1);
    NodeAssert.deepEqual(calls, [["check"]]);
  },
);

NodeTest.test(
  "the approval cannot hide format failures, missing diagnostics or abnormal lint exits",
  (t) => {
    const { check, calls } = run(t, { checkExit: 1 });
    NodeAssert.equal(check(), 1);
    NodeAssert.deepEqual(calls, [["check", "--no-lint"]]);
    NodeAssert.throws(() => run(t, { diagnostics: [], lintExit: 1 }).check(), /disagrees/);
    NodeAssert.throws(() => run(t, { lintExit: 2 }).check(), /did not finish/);
    NodeAssert.throws(
      () => run(t, { contents: { ...approved, scope: "all errors" } }).check(),
      /Invalid/,
    );
  },
);

NodeTest.test("scoped mode checks only changed files against the same approval list", (t) => {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "nightly-lint-scoped-"));
  t.after(() => NodeFS.rmSync(directory, { recursive: true, force: true }));
  const approval = NodePath.join(directory, "approval.json");
  NodeFS.writeFileSync(approval, JSON.stringify(approved));
  const calls = [];
  const code = checkNightlyLint("vp", {
    approval,
    files: ["apps/web/src/Existing.tsx", "README.md"],
    spawn(exe, args) {
      calls.push([exe, args]);
      if (args[0] === "fmt") return { status: 0 };
      return {
        status: 1,
        stdout: JSON.stringify({ diagnostics: [oldError], number_of_files: 1 }),
      };
    },
  });
  NodeAssert.equal(code, 0);
  NodeAssert.deepEqual(calls, [
    [
      "vp",
      [
        "fmt",
        "--check",
        "--no-error-on-unmatched-pattern",
        "README.md",
        "apps/web/src/Existing.tsx",
      ],
    ],
    [
      "vp",
      [
        "exec",
        "effect-tsgo",
        "vp",
        "lint",
        "--format",
        "json",
        "--no-error-on-unmatched-pattern",
        "apps/web/src/Existing.tsx",
      ],
    ],
  ]);
  // A new error in a scoped file still fails.
  const failed = checkNightlyLint("vp", {
    approval,
    files: ["apps/web/src/New.tsx"],
    spawn(exe, args) {
      if (args[0] === "fmt") return { status: 0 };
      return {
        status: 1,
        stdout: JSON.stringify({
          diagnostics: [{ ...oldError, filename: "apps/web/src/New.tsx" }],
          number_of_files: 1,
        }),
      };
    },
  });
  NodeAssert.equal(failed, 1);
  // Zero changed files succeeds immediately without invoking vp.
  const emptyCalls = [];
  const empty = checkNightlyLint("vp", {
    approval,
    files: [],
    spawn(exe, args) {
      emptyCalls.push([exe, args]);
      return { status: 0 };
    },
  });
  NodeAssert.equal(empty, 0);
  NodeAssert.deepEqual(emptyCalls, []);
});
