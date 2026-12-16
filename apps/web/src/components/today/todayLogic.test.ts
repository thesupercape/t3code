import { describe, expect, it } from "vite-plus/test";
import type { TodayEntry } from "@t3tools/contracts";
import {
  chatHref,
  centralTime,
  formatFreshnessNote,
  groupBySidebar,
  needsCount,
  needsYou,
  orderReviewClients,
  readCachedTodaySnapshot,
  workingTimeline,
  writeCachedTodaySnapshot,
} from "./todayLogic";

const now = Date.parse("2026-12-06T15:00:00Z");

function entry(id: string, fields: Partial<TodayEntry> = {}): TodayEntry {
  return {
    id,
    area: "needs",
    machine: "Elora",
    projectId: null,
    sectionId: null,
    client: null,
    title: id,
    detail: null,
    status: null,
    lastAt: null,
    nextAt: null,
    nextAction: "",
    destination: "",
    chat: null,
    url: null,
    ...fields,
  };
}

describe("Today links and times", () => {
  const chat = {
    environmentId: "elora",
    threadId: "mcp:chat-1",
    messageId: "last:message/19",
    webOrigin: "https://example.invalid",
  };
  it("opens the same message on desktop and web", () => {
    expect(chatHref(chat, true, true)).toBe(
      "t3code://thread/mcp%3Achat-1?message=last%3Amessage%2F19",
    );
    expect(chatHref(chat, false, true)).toBe("/elora/mcp%3Achat-1?message=last%3Amessage%2F19");
    expect(chatHref(chat, false, false)).toBe(
      "https://example.invalid/elora/mcp%3Achat-1?message=last%3Amessage%2F19",
    );
  });

  it("shows today's and weekday run times in Central", () => {
    expect(centralTime("2026-12-06T21:00:00Z", now)).toBe("Today 3:00 PM");
    expect(centralTime("2026-12-07T05:59:00Z", now)).toBe("Today 11:59 PM");
    expect(centralTime("2026-12-08T12:00:00Z", now)).toBe("Tue 6:00 AM");
  });
});

describe("Needs you", () => {
  it("keeps chats separate and combines review cards into one row per client", () => {
    const review = { id: "card", version: "1", choices: [], facts: [] };
    const chatsAndReviews = needsYou(
      groupBySidebar(
        [
          entry("review-1", { client: "New Hope", review }),
          entry("review-2", { client: "New Hope", review }),
          entry("chat-1", { client: "New Hope", detail: "Which account should I use?" }),
          entry("review-3", { client: "Pillar", review }),
          entry("chat-2", { client: "Pillar" }),
        ],
        [],
        [],
        now,
      ),
    );
    expect(chatsAndReviews.chats.map(({ row }) => row.id)).toEqual(["chat-1", "chat-2"]);
    expect(chatsAndReviews.chats[0]?.row.detail).toBe("Which account should I use?");
    expect(chatsAndReviews.reviews.map(({ name, cards }) => [name, cards.length])).toEqual([
      ["New Hope", 2],
      ["Pillar", 1],
    ]);
    expect(needsCount(chatsAndReviews)).toBe("2 chats, 3 review answers in 2 clients");
  });

  it("uses plain counts when only chats, only reviews, or neither is waiting", () => {
    const chat = { row: entry("chat"), clientName: "New Hope" };
    const client = { id: "client", name: "New Hope", cards: [] };
    expect(needsCount({ chats: [chat], answers: 0, reviews: [] })).toBe("1 chat");
    expect(needsCount({ chats: [], answers: 1, reviews: [client] })).toBe(
      "1 review answer in 1 client",
    );
    expect(needsCount({ chats: [], answers: 0, reviews: [] })).toBe("Nothing waiting");
  });

  it("shows the sidebar section name when a review client matches it", () => {
    const review = { id: "card", version: "1", choices: [], facts: [] };
    const { reviews } = needsYou([
      {
        id: "section",
        label: "BE NH New Hope",
        clientName: "New Hope, LLC",
        rows: [entry("review", { client: "New Hope, LLC", review })],
      },
    ]);
    expect(reviews[0]?.name).toBe("BE NH New Hope");
  });
});

describe("Working and scheduled", () => {
  it("orders the day across clients and keeps undated and later work accessible", () => {
    const work = [
      entry("next-week", { client: "New Hope", nextAt: "2026-12-18T16:00:00Z" }),
      entry("four", { client: "New Hope", nextAt: "2026-12-06T21:00:00Z" }),
      entry("stuck", { client: "New Hope", status: "Stuck" }),
      entry("webhook", { client: " ", status: "Scheduled" }),
      entry("two", { client: "Pillar", nextAt: "2026-12-06T19:00:00Z" }),
      entry("running", { client: "Pillar", status: "Running", lastAt: "2026-12-06T14:55:00Z" }),
      entry("tuesday", { client: "Pillar", nextAt: "2026-12-08T12:00:00Z" }),
    ];
    const timeline = workingTimeline(groupBySidebar(work, [], [], now), now);
    expect(timeline.map(({ label, items }) => [label, items.map(({ row }) => row.id)])).toEqual([
      ["Stuck", ["stuck"]],
      ["Running now", ["running"]],
      ["Next today", ["two", "four"]],
      ["Later this week", ["tuesday"]],
      ["Later dates", ["next-week"]],
      ["Other work", ["webhook"]],
    ]);
    expect(timeline[2]?.items[0]?.clientName).toBe("Pillar");
    expect(timeline.at(-1)?.items[0]?.clientName).toBe("General work");
  });
});

describe("Today instant cache and freshness", () => {
  it("formats calm freshness notes for updated and refreshing states", () => {
    expect(formatFreshnessNote(null, false, now)).toBeNull();
    expect(formatFreshnessNote(null, true, now)).toBe("Refreshing…");
    expect(formatFreshnessNote(now - 20_000, false, now)).toBe("Updated just now");
    expect(formatFreshnessNote(now - 2 * 60_000, false, now)).toBe("Updated 2 min ago");
    expect(formatFreshnessNote(now - 2 * 60_000, true, now)).toBe("Updated 2 min ago · refreshing");
    expect(formatFreshnessNote(now - 2 * 3_600_000, false, now)).toBe("Updated 2 hr ago");
  });

  it("orders pinned Dragon Review clients ahead of other clients", () => {
    const reviews = [
      { id: "other-a", name: "Other A" },
      { id: "pinned-b", name: "Pinned B" },
      { id: "other-c", name: "Other C" },
      { id: "pinned-a", name: "Pinned A" },
    ];
    expect(
      orderReviewClients(reviews, new Set(["pinned-a", "pinned-b"])).map((item) => item.id),
    ).toEqual(["pinned-b", "pinned-a", "other-a", "other-c"]);
  });

  it("round-trips a same-day snapshot in localStorage and drops stale days", () => {
    const storage = new Map<string, string>();
    const previous = globalThis.localStorage;
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => {
          storage.set(key, value);
        },
        removeItem: (key: string) => {
          storage.delete(key);
        },
      },
    });
    try {
      const snapshot = {
        entries: [entry("r1", { client: "Faler" })],
        unavailable: [],
        updatedAt: now - 60_000,
        refreshing: true,
      };
      writeCachedTodaySnapshot("env-mavis", "2026-12-06", snapshot, now);
      const loaded = readCachedTodaySnapshot("env-mavis", "2026-12-06");
      expect(loaded?.updatedAt).toBe(now - 60_000);
      expect(loaded?.snapshot.entries.map((row) => row.id)).toEqual(["r1"]);
      expect(loaded?.snapshot.refreshing).toBe(false);
      expect(readCachedTodaySnapshot("env-mavis", "2026-12-07")).toBeNull();
    } finally {
      Object.defineProperty(globalThis, "localStorage", { configurable: true, value: previous });
    }
  });
});
