import type { AnyRouter } from "@tanstack/react-router";
import { create } from "zustand";

import { isEditableFocused } from "./editableFocus";
import { observeResize } from "./observeResize";
import { isTerminalFocused } from "./terminalFocus";

const MAX_RETURN_STACK = 25;
const DIRECT_SIDEBAR_CLICK_WINDOW_MS = 500;
const LAST_CLICKED_ITEM_WINDOW_MS = 1_500;
const SCROLL_RESTORE_MAX_MS = 750;

interface GoToReturnEntry {
  readonly id: string;
  readonly fromHref: string;
  readonly fromPathname: string;
  readonly fromLabel: string;
  readonly fromScrollTop: number | null;
  readonly fromTriageItemId: string | null;
  readonly fromTriageItemOffset: number | null;
  readonly toHref: string;
  readonly toPathname: string;
  readonly toHistoryIndex: number | null;
  readonly createdAtMs: number;
}

interface GoToReturnStoreState {
  readonly entries: readonly GoToReturnEntry[];
  readonly pendingScrollRestore: GoToReturnEntry | null;
  resetForTests: () => void;
}

let nextReturnId = 1;
let directSidebarClickUntilMs = 0;
let pendingReturnNavGuard: {
  readonly pathname: string;
  readonly href: string;
  readonly untilMs: number;
} | null = null;
let lastClickedTriageAnchor: {
  readonly itemId: string;
  readonly offset: number;
  readonly atMs: number;
} | null = null;
let activeScrollRestoreCleanup: (() => void) | null = null;

export const useGoToReturnStore = create<GoToReturnStoreState>((set) => ({
  entries: [],
  pendingScrollRestore: null,
  resetForTests: () => {
    directSidebarClickUntilMs = 0;
    pendingReturnNavGuard = null;
    lastClickedTriageAnchor = null;
    activeScrollRestoreCleanup?.();
    activeScrollRestoreCleanup = null;
    set({ entries: [], pendingScrollRestore: null });
  },
}));

/** Consumes the one-shot guard set by returnFromGoTo only for its matching target route so onBeforeNavigate neither double-pops nor swallows unrelated clicks. */
export function consumeReturnNavigationGuard(
  toPathname?: string,
  toHref?: string,
  nowMs = Date.now(),
): boolean {
  const guard = pendingReturnNavGuard;
  if (!guard) return false;
  if (nowMs > guard.untilMs) {
    pendingReturnNavGuard = null;
    return false;
  }
  if (
    toPathname === undefined ||
    toHref === undefined ||
    guard.pathname === toPathname ||
    guard.href === toHref
  ) {
    pendingReturnNavGuard = null;
    return true;
  }
  pendingReturnNavGuard = null;
  return false;
}

/** Marks an intentional direct click on a sidebar thread row so normal browsing is not treated as a go-to jump. */
export function markDirectSidebarClick(nowMs = Date.now()): void {
  directSidebarClickUntilMs = nowMs + DIRECT_SIDEBAR_CLICK_WINDOW_MS;
}

function isRecentDirectSidebarClick(nowMs = Date.now()): boolean {
  return nowMs <= directSidebarClickUntilMs;
}

export function recordClickedTriageItemAnchor(
  target: EventTarget | null,
  doc: Document = document,
  nowMs = Date.now(),
): void {
  if (typeof Element === "undefined" || !(target instanceof Element)) return;
  const item = target.closest<HTMLElement>("[data-triage-item]");
  const itemId = item?.dataset.triageItem?.trim();
  if (!item || !itemId) return;
  const container = findMainScrollContainer(doc);
  const offset = container
    ? item.getBoundingClientRect().top - container.getBoundingClientRect().top
    : 0;
  lastClickedTriageAnchor = { itemId, offset, atMs: nowMs };
}

function isScrollableElement(element: HTMLElement): boolean {
  const view = element.ownerDocument.defaultView;
  if (!view) return false;
  const overflowY = view.getComputedStyle(element).overflowY;
  return overflowY === "auto" || overflowY === "scroll" || overflowY === "overlay";
}

function nearestScrollableAncestor(
  element: HTMLElement | null,
  boundary: Element,
): HTMLElement | null {
  let cursor: HTMLElement | null = element;
  while (cursor && cursor !== boundary.parentElement) {
    if (isScrollableElement(cursor)) return cursor;
    cursor = cursor.parentElement;
  }
  return null;
}

/** Finds the active main content scroll viewport without ever touching the left sidebar. */
function findMainScrollContainer(doc: Document = document): HTMLElement | null {
  const inset = doc.querySelector<HTMLElement>(
    '[data-chat-pane]:not([data-pane-active="false"]) [data-slot="sidebar-inset"], [data-slot="sidebar-inset"]:not([data-chat-pane] *)',
  );
  if (!inset) return null;

  const timelineRoot = inset.querySelector<HTMLElement>("[data-timeline-root]");
  const timelineScroller = nearestScrollableAncestor(timelineRoot, inset);
  if (timelineScroller) return timelineScroller;

  const todayPage = inset.querySelector<HTMLElement>(".today-page");
  const todayScroller = nearestScrollableAncestor(todayPage, inset);
  if (todayScroller) return todayScroller;

  if (
    isScrollableElement(inset) &&
    (inset.scrollTop > 0 || inset.scrollHeight > inset.clientHeight)
  ) {
    return inset;
  }

  let best: HTMLElement | null = null;
  let bestRange = 0;
  for (const candidate of inset.querySelectorAll<HTMLElement>("*")) {
    if (!isScrollableElement(candidate)) continue;
    if (candidate.scrollTop > 0) return candidate;
    const range = candidate.scrollHeight - candidate.clientHeight;
    if (range > bestRange) {
      bestRange = range;
      best = candidate;
    }
  }
  return best ?? (isScrollableElement(inset) ? inset : null);
}

export function captureMainScrollSpot(
  doc: Document = document,
  nowMs = Date.now(),
): {
  readonly scrollTop: number | null;
  readonly triageItemId: string | null;
  readonly triageItemOffset: number | null;
} {
  const container = findMainScrollContainer(doc);
  const scrollTop = container ? Math.max(0, Math.round(container.scrollTop)) : null;
  const anchor =
    lastClickedTriageAnchor && nowMs - lastClickedTriageAnchor.atMs <= LAST_CLICKED_ITEM_WINDOW_MS
      ? lastClickedTriageAnchor
      : null;
  lastClickedTriageAnchor = null;
  return {
    scrollTop,
    triageItemId: anchor?.itemId ?? null,
    triageItemOffset: anchor?.offset ?? null,
  };
}

export function matchActiveGoToReturn(
  entries: readonly GoToReturnEntry[],
  currentPathname: string,
  currentHref: string,
): GoToReturnEntry | null {
  const top = entries.at(-1);
  if (!top) return null;
  if (top.toHref === currentHref || top.toPathname === currentPathname) {
    return top;
  }
  return null;
}

export function captureGoToOrigin(input: {
  readonly fromHref: string;
  readonly fromPathname: string;
  readonly fromLabel: string;
  readonly fromScrollTop: number | null;
  readonly fromTriageItemId?: string | null | undefined;
  readonly fromTriageItemOffset?: number | null | undefined;
  readonly toHref: string;
  readonly toPathname: string;
  readonly toHistoryIndex?: number | null | undefined;
  readonly isReplace?: boolean | undefined;
  readonly nowMs?: number | undefined;
}): GoToReturnEntry | null {
  const nowMs = input.nowMs ?? Date.now();
  if (input.fromPathname === input.toPathname) return null;
  // Only replace-style navigations leaving /draft/ (first-send promotion) or /section/ (auto-redirect)
  // collapse into the existing return entry; explicit forward jumps (e.g. clicking a chat from a section
  // list or clicking a link from a draft) push a real return origin so Back returns there cleanly.
  if (
    input.isReplace === true &&
    (input.fromPathname.startsWith("/draft/") || input.fromPathname.startsWith("/section/"))
  ) {
    const state = useGoToReturnStore.getState();
    const top = state.entries.at(-1);
    if (top && top.toPathname === input.fromPathname) {
      const updated: GoToReturnEntry = {
        ...top,
        toHref: input.toHref,
        toPathname: input.toPathname,
        toHistoryIndex: input.toHistoryIndex ?? top.toHistoryIndex,
      };
      useGoToReturnStore.setState({
        entries: [...state.entries.slice(0, -1), updated],
      });
      return updated;
    }
    return null;
  }

  if (isRecentDirectSidebarClick(nowMs)) {
    directSidebarClickUntilMs = 0;
    useGoToReturnStore.setState({ entries: [], pendingScrollRestore: null });
    return null;
  }

  const entry: GoToReturnEntry = {
    id: `goto:${nowMs}:${nextReturnId++}`,
    fromHref: input.fromHref,
    fromPathname: input.fromPathname,
    fromLabel: input.fromLabel,
    fromScrollTop: input.fromScrollTop,
    fromTriageItemId: input.fromTriageItemId ?? null,
    fromTriageItemOffset: input.fromTriageItemOffset ?? null,
    toHref: input.toHref,
    toPathname: input.toPathname,
    toHistoryIndex: input.toHistoryIndex ?? null,
    createdAtMs: nowMs,
  };

  useGoToReturnStore.setState((state) => {
    const next = [...state.entries, entry];
    return {
      entries: next.length > MAX_RETURN_STACK ? next.slice(next.length - MAX_RETURN_STACK) : next,
      pendingScrollRestore: null,
    };
  });
  return entry;
}

export function consumeGoToReturnOnBack(
  toPathname: string,
  toHref: string,
): GoToReturnEntry | null {
  const state = useGoToReturnStore.getState();
  if (state.entries.length === 0) return null;
  let matchIndex = -1;
  for (let index = state.entries.length - 1; index >= 0; index -= 1) {
    const candidate = state.entries[index]!;
    if (candidate.fromHref === toHref || candidate.fromPathname === toPathname) {
      matchIndex = index;
      break;
    }
  }
  if (matchIndex === -1) return null;
  const matched = state.entries[matchIndex]!;
  useGoToReturnStore.setState({
    entries: state.entries.slice(0, matchIndex),
    pendingScrollRestore: matched,
  });
  return matched;
}

export function dismissActiveGoToReturn(): void {
  useGoToReturnStore.setState((state) => ({
    entries: state.entries.slice(0, -1),
    pendingScrollRestore: null,
  }));
}

export function isThreadRoutePathname(pathname: string): boolean {
  const segments = pathname.split("/").filter(Boolean);
  if (segments.length !== 2) return false;
  const first = segments[0]!;
  return (
    first !== "settings" &&
    first !== "draft" &&
    first !== "section" &&
    first !== "workflows" &&
    first !== "pull-requests" &&
    first !== "spoken" &&
    first !== "usage"
  );
}

/** Restores the exact main-view scroll spot after a Back navigation, cancelling immediately on any user input. */
export function schedulePendingGoToScrollRestore(
  currentPathname: string,
  currentHref: string,
  doc: Document = document,
): void {
  const pending = useGoToReturnStore.getState().pendingScrollRestore;
  if (!pending) return;
  if (pending.fromHref !== currentHref && pending.fromPathname !== currentPathname) return;
  useGoToReturnStore.setState({ pendingScrollRestore: null });
  if (pending.fromScrollTop === null && pending.fromTriageItemId === null) return;

  activeScrollRestoreCleanup?.();
  const startedAt = Date.now();
  let cancelled = false;
  let rafId: number | null = null;
  let timeoutId: number | null = null;
  let stopObserve: (() => void) | null = null;
  let boundContainer: HTMLElement | null = null;
  let stableFrames = 0;

  const stop = () => {
    if (cancelled) return;
    cancelled = true;
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    if (timeoutId !== null) {
      window.clearTimeout(timeoutId);
      timeoutId = null;
    }
    stopObserve?.();
    stopObserve = null;
    doc.removeEventListener("wheel", stop, true);
    doc.removeEventListener("pointerdown", stop, true);
    doc.removeEventListener("touchstart", stop, true);
    doc.removeEventListener("keydown", stop, true);
    boundContainer = null;
    if (activeScrollRestoreCleanup === stop) activeScrollRestoreCleanup = null;
  };
  activeScrollRestoreCleanup = stop;
  // Bind document-wide capture listeners immediately (before the first frame) so any user input
  // anywhere immediately cancels scroll restoration and never gets overridden.
  doc.addEventListener("wheel", stop, { passive: true, capture: true });
  doc.addEventListener("pointerdown", stop, { passive: true, capture: true });
  doc.addEventListener("touchstart", stop, { passive: true, capture: true });
  doc.addEventListener("keydown", stop, { passive: true, capture: true });

  const applyOnce = () => {
    if (cancelled) return;
    if (Date.now() - startedAt > SCROLL_RESTORE_MAX_MS) {
      stop();
      return;
    }
    const container = findMainScrollContainer(doc);
    if (!container) {
      rafId = requestAnimationFrame(applyOnce);
      return;
    }
    if (boundContainer !== container) {
      boundContainer = container;
      stopObserve?.();
      stopObserve = observeResize(container, () => {
        if (!cancelled) applyOnce();
      });
    }

    if (pending.fromTriageItemId) {
      const anchored = container.querySelector<HTMLElement>(
        `[data-triage-item="${CSS.escape(pending.fromTriageItemId)}"]`,
      );
      if (anchored) {
        const delta =
          anchored.getBoundingClientRect().top -
          container.getBoundingClientRect().top -
          (pending.fromTriageItemOffset ?? 0);
        if (Math.abs(delta) > 1) {
          container.scrollTop += delta;
          stableFrames = 0;
          rafId = requestAnimationFrame(applyOnce);
          return;
        }
        stableFrames += 1;
        if (stableFrames >= 2) stop();
        else rafId = requestAnimationFrame(applyOnce);
        return;
      }
    }

    if (pending.fromScrollTop !== null) {
      const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
      const target = Math.min(pending.fromScrollTop, maxScroll);
      if (Math.abs(container.scrollTop - target) > 1) {
        container.scrollTop = target;
        stableFrames = 0;
      } else if (maxScroll >= pending.fromScrollTop || pending.fromScrollTop === 0) {
        stableFrames += 1;
        if (stableFrames >= 2) {
          stop();
          return;
        }
      }
    }

    rafId = requestAnimationFrame(applyOnce);
  };

  timeoutId = window.setTimeout(stop, SCROLL_RESTORE_MAX_MS);
  rafId = requestAnimationFrame(applyOnce);
}

/** Returns true when Back navigation shortcuts must yield to editable inputs, terminals, keybinding capture, or open dialogs. */
export function isBackShortcutBlocked(
  target: EventTarget | null,
  doc: Document = document,
): boolean {
  if (typeof HTMLElement !== "undefined") {
    if (target instanceof HTMLElement && target.closest("[data-keybinding-capture]")) {
      return true;
    }
    if (isEditableFocused(target ?? doc.activeElement) || isTerminalFocused(doc)) {
      return true;
    }
  }
  return Boolean(doc.querySelector('[role="dialog"], [role="alertdialog"]'));
}

/** Returns true for Alt+ArrowLeft or BrowserBack outside protected contexts (editable fields, terminals, dialogs, keybinding capture). */
export function shouldHandleBackShortcut(event: KeyboardEvent, doc: Document = document): boolean {
  if (event.defaultPrevented || event.repeat || event.isComposing) return false;
  if (isBackShortcutBlocked(event.target, doc)) return false;
  if (event.key === "BrowserBack") return true;
  return (
    event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey && event.key === "ArrowLeft"
  );
}

/** Navigates back to the exact origin of the active go-to jump (or router history back). */
export function returnFromGoTo(router: AnyRouter): boolean {
  const { pathname, href, state } = router.state.location;
  const active = matchActiveGoToReturn(useGoToReturnStore.getState().entries, pathname, href);
  const historyIndex = state.__TSR_index ?? 0;

  if (active) {
    consumeGoToReturnOnBack(active.fromPathname, active.fromHref);
    pendingReturnNavGuard = {
      pathname: active.fromPathname,
      href: active.fromHref,
      untilMs: Date.now() + 1_000,
    };
    const historyMatchesDirectOrigin =
      historyIndex > 0 &&
      (active.toHistoryIndex === null || active.toHistoryIndex === historyIndex);
    if (historyMatchesDirectOrigin) {
      router.history.back();
    } else {
      void router.navigate({ href: active.fromHref });
    }
    return true;
  }

  if (historyIndex > 0) {
    router.history.back();
    return true;
  }
  return false;
}
