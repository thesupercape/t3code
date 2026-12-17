export type TriageShortcutAction =
  | "next"
  | "prev"
  | "yes"
  | "no"
  | "snooze"
  | "ask"
  | "background"
  | "search"
  | "escape";

export interface TriageShortcutEventLike {
  readonly key: string;
  readonly altKey?: boolean | undefined;
  readonly ctrlKey?: boolean | undefined;
  readonly metaKey?: boolean | undefined;
  readonly shiftKey?: boolean | undefined;
  readonly defaultPrevented?: boolean | undefined;
  readonly isComposing?: boolean | undefined;
  readonly targetTagName?: string | undefined;
  readonly targetIsEditable?: boolean | undefined;
  readonly targetIsInteractiveControl?: boolean | undefined;
}

export const KEYBOARD_HINT_TEXT =
  "Keys: ↑↓ move · Y Yes · N No · S Not now · A Ask · Enter Background · / Search";

export function resolveTriageShortcut(event: TriageShortcutEventLike): TriageShortcutAction | null {
  if (event.defaultPrevented || event.isComposing) return null;
  if (event.altKey || event.ctrlKey || event.metaKey) return null;

  const tag = (event.targetTagName ?? "").toUpperCase();
  const inTextField =
    event.targetIsEditable === true || tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";

  if (event.key === "Escape") return "escape";
  if (inTextField) return null;

  if (event.key === "ArrowDown") return "next";
  if (event.key === "ArrowUp") return "prev";
  if (event.key === "/") return "search";

  if (event.key === "Enter") {
    // Let Enter on an explicit button/link/summary execute that control normally.
    if (event.targetIsInteractiveControl) return null;
    return "background";
  }

  if (event.shiftKey) return null;
  const lower = event.key.toLowerCase();
  if (lower === "y") return "yes";
  if (lower === "n") return "no";
  if (lower === "s") return "snooze";
  if (lower === "a") return "ask";

  return null;
}

export interface UpcomingTriageItem {
  readonly id: string;
  readonly clientName: string;
  readonly label: string;
  readonly dueIso?: string | undefined;
  readonly snoozedUntil?: string | undefined;
  readonly remind?: string | undefined;
  readonly kind: "snoozed" | "waiting" | "upcoming";
}

export interface CaughtUpSummary {
  readonly headline: string;
  readonly nextLine: string;
  readonly snoozedLine: string;
  readonly fullText: string;
}

const centralDayFmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Chicago",
});

const shortWeekdayDateFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  weekday: "short",
  month: "short",
  day: "numeric",
});

const shortWeekdayFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  weekday: "short",
});

const centralTimeFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  hour: "numeric",
  minute: "2-digit",
});

function formatUpcomingDay(iso: string): string {
  const day = iso.slice(0, 10);
  if (/^\d{4}-\d\d-\d\d$/.test(day)) {
    const noonUtc = Date.parse(day + "T18:00:00Z");
    if (Number.isFinite(noonUtc)) {
      return shortWeekdayDateFmt.format(noonUtc).replace(",", "");
    }
  }
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return shortWeekdayDateFmt.format(ms).replace(",", "");
}

function formatSnoozeSlot(iso: string): string {
  if (/^\d{4}-\d\d-\d\d$/.test(iso)) {
    const noonUtc = Date.parse(iso + "T18:00:00Z");
    if (Number.isFinite(noonUtc)) return shortWeekdayFmt.format(noonUtc) + " 8 AM";
  }
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "next morning 8 AM";
  const wd = shortWeekdayFmt.format(ms);
  const clock = centralTimeFmt.format(ms).replace(/:00\s*/, " ");
  return `${wd} ${clock}`;
}

function conciseNextLabel(clientName: string, rawLabel: string): string {
  const cleaned = rawLabel
    .replace(/\?+$/, "")
    .replace(/^(?:Can you|Could you|Should we|May we|Please)\s+/i, "")
    .trim();
  const compact = cleaned.length > 56 ? cleaned.slice(0, 53).replace(/\s+\S*$/, "") + "…" : cleaned;
  if (!clientName || compact.toLowerCase().includes(clientName.toLowerCase())) return compact;
  return `${clientName}: ${compact}`;
}

export function formatCaughtUpSummary(
  items: readonly UpcomingTriageItem[],
  nowMs: number,
): CaughtUpSummary {
  const todayStr = centralDayFmt.format(nowMs);
  const headline = "You're caught up.";

  const dated = items
    .map((item) => {
      const dateStr = (item.dueIso || item.remind || "").slice(0, 10);
      if (!/^\d{4}-\d\d-\d\d$/.test(dateStr)) return null;
      return { item, dateStr };
    })
    .filter((x): x is { item: UpcomingTriageItem; dateStr: string } => x !== null)
    .sort((a, b) => a.dateStr.localeCompare(b.dateStr));

  // Prefer the soonest upcoming (today or future) deadline; fall back to earliest dated item if all overdue.
  const nextCandidate = dated.find((d) => d.dateStr >= todayStr) ?? dated[0] ?? null;
  const nextLine = nextCandidate
    ? `Next: ${conciseNextLabel(nextCandidate.item.clientName, nextCandidate.item.label)}, ${formatUpcomingDay(nextCandidate.dateStr)}.`
    : "";

  const snoozed = items
    .filter((item) => item.kind === "snoozed" && item.snoozedUntil)
    .sort((a, b) => Date.parse(a.snoozedUntil ?? "") - Date.parse(b.snoozedUntil ?? ""));

  let snoozedLine = "";
  if (snoozed.length > 0) {
    const slots = [...new Set(snoozed.map((item) => formatSnoozeSlot(item.snoozedUntil!)))];
    if (snoozed.length === 1) {
      snoozedLine = `1 snoozed item comes back ${slots[0]}.`;
    } else if (slots.length === 1) {
      snoozedLine = `${snoozed.length} snoozed items come back ${slots[0]}.`;
    } else {
      snoozedLine = `${snoozed.length} snoozed items (next back ${slots[0]}).`;
    }
  }

  const fullText = [headline, nextLine, snoozedLine].filter(Boolean).join(" ");
  return { headline, nextLine, snoozedLine, fullText };
}

export interface TopicCandidateItem {
  readonly id: string;
  readonly title: string;
  readonly actionTitle?: string | undefined;
  readonly question?: string | undefined;
  readonly lane: "needs" | "waiting" | "agents" | "snoozed";
}

export interface ClientTopicGroup {
  readonly key: string;
  readonly label: string;
  readonly itemIds: readonly string[];
  readonly totalOpen: number;
  readonly needsCount: number;
  readonly waitingCount: number;
  readonly agentsCount: number;
  readonly snoozedCount: number;
  readonly summaryLine: string;
}

const TOPIC_STOPWORDS = new Set([
  "a",
  "access",
  "an",
  "and",
  "ap",
  "ar",
  "ach",
  "all",
  "approve",
  "april",
  "ask",
  "august",
  "await",
  "bank",
  "bill",
  "bills",
  "billing",
  "can",
  "capital",
  "card",
  "cards",
  "care",
  "central",
  "check",
  "choose",
  "client",
  "close",
  "closed",
  "confirm",
  "connect",
  "consulting",
  "could",
  "credit",
  "dec",
  "december",
  "decide",
  "design",
  "direct",
  "do",
  "does",
  "double",
  "draft",
  "drafts",
  "due",
  "email",
  "feb",
  "february",
  "filing",
  "finish",
  "follow",
  "for",
  "form",
  "from",
  "general",
  "give",
  "group",
  "handle",
  "handling",
  "health",
  "help",
  "hold",
  "holdings",
  "how",
  "installment",
  "insurance",
  "internal",
  "inv",
  "invoice",
  "invoices",
  "is",
  "jan",
  "january",
  "jul",
  "july",
  "jun",
  "june",
  "last",
  "law",
  "lawn",
  "llc",
  "mac",
  "management",
  "mar",
  "march",
  "match",
  "may",
  "missing",
  "month",
  "monthly",
  "new",
  "next",
  "no",
  "nov",
  "november",
  "nudge",
  "oct",
  "october",
  "open",
  "or",
  "overnight",
  "partners",
  "pay",
  "payables",
  "payment",
  "payments",
  "payroll",
  "period",
  "please",
  "po",
  "post",
  "question",
  "ready",
  "receivables",
  "recheck",
  "reconcile",
  "reconnect",
  "recurring",
  "reply",
  "request",
  "resolve",
  "retainer",
  "review",
  "roofing",
  "sales",
  "send",
  "sending",
  "sep",
  "sept",
  "september",
  "services",
  "set",
  "short",
  "should",
  "sign",
  "solutions",
  "sow",
  "split",
  "statement",
  "statements",
  "status",
  "tax",
  "the",
  "these",
  "this",
  "three",
  "timing",
  "today",
  "two",
  "update",
  "use",
  "vendor",
  "verify",
  "waiting",
  "was",
  "we",
  "what",
  "when",
  "which",
  "who",
  "with",
  "work",
  "yes",
  "you",
  "your",
]);

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function clientNameTokens(clientName: string): Set<string> {
  const tokens = new Set<string>();
  for (const word of clientName.toLowerCase().split(/[^a-z0-9]+/)) {
    if (word.length >= 2) tokens.add(word);
  }
  return tokens;
}

function isUsableTopicLabel(label: string, clientTokens: ReadonlySet<string>): boolean {
  const cleaned = label.trim().replace(/\s+/g, " ");
  if (cleaned.length < 3 || cleaned.length > 36) return false;
  const words = cleaned.split(/\s+/);
  if (words.length > 4) return false;
  const lowerWords = words.map((w) => w.toLowerCase().replace(/[^a-z0-9.]/g, "")).filter(Boolean);
  if (!lowerWords.length) return false;
  // Reject if every word is a stopword or part of the client's own name.
  if (lowerWords.every((w) => TOPIC_STOPWORDS.has(w) || clientTokens.has(w))) return false;
  // Reject pure numbers/dates/dollar strings.
  if (/^[\d$,.\s-]+$/.test(cleaned)) return false;
  return true;
}

function normalizeTopicWord(word: string): string {
  return word
    .replace(/['’]s$/i, "")
    .toLowerCase()
    .replace(/[^a-z0-9.]/g, "");
}

function extractPrefixTopic(text: string, clientTokens: ReadonlySet<string>): string | null {
  const match =
    /^([A-Z][A-Za-z0-9.&'’-]+(?:\s+[A-Z0-9][A-Za-z0-9.&'’-]*){0,5})\s*(?:—|–|:)\s+/.exec(
      text.trim(),
    );
  if (!match) return null;
  const words = match[1]!.trim().split(/\s+/);
  while (words.length > 0 && clientTokens.has(normalizeTopicWord(words[0]!))) {
    words.shift();
  }
  while (words.length > 0 && clientTokens.has(normalizeTopicWord(words[words.length - 1]!))) {
    words.pop();
  }
  if (!words.length) return null;
  const candidate = words.join(" ");
  return isUsableTopicLabel(candidate, clientTokens) ? candidate : null;
}

function extractDistinctiveEntities(text: string, clientTokens: ReadonlySet<string>): string[] {
  const found: string[] = [];
  // Match capitalized proper-noun runs before splitting on stopwords and client-name tokens so
  // multi-word entities (e.g. "E T Friedman", "Renew Partners") are not truncated by a leading
  // client token or glued across a stopword.
  const pattern = /\b([A-Z][A-Za-z0-9.&'’-]*(?:\s+[A-Z][A-Za-z0-9.&'’-]*)*)\b/g;
  for (const match of text.matchAll(pattern)) {
    const segments: string[][] = [];
    let current: string[] = [];
    for (const rawPart of match[1]!.trim().split(/\s+/)) {
      const part = rawPart.replace(/['’]s$/i, "");
      const normalized = normalizeTopicWord(part);
      if (!normalized || TOPIC_STOPWORDS.has(normalized) || clientTokens.has(normalized)) {
        if (current.length > 0) {
          segments.push(current);
          current = [];
        }
      } else {
        current.push(part);
      }
    }
    if (current.length > 0) segments.push(current);

    for (const parts of segments) {
      if (parts.length > 3) continue;
      const candidate = parts.join(" ");
      if (parts.length === 1 && candidate.length < 4) continue;
      if (isUsableTopicLabel(candidate, clientTokens)) {
        found.push(candidate);
      }
    }
  }
  return found;
}

function itemSearchText(item: TopicCandidateItem): string {
  return [item.actionTitle, item.title, item.question].filter(Boolean).join(" | ");
}

function itemMentionsLabel(corpus: string, label: string): boolean {
  const pattern = new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(label)}(?![A-Za-z0-9])`, "i");
  if (pattern.test(corpus)) return true;
  // If a prefix topic is multi-word like "Renew Partners", allow matching its distinctive first word
  // ("Renew") when that first word is >= 5 chars and not a stopword.
  const words = label.split(/\s+/);
  if (words.length >= 2) {
    const head = words[0]!;
    if (head.length >= 5 && !TOPIC_STOPWORDS.has(head.toLowerCase())) {
      const headPattern = new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(head)}(?![A-Za-z0-9])`, "i");
      return headPattern.test(corpus);
    }
  }
  return false;
}

function formatTopicSummaryLine(
  label: string,
  counts: {
    readonly totalOpen: number;
    readonly needsCount: number;
    readonly waitingCount: number;
    readonly snoozedCount: number;
  },
): string {
  const details: string[] = [`${counts.totalOpen} open`];
  if (counts.needsCount > 0) {
    details.push(`${counts.needsCount} needs you`);
  } else if (counts.waitingCount > 0) {
    details.push(`${counts.waitingCount} waiting`);
  } else if (counts.snoozedCount > 0) {
    details.push(`${counts.snoozedCount} snoozed`);
  }
  return `${label} · ${details.join(", ")}`;
}

/**
 * Discovers related open items within a single client across all lanes (Needs you, Waiting,
 * Snoozed, Agents handling) with zero hardcoded client or vendor names.
 * Only returns topics with >= 2 open items.
 */
export function buildClientTopicGroups(
  clientName: string,
  items: readonly TopicCandidateItem[],
): readonly ClientTopicGroup[] {
  if (items.length < 2) return [];
  const clientTokens = clientNameTokens(clientName);
  const corpora = new Map<string, string>();
  for (const item of items) {
    corpora.set(item.id, itemSearchText(item));
  }

  // Pass 1: collect structured prefix labels ("BluWave — ...", "E T Friedman — ...").
  const candidateLabels = new Map<string, { label: string; isPrefix: boolean }>();
  for (const item of items) {
    const primary = item.actionTitle || item.title;
    const prefix = extractPrefixTopic(primary, clientTokens);
    if (prefix) {
      const key = prefix.toLowerCase();
      if (!candidateLabels.has(key)) {
        candidateLabels.set(key, { label: prefix, isPrefix: true });
      }
    }
  }

  // Pass 2: collect distinctive proper-noun entities appearing in items.
  for (const item of items) {
    const corpus = corpora.get(item.id)!;
    for (const entity of extractDistinctiveEntities(corpus, clientTokens)) {
      const key = entity.toLowerCase();
      if (!candidateLabels.has(key)) {
        candidateLabels.set(key, { label: entity, isPrefix: false });
      }
    }
  }

  // Match items to each candidate label.
  const scored: { label: string; key: string; isPrefix: boolean; matched: TopicCandidateItem[] }[] =
    [];
  for (const [key, meta] of candidateLabels) {
    const matched = items.filter((item) => itemMentionsLabel(corpora.get(item.id)!, meta.label));
    if (matched.length >= 2) {
      scored.push({ ...meta, key, matched });
    }
  }

  // Prefer prefix labels and richer multi-word labels over shorter overlapping substrings.
  scored.sort(
    (a, b) =>
      Number(b.isPrefix) - Number(a.isPrefix) ||
      b.matched.length - a.matched.length ||
      b.label.length - a.label.length ||
      a.label.localeCompare(b.label),
  );

  // Assign each item to at most one topic group (its strongest topic) so items aren't duplicated.
  const assigned = new Set<string>();
  const groups: ClientTopicGroup[] = [];

  for (const entry of scored) {
    const unclaimed = entry.matched.filter((item) => !assigned.has(item.id));
    if (unclaimed.length < 2) continue;
    for (const item of unclaimed) assigned.add(item.id);
    const needsCount = unclaimed.filter((i) => i.lane === "needs").length;
    const waitingCount = unclaimed.filter((i) => i.lane === "waiting").length;
    const agentsCount = unclaimed.filter((i) => i.lane === "agents").length;
    const snoozedCount = unclaimed.filter((i) => i.lane === "snoozed").length;
    const totalOpen = unclaimed.length;
    groups.push({
      key: entry.key,
      label: entry.label,
      itemIds: unclaimed.map((i) => i.id),
      totalOpen,
      needsCount,
      waitingCount,
      agentsCount,
      snoozedCount,
      summaryLine: formatTopicSummaryLine(entry.label, {
        totalOpen,
        needsCount,
        waitingCount,
        snoozedCount,
      }),
    });
  }

  return groups;
}

export interface PhoneDeckState<T extends { readonly id: string }> {
  readonly current: T | null;
  readonly index: number;
  readonly total: number;
  readonly hasPrev: boolean;
  readonly hasNext: boolean;
  readonly prevId: string | null;
  readonly nextId: string | null;
}

export function resolvePhoneDeckState<T extends { readonly id: string }>(
  queue: readonly T[],
  selectedId: string | null,
): PhoneDeckState<T> {
  const total = queue.length;
  if (total === 0) {
    return {
      current: null,
      index: -1,
      total: 0,
      hasPrev: false,
      hasNext: false,
      prevId: null,
      nextId: null,
    };
  }
  const foundIdx = selectedId ? queue.findIndex((item) => item.id === selectedId) : 0;
  const index = foundIdx >= 0 ? foundIdx : 0;
  return {
    current: queue[index]!,
    index,
    total,
    hasPrev: index > 0,
    hasNext: index < total - 1,
    prevId: index > 0 ? queue[index - 1]!.id : null,
    nextId: index < total - 1 ? queue[index + 1]!.id : null,
  };
}
