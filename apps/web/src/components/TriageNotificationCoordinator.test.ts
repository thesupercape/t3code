import { expect, it, vi } from "vite-plus/test";
import {
  createTriageNotificationProcessor,
  type TriageNotificationSink,
} from "./TriageNotificationCoordinator";
import type { TriageNotifiableEntry } from "./orla/triageNotifications.logic";

const NOW = Date.parse("2026-12-17T03:00:00Z"); // Dec 16, 9:00 PM CT

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      data.set(k, v);
    },
  };
}

it("updates badge count and sends dry-run alerts once per urgent/security/due-tomorrow item", () => {
  const badges: number[] = [];
  const alerts: { title: string; body: string; click: () => void }[] = [];
  const sink: TriageNotificationSink = {
    setBadge: (count) => badges.push(count),
    sendAlert: (alert, onClick) => {
      alerts.push({ title: alert.title, body: alert.body, click: onClick });
      return true;
    },
  };
  const openTriage = vi.fn();
  const storage = memoryStorage();
  const processor = createTriageNotificationProcessor(openTriage, {
    sink,
    now: () => NOW,
    isTriageFocused: () => false,
    storage,
  });

  const entries: TriageNotifiableEntry[] = [
    {
      id: "connect:ramp",
      area: "needs",
      client: "IT Ally, LLC",
      title: "Verify Dec 14 Ramp sign-in",
      status: "ready for signoff",
      nextAt: null,
      triage: {
        owner: "Christine",
        question: "Was the Dec 14 Ramp sign-in yours?",
        workKind: "access_alert",
        priority: "urgent",
        clientCode: "ITA",
      },
    },
    {
      id: "connect:routine",
      area: "needs",
      client: "Buckeye Lawn Care & Design",
      title: "Reconnect QuickBooks",
      status: "ready for signoff",
      nextAt: "2026-12-23",
      triage: {
        owner: "Christine",
        question: "Can you reconnect QuickBooks by Dec 23?",
        priority: "normal",
        clientCode: "BLC",
      },
    },
  ];

  // First pass: badge=2, only Ramp triggers an alert.
  const first = processor.process(entries);
  expect(first.needsYouCount).toBe(2);
  expect(badges).toEqual([2]);
  expect(alerts).toHaveLength(1);
  expect(alerts[0]?.title).toBe("Security check · IT Ally");

  // Clicking the alert navigates to Triage.
  alerts[0]!.click();
  expect(openTriage).toHaveBeenCalledTimes(1);

  // Second pass with same snapshot: badge doesn't re-emit, notification is deduplicated.
  const second = processor.process(entries);
  expect(second.sent).toEqual([]);
  expect(badges).toEqual([2]);
  expect(alerts).toHaveLength(1);

  // Clearing all items drops badge to 0.
  processor.process([]);
  expect(badges).toEqual([2, 0]);
});

it("suppresses OS popups while Christine is already focused on Triage", () => {
  const sent: string[] = [];
  const sink: TriageNotificationSink = {
    setBadge: vi.fn(),
    sendAlert: (alert) => {
      sent.push(alert.id);
      return true;
    },
  };
  const processor = createTriageNotificationProcessor(vi.fn(), {
    sink,
    now: () => NOW,
    isTriageFocused: () => true,
    storage: memoryStorage(),
  });
  processor.process([
    {
      id: "connect:ramp",
      area: "needs",
      client: "IT Ally, LLC",
      title: "Verify Dec 14 Ramp sign-in",
      status: "ready for signoff",
      nextAt: null,
      triage: {
        owner: "Christine",
        question: "Was the Dec 14 Ramp sign-in yours?",
        workKind: "access_alert",
        priority: "urgent",
        clientCode: "ITA",
      },
    },
  ]);
  expect(sent).toEqual([]);
});

it("does not flood banners on an unfocused cold start with an existing backlog", () => {
  const sent: string[] = [];
  const sink: TriageNotificationSink = {
    setBadge: vi.fn(),
    sendAlert: (alert) => {
      sent.push(alert.id);
      return true;
    },
  };
  const processor = createTriageNotificationProcessor(vi.fn(), {
    sink,
    now: () => NOW,
    isTriageFocused: () => false,
    storage: memoryStorage(),
  });
  processor.process([
    {
      id: "connect:sec-1",
      area: "needs",
      client: "Client A",
      title: "Unusual sign-in alert",
      status: "ready",
      nextAt: null,
      triage: {
        owner: "Christine",
        workKind: "access_alert",
        priority: "urgent",
        clientCode: "CLA",
      },
    },
    {
      id: "connect:urg-1",
      area: "needs",
      client: "Client B",
      title: "Urgent payroll item 1",
      status: "ready",
      nextAt: null,
      triage: { owner: "Christine", priority: "urgent", clientCode: "CLB" },
    },
    {
      id: "connect:urg-2",
      area: "needs",
      client: "Client C",
      title: "Urgent payroll item 2",
      status: "ready",
      nextAt: null,
      triage: { owner: "Christine", priority: "urgent", clientCode: "CLC" },
    },
    {
      id: "connect:due-1",
      area: "needs",
      client: "Client D",
      title: "Filing due tomorrow",
      status: "ready",
      nextAt: "2026-12-17",
      triage: { owner: "Christine", priority: "normal", clientCode: "CLD" },
    },
  ]);
  // Cold start delivers at most one security alert and seeds the remaining backlog quietly.
  expect(sent).toEqual(["connect:sec-1"]);
});

it("prioritizes security alerts and defers items past the per-tick cap instead of dropping them", () => {
  const sent: string[] = [];
  const sink: TriageNotificationSink = {
    setBadge: vi.fn(),
    sendAlert: (alert) => {
      sent.push(alert.id);
      return true;
    },
  };
  const storage = memoryStorage();
  // Seed as already initialized so we test live arrivals after startup.
  storage.setItem("t3code:triage-notified:v1", JSON.stringify({ initialized: true, entries: {} }));
  const processor = createTriageNotificationProcessor(vi.fn(), {
    sink,
    now: () => NOW,
    isTriageFocused: () => false,
    storage,
  });
  const batch: TriageNotifiableEntry[] = [
    {
      id: "connect:due-1",
      area: "needs",
      client: "Client A",
      title: "Filing due tomorrow",
      status: "ready",
      nextAt: "2026-12-17",
      triage: { owner: "Christine", priority: "normal", clientCode: "CLA" },
    },
    {
      id: "connect:urg-1",
      area: "needs",
      client: "Client B",
      title: "Urgent payroll check",
      status: "ready",
      nextAt: null,
      triage: { owner: "Christine", priority: "urgent", clientCode: "CLB" },
    },
    {
      id: "connect:sec-2",
      area: "needs",
      client: "Client C",
      title: "Unusual sign-in alert",
      status: "ready",
      nextAt: null,
      triage: {
        owner: "Christine",
        workKind: "access_alert",
        priority: "urgent",
        clientCode: "CLC",
      },
    },
  ];
  processor.process(batch);
  // First tick prioritizes security + urgent (cap=2), leaving due-tomorrow deferred.
  expect(sent).toEqual(["connect:sec-2", "connect:urg-1"]);

  // Next tick delivers the deferred third alert instead of having suppressed it permanently.
  processor.process(batch);
  expect(sent).toEqual(["connect:sec-2", "connect:urg-1", "connect:due-1"]);
});
