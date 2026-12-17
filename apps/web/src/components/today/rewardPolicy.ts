import type { TodayCollection, TodayDragon, TodayEntry, TodaySnapshot } from "@t3tools/contracts";
import { todayClientKey } from "./todayLogic";

type ReviewCompletion = NonNullable<TodaySnapshot["reviewCompletions"]>[number];

export type TodayRewardSnapshot = Pick<
  TodaySnapshot,
  "unavailable" | "reviewProgress" | "reviewCompletions" | "dayProgress"
> & {
  day: string;
  rows: readonly TodayEntry[];
  connectedEnvironmentIds?: ReadonlySet<string>;
  needsComplete?: boolean;
  triageNeedsCount?: number;
};

export type TodayRewardActions = {
  watchedRunIds?: ReadonlySet<string>;
  openedReviewAt?: ReadonlyMap<string, string>;
  resolvedRequestIds?: ReadonlySet<string>;
};

export type TodayReward = {
  id: string;
  messages: readonly string[];
  milestone: boolean;
};

type ClearedRequest = { row: TodayEntry; wasLastNeed: boolean };

export type TodayRewardState = {
  day: string | null;
  previous: TodayRewardSnapshot | null;
  seen: ReadonlySet<string>;
  clearedRequests: ReadonlyMap<string, ClearedRequest>;
};

export const initialTodayRewardState: TodayRewardState = {
  day: null,
  previous: null,
  seen: new Set(),
  clearedRequests: new Map(),
};

export function watchedRunKey(environmentId: string, runId: string) {
  return JSON.stringify(["run", environmentId, runId]);
}

export function resolvedRequestKey(environmentId: string, threadId: string, requestId: string) {
  return JSON.stringify(["request", environmentId, threadId, requestId]);
}

function waitingKey(row: TodayEntry) {
  return row.area === "needs" && row.chat && row.requestId
    ? resolvedRequestKey(row.chat.environmentId, row.chat.threadId, row.requestId)
    : null;
}

function isSourceAvailable(snapshot: TodayRewardSnapshot, row: TodayEntry) {
  return !row.machine || !snapshot.unavailable.includes(row.machine);
}

function isWaitingAvailable(snapshot: TodayRewardSnapshot, row: TodayEntry) {
  return (
    isSourceAvailable(snapshot, row) &&
    (!snapshot.connectedEnvironmentIds ||
      (row.chat && snapshot.connectedEnvironmentIds.has(row.chat.environmentId)))
  );
}

function isReviewAvailable(snapshot: TodayRewardSnapshot) {
  return (
    snapshot.reviewCompletions !== undefined && !snapshot.unavailable.includes("Dragon Review")
  );
}

function isNeedsComplete(snapshot: TodayRewardSnapshot) {
  // The background inventory only contributes to Working and Done.
  return (
    snapshot.needsComplete !== false &&
    isReviewAvailable(snapshot) &&
    snapshot.unavailable.every((source) =>
      /^(?:background work|.+[’']s background (?:jobs|services))$/.test(source),
    )
  );
}

function reviewId(row: TodayEntry) {
  return row.area === "needs" ? row.review?.id : undefined;
}

function reviewEvent({ id, at }: ReviewCompletion) {
  return JSON.stringify(["review", id, at]);
}

function runKey(row: TodayEntry) {
  return row.watchable && row.chat ? watchedRunKey(row.chat.environmentId, row.id) : null;
}

export function reviewProgressByClient(progress: TodaySnapshot["reviewProgress"]) {
  const byClient = new Map<string, { start: number; answered: number }>();
  for (const value of progress ?? []) {
    // oxlint-disable-next-line t3code/no-rpc-permission-bypass -- This is the bookkeeping client name.
    const { client, start, answered } = value;
    const key = todayClientKey(client);
    const prior = byClient.get(key);
    byClient.set(key, {
      start: start + (prior?.start ?? 0),
      answered: answered + (prior?.answered ?? 0),
    });
  }
  return byClient;
}

function clientCleared(
  previous: TodayRewardSnapshot,
  next: TodayRewardSnapshot,
  clientKey: string,
  rewards: ReadonlySet<string>,
) {
  const before = reviewProgressByClient(previous.reviewProgress).get(clientKey);
  const after = reviewProgressByClient(next.reviewProgress).get(clientKey);
  if (!before || !after || before.start !== after.start || before.answered >= after.answered) {
    return false;
  }
  const clientReviewId = (row: TodayEntry) => {
    // oxlint-disable-next-line t3code/no-rpc-permission-bypass -- This is the bookkeeping client name.
    const { client } = row;
    return client && todayClientKey(client) === clientKey ? reviewId(row) : undefined;
  };
  return (
    after.start > 0 &&
    after.answered === after.start &&
    !next.rows.some(clientReviewId) &&
    previous.rows.every((row) => {
      const id = clientReviewId(row);
      return !id || rewards.has(id);
    })
  );
}

export function advanceTodayRewards(
  state: TodayRewardState,
  next: TodayRewardSnapshot | null,
  actions: TodayRewardActions,
): { state: TodayRewardState; reward: TodayReward | null } {
  const { previous } = state;
  if (!next || !previous || previous.day !== next.day) {
    return {
      state: {
        ...initialTodayRewardState,
        day: next?.day ?? state.day,
        previous: next,
        seen: !next || state.day === next.day ? state.seen : initialTodayRewardState.seen,
      },
      reward: null,
    };
  }

  const events = new Map<string, string>();
  const completeNeeds = isNeedsComplete(previous) && isNeedsComplete(next);
  const previousNeeds = previous.rows.filter((row) => row.area === "needs");
  const nextNeeds = next.rows.filter((row) => row.area === "needs");
  const rewardedRows = new Set<TodayEntry>();
  const reviewedClients = new Map<string, string>();
  const rewardedReviews = new Set<string>();

  if (isReviewAvailable(previous) && isReviewAvailable(next)) {
    const openBefore = new Map(previousNeeds.map((row) => [reviewId(row), row]));
    const openAfter = new Set(nextNeeds.map(reviewId));
    const earlier = new Set(previous.reviewCompletions?.map(reviewEvent));
    for (const completion of next.reviewCompletions ?? []) {
      // oxlint-disable-next-line t3code/no-rpc-permission-bypass -- This is the bookkeeping client name.
      const { id, at, client } = completion;
      const key = reviewEvent(completion);
      const priorRow = openBefore.get(id);
      const openedAt = actions.openedReviewAt?.get(id);
      if (
        !priorRow ||
        openAfter.has(id) ||
        earlier.has(key) ||
        state.seen.has(key) ||
        !openedAt ||
        !(Date.parse(at) >= Date.parse(openedAt))
      ) {
        continue;
      }
      events.set(key, "Answer saved!");
      rewardedReviews.add(id);
      reviewedClients.set(todayClientKey(client), client);
      rewardedRows.add(priorRow);
    }
  }

  const waitingAfter = new Set(nextNeeds.map(waitingKey));
  const clearedRequests = new Map(state.clearedRequests);
  for (const row of previousNeeds) {
    const key = waitingKey(row);
    if (
      key &&
      !waitingAfter.has(key) &&
      isWaitingAvailable(previous, row) &&
      isWaitingAvailable(next, row) &&
      !state.seen.has(key)
    ) {
      clearedRequests.set(key, { row, wasLastNeed: completeNeeds && previousNeeds.length === 1 });
    }
  }
  let lastWaitingCleared = false;
  for (const [key, { row, wasLastNeed }] of clearedRequests) {
    if (waitingAfter.has(key) || !isWaitingAvailable(next, row)) {
      clearedRequests.delete(key);
    } else if (actions.resolvedRequestIds?.has(key)) {
      events.set(key, "Waiting chat cleared!");
      rewardedRows.add(row);
      lastWaitingCleared ||= wasLastNeed && nextNeeds.length === 0;
      clearedRequests.delete(key);
    } else if (wasLastNeed && (!completeNeeds || nextNeeds.length > 0)) {
      clearedRequests.set(key, { row, wasLastNeed: false });
    }
  }

  const watchedBefore = new Set(
    previous.rows
      .filter((row) => row.area === "working" && isSourceAvailable(previous, row))
      .map(runKey),
  );
  const completedWatchedJobs = new Set<string>();
  for (const row of next.rows) {
    const key = runKey(row);
    if (
      row.area === "done" &&
      key &&
      watchedBefore.has(key) &&
      actions.watchedRunIds?.has(key) &&
      isSourceAvailable(next, row) &&
      !state.seen.has(key)
    ) {
      events.set(key, "Watched run finished!");
      if (row.countsTowardDay) completedWatchedJobs.add(key);
    }
  }

  const milestones: string[] = [];
  const hasOpenTriageNeeds = (next.triageNeedsCount ?? 0) > 0;
  if (
    completeNeeds &&
    !hasOpenTriageNeeds &&
    nextNeeds.length === 0 &&
    ((previousNeeds.length > 0 && previousNeeds.every((row) => rewardedRows.has(row))) ||
      lastWaitingCleared)
  ) {
    milestones.push("All caught up!");
  }
  for (const [clientKey, client] of reviewedClients) {
    if (clientCleared(previous, next, clientKey, rewardedReviews)) {
      milestones.push(`${client} answers cleared!`);
    }
  }
  const beforeDay = previous.dayProgress;
  const afterDay = next.dayProgress;
  if (
    completedWatchedJobs.size > 0 &&
    beforeDay &&
    afterDay &&
    beforeDay.total === afterDay.total &&
    beforeDay.done + completedWatchedJobs.size === afterDay.done &&
    afterDay.done === afterDay.total
  ) {
    milestones.push("Today’s jobs are 100% done!");
  }

  return {
    state: {
      day: next.day,
      previous: next,
      seen: events.size > 0 ? new Set([...state.seen, ...events.keys()]) : state.seen,
      clearedRequests,
    },
    reward:
      events.size > 0
        ? {
            id: JSON.stringify([next.day, ...events.keys()]),
            messages: milestones.length > 0 ? milestones : [...new Set(events.values())],
            milestone: milestones.length > 0,
          }
        : null,
  };
}

export function newlyHatchedDragons(
  previous: TodayCollection | undefined,
  current: TodayCollection,
): TodayDragon[] {
  if (!previous || current.revision <= previous.revision) return [];
  const locked = new Set(
    previous.dragons.filter((dragon) => dragon.hatchedOn === null).map((dragon) => dragon.id),
  );
  return current.dragons
    .filter((dragon) => dragon.hatchedOn !== null && locked.has(dragon.id))
    .map((dragon) => dragon.id);
}
