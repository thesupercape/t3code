export interface StaleTriageEntrySnapshot {
  readonly id: string;
  readonly area: "needs" | "working" | "done";
  readonly title: string;
  readonly nextAt: string | null;
  readonly triage?:
    | {
        readonly outcome?: "proved_done" | "not_needed" | "answered" | undefined;
        readonly eligible?: boolean | undefined;
        readonly readOnly?: boolean | undefined;
        readonly snoozedUntil?: string | undefined;
        readonly actionKey?: string | undefined;
        readonly answerKey?: string | undefined;
        readonly question?: string | undefined;
        readonly owner?: string | undefined;
        readonly actingOwner?: string | undefined;
        readonly nudgedOwner?: string | undefined;
      }
    | undefined;
}

export type TriageConflictResolution =
  | {
      readonly resolution: "retry";
      readonly freshKey: string;
      readonly freshOwner: string;
    }
  | {
      readonly resolution: "question_changed";
      readonly freshKey: string;
      readonly previousQuestion: string;
      readonly currentQuestion: string;
      readonly changedSummary: string;
    }
  | {
      readonly resolution: "already_handled";
      readonly message: string;
    }
  | {
      readonly resolution: "unavailable";
      readonly message: string;
    };

export function normalizeQuestionForConflict(raw: string): string {
  return raw
    .normalize("NFKC")
    .replace(/\bQBO\b/g, "QuickBooks")
    .replace(/\bConnect cards\b/gi, "open items")
    .replace(/\bConnect card\b/gi, "open item")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[?!.]+$/g, "")
    .toLowerCase();
}

// Re-check the same authority on a stale retry. A key for returning a held
// item to the queue must never substitute for an answer key.
export function triageChangeKey(action: string, entry: StaleTriageEntrySnapshot) {
  const triage = entry.triage;
  if (!triage || triage.readOnly || triage.outcome || entry.area === "done") return undefined;
  if (action === "unsnooze") {
    return triage.snoozedUntil && triage.owner === "Christine" ? triage.actionKey : undefined;
  }
  if (action === "answer" || action === "ask" || action === "defer") {
    return triage.eligible === false || triage.snoozedUntil ? undefined : triage.answerKey;
  }
  return triage.actionKey;
}

export function resolveStaleTriageConflict(input: {
  readonly action: string;
  readonly expectedQuestion?: string | undefined;
  readonly expectedDue?: string | undefined;
  readonly expectedOwner?: string | undefined;
  readonly freshEntry: StaleTriageEntrySnapshot | undefined;
}): TriageConflictResolution {
  const { action, expectedQuestion, expectedDue, expectedOwner, freshEntry } = input;
  if (!freshEntry) {
    return {
      resolution: "unavailable",
      message: "This item changed while you were looking. Your list has been refreshed.",
    };
  }
  if (freshEntry.area === "done" || freshEntry.triage?.outcome) {
    return {
      resolution: "already_handled",
      message: "Already updated by an agent. Your list has been refreshed.",
    };
  }
  if (action === "nudge" && freshEntry.triage?.nudgedOwner) {
    return {
      resolution: "already_handled",
      message: `Already nudged ${freshEntry.triage.nudgedOwner} to draft the follow-up. Your list has been refreshed.`,
    };
  }
  const freshKey = triageChangeKey(action, freshEntry);
  if (!freshKey) {
    return {
      resolution: "unavailable",
      message: "This item is no longer waiting for that action. Your list has been refreshed.",
    };
  }

  const currentQuestion = (freshEntry.triage?.question || freshEntry.title || "").trim();
  const previousQuestion = (expectedQuestion ?? "").trim();

  // Only block quiet retry if Christine was answering/acting on a question AND the question itself changed.
  if (
    previousQuestion &&
    currentQuestion &&
    normalizeQuestionForConflict(previousQuestion) !== normalizeQuestionForConflict(currentQuestion)
  ) {
    const extras: string[] = [];
    const currentDue = freshEntry.nextAt?.slice(0, 10) ?? "";
    const prevDue = expectedDue?.slice(0, 10) ?? "";
    if (prevDue && currentDue && prevDue !== currentDue) {
      extras.push(`due date updated to ${currentDue}`);
    }
    const currentOwner = (freshEntry.triage?.actingOwner || freshEntry.triage?.owner || "").trim();
    if (expectedOwner && currentOwner && expectedOwner !== currentOwner) {
      extras.push(`owner is now ${currentOwner}`);
    }
    const changedSummary = extras.length
      ? `The question changed (${extras.join(", ")}). Please confirm your answer below.`
      : "The question changed while you were looking. Please confirm your answer below.";
    return {
      resolution: "question_changed",
      freshKey,
      previousQuestion,
      currentQuestion,
      changedSummary,
    };
  }

  return {
    resolution: "retry",
    freshKey,
    freshOwner: (freshEntry.triage?.actingOwner || "").trim(),
  };
}
