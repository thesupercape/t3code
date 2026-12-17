/* oxlint-disable effecttsgo/node-builtin-import -- Isolated temp directories for sightings persistence tests. */
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { expect, it } from "@effect/vitest";
import {
  describeFingerprintDiff,
  extractMeaningfulFingerprint,
  markTriageItemActed,
  recordTriageVisit,
  syncTriageSightings,
  type SightingEntryInput,
} from "./TodayTriageSightings.ts";

function makeEntry(overrides: Partial<SightingEntryInput> = {}): SightingEntryInput {
  return {
    id: "connect:alpha",
    area: "needs",
    title: "Approve Pinnacle $29,870 payroll invoice?",
    detail: "Ready for approval",
    status: "ready for signoff",
    nextAt: "2026-12-15",
    triage: {
      owner: "Christine",
      actingOwner: "Millie",
      question: "Approve Pinnacle's $29,870 November payroll invoice?",
    },
    ...overrides,
  };
}

it("seeds baseline without false New/Changed tags and ignores non-meaningful cleanup churn", async () => {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-sightings-"));
  const baseTime = Date.parse("2026-12-16T23:00:00Z"); // 5:00 PM CT Dec 16
  const initial = makeEntry();

  const first = await syncTriageSightings(dir, [initial], baseTime);
  expect(first.items["connect:alpha"]?.isNew).toBe(false);
  expect(first.items["connect:alpha"]?.changedSummary).toBe("");
  expect(first.digest.summaryLine).toBe("");

  // Non-meaningful cleanup (whitespace, QBO -> QuickBooks, detail tweak) must NOT trigger Changed.
  const cleaned = makeEntry({
    detail: "Updated cleanup summary text with no amount change",
    triage: {
      owner: "Christine",
      actingOwner: "Millie",
      question: "Approve  Pinnacle's $29,870 November payroll invoice?",
    },
  });
  const second = await syncTriageSightings(dir, [cleaned], baseTime + 60_000);
  expect(second.items["connect:alpha"]?.isNew).toBe(false);
  expect(second.items["connect:alpha"]?.changedSummary).toBe("");
  expect(second.digest.summaryLine).toBe("");
});

it("detects new items, meaningful diffs (due, amount, owner, question, answer), and morning summary", async () => {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-sightings-diff-"));
  const evening = Date.parse("2026-12-16T23:00:00Z"); // 5:00 PM CT Dec 16
  const morning = Date.parse("2026-12-17T14:00:00Z"); // 8:00 AM CT Dec 17

  const a = makeEntry({ id: "connect:a", nextAt: "2026-12-15" });
  const b = makeEntry({
    id: "connect:b",
    area: "working",
    title: "Reconcile checking",
    nextAt: null,
    triage: { owner: "Millie", actingOwner: "Millie" },
  });
  const c = makeEntry({
    id: "connect:c",
    area: "working",
    title: "Waiting on BluWave",
    status: "watching",
    nextAt: null,
    triage: { owner: "Client contact", actingOwner: "Millie" },
  });
  await syncTriageSightings(dir, [a, b, c], evening);

  // Overnight changes: due date shifted, agent finished b, client replied on c, d is new.
  const aChanged = makeEntry({ id: "connect:a", nextAt: "2026-12-19" });
  const bDone = makeEntry({
    id: "connect:b",
    area: "done",
    title: "Reconcile checking",
    nextAt: null,
    triage: { owner: "Millie", actingOwner: "Millie", outcome: "proved_done" },
  });
  const cReplied = makeEntry({
    id: "connect:c",
    area: "needs",
    title: "Waiting on BluWave",
    status: "Client replied",
    nextAt: null,
    triage: { owner: "Client contact", actingOwner: "Millie" },
  });
  const dNew = makeEntry({
    id: "connect:d",
    title: "Approve $660 Royak payment?",
    nextAt: "2026-12-18",
    triage: {
      owner: "Christine",
      actingOwner: "Millie",
      question: "Should we pay the full $660 on Royak?",
    },
  });

  const morningSnap = await syncTriageSightings(dir, [aChanged, bDone, cReplied, dNew], morning);
  expect(morningSnap.items["connect:a"]?.isNew).toBe(false);
  expect(morningSnap.items["connect:a"]?.changedSummary).toBe("due Dec 15 → Dec 19");
  expect(morningSnap.items["connect:d"]?.isNew).toBe(true);
  expect(morningSnap.items["connect:d"]?.firstSeenAt).toBeNull();
  expect(morningSnap.digest.newCount).toBe(1);
  expect(morningSnap.digest.changedCount).toBe(1);
  expect(morningSnap.digest.answeredByAgents).toBe(1);
  expect(morningSnap.digest.clientReplied).toBe(1);
  expect(morningSnap.digest.summaryLine).toBe(
    "Since 5 PM yesterday: 1 new, 1 changed, 1 answered by an agent, 1 client replied.",
  );

  // Recording her morning visit keeps New/Changed visible during the same session.
  await recordTriageVisit(dir, ["connect:a", "connect:d", "connect:c"], morning + 5_000);
  const duringVisit = await syncTriageSightings(
    dir,
    [aChanged, bDone, cReplied, dNew],
    morning + 60_000,
  );
  expect(duringVisit.items["connect:d"]?.isNew).toBe(true);
  expect(duringVisit.items["connect:d"]?.firstSeenAt).toBe(morning + 5_000);
  expect(duringVisit.items["connect:a"]?.changedSummary).toBe("due Dec 15 → Dec 19");

  // Acting directly on item a clears its Changed tag immediately.
  await markTriageItemActed(dir, "connect:a", morning + 90_000);
  const afterAct = await syncTriageSightings(
    dir,
    [aChanged, bDone, cReplied, dNew],
    morning + 120_000,
  );
  expect(afterAct.items["connect:a"]?.changedSummary).toBe("");

  // Returning 45 minutes later rolls the prior session forward so d is no longer New.
  const afternoon = morning + 45 * 60_000;
  const later = await syncTriageSightings(dir, [aChanged, bDone, cReplied, dNew], afternoon);
  expect(later.items["connect:d"]?.isNew).toBe(false);
  expect(later.digest.summaryLine).toBe("");
});

it("avoids mistaking penalty amounts for decision amounts in fingerprint diff", () => {
  const before = extractMeaningfulFingerprint(
    makeEntry({
      title: "Send Double cancellation notice by Jan 8",
      triage: {
        owner: "Christine",
        actingOwner: "Orla",
        question:
          "Should we send Double the cancellation notice by Jan 8 to avoid another $200 minimum?",
      },
      nextAt: "2027-01-08",
    }),
  );
  expect(before.amount).toBe("");

  const after = extractMeaningfulFingerprint(
    makeEntry({
      title: "Approve $660 Royak invoice",
      triage: {
        owner: "Christine",
        actingOwner: "Millie",
        question: "Should we pay $660 on Royak?",
      },
      nextAt: "2026-12-19",
    }),
  );
  expect(describeFingerprintDiff(before, after)).toBe("due Jan 8 → Dec 19, amount $660");
});

it("preserves unseen background changes that happen after Christine leaves before session rollover", async () => {
  const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-sightings-"));
  const t0 = Date.parse("2026-12-16T22:50:00Z"); // 4:50 PM CT
  const itemA = makeEntry({
    id: "connect:unseen-change",
    title: "Confirm vendor invoice",
    nextAt: "2026-12-18",
  });
  await syncTriageSightings(dir, [itemA], t0);
  await recordTriageVisit(dir, ["connect:unseen-change"], t0 + 5_000);

  // 10 minutes later (after Christine walked away, before rollover), an agent updates the due date in the background.
  const itemAChanged = makeEntry({
    id: "connect:unseen-change",
    title: "Confirm vendor invoice",
    nextAt: "2026-12-22",
  });
  await syncTriageSightings(dir, [itemAChanged], t0 + 10 * 60_000);

  // Next morning (after 30-min rollover), the unseen change must STILL show up as Changed.
  const morning = Date.parse("2026-12-17T14:00:00Z");
  const nextMorning = await syncTriageSightings(dir, [itemAChanged], morning);
  expect(nextMorning.items["connect:unseen-change"]?.changedSummary).toBe("due Dec 18 → Dec 22");
  expect(nextMorning.digest.changedCount).toBe(1);
});
