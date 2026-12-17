import { threadKey } from "@t3tools/client-runtime/state/entities";
import type { DesktopThreadPopoutPlacement, ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { type M, msg, useMessages } from "gt-react";
import { useEffect, useRef } from "react";

import { toastManager } from "./components/ui/toast";
import { useOwnerWindow } from "./lib/ownerWindow";
import { appAtomRegistry } from "./rpc/atomRegistry";
import { readThreadShell, useAllEnvironmentShellsBootstrapped } from "./state/entities";
import { environmentThreadShells } from "./state/threads";
import {
  closeThreadPopout,
  openThreadPopout,
  readSavedThreadPopouts,
  threadPopoutsSupported,
  useThreadPopoutStore,
} from "./threadPopoutStore";
import { buildThreadRouteParams } from "./threadRoutes";

/** Opens the thread in its own window. A failure leaves the thread where it is and says so. */
export function popOutThread(
  threadRef: ScopedThreadRef,
  m: M,
  point?: { readonly x: number; readonly y: number },
): void {
  openWindow(
    threadRef,
    m,
    point ? { point: { x: Math.round(point.x), y: Math.round(point.y) } } : undefined,
  );
}

function openWindow(
  threadRef: ScopedThreadRef,
  m: M,
  placement?: DesktopThreadPopoutPlacement,
): void {
  const reportFailure = (error?: unknown) => {
    toastManager.add({
      type: "error",
      title: m(msg("Could not open the thread window")),
      ...(error instanceof Error ? { description: error.message } : {}),
    });
  };
  void openThreadPopout(threadRef, () => import("./components/threadPopoutChat"), placement).then(
    (opened) => {
      if (!opened) reportFailure();
    },
    reportFailure,
  );
}

export function useRestoreThreadPopouts(): void {
  const ready = useAllEnvironmentShellsBootstrapped();
  const restored = useRef(false);
  const m = useMessages();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restores native windows once after startup, never on subsequent shell changes
  useEffect(() => {
    if (
      !threadPopoutsSupported ||
      !window.desktopBridge?.onThreadPopoutBoundsChange ||
      !ready ||
      restored.current
    )
      return;
    let cancelled = false;
    // Strict Mode tears down the first mount, including its pending native windows.
    queueMicrotask(() => {
      if (cancelled) return;
      restored.current = true;
      const hidden = appAtomRegistry.get(environmentThreadShells.hiddenThreadKeysAtom);
      for (const { threadRef, bounds } of readSavedThreadPopouts()) {
        const shell = readThreadShell(threadRef);
        if (!shell || shell.deletedAt != null || hidden.has(threadKey(threadRef))) continue;
        openWindow(threadRef, m, { restore: bounds });
      }
    });
    return () => {
      cancelled = true;
    };
  }, [m, ready]);
}

/**
 * For the chat a thread pop-out shows: closes the window and shows its thread in the main window,
 * which comes to the front. Null in the main window, which has nowhere to return to.
 */
export function useReturnToMainWindow(): (() => void) | null {
  const view = useOwnerWindow();
  // In a pop-out this is the pop-out's router, which brings the main window forward.
  const navigate = useNavigate();
  const threadRef = useThreadPopoutStore(
    (state) => state.popouts.find((popout) => popout.window === view)?.threadRef,
  );
  if (threadRef === undefined) return null;
  return () => {
    closeThreadPopout(threadRef);
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(threadRef) });
  };
}
