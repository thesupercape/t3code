import { expect, it } from "@effect/vitest";
import {
  normalizeQuestionForConflict,
  resolveStaleTriageConflict,
  triageChangeKey,
  type StaleTriageEntrySnapshot,
} from "./TodayTriageConflict.ts";

function entry(overrides: Partial<StaleTriageEntrySnapshot> = {}): StaleTriageEntrySnapshot {
  return {
    id: "connect:item-1",
    area: "needs",
    title: "Approve $660 Royak short-payment reply",
    nextAt: "2026-12-19",
    triage: {
      actionKey: "fresh-action-key.rev.reply",
      answerKey: "fresh-action-key.rev.reply",
      question: "Should we pay the full $660 on Royak?",
      owner: "Christine",
      actingOwner: "Millie",
    },
    ...overrides,
  };
}

it("retries quietly when an agent edited the item without changing the question", () => {
  const res = resolveStaleTriageConflict({
    action: "answer",
    expectedQuestion: "Should we pay the full $660 on Royak?",
    freshEntry: entry(),
  });
  expect(res).toEqual({
    resolution: "retry",
    freshKey: "fresh-action-key.rev.reply",
    freshOwner: "Millie",
  });

  // Minor formatting or QBO->QuickBooks normalization still counts as the same question.
  expect(normalizeQuestionForConflict("Reconnect QBO for Buckeye?")).toBe(
    normalizeQuestionForConflict("Reconnect QuickBooks for Buckeye"),
  );
});

it("returns question_changed in place when an agent rewrote the question itself", () => {
  const res = resolveStaleTriageConflict({
    action: "answer",
    expectedQuestion: "Should we pay the full $660 on Royak?",
    expectedDue: "2026-12-15",
    freshEntry: entry({
      triage: {
        actionKey: "fresh-action-key.rev2.reply",
        answerKey: "fresh-action-key.rev2.reply",
        question: "Should we pay $440 now and hold $220 on Royak?",
        owner: "Christine",
        actingOwner: "Millie",
      },
    }),
  });
  expect(res.resolution).toBe("question_changed");
  if (res.resolution === "question_changed") {
    expect(res.previousQuestion).toBe("Should we pay the full $660 on Royak?");
    expect(res.currentQuestion).toBe("Should we pay $440 now and hold $220 on Royak?");
    expect(res.freshKey).toBe("fresh-action-key.rev2.reply");
    expect(res.changedSummary.toLowerCase()).not.toContain("connect");
  }
});

it("never tells Christine to check Connect when an item is already handled or gone", () => {
  const doneRes = resolveStaleTriageConflict({
    action: "answer",
    expectedQuestion: "Should we pay the full $660 on Royak?",
    freshEntry: entry({
      area: "done",
      triage: { outcome: "proved_done" },
    }),
  });
  expect(doneRes.resolution).toBe("already_handled");
  if (doneRes.resolution === "already_handled") {
    expect(doneRes.message.toLowerCase()).not.toContain("connect");
  }

  const missingRes = resolveStaleTriageConflict({
    action: "answer",
    expectedQuestion: "Should we pay the full $660 on Royak?",
    freshEntry: undefined,
  });
  expect(missingRes.resolution).toBe("unavailable");
  if (missingRes.resolution === "unavailable") {
    expect(missingRes.message.toLowerCase()).not.toContain("connect");
  }

  // Already-nudged item returns already_handled instead of creating a duplicate follow-up handoff.
  const nudgedRes = resolveStaleTriageConflict({
    action: "nudge",
    expectedQuestion: "Should we pay the full $660 on Royak?",
    freshEntry: entry({
      triage: {
        actionKey: "fresh-action-key.rev3.reply",
        answerKey: "fresh-action-key.rev3.reply",
        question: "Should we pay the full $660 on Royak?",
        owner: "Christine",
        actingOwner: "Tricia",
        nudgedOwner: "Tricia",
      },
    }),
  });
  expect(nudgedRes.resolution).toBe("already_handled");
});

it("does not turn a snooze or a read-only review into answer authority on retry", () => {
  const held = entry({
    triage: { ...entry().triage, eligible: false, snoozedUntil: "2027-03-15" },
  });
  expect(triageChangeKey("unsnooze", held)).toBe(held.triage?.actionKey);
  for (const freshEntry of [held, entry({ triage: { ...entry().triage, readOnly: true } })]) {
    for (const action of ["answer", "ask", "defer"]) {
      expect(resolveStaleTriageConflict({ action, freshEntry }).resolution).toBe("unavailable");
    }
  }
});
