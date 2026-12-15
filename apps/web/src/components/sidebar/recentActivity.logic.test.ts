import { ORLA_THREAD_ID, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { makeThreadFixture } from "../../test-fixtures";
import { canFollowUp, groupRecentThreads, recentFollowUpCount } from "./recentActivity.logic";

const time = (value: string) => Date.parse(value);
function chat(id: string, sectionId: string, createdAt: string) {
  return makeThreadFixture({ id: ThreadId.make(id), sectionId, createdAt });
}
const ids = (groups: ReturnType<typeof groupRecentThreads>) =>
  groups.map(({ sectionId, threads }) => [sectionId, threads.map((thread) => thread.id)]);

describe("Recent chats", () => {
  it("uses Central calendar days across a daylight-saving change and ranks actual touches", () => {
    const now = time("2026-03-09T05:30:00Z"); // Monday, 12:30 AM CT.
    const yesterday = chat("yesterday", "A", "2026-03-09T04:59:59Z");
    const today = chat("today", "A", "2026-03-09T05:01:00Z");
    const touched = {
      ...chat("opened", "B", "2026-02-01T18:00:00Z"),
      latestUserAuthoredMessageAt: "2026-03-09T05:02:00Z",
      lastVisitedAt: "2026-03-09T05:03:00Z",
      opens: { openedAt: time("2026-03-09T05:04:00Z"), score: 1, picks: [] },
    };
    const saturday = chat("saturday", "C", "2026-03-08T05:59:59Z");
    const friday = chat("friday", "C", "2026-03-07T05:59:59Z");
    const thursday = chat("thursday", "C", "2026-03-06T05:59:59Z");
    const threads = [yesterday, friday, today, saturday, thursday, touched];
    expect(ids(groupRecentThreads(threads, "today_yesterday", false, now))).toEqual([
      ["B", ["opened"]],
      ["A", ["today", "yesterday"]],
    ]);
    expect(ids(groupRecentThreads(threads, "last_3_days", false, now))).toEqual([
      ["B", ["opened"]],
      ["A", ["today", "yesterday"]],
      ["C", ["saturday", "friday"]],
    ]);
  });

  it("dates active Orla client launches by creation, pin or visit without reviving background work", () => {
    const today = "2026-12-15T20:00:00Z";
    const old = "2026-11-01T18:00:00Z";
    const orla = ThreadId.make(ORLA_THREAD_ID);
    const launch = (name: string, createdAt = old) => {
      const thread = makeThreadFixture({
        id: ThreadId.make(`mcp:launch:${name}`),
        sectionId: "ht-ita",
        createdAt,
        lineage: { parentThreadId: orla, rootThreadId: orla, relationshipToParent: "child" },
      });
      return {
        ...thread,
        source: { ...thread.source, createdBy: "agent" as const, creationSource: "mcp" as const },
      };
    };
    const fresh = launch("fresh", today);
    const pinned = { ...launch("pinned"), pinnedAt: "2026-12-15T19:00:00Z" };
    const visited = { ...launch("visited"), lastVisitedAt: "2026-12-15T18:00:00Z" };
    const messaged = { ...launch("messaged"), latestUserAuthoredMessageAt: "2026-12-15T17:00:00Z" };
    const opened = {
      ...launch("opened"),
      opens: { openedAt: time("2026-12-15T16:00:00Z"), score: 1, picks: [] },
    };
    const sideChat = { ...visited, lineage: { ...visited.lineage, sideChat: true } };
    const threads = [
      visited,
      pinned,
      fresh,
      messaged,
      opened,
      launch("older"),
      sideChat,
      { ...fresh, sectionId: null },
      { ...fresh, settledOverride: "settled" as const },
      {
        ...fresh,
        lineage: { ...fresh.lineage, parentThreadId: ThreadId.make("neon") },
        sectionId: null,
      },
      {
        ...pinned,
        lineage: { ...pinned.lineage, parentThreadId: null, relationshipToParent: null },
      },
    ];
    expect(ids(groupRecentThreads(threads, "today_yesterday", true, time(today)))).toEqual([
      ["ht-ita", [fresh.id, pinned.id, visited.id, messaged.id, opened.id]],
    ]);
    expect(ids(groupRecentThreads(threads, "all_unsettled", false, time(today)))).toEqual([
      ["ht-ita", [fresh.id, pinned.id, visited.id, messaged.id, opened.id, "mcp:launch:older"]],
    ]);
    expect(canFollowUp(fresh)).toBe(true);
    expect(canFollowUp(sideChat)).toBe(false);
    expect(recentFollowUpCount([{ ...visited, followUpAt: today }])).toBe(1);
  });

  it("pins old follow-ups and excludes delegated or automated activity", () => {
    const now = time("2026-12-09T19:00:00Z");
    const yesterday = "2026-12-08T17:00:00Z";
    const done = { ...chat("done", "A", yesterday), settledAt: yesterday };
    const archived = { ...chat("archived", "A", yesterday), archivedAt: yesterday };
    const active = chat("active", "A", yesterday);
    const mark = { ...chat("mark", "B", "2026-10-01T20:00:00Z"), followUpAt: yesterday };
    const helper = {
      ...chat("helper", "B", yesterday),
      lineage: {
        parentThreadId: active.id,
        rootThreadId: active.id,
        relationshipToParent: "subagent" as const,
      },
    };
    const fixture = chat("system", "A", yesterday);
    const automated = { ...fixture, source: { ...fixture.source, createdBy: "system" as const } };
    const older = chat("older", "A", "2026-11-25T19:00:00Z");
    const deleted = { ...chat("deleted", "A", yesterday), deletedAt: yesterday };
    const threads = [older, active, done, archived, mark, helper, automated, deleted];
    expect(recentFollowUpCount(threads)).toBe(1);
    expect(ids(groupRecentThreads(threads, "today_yesterday", false, now))).toEqual([
      ["B", ["mark"]],
      ["A", ["active"]],
    ]);
    expect(ids(groupRecentThreads(threads, "last_3_days", true, now))).toEqual([
      ["A", ["active", "done", "archived"]],
    ]);
    expect(ids(groupRecentThreads(threads, "all_unsettled", true, now))).toEqual([
      ["A", ["active", "older"]],
      ["B", ["mark"]],
    ]);
    expect(ids(groupRecentThreads(threads, "followup", true, now))).toEqual([["B", ["mark"]]]);
  });
});
