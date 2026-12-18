// oxlint-disable effecttsgo/node-builtin-import -- Exercise Connect's SQLite writer in a disposable home.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { expect, it } from "@effect/vitest";
import { TodaySnapshot, type TriageChange } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { checkOneItem } from "./Today.ts";
import { readConnectTriage } from "./TodayConnect.ts";
import { execute } from "./TodayT3.ts";
import {
  StaleTriageWriteError,
  TriageAlreadyHandledError,
  syncHeldBackQueues,
  writeTriage,
  writeTriageWithMeta,
} from "./TodayTriageWrite.ts";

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
  const warning = await read({ mayBeStale: true });
  expect(warning.triage?.mayBeStale).toBe(true);
  expect(warning.triage?.revision).toBe(prior.triage?.revision);
  expect(warning.triage?.refreshKey).toBe(prior.id);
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
  expect(script).toContain("if r['status'] == 'parked' and not dismissed:");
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

    // Exercise answer, defer (Not now), and ask with atomic Undo on the open payroll loop.
    db.exec(
      "UPDATE orla_loops SET status='ready_for_signoff', decision='', owner='Christine', owner_thread_id='Christine', decision_prompt='Approve payroll?', summary='Hours checked', proof_text='', snooze_until='', updated_at='2026-12-17T04:00:00Z' WHERE id='payroll'",
    );
    const beforeAnswer = read()[0]!;
    const payrollKey = async () => {
      const row = read()[0]!;
      const { entries } = await readConnectTriage(async () =>
        JSON.stringify({
          loops: [
            { ...base, id: "loop:payroll", at: row.updated_at, owner: "Christine", needs: true },
          ],
          decisions: [],
          resolved: [],
        }),
      );
      return entries[0]!.triage!.answerKey!;
    };
    const answerToken = await write({
      action: "answer",
      keys: [await payrollKey()],
      reply: "Yes",
      routeTo: "Millie",
    });
    const readRow = (id: string) =>
      db.prepare("select * from orla_loops where id=?").get(id) as
        | Record<string, unknown>
        | undefined;
    expect(readRow("payroll")).toMatchObject({
      status: "watching",
      owner: "Millie",
      owner_thread_id: "Millie",
      decision_prompt: "",
      needs_clarification: 0,
    });
    expect(String(readRow("payroll")!.summary)).toContain("Triage answer");
    expect(String(readRow("payroll")!.summary)).toContain("sent to Millie");
    expect(String(readRow("payroll")!.proof_text)).toContain("Christine (answer for Millie)");
    const readByWorkKind = (kind: string) =>
      db.prepare("select * from orla_loops where work_kind=?").all(kind) as Record<
        string,
        unknown
      >[];
    // Per-item owner Connect handoff row received the answer atomically
    expect(readByWorkKind("triage_answer_queue")).toHaveLength(1);
    expect(readByWorkKind("triage_answer_queue")[0]).toMatchObject({
      owner: "Millie",
      work_kind: "triage_answer_queue",
      status: "watching",
    });
    expect(String(readByWorkKind("triage_answer_queue")[0]!.summary)).toContain("Yes");
    expect(await write({ action: "undo", token: answerToken! })).toBe("restored");
    expect(readRow("payroll")).toMatchObject({
      status: beforeAnswer.status,
      owner: beforeAnswer.owner,
      decision_prompt: beforeAnswer.decision_prompt,
      summary: beforeAnswer.summary,
      proof_text: beforeAnswer.proof_text,
    });
    // Undo removed the newly created per-item owner handoff atomically
    expect(readByWorkKind("triage_answer_queue")).toHaveLength(0);

    // Defer works for normal non-urgent items, and unsnooze brings them back atomically
    const deferToken = await write({
      action: "defer",
      keys: [await payrollKey()],
      until: "2099-12-20",
    });
    expect(readRow("payroll")).toMatchObject({
      status: "ready_for_signoff",
      owner: "Christine",
    });
    expect(String(readRow("payroll")!.snooze_until)).toContain("2099-12-20");
    expect(String(readRow("payroll")!.summary)).toContain(
      "Triage: On hold (Not now) until 2099-12-20",
    );
    const unsnoozeToken = await write({
      action: "unsnooze",
      keys: [await payrollKey()],
    });
    expect(readRow("payroll")!.snooze_until).toBe("");
    expect(await write({ action: "undo", token: unsnoozeToken! })).toBe("restored");
    expect(String(readRow("payroll")!.snooze_until)).toContain("2099-12-20");
    // Now reset snooze via clean unsnooze before testing ask
    await write({ action: "unsnooze", keys: [await payrollKey()] });
    expect(readRow("payroll")!.snooze_until).toBe("");
    expect(deferToken).toBeTruthy();

    // Asking Millie and then asking Tricia on the same loop preserves BOTH pending handoffs
    // AND strips any older Triage reply so Millie's old reply cannot be mislabeled as Tricia's!
    const askMillieToken = await write({
      action: "ask",
      keys: [await payrollKey()],
      note: "Confirm AP invoice count",
      routeTo: "Millie",
    });
    db.prepare(
      "update orla_loops set summary = 'Triage reply (Millie at Dec 16, 9:00 PM CT): 3 invoices confirmed.\n' || summary where id='payroll'",
    ).run();
    const askToken = await write({
      action: "ask",
      keys: [await payrollKey()],
      note: "Check Friday overtime before posting",
      routeTo: "Tricia",
    });
    expect(readRow("payroll")).toMatchObject({
      status: "ready_for_signoff",
      owner: "Christine",
      decision_prompt: beforeAnswer.decision_prompt,
    });
    expect(String(readRow("payroll")!.summary)).toContain("Triage question (asked Tricia at ");
    expect(String(readRow("payroll")!.summary)).toContain("Check Friday overtime before posting");
    expect(String(readRow("payroll")!.summary)).not.toMatch(/^Triage reply \(Millie/m);
    expect(String(readRow("payroll")!.summary)).toContain(
      "Previous Triage reply (Millie at Dec 16, 9:00 PM CT): 3 invoices confirmed.",
    );
    expect(readByWorkKind("triage_answer_queue")).toHaveLength(2);
    expect(
      readByWorkKind("triage_answer_queue")
        .map((r) => r.owner)
        .sort(),
    ).toEqual(["Millie", "Tricia"]);
    expect(await write({ action: "undo", token: askToken! })).toBe("restored");
    expect(readByWorkKind("triage_answer_queue")).toHaveLength(1);
    expect(readByWorkKind("triage_answer_queue")[0]).toMatchObject({ owner: "Millie" });
    // Older ask token is now stale because a newer write + undo updated the row version
    await expect(write({ action: "undo", token: askMillieToken! })).rejects.toThrow();
    expect(readRow("payroll")!.owner).toBe("Christine");

    // Refuse Not now (defer) on urgent items AND on normal-priority items due within 2 days
    db.prepare("update orla_loops set priority='urgent' where id='payroll'").run();
    await expect(
      write({ action: "defer", keys: [await payrollKey()], until: "2099-12-20" }),
    ).rejects.toThrow();
    db.prepare(
      "update orla_loops set priority='normal', due_at='2020-01-01' where id='payroll'",
    ).run();
    await expect(
      write({ action: "defer", keys: [await payrollKey()], until: "2099-12-20" }),
    ).rejects.toThrow();
    db.prepare("update orla_loops set due_at='' where id='payroll'").run();

    // Refuse unsnooze on an item assigned to another owner
    db.prepare(
      "update orla_loops set status='watching', owner='Millie', snooze_until='2099-12-20T14:00:00Z' where id='tax'",
    ).run();
    const taxRow = readRow("tax")!;
    const { entries: taxEntries } = await readConnectTriage(async () =>
      JSON.stringify({
        loops: [
          {
            ...base,
            id: "loop:tax",
            at: taxRow.updated_at,
            owner: "Millie",
            assignedElsewhere: true,
            snoozedUntil: "2099-12-20T14:00:00Z",
          },
        ],
        decisions: [],
        resolved: [],
      }),
    );
    expect(taxEntries[0]!.triage!.answerKey).toBeUndefined();
    await expect(
      write({ action: "unsnooze", keys: [taxEntries[0]!.triage!.actionKey!] }),
    ).rejects.toThrow();

    // Reject damaged dollar amount in answer text.
    await expect(
      write({
        action: "ask",
        keys: [await payrollKey()],
        note: "Verify ,870 first",
        routeTo: "Millie",
      }),
    ).rejects.toThrow();

    // Sync held-back items to per-item Connect cleanup rows and park when clear
    await syncHeldBackQueues(
      [
        {
          id: "connect:held-1",
          client: "Sample Client",
          owner: "Orla",
          reason: "Needs plain wording",
          detail: "Rewrite without an email address.",
        },
      ],
      run,
    );
    expect(readByWorkKind("triage_cleanup_queue")).toHaveLength(1);
    expect(readByWorkKind("triage_cleanup_queue")[0]).toMatchObject({
      owner: "Orla",
      action_owner: "Orla",
      work_kind: "triage_cleanup_queue",
      status: "watching",
    });
    expect(String(readByWorkKind("triage_cleanup_queue")[0]!.summary)).toContain("Sample Client");
    // Reassigning a cleanup row updates both owner AND action_owner
    await syncHeldBackQueues(
      [
        {
          id: "connect:held-1",
          client: "Sample Client",
          owner: "Millie",
          reason: "Needs plain wording",
          detail: "Rewrite without an email address.",
        },
      ],
      run,
    );
    expect(readByWorkKind("triage_cleanup_queue")[0]).toMatchObject({
      owner: "Millie",
      action_owner: "Millie",
      status: "watching",
    });
    await syncHeldBackQueues([], run);
    expect(readByWorkKind("triage_cleanup_queue")[0]).toMatchObject({
      status: "parked",
      decision: "not_needed",
    });

    // Nudge asks the owner agent to draft a follow-up for Christine's approval without sending, and Undo reverses it cleanly.
    db.prepare(
      "update orla_loops set status='watching', owner='Client contact', summary='Triage: Waiting on Client until 2026-12-15\nWaiting on installment' where id='payroll'",
    ).run();
    const nudgeToken = await write({
      action: "nudge",
      keys: [await payrollKey()],
      routeTo: "Millie",
    });
    expect(nudgeToken).toEqual(expect.any(String));
    const nudgedRow = readRow("payroll")!;
    expect(nudgedRow.summary).toContain("Triage nudge (");
    expect(nudgedRow.summary).toContain("asked Millie to draft follow-up");
    expect(nudgedRow.summary).toContain("do not send without approval");
    const nudgeHandoffs = readByWorkKind("triage_answer_queue").filter((r) =>
      String(r.title).includes("Draft follow-up"),
    );
    expect(nudgeHandoffs).toHaveLength(1);
    expect(nudgeHandoffs[0]!.owner).toBe("Millie");
    expect(await write({ action: "undo", token: nudgeToken! })).toBe("restored");
    expect(readRow("payroll")!.summary).not.toContain("Triage nudge (");
    expect(
      readByWorkKind("triage_answer_queue").filter((r) =>
        String(r.title).includes("Draft follow-up"),
      ),
    ).toHaveLength(0);

    // Putting a returned Follow-up due item back into Waiting demotes the old Follow-up due line cleanly.
    db.prepare(
      "update orla_loops set status='ready_for_signoff', owner='Christine', action_owner='Tricia', summary='Triage: Follow-up due (was waiting on Client until 2026-12-15)\nOriginal summary' where id='payroll'",
    ).run();
    const rewaitToken = await write({
      action: "wait",
      keys: [await payrollKey()],
      who: "Client",
      date: "2099-12-25",
    });
    expect(rewaitToken).toEqual(expect.any(String));
    const rewaitSummary = String(readRow("payroll")!.summary);
    expect(rewaitSummary).toMatch(/^Triage: Waiting on Client until 2099-12-25\n/);
    expect(rewaitSummary).toContain("Previous Triage: Follow-up due (");
    expect(rewaitSummary).not.toMatch(/^Triage: Follow-up due \(/m);

    // Stale key write throws StaleTriageWriteError (distinct from generic subprocess errors).
    const staleKey = await payrollKey();
    db.prepare("update orla_loops set updated_at='2026-12-17T04:00:00Z' where id='payroll'").run();
    await expect(
      write({ action: "nudge", keys: [staleKey], routeTo: "Millie" }),
    ).rejects.toBeInstanceOf(StaleTriageWriteError);

    // Updated action_owner on the row takes precedence over a stale routeTo, returns routedTo, and a second nudge is rejected as already_handled before duplicating proof or handoffs.
    const nudgedMeta = await writeTriageWithMeta(
      { action: "nudge", keys: [await payrollKey()], routeTo: "Millie" },
      run,
    );
    expect(nudgedMeta?.routedTo).toBe("Tricia");
    const proofAfterFirstNudge = String(readRow("payroll")!.proof_text);
    await expect(
      write({ action: "nudge", keys: [await payrollKey()], routeTo: "Millie" }),
    ).rejects.toBeInstanceOf(TriageAlreadyHandledError);
    expect(String(readRow("payroll")!.proof_text)).toBe(proofAfterFirstNudge);
    const dedupedNudgeHandoffs = readByWorkKind("triage_answer_queue").filter((r) =>
      String(r.title).includes("Draft follow-up"),
    );
    expect(dedupedNudgeHandoffs).toHaveLength(1);
    expect(dedupedNudgeHandoffs[0]!.owner).toBe("Tricia");
  },
);

it("holds back damaged amounts, conflicting invoice numbers, repeated answered questions and unreadable questions while expanding shorthand dollars, hiding system tasks, and blocking read-only answerKeys", async () => {
  const result = await readConnectTriage(async () =>
    JSON.stringify({
      loops: [
        {
          ...base,
          id: "loop:clean-shorthand",
          client: "New Hope, LLC",
          title: "Reconcile $30k AP Other balance",
          detail: "Confirm $1.5k adjustment.",
          owner: "Wanda",
        },
        {
          ...base,
          id: "loop:readonly-item",
          client: "Sample Client",
          title: "Confirm read-only notice",
          question: "Should we confirm this?",
          readOnly: true,
          owner: "Christine",
          needs: true,
        },
        {
          ...base,
          id: "loop:damaged",
          client: "Client A, LLC",
          title: "Verify payroll ,870 Bill Pay",
          detail: "Missing digits.",
          owner: "Millie",
          needs: false,
        },
        {
          ...base,
          id: "loop:inv-mismatch",
          client: "Client A, LLC",
          title: "Approve invoice 2021081 reply",
          question: "Should we pay invoice 2021214?",
          detail: "Source email cites invoice 2021213 only.",
          owner: "Christine",
          needs: true,
        },
        {
          ...base,
          id: "loop:inv-source-conflict",
          client: "Client A, LLC",
          title: "Approve invoice 2021081 reply",
          question: "Should we pay invoice 2021081?",
          rawSummary: "Summary repeats invoice 2021081.",
          sourceExcerpts: ["Vendor email: please pay invoice 2021214."],
          owner: "Christine",
          needs: true,
        },
        {
          ...base,
          id: "loop:inv-explained",
          client: "Client A, LLC",
          title: "Approve $660 reply (2021213, 2021214)",
          question: "Should we pay $660 on invoices 2021213 and 2021214?",
          detail:
            "Vendor reused an old email subject (2021081) to ask about invoices 2021213 and 2021214.",
          owner: "Christine",
          needs: true,
        },
        {
          ...base,
          id: "loop:repeat",
          client: "Client B, Inc.",
          title: "Confirm Dec 11 transfer",
          question: "Should we post the $60,000 transfer?",
          detail: "Already answered earlier.",
          owner: "Christine",
          needs: true,
        },
        {
          ...base,
          id: "loop:masked-question-good-title",
          client: "Client C, LLC",
          title: "Follow up on $15 check",
          rawQuestion: "How should we email vendor@example.com?",
          question: "How should we email vendor@example.com?",
          detail: "Check detail.",
          owner: "Christine",
          needs: true,
        },
        {
          ...base,
          id: "loop:work-watch-123",
          client: "SYS",
          clientCode: "SYS",
          title: "Mavis · Check com.otis.fix-review-tunnel",
          detail: "Internal tunnel watch",
          owner: "Orla",
          needs: false,
        },
        {
          ...base,
          id: "loop:done-t3-build",
          client: "RSQ Internal",
          title: "Build & review T3 Code release",
          detail: "Done build",
          owner: "Orla",
          needs: false,
          outcome: "proved_done",
        },
        {
          ...base,
          id: "loop:inv-with-amounts",
          client: "Client A, LLC",
          title: "Approve $660 reply (3011, 3012)",
          question: "Should we pay $660 on invoices 3011 ($440) and 3012 ($220)?",
          sourceExcerpts: ["Vendor email: please pay invoices 3011 and 3012."],
          owner: "Christine",
          needs: true,
        },
        {
          ...base,
          id: "loop:recurring-new-period",
          client: "Client B, Inc.",
          title: "Approve monthly close",
          question: "May we send the monthly close package?",
          due: "2026-12-23T18:00:00Z",
          owner: "Christine",
          needs: true,
        },
        {
          ...base,
          id: "loop:reconcile-hints-orla",
          client: "RSQ Internal",
          title: "Verify open Connect items with proof or reply hints",
          detail: "Internal reconciler queue",
          owner: "Orla",
          needs: false,
        },
      ],
      decisions: [
        {
          ...base,
          id: "decision:raw-email",
          client: "Client A, LLC",
          title: "How should we reach out to vendor@example.com?",
          question: "How should we reach out to vendor@example.com?",
          rawQuestion: "How should we reach out to vendor@example.com?",
          detail: "Contact vendor@example.com for $15 check.",
          needs: true,
        },
        {
          ...base,
          id: "decision:nov-payroll",
          client: "Client D, LLC",
          title: "Confirm monthly payroll run?",
          question: "Confirm monthly payroll run?",
          due: "",
          at: "2026-11-15T14:00:00Z",
          revision: "v-nov",
          needs: true,
        },
        {
          ...base,
          id: "decision:dec-payroll",
          client: "Client D, LLC",
          title: "Confirm monthly payroll run?",
          question: "Confirm monthly payroll run?",
          due: "",
          at: "2026-12-15T14:00:00Z",
          revision: "v-dec",
          needs: true,
        },
      ],
      resolved: [],
      answeredHistory: [
        {
          client: "Client B",
          question: "Should we post the $60,000 transfer?",
          due: "2026-12-23",
        },
        {
          client: "Client B",
          question: "May we send the monthly close package?",
          due: "2026-11-23",
        },
      ],
    }),
  );
  const decoded = decodeSnapshot(result);
  expect(decoded.entries.map((e) => e.title)).toEqual([
    "Confirm monthly payroll run?",
    "Confirm monthly payroll run?",
    "Reconcile $30,000 AP Other balance",
    "Confirm read-only notice",
    "Approve $660 reply (2021213, 2021214)",
    "Approve $660 reply (3011, 3012)",
    "Approve monthly close",
  ]);
  expect(decoded.entries[2]!.detail).toBe("Confirm $1,500 adjustment.");
  // Read-only loop must NOT receive actionKey or answerKey
  expect(decoded.entries[3]!.triage?.actionKey).toBeUndefined();
  expect(decoded.entries[3]!.triage?.answerKey).toBeUndefined();
  expect(decoded.heldBack?.map((h) => [h.client, h.reason])).toEqual([
    ["Client A, LLC", "Needs plain wording"],
    ["Client A, LLC", "Damaged dollar amount"],
    ["Client A, LLC", "Invoice numbers disagree"],
    ["Client A, LLC", "Invoice numbers disagree"],
    ["Client B, Inc.", "Already answered"],
    ["Client C, LLC", "Needs plain wording"],
  ]);
});

it("shares an in-flight check and allows checking again after completion", async () => {
  let calls = 0;
  const run = async () => {
    calls++;
    return JSON.stringify({ status: "checked", message: "Reply found." });
  };
  const first = checkOneItem("connect:test", run);
  expect(checkOneItem("connect:test", run)).toBe(first);
  expect(await first).toEqual({ status: "checked", message: "Reply found." });
  await checkOneItem("connect:test", run);
  expect(calls).toBe(2);
});
