import type { ScopedProjectRef, ThreadId } from "@t3tools/contracts";
import { create } from "zustand";
import { useUiStateStore } from "./uiStateStore";

type SectionTarget = ScopedProjectRef & {
  sectionId: string | null;
  threadId?: ThreadId;
  parentSectionId?: string | undefined;
  showInDrawer?: boolean;
};

export const useSectionLinkStore = create<{
  target: SectionTarget | null;
  shouldScroll: boolean;
}>(() => ({
  target: null,
  shouldScroll: false,
}));

export function revealSection(
  target: SectionTarget,
  options?: { readonly scroll?: boolean | undefined },
) {
  const ui = useUiStateStore.getState();
  ui.setSidebarEnvironmentScopeId(target.environmentId);
  ui.setSidebarProjectScopeKeys([]);
  // Always allocate a fresh target object so one-shot reveal effects fire once per explicit click.
  // Scrolling is strictly opt-in so passive route/search/deep-link reveals never yank the sidebar.
  useSectionLinkStore.setState({
    target: { ...target },
    shouldScroll: options?.scroll === true,
  });
}
