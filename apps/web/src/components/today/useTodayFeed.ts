import { useEffect, useState } from "react";
import { useAtomValue } from "@effect/atom-react";
import { createEnvironmentRpcCommand } from "@t3tools/client-runtime/state/runtime";
import {
  WS_METHODS,
  type TodayCollection,
  type TodayPreferences,
  type TodayPreferencesChange,
  type TodaySnapshot,
} from "@t3tools/contracts";
import { isElectron } from "../../env";
import type { TodayPageProps } from "./TodayPage";
import {
  readCachedTodaySnapshot,
  todayDay,
  waitingRow,
  writeCachedTodaySnapshot,
} from "./todayLogic";
import { resolveWaitingOnYou } from "../sidebar/waitingOnYou.logic";
import { useNowMinute } from "../../hooks/useNowMinute";
import { connectionAtomRuntime } from "../../connection/runtime";
import { useProjects, useVisibleThreadShells } from "../../state/entities";
import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { useAtomCommand } from "../../state/use-atom-command";
import { useEnvironmentQuery } from "../../state/query";

import { todayViewAtomFamily } from "./todayViewAtom";

const LAST_TODAY_ENV_KEY = "t3code:today-last-env:v1";

function readLastTodayEnvironmentId(): string | null {
  try {
    if (typeof localStorage === "undefined") return null;
    return localStorage.getItem(LAST_TODAY_ENV_KEY);
  } catch {
    return null;
  }
}

function writeLastTodayEnvironmentId(environmentId: string): void {
  try {
    if (typeof localStorage === "undefined") return;
    localStorage.setItem(LAST_TODAY_ENV_KEY, environmentId);
  } catch {
    // Ignore storage errors.
  }
}

const today = todayViewAtomFamily;

const openReview = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "today-open-review",
  tag: WS_METHODS.todayOpenReview,
});

const triage = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "today-change-triage",
  tag: WS_METHODS.todayChangeTriage,
});
const markTriageSeen = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "today-mark-triage-seen",
  tag: WS_METHODS.todayMarkTriageSeen,
});
const setPreferences = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "today-set-preferences",
  tag: WS_METHODS.todaySetPreferences,
});

type SavedToday = {
  preferences: TodayPreferences;
  collection: TodayCollection | undefined;
};

function newerCollection(first: TodayCollection | undefined, second: TodayCollection | undefined) {
  return second && second.revision > (first?.revision ?? -1) ? second : first;
}

export function useTodayFeed(): TodayPageProps {
  const { environments, isReady } = useEnvironments();
  const now = Date.parse(useNowMinute() + ":00Z");
  const day = todayDay(now);
  const primary = usePrimaryEnvironmentId();
  const cacheEnvId = primary ?? readLastTodayEnvironmentId();
  const canOpenReview = useAtomValue(openReview.permissionAtom(primary));
  const open = useAtomCommand(openReview);
  const canChange = useAtomValue(triage.permissionAtom(primary));
  const change = useAtomCommand(triage);
  const canMarkSeen = useAtomValue(markTriageSeen.permissionAtom(primary));
  const recordSeen = useAtomCommand(markTriageSeen);
  const canSetPreferences = useAtomValue(setPreferences.permissionAtom(primary));
  const save = useAtomCommand(setPreferences);
  const [saved, setSaved] = useState<ReadonlyMap<string, SavedToday>>(() => new Map());
  const environment = environments.find((item) => item.environmentId === primary);
  const projects = useProjects();
  const threads = useVisibleThreadShells();
  const query = useEnvironmentQuery(primary ? today({ environmentId: primary, input: {} }) : null);
  const cached = cacheEnvId ? readCachedTodaySnapshot(cacheEnvId, day) : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Persists the last good Today snapshot to localStorage so Today opens immediately on reload.
  useEffect(() => {
    if (!primary) return;
    writeLastTodayEnvironmentId(primary);
    if (query.data) {
      writeCachedTodaySnapshot(primary, day, query.data, Date.now());
    }
  }, [primary, day, query.data]);

  const connected = new Set<string>(
    environments
      .filter((entry) => entry.connection.phase === "connected")
      .map((entry) => entry.environmentId),
  );

  const snapshot: TodaySnapshot | undefined = query.data ?? cached?.snapshot;
  const hasSnapshot = snapshot !== undefined;
  // Stream atoms stay pending between emissions, including after a successful snapshot.
  const hasLiveSnapshot = query.isSuccess && query.data != null;
  const rows = [
    ...resolveWaitingOnYou(projects, threads).map(waitingRow),
    ...(snapshot?.entries ?? []).filter(
      (row) =>
        !row.id.startsWith("remote-waiting:") ||
        !row.chat ||
        !connected.has(row.chat.environmentId),
    ),
  ];
  const unavailable = new Set(snapshot?.unavailable ?? []);
  if (query.error || (environment && !connected.has(environment.environmentId) && hasSnapshot)) {
    unavailable.add(environment?.label.includes("Millie") ? "Millie" : "Mavis");
  }
  const local = primary ? saved.get(primary) : undefined;
  const preferences =
    local && local.preferences.revision > (snapshot?.preferences?.revision ?? -1)
      ? local.preferences
      : snapshot?.preferences;
  const collection = newerCollection(snapshot?.collection, local?.collection);
  const mergedProgress = snapshot
    ? {
        ...snapshot,
        ...(preferences ? { preferences } : {}),
        ...(collection ? { collection } : {}),
      }
    : undefined;
  const updatedAt = query.data?.updatedAt ?? cached?.updatedAt ?? null;
  const refreshing =
    hasSnapshot && (!isReady || query.data?.refreshing === true || !hasLiveSnapshot);
  const loading = !hasSnapshot && (!isReady || query.isPending || (!!primary && !query.error));

  const reloadTriage = async () => {
    if (!primary || !canChange || !connected.has(primary)) {
      query.refresh();
      return false;
    }
    const result = await change({ environmentId: primary, input: { action: "reload" } });
    if (!hasLiveSnapshot) query.refresh();
    return result._tag === "Success" && result.value?.status === "checked";
  };

  const changePreferences = async (change: TodayPreferencesChange) => {
    if (!primary || !canSetPreferences || !connected.has(primary)) return;
    const result = await save({ environmentId: primary, input: change });
    if (result._tag !== "Success" || !result.value) return;
    const nextPreferences = result.value;
    setSaved((previous) => {
      const current = previous.get(primary);
      return new Map(previous).set(primary, {
        preferences:
          current && current.preferences.revision > nextPreferences.revision
            ? current.preferences
            : nextPreferences,
        collection: newerCollection(current?.collection, nextPreferences.collection),
      });
    });
    if (mergedProgress) {
      writeCachedTodaySnapshot(
        primary,
        day,
        {
          ...mergedProgress,
          preferences: {
            revision: nextPreferences.revision,
            pins: nextPreferences.pins,
            dragon: nextPreferences.dragon,
          },
          ...(nextPreferences.collection ? { collection: nextPreferences.collection } : {}),
        },
        Date.now(),
      );
    }
    return nextPreferences;
  };
  return {
    rows: rows.filter((row) => !row.triage),
    projects,
    threads,
    unavailable: [...unavailable],
    connected,
    loading,
    refreshing,
    updatedAt,
    liveReady: hasLiveSnapshot,
    reloadTriage,
    ...(primary &&
    hasLiveSnapshot &&
    !query.error &&
    canChange &&
    connected.has(primary) &&
    !unavailable.has("Connect")
      ? {
          changeTriage: async (input: import("@t3tools/contracts").TriageChange) => {
            const result = await change({ environmentId: primary, input });
            return result._tag === "Success" ? result.value : null;
          },
        }
      : {}),
    ...(primary && hasLiveSnapshot && !query.error && canMarkSeen && connected.has(primary)
      ? {
          markTriageSeen: async (itemIds: readonly string[]) => {
            const result = await recordSeen({
              environmentId: primary,
              input: { itemIds: [...itemIds] },
            });
            return result._tag === "Success" && result.value;
          },
        }
      : {}),
    now,
    progress: mergedProgress,
    ...(canSetPreferences && primary && connected.has(primary)
      ? {
          onPreferencesChange: async (change) => Boolean(await changePreferences(change)),
          ...(hasLiveSnapshot && !query.error && snapshot
            ? {
                onClaimHatch: async (dragon) =>
                  (await changePreferences({ action: "claimHatch", dragon }))?.claimedHatch ===
                  dragon,
              }
            : {}),
        }
      : {}),
    ...(isElectron && canOpenReview && primary && !unavailable.has("Dragon Review")
      ? {
          openReview: async () => {
            const result = await open({ environmentId: primary, input: {} });
            return result._tag === "Success" && result.value;
          },
        }
      : {}),
  };
}
