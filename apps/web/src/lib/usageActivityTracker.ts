import { readDesktopPrimaryBearerToken } from "../environments/primary/desktopAuth";
import { resolvePrimaryEnvironmentHttpUrl } from "../environments/primary/target";

export type ActivitySource =
  | "section_list"
  | "recent_view"
  | "waiting_group"
  | "search"
  | "history_nav"
  | "other";

type ActivityButton =
  | "recent_toggle"
  | "recent_chip_today_yesterday"
  | "recent_chip_last_3_days"
  | "recent_chip_all_unsettled"
  | "recent_chip_followup"
  | "recent_show_settled"
  | "waiting_group"
  | "spoken"
  | "search_focus"
  | "otis_work"
  | "settings"
  | "usage"
  | "connect_link"
  | "history_back"
  | "history_forward"
  | "way_back_go"
  | "way_back_restore"
  | "recent_chip_changes"
  | "show_in_sidebar";

type SectionActivity = { sectionId?: string; sectionName?: string };
type ThreadActivity = SectionActivity & { threadId: string };

type Activity =
  | ({ ev: "sidebar_button"; target: ActivityButton } & SectionActivity)
  | ({ ev: "section_toggle"; collapsed: boolean } & SectionActivity)
  | ({ ev: "section_new_chat" | "section_panel_open" } & SectionActivity)
  | { ev: "section_sort"; target: "recent" | "alphabetical" | "manual" }
  | ({ ev: "chat_open"; source: ActivitySource } & ThreadActivity)
  | ({ ev: "chat_switch"; source: ActivitySource; fromThreadId: string } & ThreadActivity)
  | ({ ev: "followup_toggle"; followup: boolean } & ThreadActivity)
  | { ev: "window_focus" | "window_blur" }
  | { ev: "search"; queryLen: number }
  | ({
      ev: "chat_change";
      changeKind:
        | "moved_section"
        | "settled"
        | "unsettled"
        | "snoozed"
        | "unsnoozed"
        | "archived"
        | "unarchived"
        | "retitled";
      actorKind: "user" | "agent" | "app";
      actorLabel: string;
      fromSectionName?: string;
      fromTitle?: string;
      toTitle?: string;
    } & ThreadActivity);

const FLUSH_MS = 10_000;
const MAX_BATCH = 100;
const ACTIVITY_PATH = "/api/local-activity";

export function createActivityBuffer() {
  let events: Array<Activity & { ts: string }> = [];
  return {
    push(event: Activity, time: Date) {
      events.push({ ...event, ts: time.toISOString() });
      return events.length >= MAX_BATCH;
    },
    drain() {
      const batch = events;
      events = [];
      return batch;
    },
  };
}

let enqueue: ((activity: Activity) => void) | undefined;

function startTracker(): ((activity: Activity) => void) | undefined {
  if (typeof window === "undefined") return () => {};
  let url: URL;
  try {
    url = new URL(resolvePrimaryEnvironmentHttpUrl(ACTIVITY_PATH));
  } catch {
    // Desktop can enable its local environment later.
    return undefined;
  }
  if (!["127.0.0.1", "[::1]", "localhost"].includes(url.hostname)) return () => {};
  const desktop = window.desktopBridge !== undefined;
  if (!desktop && url.origin !== window.location.origin) return () => {};

  const buffer = createActivityBuffer();
  let enabled = true;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let desktopToken: string | null = null;
  if (desktop) {
    void readDesktopPrimaryBearerToken().then(
      (token) => {
        desktopToken = token;
      },
      () => {},
    );
  }

  const stop = () => {
    enabled = false;
    window.removeEventListener("focus", focus);
    window.removeEventListener("blur", blur);
    window.removeEventListener("beforeunload", unload);
    document.removeEventListener("visibilitychange", visibility);
  };
  const flush = (leaving = false) => {
    clearTimeout(timer);
    timer = undefined;
    const events = buffer.drain();
    if (!enabled || events.length === 0) return;
    const body = JSON.stringify({ events });
    if (leaving && !desktop) {
      const blob = new Blob([body], { type: "application/json" });
      if (navigator.sendBeacon?.(url, blob)) return;
    }
    const send = (token: string | null) => {
      if (!enabled || (desktop && !token)) return;
      void fetch(url, {
        method: "POST",
        body,
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        credentials: desktop ? "omit" : "same-origin",
        keepalive: leaving,
      }).then(
        (response) => {
          if (response.status === 404 || response.status === 403) stop();
        },
        () => {},
      );
    };
    if (desktop && !desktopToken) {
      void readDesktopPrimaryBearerToken().then(send, () => {});
    } else {
      send(desktopToken);
    }
  };
  const record = (activity: Activity) => {
    if (!enabled) return;
    if (buffer.push(activity, new Date())) flush();
    else timer ??= setTimeout(flush, FLUSH_MS);
  };
  const focus = () => record({ ev: "window_focus" });
  const blur = () => record({ ev: "window_blur" });
  const unload = () => flush(true);
  const visibility = () => {
    if (document.visibilityState === "hidden") unload();
  };
  window.addEventListener("focus", focus);
  window.addEventListener("blur", blur);
  window.addEventListener("beforeunload", unload);
  document.addEventListener("visibilitychange", visibility);
  if (document.hasFocus()) focus();
  return record;
}

export function startLocalActivityTracking(): void {
  enqueue ??= startTracker();
}

export function trackLocalActivity(activity: Activity): void {
  startLocalActivityTracking();
  enqueue?.(activity);
}
