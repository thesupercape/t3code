import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { useSectionLinkStore } from "./sectionLinkStore";
import { readProject } from "./state/entities";
import { useUiStateStore } from "./uiStateStore";

export function revealThreadSection(thread: EnvironmentThreadShell) {
  const { environmentId, projectId, sectionId } = thread;
  if (!sectionId) return;
  const project = readProject({ environmentId, projectId });
  const section = project?.sections?.find((entry) => entry.id === sectionId);
  if (!section) return;
  const ui = useUiStateStore.getState();
  ui.setSidebarEnvironmentScopeId(environmentId);
  ui.setSidebarProjectScopeKeys([]);
  useSectionLinkStore.setState({
    target: {
      environmentId,
      projectId,
      sectionId,
      parentSectionId: section.parentSectionId,
      threadId: thread.id,
    },
  });
}
