import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { ORLA_THREAD_ID } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { useEffect, useLayoutEffect, useState, type ReactNode } from "react";

import { paneDropEvent, type PaneDrop } from "../chatPaneDrag";
import {
  activeTarget,
  arrange,
  closePane,
  dock,
  panes,
  promoteInactiveDrafts,
  readPaneLayout,
  resizePane,
  savePaneLayout,
  targetKey,
  visit,
  type Divider,
  type PaneLayout,
} from "../chatPaneLayout";
import {
  ComposerHandleContext,
  useComposerHandleContext,
  type ComposerHandleRef,
} from "../composerHandleContext";
import { useComposerDraftStore } from "../composerDraftStore";
import { useStableCallback } from "../hooks/useStableCallback";
import { observeResize } from "../lib/observeResize";
import { cn } from "../lib/utils";
import { closeThreadPopout, useThreadPopout, useThreadPopoutStore } from "../threadPopoutStore";
import {
  buildDraftThreadRouteParams,
  buildThreadRouteParams,
  type ThreadRouteTarget,
} from "../threadRoutes";
import { InChatPane, ClosePane, PaneCloseButton } from "./ChatPaneGrip";
import { ThreadRouteView } from "./ThreadRouteView";
import { OrlaDockHost } from "./orla/OrlaDockHost";

// Commands outside the grid see the focused editor, including when its handle mounts late.
// Handlers inside a pane always keep their own ref, even across an async focus change.
function createPaneComposer() {
  let handle: ComposerHandleRef["current"] = null;
  let outer: ComposerHandleRef | null = null;
  return {
    get current() {
      return handle;
    },
    set current(value: ComposerHandleRef["current"]) {
      handle = value;
      if (outer) outer.current = value;
    },
    connect(parent: ComposerHandleRef) {
      outer = parent;
      parent.current = handle;
      return () => {
        outer = null;
        parent.current = null;
      };
    },
  };
}

function ChatPane({
  target,
  id,
  active,
  background,
  split,
  rect,
  focus,
  close,
}: {
  target: ThreadRouteTarget;
  id: number;
  active: boolean;
  background: boolean;
  split: boolean;
  rect: React.CSSProperties;
  focus: () => void;
  close: () => void;
}) {
  const outer = useComposerHandleContext();
  const closeStable = useStableCallback(close);
  const [editor] = useState(createPaneComposer);
  const ref = target.kind === "server" ? target.threadRef : null;
  const poppedOut = useThreadPopout(ref);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes the active editor to the sidebar and command palette
  useLayoutEffect(
    () => (active && outer ? editor.connect(outer) : undefined),
    [active, editor, outer],
  );
  return (
    <div
      data-chat-pane={id}
      data-pane-thread={ref ? scopedThreadKey(ref) : undefined}
      data-pane-active={active}
      data-popped-out={poppedOut ? "" : undefined}
      inert={background}
      style={split ? rect : undefined}
      className={cn(
        "group/pane absolute flex min-h-0 min-w-0 flex-col bg-background",
        split ? "[contain:layout_paint]" : "inset-0",
        split &&
          active &&
          "after:pointer-events-none after:absolute after:inset-0 after:z-30 after:ring-2 after:ring-inset after:ring-primary/60",
      )}
      onPointerDownCapture={(event) => {
        if (
          !active &&
          event.button === 0 &&
          !(event.target as Element).closest("[data-close-pane],[data-pane-grip]")
        )
          focus();
      }}
      onFocusCapture={(event) => {
        if (
          !active &&
          !event.target.closest("[data-close-pane]") &&
          event.target.matches(":focus-visible")
        )
          focus();
      }}
    >
      <InChatPane value>
        <ClosePane value={split ? closeStable : null}>
          <ComposerHandleContext value={editor}>
            <ThreadRouteView
              target={target}
              background={background}
              inactive={!active}
              split={split}
            />
          </ComposerHandleContext>
          {split && (
            <div className="absolute top-1 left-1 z-20 group-has-[[data-pane-grip]]/pane:hidden">
              <PaneCloseButton />
            </div>
          )}
        </ClosePane>
      </InChatPane>
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 z-40 hidden rounded-md border-2 border-primary bg-primary/15 group-data-[pane-drop]/pane:block group-data-[pane-drop=left]/pane:right-1/2 group-data-[pane-drop=right]/pane:left-1/2 group-data-[pane-drop=top]/pane:bottom-1/2 group-data-[pane-drop=bottom]/pane:top-1/2"
      />
    </div>
  );
}

function PaneDivider({
  divider,
  resize,
}: {
  divider: Divider;
  resize: (ratio: number, preview: boolean) => void;
}) {
  const gt = useGT();
  const { split, rect, min, max, size, available } = divider;
  const columns = split.axis === "x";
  function point(event: React.PointerEvent) {
    const bounds = event.currentTarget.parentElement!.getBoundingClientRect();
    const value =
      size +
      (columns
        ? event.clientX - bounds.left - rect.left - rect.width / 2
        : event.clientY - bounds.top - rect.top - rect.height / 2);
    return Math.min(max, Math.max(min, value)) / available;
  }
  return (
    <div
      data-pane-divider=""
      role="separator"
      tabIndex={0}
      aria-label={gt`Resize chat panes`}
      aria-orientation={columns ? "vertical" : "horizontal"}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={size}
      className={cn(
        "absolute z-20 touch-none bg-border hover:bg-primary/60 focus-visible:bg-primary/60 [-webkit-app-region:no-drag]",
        columns ? "cursor-col-resize" : "cursor-row-resize",
      )}
      style={rect}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) resize(point(event), true);
      }}
      onPointerUp={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId)) resize(point(event), false);
      }}
      onPointerCancel={() => resize(split.ratio, false)}
      onDoubleClick={() => resize(0.5, false)}
      onKeyDown={(event) => {
        const decrease = columns ? "ArrowLeft" : "ArrowUp";
        const increase = columns ? "ArrowRight" : "ArrowDown";
        if (event.key !== decrease && event.key !== increase) return;
        event.preventDefault();
        resize(
          Math.min(max, Math.max(min, size + (event.key === decrease ? -24 : 24))) / available,
          false,
        );
      }}
    />
  );
}

function PaneGrid({
  route,
  background,
  state,
  setState,
}: {
  route: string;
  background: boolean;
  state: PaneLayout;
  setState: (state: PaneLayout) => void;
}) {
  const navigate = useNavigate();
  const [bounds, setBounds] = useState({ width: 0, height: 0 });
  const [measure] = useState(() => (element: HTMLDivElement | null) => {
    if (!element) return;
    const update = () => setBounds({ width: element.clientWidth, height: element.clientHeight });
    update();
    return observeResize(element, update);
  });
  const [preview, setPreview] = useState<PaneLayout["root"] | null>(null);
  const { leaves, dividers, minWidth, minHeight } = arrange(
    preview ?? state.root,
    bounds.width,
    bounds.height,
  );
  const split = dividers.length !== 0;
  const hasPopout = useThreadPopoutStore((store) => store.popouts.length > 0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- persist committed geometry and the focused route, never a drag preview
  useEffect(() => savePaneLayout(state, hasPopout), [state, hasPopout]);

  function select(next: PaneLayout) {
    setState(next);
    const selected = activeTarget(next);
    if (targetKey(selected) === route) return;
    if (selected.kind === "server") {
      void navigate({
        to: "/$environmentId/$threadId",
        params: buildThreadRouteParams(selected.threadRef),
      });
    } else {
      void navigate({
        to: "/draft/$draftId",
        params: buildDraftThreadRouteParams(selected.draftId),
      });
    }
  }

  function listen(element: HTMLDivElement | null) {
    if (!element) return;
    const drop = (event: Event) => {
      const { threadRef, at, edge } = (event as CustomEvent<PaneDrop>).detail;
      closeThreadPopout(threadRef);
      select(dock(state, { kind: "server", threadRef }, at, edge));
    };
    element.addEventListener(paneDropEvent, drop);
    return () => element.removeEventListener(paneDropEvent, drop);
  }
  return (
    <div ref={measure} className="relative min-h-0 min-w-0 flex-1 overflow-auto" inert={background}>
      <div
        ref={listen}
        className="relative size-full"
        style={split ? { minWidth, minHeight } : undefined}
      >
        {leaves.map(({ pane, rect }) => (
          <ChatPane
            key={pane.id}
            id={pane.id}
            target={pane.target}
            active={pane.id === state.active}
            split={split}
            rect={rect}
            background={background}
            focus={() => select({ ...state, active: pane.id })}
            close={() => select(closePane(state, pane.id))}
          />
        ))}
        {dividers.map((divider) => (
          <PaneDivider
            key={divider.path}
            divider={divider}
            resize={(ratio, temporary) => {
              const root = resizePane(preview ?? state.root, divider.split, ratio);
              if (temporary) setPreview(root);
              else {
                setPreview(null);
                setState({ ...state, root });
              }
            }}
          />
        ))}
      </div>
    </div>
  );
}

export function ChatPanes({
  target,
  background,
  children,
}: {
  target: ThreadRouteTarget | null;
  background: boolean;
  children?: ReactNode;
}) {
  const key = target ? targetKey(target) : null;
  const [route, setRoute] = useState(key);
  const [state, setState] = useState(() => (target ? visit(readPaneLayout(), target) : null));
  const redirects = useComposerDraftStore((store) => store.promotedDraftRedirects);
  const promoted = state && promoteInactiveDrafts(state, redirects);
  if (route !== key) {
    setRoute(key);
    setState(target ? visit(promoted ?? readPaneLayout(), target) : null);
  } else if (promoted !== state) {
    setState(promoted);
  }

  // Keep the companion editor mounted when navigating between Triage and a chat.
  const orla =
    state &&
    panes(state.root).find(
      (pane) => pane.target.kind === "server" && pane.target.threadRef.threadId === ORLA_THREAD_ID,
    )?.target;
  const active = orla ?? target;
  return (
    <OrlaDockHost
      active={active?.kind === "server" ? active.threadRef : null}
      background={background}
    >
      {state && key ? (
        <PaneGrid route={key} background={background} state={state} setState={setState} />
      ) : (
        children
      )}
    </OrlaDockHost>
  );
}
