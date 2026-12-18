import { expect, it } from "vite-plus/test";
import {
  buildClientTopicGroups,
  formatCaughtUpSummary,
  resolvePhoneDeckState,
  resolveTriageShortcut,
  type TopicCandidateItem,
} from "./triageFlow.logic";

it("resolves keyboard flow shortcuts while ignoring text inputs and modifier chords", () => {
  expect(resolveTriageShortcut({ key: "ArrowDown" })).toBe("next");
  expect(resolveTriageShortcut({ key: "ArrowUp" })).toBe("prev");
  expect(resolveTriageShortcut({ key: "y" })).toBe("yes");
  expect(resolveTriageShortcut({ key: "Y" })).toBe("yes");
  expect(resolveTriageShortcut({ key: "n" })).toBe("no");
  expect(resolveTriageShortcut({ key: "s" })).toBe("snooze");
  expect(resolveTriageShortcut({ key: "a" })).toBe("ask");
  expect(resolveTriageShortcut({ key: "Enter" })).toBe("background");
  expect(resolveTriageShortcut({ key: "/" })).toBe("search");
  expect(resolveTriageShortcut({ key: "Escape" })).toBe("escape");

  // Typing inside textarea/input must not trigger Y/N/S/A/arrows, but Escape still works.
  expect(resolveTriageShortcut({ key: "y", targetTagName: "TEXTAREA" })).toBeNull();
  expect(resolveTriageShortcut({ key: "/", targetTagName: "INPUT" })).toBeNull();
  expect(resolveTriageShortcut({ key: "Escape", targetTagName: "INPUT" })).toBe("escape");

  // Enter on an explicit button should click the button, not intercept as Background.
  expect(resolveTriageShortcut({ key: "Enter", targetIsInteractiveControl: true })).toBeNull();

  // Cmd+Z / Ctrl+A must never be hijacked.
  expect(resolveTriageShortcut({ key: "a", metaKey: true })).toBeNull();
  expect(resolveTriageShortcut({ key: "s", ctrlKey: true })).toBeNull();
});

it("formats a caught-up summary with next upcoming deadline and snoozed return time", () => {
  const now = Date.parse("2026-12-17T03:00:00Z"); // Dec 16, 9 PM CT
  const summary = formatCaughtUpSummary(
    [
      {
        id: "1",
        clientName: "Buckeye Lawn Care",
        label: "Reconnect Buckeye QuickBooks for Nov sales tax",
        dueIso: "2026-12-23",
        kind: "upcoming",
      },
      {
        id: "2",
        clientName: "IT Ally",
        label: "Snoozed item A",
        snoozedUntil: "2026-12-18T14:00:00Z", // Fri Dec 18, 8 AM CT
        kind: "snoozed",
      },
      {
        id: "3",
        clientName: "Zontec",
        label: "Snoozed item B",
        snoozedUntil: "2026-12-18T14:00:00Z",
        kind: "snoozed",
      },
    ],
    now,
  );
  expect(summary.headline).toBe("You're caught up.");
  expect(summary.nextLine).toContain("Wed Dec 23");
  expect(summary.nextLine).toContain("Buckeye");
  expect(summary.snoozedLine).toBe("2 snoozed items come back Fri 8 AM.");
});

it("groups related open items under one topic line across lanes without hardcoded vendor names", () => {
  const items: TopicCandidateItem[] = [
    {
      id: "bw-1",
      actionTitle: "Give BluWave payment date for $555 invoice",
      title: "What payment date can we give BluWave by Dec 22 for invoice INVTBS13288 ($555)?",
      lane: "needs",
    },
    {
      id: "bw-2",
      actionTitle: "BluWave — match E5201 and E8862 to invoices before sending",
      title: "BluWave — match E5201 and E8862 to invoices before sending",
      lane: "waiting",
    },
    {
      id: "bw-3",
      actionTitle: "BluWave — verify three referral matches before replying about credit",
      title: "BluWave — verify three referral matches before replying about credit",
      lane: "waiting",
    },
    {
      id: "et-1",
      actionTitle: "E T Friedman — invoice 1538 payment timing",
      title: "E T Friedman — invoice 1538 payment timing",
      lane: "waiting",
    },
    {
      id: "et-2",
      actionTitle: "E T Friedman — invoice 1541 payment timing",
      title: "E T Friedman — invoice 1541 payment timing",
      lane: "waiting",
    },
    {
      id: "mobo-1",
      actionTitle: "Approve sending MoboTrex $34,772.76 follow-up draft",
      title: "May we send the MoboTrex draft about $34,772.76?",
      lane: "needs",
    },
    {
      id: "mobo-2",
      actionTitle: "MoboTrex — post-reply status of disputed invoice INV-2642",
      title: "MoboTrex — post-reply status of disputed invoice INV-2642",
      lane: "agents",
    },
    {
      id: "solo-1",
      actionTitle: "Verify Pinnacle $29,870 Bill Pay status in QuickBooks",
      title: "Verify Pinnacle $29,870 Bill Pay status in QuickBooks",
      lane: "agents",
    },
    {
      id: "alveo-1",
      actionTitle: "Confirm billing change for Alveo",
      title: "Confirm billing change for Alveo",
      question: "Should Casey send the Alveo update before Friday?",
      lane: "needs",
    },
    {
      id: "alveo-2",
      actionTitle: "Alveo — confirm December retainer invoice",
      title: "Alveo — confirm December retainer invoice",
      lane: "agents",
    },
    {
      id: "rp-1",
      actionTitle: "IT Ally Renew Partners — review invoice 155",
      title: "IT Ally Renew Partners — review invoice 155",
      lane: "needs",
    },
    {
      id: "rp-2",
      actionTitle: "Follow up on Renew Partners balance",
      title: "Follow up on Renew Partners balance",
      lane: "agents",
    },
    {
      id: "et-3",
      actionTitle: "Check IT E T Friedman payment posting",
      title: "Check IT E T Friedman payment posting",
      lane: "agents",
    },
    {
      id: "mercer-1",
      actionTitle: "Check IT E T Mercer deposit timing",
      title: "Check IT E T Mercer deposit timing",
      lane: "needs",
    },
    {
      id: "mercer-2",
      actionTitle: "Confirm IT E T Mercer statement match",
      title: "Confirm IT E T Mercer statement match",
      lane: "agents",
    },
  ];

  const groups = buildClientTopicGroups("IT Ally, LLC", items);
  const byLabel = new Map(groups.map((g) => [g.label, g]));

  expect(byLabel.get("BluWave")?.summaryLine).toBe("BluWave · 3 open, 1 needs you");
  expect([...(byLabel.get("BluWave")?.itemIds ?? [])].sort()).toEqual(["bw-1", "bw-2", "bw-3"]);
  expect(byLabel.get("E T Friedman")?.summaryLine).toBe("E T Friedman · 3 open, 2 waiting");
  expect(byLabel.get("MoboTrex")?.summaryLine).toBe("MoboTrex · 2 open, 1 needs you");
  expect(byLabel.get("Alveo")?.summaryLine).toBe("Alveo · 2 open, 1 needs you");
  expect(byLabel.has("Alveo Should Casey")).toBe(false);
  expect(byLabel.get("Renew Partners")?.summaryLine).toBe("Renew Partners · 2 open, 1 needs you");
  expect(byLabel.has("IT Ally Renew Partners")).toBe(false);
  expect(byLabel.get("E T Mercer")?.summaryLine).toBe("E T Mercer · 2 open, 1 needs you");
  expect(byLabel.has("Pinnacle")).toBe(false);
});

it("manages one-at-a-time phone deck navigation cleanly", () => {
  const queue = [{ id: "a" }, { id: "b" }, { id: "c" }];
  expect(resolvePhoneDeckState(queue, null)).toMatchObject({
    index: 0,
    total: 3,
    hasPrev: false,
    hasNext: true,
    nextId: "b",
  });
  expect(resolvePhoneDeckState(queue, "b")).toMatchObject({
    index: 1,
    hasPrev: true,
    hasNext: true,
    prevId: "a",
    nextId: "c",
  });
  // If current item was just answered and left the queue, fall back cleanly to first remaining item.
  expect(resolvePhoneDeckState([{ id: "b" }, { id: "c" }], "a")).toMatchObject({
    current: { id: "b" },
    index: 0,
    total: 2,
  });
});

it("keeps the phone selection by decision ID across a split panel, removal and Undo", () => {
  const queue = ["urgent", "draft", "fast", "returned", "ordinary"].map((id) => ({ id }));
  const removed = queue.filter((p) => p.id !== "draft");
  expect(resolvePhoneDeckState(removed, "draft").current?.id).toBe("urgent");
  expect(resolvePhoneDeckState(removed, "fast").prevId).toBe("urgent");
  expect(resolvePhoneDeckState(queue, "fast")).toMatchObject({
    index: 2,
    prevId: "draft",
    nextId: "returned",
  });
});
