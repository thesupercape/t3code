import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useEffect, useRef } from "react";
import {
  startLocalActivityTracking,
  trackLocalActivity,
  type ActivitySource,
} from "../lib/usageActivityTracker";
import { readThreadShell } from "../state/entities";

let pending: { key: string; source: ActivitySource } | undefined;
let historyNavigation = false;

function sectionOf(thread: ScopedThreadRef) {
  const sectionId = readThreadShell(thread)?.sectionId;
  return sectionId ? { sectionId } : {};
}

export function recordLocalActivityNavigation(
  target: ScopedThreadRef,
  currentKey: string | null,
  source?: ActivitySource,
) {
  historyNavigation = false;
  pending = undefined;
  if (!source) return;
  const key = scopedThreadKey(target);
  if (key === currentKey) {
    trackLocalActivity({
      ev: "chat_open",
      threadId: target.threadId,
      source,
      ...sectionOf(target),
    });
  } else {
    pending = { key, source };
  }
}

export function useLocalActivityNavigation(thread: ScopedThreadRef | null): void {
  const previousThread = useRef<ScopedThreadRef | null>(null);
  const environmentId = thread?.environmentId;
  const threadId = thread?.threadId;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts window activity recording and subscribes to browser history while mounted.
  useEffect(() => {
    startLocalActivityTracking();
    const pop = () => {
      historyNavigation = true;
    };
    window.addEventListener("popstate", pop);
    return () => window.removeEventListener("popstate", pop);
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records committed route changes in the external local activity writer.
  useEffect(() => {
    const previous = previousThread.current;
    const current = environmentId && threadId ? scopeThreadRef(environmentId, threadId) : null;
    previousThread.current = current;
    const key = current && scopedThreadKey(current);
    const source = historyNavigation
      ? "history_nav"
      : pending?.key === key
        ? pending.source
        : "other";
    historyNavigation = false;
    pending = undefined;
    if (!current || (previous && scopedThreadKey(previous) === key)) return;
    const section = sectionOf(current);
    trackLocalActivity({ ev: "chat_open", threadId: current.threadId, source, ...section });
    if (previous) {
      trackLocalActivity({
        ev: "chat_switch",
        threadId: current.threadId,
        fromThreadId: previous.threadId,
        source,
        ...section,
      });
    }
  }, [environmentId, threadId]);
}
