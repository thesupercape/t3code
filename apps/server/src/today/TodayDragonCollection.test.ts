// @effect-diagnostics nodeBuiltinImport:off -- Exercise the real persistence code in a test-owned directory.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type { TodayCollection, TodayDragon, TodayPreferences } from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import {
  claimDragonHatch,
  refreshDragonCollection,
  selectTodayDragon,
} from "./TodayDragonCollection.ts";
import type { DragonReceipt } from "./TodayDragonWork.ts";
import { readTodayPreferences, saveTodayPreferences } from "./TodayPreferences.ts";

const firstView = Date.parse("2026-12-06T23:00:00Z");
const earlier = firstView - 4 * 24 * 60 * 60_000;
const nextView = firstView + 30_000;
const preferences = { revision: 0, pins: [], dragon: "egg" } satisfies TodayPreferences;

function receipts(prefix: string, count: number, at: number): DragonReceipt[] {
  return Array.from({ length: count }, (_, index) => [
    prefix + index,
    DateTime.formatIso(DateTime.makeUnsafe(at)),
  ]);
}

function dragon(collection: TodayCollection, id: TodayDragon) {
  return collection.dragons.find((entry) => entry.id === id);
}

function directory() {
  return NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-today-dragons-"));
}

it("credits past desk and chat work silently and preserves partial progress through a reload", async () => {
  const stateDir = await directory();
  const collection = await refreshDragonCollection(
    stateDir,
    preferences,
    {
      answers: receipts("past-answer", 73, earlier),
      finished: receipts("past-finished", 5, earlier),
      chats: receipts("past-chat", 250, earlier),
    },
    firstView,
  );
  expect(collection.dragons.filter((entry) => entry.hatchedOn).map((entry) => entry.id)).toEqual([
    "egg",
    "lavender",
    "clover",
    "ripple",
  ]);
  expect(dragon(collection, "clover")?.hatchedOn).toBe("2026-12-02");
  expect(dragon(collection, "ember")?.progress).toEqual({ metric: "answers", done: 73, total: 80 });
  expect(dragon(collection, "honey")?.progress).toEqual({ metric: "finished", done: 5, total: 13 });
  expect(dragon(collection, "pebble")?.progress).toEqual({ metric: "chats", done: 0, total: 125 });
  expect(await claimDragonHatch(stateDir, preferences, "clover", firstView)).toBe(false);
  expect(await claimDragonHatch(stateDir, preferences, "ripple", firstView)).toBe(false);

  // An empty source after a restart must do nothing, as must repeated answer revisions.
  expect(await refreshDragonCollection(stateDir, preferences, {}, nextView)).toEqual(collection);
  expect(
    await refreshDragonCollection(
      stateDir,
      preferences,
      { answers: receipts("past-answer", 73, nextView) },
      nextView,
    ),
  ).toEqual(collection);
  expect((await NodeFSP.stat(NodePath.join(stateDir, "today-dragons.json"))).mode & 0o777).toBe(
    0o600,
  );
});

it("hatches at exact verified thresholds and claims a new hatch only once across devices", async () => {
  const stateDir = await directory();
  await refreshDragonCollection(
    stateDir,
    preferences,
    {
      answers: receipts("past", 73, earlier),
      finished: receipts("past-finished", 5, earlier),
      chats: receipts("past-chat", 250, earlier),
    },
    firstView,
  );
  const sixAnswers = receipts("new", 6, nextView);
  const nearly = await refreshDragonCollection(
    stateDir,
    preferences,
    { answers: sixAnswers, finished: receipts("new-finished", 7, nextView) },
    nextView,
  );
  expect(dragon(nearly, "ember")?.progress?.done).toBe(79);
  expect(dragon(nearly, "honey")?.progress?.done).toBe(12);
  expect(await claimDragonHatch(stateDir, preferences, "ember", nextView)).toBe(false);
  const hatched = await refreshDragonCollection(
    stateDir,
    preferences,
    {
      answers: receipts("new", 7, nextView),
      finished: receipts("new-finished", 8, nextView),
      chats: [...receipts("new-chat", 125, nextView), ...receipts("delayed-history", 20, earlier)],
    },
    nextView,
  );
  for (const id of ["ember", "honey", "pebble"] as const) {
    expect(dragon(hatched, id)?.hatchedOn).toBe("2026-12-06");
  }
  const claims = await Promise.all([
    claimDragonHatch(stateDir, preferences, "ember", nextView),
    claimDragonHatch(stateDir, preferences, "ember", nextView),
  ]);
  expect(claims).toEqual([true, false]);
  await refreshDragonCollection(stateDir, preferences, {}, nextView + 30_000);
  expect(await claimDragonHatch(stateDir, preferences, "ember", nextView + 30_000)).toBe(false);
  expect(await claimDragonHatch(stateDir, preferences, "honey", nextView + 90_001)).toBe(false);
});

it("migrates the old choice and saves a new active dragon while keeping rollback preferences readable", async () => {
  const stateDir = await directory();
  const legacy = await saveTodayPreferences(stateDir, { action: "dragon", dragon: "lavender" }, []);
  const collection = await refreshDragonCollection(
    stateDir,
    legacy,
    {
      answers: receipts("past", 73, earlier),
    },
    firstView,
  );
  expect(collection.selected).toBe("lavender");
  expect(await selectTodayDragon(stateDir, legacy, "ember", firstView)).toBe(null);
  const selected = await selectTodayDragon(stateDir, legacy, "clover", firstView);
  expect(selected?.selected).toBe("clover");
  expect(await refreshDragonCollection(stateDir, legacy, {}, nextView)).toEqual(selected);
  expect((await readTodayPreferences(stateDir)).dragon).toBe("lavender");
});

it("credits each client marked Fine once across concurrent updates", async () => {
  const stateDir = await directory();
  const legacy = {
    ...preferences,
    pins: [{ key: "previous", name: "Previous", color: "green" as const }],
  };
  const initial = await refreshDragonCollection(stateDir, legacy, {}, firstView);
  expect(dragon(initial, "fig")?.progress?.done).toBe(1);
  const updates = await Promise.all(
    ["a", "a", "b"].map((key) => refreshDragonCollection(stateDir, legacy, {}, nextView, key)),
  );
  expect(dragon(updates[1]!, "fig")?.progress?.done).toBe(2);
  expect(dragon(updates[2]!, "fig")?.hatchedOn).toBe("2026-12-06");
  expect((await refreshDragonCollection(stateDir, preferences, {}, nextView)).dragons).toEqual(
    updates[2]!.dragons,
  );
});
