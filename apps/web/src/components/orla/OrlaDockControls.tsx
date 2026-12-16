/* oxlint-disable t3code/no-untranslated-copy -- Christine's private Orla panel */
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { ORLA_THREAD_ID, ThreadId, type ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import { PanelLeftIcon, PanelRightIcon, BotIcon } from "lucide-react";
import { create } from "zustand";

import { randomUUID } from "../../lib/utils";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { useQuietThreadShell } from "../../state/entities";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { closeThreadPopout, revealThreadPopout, useThreadPopout } from "../../threadPopoutStore";
import { isThreadRoutePathname } from "../../threadRoutes";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";

const browserWindowPrefix = "t3-orla:";
const useBrowserWindows = create<{ children: ReadonlyMap<string, Window> }>(() => ({
  children: new Map(),
}));

function setBrowserWindow(id: string, child: Window | null) {
  useBrowserWindows.setState((state) => {
    const children = new Map(state.children);
    if (child) children.set(id, child);
    else children.delete(id);
    return { children };
  });
}

// Use a separate browser route so background throttling of the opener cannot freeze Orla.
export function openBrowserOrla(ref: ScopedThreadRef, href: string) {
  const current = useBrowserWindows.getState().children.get(ref.environmentId);
  if (current && !current.closed) {
    current.focus();
    return;
  }
  let child: Window | null;
  try {
    child = window.open(href, browserWindowPrefix + randomUUID(), "popup,width=600,height=850");
  } catch {
    child = null;
  }
  if (!child || child.closed) {
    toastManager.add({
      type: "error",
      title: "Orla stayed here. Allow pop-ups for this site and try again.",
    });
    return;
  }
  setBrowserWindow(ref.environmentId, child);
  // Closing a tab with the browser controls does not reliably fire pagehide.
  const timer = window.setInterval(() => {
    if (!child.closed) return;
    window.clearInterval(timer);
    if (useBrowserWindows.getState().children.get(ref.environmentId) === child)
      setBrowserWindow(ref.environmentId, null);
  }, 500);
}

const layout = Schema.Struct({
  side: Schema.Literals(["left", "right"]),
  width: Schema.Number,
  open: Schema.Boolean,
});
const initial: typeof layout.Type = { side: "right", width: 460, open: false };
export function useOrlaDock() {
  const primary = usePrimaryEnvironmentId();
  const ref = primary ? scopeThreadRef(primary, ThreadId.make(ORLA_THREAD_ID)) : null;
  const shell = useQuietThreadShell(ref);
  const desktop = useThreadPopout(ref);
  const browser = useBrowserWindows((state) => (primary ? state.children.get(primary) : null));
  const detached = !window.desktopBridge && window.name.startsWith(browserWindowPrefix);
  const [dock, save] = useLocalStorage("t3code:orla-dock:v1:" + primary, initial, layout);
  return {
    dock,
    save,
    ref: shell && shell.archivedAt === null && shell.deletedAt == null ? ref : null,
    popped: desktop || browser,
    browser,
    detached,
  };
}

export function DockBack({ threadRef }: { threadRef: ScopedThreadRef }) {
  const { save, browser, detached } = useOrlaDock();
  const navigate = useNavigate();
  const onOrla = useRouterState({
    select: (s) => isThreadRoutePathname(s.location.pathname, threadRef),
  });
  function attach(side: "left" | "right") {
    save((current) => ({ ...current, side, open: true }));
    if (detached) {
      window.opener?.focus();
      window.close();
      return;
    }
    if (browser) {
      browser.close();
      setBrowserWindow(threadRef.environmentId, null);
    } else closeThreadPopout(threadRef);
    if (onOrla) void navigate({ to: "/" });
    void window.desktopBridge?.revealWindow();
  }
  return (
    <div className="flex flex-wrap items-center gap-1">
      <Button size="xs" variant="outline" onClick={() => attach("left")}>
        <PanelLeftIcon />
        Dock left
      </Button>
      <Button size="xs" variant="outline" onClick={() => attach("right")}>
        <PanelRightIcon />
        Dock right
      </Button>
    </div>
  );
}

export function OrlaToggle() {
  const { dock, save, ref, popped, browser } = useOrlaDock();
  if (!ref) return null;
  return (
    <Button
      variant={dock.open && !popped ? "secondary" : "outline"}
      size="sm"
      aria-label={popped ? "Show Orla window" : dock.open ? "Close Orla" : "Open Orla"}
      aria-pressed={dock.open && !popped}
      onClick={() => {
        if (browser) browser.focus();
        else if (popped) revealThreadPopout(ref);
        else save((current) => ({ ...current, open: !current.open }));
      }}
    >
      <BotIcon aria-hidden />
      Orla
    </Button>
  );
}
