import { describe, expect, it } from "@effect/vitest";
import { reviewSnapshot } from "./TodayReview.ts";

const now = Date.parse("2026-12-06T16:00:00.000Z");
const before = "2026-12-06T04:59:59.000Z";
const after = "2026-12-06T05:00:00.000Z";
const later = "2026-12-06T15:00:00.000Z";

const card = (id: string, client = "New Hope") => ({
  id,
  client,
  title: id,
  version: "review-version",
  choices: [{ k: "accept", l: "Accept" }],
});
const answer = (id: string, saved: string, choice: string, at = saved) => ({
  card: id,
  client: "New Hope",
  choice,
  saved,
  at,
});

describe("Today review progress", () => {
  it("counts distinct answers to the Eastern baseline and preserves completion time across revisions", () => {
    const firstSaved = answer("revised", after, "accept", before);
    const newRevision = answer("revised", later, "mine");
    const priorDay = answer("yesterday", before, "accept");
    const priorDayRevision = answer("yesterday", later, "mine");
    const disappeared = answer("retired", later, "accept");
    const snapshot = reviewSnapshot(
      {
        cards: [card("yesterday"), card("revised"), card("waiting")],
        decide: [card("waiting")],
        originals: [card("acme", "Acme")],
      },
      {
        cards: { revised: newRevision, yesterday: priorDayRevision, retired: disappeared },
        history: [firstSaved, priorDay, disappeared, priorDayRevision, newRevision],
      },
      now,
    );
    expect(snapshot.reviewProgress).toEqual([
      { client: "Acme", start: 1, answered: 0 },
      { client: "New Hope", start: 3, answered: 2 },
    ]);
    expect(snapshot.reviewCompletions).toEqual([
      { id: "revised", client: "New Hope", at: before },
      { id: "retired", client: "New Hope", at: later },
    ]);
    expect(snapshot.entries.map((entry) => entry.id)).toEqual(["review:waiting", "review:acme"]);
  });

  it("reopens a withdrawn answer and records the next genuine answer once", () => {
    const valid = answer("reopened", after, "accept");
    const withdrawn = answer("reopened", "2026-12-06T10:00:00.000Z", "");
    const reanswered = answer("reopened", later, "mine");
    const yesterday = answer("old", before, "accept");
    const oldWithdrawn = answer("old", after, "withdrawn");
    const cards = { cards: [card("reopened"), card("old")], decide: [], originals: [] };
    const snapshot = reviewSnapshot(
      cards,
      { cards: { reopened: withdrawn, old: oldWithdrawn }, history: [valid, yesterday] },
      now,
    );
    expect(snapshot.reviewProgress).toEqual([{ client: "New Hope", start: 1, answered: 0 }]);
    expect(snapshot.reviewCompletions).toEqual([]);
    expect(snapshot.entries.map((entry) => entry.id)).toEqual(["review:reopened", "review:old"]);

    const next = reviewSnapshot(
      cards,
      {
        cards: { reopened: reanswered, old: oldWithdrawn },
        history: [valid, withdrawn, yesterday, oldWithdrawn],
      },
      now,
    );
    expect(next.reviewProgress).toEqual([{ client: "New Hope", start: 1, answered: 1 }]);
    expect(next.reviewCompletions).toEqual([{ id: "reopened", client: "New Hope", at: later }]);
  });
});
