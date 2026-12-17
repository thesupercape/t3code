import type { ScopedProjectRef, ThreadId } from "@t3tools/contracts";
import { create } from "zustand";
import { useUiStateStore } from "./uiStateStore";

export type SectionLinkTarget = ScopedProjectRef & {
  sectionId: string | null;
  threadId?: ThreadId;
  parentSectionId?: string | undefined;
  showInDrawer?: boolean;
  // A navigation reveal names the exact row, which may sit under parent chats; the sidebar
  // centers that row itself. The top-level row opens the section's Settled list when it is there.
  rowThreadKey?: string;
  rootThreadId?: ThreadId;
};

export const useSectionLinkStore = create<{
  target: SectionLinkTarget | null;
  shouldScroll: boolean;
}>(() => ({
  target: null,
  shouldScroll: false,
}));

export function revealSection(
  target: SectionLinkTarget,
  options?: { readonly scroll?: boolean | undefined },
) {
  const ui = useUiStateStore.getState();
  // "All environments" already lists the target, so keep the user's choice.
  if (ui.sidebarEnvironmentScopeId !== "all") ui.setSidebarEnvironmentScopeId(target.environmentId);
  ui.setSidebarProjectScopeKeys([]);
  // Always allocate a fresh target object so one-shot reveal effects fire once per explicit click.
  // Scrolling is opt-in: only the user's own jump (Show in sidebar, Go to section) scrolls.
  useSectionLinkStore.setState({
    target: { ...target },
    shouldScroll: options?.scroll === true,
  });
}
