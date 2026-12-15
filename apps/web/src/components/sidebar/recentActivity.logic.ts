import { isDelegatedAppThread } from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { isSectionHelperThread } from "./projectSections.logic";

export type RecentScope = "today_yesterday" | "last_3_days" | "all_unsettled" | "followup";

export function isRecentDateScope(scope: RecentScope) {
  return scope === "today_yesterday" || scope === "last_3_days";
}

type RecentThread = Pick<
  EnvironmentThreadShell,
  | "id"
  | "environmentId"
  | "projectId"
  | "sectionId"
  | "source"
  | "lineage"
  | "delegatedFrom"
  | "workflowRun"
  | "createdAt"
  | "latestUserAuthoredMessageAt"
  | "lastVisitedAt"
  | "opens"
  | "archivedAt"
  | "deletedAt"
  | "settledAt"
  | "settledOverride"
  | "followUpAt"
>;

const centralDate = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  year: "numeric",
  month: "numeric",
  day: "numeric",
});
const DAY_MS = 86_400_000;

function centralDay(time: number): number {
  const parts = centralDate.formatToParts(time);
  const value = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return Date.UTC(value("year"), value("month") - 1, value("day")) / DAY_MS;
}

export function isRecentFinished(thread: RecentThread): boolean {
  return (
    thread.archivedAt !== null ||
    thread.settledOverride === "settled" ||
    (thread.settledOverride !== "active" && thread.settledAt !== null)
  );
}

export function canFollowUp(thread: RecentThread): boolean {
  return !isRecentFinished(thread) && !thread.deletedAt && !isAutomatedChat(thread);
}

function isAutomatedChat(thread: RecentThread): boolean {
  return (
    isDelegatedAppThread(thread.source) ||
    thread.lineage.relationshipToParent === "subagent" ||
    isSectionHelperThread(thread) ||
    Boolean(thread.workflowRun)
  );
}

function isHumanChat(thread: RecentThread): boolean {
  if (isAutomatedChat(thread)) return false;
  return (
    thread.followUpAt != null ||
    thread.source.createdBy === "user" ||
    thread.latestUserAuthoredMessageAt != null ||
    thread.lastVisitedAt != null ||
    (thread.opens?.openedAt ?? 0) > 0
  );
}

function recentTouch(thread: RecentThread): number {
  return Math.max(
    thread.source.createdBy === "user" ? Date.parse(thread.createdAt) : -Infinity,
    thread.latestUserAuthoredMessageAt ? Date.parse(thread.latestUserAuthoredMessageAt) : -Infinity,
    thread.lastVisitedAt ? Date.parse(thread.lastVisitedAt) : -Infinity,
    thread.opens?.openedAt ?? -Infinity,
  );
}

export function recentFollowUpCount(threads: readonly RecentThread[]): number {
  return threads.filter((thread) => thread.followUpAt != null && canFollowUp(thread)).length;
}

export function groupRecentThreads<Thread extends RecentThread>(
  threads: readonly Thread[],
  scope: RecentScope,
  showSettled: boolean,
  now: number,
) {
  const dateScope = isRecentDateScope(scope);
  const today = centralDay(now);
  // Monday's three-day review includes Friday, even when the weekend was quiet.
  const range =
    scope === "today_yesterday" ? 1 : new Date(today * DAY_MS).getUTCDay() === 1 ? 3 : 2;
  const candidates = threads.flatMap((thread) => {
    if (thread.deletedAt || !isHumanChat(thread)) return [];
    const finished = isRecentFinished(thread);
    if (finished && !(dateScope && showSettled)) return [];
    const marked = thread.followUpAt != null && !finished;
    if (scope === "followup" && !marked) return [];
    const pinned = marked && scope === "today_yesterday";
    const touchedAt = recentTouch(thread);
    if (dateScope && !pinned) {
      const age = Number.isFinite(touchedAt) ? today - centralDay(touchedAt) : Infinity;
      if (age < 0 || age > range) return [];
    }
    return [{ thread, touchedAt, pinned }];
  });
  candidates.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.touchedAt - a.touchedAt);
  const groups = new Map<string, { key: string; sectionId: string | null; threads: Thread[] }>();
  for (const { thread } of candidates) {
    const sectionId = thread.sectionId ?? null;
    const key = JSON.stringify([thread.environmentId, thread.projectId, sectionId]);
    const group = groups.get(key);
    if (group) group.threads.push(thread);
    else groups.set(key, { key, sectionId, threads: [thread] });
  }
  return [...groups.values()];
}
