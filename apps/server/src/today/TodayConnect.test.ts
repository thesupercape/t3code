// oxlint-disable effecttsgo/node-builtin-import -- Exercise Connect's SQLite writer in a disposable home.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { expect, it } from "@effect/vitest";
import { TodaySnapshot, type TriageChange } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { readConnectTriage } from "./TodayConnect.ts";
import { execute } from "./TodayT3.ts";
import { writeTriage } from "./TodayTriageWrite.ts";

const decodeSnapshot = Schema.decodeSync(TodaySnapshot);
const base = {
  id: "loop:payroll",
  client: "Sample company",
  clientCode: "TEST",
  title: "January payroll",
  detail: "Hours checked",
  status: "watching",
  threadId: "pay",
  priority: "today",
  needs: false,
  due: "2026-12-23T18:00:00Z",
  at: "2026-12-16T19:00:00Z",
  cadence: "Monthly",
};

it("projects live replies, review evidence and proof on the same stable Connect identity", async () => {
  const read = async (change: Record<string, unknown>) => {
    const snapshot = await readConnectTriage(async () =>
      JSON.stringify({ loops: [{ ...base, ...change }], decisions: [], resolved: [] }),
    );
    return decodeSnapshot(snapshot).entries[0]!;
  };
  const prior = await read({});
  const reply = await read({
    replyAt: "2026-12-16T19:02:00Z",
    fix: "Correct hours",
    changes: "Two extra hours",
    unchecked: "Check net pay",
  });
  expect(prior).toMatchObject({ area: "working", nextAt: base.due });
  expect(reply).toMatchObject({
    id: prior.id,
    area: "needs",
    status: "Client replied",
    triage: {
      threadId: "pay",
      fix: "Correct hours",
      changes: "Two extra hours",
      unchecked: "Check net pay",
      cadence: "Monthly",
    },
  });
  expect(reply.triage?.revision).not.toBe(prior.triage?.revision);
  expect(reply.triage?.actionKey).not.toBe(prior.triage?.actionKey);
  const assigned = { assignedElsewhere: true, needs: true, replyAt: "2026-12-16T19:02:00Z" };
  expect(await read(assigned)).toMatchObject({
    id: prior.id,
    area: "working",
    status: "Client replied",
    triage: { assignedElsewhere: true },
  });
  const review = await readConnectTriage(async () =>
    JSON.stringify({
      loops: [],
      decisions: [{ ...base, ...assigned, loopId: base.id }],
      resolved: [],
    }),
  );
  expect(review.entries[0]?.area).toBe("needs");
  expect(review.entries[0]?.triage?.assignedElsewhere).toBeUndefined();
  expect(
    await read({
      outcome: "proved_done",
      needs: true,
      replyAt: "2026-12-16T19:04:00Z",
      status: "Completed",
    }),
  ).toMatchObject({
    id: prior.id,
    area: "done",
    status: "Completed",
    triage: { outcome: "proved_done" },
  });
  await expect(readConnectTriage(async () => '[{"id":"unverified"}]')).rejects.toThrow();
});

it("omits private Connect items and keeps paths, IDs, accounts and secrets out of every display field", async () => {
  const sensitive = {
    ...base,
    id: "loop:T-5AZ9",
    title: "/Users/test/PrivateDocs/pay.pdf",
    detail: "~/test/other.pdf",
    status: "file:///tmp/details",
    client: "test@example.org",
    clientCode: "T-5AZ9",
    threadId: "T-5AZ9",
    changes: "C:\\Users\\test\\pay",
    fix: "Account 1234 5678",
    unchecked: "thread:abcd",
    revision: "token=abcd",
    facts: [
      "Call tomorrow",
      "Checking on the 2026 payroll",
      "Review bank statements for 2026",
      "https://example.org",
      "loop-xyz",
      "token=abcd",
      "987654321",
      "orla-main",
      "../reports/payroll.pdf",
      "Checking #12345678",
    ],
  };
  const { entries } = await readConnectTriage(async () =>
    JSON.stringify({
      loops: [
        sensitive,
        { ...base, private: true },
        { ...base, title: "[PRIVATE] T-5AZ9 /Users/test/hidden" },
      ],
      decisions: [{ ...base, fix: "[private] Do not share" }],
      resolved: [],
    }),
  );
  expect(entries).toHaveLength(1);
  expect(entries[0]).toMatchObject({
    title: "Review the client follow-up",
    detail: "",
    status: "",
    client: "",
    nextAction: "",
    triage: {
      clientCode: "",
      fix: "",
      changes: "",
      unchecked: "",
      facts: ["Call tomorrow", "Checking on the 2026 payroll", "Review bank statements for 2026"],
    },
  });
  expect(JSON.stringify(entries)).not.toMatch(
    /private|T-5AZ9|Users|abcd|987654321|12345678|payroll\.pdf|example\.org/i,
  );
});

it("covers resolved and answered sign-offs without hiding open sibling decisions", async () => {
  const signoff = { ...base, status: "ready for signoff", needs: true };
  const { entries } = await readConnectTriage(async () =>
    JSON.stringify({
      loops: [
        signoff,
        { ...signoff, id: "loop:second" },
        { ...signoff, id: "loop:third", title: "Still open" },
      ],
      resolved: [signoff.id, "loop:second"],
      decisions: [
        { ...signoff, loopId: "loop:second", id: "decision:sibling", title: "Open sibling" },
      ],
    }),
  );
  expect(entries.map((row) => row.title)).toEqual(["Open sibling", "Still open"]);
});

it("keeps dismissed and answered work distinct from live proof", async () => {
  const { entries } = await readConnectTriage(async () =>
    JSON.stringify({
      loops: ["not_needed", "answered", "proved_done"].map((outcome) => ({
        ...base,
        id: outcome,
        outcome,
      })),
      resolved: [],
      decisions: [],
    }),
  );
  expect(
    decodeSnapshot({ entries, unavailable: [] }).entries.map((row) => [
      row.area,
      row.triage?.outcome,
    ]),
  ).toEqual([
    ["done", "not_needed"],
    ["done", "answered"],
    ["done", "proved_done"],
  ]);
});

it("retains parked dismissed loops as not_needed in the Connect projection script", async () => {
  let script = "";
  await readConnectTriage(async (_command, args) => {
    script = args[3] ?? "";
    return JSON.stringify({ loops: [], decisions: [], resolved: [] });
  });
  expect(script).toContain("dismissed = r.get('decision') in ('not_needed', 'dismissed')");
  expect(script).toContain("if (r['status'] == 'parked' and not dismissed)");
});

it("limits handoffs to plain answers on matching Connect items, allows partial and unlinked item-bound answers, and rejects broken dollar amounts", async () => {
  const unlinked = { ...base, id: "loop:millie", threadId: "Millie" };
  const privateOwner = { ...base, id: "loop:priv", threadId: "thread-priv", hasLocalThread: true };
  const privateDelegated = {
    ...base,
    id: "loop:del-priv",
    threadId: "thread:delegated-task:priv",
    hasLocalThread: true,
  };
  const safeDelegated = {
    ...base,
    id: "loop:del-safe",
    threadId: "thread:delegated-task:safe",
    delegatedSafe: true,
  };
  const unknownOwner = { ...base, id: "loop:unknown-tid", threadId: "unknown-thread-1" };
  const loops = [base, unlinked, privateOwner, privateDelegated, safeDelegated, unknownOwner];
  const snapshot = await readConnectTriage(async () =>
    JSON.stringify({ loops, decisions: [], resolved: [] }),
  );
  // Genuinely unlinked items clear non-thread role labels from triage.threadId; real/excluded owners keep theirs.
  expect(snapshot.entries[1]!.triage!.threadId).toBe("");
  expect(snapshot.entries[2]!.triage!.threadId).toBe("thread-priv");
  expect(snapshot.entries[4]!.triage!.threadId).toBe("");
  expect(snapshot.entries[5]!.triage!.threadId).toBe("unknown-thread-1");
  const answer = {
    revision: snapshot.entries[0]!.triage!.revision,
    savedAt: "2026-12-16T19:05:00Z",
    threadId: "pay",
    projectId: "work",
    sectionId: "books",
    item: snapshot.entries[0]!.id,
    title: "",
    think: "Two hours were missed on invoice 2021214 ($2,858.00).",
    fix: "Use Friday’s time sheet.",
    changed: "Added two hours.",
    unchecked: "Verify the next pay stub.",
  };
  const partial = { ...answer, unchecked: "" };
  const itemBound = {
    ...answer,
    revision: snapshot.entries[1]!.triage!.revision,
    item: snapshot.entries[1]!.id,
    threadId: "",
    projectId: "",
    sectionId: "",
    fix: "",
    unchecked: "",
  };
  const delegatedItemBound = {
    ...itemBound,
    revision: snapshot.entries[4]!.triage!.revision,
    item: snapshot.entries[4]!.id,
  };
  const result = await readConnectTriage(async () =>
    JSON.stringify({
      loops,
      decisions: [],
      resolved: [],
      answers: [
        answer,
        partial,
        itemBound,
        delegatedItemBound,
        // Item-bound answer MUST NOT attach to thread-owned, private-owner, private-delegated or unknown-owner items
        {
          ...itemBound,
          item: snapshot.entries[0]!.id,
          revision: snapshot.entries[0]!.triage!.revision,
        },
        {
          ...itemBound,
          item: snapshot.entries[2]!.id,
          revision: snapshot.entries[2]!.triage!.revision,
        },
        {
          ...itemBound,
          item: snapshot.entries[3]!.id,
          revision: snapshot.entries[3]!.triage!.revision,
        },
        {
          ...itemBound,
          item: snapshot.entries[5]!.id,
          revision: snapshot.entries[5]!.triage!.revision,
        },
        { ...answer, threadId: "other" },
        { ...answer, savedAt: "2026-12-15T12:00:00Z" },
        { ...itemBound, savedAt: "2026-12-15T12:00:00Z" },
        { ...answer, item: "unknown" },
        { ...itemBound, item: "unknown" },
        { ...answer, revision: "previous" },
        { ...itemBound, revision: "previous" },
        { ...answer, think: "", fix: "", changed: "", unchecked: "" },
        { ...answer, think: "Verify ,870 Ohio sales tax debit." },
        { ...answer, think: "Paid ,870, then filed." },
        { ...answer, think: "Total:,858.00" },
        { ...answer, think: "Open /Users/test/private.md" },
        { ...answer, changed: "See 1ab23ef" },
        { ...answer, fix: "`code`" },
        null,
      ],
    }),
  );
  expect(decodeSnapshot(result).triageAnswers).toEqual([
    answer,
    partial,
    itemBound,
    delegatedItemBound,
  ]);
});

const frontDesk = "Codex_Workroom/Projects/FrontDesk";
const source = NodePath.join(NodeOS.homedir(), frontDesk);

it.runIf(NodeFS.existsSync(NodePath.join(source, "orla_loops.py")))(
  "saves waiting and dismissal in Connect and refuses stale bulk changes and undo atomically",
  async ({ onTestFinished }) => {
    const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "triage-"));
    onTestFinished(() => NodeFS.rmSync(home, { recursive: true, force: true }));
    const root = NodePath.join(home, frontDesk);
    NodeFS.mkdirSync(NodePath.join(root, "var"), { recursive: true });
    for (const file of ["orla_loops.py", "orla_definitions.py"]) {
      NodeFS.copyFileSync(NodePath.join(source, file), NodePath.join(root, file));
    }
    NodeFS.writeFileSync(
      NodePath.join(root, "mail_draft_routes.py"),
      `
from pathlib import Path
class registry:
    def registry_path():
        return Path.home()/'mock-mail.db'
`,
    );
    NodeFS.writeFileSync(
      NodePath.join(root, "orla_records.py"),
      `
def mail_sources(db,event):
    return [dict(label='Latest reply',at=r[0]) for r in db.execute('select at from tracker.messages')]
`,
    );
    const tracker = new NodeSqlite.DatabaseSync(NodePath.join(home, "mock-mail.db"));
    onTestFinished(() => tracker.close());
    tracker.exec("CREATE TABLE messages(at TEXT)");
    const run: typeof execute = (file, args, input) =>
      execute("/usr/bin/env", ["-i", `HOME=${home}`, file, ...args], input, 30000);
    const write = (change: TriageChange) => writeTriage(change, run);
    await run("/usr/bin/python3", [
      "-I",
      "-B",
      "-c",
      `
import sqlite3, sys
from pathlib import Path
root = Path.home() / "${frontDesk}"
sys.path.insert(0, str(root))
import orla_loops
orla_loops.initialize(sqlite3.connect(root / "var/frontdesk.db"))
`,
    ]);
    const db = new NodeSqlite.DatabaseSync(NodePath.join(root, "var/frontdesk.db"));
    onTestFinished(() => db.close());
    for (const id of ["payroll", "tax"]) {
      db.prepare(`INSERT INTO orla_loops
        (id,title,created_at,updated_at,status,decision,needs_clarification,owner,client_code,client_id,
         owner_thread_id,summary,work_kind,done_looks_like)
        VALUES (?,?,?,?,'ready_for_signoff','needed',1,'Christine','TEST',42,'pay',
                'Hours checked','review','Review the hours')`).run(id, id, base.at, base.at);
    }
    const read = () => db.prepare("SELECT * FROM orla_loops ORDER BY id").all();
    const keys = async () => {
      const loops = read().map((row) => ({ ...base, id: "loop:" + row.id, at: row.updated_at }));
      const { entries } = await readConnectTriage(async () =>
        JSON.stringify({ loops, decisions: [], resolved: [] }),
      );
      return entries.map((row) => row.triage!.actionKey!);
    };
    const initial = read();
    const originalKeys = await keys();
    db.exec("INSERT INTO orla_events VALUES('mail','1','thread','tax','2026-12-16')");
    tracker.exec("INSERT INTO messages VALUES('2026-12-16T20:00:00Z')");
    await expect(write({ action: "settle", keys: originalKeys })).rejects.toThrow();
    expect(read()).toEqual(initial);
    tracker.exec("DELETE FROM messages");
    const wait = await write({
      action: "wait",
      keys: originalKeys.slice(0, 1),
      who: "Vendor",
      date: "2099-12-20",
    });
    expect(read()[0]).toMatchObject({
      status: "watching",
      owner: "Client contact",
      owner_thread_id: "pay",
      summary: "Triage: Waiting on Vendor until 2099-12-20\nHours checked",
    });
    expect(await write({ action: "undo", token: wait! })).toBe("restored");
    expect(await write({ action: "undo", token: wait! })).toBeNull();
    const restored = () =>
      expect(read()).toEqual(initial.map((row) => ({ ...row, updated_at: expect.any(String) })));
    restored();
    const staleLast = originalKeys.toReversed();
    await expect(write({ action: "settle", keys: staleLast })).rejects.toThrow();
    restored();

    const settled = await write({ action: "settle", keys: await keys() });
    for (const row of read()) {
      expect(row).toMatchObject({
        status: "parked",
        decision: "not_needed",
        needs_clarification: 0,
        proof_text: "",
      });
    }
    tracker.exec("INSERT INTO messages VALUES('2026-12-16T22:00:00Z')");
    const pendingUndo = read();
    await expect(write({ action: "undo", token: settled! })).rejects.toThrow();
    expect(read()).toEqual(pendingUndo);
    tracker.exec("DELETE FROM messages");
    expect(await write({ action: "undo", token: settled! })).toBe("restored");
    restored();

    const next = await write({ action: "settle", keys: await keys() });
    db.exec(
      "UPDATE orla_loops SET summary='New reply', updated_at='2026-12-17T03:00:00Z' WHERE id='tax'",
    );
    const changed = read();
    await expect(write({ action: "undo", token: next! })).rejects.toThrow();
    expect(read()).toEqual(changed);
  },
);
