/* oxlint-disable effecttsgo/node-builtin-import -- The collection is private local T3 server state. */
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import {
  TodayDragon,
  type TodayCollection,
  type TodayDragonMetric,
  type TodayPreferences,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";
import type { DragonReceipt } from "./TodayDragonWork.ts";
import { centralDay } from "./TodayT3.ts";

type Milestone = {
  id: TodayDragon;
  metric: TodayDragonMetric;
  total: number;
  sinceCollection?: true;
};

const starters = [
  { id: "egg", on: "2026-12-01" },
  { id: "lavender", on: "2026-12-06" },
] as const;
const milestones: readonly Milestone[] = [
  { id: "clover", metric: "answers", total: 20 },
  { id: "ripple", metric: "chats", total: 50 },
  { id: "ember", metric: "answers", total: 80 },
  { id: "honey", metric: "finished", total: 13 },
  { id: "fig", metric: "fine", total: 3 },
  { id: "pebble", metric: "chats", total: 125, sinceCollection: true },
];

const metrics = ["answers", "finished", "fine", "chats"] as const;
export type DragonWork = Partial<Record<TodayDragonMetric, readonly DragonReceipt[]>>;
const Receipt = Schema.Tuple([Schema.String, Schema.String]);
const Source = Schema.Struct({
  receipts: Schema.Array(Receipt),
  observed: Schema.Boolean,
});
const Hatch = Schema.Struct({
  id: TodayDragon,
  on: Schema.String,
  celebrateUntil: Schema.NullOr(Schema.Int),
});
const CollectionState = Schema.Struct({
  version: Schema.Literal(1),
  revision: Schema.Int,
  selected: TodayDragon,
  startedAt: Schema.Int,
  sources: Schema.Struct({ answers: Source, finished: Source, fine: Source, chats: Source }),
  hatches: Schema.Array(Hatch),
});
type CollectionState = typeof CollectionState.Type;

const decode = Schema.decodeUnknownSync(Schema.fromJsonString(CollectionState));
const writes = new Map<string, Promise<unknown>>();
const filename = "today-dragons.json";
const celebrationWindow = 90_000;

function startingCollection(preferences: TodayPreferences, now: number): CollectionState {
  const empty = { receipts: [], observed: false };
  return {
    version: 1,
    revision: 0,
    selected: preferences.dragon === "lavender" ? "lavender" : "egg",
    startedAt: now,
    sources: { answers: empty, finished: empty, fine: empty, chats: empty },
    hatches: starters.map(({ id, on }) => ({ id, on, celebrateUntil: null })),
  };
}

function milestoneReceipts(receipts: readonly DragonReceipt[], goal: Milestone, startedAt: number) {
  return goal.sinceCollection ? receipts.filter(([, at]) => Date.parse(at) >= startedAt) : receipts;
}

function mergeWork(current: CollectionState, work: DragonWork, now: number): CollectionState {
  const sources = { ...current.sources };
  let changed = false;
  const newHatches = [...current.hatches];
  for (const metric of metrics) {
    const observed = work[metric];
    if (!observed) continue;
    const previous = current.sources[metric];
    const receipts = new Map(previous.receipts);
    for (const [id, at] of observed) {
      const time = Date.parse(at);
      if (!id || receipts.has(id) || !Number.isFinite(time) || time > now) continue;
      receipts.set(id, at);
    }
    if (previous.observed && receipts.size === previous.receipts.length) continue;

    const sorted = [...receipts].sort((left, right) => Date.parse(left[1]) - Date.parse(right[1]));
    sources[metric] = { receipts: sorted, observed: true };
    changed = true;
    for (const goal of milestones) {
      if (goal.metric !== metric || newHatches.some((hatch) => hatch.id === goal.id)) continue;
      const receipt = milestoneReceipts(sorted, goal, current.startedAt)[goal.total - 1];
      if (!receipt) continue;
      const hatchedAt = Date.parse(receipt[1]);
      newHatches.push({
        id: goal.id,
        on: centralDay(hatchedAt),
        celebrateUntil:
          previous.observed && hatchedAt >= Math.max(current.startedAt, now - celebrationWindow)
            ? now + celebrationWindow
            : null,
      });
    }
  }
  return changed
    ? { ...current, revision: current.revision + 1, sources, hatches: newHatches }
    : current;
}

function collectionView(current: CollectionState): TodayCollection {
  const saved = new Map(current.hatches.map(({ id, on }) => [id, on]));
  return {
    revision: current.revision,
    selected: current.selected,
    dragons: [
      ...starters.map(({ id, on }) => ({ id, hatchedOn: on, progress: null })),
      ...milestones.map((goal) => {
        const { id, metric, total } = goal;
        const { receipts } = current.sources[metric];
        const hatchedOn = saved.get(id) ?? null;
        return {
          id,
          hatchedOn,
          progress: hatchedOn
            ? null
            : {
                metric,
                done: Math.min(total, milestoneReceipts(receipts, goal, current.startedAt).length),
                total,
              },
        };
      }),
    ],
  };
}

async function usingCollection<T>(
  stateDir: string,
  preferences: TodayPreferences,
  now: number,
  update: (current: CollectionState) => { next: CollectionState; result: T },
): Promise<T> {
  const path = NodePath.join(stateDir, filename);
  const run = async () => {
    let stored: CollectionState | undefined;
    try {
      stored = decode(await NodeFSP.readFile(path, "utf8"));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    const { next, result } = update(stored ?? startingCollection(preferences, now));
    if (next !== stored) {
      const temporary = NodePath.join(stateDir, `.today-dragons-${NodeCrypto.randomUUID()}.json`);
      const file = await NodeFSP.open(temporary, "wx", 0o600);
      try {
        await file.writeFile(JSON.stringify(next) + "\n", "utf8");
        await file.sync();
      } finally {
        await file.close();
      }
      await NodeFSP.rename(temporary, path);
    }
    return result;
  };

  const previous = writes.get(path);
  const pending = previous ? previous.then(run, run) : run();
  writes.set(path, pending);
  try {
    return await pending;
  } finally {
    if (writes.get(path) === pending) writes.delete(path);
  }
}

export function refreshDragonCollection(
  stateDir: string,
  preferences: TodayPreferences,
  work: DragonWork,
  now: number,
  fineClient?: string,
) {
  return usingCollection(stateDir, preferences, now, (current) => {
    const beforeCollection = DateTime.formatIso(DateTime.makeUnsafe(current.startedAt - 1));
    const fine: readonly DragonReceipt[] = current.sources.fine.observed
      ? []
      : preferences.pins
          .filter(({ color, key }) => color === "green" && key !== fineClient)
          .map(({ key }) => [key, beforeCollection]);
    const baseline = mergeWork(current, { ...work, fine }, now);
    const next = fineClient
      ? mergeWork(
          baseline,
          { fine: [[fineClient, DateTime.formatIso(DateTime.makeUnsafe(now))]] },
          now,
        )
      : baseline;
    return { next, result: collectionView(next) };
  });
}

export function selectTodayDragon(
  stateDir: string,
  preferences: TodayPreferences,
  selected: TodayDragon,
  now: number,
) {
  return usingCollection<TodayCollection | null>(stateDir, preferences, now, (current) => {
    if (!current.hatches.some(({ id }) => id === selected)) return { next: current, result: null };
    const next =
      current.selected === selected
        ? current
        : { ...current, selected, revision: current.revision + 1 };
    return { next, result: collectionView(next) };
  });
}

export function claimDragonHatch(
  stateDir: string,
  preferences: TodayPreferences,
  dragon: TodayDragon,
  now: number,
) {
  return usingCollection(stateDir, preferences, now, (current) => {
    const available = current.hatches.some(
      ({ id, celebrateUntil }) => id === dragon && celebrateUntil !== null && now <= celebrateUntil,
    );
    if (!available) return { next: current, result: false };
    const hatches = current.hatches.map((hatch) =>
      hatch.id === dragon ? { ...hatch, celebrateUntil: null } : hatch,
    );
    return { next: { ...current, hatches }, result: true };
  });
}
