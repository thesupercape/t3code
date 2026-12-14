import { ORLA_THREAD_ID, type EnvironmentId, type ThreadId } from "@t3tools/contracts";

/**
 * A side quest is one of Orla's side chats: a hidden `lineage.sideChat` fork of `orla-main`. The
 * server already keeps those out of every thread list, deletes them with their parent, and
 * carries Orla's recent context into them, so a side quest needs no thread kind of its own.
 */
export interface OrlaSideQuestThread {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
  readonly title: string;
  readonly createdAt: string;
  readonly archivedAt: string | null;
  readonly deletedAt?: string | null;
  readonly latestUserMessageAt: string | null;
  readonly latestRun: unknown;
  readonly hasPendingApprovals: boolean;
  readonly hasPendingUserInput: boolean;
  readonly runtime?: { readonly status: string } | null;
  readonly lineage: {
    readonly parentThreadId: string | null;
    readonly sideChat?: boolean | undefined;
  };
}

/** The title a side quest holds until its first message names it. */
export const ORLA_SIDE_QUEST_TITLE = "Side quest";

const WORKING_STATUSES = new Set(["preparing", "starting", "running"]);

export function isOrlaSideQuest(
  thread: Pick<OrlaSideQuestThread, "environmentId" | "lineage">,
  environmentId: EnvironmentId,
) {
  return (
    thread.environmentId === environmentId &&
    thread.lineage.sideChat === true &&
    thread.lineage.parentThreadId === ORLA_THREAD_ID
  );
}

/** True once she has sent it something; an unstarted side quest is only a ready composer. */
export function sideQuestHasStarted(
  thread: Pick<OrlaSideQuestThread, "latestRun" | "latestUserMessageAt">,
) {
  return thread.latestRun !== null || thread.latestUserMessageAt !== null;
}

const lastActivity = (thread: OrlaSideQuestThread) =>
  thread.latestUserMessageAt ?? thread.createdAt;

/** Orla's open side quests in this environment, the one she used last first. */
export function selectOrlaSideQuests<T extends OrlaSideQuestThread>(
  threads: ReadonlyArray<T>,
  environmentId: EnvironmentId,
): ReadonlyArray<T> {
  return threads
    .filter(
      (thread) =>
        isOrlaSideQuest(thread, environmentId) &&
        thread.archivedAt === null &&
        (thread.deletedAt ?? null) === null,
    )
    .toSorted(
      (left, right) =>
        lastActivity(right).localeCompare(lastActivity(left)) || left.id.localeCompare(right.id),
    );
}

/** The side quest the drawer shows: the one she picked while it is still open, else the latest. */
export function resolveActiveSideQuest<T extends Pick<OrlaSideQuestThread, "id">>(
  quests: ReadonlyArray<T>,
  activeThreadId: ThreadId | null,
): T | null {
  return quests.find((quest) => quest.id === activeThreadId) ?? quests[0] ?? null;
}

/** Where the drawer goes when `finishedId` is done: the next open side quest, or nowhere. */
export function sideQuestAfterFinishing<T extends Pick<OrlaSideQuestThread, "id">>(
  quests: ReadonlyArray<T>,
  finishedId: ThreadId,
): T | null {
  return quests.find((quest) => quest.id !== finishedId) ?? null;
}

export function sideQuestLabel(thread: Pick<OrlaSideQuestThread, "title">) {
  const title = thread.title.trim();
  return title.length === 0 ? ORLA_SIDE_QUEST_TITLE : title;
}

export function sideQuestIsWorking(thread: Pick<OrlaSideQuestThread, "runtime">) {
  return thread.runtime != null && WORKING_STATUSES.has(thread.runtime.status);
}

export interface OrlaSideQuestSummary {
  /** Side quests she has sent something to; a ready composer is not counted. */
  readonly count: number;
  readonly working: boolean;
  readonly needsYou: boolean;
}

/** What the header button shows of the open side quests. */
export function summarizeSideQuests(
  quests: ReadonlyArray<OrlaSideQuestThread>,
): OrlaSideQuestSummary {
  const started = quests.filter(sideQuestHasStarted);
  return {
    count: started.length,
    working: started.some(sideQuestIsWorking),
    needsYou: started.some((quest) => quest.hasPendingApprovals || quest.hasPendingUserInput),
  };
}
