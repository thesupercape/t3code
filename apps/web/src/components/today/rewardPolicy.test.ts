import type { TodayCollection, TodayEntry } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import {
  advanceTodayRewards,
  initialTodayRewardState,
  newlyHatchedDragons,
  resolvedRequestKey,
  watchedRunKey,
  type TodayRewardActions,
  type TodayRewardSnapshot,
} from "./rewardPolicy";

const day = "2026-12-06";
const opened = `${day}T19:00:00Z`;
const saved = `${day}T19:00:30Z`;
const client = "New Hope";
const chat = { environmentId: "elora", threadId: "thread", messageId: null, webOrigin: null };

function row(fields: Partial<TodayEntry>): TodayEntry {
  return {
    id: "test-row",
    area: "needs",
    machine: "Elora",
    projectId: null,
    sectionId: null,
    client: null,
    title: "Pending work",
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

const review = row({
  id: "review:card",
  machine: null,
  client,
  review: { id: "card", version: "1", facts: [], choices: [] },
});
const completion = { id: "card", client, at: saved };
const waiting = row({ id: "waiting:thread", chat, requestId: "request-1" });
const running = row({ id: "run", area: "working", chat, watchable: true });
const finished = { ...running, area: "done" as const, countsTowardDay: true };
const openedReviewAt = new Map([[completion.id, opened]]);
const resolvedRequestIds = new Set([resolvedRequestKey("elora", "thread", "request-1")]);
const watchedRunIds = new Set([watchedRunKey("elora", "run")]);

function snapshot(rows: readonly TodayEntry[], fields: Partial<TodayRewardSnapshot> = {}) {
  return {
    day,
    rows,
    unavailable: [],
    reviewCompletions: [],
    ...fields,
  } satisfies TodayRewardSnapshot;
}

function transition(
  previous: TodayRewardSnapshot,
  next: TodayRewardSnapshot,
  actions: TodayRewardActions = {},
) {
  return advanceTodayRewards(
    advanceTodayRewards(initialTodayRewardState, previous, actions).state,
    next,
    actions,
  );
}

describe("Today rewards", () => {
  it("does not celebrate first load, day rollover, or work no one was watching", () => {
    const open = snapshot([review, waiting, running]);
    const done = snapshot([finished], { reviewCompletions: [completion] });
    expect(
      advanceTodayRewards(initialTodayRewardState, done, {
        openedReviewAt,
        resolvedRequestIds,
        watchedRunIds,
      }).reward,
    ).toBeNull();
    expect(transition(open, done).reward).toBeNull();
    expect(
      transition(open, { ...done, day: "2026-12-07" }, { openedReviewAt, watchedRunIds }).reward,
    ).toBeNull();
  });

  it("rewards an exact watched run once and never infers a finish from a disappearing row", () => {
    const previous = snapshot([running]);
    const done = snapshot([finished]);
    const other = snapshot([{ ...finished, chat: { ...chat, environmentId: "millie" } }]);
    expect(transition(previous, other, { watchedRunIds }).reward).toBeNull();
    expect(transition(previous, snapshot([]), { watchedRunIds }).reward).toBeNull();
    expect(
      transition(previous, { ...done, unavailable: ["Elora"] }, { watchedRunIds }).reward,
    ).toBeNull();
    const result = transition(previous, done, { watchedRunIds });
    expect(result.reward?.messages).toEqual(["Watched run finished!"]);
    const repeated = advanceTodayRewards(result.state, previous, { watchedRunIds });
    expect(advanceTodayRewards(repeated.state, done, { watchedRunIds }).reward).toBeNull();
  });

  it("rewards 100% when the watched finish completed the day against a stable denominator", () => {
    const open = snapshot([running], { dayProgress: { done: 2, total: 3 } });
    const done = snapshot([finished], { dayProgress: { done: 3, total: 3 } });
    expect(transition(open, done, { watchedRunIds }).reward?.messages).toEqual([
      "Today’s jobs are 100% done!",
    ]);
    expect(
      transition(open, { ...done, dayProgress: { done: 2, total: 2 } }, { watchedRunIds }).reward
        ?.milestone,
    ).toBe(false);
    expect(
      transition(
        open,
        { ...done, rows: [{ ...finished, countsTowardDay: false }] },
        { watchedRunIds },
      ).reward?.milestone,
    ).toBe(false);
    expect(
      transition({ ...open, dayProgress: { done: 1, total: 3 } }, done, { watchedRunIds }).reward
        ?.milestone,
    ).toBe(false);
  });

  it("requires an intentional card open followed by a matching persisted answer", () => {
    const before = snapshot([review, waiting]);
    const after = snapshot([waiting], { reviewCompletions: [completion] });
    expect(transition(before, after).reward).toBeNull();
    expect(
      transition(before, after, { openedReviewAt: new Map([["another card", opened]]) }).reward,
    ).toBeNull();
    expect(
      transition(before, after, {
        openedReviewAt: new Map([[completion.id, `${day}T20:00:00Z`]]),
      }).reward,
    ).toBeNull();
    expect(transition(before, snapshot([review, waiting]), { openedReviewAt }).reward).toBeNull();
    const result = transition(before, after, { openedReviewAt });
    expect(result.reward?.messages).toEqual(["Answer saved!"]);
    const reopened = advanceTodayRewards(result.state, before, { openedReviewAt });
    expect(advanceTodayRewards(reopened.state, after, { openedReviewAt }).reward).toBeNull();
  });

  it("credits the client and empty Needs you milestones to the qualifying final answer", () => {
    const open = snapshot([review], { reviewProgress: [{ client, start: 3, answered: 2 }] });
    const done = snapshot([], {
      reviewProgress: [{ client, start: 3, answered: 3 }],
      reviewCompletions: [completion],
      unavailable: ["Millie’s background jobs"],
    });
    expect(transition(open, done, { openedReviewAt }).reward).toMatchObject({
      messages: ["All caught up!", "New Hope answers cleared!"],
      milestone: true,
    });
    expect(
      transition(open, { ...done, needsComplete: false }, { openedReviewAt }).reward,
    ).toMatchObject({
      messages: ["New Hope answers cleared!"],
      milestone: true,
    });
    expect(
      transition({ ...open, rows: [review, waiting] }, done, { openedReviewAt }).reward?.messages,
    ).toEqual(["New Hope answers cleared!"]);
  });

  it("does not reward a lost review source or use its recovery as a previous observation", () => {
    const open = snapshot([review]);
    const done = snapshot([], { reviewCompletions: [completion] });
    const lost = { ...done, unavailable: ["Dragon Review"] };
    const down = transition(open, lost, { openedReviewAt });
    expect(down.reward).toBeNull();
    expect(advanceTodayRewards(down.state, done, { openedReviewAt }).reward).toBeNull();
  });

  it("waits for every card when the same client has multiple source spellings", () => {
    const firstClient = "New Hope, LLC";
    const secondClient = "New Hope LLC";
    const first = { ...review, client: firstClient };
    const second = {
      ...review,
      id: "review:other-card",
      client: secondClient,
      review: { id: "other-card", version: "1", facts: [], choices: [] },
    };
    const firstProgress = { client: firstClient, start: 1, answered: 0 };
    const secondProgress = { client: secondClient, start: 1, answered: 0 };
    const progress = [firstProgress, secondProgress];
    const next = snapshot([second], {
      reviewProgress: [{ ...firstProgress, answered: 1 }, secondProgress],
      reviewCompletions: [{ ...completion, client: firstClient }],
    });
    expect(
      transition(snapshot([first, second], { reviewProgress: progress }), next, { openedReviewAt })
        .reward?.messages,
    ).toEqual(["Answer saved!"]);
  });

  it("waits for the exact waiting request to disappear after confirmed UI resolution", () => {
    const open = snapshot([waiting]);
    const done = snapshot([]);
    expect(transition(open, done).reward).toBeNull();
    expect(transition(open, open, { resolvedRequestIds }).reward).toBeNull();
    expect(
      transition(open, done, {
        resolvedRequestIds: new Set([resolvedRequestKey("millie", "thread", "request-1")]),
      }).reward,
    ).toBeNull();
    expect(
      transition(open, snapshot([{ ...waiting, requestId: "request-2" }]), { resolvedRequestIds })
        .reward?.messages,
    ).toEqual(["Waiting chat cleared!"]);
    expect(transition(open, done, { resolvedRequestIds }).reward?.messages).toEqual([
      "All caught up!",
    ]);
    const lateReceipt = transition(open, done);
    expect(
      advanceTodayRewards(lateReceipt.state, done, { resolvedRequestIds }).reward?.messages,
    ).toEqual(["All caught up!"]);
  });

  it("does not count a disconnected waiting chat as a clear or retain an old empty-list milestone", () => {
    const open = snapshot([waiting]);
    const done = snapshot([]);
    const disconnected = { ...done, connectedEnvironmentIds: new Set<string>() };
    const lost = transition(open, disconnected, { resolvedRequestIds });
    expect(lost.reward).toBeNull();
    expect(advanceTodayRewards(lost.state, done, { resolvedRequestIds }).reward).toBeNull();

    const earlyClear = transition(open, done);
    const newNeed = advanceTodayRewards(earlyClear.state, snapshot([review]), {});
    expect(
      advanceTodayRewards(newNeed.state, done, { resolvedRequestIds }).reward?.messages,
    ).toEqual(["Waiting chat cleared!"]);
  });

  it("never praises All caught up while Connect triage items still need Christine", () => {
    const open = snapshot([waiting], { triageNeedsCount: 4 });
    const done = snapshot([], { triageNeedsCount: 4 });
    const result = transition(open, done, { resolvedRequestIds });
    expect(result.reward?.messages).toEqual(["Waiting chat cleared!"]);
    expect(result.reward?.messages).not.toContain("All caught up!");
  });
});

describe("Today hatches", () => {
  it("only recognizes a live transition from a known locked egg", () => {
    const starter = { id: "egg", hatchedOn: day, progress: null } as const;
    const clover = { id: "clover", hatchedOn: null, progress: null } as const;
    const before = {
      revision: 5,
      selected: "egg",
      dragons: [starter, clover],
    } satisfies TodayCollection;
    const after = {
      ...before,
      revision: 6,
      dragons: [
        starter,
        { ...clover, hatchedOn: day },
        { id: "ripple", hatchedOn: day, progress: null },
      ],
    } satisfies TodayCollection;

    expect(newlyHatchedDragons(undefined, after)).toEqual([]);
    expect(newlyHatchedDragons(before, after)).toEqual(["clover"]);
    expect(newlyHatchedDragons(after, after)).toEqual([]);
    expect(newlyHatchedDragons(before, { ...after, revision: 4 })).toEqual([]);
  });
});
