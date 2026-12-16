import type { ScopedProjectRef, ThreadId } from "@t3tools/contracts";
import { create } from "zustand";
import { useUiStateStore } from "./uiStateStore";

type SectionTarget = ScopedProjectRef & {
  sectionId: string;
  threadId?: ThreadId;
  parentSectionId?: string | undefined;
  showInDrawer?: boolean;
};

export const useSectionLinkStore = create<{ target: SectionTarget | null }>(() => ({
  target: null,
}));

export function revealSection(target: SectionTarget) {
  const ui = useUiStateStore.getState();
  ui.setSidebarEnvironmentScopeId(target.environmentId);
  ui.setSidebarProjectScopeKeys([]);
  useSectionLinkStore.setState({ target });
}
