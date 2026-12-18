import type { ScopedThreadRef } from "@t3tools/contracts";
import { useGT, useMessages } from "gt-react";
import { GripVerticalIcon, XIcon } from "lucide-react";
import { createContext, use, useRef, type PointerEvent } from "react";

import { dropPaneDrag, endPaneDrag, movePaneDrag, outsideWindow } from "../chatPaneDrag";
import { useOwnerWindow } from "../lib/ownerWindow";
import { popOutThread } from "../threadPopoutActions";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import { Button } from "./ui/button";

export const InChatPane = createContext(false);

export const ClosePane = createContext<(() => void) | null>(null);
export function PaneCloseButton() {
  const gt = useGT();
  const close = use(ClosePane);
  return close ? (
    <Button
      variant="ghost"
      size="icon-xs"
      data-close-pane=""
      aria-label={gt`Close pane`}
      onClick={close}
    >
      <XIcon />
    </Button>
  ) : null;
}

function mainPoint(event: PointerEvent, view: Window) {
  if (view === window) return { x: event.clientX, y: event.clientY };
  // Electron's two frameless windows share a zoom level. Screen coordinates are in DIP.
  const zoom = window.desktopBridge?.getWindowZoomFactor?.() ?? 1;
  return { x: (event.screenX - window.screenX) / zoom, y: (event.screenY - window.screenY) / zoom };
}

export function ChatPaneGrip({ threadRef }: { threadRef: ScopedThreadRef }) {
  const gt = useGT();
  const m = useMessages();
  const view = useOwnerWindow();
  const inPane = use(InChatPane);
  const start = useRef<{ x: number; y: number; dragging: boolean } | null>(null);
  if (view === window && !inPane) return null;

  function cancel() {
    start.current = null;
    endPaneDrag();
  }
  function moving(event: PointerEvent) {
    const origin = start.current;
    if (!origin || !event.currentTarget.hasPointerCapture(event.pointerId)) return false;
    if (Math.hypot(event.clientX - origin.x, event.clientY - origin.y) > 5) origin.dragging = true;
    return origin.dragging;
  }

  return (
    <>
      <SharedTooltipTrigger
        label={gt`Drag to move chat`}
        side="bottom"
        render={
          <div
            data-pane-grip=""
            className="flex h-7 w-5 shrink-0 cursor-grab touch-none items-center justify-center rounded text-muted-foreground/70 select-none hover:bg-accent hover:text-foreground active:cursor-grabbing [-webkit-app-region:no-drag]"
            onPointerDown={(event) => {
              if (event.button !== 0 || !event.isPrimary) return;
              event.preventDefault();
              event.currentTarget.setPointerCapture(event.pointerId);
              start.current = { x: event.clientX, y: event.clientY, dragging: false };
              const escape = (key: KeyboardEvent) => {
                if (key.key === "Escape") {
                  key.preventDefault();
                  cancel();
                }
              };
              view.addEventListener("keydown", escape, true);
              event.currentTarget.addEventListener(
                "lostpointercapture",
                () => {
                  view.removeEventListener("keydown", escape, true);
                  cancel();
                },
                { once: true },
              );
            }}
            onPointerMove={(event) => {
              if (!moving(event)) return;
              if (view !== window && !outsideWindow({ x: event.clientX, y: event.clientY }, view))
                endPaneDrag();
              else movePaneDrag(mainPoint(event, view), threadRef, true);
            }}
            onPointerUp={(event) => {
              if (!moving(event)) return;
              const point = mainPoint(event, view);
              cancel();
              if (view === window && outsideWindow(point, window)) {
                if (window.desktopBridge?.allowThreadPopout)
                  popOutThread(threadRef, m, { x: event.screenX, y: event.screenY });
              } else if (
                view === window ||
                outsideWindow({ x: event.clientX, y: event.clientY }, view)
              ) {
                dropPaneDrag(point, threadRef, true);
              }
            }}
          >
            <GripVerticalIcon className="size-4" />
          </div>
        }
      />
      <span className="mr-1 [-webkit-app-region:no-drag]">
        <PaneCloseButton />
      </span>
    </>
  );
}
