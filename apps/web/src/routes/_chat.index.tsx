import { createFileRoute } from "@tanstack/react-router";
import { HostedEmptyState } from "../components/HostedEmptyState";
import { TodayPage } from "../components/today/TodayPage";
import { useTodayFeed } from "../components/today/useTodayFeed";
import { useEnvironments } from "../state/environments";

function TodayRoute() {
  const { authGateState } = Route.useRouteContext();
  const { environments, isReady } = useEnvironments();
  const feed = useTodayFeed();
  if (authGateState.status === "hosted-static" && isReady && environments.length === 0)
    return <HostedEmptyState />;
  return <TodayPage {...feed} />;
}

export const Route = createFileRoute("/_chat/")({ component: TodayRoute });
