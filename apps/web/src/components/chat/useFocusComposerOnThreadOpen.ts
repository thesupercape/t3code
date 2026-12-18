import type { ScopedThreadRef } from "@t3tools/contracts";
import { useEffect, useEffectEvent } from "react";

import { restoreFocusOnThreadEnter } from "../../lib/terminalFocus";

/** Restores thread focus as soon as the composer mounts. */
export function useFocusComposerOnThreadOpen(
  threadRef: ScopedThreadRef | null,
  root: HTMLElement | null,
  enabled: boolean,
  terminalOpen: boolean,
  focusComposer: () => void,
  splitPane = false,
) {
  const preserveFocus = useEffectEvent(
    (node: HTMLElement) => splitPane && node.contains(node.ownerDocument.activeElement),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restores DOM focus on thread entry and after the drawer opens or closes
  useEffect(() => {
    if (!threadRef || !enabled || !root) return;
    const doc = root.ownerDocument;
    const enter = () =>
      restoreFocusOnThreadEnter(threadRef, {
        root,
        preserveFocus: preserveFocus(root),
        focusComposer: () => {
          // Keep focus on a sidebar rename input or the draft project picker trigger.
          if (doc.activeElement?.matches("[data-sidebar-row] input, [data-draft-project-trigger]"))
            return;
          focusComposer();
        },
      });
    // A restored pop-out opens without activation. Let the front window keep its pending terminal.
    const view = doc.defaultView;
    if (!view || view === window || doc.hasFocus()) return enter();
    let leave: (() => void) | undefined;
    const onFocus = () => {
      leave = enter();
    };
    view.addEventListener("focus", onFocus, { once: true });
    return () => {
      view.removeEventListener("focus", onFocus);
      leave?.();
    };
  }, [
    threadRef,
    root,
    enabled,
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Drawer visibility changes also restore focus after explicit open/close actions.
    terminalOpen,
    focusComposer,
  ]);
}
