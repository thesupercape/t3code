import { useAtomValue } from "@effect/atom-react";
import { createFileRoute } from "@tanstack/react-router";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS } from "@t3tools/contracts";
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

const reviewAnswer = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "today-review-answer",
  tag: WS_METHODS.todayReviewAnswer,
});

function TodayRoute() {
  const { authGateState } = Route.useRouteContext();
  const { environments, isReady } = useEnvironments();
  const now = Date.parse(useNowMinute() + ":00Z");
  const primary = usePrimaryEnvironmentId();
  const canAnswer = useAtomValue(reviewAnswer.permissionAtom(primary));
  const answer = useAtomCommand(reviewAnswer);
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
  return (
    <TodayPage
      rows={rows}
      projects={projects}
      threads={threads}
      unavailable={[...unavailable]}
      connected={connected}
      loading={!isReady || query.isPending || (!!primary && !query.error && !query.data)}
      now={now}
      {...(canAnswer && primary
        ? {
            saveReview: async (input) => {
              const result = await answer({ environmentId: primary, input });
              return result._tag === "Success" ? result.value : "unavailable";
            },
          }
        : {})}
    />
  );
}

export const Route = createFileRoute("/_chat/")({ component: TodayRoute });
