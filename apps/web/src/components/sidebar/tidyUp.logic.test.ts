import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { makeThreadFixture } from "../../test-fixtures";
import {
  canShowTidyUpPrompt,
  selectTidyUpCandidates,
  TIDY_UP_COOLDOWN_MS,
  TIDY_UP_IDLE_MS,
} from "./tidyUp.logic";

describe("sidebar tidy-up prompt logic", () => {
  const environmentId = EnvironmentId.make("env-1");
  const projectId = ProjectId.make("proj-1");
  const nowMs = Date.parse("2026-12-17T04:00:00.000Z");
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
        { id: "nws", name: "NWS Northwind Supply", collapsed: false },
        { id: "otis", name: "Otis work", collapsed: true },
      ],
    },
  ];

  const makeFinishedThread = (
    id: string,
    overrides: Partial<Parameters<typeof makeThreadFixture>[0]> = {},
  ) =>
    makeThreadFixture({
      environmentId,
      projectId,
      id: ThreadId.make(id),
      title: `Chat ${id}`,
      sectionId: "nws",
      runtime: null,
      lastVisitedAt: "2026-12-15T18:00:00.000Z",
      latestRun: {
        runId: RunId.make(`run-${id}`),
        status: "completed",
        assistantMessageId: null,
        requestedAt: "2026-12-15T16:00:00.000Z",
        startedAt: "2026-12-15T16:00:00.000Z",
        completedAt: "2026-12-15T17:00:00.000Z",
      },
      ...overrides,
    });

  it("selects only visited, finished, idle client-section chats and skips active, recent, returned, unread, pinned, or internal ones", () => {
    const eligibleOld = makeFinishedThread("eligible-old", {
      latestRun: {
        runId: RunId.make("run-old"),
        status: "completed",
        assistantMessageId: null,
        requestedAt: "2026-12-14T16:00:00.000Z",
        startedAt: "2026-12-14T16:00:00.000Z",
        completedAt: "2026-12-14T17:00:00.000Z",
      },
    });
    const eligibleNewer = makeFinishedThread("eligible-newer");
    const activeRoute = makeFinishedThread("active-route");
    const unread = makeFinishedThread("unread", { lastVisitedAt: "2026-12-15T16:30:00.000Z" });
    const tooRecent = makeFinishedThread("too-recent", {
      lastVisitedAt: "2026-12-17T03:30:00.000Z",
      latestRun: {
        runId: RunId.make("run-recent"),
        status: "completed",
        assistantMessageId: null,
        requestedAt: "2026-12-17T03:19:00.000Z",
        startedAt: "2026-12-17T03:19:00.000Z",
        completedAt: "2026-12-17T03:21:00.000Z",
      },
    });
    const justReturned = makeFinishedThread("just-returned", {
      settledOverride: "active",
      unsettledAt: "2026-12-17T03:55:00.000Z",
      unsettledReason: "new email from Acme Vendor",
    });
    const recentlyUnsettled = makeFinishedThread("recently-unsettled", {
      settledOverride: "active",
      unsettledAt: "2026-12-17T03:00:00.000Z",
    });
    const pinned = makeFinishedThread("pinned", { pinnedAt: "2026-12-15T18:00:00.000Z" });
    const followUp = makeFinishedThread("follow-up", { followUpAt: "2026-12-15T18:00:00.000Z" });
    const settled = makeFinishedThread("settled", { settledOverride: "settled" });
    const unsorted = makeFinishedThread("unsorted", { sectionId: null });
    const otis = makeFinishedThread("otis-thread", { sectionId: "otis" });
    const approvalNeeded = makeFinishedThread("approval", { hasPendingApprovals: true });

    const result = selectTidyUpCandidates({
      projects,
      threads: [
        eligibleNewer,
        eligibleOld,
        activeRoute,
        unread,
        tooRecent,
        justReturned,
        recentlyUnsettled,
        pinned,
        followUp,
        settled,
        unsorted,
        otis,
        approvalNeeded,
      ],
      localLastVisitedAtById: {},
      routeThreadKey: `${environmentId}:active-route`,
      nowMs,
      idleMs: TIDY_UP_IDLE_MS,
    });

    expect(result.map((c) => [c.thread.id, c.sectionName])).toEqual([
      ["eligible-old", "NWS Northwind Supply"],
      ["eligible-newer", "NWS Northwind Supply"],
    ]);
  });

  it("shows only at a calm moment and respects Not now cooldown", () => {
    expect(
      canShowTidyUpPrompt({
        candidateCount: 2,
        hasActiveWork: false,
        hasWaitingOnYou: false,
        suppressed: false,
        dismissedAtMs: null,
        nowMs,
      }),
    ).toBe(true);

    expect(
      canShowTidyUpPrompt({
        candidateCount: 1,
        hasActiveWork: false,
        hasWaitingOnYou: false,
        suppressed: false,
        dismissedAtMs: null,
        nowMs,
      }),
    ).toBe(false);

    expect(
      canShowTidyUpPrompt({
        candidateCount: 4,
        hasActiveWork: true,
        hasWaitingOnYou: false,
        suppressed: false,
        dismissedAtMs: null,
        nowMs,
      }),
    ).toBe(false);

    expect(
      canShowTidyUpPrompt({
        candidateCount: 4,
        hasActiveWork: false,
        hasWaitingOnYou: true,
        suppressed: false,
        dismissedAtMs: null,
        nowMs,
      }),
    ).toBe(false);

    expect(
      canShowTidyUpPrompt({
        candidateCount: 4,
        hasActiveWork: false,
        hasWaitingOnYou: false,
        suppressed: false,
        dismissedAtMs: nowMs - TIDY_UP_COOLDOWN_MS + 60_000,
        nowMs,
      }),
    ).toBe(false);

    expect(
      canShowTidyUpPrompt({
        candidateCount: 4,
        hasActiveWork: false,
        hasWaitingOnYou: false,
        suppressed: false,
        dismissedAtMs: nowMs - TIDY_UP_COOLDOWN_MS - 1_000,
        nowMs,
      }),
    ).toBe(true);
  });
});
