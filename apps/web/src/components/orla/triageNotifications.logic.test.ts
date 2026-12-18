import { expect, it } from "vite-plus/test";
import {
  classifyTriageAlert,
  evaluateTriageNotifications,
  countActiveTriageNeeds,
  type TriageNotifiableEntry,
} from "./triageNotifications.logic";

const NOW = Date.parse("2026-12-17T03:00:00Z"); // 2026-12-16 9:00 PM Central

function makeEntry(overrides: Partial<TriageNotifiableEntry> = {}): TriageNotifiableEntry {
  return {
    id: "connect:sample",
    area: "needs",
    client: "IT Ally, LLC",
    title: "Approve $660 Royak short-payment reply",
    status: "ready for signoff",
    nextAt: null,
    triage: {
      owner: "Christine",
      actingOwner: "Millie",
      question: "Should we pay the full $660 on Royak?",
      priority: "normal",
      clientCode: "ITA",
    },
    ...overrides,
  };
}

it("notifies ONLY for urgent items, security items, and items due tomorrow or sooner", () => {
  const security = makeEntry({
    id: "connect:ramp",
    title: "Verify Dec 14 Ramp sign-in before CopperPoint ($3,750)",
    triage: {
      owner: "Christine",
      actingOwner: "Millie",
      question: "Was the Dec 14 Ramp sign-in from Eagan on a Mac at 1:46 PM Central yours?",
      workKind: "access_alert",
      priority: "urgent",
      clientCode: "ITA",
    },
  });
  const dueTomorrow = makeEntry({
    id: "connect:due-tmrw",
    client: "Buckeye Lawn Care & Design",
    title: "Approve Dec 17 payroll cutoff",
    nextAt: "2026-12-17",
    triage: {
      owner: "Christine",
      actingOwner: "Tricia",
      question: "Approve Dec 17 payroll cutoff?",
      priority: "normal",
      clientCode: "BLC",
    },
  });
  const dueNextWeek = makeEntry({
    id: "connect:due-later",
    client: "Buckeye Lawn Care & Design",
    title: "Reconnect QuickBooks for Nov sales tax",
    nextAt: "2026-12-23",
    triage: {
      owner: "Christine",
      actingOwner: "Tricia",
      question:
        "Can you renew Buckeye's QuickBooks connection for the Nov sales tax return due Dec 23?",
      priority: "normal",
      clientCode: "BLC",
    },
  });
  const routine = makeEntry({ id: "connect:routine" });
  const snoozed = makeEntry({
    id: "connect:snoozed",
    triage: {
      owner: "Christine",
      actingOwner: "Orla",
      question: "Snoozed item?",
      snoozedUntil: "2026-12-18T14:00:00Z",
      priority: "normal",
      clientCode: "RSQ",
    },
  });
  const overdueWaiting = makeEntry({
    id: "connect:imprimus",
    area: "working",
    title: "Imprimus — December 14 $36,000 installment",
    triage: {
      owner: "Client contact",
      actingOwner: "Millie",
      assignedElsewhere: true,
      remind: "2026-12-15",
      priority: "today",
      clientCode: "ITA",
    },
  });
  const futureWaiting = makeEntry({
    id: "connect:forthright",
    area: "working",
    title: "Forthright — December 1 $1,680 retainer",
    triage: {
      owner: "Client contact",
      actingOwner: "Millie",
      remind: "2026-12-17",
      priority: "normal",
      clientCode: "ITA",
    },
  });

  const plan = evaluateTriageNotifications(
    [security, dueTomorrow, dueNextWeek, routine, snoozed, overdueWaiting, futureWaiting],
    NOW,
  );

  // Needs you = security + dueTomorrow + dueNextWeek + routine + overdueWaiting (5).
  // Snoozed and futureWaiting do NOT count toward Needs-you badge.
  expect(plan.needsYouCount).toBe(5);

  // Notifications fire ONLY for security, dueTomorrow, and overdueWaiting (priority: today).
  expect(plan.alerts.map((a) => [a.id, a.kind])).toEqual([
    ["connect:ramp", "security"],
    ["connect:due-tmrw", "due_tomorrow"],
    ["connect:imprimus", "urgent"],
  ]);
  expect(classifyTriageAlert(dueNextWeek, NOW)).toBeNull();
  expect(classifyTriageAlert(routine, NOW)).toBeNull();
});

it("excludes SYS / internal items and completed items from badge count and notifications", () => {
  const sysItem = makeEntry({
    id: "connect:sys",
    title: "Mavis · Check com.otis.fix-review-tunnel",
    triage: {
      owner: "Christine",
      priority: "urgent",
      clientCode: "SYS",
    },
  });
  const doneItem = makeEntry({
    id: "connect:done",
    area: "done",
    triage: {
      owner: "Christine",
      priority: "urgent",
      outcome: "proved_done",
      clientCode: "ITA",
    },
  });
  const plan = evaluateTriageNotifications([sysItem, doneItem], NOW);
  expect(plan.needsYouCount).toBe(0);
  expect(plan.alerts).toEqual([]);
});

it("shares Today’s Needs-you filter and expires date-only snoozes at Central midnight", () => {
  const triage = makeEntry().triage!;
  for (const [day, midnight] of [
    ["2026-12-17", "2026-12-17T06:00:00Z"],
    ["2026-07-17", "2026-07-17T05:00:00Z"],
  ] as const) {
    const at = Date.parse(midnight);
    const rows = [
      makeEntry({ triage: { ...triage, snoozedUntil: day } }),
      makeEntry({ triage: { ...triage, snoozedUntil: new Date(at + 1).toISOString() } }),
      makeEntry({ triage: { ...triage, eligible: false } }),
      makeEntry({ triage: { ...triage, owner: "Millie" } }),
      makeEntry({ triage: { ...triage, blockedBy: "Vendor" } }),
    ];
    expect(countActiveTriageNeeds(rows, at - 1)).toBe(0);
    expect(countActiveTriageNeeds(rows, at)).toBe(1);
    expect(evaluateTriageNotifications(rows, at).needsYouCount).toBe(1);
  }
});
