import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";

import { getMessages } from "gt-react";
import { popOutThread } from "./threadPopoutActions";
import type { Edge } from "./chatPaneLayout";

type Point = { x: number; y: number };
export type PaneDrop = { at: number; edge: Edge; threadRef: ScopedThreadRef };
export const paneDropEvent = "t3-chat-pane-drop";
let highlighted: HTMLElement | null = null;

export function endPaneDrag() {
  highlighted?.removeAttribute("data-pane-drop");
  highlighted = null;
}

export function outsideWindow({ x, y }: Point, view: Window) {
  return x < 0 || y < 0 || x >= view.innerWidth || y >= view.innerHeight;
}

function destination(point: Point, ref: ScopedThreadRef, grip: boolean) {
  const element = document.elementFromPoint(point.x, point.y);
  // A sidebar row over the editor still attaches context. Leave a narrow docking strip at the bottom.
  const pane = element?.closest<HTMLElement>("[data-chat-pane]");
  if (!pane || pane.closest("[inert]")) return null;
  const rect = pane.getBoundingClientRect();
  if (!grip && element?.closest("[data-thread-context-drop]") && rect.bottom - point.y > 10)
    return null;
  const x = (point.x - rect.left) / rect.width;
  const y = (point.y - rect.top) / rect.height;
  const same = pane.dataset.paneThread === scopedThreadKey(ref);
  if (same && !pane.hasAttribute("data-popped-out")) return null;
  const distance = Math.min(x, y, 1 - x, 1 - y);
  let edge: Edge = "center";
  if (!same && distance <= 0.25) {
    edge =
      distance === x ? "left" : distance === y ? "top" : distance === 1 - x ? "right" : "bottom";
  } else if (!grip && !same) return null;
  return { pane, edge };
}

export function movePaneDrag(point: Point, ref: ScopedThreadRef, grip = false) {
  const dest = destination(point, ref, grip);
  if (dest?.pane !== highlighted) endPaneDrag();
  if (!dest) return;
  highlighted = dest.pane;
  highlighted.dataset.paneDrop = dest.edge;
}

export function dropPaneDrag(point: Point, ref: ScopedThreadRef, grip = false) {
  endPaneDrag();
  if (!grip && outsideWindow(point, window) && window.desktopBridge?.allowThreadPopout) {
    const zoom = window.desktopBridge?.getWindowZoomFactor?.() ?? 1;
    const screen = { x: window.screenX + point.x * zoom, y: window.screenY + point.y * zoom };
    void getMessages().then((m) => popOutThread(ref, m, screen));
    return true;
  }
  const dest = destination(point, ref, grip);
  if (!dest) return false;
  dest.pane.dispatchEvent(
    new CustomEvent<PaneDrop>(paneDropEvent, {
      bubbles: true,
      detail: { at: Number(dest.pane.dataset.chatPane), edge: dest.edge, threadRef: ref },
    }),
  );
  return true;
}
