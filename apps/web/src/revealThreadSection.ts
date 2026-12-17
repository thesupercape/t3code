import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { revealSection } from "./sectionLinkStore";
import { readProject } from "./state/entities";

export function revealThreadSection(
  thread: EnvironmentThreadShell,
  projectOverride?: EnvironmentProject | null,
) {
  const { environmentId, projectId, sectionId } = thread;
  if (!sectionId) {
    revealSection(
      {
        environmentId,
        projectId,
        sectionId: null,
        threadId: thread.id,
        showInDrawer: true,
      },
      { scroll: true },
    );
    return;
  }
  const project = projectOverride ?? readProject({ environmentId, projectId });
  const section = project?.sections?.find((entry) => entry.id === sectionId);
  revealSection(
    {
      environmentId,
      projectId,
      sectionId,
      ...(section?.parentSectionId ? { parentSectionId: section.parentSectionId } : {}),
      threadId: thread.id,
      showInDrawer: true,
    },
    { scroll: true },
  );
}
