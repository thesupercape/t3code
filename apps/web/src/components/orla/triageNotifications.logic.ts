/* oxlint-disable t3code/no-untranslated-copy -- Christine's private triage badge and alert filter */

import { isSecurityOrAccessAlert, snoozeAt } from "./triageFormat";

export interface TriageNotifiableEntry {
  readonly id: string;
  readonly area: "needs" | "working" | "done";
  readonly client: string | null;
  readonly title: string;
  readonly status: string | null;
  readonly nextAt: string | null;
  readonly triage?:
    | {
        readonly eligible?: boolean | undefined;
        readonly blockedBy?: string | undefined;
        readonly outcome?: "proved_done" | "not_needed" | "answered" | undefined;
        readonly owner?: string | undefined;
        readonly actingOwner?: string | undefined;
        readonly question?: string | undefined;
        readonly workKind?: string | undefined;
        readonly snoozedUntil?: string | undefined;
        readonly remind?: string | undefined;
        readonly assignedElsewhere?: boolean | undefined;
        readonly priority: string;
        readonly clientCode: string;
      }
    | undefined;
}

export type TriageAlertKind = "security" | "urgent" | "due_tomorrow";

export interface TriageAlertCandidate {
  readonly id: string;
  readonly dedupKey: string;
  readonly kind: TriageAlertKind;
  readonly client: string;
  readonly title: string;
  readonly body: string;
  readonly dueDate: string | null;
}

export interface TriageNotificationPlan {
  readonly needsYouCount: number;
  readonly alerts: readonly TriageAlertCandidate[];
}

const centralDayFmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Chicago",
});

const SYSTEM_NOISE_PATTERN =
  /(?:^\s*(?:system(?: message| status)?[:\]]|\[system\]|(?:Mavis|Millie)\s*·\s*Check\s+T3|Mavis\s*·\s*Check\s+com\.|Build\s*&\s*review\s+T3\s+Code|Hand\s+off\s+combined\s+T3\s+UI|Check\s+the\s+December\s+\d+\s+T3\s+restart|T3\s+held\s+this\s+work|Fix\s+or\s+escalate\.|Two\s+consecutive\s+successes|Verified\s+staff\s+installation|\/(?:root|agent)\b)|\b(?:tool_call|turn_aborted|heartbeat\s+ok|runtime\s+request\s+id|auto[- ]resume|exit\s+code\s+\d+|subagent\s+notification)\b)/i;

function centralDay(ms: number): string {
  return centralDayFmt.format(ms);
}

function addDaysCentral(isoDay: string, deltaDays: number): string {
  const noonUtc = Date.parse(isoDay + "T18:00:00Z");
  if (!Number.isFinite(noonUtc)) return isoDay;
  return centralDay(noonUtc + deltaDays * 86_400_000);
}

function cleanClientLabel(raw?: string | null): string {
  const value = (raw ?? "").trim().replace(/\s+/g, " ");
  if (!value) return "Triage";
  const stripped = value
    .replace(/^(?:HT|HTA|HTC|HST|BE|BEC)\s+[A-Z0-9]{2,6}\s+/, "")
    .replace(/\s+\([A-Z]{2,5}\)$/, "")
    .trim();
  return (stripped || value).replace(/,?\s+(?:LLC|Inc\.?|PLLC|Ltd\.?)$/i, "").trim() || value;
}

function normalizeDueDate(nextAt: string | null): string | null {
  if (!nextAt) return null;
  const trimmed = nextAt.trim();
  if (/^\d{4}-\d\d-\d\d/.test(trimmed)) return trimmed.slice(0, 10);
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) return null;
  return centralDay(parsed);
}

function isSystemNoise(entry: TriageNotifiableEntry): boolean {
  const code = (entry.triage?.clientCode ?? "").trim().toUpperCase();
  if (code === "SYS") return true;
  const text = `${entry.triage?.question ?? ""} ${entry.title}`.trim();
  return SYSTEM_NOISE_PATTERN.test(text);
}

/**
 * Determines whether a Connect triage entry currently counts as an open "Needs you" item.
 */
function isActiveNeedsYouEntry(entry: TriageNotifiableEntry, nowMs: number): boolean {
  if (!entry.id.startsWith("connect:") || !entry.triage) return false;
  if (isSystemNoise(entry)) return false;
  if (entry.area === "done" || entry.triage.outcome) return false;
  if (entry.triage.eligible === false || entry.triage.blockedBy) return false;
  if (entry.triage.snoozedUntil) {
    const snoozeMs = snoozeAt(entry.triage.snoozedUntil);
    if (Number.isFinite(snoozeMs) && snoozeMs > nowMs) return false;
  }

  // Check Client contact waiting items BEFORE assignedElsewhere, because Connect marks
  // Client contact watching loops as assignedElsewhere=true even when their follow-up date passed.
  const todayStr = centralDay(nowMs);
  if (entry.triage.owner === "Client contact") {
    const replied = (entry.status ?? "").trim().toLowerCase() === "client replied";
    const remind = entry.triage.remind?.trim() ?? "";
    const remindPassed = /^\d{4}-\d\d-\d\d$/.test(remind) && remind <= todayStr;
    return replied || remindPassed;
  }

  if (entry.triage.assignedElsewhere || (entry.triage.owner && entry.triage.owner !== "Christine"))
    return false;

  return entry.area === "needs" || entry.triage.owner === "Christine";
}

/**
 * Classifies whether an open Needs-you item warrants an immediate OS notification.
 * Finding 7 rule: notify ONLY for urgent items, security items, and items due tomorrow (or today/overdue).
 * Routine items wait for the morning summary line.
 */
export function classifyTriageAlert(
  entry: TriageNotifiableEntry,
  nowMs: number,
): TriageAlertCandidate | null {
  if (!isActiveNeedsYouEntry(entry, nowMs)) return null;
  const triage = entry.triage!;
  const questionText = (triage.question || entry.title || "").trim();
  const isSecurity = isSecurityOrAccessAlert({
    workKind: triage.workKind,
    question: questionText,
    text: entry.title,
  });
  const isUrgent = triage.priority === "urgent" || triage.priority === "today";

  const todayStr = centralDay(nowMs);
  const tomorrowStr = addDaysCentral(todayStr, 1);
  const dueDate = normalizeDueDate(entry.nextAt);
  const isDueTomorrowOrSooner = dueDate !== null && dueDate <= tomorrowStr;

  let kind: TriageAlertKind | null = null;
  if (isSecurity) kind = "security";
  else if (isUrgent) kind = "urgent";
  else if (isDueTomorrowOrSooner) kind = "due_tomorrow";

  if (!kind) return null;

  // oxlint-disable-next-line t3code/no-rpc-permission-bypass -- Bookkeeping client name, not an RPC client.
  const client = cleanClientLabel(entry.client);
  const heading =
    kind === "security"
      ? `Security check · ${client}`
      : kind === "urgent"
        ? `Urgent · ${client}`
        : dueDate && dueDate < todayStr
          ? `Overdue · ${client}`
          : dueDate === todayStr
            ? `Due today · ${client}`
            : `Due tomorrow · ${client}`;

  // Dedup key stays stable across 30s refreshes so Christine is never spammed,
  // while re-alerting if a routine item escalates to due_tomorrow on a later day.
  const dedupKey = `${entry.id}:${kind}:${dueDate ?? todayStr}`;

  return {
    id: entry.id,
    dedupKey,
    kind,
    client,
    title: heading,
    body: questionText,
    dueDate,
  };
}

export function countActiveTriageNeeds(entries: readonly TriageNotifiableEntry[], nowMs: number) {
  return entries.filter((entry) => isActiveNeedsYouEntry(entry, nowMs)).length;
}

export function evaluateTriageNotifications(
  entries: readonly TriageNotifiableEntry[],
  nowMs: number,
): TriageNotificationPlan {
  let needsYouCount = 0;
  const alerts: TriageAlertCandidate[] = [];
  for (const entry of entries) {
    if (!isActiveNeedsYouEntry(entry, nowMs)) continue;
    needsYouCount += 1;
    const alert = classifyTriageAlert(entry, nowMs);
    if (alert) alerts.push(alert);
  }
  return { needsYouCount, alerts };
}
