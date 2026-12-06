import { describe, expect, it } from "vite-plus/test";
import { easternDay, plainResult, queuedWork } from "./TodayT3.ts";

describe("Today run status", () => {
  const requestedAt = "2026-12-05T19:00:00.000Z";
  const queued = { requestedAt, held: null, paused: null, busy: 0 } as const;

  it("calls a queued request stuck at fifteen minutes", () => {
    const start = Date.parse(requestedAt);
    expect(queuedWork(queued, start + 15 * 60_000 - 1).status).toBe("Waiting to start");
    expect(queuedWork(queued, start + 15 * 60_000).status).toBe("Stuck");
  });

  it("distinguishes a paused chat, a held run and an active earlier request", () => {
    const now = Date.parse("2026-12-07T13:00:00.000Z");
    expect(queuedWork({ ...queued, paused: 1, held: 1 }, now)).toMatchObject({
      status: "Stuck",
      detail: "This chat is paused.",
    });
    expect(queuedWork({ ...queued, held: 1 }, now).nextAction).toBe("Otis checks what held it.");
    expect(queuedWork({ ...queued, busy: 1 }, now).detail).toContain("earlier request");
  });

  it("uses the Eastern calendar day at the UTC date boundary", () => {
    expect(easternDay(Date.parse("2026-12-06T04:30:00Z"))).toBe("2026-12-05");
    expect(easternDay(Date.parse("2026-12-06T05:00:00Z"))).toBe("2026-12-06");
  });

  it("keeps a sentence from the result and handles missing written evidence", () => {
    expect(plainResult("**Filed the December statement in Connect.**\n\nFurther detail.")).toBe(
      "Filed the December statement in Connect",
    );
    expect(plainResult(null)).toBe("The chat contains no written result");
  });
});
