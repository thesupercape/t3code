/* oxlint-disable t3code/no-untranslated-copy -- Christine's private bookkeeping triage formatting */
import type { Point } from "./orlaTriage.logic";

export type DecisionKind = "approve" | "answer" | "review";
export type ActingOwner = "Orla" | "Millie" | "Tricia" | "Wanda" | "Micky";
export type QuestionMode =
  | "yes_no"
  | "self_task"
  | "yes_no_date"
  | "yes_no_detail"
  | "choice"
  | "reply_date"
  | "reply";

interface DecisionConsequences {
  mode: QuestionMode;
  choices: readonly string[];
  choicesExplicit?: boolean | undefined;
  yesEffect?: string | undefined;
  noEffect?: string | undefined;
  defaultNote: string;
  snoozeNote?: string | undefined;
}

export interface ShapedDecision {
  kind: DecisionKind;
  kindLabel: "Approve" | "Answer" | "Review";
  title: string;
  clientName: string;
  amount: string;
  dueText: string;
  dueUrgency: "red" | "amber" | "neutral";
  waitingFor: string;
  routeTo: ActingOwner;
  urgent: boolean;
  protectedUrgency: boolean;
  fastAnswer: boolean;
  canSnooze: boolean;
  snoozeUntilDate: string;
  snoozeReturnLabel: string;
  change?: string | undefined;
  minutes: number;
  consequences: DecisionConsequences;
}

const ACTING_OWNERS = new Set<string>(["Orla", "Millie", "Tricia", "Wanda", "Micky"]);
const SELF_TASK_WORK_KINDS = new Set<string>([
  "tax_access",
  "firm_access",
  "payroll_access",
  "bank_access",
  "reconnect",
]);
const TWO_DAYS_MS = 2 * 86_400_000;
const SEVEN_DAYS_MS = 7 * 86_400_000;

const shortWeekdayDate = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  weekday: "short",
  month: "short",
  day: "numeric",
});

const shortWeekday = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  weekday: "short",
});

const centralDateTime = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

const centralTimeOnly = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  hour: "numeric",
  minute: "2-digit",
});

const centralParts = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Chicago",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  weekday: "short",
});

export function formatFullDollars(text: string): string {
  if (!text) return "";
  return text
    .replace(/\$(\d+(?:\.\d+)?)([kKmM])\b/g, (_, raw: string, unit: string) => {
      const amount = Number(raw) * (unit.toLowerCase() === "m" ? 1_000_000 : 1_000);
      if (!Number.isFinite(amount)) return `$${raw}${unit}`;
      return (
        "$" +
        amount.toLocaleString("en-US", {
          maximumFractionDigits: Number.isInteger(amount) ? 0 : 2,
          minimumFractionDigits: Number.isInteger(amount) ? 0 : 2,
        })
      );
    })
    .replace(/\$(\d{4,})(\.\d{2})?\b/g, (_, whole: string, cents: string | undefined) => {
      const formatted = Number(whole).toLocaleString("en-US");
      return "$" + formatted + (cents && cents !== ".00" ? cents : "");
    })
    .replace(/(\$\d{1,3}(?:,\d{3})*)\.00\b/g, "$1");
}

export function cleanClientName(raw?: string): string {
  const value = (raw ?? "").trim().replace(/\s+/g, " ");
  if (!value) return "General";
  const stripped = value
    .replace(/^(?:HT|HTA|HTC|HST|BE|BEC)\s+[A-Z0-9]{2,6}\s+/, "")
    .replace(/\s+\([A-Z]{2,5}\)$/, "")
    .trim();
  const normalized = stripped || value;
  return normalized.replace(/,?\s+(?:LLC|Inc\.?|PLLC|Ltd\.?)$/i, "").trim() || normalized;
}

export function cleanBookkeeperWords(text: string): string {
  if (!text) return "";
  return formatFullDollars(text)
    .replace(/\bQBO\b/g, "QuickBooks")
    .replace(/\bConnect cards\b/gi, "open items")
    .replace(/\bConnect card\b/gi, "open item")
    .replace(/\bPayables\b/g, "AP")
    .replace(/\bReceivables\b/g, "AR")
    .replace(/\bready_for_signoff\b/gi, "ready for review")
    .replace(/\bproved_done\b/gi, "done")
    .replace(/\bnot_needed\b/gi, "closed")
    .replace(/\s+/g, " ")
    .trim();
}

export function formatDueDay(due?: string, dueMs?: number): string {
  if (!due && !Number.isFinite(dueMs ?? Infinity)) return "";
  if (due && /^\d{4}-\d\d-\d\d$/.test(due)) {
    const noonUtc = Date.parse(due + "T18:00:00Z");
    if (Number.isFinite(noonUtc)) {
      return "Due " + shortWeekdayDate.format(noonUtc).replace(",", "");
    }
  }
  const stamp = dueMs !== undefined && Number.isFinite(dueMs) ? dueMs : Date.parse(due ?? "");
  if (!Number.isFinite(stamp)) return "";
  return "Due " + shortWeekdayDate.format(stamp).replace(",", "");
}

export function formatSourceTimestamp(iso?: string): string {
  if (!iso) return "";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  return centralDateTime.format(ms) + " CT";
}

export function formatShortClockCentral(ms: number): string {
  if (!Number.isFinite(ms)) return "";
  return centralTimeOnly.format(ms);
}

export function nextBusinessDayCentral(nowMs: number): string {
  // Advance at least 1 calendar day in Central time, skipping Saturday and Sunday.
  let probe = nowMs + 86_400_000;
  for (let i = 0; i < 4; i++) {
    const parts = Object.fromEntries(
      centralParts.formatToParts(probe).map((part) => [part.type, part.value]),
    );
    const wd = (parts.weekday ?? "").toLowerCase();
    if (wd !== "sat" && wd !== "sun" && parts.year && parts.month && parts.day) {
      return `${parts.year}-${parts.month}-${parts.day}`;
    }
    probe += 86_400_000;
  }
  const fallback = Object.fromEntries(
    centralParts.formatToParts(nowMs + 86_400_000).map((part) => [part.type, part.value]),
  );
  return `${fallback.year}-${fallback.month}-${fallback.day}`;
}

const centralDay = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" });

export function snoozeAt(value?: string) {
  if (!value) return NaN;
  if (!/^\d{4}-\d\d-\d\d$/.test(value)) return Date.parse(value);
  // Midnight is UTC−5 or UTC−6. At 05:00 UTC the Central day tells us which.
  const early = Date.parse(value + "T05:00:00Z");
  return Number.isFinite(early) && centralDay.format(early) !== value ? early + 3_600_000 : early;
}

export function formatSnoozeReturnLabel(isoOrDate?: string): string {
  if (!isoOrDate) return "next morning 8 AM";
  const ms = snoozeAt(isoOrDate);
  if (!Number.isFinite(ms)) return "next morning 8 AM";
  const wd = shortWeekday.format(ms);
  const timeText = centralTimeOnly.format(ms).replace(/:00\s*/, " ");
  return `${wd} ${timeText}`;
}

const AVOIDANCE_BEFORE =
  /\b(?:avoid(?:\s+another)?|save|prevent|penalty(?:\s+of)?|fine(?:\s+of)?|late\s+fee(?:\s+of)?)\s+(?:a\s+|an\s+|another\s+)?$/i;
const AVOIDANCE_AFTER = /^\s*(?:minimum|penalty|fine|late\s+fee|fee\s+penalty)\b/i;

export function extractPrimaryAmount(point: Point): string {
  const sources = [
    point.question,
    point.actionTitle,
    point.text,
    point.detail,
    point.answer?.think,
    point.answer?.fix,
    ...(point.facts ?? []),
  ];
  // Match shorthand, comma-formatted, and unformatted currency amounts without partial prefix matches.
  const dollarPattern =
    /\$\d+(?:\.\d+)?[kKmM]\b|\$\d{1,3}(?:,\d{3})+(?:\.\d{2})?(?!\d)|\$\d+(?:\.\d{2})?(?!\d|\.\d|[kKmM])/g;
  for (const source of sources) {
    if (!source) continue;
    for (const match of source.matchAll(dollarPattern)) {
      const token = match[0];
      const start = match.index ?? 0;
      const before = source.slice(Math.max(0, start - 36), start);
      const after = source.slice(start + token.length, start + token.length + 24);
      if (AVOIDANCE_BEFORE.test(before) || AVOIDANCE_AFTER.test(after)) continue;
      const formatted = formatFullDollars(token);
      if (formatted && formatted !== "$0") return formatted;
    }
  }
  return "";
}

export function extractChange(point: Point): string | undefined {
  const corpus = [
    point.detail,
    point.changes,
    point.answer?.changed,
    point.answer?.think,
    point.question,
    point.text,
    ...(point.facts ?? []),
  ]
    .filter(Boolean)
    .join(" ");
  if (!corpus) return undefined;

  const formMatch =
    /\bkept\s+Form\s+([A-Z0-9-]+)[\s\S]{0,80}?\b(?:approved setting is|to)\s+Form\s+([A-Z0-9-]+)\b/i.exec(
      corpus,
    ) ?? /\bForm\s+([A-Z0-9-]+)\s+(?:to|→|->)\s+(?:Form\s+)?([A-Z0-9-]+)\b/i.exec(corpus);
  if (formMatch && formMatch[1] !== formMatch[2]) {
    return `Tax form ${formMatch[1]} → ${formMatch[2]}`;
  }

  const dueMove =
    /\bdue\s+(?:date\s+)?(?:moved|changed|updated|shifted)?\s*(?:from\s+)?((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2})\s*(?:to|→|->)\s*((?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2})\b/i.exec(
      corpus,
    );
  if (dueMove && dueMove[1] !== dueMove[2]) {
    return `Due ${dueMove[1]} → ${dueMove[2]}`;
  }

  const invMove =
    /\brenumber(?:ed|ing)?\s+(?:[\w-]+\s+){0,3}?(INV-\d+|\d{4,8})\s+to\s+(INV-\d+|\d{4,8})\b/i.exec(
      corpus,
    );
  if (invMove && invMove[1] !== invMove[2]) {
    return `${invMove[1]} → ${invMove[2]}`;
  }

  const moneyMove =
    /\b(?:adjusted|changed|updated|moved|went|from)\s+(\$\d[\d,]*(?:\.\d{2})?|\$\d+(?:\.\d+)?[kKmM])\s+(?:to|→|->)\s+(\$\d[\d,]*(?:\.\d{2})?|\$\d+(?:\.\d+)?[kKmM])\b/i.exec(
      corpus,
    );
  if (moneyMove && moneyMove[1] !== moneyMove[2]) {
    return `${formatFullDollars(moneyMove[1]!)} → ${formatFullDollars(moneyMove[2]!)}`;
  }

  const hoursMove =
    /\bfrom\s+(\d+(?:\.\d+)?\s+hours?)\s+to\s+(\d+(?:\.\d+)?(?:\s+hours?)?)\b/i.exec(corpus);
  if (hoursMove) {
    const right = /hours?/i.test(hoursMove[2]!) ? hoursMove[2]! : hoursMove[2]! + " hours";
    return `${hoursMove[1]} → ${right}`;
  }

  return undefined;
}

export function isSecurityOrAccessAlert(
  point: Pick<Point, "workKind" | "question" | "actionTitle" | "text">,
): boolean {
  if (point.workKind === "access_alert") return true;
  const alert =
    /\b(?:unauthorized|fraud(?:ulent)?|phishing|mfa|breach|compromised|break-in|locked out|lock[ -]?out|account[ -](?:is )?locked|(?:security|sign[ -]?in|log[ -]?in|access) (?:alert|warning|incident|issue|blocked|denied|lost|failed)|(?:suspicious|unrecognized|failed|unusual) (?:activity|sign[ -]?in|log[ -]?in|access)|access request|(?:restore|grant|lost|revoke) access)\b/i;
  return [point.question, point.actionTitle, point.text].some(
    (value) => value && alert.test(value.replace(/\bsocial[\s-]+security\b/gi, " ")),
  );
}

export function isUrgentDecision(
  point: Point,
  dueMs: number,
  nowMs: number,
  followUp = false,
): boolean {
  if (point.priorityTier)
    return (
      point.priorityTier === "protected" ||
      point.priorityTier === "today" ||
      point.priority === "today" ||
      followUp
    );
  if (followUp) return true;
  if (point.priority === "urgent" || point.priority === "today") return true;
  if (isSecurityOrAccessAlert(point)) return true;
  if (Number.isFinite(dueMs) && dueMs <= nowMs + TWO_DAYS_MS) return true;
  return false;
}

export function resolveActingOwner(point: Point): ActingOwner {
  const explicit = (point.actingOwner ?? "").trim();
  if (ACTING_OWNERS.has(explicit)) return explicit as ActingOwner;
  const owner = (point.owner ?? "").trim();
  if (ACTING_OWNERS.has(owner)) return owner as ActingOwner;
  return "Orla";
}

export function classifyDecisionKind(point: Point): DecisionKind {
  const q = (point.question || point.text || "").trim();
  const action = (point.actionTitle || "").trim();
  const corpus = [q, action, point.detail, point.workKind].filter(Boolean).join(" ");

  if (
    (point.workKind && SELF_TASK_WORK_KINDS.has(point.workKind)) ||
    /\b(?:reconnect\s+quickbooks|renew\s+[^?]*quickbooks\s+connection|duplicate\s+(?:bank\s+)?opening\s+entry|duplicate\s+number|closed\s+period|classify\s+[^?]*draws)\b/i.test(
      corpus,
    )
  ) {
    return "review";
  }
  if (
    /^(?:was|what|who|which|does|do|can you see|should we use|should\s+\w+\s+split|how\s+should)\b/i.test(
      q,
    )
  ) {
    return "answer";
  }
  if (
    point.thread?.hasPendingApprovals ||
    /^(?:may we send|approve\b|should we send|should we pay|close all\b|is the [^?]*draft[^?]*ready for you to send)/i.test(
      q,
    ) ||
    /^(?:approve sending|approve\b|send\b[^?]*cancellation)/i.test(action)
  ) {
    return "approve";
  }
  if (/\b(?:reconcil|review|verify|audit|opening entry|duplicate)\b/i.test(corpus)) {
    return "review";
  }
  if (/\b(?:approve|sign[- ]?off|release|send draft|cancel)\b/i.test(corpus)) {
    return "approve";
  }
  return "answer";
}

function kindLabel(kind: DecisionKind): "Approve" | "Answer" | "Review" {
  return kind === "approve" ? "Approve" : kind === "answer" ? "Answer" : "Review";
}

export function formatDecisionTitle(point: Point, isNeedsYou: boolean): string {
  const raw = (isNeedsYou ? point.question || point.text : point.actionTitle || point.text || "")
    .trim()
    .replace(/\s+/g, " ");
  const cleaned = cleanBookkeeperWords(raw);
  if (!cleaned) return point.done ? "Completed item" : "Review client item";
  if (!isNeedsYou) {
    return cleaned.length > 105 ? cleaned.slice(0, 102).replace(/\s+\S*$/, "") + "…" : cleaned;
  }
  const capitalized = cleaned[0]!.toUpperCase() + cleaned.slice(1);
  if (capitalized.endsWith("?")) return capitalized;
  const trimmed = capitalized.replace(/[.!]+$/, "");
  return trimmed + "?";
}

export function classifyQuestionMode(point: Point): {
  mode: QuestionMode;
  choices: readonly string[];
  choicesExplicit?: boolean | undefined;
} {
  if (
    point.checkRequired ||
    point.decisionClass === "check_draft" ||
    (point.decisionClass === "draft_review" && point.mayBeStale)
  ) {
    return { mode: "reply", choices: [] };
  }
  const classifyChoices = (
    rawChoices: readonly string[] | undefined,
    isExplicit: boolean,
  ): { mode: QuestionMode; choices: readonly string[]; choicesExplicit?: boolean } | null => {
    if (!rawChoices?.length) return null;
    const nonEmptyChoices = rawChoices
      .map((choice) => cleanBookkeeperWords(choice))
      .filter((choice) => choice.length > 0);
    // Plain Yes/No choice lists fall through so two-part payment questions and optional-No-reason work properly.
    const isBinaryYesNo =
      nonEmptyChoices.length === 2 &&
      nonEmptyChoices.every((choice) => /^(?:yes|no)$/i.test(choice.trim()));
    if (nonEmptyChoices.length >= 2 && !isBinaryYesNo) {
      const shortChoices = nonEmptyChoices.filter((choice) => choice.length <= 48);
      if (shortChoices.length === nonEmptyChoices.length && shortChoices.length <= 6) {
        return { mode: "choice", choices: shortChoices, choicesExplicit: isExplicit };
      }
      if (isExplicit) {
        return { mode: "reply", choices: [] };
      }
    }
    return null;
  };

  // Explicit Connect choices take top priority.
  const explicitResult = classifyChoices(point.choices, true);
  if (explicitResult) return explicitResult;

  const q = cleanBookkeeperWords(point.question || point.text || "");

  if (
    (point.workKind && SELF_TASK_WORK_KINDS.has(point.workKind)) ||
    /^(?:can|could)\s+you\s+(?:renew|reconnect|verify\b[^?]*\baccess|check\b[^?]*\baccess|see\b[^?]*\b(?:report|history|portal|account)|grant|enable|add\s+access|sign\s+in|log\s+in)\b/i.test(
      q,
    ) ||
    /\b(?:reconnect|renew)\b[^?]*\b(?:quickbooks|bank\s+feed|connection)\b/i.test(q)
  ) {
    return { mode: "self_task", choices: [] };
  }

  // Required payment-date or detail questions must never be bypassed by generated suggestions.
  if (
    /^(?:should|may|can|could|do|does|approve)\b[^?]*\b(?:and\s+)?what\s+(?:payment\s+)?(?:date|timing|day)\b/i.test(
      q,
    )
  ) {
    return { mode: "yes_no_date", choices: [] };
  }

  if (/^(?:should|may|can|could|approve)\b[^?]*,\s+and\s+(?:what|how|which|who|when)\b/i.test(q)) {
    return { mode: "yes_no_detail", choices: [] };
  }

  if (/^what\s+(?:payment\s+)?(?:date|timing)\s+can\s+we\s+give\b/i.test(q)) {
    return { mode: "reply_date", choices: [] };
  }

  if ((point.priorityKind ?? point.decisionClass) === "fast_answer") {
    const pair =
      /^(?:choose |pick |use )?([\w-]+(?: [\w-]+){0,3}) (?:or|vs\.?) ([\w-]+(?: [\w-]+){0,3})[?.]?$/i.exec(
        q,
      );
    if (pair) return { mode: "choice", choices: [pair[1]!, pair[2]!], choicesExplicit: true };
    if (/^(?:use|keep|allow|enable|disable|would you like)\b.*\?$/i.test(q))
      return { mode: "yes_no", choices: [] };
  }

  // Generated one-tap choices apply to A-or-B and open-ended items after required-detail checks.
  const suggestedResult = classifyChoices(point.suggestedAnswers, false);
  if (suggestedResult) return suggestedResult;

  const openEnded = /^(?:what\b|who\b|which\b|how\b)/i.test(q);
  if (
    !openEnded &&
    /^(?:may|should|can|could|was|were|is|are|does|do|close|approve|confirm|send|pay|verify)\b/i.test(
      q,
    )
  ) {
    return { mode: "yes_no", choices: [] };
  }

  return { mode: "reply", choices: [] };
}

export function buildConsequences(
  point: Point,
  routeTo: ActingOwner,
  canSnooze: boolean,
  snoozeReturnLabel: string,
): DecisionConsequences {
  const { mode, choices, choicesExplicit } = classifyQuestionMode(point);
  const yesEffect = point.yesEffect ? cleanBookkeeperWords(point.yesEffect) : undefined;
  const noEffect = point.noEffect ? cleanBookkeeperWords(point.noEffect) : undefined;
  const defaultNote = `Goes to ${routeTo}. Nothing moves money or emails a client on its own.`;
  const snoozeNote = canSnooze ? `Not now: back on your list ${snoozeReturnLabel}.` : undefined;
  return {
    mode,
    choices,
    ...(choicesExplicit !== undefined ? { choicesExplicit } : {}),
    yesEffect,
    noEffect,
    defaultNote,
    snoozeNote,
  };
}

export function estimateMinutes(point: Point, kind: DecisionKind): number {
  const corpus = [point.question, point.actionTitle, point.text, point.detail]
    .filter(Boolean)
    .join(" ");
  if (
    (point.workKind && SELF_TASK_WORK_KINDS.has(point.workKind)) ||
    /\b(?:reconnect\s+quickbooks|renew\s+[^?]*quickbooks|duplicate\s+(?:bank\s+)?opening\s+entry|closed\s+period)\b/i.test(
      corpus,
    )
  ) {
    return 5;
  }
  if (kind === "review") return 3;
  if (
    isSecurityOrAccessAlert(point) ||
    /^(?:was\b|does\b|can you see\b|close all\b)/i.test((point.question || point.text || "").trim())
  ) {
    return 1;
  }
  return 2;
}

// Validate the source classification against the actual controls. Enrichment may
// add suggested replies to virtually any question, including free-text ones.
function isFastAnswer(point: Point, minutes: number): boolean {
  if (
    (point.priorityKind ?? point.decisionClass) !== "fast_answer" ||
    point.checkRequired ||
    point.readOnly ||
    point.eligible === false ||
    minutes > 2 ||
    point.mayBeStale ||
    point.blockedBy ||
    point.assignedElsewhere ||
    !(point.answerKey || point.actionKey)
  )
    return false;
  const question = point.question || point.text;
  if (
    /\b(?:pay(?:ment|roll|ments)?|wire|transfer|ach|send|draft|reply|sign[- ]?in|log[- ]?in|reconnect|recon\w*|research|investigate|review|verify|check|explain|details?|date|when|why|how|and|then)\b|\?.*\?/i.test(
      question,
    )
  )
    return false;
  const { mode, choicesExplicit } = classifyQuestionMode({ ...point, suggestedAnswers: undefined });
  return mode === "yes_no" || (mode === "choice" && choicesExplicit === true);
}

export function formatApproxMinutes(totalMinutes: number): string {
  if (totalMinutes <= 0) return "0 min";
  if (totalMinutes < 15) return `about ${totalMinutes} min`;
  const rounded = Math.round(totalMinutes / 5) * 5;
  return `about ${rounded} min`;
}

export function shapeDecisionPoint(
  point: Point,
  clientFallback: string,
  dueMs: number,
  isNeedsYou: boolean,
  nowMs: number,
  followUp = false,
): ShapedDecision {
  const kind = classifyDecisionKind(point);
  const routeTo = resolveActingOwner(point);
  const urgent = isUrgentDecision(point, dueMs, nowMs, followUp);
  const minutes = estimateMinutes(point, kind);
  const protectedUrgency = point.priorityTier
    ? point.priorityTier === "protected"
    : point.priority === "urgent" ||
      isSecurityOrAccessAlert(point) ||
      (!point.reminderOnly && dueMs <= nowMs + TWO_DAYS_MS);
  const canSnooze = !urgent;
  const snoozeUntilDate = nextBusinessDayCentral(nowMs);
  // New deferrals are explicitly scheduled for 8 AM by TodayTriageWrite.
  const snoozeReturnLabel =
    shortWeekday.format(Date.parse(snoozeUntilDate + "T18:00:00Z")) + " 8 AM";
  const dueUrgency: "red" | "amber" | "neutral" =
    Number.isFinite(dueMs) && dueMs <= nowMs + TWO_DAYS_MS
      ? "red"
      : Number.isFinite(dueMs) && dueMs <= nowMs + SEVEN_DAYS_MS
        ? "amber"
        : "neutral";

  return {
    kind,
    kindLabel: kindLabel(kind),
    title: formatDecisionTitle(point, isNeedsYou),
    clientName: cleanClientName(point.clientName || clientFallback),
    amount: extractPrimaryAmount(point),
    dueText: Number.isFinite(dueMs) ? formatDueDay(point.due, dueMs) : "",
    dueUrgency,
    waitingFor: routeTo + " waiting",
    routeTo,
    urgent,
    canSnooze,
    snoozeUntilDate,
    snoozeReturnLabel,
    change: extractChange(point),
    minutes,
    protectedUrgency,
    fastAnswer: isNeedsYou && isFastAnswer(point, minutes),
    consequences: buildConsequences(point, routeTo, canSnooze, snoozeReturnLabel),
  };
}
