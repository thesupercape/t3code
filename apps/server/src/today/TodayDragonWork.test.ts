import { describe, expect, it } from "@effect/vitest";
import { dragonAnswerReceipts, dragonFinishedReceipts } from "./TodayDragonWork.ts";

describe("Today dragon Desk work", () => {
  const first = "2026-12-01T23:59:00.000Z";
  const revised = "2026-12-02T12:00:00.000Z";
  const done = "2026-12-03T10:00:00.000Z";
  const now = Date.parse("2026-12-03T12:00:00.000Z");
  const dragon = { card: "dragon", choice: "yes", saved: first };
  const connect = { card: "connect", choice: "mine", saved: revised };

  it("credits a Dragon Review or Connect card on its first saved answer", () => {
    const current = { ...dragon, saved: revised, choice: "mine" };
    expect(
      dragonAnswerReceipts(
        {
          cards: { dragon: current, connect },
          history: [
            current,
            { card: "withdrawal", choice: "withdrawn", saved: first },
            { card: "remaining", saved: first },
            { card: "future", choice: "yes", saved: "2026-12-04T09:00:00Z" },
            dragon,
            connect,
          ],
        },
        now,
      ),
    ).toEqual([
      ["desk-answer:dragon", first],
      ["desk-answer:connect", revised],
    ]);
  });

  it("credits only completed acted work and checked daily items at their recorded times", () => {
    const acted = { who: "Otis", what: "Verified the completion." };
    const receipts = dragonFinishedReceipts(
      [
        { ...dragon, acted, receipt: { disposition: "already done" } },
        { ...dragon, saved: revised, acted },
        { ...connect, acted, receipt: { disposition: 'ready for her "go"' } },
        { ...connect, card: "blocked", acted, receipt: { disposition: "blocked" } },
        { ...connect, card: "needs-client", acted, receipt: { disposition: "needs the client" } },
        { ...connect, card: "leave", acted, receipt: { disposition: "leave the books alone" } },
        { ...connect, card: "unacted" },
        { ...connect, card: "nominal", acted: { who: "Otis", what: "" } },
        { ...connect, card: "other", acted },
      ],
      {
        ["dragon@" + first]: "2026-12-03T11:00:00.000Z",
        ["dragon@" + revised]: done,
        ["other@" + revised]: done,
      },
      {
        queue: [{ k: "waiting" }],
        checked: {
          "Personal detail": { at: revised },
          "Future item": { at: "2026-12-04T10:00:00.000Z" },
        },
      },
      now,
    );
    expect(receipts).toEqual([
      ["desk-acted:dragon", done],
      ["desk-acted:other", done],
      [expect.stringMatching(/^desk-daily:[0-9a-f]{64}$/), revised],
    ]);
  });

  it("reports unavailable if an acted receipt has no matching timestamp", () => {
    expect(() =>
      dragonFinishedReceipts(
        [{ ...dragon, acted: { who: "Otis", what: "Verified the completion." } }],
        { ["dragon@" + revised]: done },
        { checked: {} },
        now,
      ),
    ).toThrow("Desk work unavailable");
  });
});
