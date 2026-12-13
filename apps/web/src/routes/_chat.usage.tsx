import { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { createFileRoute } from "@tanstack/react-router";

import { UsagePage } from "../components/usage/UsagePage";
import { ClientUsagePage } from "../components/usage/ClientUsagePage";

export const Route = createFileRoute("/_chat/usage")({
  validateSearch: (
    search,
  ): {
    clients?: boolean;
    environmentId?: EnvironmentId;
    projectId?: ProjectId;
    sectionId?: string;
  } => ({
    ...(search.clients === true ? { clients: true } : {}),
    ...(typeof search.environmentId === "string" && search.environmentId.trim()
      ? { environmentId: EnvironmentId.make(search.environmentId) }
      : {}),
    ...(typeof search.projectId === "string" && search.projectId.trim()
      ? { projectId: ProjectId.make(search.projectId) }
      : {}),
    ...(typeof search.sectionId === "string" ? { sectionId: search.sectionId } : {}),
  }),
  component: UsageRoute,
});

function UsageRoute() {
  const search = Route.useSearch();
  return search.clients ? <ClientUsagePage {...search} /> : <UsagePage />;
}
