import { expect, it } from "@effect/vitest";
import { TodaySnapshot } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { readConnectTriage } from "./TodayConnect.ts";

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
    title: "Check this item in Connect",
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

it("limits handoffs to complete plain answers on the matching Connect owner and item", async () => {
  const snapshot = await readConnectTriage(async () =>
    JSON.stringify({ loops: [base], decisions: [], resolved: [] }),
  );
  const answer = {
    revision: snapshot.entries[0]!.triage!.revision,
    savedAt: "2026-12-16T19:05:00Z",
    threadId: "pay",
    projectId: "work",
    sectionId: "books",
    item: snapshot.entries[0]!.id,
    title: "",
    think: "Two hours were missed.",
    fix: "Use Friday’s time sheet.",
    changed: "Added two hours.",
    unchecked: "Verify the next pay stub.",
  };
  const result = await readConnectTriage(async () =>
    JSON.stringify({
      loops: [base],
      decisions: [],
      resolved: [],
      answers: [
        answer,
        { ...answer, threadId: "other" },
        { ...answer, savedAt: "2026-12-15T12:00:00Z" },
        { ...answer, item: "unknown" },
        { ...answer, revision: "previous" },
        { ...answer, unchecked: "" },
        { ...answer, think: "Open /Users/test/private.md" },
        { ...answer, changed: "See 1ab23ef" },
        { ...answer, fix: "`code`" },
        null,
      ],
    }),
  );
  expect(decodeSnapshot(result).triageAnswers).toEqual([answer]);
});
