import { useState } from "react";
import { useAtomValue } from "@effect/atom-react";
import { createFileRoute } from "@tanstack/react-router";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import {
  WS_METHODS,
  type TodayCollection,
  type TodayPreferences,
  type TodayPreferencesChange,
} from "@t3tools/contracts";
import { isElectron } from "../env";
import { TodayPage } from "../components/today/TodayPage";
import { waitingRow } from "../components/today/todayLogic";
import { resolveWaitingOnYou } from "../components/sidebar/waitingOnYou.logic";
import { HostedEmptyState } from "../components/HostedEmptyState";
import { useNowMinute } from "../hooks/useNowMinute";
import { connectionAtomRuntime } from "../connection/runtime";
import { useProjects, useVisibleThreadShells } from "../state/entities";
import { useEnvironments, usePrimaryEnvironmentId } from "../state/environments";
import { useAtomCommand } from "../state/use-atom-command";
import { useEnvironmentQuery } from "../state/query";

const today = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "today",
  tag: WS_METHODS.todayView,
  idleTtlMs: 0,
});

const openReview = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "today-open-review",
  tag: WS_METHODS.todayOpenReview,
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

function TodayRoute() {
  const { authGateState } = Route.useRouteContext();
  const { environments, isReady } = useEnvironments();
  const now = Date.parse(useNowMinute() + ":00Z");
  const primary = usePrimaryEnvironmentId();
  const canOpenReview = useAtomValue(openReview.permissionAtom(primary));
  const open = useAtomCommand(openReview);
  const canSetPreferences = useAtomValue(setPreferences.permissionAtom(primary));
  const save = useAtomCommand(setPreferences);
  const [saved, setSaved] = useState<ReadonlyMap<string, SavedToday>>(() => new Map());
  const environment = environments.find((item) => item.environmentId === primary);
  const projects = useProjects();
  const threads = useVisibleThreadShells();
  const query = useEnvironmentQuery(primary ? today({ environmentId: primary, input: {} }) : null);
  const connected = new Set<string>(
    environments
      .filter((entry) => entry.connection.phase === "connected")
      .map((entry) => entry.environmentId),
  );
  if (authGateState.status === "hosted-static" && isReady && environments.length === 0)
    return <HostedEmptyState />;
  const rows = [
    ...resolveWaitingOnYou(projects, threads).map(waitingRow),
    ...(query.data?.entries ?? []).filter(
      (row) =>
        !row.id.startsWith("remote-waiting:") ||
        !row.chat ||
        !connected.has(row.chat.environmentId),
    ),
  ];
  const unavailable = new Set(query.data?.unavailable ?? []);
  if (
    query.error ||
    (environment && !connected.has(environment.environmentId) && !query.isPending)
  ) {
    unavailable.add(environment?.label.includes("Millie") ? "Millie" : "Elora");
  }
  const snapshot = query.data;
  const local = primary ? saved.get(primary) : undefined;
  const preferences =
    local && local.preferences.revision > (snapshot?.preferences?.revision ?? -1)
      ? local.preferences
      : snapshot?.preferences;
  const collection = newerCollection(snapshot?.collection, local?.collection);
  const changePreferences = async (change: TodayPreferencesChange) => {
    if (!primary || !canSetPreferences || !connected.has(primary)) return;
    const result = await save({ environmentId: primary, input: change });
    if (result._tag !== "Success" || !result.value) return;
    const preferences = result.value;
    setSaved((previous) => {
      const current = previous.get(primary);
      return new Map(previous).set(primary, {
        preferences:
          current && current.preferences.revision > preferences.revision
            ? current.preferences
            : preferences,
        collection: newerCollection(current?.collection, preferences.collection),
      });
    });
    return preferences;
  };
  return (
    <TodayPage
      key={primary}
      rows={rows}
      projects={projects}
      threads={threads}
      unavailable={[...unavailable]}
      connected={connected}
      loading={!isReady || query.isPending || (!!primary && !query.error && !query.data)}
      now={now}
      progress={
        snapshot
          ? {
              ...snapshot,
              ...(preferences ? { preferences } : {}),
              ...(collection ? { collection } : {}),
            }
          : undefined
      }
      {...(canSetPreferences && primary && connected.has(primary)
        ? {
            onPreferencesChange: async (change) => Boolean(await changePreferences(change)),
            ...(!query.isPending && !query.error && snapshot
              ? {
                  onClaimHatch: async (dragon) =>
                    (await changePreferences({ action: "claimHatch", dragon }))?.claimedHatch ===
                    dragon,
                }
              : {}),
          }
        : {})}
      {...(isElectron && canOpenReview && primary && !unavailable.has("Dragon Review")
        ? {
            openReview: async () => {
              const result = await open({ environmentId: primary, input: {} });
              return result._tag === "Success" && result.value;
            },
          }
        : {})}
    />
  );
}

export const Route = createFileRoute("/_chat/")({ component: TodayRoute });
