/* oxlint-disable effecttsgo/node-builtin-import -- Persists Christine's per-item triage sightings in T3 stateDir so cleanups never fake New/Changed tags. */
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as Effect from "effect/Effect";

const SIGHTINGS_VERSION = 1;
const SIGHTINGS_FILENAME = "triage-sightings.json";
const SESSION_GAP_MS = 30 * 60_000;
const RETENTION_MS = 30 * 86_400_000;

export interface SightingEntryInput {
  readonly id: string;
  readonly area: "needs" | "working" | "done";
  readonly title: string;
  readonly detail: string | null;
  readonly status: string | null;
  readonly nextAt: string | null;
  readonly triage?:
    | {
        readonly outcome?: "proved_done" | "not_needed" | "answered" | undefined;
        readonly owner?: string | undefined;
        readonly actingOwner?: string | undefined;
        readonly question?: string | undefined;
        readonly answeredText?: string | undefined;
        readonly replyText?: string | undefined;
        readonly remind?: string | undefined;
        readonly assignedElsewhere?: boolean | undefined;
      }
    | undefined;
}

export interface TriageMeaningfulFingerprint {
  readonly question: string;
  readonly amount: string;
  readonly due: string;
  readonly owner: string;
  readonly answer: string;
  readonly area: "needs" | "working" | "done";
  readonly outcome: string;
  readonly clientReplied: boolean;
}

export interface TriageItemSighting {
  readonly firstSeenAt: number | null;
  readonly meaningfulChangedAt: number | null;
  readonly isNew: boolean;
  readonly changedSummary: string;
}

export interface TriageMorningDigest {
  readonly sinceAt: number;
  readonly sinceLabel: string;
  readonly newCount: number;
  readonly changedCount: number;
  readonly answeredByAgents: number;
  readonly clientReplied: number;
  readonly summaryLine: string;
}

export interface TriageSightingsResult {
  readonly items: Readonly<Record<string, TriageItemSighting>>;
  readonly digest: TriageMorningDigest;
}

interface StoredSightingItem {
  firstObservedAt: number;
  lastObservedAt: number;
  firstSeenAt: number | null;
  lastSeenAt: number | null;
  seenFingerprint: TriageMeaningfulFingerprint | null;
  lastViewedFingerprint?: TriageMeaningfulFingerprint | null | undefined;
  currentFingerprint: TriageMeaningfulFingerprint;
  meaningfulChangedAt: number | null;
  lastChangeSummary: string;
  answeredByAgentAt: number | null;
  clientRepliedAt: number | null;
}

interface StoredSightingsFile {
  version: typeof SIGHTINGS_VERSION;
  baselineAt: number;
  lastVisitAt: number | null;
  currentVisitStartedAt: number | null;
  lastActiveAt: number | null;
  items: Record<string, StoredSightingItem>;
}

const writes = new Map<string, Promise<unknown>>();

const centralDayFmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Chicago",
});

const shortMonthDayFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  month: "short",
  day: "numeric",
});

const shortWeekdayMonthDayFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  weekday: "short",
  month: "short",
  day: "numeric",
});

const centralTimePartsFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});

const AVOIDANCE_BEFORE =
  /\b(?:avoid(?:\s+another)?|save|prevent|penalty(?:\s+of)?|fine(?:\s+of)?|late\s+fee(?:\s+of)?)\s+(?:a\s+|an\s+|another\s+)?$/i;
const AVOIDANCE_AFTER = /^\s*(?:minimum|penalty|fine|late\s+fee|fee\s+penalty)\b/i;

function formatFullDollars(token: string): string {
  return token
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

function extractMeaningfulAmount(entry: SightingEntryInput): string {
  const sources = [entry.triage?.question, entry.title, entry.detail];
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

function normalizeIsoDate(raw?: string | null): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  if (/^\d{4}-\d\d-\d\d/.test(trimmed)) return trimmed.slice(0, 10);
  const parsed = Date.parse(trimmed);
  if (!Number.isFinite(parsed)) return "";
  return centralDayFmt.format(parsed);
}

function normalizeQuestionText(raw: string): string {
  return raw
    .normalize("NFKC")
    .replace(/\bQBO\b/g, "QuickBooks")
    .replace(/\bConnect cards\b/gi, "open items")
    .replace(/\bConnect card\b/gi, "open item")
    .replace(/\s+/g, " ")
    .trim();
}

function questionComparisonKey(raw: string): string {
  return normalizeQuestionText(raw)
    .toLowerCase()
    .replace(/[?!.]+$/g, "")
    .trim();
}

export function extractMeaningfulFingerprint(
  entry: SightingEntryInput,
): TriageMeaningfulFingerprint {
  const question = normalizeQuestionText(entry.triage?.question || entry.title || "");
  const amount = extractMeaningfulAmount(entry);
  const due = normalizeIsoDate(entry.nextAt) || normalizeIsoDate(entry.triage?.remind);
  const owner = (entry.triage?.actingOwner || entry.triage?.owner || "").trim();
  const answer = [
    entry.triage?.answeredText?.trim(),
    entry.triage?.replyText?.trim(),
    entry.triage?.outcome,
  ]
    .filter(Boolean)
    .join(" | ");
  const clientReplied = (entry.status ?? "").trim().toLowerCase() === "client replied";
  return {
    question,
    amount,
    due,
    owner,
    answer,
    area: entry.area,
    outcome: entry.triage?.outcome ?? "",
    clientReplied,
  };
}

function formatShortMonthDay(isoDate: string): string {
  if (!/^\d{4}-\d\d-\d\d$/.test(isoDate)) return isoDate;
  const noonUtc = Date.parse(isoDate + "T18:00:00Z");
  if (!Number.isFinite(noonUtc)) return isoDate;
  return shortMonthDayFmt.format(noonUtc);
}

export function describeFingerprintDiff(
  before: TriageMeaningfulFingerprint,
  after: TriageMeaningfulFingerprint,
): string {
  const parts: string[] = [];
  if (before.due !== after.due) {
    if (before.due && after.due) {
      parts.push(`due ${formatShortMonthDay(before.due)} → ${formatShortMonthDay(after.due)}`);
    } else if (after.due) {
      parts.push(`due ${formatShortMonthDay(after.due)}`);
    } else {
      parts.push("due date cleared");
    }
  }
  if (before.amount !== after.amount) {
    if (before.amount && after.amount) {
      parts.push(`${before.amount} → ${after.amount}`);
    } else if (after.amount) {
      parts.push(`amount ${after.amount}`);
    } else {
      parts.push("amount removed");
    }
  }
  if (before.owner !== after.owner) {
    if (before.owner && after.owner) {
      parts.push(`owner ${before.owner} → ${after.owner}`);
    } else if (after.owner) {
      parts.push(`owner ${after.owner}`);
    }
  }
  if (questionComparisonKey(before.question) !== questionComparisonKey(after.question)) {
    parts.push("question updated");
  }
  if (before.answer !== after.answer) {
    parts.push("answer updated");
  }
  return parts.slice(0, 2).join(", ");
}

function formatShortClockCentral(ms: number): string {
  return centralTimePartsFmt.format(ms).replace(/:00\s*/, " ");
}

function formatSinceLabel(sinceAt: number, now: number): string {
  const todayStr = centralDayFmt.format(now);
  const sinceStr = centralDayFmt.format(sinceAt);
  const clock = formatShortClockCentral(sinceAt);
  if (sinceStr === todayStr) return `${clock} today`;
  const yesterdayStr = centralDayFmt.format(now - 86_400_000);
  if (sinceStr === yesterdayStr) return `${clock} yesterday`;
  return `${shortWeekdayMonthDayFmt.format(sinceAt).replace(",", "")}, ${clock}`;
}

function buildMorningDigest(
  state: StoredSightingsFile,
  entries: readonly SightingEntryInput[],
  itemSightings: Readonly<Record<string, TriageItemSighting>>,
  now: number,
): TriageMorningDigest {
  const sinceAt = state.lastVisitAt ?? state.baselineAt;
  const sinceLabel = formatSinceLabel(sinceAt, now);
  let newCount = 0;
  let changedCount = 0;
  let answeredByAgents = 0;
  let clientReplied = 0;

  for (const entry of entries) {
    if (!entry.id.startsWith("connect:")) continue;
    const sighting = itemSightings[entry.id];
    const stored = state.items[entry.id];
    if (!sighting || !stored) continue;
    if (entry.area !== "done") {
      if (sighting.isNew) newCount++;
      else if (sighting.changedSummary) changedCount++;
    }
    if (stored.answeredByAgentAt !== null && stored.answeredByAgentAt > sinceAt) {
      answeredByAgents++;
    }
    if (stored.clientRepliedAt !== null && stored.clientRepliedAt > sinceAt) {
      clientReplied++;
    }
  }

  const parts: string[] = [];
  if (newCount > 0) parts.push(`${newCount} new`);
  if (changedCount > 0) parts.push(`${changedCount} changed`);
  if (answeredByAgents > 0) {
    parts.push(`${answeredByAgents} answered by ${answeredByAgents === 1 ? "an agent" : "agents"}`);
  }
  if (clientReplied > 0) {
    parts.push(`${clientReplied} ${clientReplied === 1 ? "client" : "clients"} replied`);
  }
  const summaryLine = parts.length > 0 ? `Since ${sinceLabel}: ${parts.join(", ")}.` : "";

  return {
    sinceAt,
    sinceLabel,
    newCount,
    changedCount,
    answeredByAgents,
    clientReplied,
    summaryLine,
  };
}

function sightingsPath(stateDir: string): string {
  return NodePath.join(stateDir, SIGHTINGS_FILENAME);
}

async function readSightingsFile(stateDir: string): Promise<StoredSightingsFile | null> {
  try {
    const raw = await NodeFSP.readFile(sightingsPath(stateDir), "utf8");
    const parsed = JSON.parse(raw) as Partial<StoredSightingsFile> | null;
    if (
      !parsed ||
      parsed.version !== SIGHTINGS_VERSION ||
      typeof parsed.baselineAt !== "number" ||
      !Number.isFinite(parsed.baselineAt) ||
      !parsed.items ||
      typeof parsed.items !== "object"
    ) {
      return null;
    }
    return {
      version: SIGHTINGS_VERSION,
      baselineAt: parsed.baselineAt,
      lastVisitAt: typeof parsed.lastVisitAt === "number" ? parsed.lastVisitAt : null,
      currentVisitStartedAt:
        typeof parsed.currentVisitStartedAt === "number" ? parsed.currentVisitStartedAt : null,
      lastActiveAt: typeof parsed.lastActiveAt === "number" ? parsed.lastActiveAt : null,
      items: parsed.items as Record<string, StoredSightingItem>,
    };
  } catch {
    return null;
  }
}

async function writeSightingsFile(stateDir: string, data: StoredSightingsFile): Promise<void> {
  const target = sightingsPath(stateDir);
  const temp = `${target}.${process.pid}.${NodeCrypto.randomBytes(6).toString("hex")}.tmp`;
  try {
    await NodeFSP.mkdir(stateDir, { recursive: true, mode: 0o700 });
    await NodeFSP.writeFile(temp, JSON.stringify(data), { encoding: "utf8", mode: 0o600 });
    await NodeFSP.rename(temp, target);
  } catch (error) {
    Effect.runSync(
      Effect.logWarning("[TodayTriageSightings] Failed to persist sightings file", error),
    );
    await NodeFSP.unlink(temp).catch(() => {});
  }
}

function enqueue<T>(stateDir: string, task: () => Promise<T>): Promise<T> {
  const previous = writes.get(stateDir);
  const next = previous ? previous.then(task, task) : task();
  writes.set(stateDir, next);
  return next.finally(() => {
    if (writes.get(stateDir) === next) writes.delete(stateDir);
  });
}

function computeItemSightings(
  state: StoredSightingsFile,
  entries: readonly SightingEntryInput[],
): Record<string, TriageItemSighting> {
  const result: Record<string, TriageItemSighting> = {};
  for (const entry of entries) {
    if (!entry.id.startsWith("connect:")) continue;
    const stored = state.items[entry.id];
    if (!stored) continue;
    const isNew = stored.seenFingerprint === null && entry.area !== "done";
    const changedSummary =
      !isNew && stored.seenFingerprint !== null
        ? describeFingerprintDiff(stored.seenFingerprint, stored.currentFingerprint)
        : "";
    result[entry.id] = {
      firstSeenAt: stored.firstSeenAt,
      meaningfulChangedAt: stored.meaningfulChangedAt,
      isNew,
      changedSummary,
    };
  }
  return result;
}

function rollVisitIfStale(state: StoredSightingsFile, now: number): boolean {
  if (state.lastActiveAt === null || now - state.lastActiveAt < SESSION_GAP_MS) {
    return false;
  }
  const previousEnd = state.lastActiveAt;
  state.lastVisitAt = previousEnd;
  state.currentVisitStartedAt = null;
  state.lastActiveAt = null;
  for (const item of Object.values(state.items)) {
    if (item.lastSeenAt !== null && item.lastSeenAt <= previousEnd) {
      // Promote only the snapshot Christine actually viewed, never a later background change.
      if (item.lastViewedFingerprint) {
        item.seenFingerprint = item.lastViewedFingerprint;
      } else if (item.seenFingerprint === null) {
        item.seenFingerprint = item.currentFingerprint;
      }
      if (item.firstSeenAt === null) item.firstSeenAt = item.lastSeenAt;
    }
  }
  return true;
}

/**
 * Updates persistent sightings from the latest Connect entries without mutating baseline timestamps
 * on non-meaningful cleanup churn. Safe for repeated 30-second refreshes.
 */
export function syncTriageSightings(
  stateDir: string,
  entries: readonly SightingEntryInput[],
  now: number,
  options?: { readonly readOnly?: boolean },
): Promise<TriageSightingsResult> {
  const run = async (): Promise<TriageSightingsResult> => {
    const existing = await readSightingsFile(stateDir);
    let dirty = false;
    let state: StoredSightingsFile;

    if (!existing) {
      // First bootstrap: seed all currently visible Connect items as the clean baseline so
      // prior cleanup passes (which touched every updated_at) never trigger false New/Changed tags.
      const items: Record<string, StoredSightingItem> = {};
      for (const entry of entries) {
        if (!entry.id.startsWith("connect:")) continue;
        const fp = extractMeaningfulFingerprint(entry);
        items[entry.id] = {
          firstObservedAt: now,
          lastObservedAt: now,
          firstSeenAt: now,
          lastSeenAt: now,
          seenFingerprint: fp,
          lastViewedFingerprint: fp,
          currentFingerprint: fp,
          meaningfulChangedAt: null,
          lastChangeSummary: "",
          answeredByAgentAt: null,
          clientRepliedAt: null,
        };
      }
      state = {
        version: SIGHTINGS_VERSION,
        baselineAt: now,
        lastVisitAt: now,
        currentVisitStartedAt: null,
        lastActiveAt: null,
        items,
      };
      dirty = true;
    } else {
      state = existing;
      if (rollVisitIfStale(state, now)) dirty = true;

      for (const entry of entries) {
        if (!entry.id.startsWith("connect:")) continue;
        const fp = extractMeaningfulFingerprint(entry);
        const prior = state.items[entry.id];
        if (!prior) {
          state.items[entry.id] = {
            firstObservedAt: now,
            lastObservedAt: now,
            firstSeenAt: null,
            lastSeenAt: null,
            seenFingerprint: null,
            lastViewedFingerprint: null,
            currentFingerprint: fp,
            meaningfulChangedAt: null,
            lastChangeSummary: "",
            answeredByAgentAt:
              fp.outcome === "proved_done" || (fp.area === "done" && fp.outcome !== "not_needed")
                ? now
                : null,
            clientRepliedAt: fp.clientReplied ? now : null,
          };
          dirty = true;
          continue;
        }
        prior.lastObservedAt = now;
        const stepDiff = describeFingerprintDiff(prior.currentFingerprint, fp);
        if (stepDiff) {
          prior.meaningfulChangedAt = now;
          prior.lastChangeSummary = prior.seenFingerprint
            ? describeFingerprintDiff(prior.seenFingerprint, fp)
            : stepDiff;
          dirty = true;
        }
        const becameAgentDone =
          (fp.outcome === "proved_done" && prior.currentFingerprint.outcome !== "proved_done") ||
          (fp.area === "done" &&
            prior.currentFingerprint.area !== "done" &&
            fp.outcome !== "not_needed" &&
            fp.outcome !== "answered");
        if (becameAgentDone) {
          prior.answeredByAgentAt = now;
          dirty = true;
        }
        if (fp.clientReplied && !prior.currentFingerprint.clientReplied) {
          prior.clientRepliedAt = now;
          dirty = true;
        }
        if (JSON.stringify(prior.currentFingerprint) !== JSON.stringify(fp)) {
          prior.currentFingerprint = fp;
          dirty = true;
        }
      }

      // Prune entries absent for >30 days so the file stays small.
      for (const [id, item] of Object.entries(state.items)) {
        if (now - item.lastObservedAt > RETENTION_MS) {
          delete state.items[id];
          dirty = true;
        }
      }
    }

    if (dirty && !options?.readOnly) {
      await writeSightingsFile(stateDir, state);
    }

    const items = computeItemSightings(state, entries);
    const digest = buildMorningDigest(state, entries, items, now);
    return { items, digest };
  };

  return options?.readOnly ? run() : enqueue(stateDir, run);
}

/**
 * Records that Christine viewed the given item IDs on her triage board.
 * Keeps New/Changed visible for the rest of the current session; promotes seenFingerprint
 * on the next visit after a >=30-minute break so tomorrow's view is clean.
 */
export function recordTriageVisit(
  stateDir: string,
  itemIds: readonly string[],
  now: number,
): Promise<boolean> {
  return enqueue(stateDir, async () => {
    const state = await readSightingsFile(stateDir);
    if (!state) return false;
    rollVisitIfStale(state, now);
    if (state.currentVisitStartedAt === null) {
      state.currentVisitStartedAt = now;
    }
    state.lastActiveAt = now;
    for (const id of itemIds) {
      const item = state.items[id];
      if (!item) continue;
      if (item.firstSeenAt === null) item.firstSeenAt = now;
      item.lastSeenAt = now;
      item.lastViewedFingerprint = item.currentFingerprint;
    }
    await writeSightingsFile(stateDir, state);
    return true;
  });
}

/**
 * Marks an item Christine directly acted on (answered, snoozed, settled, nudged) as seen at its
 * current meaningful state so its New/Changed tag clears immediately.
 */
export function markTriageItemActed(stateDir: string, itemId: string, now: number): Promise<void> {
  return enqueue(stateDir, async () => {
    const state = await readSightingsFile(stateDir);
    if (!state) return;
    const item = state.items[itemId];
    if (!item) return;
    if (item.firstSeenAt === null) item.firstSeenAt = now;
    item.lastSeenAt = now;
    item.seenFingerprint = item.currentFingerprint;
    item.lastViewedFingerprint = item.currentFingerprint;
    item.lastChangeSummary = "";
    await writeSightingsFile(stateDir, state);
  });
}
