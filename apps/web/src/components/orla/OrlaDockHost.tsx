/* oxlint-disable t3code/no-untranslated-copy -- Christine's private Orla panel */
import { type ScopedThreadRef } from "@t3tools/contracts";
import { useRouter } from "@tanstack/react-router";
import { useMessages } from "gt-react";
import {
  ExternalLinkIcon,
  GripVerticalIcon,
  PanelLeftIcon,
  PanelRightIcon,
  XIcon,
} from "lucide-react";
import { useState, type CSSProperties, type PointerEvent, type ReactNode } from "react";

import { ComposerHandleContext } from "../../composerHandleContext";
import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import { popOutThread } from "../../threadPopoutActions";
import ChatView from "../ChatView";
import { BackgroundThreadContext } from "../chat/backgroundThread";
import { Button } from "../ui/button";
import { DockBack, openBrowserOrla, useOrlaDock } from "./OrlaDockControls";
import { OrlaSideQuestButton } from "./OrlaSideQuestButton";

type Side = "left" | "right";
const minWidth = 344;
const clamp = (value: number, max: number) => Math.max(minWidth, Math.min(value, max));

export function OrlaDockHost({
  children,
  active,
  background,
}: {
  children: ReactNode;
  active: ScopedThreadRef | null;
  background: boolean;
}) {
  const { ref, popped, dock, save, detached } = useOrlaDock();
  const router = useRouter();
  const m = useMessages();
  const [width, setWidth] = useState(0);
  const [measure] = useState(() => (element: HTMLDivElement | null) => {
    if (!element) return;
    const update = () => setWidth(element.clientWidth);
    update();
    return observeResize(element, update);
  });
  const [snap, setSnap] = useState<Side | null>(null);
  const [resize, setResize] = useState<number | null>(null);
  const same =
    active && active.environmentId === ref?.environmentId && active.threadId === ref.threadId;
  const narrow = width < 840;
  const maximum = Math.max(minWidth, width - 440);
  const size = clamp(resize ?? dock.width, maximum);
  const left = dock.side === "left";
  const show = !detached && ref && !same && !popped && dock.open && !background;
  function choose(side: Side) {
    save((current) => ({ ...current, side }));
  }
  function close() {
    save((current) => ({ ...current, open: false }));
  }
  function point(event: PointerEvent<HTMLElement>) {
    const area = event.currentTarget.closest("[data-orla-workspace]")!.getBoundingClientRect();
    const x = event.clientX - area.left;
    return {
      side: x < area.width / 2 ? ("left" as const) : ("right" as const),
      width: clamp(Math.round(left ? x : area.width - x), maximum),
    };
  }
  return (
    <div
      ref={measure}
      data-orla-workspace=""
      style={
        show && !left && !narrow
          ? ({ "--workspace-controls-right": "calc(" + size + "px + 0.75rem)" } as CSSProperties)
          : undefined
      }
      className="relative flex h-dvh min-h-0 min-w-0 flex-1 overflow-hidden"
    >
      {detached && same ? (
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex justify-end border-b p-1">
            <DockBack threadRef={ref} />
          </div>
          {children}
        </div>
      ) : (
        children
      )}
      {ref && popped && !background && (
        <div className="absolute right-2 top-[var(--workspace-topbar-height)] z-30 rounded-lg bg-background p-1 shadow-sm">
          <DockBack threadRef={ref} />
        </div>
      )}
      {show && narrow && (
        <button
          type="button"
          aria-label="Dismiss Orla"
          onClick={close}
          className="absolute inset-0 z-30 bg-black/30"
        />
      )}
      {show && (
        <aside
          aria-label="Orla companion"
          data-side-chat-pane=""
          data-dock={narrow ? "drawer" : dock.side}
          className={cn(
            "relative flex min-h-0 min-w-0 shrink-0 flex-col bg-background",
            narrow
              ? "absolute! inset-y-0 right-0 z-60 w-full max-w-[32rem] shadow-xl starting:translate-x-full motion-safe:transition-transform"
              : left
                ? "order-first border-r"
                : "border-l",
          )}
          style={narrow ? undefined : { width: size }}
        >
          {!narrow && (
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label="Resize Orla"
              tabIndex={0}
              aria-valuemin={minWidth}
              aria-valuemax={maximum}
              aria-valuenow={size}
              className={cn(
                "absolute inset-y-0 z-20 w-2 touch-none cursor-col-resize hover:bg-orla/30 focus-visible:bg-orla/30",
                left ? "-right-1" : "-left-1",
              )}
              onPointerDown={(event) => {
                if (event.button !== 0) return;
                event.preventDefault();
                event.currentTarget.focus({ preventScroll: true });
                event.currentTarget.setPointerCapture(event.pointerId);
                setResize(size);
              }}
              onPointerMove={(event) => {
                if (event.currentTarget.hasPointerCapture(event.pointerId))
                  setResize(point(event).width);
              }}
              onPointerUp={(event) => {
                if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
                const next = point(event).width;
                save((current) => ({ ...current, width: next }));
                setResize(null);
              }}
              onLostPointerCapture={() => setResize(null)}
              onKeyDown={(event) => {
                if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
                event.preventDefault();
                const delta = (event.key === "ArrowRight") === left ? 24 : -24;
                save((current) => ({ ...current, width: clamp(size + delta, maximum) }));
              }}
            />
          )}
          <div
            className={cn(
              "flex min-h-[var(--workspace-topbar-height)] flex-wrap items-center gap-1 border-b border-orla/25 bg-orla/5 px-2 py-1 wco:pr-(--workspace-native-controls-inset) [-webkit-app-region:no-drag]",
              (narrow || left) && "pt-(--workspace-topbar-height)",
            )}
          >
            <div
              data-orla-handle=""
              className={cn(
                "mr-auto flex min-w-16 items-center gap-1 self-stretch text-sm font-semibold select-none",
                !narrow && "touch-none cursor-grab active:cursor-grabbing",
              )}
              onPointerDown={(event) => {
                if (event.button !== 0 || narrow) return;
                event.preventDefault();
                event.currentTarget.setPointerCapture(event.pointerId);
                setSnap(dock.side);
              }}
              onPointerMove={(event) => {
                if (event.currentTarget.hasPointerCapture(event.pointerId))
                  setSnap(point(event).side);
              }}
              onPointerUp={(event) => {
                if (event.currentTarget.hasPointerCapture(event.pointerId))
                  choose(point(event).side);
                setSnap(null);
              }}
              onLostPointerCapture={() => setSnap(null)}
            >
              {!narrow && <GripVerticalIcon className="size-4 text-muted-foreground" />} Orla
            </div>
            <OrlaSideQuestButton environmentId={ref.environmentId} />
            {!narrow && (
              <>
                <Button
                  size="icon-sm"
                  variant={left ? "secondary" : "ghost"}
                  aria-pressed={left}
                  title="Dock left"
                  aria-label="Dock left"
                  onClick={() => choose("left")}
                >
                  <PanelLeftIcon />
                </Button>
                <Button
                  size="icon-sm"
                  variant={left ? "ghost" : "secondary"}
                  aria-pressed={!left}
                  title="Dock right"
                  aria-label="Dock right"
                  onClick={() => choose("right")}
                >
                  <PanelRightIcon />
                </Button>
              </>
            )}
            <Button
              variant="ghost"
              size="icon-sm"
              title="Pop out Orla"
              aria-label="Pop out Orla"
              onClick={() => {
                if (window.desktopBridge) popOutThread(ref, m);
                else
                  openBrowserOrla(
                    ref,
                    router.buildLocation({ to: "/$environmentId/$threadId", params: ref }).href,
                  );
              }}
            >
              <ExternalLinkIcon />
            </Button>
            <Button variant="ghost" size="icon-sm" aria-label="Close companion" onClick={close}>
              <XIcon />
            </Button>
          </div>
          <BackgroundThreadContext value>
            <ComposerHandleContext value={null}>
              <ChatView
                environmentId={ref.environmentId}
                threadId={ref.threadId}
                routeKind="server"
                companion
              />
            </ComposerHandleContext>
          </BackgroundThreadContext>
        </aside>
      )}
      {snap && (
        <div className="pointer-events-none absolute inset-0 z-50 flex justify-between p-3">
          {(["left", "right"] as const).map((side) => (
            <div
              key={side}
              className={cn(
                "grid w-1/3 place-content-center rounded-xl border-2 border-dashed border-orla bg-background/80 font-semibold",
                snap === side && "border-solid bg-orla/25",
              )}
            >
              {side === "left" ? "Dock left" : "Dock right"}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
