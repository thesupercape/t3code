import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { revealSection } from "./sectionLinkStore";
import { readProject } from "./state/entities";

export function revealThreadSection(thread: EnvironmentThreadShell) {
  const { environmentId, projectId, sectionId } = thread;
  if (!sectionId) return;
  const project = readProject({ environmentId, projectId });
  const section = project?.sections?.find((entry) => entry.id === sectionId);
  if (!section) return;
  revealSection({
    environmentId,
    projectId,
    sectionId,
    parentSectionId: section.parentSectionId,
    threadId: thread.id,
    showInDrawer: true,
  });
}
