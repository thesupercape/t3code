import type { AnyRouter } from "@tanstack/react-router";
import type { EnvironmentId, TodaySnapshot } from "@t3tools/contracts";
import { AsyncResult, type AtomRegistry } from "effect/reactivity";

import { getClientSettings } from "../hooks/useSettings";
import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";
import { hasDesktopNotifications, setTriageNotificationBadge } from "../threadNotifications";
import { todayViewAtomFamily } from "./today/todayViewAtom";
import {
  evaluateTriageNotifications,
  type TriageAlertCandidate,
  type TriageNotifiableEntry,
} from "./orla/triageNotifications.logic";

const NOTIFIED_STORAGE_KEY = "t3code:triage-notified:v1";
const RETENTION_MS = 7 * 86_400_000;
const MAX_ALERTS_PER_TICK = 2;

export interface TriageNotificationSink {
  readonly setBadge: (count: number) => void;
  readonly sendAlert: (alert: TriageAlertCandidate, onClick: () => void) => boolean;
}

export interface TriageNotificationOptions {
  readonly sink?: TriageNotificationSink | undefined;
  readonly now?: (() => number) | undefined;
  readonly isTriageFocused?: (() => boolean) | undefined;
  readonly storage?: Pick<Storage, "getItem" | "setItem"> | null | undefined;
}

interface StoredNotifiedState {
  readonly initialized: boolean;
  readonly map: Map<string, number>;
}

function readNotifiedState(
  storage: Pick<Storage, "getItem" | "setItem"> | null | undefined,
  now: number,
): StoredNotifiedState {
  const map = new Map<string, number>();
  if (!storage) return { initialized: true, map };
  try {
    const raw = storage.getItem(NOTIFIED_STORAGE_KEY);
    if (!raw) return { initialized: false, map };
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return { initialized: false, map };
    const entries =
      parsed.entries && typeof parsed.entries === "object"
        ? (parsed.entries as Record<string, unknown>)
        : parsed;
    for (const [key, value] of Object.entries(entries)) {
      if (typeof value === "number" && Number.isFinite(value) && now - value <= RETENTION_MS) {
        map.set(key, value);
      }
    }
    return { initialized: true, map };
  } catch {
    return { initialized: false, map };
  }
}

function writeNotifiedState(
  storage: Pick<Storage, "getItem" | "setItem"> | null | undefined,
  map: ReadonlyMap<string, number>,
): void {
  if (!storage) return;
  try {
    const entries: Record<string, number> = {};
    for (const [key, at] of map) entries[key] = at;
    storage.setItem(NOTIFIED_STORAGE_KEY, JSON.stringify({ initialized: true, entries }));
  } catch {
    // Ignore storage quota errors.
  }
}

function defaultNotificationSink(): TriageNotificationSink {
  return {
    setBadge: setTriageNotificationBadge,
    sendAlert: (alert, onClick) => {
      const { notificationMode } = getClientSettings();
      if (
        !hasDesktopNotifications(notificationMode) ||
        typeof Notification === "undefined" ||
        Notification.permission !== "granted"
      ) {
        return false;
      }
      try {
        const notification = new Notification(alert.title, {
          body: alert.body,
          tag: `triage:${alert.id}`,
          silent: alert.kind === "due_tomorrow",
        });
        notification.addEventListener("click", () => {
          notification.close();
          onClick();
        });
        return true;
      } catch {
        return false;
      }
    },
  };
}

function isLiveTriageVisibleOnDom(): boolean {
  if (typeof document === "undefined") return false;
  if (document.visibilityState !== "visible" || !document.hasFocus()) return false;
  return Boolean(document.querySelector('[data-live-triage="true"]'));
}

/**
 * Processes one Today snapshot against the triage badge + urgent/security/due-tomorrow notification
 * rules. Exported for isolated dry-run verification without sending real notifications.
 */
export function createTriageNotificationProcessor(
  onOpenTriage: () => void,
  options: TriageNotificationOptions = {},
) {
  const sink = options.sink ?? defaultNotificationSink();
  const getNow = options.now ?? (() => Date.now());
  const isTriageFocused = options.isTriageFocused ?? isLiveTriageVisibleOnDom;
  const storage =
    options.storage !== undefined
      ? options.storage
      : typeof localStorage !== "undefined"
        ? localStorage
        : null;

  const initialState = readNotifiedState(storage, getNow());
  const notified = initialState.map;
  let initialized = initialState.initialized;
  let lastBadge = -1;

  return {
    process(entries: readonly TriageNotifiableEntry[]) {
      const now = getNow();
      const plan = evaluateTriageNotifications(entries, now);
      if (plan.needsYouCount !== lastBadge) {
        lastBadge = plan.needsYouCount;
        sink.setBadge(plan.needsYouCount);
      }

      const viewingTriage = isTriageFocused();
      const sent: TriageAlertCandidate[] = [];
      let changed = false;

      if (!initialized) {
        initialized = true;
        changed = true;
        // On a cold start with no saved notification history, never flood banners for existing backlog:
        // deliver at most one security alert if unfocused, and seed the rest quietly.
        let sentSecurity = false;
        for (const alert of plan.alerts) {
          if (notified.has(alert.dedupKey)) continue;
          if (!viewingTriage && !sentSecurity && alert.kind === "security") {
            if (sink.sendAlert(alert, onOpenTriage)) {
              sent.push(alert);
              sentSecurity = true;
            }
          }
          notified.set(alert.dedupKey, now);
        }
        if (changed) writeNotifiedState(storage, notified);
        return { needsYouCount: plan.needsYouCount, eligible: plan.alerts, sent };
      }

      const alertPriority = (kind: TriageAlertCandidate["kind"]) =>
        kind === "security" ? 0 : kind === "urgent" ? 1 : 2;
      const prioritized = [...plan.alerts].sort(
        (a, b) => alertPriority(a.kind) - alertPriority(b.kind),
      );

      for (const alert of prioritized) {
        if (notified.has(alert.dedupKey)) continue;
        if (viewingTriage) {
          notified.set(alert.dedupKey, now);
          changed = true;
          continue;
        }
        if (sent.length >= MAX_ALERTS_PER_TICK) {
          // Defer remaining alerts to the next tick rather than suppressing them permanently.
          break;
        }
        if (sink.sendAlert(alert, onOpenTriage)) {
          notified.set(alert.dedupKey, now);
          changed = true;
          sent.push(alert);
        }
      }
      if (changed) writeNotifiedState(storage, notified);
      return { needsYouCount: plan.needsYouCount, eligible: plan.alerts, sent };
    },
    reset() {
      if (lastBadge !== 0) {
        lastBadge = 0;
        sink.setBadge(0);
      }
    },
  };
}

/**
 * App-lifetime background service that keeps the T3 icon badge synced with Christine's Needs-you
 * count and delivers urgent/security/due-tomorrow notifications even before she opens Triage.
 */
export function startTriageNotifications(
  registry: AtomRegistry.AtomRegistry,
  router: AnyRouter,
  options: TriageNotificationOptions = {},
): () => void {
  const processor = createTriageNotificationProcessor(
    () => {
      if (typeof window !== "undefined") {
        window.focus();
        void window.desktopBridge?.revealWindow().catch(() => undefined);
      }
      void router.navigate({ to: "/" });
    },
    {
      ...options,
      isTriageFocused:
        options.isTriageFocused ??
        (() => {
          const pathname = router.state.location.pathname;
          return (pathname === "/" || pathname === "") && isLiveTriageVisibleOnDom();
        }),
    },
  );

  let currentEnvId: EnvironmentId | null = null;
  let unsubscribeToday: (() => void) | null = null;

  const stopToday = () => {
    unsubscribeToday?.();
    unsubscribeToday = null;
  };

  const subscribeToPrimary = (envId: EnvironmentId | null) => {
    if (envId === currentEnvId) return;
    currentEnvId = envId;
    stopToday();
    if (!envId) {
      processor.reset();
      return;
    }
    unsubscribeToday = registry.subscribe(
      todayViewAtomFamily({ environmentId: envId, input: {} }),
      (result) => {
        const snapshot: TodaySnapshot | null = AsyncResult.getOrElse(result, () => null);
        if (!snapshot) return;
        processor.process(snapshot.entries as readonly TriageNotifiableEntry[]);
      },
      { immediate: true },
    );
  };

  const unsubscribePrimary = registry.subscribe(primaryEnvironmentIdAtom, subscribeToPrimary, {
    immediate: true,
  });

  return () => {
    unsubscribePrimary();
    stopToday();
    processor.reset();
  };
}
