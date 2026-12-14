import { EnvironmentId, ORLA_THREAD_ID, ThreadId } from "@t3tools/contracts";
import { isListedThreadLineage } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  ORLA_SIDE_QUEST_TITLE,
  isOrlaSideQuest,
  resolveActiveSideQuest,
  selectOrlaSideQuests,
  sideQuestAfterFinishing,
  sideQuestHasStarted,
  sideQuestIsWorking,
  sideQuestLabel,
  summarizeSideQuests,
  type OrlaSideQuestThread,
} from "./orlaSideQuests.logic";

const ENV = EnvironmentId.make("elora");
const MILLIE = EnvironmentId.make("millie");

function quest(id: string, overrides: Partial<OrlaSideQuestThread> = {}): OrlaSideQuestThread {
  return {
    environmentId: ENV,
    id: ThreadId.make(id),
    title: `Quest ${id}`,
    createdAt: "2026-12-14T09:00:00.000Z",
    archivedAt: null,
    deletedAt: null,
    latestUserMessageAt: "2026-12-14T09:05:00.000Z",
    latestRun: { status: "completed" },
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    runtime: { status: "idle" },
    lineage: { parentThreadId: ORLA_THREAD_ID, sideChat: true },
    ...overrides,
  };
}

const unused = (id: string, createdAt: string) =>
  quest(id, {
    createdAt,
    latestUserMessageAt: null,
    latestRun: null,
    title: ORLA_SIDE_QUEST_TITLE,
  });

describe("selectOrlaSideQuests", () => {
  it("keeps only Orla's own open side chats in this environment", () => {
    const threads = [
      quest("outlook"),
      quest("orla-itself", {
        id: ThreadId.make(ORLA_THREAD_ID),
        lineage: { parentThreadId: null },
      }),
      quest("client-chat", { lineage: { parentThreadId: null } }),
      quest("orla-fork", { lineage: { parentThreadId: ORLA_THREAD_ID } }),
      quest("other-side-chat", { lineage: { parentThreadId: "client-chat", sideChat: true } }),
      quest("other-machine", { environmentId: MILLIE }),
      quest("finished", { archivedAt: "2026-12-14T10:00:00.000Z" }),
      quest("deleted", { deletedAt: "2026-12-14T10:00:00.000Z" }),
    ];
    expect(selectOrlaSideQuests(threads, ENV).map((thread) => thread.id)).toEqual(["outlook"]);
    expect(selectOrlaSideQuests(threads, MILLIE).map((thread) => thread.id)).toEqual([
      "other-machine",
    ]);
    expect(isOrlaSideQuest(threads[0]!, ENV)).toBe(true);
    expect(isOrlaSideQuest(threads[3]!, ENV)).toBe(false);
  });

  it("puts the side quest she used last first, with a ready one by when it was made", () => {
    const threads = [
      quest("older", { latestUserMessageAt: "2026-12-14T09:10:00.000Z" }),
      quest("newest", { latestUserMessageAt: "2026-12-14T11:30:00.000Z" }),
      unused("ready", "2026-12-14T10:00:00.000Z"),
      quest("b-tie", { latestUserMessageAt: "2026-12-14T08:00:00.000Z" }),
      quest("a-tie", { latestUserMessageAt: "2026-12-14T08:00:00.000Z" }),
    ];
    expect(selectOrlaSideQuests(threads, ENV).map((thread) => thread.id)).toEqual([
      "newest",
      "ready",
      "older",
      "a-tie",
      "b-tie",
    ]);
  });

  it("is a lineage the sidebar and thread lists already leave out", () => {
    expect(
      isListedThreadLineage({
        parentThreadId: ThreadId.make(ORLA_THREAD_ID),
        relationshipToParent: "fork",
        rootThreadId: ThreadId.make(ORLA_THREAD_ID),
        sideChat: true,
      }),
    ).toBe(false);
  });
});

describe("the side quest the drawer shows", () => {
  const quests = [quest("newest"), quest("middle"), quest("oldest")];

  it("keeps the one she picked while it is open, else the latest, else none", () => {
    expect(resolveActiveSideQuest(quests, ThreadId.make("middle"))?.id).toBe("middle");
    expect(resolveActiveSideQuest(quests, ThreadId.make("finished-meanwhile"))?.id).toBe("newest");
    expect(resolveActiveSideQuest(quests, null)?.id).toBe("newest");
    expect(resolveActiveSideQuest([], ThreadId.make("middle"))).toBeNull();
  });

  it("moves to the next open one when a side quest is done, and nowhere after the last", () => {
    expect(sideQuestAfterFinishing(quests, ThreadId.make("newest"))?.id).toBe("middle");
    expect(sideQuestAfterFinishing(quests, ThreadId.make("middle"))?.id).toBe("newest");
    expect(sideQuestAfterFinishing([quests[0]!], ThreadId.make("newest"))).toBeNull();
  });
});

describe("side quest state", () => {
  it("counts a side quest as started once it has a message or a run", () => {
    expect(sideQuestHasStarted(unused("ready", "2026-12-14T10:00:00.000Z"))).toBe(false);
    expect(sideQuestHasStarted(quest("sent"))).toBe(true);
    expect(sideQuestHasStarted(quest("running", { latestUserMessageAt: null }))).toBe(true);
  });

  it("reads working from the runtime", () => {
    expect(sideQuestIsWorking(quest("idle"))).toBe(false);
    expect(sideQuestIsWorking(quest("no-session", { runtime: null }))).toBe(false);
    for (const status of ["preparing", "starting", "running"]) {
      expect(sideQuestIsWorking(quest(status, { runtime: { status } }))).toBe(true);
    }
  });

  it("names a side quest by its title, falling back when it has none", () => {
    expect(sideQuestLabel({ title: "  Outlook keeps asking me to sign in " })).toBe(
      "Outlook keeps asking me to sign in",
    );
    expect(sideQuestLabel({ title: "   " })).toBe(ORLA_SIDE_QUEST_TITLE);
  });

  it("summarizes started side quests for the header and leaves a ready composer out", () => {
    expect(summarizeSideQuests([])).toEqual({ count: 0, working: false, needsYou: false });
    expect(summarizeSideQuests([unused("ready", "2026-12-14T10:00:00.000Z")])).toEqual({
      count: 0,
      working: false,
      needsYou: false,
    });
    expect(
      summarizeSideQuests([
        quest("answering", { runtime: { status: "running" } }),
        quest("quiet"),
        unused("ready", "2026-12-14T10:00:00.000Z"),
      ]),
    ).toEqual({ count: 2, working: true, needsYou: false });
    expect(
      summarizeSideQuests([quest("asks", { hasPendingUserInput: true }), quest("quiet")]),
    ).toEqual({ count: 2, working: false, needsYou: true });
    expect(summarizeSideQuests([quest("approve", { hasPendingApprovals: true })]).needsYou).toBe(
      true,
    );
  });
});
