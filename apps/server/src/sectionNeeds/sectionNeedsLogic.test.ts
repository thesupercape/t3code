import { ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "@effect/vitest";

import {
  buildSectionNeedsPrompt,
  finalizeItems,
  recentMessages,
  SECTION_NEEDS_AUTO_STALE_MS,
  SECTION_NEEDS_TURN_STALE_MS,
  selectSectionThreads,
  shouldRegenerate,
} from "./sectionNeedsLogic.ts";

const at = (iso: string) => DateTime.makeUnsafe(iso);
const shell = (id: string, sectionId: string | null, updatedAt: string, extra: object = {}) => ({
  id: ThreadId.make(id),
  title: id,
  sectionId,
  archivedAt: null,
  deletedAt: null,
  updatedAt: at(updatedAt),
  lineage: { relationshipToParent: null },
  status: "idle",
  pendingRuntimeRequest: null,
  latestRunId: null,
  ...extra,
});

describe("section needs", () => {
  it("refreshes by the rule for each kind of request", () => {
    const now = 1_000_000_000;
    expect(shouldRegenerate("auto", null, now)).toBe(true);
    expect(shouldRegenerate("auto", now - SECTION_NEEDS_AUTO_STALE_MS + 1, now)).toBe(false);
    expect(shouldRegenerate("auto", now - SECTION_NEEDS_AUTO_STALE_MS, now)).toBe(true);
    // A finished turn refreshes at most once per five minutes.
    expect(shouldRegenerate("turn", now - SECTION_NEEDS_TURN_STALE_MS + 1, now)).toBe(false);
    expect(shouldRegenerate("turn", now - SECTION_NEEDS_TURN_STALE_MS, now)).toBe(true);
    expect(shouldRegenerate("manual", now, now)).toBe(true);
  });

  it("reads only the section's own live chats, newest first", () => {
    const threads = [
      shell("old", "ita", "2026-12-01T00:00:00Z"),
      shell("new", "ita", "2026-12-10T00:00:00Z"),
      shell("other-client", "bsl", "2026-12-11T00:00:00Z"),
      shell("archived", "ita", "2026-12-11T00:00:00Z", { archivedAt: at("2026-12-11T01:00:00Z") }),
      shell("helper", "ita", "2026-12-11T00:00:00Z", {
        lineage: { relationshipToParent: "subagent" },
      }),
      shell("delegated", "ita", "2026-12-11T00:00:00Z", { delegatedFrom: {} }),
      shell("payroll", "ita-payroll", "2026-12-05T00:00:00Z"),
    ];
    expect(selectSectionThreads(threads as never, "ita").map((thread) => thread.id)).toEqual([
      "new",
      "old",
    ]);
    // A section filed under the client counts as that client.
    const sections = [{ id: "ita" }, { id: "ita-payroll", parentSectionId: "ita" }, { id: "bsl" }];
    expect(
      selectSectionThreads(threads as never, "ita", sections).map((thread) => thread.id),
    ).toEqual(["new", "payroll", "old"]);
  });

  it("gives the model each chat's id, pending question and last messages", () => {
    const messages = recentMessages(
      Array.from({ length: 7 }, (_, index) => ({
        role: index % 2 ? ("assistant" as const) : ("user" as const),
        text: `message ${index}`,
        streaming: index === 6,
        createdAt: at("2026-12-10T22:00:00Z"),
      })),
    );
    expect(messages.map((message) => message.text)).toEqual([
      "message 2",
      "message 3",
      "message 4",
      "message 5",
    ]);
    const prompt = buildSectionNeedsPrompt({
      sectionName: "HT ITA IT Ally",
      now: Date.parse("2026-12-11T04:00:00Z"),
      chats: [
        {
          threadId: ThreadId.make("thread-1"),
          title: "Bank rec",
          status: "idle",
          pendingQuestion: "Which account?",
          followUp: true,
          messages,
        },
      ],
    });
    expect(prompt).toContain('client "HT ITA IT Ally"');
    expect(prompt).toContain("Thursday, December 10, 2026");
    expect(prompt).toContain("threadId: thread-1");
    expect(prompt).toContain("Waiting on Christine: Which account?");
    expect(prompt).toContain("marked this chat for follow-up");
    expect(prompt).toContain("Agent (Dec 10, 4:00 PM): message 5");
  });

  it("drops items for chats outside the section and names each item's chat", () => {
    const items = finalizeItems(
      {
        items: [
          { threadId: "thread-1", kind: "question", text: "  Which account?  ", due: " Dec 15 " },
          { threadId: "made-up", kind: "next", text: "Invented", due: null },
          { threadId: "thread-1", kind: "next", text: " ", due: null },
        ],
      },
      [{ id: ThreadId.make("thread-1"), title: "Bank rec" }],
    );
    expect(items).toEqual([
      {
        threadId: "thread-1",
        chatTitle: "Bank rec",
        kind: "question",
        text: "Which account?",
        due: "Dec 15",
      },
    ]);
  });
});
