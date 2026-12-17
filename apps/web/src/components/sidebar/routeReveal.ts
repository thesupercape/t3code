import type { VisibleThreadListThread } from "@t3tools/client-runtime/state/thread-list";
import { useStableCallback } from "../../hooks/useStableCallback";

// AppSidebarLayout owns this so drawer and Settings remounts preserve the chosen project scope.
// Only route changes may widen that scope; scroll position is lost on remount.
// Leaving Settings commits the router's location before its matches, briefly hiding thread params.
// Ignore null keys so the same thread does not look new during that gap.
export interface SidebarRouteReveal {
  observedKey: string | null;
  pendingKey: string | null;
  // A draft's first send names its thread without navigating; the user is not looking for it.
  pendingInPlace?: boolean;
}

function pendingSidebarRouteReveal(
  reveal: SidebarRouteReveal,
  routeKey: string | null,
  inPlace = false,
): string | null {
  if (routeKey === null) return null;
  if (reveal.observedKey !== routeKey) {
    reveal.observedKey = routeKey;
    reveal.pendingKey = routeKey;
    reveal.pendingInPlace = inPlace;
  }
  return reveal.pendingKey;
}

function completeSidebarRouteReveal(reveal: SidebarRouteReveal): void {
  reveal.pendingKey = null;
}

// The sidebar never scrolls or snaps on its own when a route opens or remounts;
// the user keeps their scroll position and can ask for "Show in sidebar" when they want it.
export function useActiveRowReveal(
  reveal: SidebarRouteReveal,
  routeKey: string | null,
  inPlace = false,
) {
  pendingSidebarRouteReveal(reveal, routeKey, inPlace);
  completeSidebarRouteReveal(reveal);
  return useStableCallback(
    (_row: HTMLElement | null, _rowKey: string): (() => void) | undefined => undefined,
  );
}

type RevealableThread = VisibleThreadListThread;

// Opening a chat via a link, go-to, or history never silently widens the user's sidebar scope
// or snaps their scroll position; explicit "Show in sidebar" handles scope widening on demand.
export function resolveSidebarRouteReveal<T extends RevealableThread>(input: {
  readonly reveal: SidebarRouteReveal;
  readonly routeKey: string | null;
  readonly routeKeyInPlace: boolean;
  readonly isSearching: boolean;
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly findThread: (key: string) => T | undefined;
}): { readonly pendingKey: string | null; readonly widensScope: boolean } {
  const { reveal, routeKey } = input;
  pendingSidebarRouteReveal(reveal, routeKey, input.routeKeyInPlace);
  completeSidebarRouteReveal(reveal);
  return { pendingKey: null, widensScope: false };
}
