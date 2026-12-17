import { CommandId, EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { makeThreadFixture } from "../../test-fixtures";
import {
  clearPendingUserChatActionsForTests,
  detectSidebarChatChanges,
  formatChatMovedHeadline,
  formatChatTrailActor,
  markUserChatAction,
  useChatTrailStore,
} from "./chatTrailStore";

describe("chatTrailStore", () => {
  const environmentId = EnvironmentId.make("env-1");
  const projectId = ProjectId.make("proj-1");
  const projects = [
    {
      id: projectId,
      environmentId,
      title: "Demo Workspace",
      workspaceRoot: "/workspace",
      repositoryIdentity: null,
      defaultModelSelection: null,
      scripts: [],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      sections: [
        { id: "prospects", name: "Acme Prospects", collapsed: false },
        { id: "billing", name: "Client Billing", collapsed: false },
        { id: "otis", name: "Otis work", collapsed: true },
      ],
    },
  ];

  beforeEach(() => {
    clearPendingUserChatActionsForTests();
    useChatTrailStore.getState().resetForTests();
  });

  it("detects section moves, settles, snoozes, archives, unarchives, and re-titles with actor attribution", () => {
    const northwind = makeThreadFixture({
      environmentId,
      projectId,
      id: ThreadId.make("northwind-1"),
      title: "12/16 Northwind quarterly quote response",
      sectionId: "prospects",
    });
    const t0 = "2026-12-17T03:39:00.000Z";
    const first = detectSidebarChatChanges({
      previous: new Map(),
      threads: [northwind],
      projects,
      nowIso: t0,
    });
    expect(first.changes).toEqual([]);

    // Agent settles thread without a user action mark
    const settled = { ...northwind, settledOverride: "settled" as const };
    const step1 = detectSidebarChatChanges({
      previous: first.next,
      threads: [settled],
      projects,
      nowIso: "2026-12-17T03:41:00.000Z",
    });
    expect(step1.changes).toHaveLength(1);
    expect(step1.changes[0]).toMatchObject({
      kind: "settled",
      actor: { kind: "agent", label: "An agent" },
      fromSectionName: "Acme Prospects",
    });
    expect(formatChatMovedHeadline(step1.changes[0]!)).toBe(
      "Your “12/16 Northwind quarterly quote response” chat moved to Settled.",
    );
    expect(formatChatTrailActor(step1.changes[0]!.actor)).toBe("By An agent");

    // User unsettles and moves section, then T3 regenerates title
    const key = `${environmentId}:northwind-1`;
    markUserChatAction(key, "unsettled", Date.parse("2026-12-17T03:42:00.000Z"));
    markUserChatAction(key, "moved_section", Date.parse("2026-12-17T03:42:00.000Z"));
    const moved = {
      ...northwind,
      settledOverride: null,
      sectionId: "billing",
      source: {
        ...northwind.source,
        titleRegeneration: {
          requestId: CommandId.make("req-1"),
          startedAt: DateTime.makeUnsafe("2026-12-17T03:42:00.000Z"),
        },
      },
      title: "12/16 Northwind quote follow-up",
    };
    const step2 = detectSidebarChatChanges({
      previous: step1.next,
      threads: [moved],
      projects,
      nowIso: "2026-12-17T03:42:05.000Z",
    });
    const byKind = new Map(step2.changes.map((c) => [c.kind, c]));
    expect(byKind.get("unsettled")?.actor).toEqual({ kind: "user", label: "You" });
    expect(byKind.get("moved_section")).toMatchObject({
      actor: { kind: "user", label: "You" },
      fromSectionName: "Acme Prospects",
      toSectionName: "Client Billing",
    });
    expect(byKind.get("retitled")).toMatchObject({
      actor: { kind: "app", label: "T3" },
      fromTitle: "12/16 Northwind quarterly quote response",
      toTitle: "12/16 Northwind quote follow-up",
    });

    // Archive and unarchive transitions are captured when ShellStream removes an archived thread
    // (lookupThread returns null, lookupArchivedRemoval reports reason: "archived" + server actor).
    const step3 = detectSidebarChatChanges({
      previous: step2.next,
      threads: [],
      projects,
      lookupThread: () => null,
      lookupArchivedRemoval: () => ({
        archived: true,
        actor: { kind: "agent", label: "agent:cli" },
      }),
      nowIso: "2026-12-17T03:43:00.000Z",
    });
    expect(step3.changes).toHaveLength(1);
    expect(step3.changes[0]).toMatchObject({
      kind: "archived",
      actor: { kind: "agent", label: "agent:cli" },
      fromSectionName: "Client Billing",
    });

    const step4 = detectSidebarChatChanges({
      previous: step3.next,
      threads: [{ ...moved, lastSidebarChangeActor: { kind: "user", label: "You" } }],
      projects,
      nowIso: "2026-12-17T03:44:05.000Z",
    });
    expect(step4.changes).toHaveLength(1);
    expect(step4.changes[0]).toMatchObject({
      kind: "unarchived",
      actor: { kind: "user", label: "You" },
    });

    // Timer-driven unsnooze attributes to T3 (not the prior snoozer's lastSidebarChangeActor),
    // and optimistic user settle attributes to You (not a stale server actor).
    const snoozedByAgent = {
      ...moved,
      snoozedUntil: "2026-12-17T04:00:00.000Z",
      lastSidebarChangeActor: { kind: "agent" as const, label: "agent:orla" },
    };
    const step5 = detectSidebarChatChanges({
      previous: step4.next,
      threads: [snoozedByAgent],
      projects,
      nowIso: "2026-12-17T03:50:00.000Z",
    });
    expect(step5.changes[0]).toMatchObject({
      kind: "snoozed",
      actor: { kind: "agent", label: "agent:orla" },
    });
    const step6 = detectSidebarChatChanges({
      previous: step5.next,
      threads: [snoozedByAgent],
      projects,
      nowIso: "2026-12-17T04:01:00.000Z",
    });
    expect(step6.changes[0]).toMatchObject({
      kind: "unsnoozed",
      actor: { kind: "app", label: "T3" },
    });

    markUserChatAction(key, "settled", Date.parse("2026-12-17T04:02:00.000Z"));
    const step7 = detectSidebarChatChanges({
      previous: step6.next,
      threads: [{ ...snoozedByAgent, settledOverride: "settled" as const }],
      projects,
      nowIso: "2026-12-17T04:02:02.000Z",
    });
    expect(step7.changes[0]).toMatchObject({
      kind: "settled",
      actor: { kind: "user", label: "You" },
    });
  });

  it("tracks last opened chats and raises a plain way-back notice when an active chat moves", () => {
    const store = useChatTrailStore.getState();
    store.recordOpenedChat({
      threadKey: `${environmentId}:northwind-1`,
      environmentId,
      threadId: "northwind-1",
      title: "12/16 Northwind quarterly quote response",
      sectionId: "prospects",
      sectionName: "Acme Prospects",
      openedAt: "2026-12-17T03:19:52.000Z",
    });
    expect(useChatTrailStore.getState().recentOpened[0]?.threadId).toBe("northwind-1");

    store.recordChanges(
      [
        {
          id: "c1",
          at: "2026-12-17T03:41:00.000Z",
          threadKey: `${environmentId}:northwind-1`,
          environmentId,
          threadId: "northwind-1",
          title: "12/16 Northwind quarterly quote response",
          kind: "settled",
          actor: { kind: "agent", label: "An agent" },
          fromSectionId: "prospects",
          fromSectionName: "Acme Prospects",
        },
      ],
      { notifyThreadKeys: new Set([`${environmentId}:northwind-1`]) },
    );

    const state = useChatTrailStore.getState();
    expect(state.changes).toHaveLength(1);
    expect(state.pendingNotice?.kind).toBe("settled");

    state.dismissNotice();
    expect(useChatTrailStore.getState().pendingNotice).toBeNull();
  });
});
