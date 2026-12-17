import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import { resolveThreadListRowStatus } from "@t3tools/client-runtime/state/thread-status";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { isOtisWorkThread, isSectionHelperThread } from "./projectSections.logic";

export const TIDY_UP_IDLE_MS = 24 * 60 * 60 * 1000;
export const TIDY_UP_COOLDOWN_MS = 24 * 60 * 60 * 1000;
const TIDY_UP_MIN_CANDIDATES = 2;
export const TIDY_UP_DISMISSED_AT_KEY = "t3code:sidebar:tidy-up-dismissed-at";

export interface TidyUpCandidate {
  readonly thread: EnvironmentThreadShell;
  readonly threadKey: string;
  readonly sectionName: string;
  readonly completedAt: string;
}

export function selectTidyUpCandidates(input: {
  readonly projects: readonly EnvironmentProject[];
  readonly threads: readonly EnvironmentThreadShell[];
  readonly localLastVisitedAtById: Readonly<Record<string, string>>;
  readonly routeThreadKey?: string | null | undefined;
  readonly isSettled?: ((thread: EnvironmentThreadShell) => boolean) | undefined;
  readonly nowMs?: number | undefined;
  readonly idleMs?: number | undefined;
}): readonly TidyUpCandidate[] {
  const nowMs = input.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const idleMs = input.idleMs ?? TIDY_UP_IDLE_MS;
  const isSettled =
    input.isSettled ?? ((thread: EnvironmentThreadShell) => thread.settledOverride === "settled");
  const sectionNameByKey = new Map<string, string>();
  for (const project of input.projects) {
    for (const section of project.sections ?? []) {
      if (section.name === "Otis work" || section.name === "Otis systems") continue;
      sectionNameByKey.set(`${project.environmentId}:${project.id}:${section.id}`, section.name);
    }
  }

  const candidates: TidyUpCandidate[] = [];
  for (const thread of input.threads) {
    if (thread.archivedAt != null || thread.deletedAt != null) continue;
    if (thread.pinnedAt != null || thread.followUpAt != null) continue;
    if (thread.sectionId == null) continue;
    if (isSettled(thread)) continue;
    if (effectiveSnoozed(thread, { now: nowIso })) continue;
    if (isSectionHelperThread(thread) || isOtisWorkThread(thread, input.projects)) continue;

    const sectionName = sectionNameByKey.get(
      `${thread.environmentId}:${thread.projectId}:${thread.sectionId}`,
    );
    if (sectionName === undefined) continue;

    const threadKey = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    if (input.routeThreadKey != null && threadKey === input.routeThreadKey) continue;
    if (resolveThreadListRowStatus(thread) !== "ready") continue;
    // Never suggest re-settling a chat that just returned on new work (e.g. a Connect update).
    if (thread.unsettledReason != null) continue;
    if (thread.unsettledAt != null) {
      const unsettledAtMs = Date.parse(thread.unsettledAt);
      if (Number.isFinite(unsettledAtMs) && nowMs - unsettledAtMs < idleMs) continue;
    }

    const latestRun = thread.latestRun;
    if (latestRun?.status !== "completed" || !latestRun.completedAt) continue;
    const completedAtMs = Date.parse(latestRun.completedAt);
    if (!Number.isFinite(completedAtMs) || nowMs - completedAtMs < idleMs) continue;

    // Only suggest chats the user has already opened since the last answer finished.
    const lastVisitedAt = resolveThreadLastVisitedAt(
      thread.lastVisitedAt,
      input.localLastVisitedAtById[threadKey],
    );
    if (!lastVisitedAt) continue;
    const lastVisitedAtMs = Date.parse(lastVisitedAt);
    if (!Number.isFinite(lastVisitedAtMs) || lastVisitedAtMs < completedAtMs) continue;

    candidates.push({
      thread,
      threadKey,
      sectionName,
      completedAt: latestRun.completedAt,
    });
  }

  return candidates.toSorted(
    (a, b) => a.completedAt.localeCompare(b.completedAt) || a.thread.id.localeCompare(b.thread.id),
  );
}

export function canShowTidyUpPrompt(input: {
  readonly candidateCount: number;
  readonly hasActiveWork: boolean;
  readonly hasWaitingOnYou: boolean;
  readonly suppressed: boolean;
  readonly dismissedAtMs: number | null;
  readonly nowMs?: number | undefined;
  readonly minCandidates?: number | undefined;
  readonly cooldownMs?: number | undefined;
}): boolean {
  const minCandidates = input.minCandidates ?? TIDY_UP_MIN_CANDIDATES;
  const cooldownMs = input.cooldownMs ?? TIDY_UP_COOLDOWN_MS;
  const nowMs = input.nowMs ?? Date.now();
  if (input.candidateCount < minCandidates) return false;
  if (input.hasActiveWork || input.hasWaitingOnYou || input.suppressed) return false;
  if (input.dismissedAtMs !== null && nowMs - input.dismissedAtMs < cooldownMs) return false;
  return true;
}
