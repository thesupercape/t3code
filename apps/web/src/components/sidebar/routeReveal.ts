import type { ThreadId } from "@t3tools/contracts";
import type { VisibleThreadListThread } from "@t3tools/client-runtime/state/thread-list";
import { useEffect, useReducer, useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { observeResize } from "~/lib/observeResize";

import type { SectionLinkTarget } from "../../sectionLinkStore";

// What going to a chat opens so its row shows: its section (and parent section), the parent
// chats above it and its section's Settled list. Nothing is saved; it lasts while the route stands.
export type SidebarRevealTarget = SectionLinkTarget & {
  readonly threadId: ThreadId;
  readonly rowThreadKey: string;
  readonly rootThreadId: ThreadId;
  readonly expandThreadKeys: readonly string[];
  // False once the user folds the opened section; the reveal then leaves it to its saved state.
  readonly sectionOpen: boolean;
};

// AppSidebarLayout owns this so drawer and Settings remounts keep what the last navigation opened.
// Leaving Settings commits the router's location before its matches, briefly hiding thread params.
// Ignore null keys so the same thread does not look new during that gap.
export interface SidebarRouteReveal {
  observedKey: string | null;
  // Set when the user goes to a chat, spent once its row is centered.
  pendingKey: string | null;
  // A draft's first send names its thread without navigating; the user is not looking for it.
  pendingInPlace?: boolean;
  draftThreadKey?: string | null;
  active?: SidebarRevealTarget | null;
  // A mounted row is waiting for a hidden sheet to open; that wait is not cut short.
  waitingForRow?: boolean;
  // Counts centerings asked for, so the row's ref changes only when a new one is owed.
  arms?: number;
}

// A navigation whose row never mounts (a chat the user's scope filters out) stops waiting, so a
// later background change that happens to list the row cannot scroll the sidebar.
const ROW_MOUNT_GRACE_MS = 3_000;

// Each time the user goes to a chat, by any route, the sidebar opens what hides that chat and
// useActiveRowReveal centers it once. Background updates never change the route, so never scroll.
export function useNavigationReveal(input: {
  readonly reveal: SidebarRouteReveal;
  // The route's identity: a chat's key, a draft or a page. Null during the Settings gap.
  readonly navKey: string | null;
  // The chat the route shows, if any.
  readonly routeThreadKey: string | null;
  readonly resolveTarget: () => SidebarRevealTarget | null;
}) {
  const [, rerender] = useReducer((count: number) => count + 1, 0);
  const { reveal, navKey, routeThreadKey } = input;
  observeSidebarNavigation(reveal, navKey, routeThreadKey, input.resolveTarget);

  // Stable, so rows and sections given these keep their memoized renders.
  // The user folded the section this navigation opened; it goes back to its saved state.
  const dismissSection = useStableCallback(() => {
    const active = reveal.active;
    if (active?.sectionOpen) {
      replaceSidebarReveal(reveal, { ...active, sectionOpen: false });
      rerender();
    }
  });
  // The user folded a parent chat this navigation opened. True when that was the case.
  const collapseParent = useStableCallback((threadKey: string): boolean => {
    const active = reveal.active;
    if (!active?.expandThreadKeys.includes(threadKey)) return false;
    replaceSidebarReveal(reveal, {
      ...active,
      expandThreadKeys: active.expandThreadKeys.filter((key) => key !== threadKey),
    });
    rerender();
    return true;
  });
  // "Show in sidebar": open and center the open chat again.
  const showAgain = useStableCallback(() => {
    if (routeThreadKey === null) return;
    rearmSidebarReveal(reveal, routeThreadKey, input.resolveTarget());
    rerender();
  });
  return { active: reveal.active ?? null, dismissSection, collapseParent, showAgain };
}

// The ref for the open chat's row (the listed row standing for it): it centers that row once per
// navigation and once per mount (the drawer opening, Settings closing). This is the reveal
// 6eadc72c074 made a no-op, now centering instead of stopping at the nearest edge.
export function useActiveRowReveal(reveal: SidebarRouteReveal, activeRowKey: string | null) {
  const [mount] = useState<MountReveal>(() => ({ revealOwed: true }));
  const pendingKey = reveal.pendingKey;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Ends a centering whose row never mounted, so only the user's navigation can scroll.
  useEffect(() => {
    if (pendingKey === null) return;
    const timer = setTimeout(() => {
      if (reveal.pendingKey === pendingKey && reveal.waitingForRow !== true) {
        completeSidebarRouteReveal(reveal);
        spendMountReveal(mount);
      }
    }, ROW_MOUNT_GRACE_MS);
    return () => clearTimeout(timer);
  }, [mount, pendingKey, reveal]);

  // It changes only when a centering is owed, so React calls it again for an already mounted row
  // then, and other renders leave the row alone.
  return rowRevealFor(reveal, mount, activeRowKey, `${reveal.arms ?? 0}:${activeRowKey ?? ""}`);
}

interface MountReveal {
  revealOwed: boolean;
  rowReveal?: { readonly owed: string; readonly ref: RowRevealRef };
}

type RowRevealRef = (row: HTMLElement | null, rowKey: string) => (() => void) | undefined;

function spendMountReveal(mount: MountReveal): void {
  mount.revealOwed = false;
}

// The same ref until `owed` changes, so other renders do not re-render the row's list.
function rowRevealFor(
  reveal: SidebarRouteReveal,
  mount: MountReveal,
  activeRowKey: string | null,
  owed: string,
): RowRevealRef {
  if (mount.rowReveal?.owed !== owed) {
    mount.rowReveal = { owed, ref: newRowReveal(reveal, mount, activeRowKey) };
  }
  return mount.rowReveal.ref;
}

// Returns a ref cleanup while it waits on a hidden row, so an unmount releases the wait.
function newRowReveal(
  reveal: SidebarRouteReveal,
  mount: MountReveal,
  activeRowKey: string | null,
): RowRevealRef {
  return (row, rowKey) => {
    if (row === null || rowKey !== activeRowKey) return undefined;
    if (reveal.pendingKey === null && !mount.revealOwed) return undefined;
    if (reveal.pendingKey !== null && reveal.pendingInPlace === true) {
      completeSidebarRouteReveal(reveal);
      spendMountReveal(mount);
      return undefined;
    }
    let frameId: number | null = null;
    let stopWaiting: (() => void) | null = null;
    const cancel = () => {
      if (frameId !== null) {
        cancelAnimationFrame(frameId);
        frameId = null;
      }
      stopWaiting?.();
      stopWaiting = null;
      setRowWait(reveal, false);
    };
    const attemptReveal = () => {
      frameId = null;
      if (!row.isConnected) return;
      if (reveal.pendingKey === null && !mount.revealOwed) return;
      // The closed narrow sheet keeps rows mounted but hidden, and opening it does not
      // re-render them, so wait for the row's outer box (outside content-visibility:auto
      // skipped descendants) to appear before spending the reveal.
      if (row.getClientRects().length === 0) {
        const observedBox = row.closest<HTMLElement>("[data-thread-item], li") ?? row;
        const observedTargets = observedBox === row ? row : [observedBox, row];
        setRowWait(reveal, true);
        stopWaiting = observeResize(observedTargets, (entries) => {
          if (!entries.some((e) => e.contentRect.width > 0 || e.contentRect.height > 0)) return;
          if (row.getClientRects().length === 0) return;
          stopWaiting?.();
          stopWaiting = null;
          setRowWait(reveal, false);
          frameId = requestAnimationFrame(attemptReveal);
        });
        return;
      }
      completeSidebarRouteReveal(reveal);
      spendMountReveal(mount);
      row.scrollIntoView({ block: "center" });
    };
    // Defer out of React's commit phase so layout runs once before paint rather than forcing
    // a synchronous reflow mid-commit, while still revealing content-visibility:auto rows.
    frameId = requestAnimationFrame(attemptReveal);
    return cancel;
  };
}

// The reveal object outlives remounts, so these record on it directly.
function observeSidebarNavigation(
  reveal: SidebarRouteReveal,
  navKey: string | null,
  routeThreadKey: string | null,
  resolveTarget: () => SidebarRevealTarget | null,
): void {
  if (navKey !== null && reveal.observedKey !== navKey) {
    const inPlace = routeThreadKey !== null && reveal.draftThreadKey === routeThreadKey;
    const goesToChat = routeThreadKey !== null && navKey === routeThreadKey;
    reveal.observedKey = navKey;
    reveal.draftThreadKey = null;
    reveal.pendingInPlace = inPlace;
    reveal.pendingKey = goesToChat ? navKey : null;
    if (goesToChat) reveal.arms = (reveal.arms ?? 0) + 1;
    reveal.active = goesToChat && !inPlace ? resolveTarget() : null;
    reveal.waitingForRow = false;
  } else if (reveal.pendingKey !== null && !reveal.pendingInPlace && reveal.active == null) {
    // The chat's shells can arrive after its route; open what hides it once they do.
    reveal.active = resolveTarget();
  }
  if (navKey !== null && navKey.startsWith("draft:") && routeThreadKey !== null) {
    reveal.draftThreadKey = routeThreadKey;
  }
}

function completeSidebarRouteReveal(reveal: SidebarRouteReveal): void {
  reveal.pendingKey = null;
  reveal.waitingForRow = false;
}

function setRowWait(reveal: SidebarRouteReveal, waiting: boolean): void {
  reveal.waitingForRow = waiting;
}

function replaceSidebarReveal(reveal: SidebarRouteReveal, next: SidebarRevealTarget): void {
  reveal.active = next;
}

function rearmSidebarReveal(
  reveal: SidebarRouteReveal,
  routeThreadKey: string,
  target: SidebarRevealTarget | null,
): void {
  reveal.active = target;
  reveal.pendingKey = routeThreadKey;
  reveal.arms = (reveal.arms ?? 0) + 1;
  reveal.pendingInPlace = false;
  reveal.waitingForRow = false;
}

type RevealableThread = VisibleThreadListThread;

// Opening a chat never widens the user's chosen project scope; a chat outside it stays filtered.
export function resolveSidebarRouteReveal<T extends RevealableThread>(_input: {
  readonly reveal: SidebarRouteReveal;
  readonly routeKey: string | null;
  readonly routeKeyInPlace: boolean;
  readonly isSearching: boolean;
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly findThread: (key: string) => T | undefined;
}): { readonly pendingKey: string | null; readonly widensScope: boolean } {
  return { pendingKey: null, widensScope: false };
}
