// oxlint-disable effecttsgo/node-builtin-import -- Reads external FrontDesk Connect SQLite database strictly read-only via node:sqlite and stores a small local watermark JSON.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import { CommandId, type ThreadId } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";

import * as ServerConfig from "../config.ts";
import { isAgentInternalThread } from "../mcp/threadSectionGuards.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProjectionStoreV2 from "./ProjectionStore.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";

const SWEEP_INTERVAL = Duration.seconds(15);
const WATERMARK_FILENAME = "settled-wake-watermark.json";
const MAX_RETURN_NOTE_LEN = 96;

const CLOSED_LOOP_STATUSES = new Set(["proved_done", "parked", "closed", "dismissed", "archived"]);

const KNOWN_TEAM_ACTORS = [
  "Millie",
  "Orla",
  "Wanda",
  "Tricia",
  "Payables",
  "Receivables",
  "Micky",
  "Otis",
] as const;

const TOPIC_STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "with",
  "from",
  "this",
  "that",
  "your",
  "into",
  "about",
  "after",
  "before",
  "over",
  "under",
  "what",
  "when",
  "where",
  "which",
  "have",
  "been",
  "will",
  "would",
  "should",
  "could",
  "chat",
  "chats",
  "item",
  "items",
  "check",
  "review",
  "update",
  "updates",
  "status",
  "email",
  "emails",
  "draft",
  "drafts",
  "client",
  "clients",
  "invoice",
  "invoices",
  "payment",
  "payments",
  "monthly",
  "weekly",
  "daily",
  "bookkeeping",
  "follow",
  "followup",
  "new",
  "open",
  "need",
  "needs",
  "please",
  "work",
  "task",
  "tasks",
  "question",
  "response",
  "reply",
  "sent",
  "send",
  "done",
  "waiting",
  "verify",
  "automated",
  "automatic",
  "first",
  "last",
  "next",
  "today",
  "yesterday",
  "dec",
  "nov",
  "oct",
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "llc",
  "inc",
  "corp",
  "ltd",
  "company",
  "group",
  "rsq",
  "hta",
  "ht",
  "be",
  "bkp",
]);

const CLIENT_GENERIC_WORDS = new Set([
  "roofing",
  "cleaning",
  "consulting",
  "insurance",
  "services",
  "service",
  "solutions",
  "mechanical",
  "logistics",
  "electric",
  "electrical",
  "contractors",
  "contractor",
  "security",
  "invoicing",
  "advisors",
  "advisor",
  "financial",
  "accounting",
  "holdings",
  "ventures",
  "partners",
  "properties",
  "management",
  "builders",
  "construction",
  "supply",
  "systems",
  "designs",
  "studio",
  "dental",
  "medical",
  "health",
  "capital",
  "enterprises",
  "industries",
  "associates",
  "technologies",
  "technology",
  "hvac",
  "plumbing",
  "tax",
  "cpa",
  "legal",
  "law",
  "auto",
  "realty",
  "media",
  "tech",
  "labs",
  "care",
  "home",
  "pest",
  "pool",
  "pools",
]);

export interface SettledThreadCandidate {
  readonly id: ThreadId;
  readonly title: string;
  readonly sectionId: string | null;
  readonly sectionName: string | null;
  readonly settledAtMs: number;
  readonly settledAt?: DateTime.Utc | undefined;
  readonly createdBy?: string | undefined;
  readonly creationSource?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly delegatedFrom?: unknown;
  readonly lineage?:
    | {
        readonly relationshipToParent?: string | null | undefined;
        readonly sideChat?: boolean | undefined;
        readonly workflowStep?: boolean | undefined;
      }
    | undefined;
}

interface ConnectLoopRow {
  readonly id: string;
  readonly clientCode: string | null;
  readonly clientName: string | null;
  readonly title: string;
  readonly status: string;
  readonly ownerThreadId: string | null;
  readonly owner: string | null;
  readonly actionOwner: string | null;
  readonly summary: string | null;
  readonly updatedAtMs: number;
}

interface ConnectEvidenceRow {
  readonly loopId: string;
  readonly kind: string;
  readonly reference: string | null;
  readonly detail: string | null;
  readonly outcome: string | null;
  readonly observedAtMs: number;
}

interface ConnectEventRow {
  readonly source: string;
  readonly eventId: string;
  readonly thread: string | null;
  readonly loopId: string | null;
  readonly happenedAtMs: number;
}

export interface ConnectSnapshot {
  readonly loops: readonly ConnectLoopRow[];
  readonly evidence: readonly ConnectEvidenceRow[];
  readonly events: readonly ConnectEventRow[];
  readonly aliasesByClient: ReadonlyMap<string, ReadonlySet<string>>;
  readonly maxObservedAtMs: number;
}

interface SettledThreadWakeMatch {
  readonly threadId: ThreadId;
  readonly returnNote: string;
  readonly fingerprint: string;
  readonly eventAtMs: number;
  readonly settledAt?: DateTime.Utc | undefined;
}

const MAX_TRACKED_KEYS = 10_000;

const LEGAL_ENTITY_WORDS = new Set([
  "llc",
  "inc",
  "corp",
  "ltd",
  "co",
  "company",
  "group",
  "the",
  "and",
  "of",
  "for",
  "rsq",
  "hta",
  "ht",
  "be",
  "bkp",
]);

const SECTION_PREFIX_IGNORE_CODES = new Set(["HT", "HTA", "RSQ", "BE", "BKP"]);

export interface WakeWatermarkState {
  readonly watermarkMs: number;
  readonly seenEventKeys: readonly string[];
  readonly seenEvidenceKeys: readonly string[];
  readonly loopSummaries: Readonly<Record<string, string>>;
}

export function hashLoopSummary(summary: string | null | undefined): string {
  const normalized = (summary ?? "").replace(/\s+/g, " ").trim();
  if (normalized.length === 0) return "";
  return NodeCrypto.createHash("sha256").update(normalized).digest("hex").slice(0, 16);
}

export function eventTrackingKey(ev: Pick<ConnectEventRow, "source" | "eventId">): string {
  return `ev:${ev.source}:${ev.eventId}`;
}

function evidenceTrackingKey(
  row: Pick<
    ConnectEvidenceRow,
    "loopId" | "kind" | "observedAtMs" | "reference" | "detail" | "outcome"
  >,
): string {
  const digest = hashLoopSummary(`${row.reference ?? ""}|${row.detail ?? ""}|${row.outcome ?? ""}`);
  return `evi:${row.loopId}:${row.kind}:${row.observedAtMs}:${digest}`;
}

function mergeTrackedKeys(
  existing: readonly string[],
  incoming: readonly string[],
): readonly string[] {
  const merged = new Set(existing);
  let changed = false;
  for (const key of incoming) {
    if (!merged.has(key)) {
      merged.add(key);
      changed = true;
    }
  }
  if (!changed) return existing;
  const list = [...merged];
  return list.length > MAX_TRACKED_KEYS ? list.slice(list.length - MAX_TRACKED_KEYS) : list;
}

function buildLoopSummaryMap(snapshot: ConnectSnapshot | null): Record<string, string> {
  const summaries: Record<string, string> = {};
  if (snapshot === null) return summaries;
  for (const loop of snapshot.loops) {
    const hash = hashLoopSummary(loop.summary);
    if (hash.length > 0) summaries[loop.id] = hash;
  }
  return summaries;
}

function summariesEqual(
  left: Readonly<Record<string, string>>,
  right: Readonly<Record<string, string>>,
): boolean {
  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  for (const key of leftKeys) {
    if (left[key] !== right[key]) return false;
  }
  return true;
}

function parseTimestampMs(raw: unknown): number | null {
  if (typeof raw !== "string" || raw.trim().length === 0) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

function normalizeWords(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/\b\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\b/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter((word) => word.length > 0);
}

function fullClientNameTokens(name: string): Set<string> {
  const words = normalizeWords(name).filter(
    (word) => word.length >= 2 && !LEGAL_ENTITY_WORDS.has(word),
  );
  return new Set(words);
}

function clientMatchTokens(name: string): Set<string> {
  const words = normalizeWords(name).filter(
    (word) => word.length >= 2 && !TOPIC_STOPWORDS.has(word) && !CLIENT_GENERIC_WORDS.has(word),
  );
  return new Set(words);
}

function extractVerifiedSectionCodes(
  sectionName: string,
  knownClientCodes: ReadonlySet<string>,
): ReadonlySet<string> {
  const rawTokens = sectionName
    .trim()
    .split(/\s+/)
    .map((token) => token.replace(/^[([:-]+|[)\]:-]+$/g, ""))
    .filter((token) => token.length > 0);
  if (rawTokens.length === 0) return new Set();
  let start = 0;
  if (
    rawTokens.length >= 2 &&
    SECTION_PREFIX_IGNORE_CODES.has(rawTokens[0]!.toUpperCase()) &&
    /^[A-Z]{2,4}$/.test(rawTokens[0]!)
  ) {
    start = 1;
  }
  const rest = rawTokens.slice(start);
  if (rest.length === 0) return new Set();
  const isCodeToken = (token: string): boolean => {
    if (!/^[A-Z][A-Z0-9]{1,5}$/.test(token)) return false;
    if (SECTION_PREFIX_IGNORE_CODES.has(token)) return false;
    const lower = token.toLowerCase();
    return (
      !CLIENT_GENERIC_WORDS.has(lower) &&
      !LEGAL_ENTITY_WORDS.has(lower) &&
      !TOPIC_STOPWORDS.has(lower)
    );
  };
  // Only treat a section as a multi-code group when every remaining token is a verified
  // client code in Connect (never guessing from arbitrary uppercase words like "HVAC").
  if (
    rest.length >= 2 &&
    knownClientCodes.size > 0 &&
    rest.every((token) => isCodeToken(token) && knownClientCodes.has(token))
  ) {
    return new Set(rest);
  }
  const first = rest[0]!;
  return isCodeToken(first) ? new Set([first]) : new Set();
}

function sectionMatchesClient(
  sectionName: string | null,
  clientName: string | null,
  clientCode: string | null,
  aliasesByClient: ReadonlyMap<string, ReadonlySet<string>>,
  knownClientCodes: ReadonlySet<string>,
): boolean {
  if (!sectionName) return false;
  const sectionCodes = extractVerifiedSectionCodes(sectionName, knownClientCodes);
  const normalizedCode = clientCode?.trim().toUpperCase() || null;
  const aliases = clientName ? aliasesByClient.get(clientName.toLowerCase()) : undefined;
  const expectedCodes = new Set<string>();
  if (normalizedCode) expectedCodes.add(normalizedCode);
  if (aliases) {
    for (const alias of aliases) {
      const upper = alias.trim().toUpperCase();
      if (upper.length > 0) expectedCodes.add(upper);
    }
  }

  // Check verified leading section code(s) FIRST so a word inside another client's name
  // (e.g. "AEC Ace Electric" vs code "ACE") never matches, and conflicting explicit codes
  // immediately prevent cross-client matching.
  if (sectionCodes.size > 0) {
    for (const code of expectedCodes) {
      if (sectionCodes.has(code)) return true;
    }
    if (expectedCodes.size > 0) {
      return false;
    }
  }

  if (!clientName) return false;
  const distinctiveSection = clientMatchTokens(sectionName);
  const distinctiveClient = clientMatchTokens(clientName);
  if (distinctiveSection.size === 0 || distinctiveClient.size === 0) return false;
  let sharedDistinctive = 0;
  for (const token of distinctiveClient) {
    if (distinctiveSection.has(token)) sharedDistinctive += 1;
  }
  if (sharedDistinctive === 0) return false;

  // Without an explicit verified client code/alias match above, require every non-legal token
  // of the client name (preserving industry words like "Roofing" vs "Cleaning") to appear in
  // the section name so multi-word clients like "Summit Ridge Roofing" vs "Summit Ridge Cleaning"
  // never cross-match.
  const fullSection = fullClientNameTokens(sectionName);
  const fullClient = fullClientNameTokens(clientName);
  if (fullClient.size === 0) return false;
  for (const token of fullClient) {
    if (!fullSection.has(token)) return false;
  }
  return true;
}

function extractDistinctiveTopicTokens(
  text: string,
  excludeClientTokens: ReadonlySet<string>,
): { readonly words: Set<string>; readonly numbers: Set<string> } {
  const words = new Set<string>();
  const numbers = new Set<string>();
  for (const token of normalizeWords(text)) {
    if (/^\d{4,}$/.test(token)) {
      if (!/^20[2-3]\d$/.test(token)) numbers.add(token);
      continue;
    }
    if (token.length < 4) continue;
    if (TOPIC_STOPWORDS.has(token) || excludeClientTokens.has(token)) continue;
    words.add(token);
  }
  return { words, numbers };
}

function topicsOverlap(
  threadTitle: string,
  sectionName: string | null,
  clientName: string | null,
  loopText: string,
): boolean {
  const exclude = new Set<string>();
  if (sectionName) for (const t of clientMatchTokens(sectionName)) exclude.add(t);
  if (clientName) for (const t of clientMatchTokens(clientName)) exclude.add(t);
  const a = extractDistinctiveTopicTokens(threadTitle, exclude);
  const b = extractDistinctiveTopicTokens(loopText, exclude);
  for (const num of a.numbers) {
    if (b.numbers.has(num)) return true;
  }
  let sharedWords = 0;
  for (const word of a.words) {
    if (b.words.has(word)) sharedWords += 1;
  }
  return sharedWords >= 2;
}

function sanitizeNote(note: string): string {
  const singleLine = note.replace(/\s+/g, " ").trim();
  if (singleLine.length <= MAX_RETURN_NOTE_LEN) return singleLine;
  return `${singleLine.slice(0, MAX_RETURN_NOTE_LEN - 1).trimEnd()}…`;
}

function extractCounterparty(
  loop: ConnectLoopRow | null,
  evidence: ConnectEvidenceRow | null,
): string | null {
  const detail = evidence?.detail ?? "";
  // Pattern: "... , Alex Rivera emailed ..." or "... , Acme Vendor replied ..."
  const emailedMatch = detail.match(
    /(?:,\s*|^)([A-Z][A-Za-z0-9&'.-]+(?:\s+[A-Z][A-Za-z0-9&'.-]+){0,2})\s+(?:emailed|replied|wrote|sent)\b/,
  );
  if (emailedMatch?.[1]) {
    const candidate = emailedMatch[1].trim();
    if (!KNOWN_TEAM_ACTORS.some((actor) => actor.toLowerCase() === candidate.toLowerCase())) {
      return candidate;
    }
  }
  const title = loop?.title ?? "";
  // Pattern: "Acme Vendor — December 14 installment" or "Pat Morgan — invoice 1002"
  const dashSplit = title.split(/\s+[—–-]\s+/);
  if (
    dashSplit.length >= 2 &&
    dashSplit[0] &&
    dashSplit[0].trim().length >= 2 &&
    dashSplit[0].trim().length <= 36
  ) {
    const lead = dashSplit[0].trim();
    if (!/^(?:verify|approve|review|check|close|decide|answer|reconcile|send)\b/i.test(lead)) {
      return lead;
    }
  }
  return loop?.clientName ?? null;
}

function detectTeamActor(
  loop: ConnectLoopRow | null,
  evidence: ConnectEvidenceRow | null,
): string | null {
  const fields = [loop?.actionOwner, loop?.owner, evidence?.detail, loop?.summary];
  for (const field of fields) {
    if (!field) continue;
    const trimmed = field.trim();
    for (const actor of KNOWN_TEAM_ACTORS) {
      if (trimmed.toLowerCase() === actor.toLowerCase()) return actor;
    }
  }
  const narrative = `${evidence?.detail ?? ""} ${loop?.summary ?? ""}`;
  for (const actor of KNOWN_TEAM_ACTORS) {
    if (new RegExp(`\\b${actor}\\b`).test(narrative)) {
      return actor;
    }
  }
  return null;
}

/** Builds a short plain-English reason shown on the returned chat row (prefixed with "Back: " in UI). */
export function formatConnectReturnNote(input: {
  readonly loop: ConnectLoopRow | null;
  readonly evidence: ConnectEvidenceRow | null;
  readonly event: ConnectEventRow | null;
}): string {
  const { loop, evidence, event } = input;
  const combinedText = `${evidence?.reference ?? ""} ${evidence?.detail ?? ""} ${loop?.summary ?? ""}`;
  const isMail =
    event?.source === "mail" ||
    loop?.id.startsWith("mail-") === true ||
    /\b(?:emailed|email\b|inbox|replied|reply\s+from)\b/i.test(combinedText) ||
    (evidence?.reference?.includes("@") ?? false);

  if (isMail) {
    const sender = extractCounterparty(loop, evidence);
    const isReply = /\b(?:replied|reply)\b/i.test(combinedText);
    if (sender) {
      return sanitizeNote(isReply ? `client reply from ${sender}` : `new email from ${sender}`);
    }
    return sanitizeNote(isReply ? "new client reply" : "new email logged");
  }

  const teamActor = detectTeamActor(loop, evidence);
  if (teamActor) {
    return sanitizeNote(`${teamActor} posted an update`);
  }

  if (loop?.clientName) {
    return sanitizeNote(`new update on ${loop.clientName}`);
  }
  return "new update in Connect";
}

interface CandidateSignal {
  readonly eventAtMs: number;
  readonly loop: ConnectLoopRow | null;
  readonly evidence: ConnectEvidenceRow | null;
  readonly event: ConnectEventRow | null;
  readonly token: string;
}

/** Pure matcher finding settled user chats that have newer work in Connect (direct link or same-client topic). */
export function matchConnectWorkToSettledThreads(input: {
  readonly settledThreads: readonly SettledThreadCandidate[];
  readonly snapshot: ConnectSnapshot;
  readonly watermarkMs?: number | undefined;
  readonly seenEventKeys?: ReadonlySet<string> | undefined;
  readonly seenEvidenceKeys?: ReadonlySet<string> | undefined;
  readonly seenLoopSummaries?: Readonly<Record<string, string>> | undefined;
}): readonly SettledThreadWakeMatch[] {
  const { settledThreads, snapshot, seenEventKeys, seenEvidenceKeys, seenLoopSummaries } = input;
  const usePerEventTracking = seenEventKeys !== undefined || seenEvidenceKeys !== undefined;
  const legacyWatermarkMs = usePerEventTracking ? 0 : (input.watermarkMs ?? 0);
  if (settledThreads.length === 0) return [];

  const loopById = new Map(snapshot.loops.map((loop) => [loop.id, loop]));
  const evidenceByLoop = new Map<string, ConnectEvidenceRow[]>();
  for (const row of snapshot.evidence) {
    const list = evidenceByLoop.get(row.loopId);
    if (list) list.push(row);
    else evidenceByLoop.set(row.loopId, [row]);
  }
  const eventsByLoop = new Map<string, ConnectEventRow[]>();
  const eventsByThread = new Map<string, ConnectEventRow[]>();
  for (const row of snapshot.events) {
    if (row.loopId) {
      const list = eventsByLoop.get(row.loopId);
      if (list) list.push(row);
      else eventsByLoop.set(row.loopId, [row]);
    }
    if (row.thread) {
      const list = eventsByThread.get(row.thread);
      if (list) list.push(row);
      else eventsByThread.set(row.thread, [row]);
    }
  }

  const unseenSignalsForLoop = (loop: ConnectLoopRow, cutoffMs: number): CandidateSignal[] => {
    const signals: CandidateSignal[] = [];
    const pushIfNew = (signal: CandidateSignal) => {
      if (signal.eventAtMs <= cutoffMs) return;
      signals.push(signal);
    };

    const latestUnseenEvidence = (
      evidenceByLoop.get(loop.id) ?? []
    ).reduce<ConnectEvidenceRow | null>((acc, row) => {
      if (row.observedAtMs <= cutoffMs) return acc;
      if (seenEvidenceKeys?.has(evidenceTrackingKey(row)) === true) return acc;
      return acc === null || row.observedAtMs > acc.observedAtMs ? row : acc;
    }, null);

    for (const ev of eventsByLoop.get(loop.id) ?? []) {
      const key = eventTrackingKey(ev);
      if (seenEventKeys?.has(key) === true) continue;
      pushIfNew({
        eventAtMs: ev.happenedAtMs,
        loop,
        evidence: latestUnseenEvidence,
        event: ev,
        token: `${key}:${ev.happenedAtMs}`,
      });
    }
    for (const row of evidenceByLoop.get(loop.id) ?? []) {
      const key = evidenceTrackingKey(row);
      if (seenEvidenceKeys?.has(key) === true) continue;
      pushIfNew({
        eventAtMs: row.observedAtMs,
        loop,
        evidence: row,
        event: null,
        token: key,
      });
    }
    // Only wake on an open loop's updated_at when its summary note actually changed (or appeared),
    // never on priority, due-date, or other metadata-only edits.
    if (!CLOSED_LOOP_STATUSES.has(loop.status.toLowerCase())) {
      const currentSummaryHash = hashLoopSummary(loop.summary);
      const previousSummaryHash = seenLoopSummaries?.[loop.id];
      const summaryChanged =
        currentSummaryHash.length > 0 &&
        seenLoopSummaries !== undefined &&
        previousSummaryHash !== currentSummaryHash;
      if (summaryChanged) {
        pushIfNew({
          eventAtMs: loop.updatedAtMs,
          loop,
          evidence: null,
          event: null,
          token: `loop:${loop.id}:${currentSummaryHash}:${loop.updatedAtMs}`,
        });
      }
    }
    return signals;
  };

  const knownClientCodes = new Set<string>();
  for (const codes of snapshot.aliasesByClient.values()) {
    for (const code of codes) {
      const upper = code.trim().toUpperCase();
      if (upper.length > 0) knownClientCodes.add(upper);
    }
  }

  const matches: SettledThreadWakeMatch[] = [];
  for (const thread of settledThreads) {
    if (isAgentInternalThread(thread)) continue;
    if (thread.sectionId == null && thread.createdBy !== "user") continue;
    const cutoffMs = Math.max(thread.settledAtMs, legacyWatermarkMs);
    let best: CandidateSignal | null = null;
    const consider = (signal: CandidateSignal | null) => {
      if (signal === null || signal.eventAtMs <= cutoffMs) return;
      if (best === null || signal.eventAtMs > best.eventAtMs) {
        best = signal;
      }
    };

    // 1. Direct links via owner_thread_id or orla_events.thread (covers both sectioned and Unsorted user chats)
    for (const loop of snapshot.loops) {
      if (loop.ownerThreadId === thread.id) {
        for (const signal of unseenSignalsForLoop(loop, cutoffMs)) {
          consider(signal);
        }
      }
    }
    for (const ev of eventsByThread.get(thread.id) ?? []) {
      const key = eventTrackingKey(ev);
      if (seenEventKeys?.has(key) === true) continue;
      const loop = ev.loopId ? (loopById.get(ev.loopId) ?? null) : null;
      consider({
        eventAtMs: ev.happenedAtMs,
        loop,
        evidence: null,
        event: ev,
        token: `t${key}:${ev.happenedAtMs}`,
      });
    }

    // 2. Same-client topic match when no direct link fired; evaluate every unseen signal so an
    // earlier matching evidence row is never shadowed by a newer unrelated evidence row.
    if (best === null && thread.sectionName) {
      for (const loop of snapshot.loops) {
        if (loop.ownerThreadId === thread.id) continue;
        if (
          !sectionMatchesClient(
            thread.sectionName,
            loop.clientName,
            loop.clientCode,
            snapshot.aliasesByClient,
            knownClientCodes,
          )
        ) {
          continue;
        }
        for (const signal of unseenSignalsForLoop(loop, cutoffMs)) {
          const loopText = `${loop.title} ${loop.summary ?? ""} ${signal.evidence?.reference ?? ""} ${signal.evidence?.detail ?? ""}`;
          if (topicsOverlap(thread.title, thread.sectionName, loop.clientName, loopText)) {
            consider(signal);
          }
        }
      }
    }

    if (best !== null) {
      const chosen: CandidateSignal = best;
      const returnNote = formatConnectReturnNote({
        loop: chosen.loop,
        evidence: chosen.evidence,
        event: chosen.event,
      });
      const fingerprint = NodeCrypto.createHash("sha256")
        .update(`${thread.id}|${chosen.token}`)
        .digest("hex")
        .slice(0, 16);
      matches.push({
        threadId: thread.id,
        returnNote,
        fingerprint,
        eventAtMs: chosen.eventAtMs,
        ...(thread.settledAt ? { settledAt: thread.settledAt } : {}),
      });
    }
  }

  return matches;
}

function resolveDefaultFrontDeskDbPath(): string {
  const override = process.env.T3_FRONTDESK_DB?.trim();
  if (override) return override;
  return NodePath.join(
    NodeOS.homedir(),
    "Codex_Workroom",
    "Projects",
    "FrontDesk",
    "var",
    "frontdesk.db",
  );
}

/** Reads Connect loops, evidence, events, and client aliases strictly read-only. */
export function readConnectSnapshot(dbPath: string): ConnectSnapshot | null {
  if (!NodeFS.existsSync(dbPath)) return null;
  let db: NodeSqlite.DatabaseSync | undefined;
  try {
    db = new NodeSqlite.DatabaseSync(dbPath, { readOnly: true });
    let maxObservedAtMs = 0;
    const trackMax = (ms: number) => {
      if (ms > maxObservedAtMs) maxObservedAtMs = ms;
    };

    const existingTables = new Set<string>(
      (
        db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as Array<
          Record<string, unknown>
        >
      )
        .map((row) => (typeof row.name === "string" ? row.name : ""))
        .filter((name) => name.length > 0),
    );
    if (!existingTables.has("orla_loops")) return null;

    const loops: ConnectLoopRow[] = [];
    for (const row of db
      .prepare(
        `SELECT id, client_code, client_name, title, status, owner_thread_id, owner, action_owner, summary, updated_at
         FROM orla_loops`,
      )
      .all() as Array<Record<string, unknown>>) {
      const updatedAtMs = parseTimestampMs(row.updated_at);
      if (updatedAtMs === null || typeof row.id !== "string" || typeof row.title !== "string") {
        continue;
      }
      trackMax(updatedAtMs);
      loops.push({
        id: row.id,
        clientCode: typeof row.client_code === "string" ? row.client_code : null,
        clientName: typeof row.client_name === "string" ? row.client_name : null,
        title: row.title,
        status: typeof row.status === "string" ? row.status : "",
        ownerThreadId:
          typeof row.owner_thread_id === "string" && row.owner_thread_id.trim().length > 0
            ? row.owner_thread_id.trim()
            : null,
        owner: typeof row.owner === "string" ? row.owner : null,
        actionOwner: typeof row.action_owner === "string" ? row.action_owner : null,
        summary: typeof row.summary === "string" ? row.summary : null,
        updatedAtMs,
      });
    }

    // If orla_evidence / orla_events exist in the schema, any read/lock failure aborts the snapshot
    // (returning null) rather than silently treating them as empty and advancing durable state.
    const evidence: ConnectEvidenceRow[] = [];
    if (existingTables.has("orla_evidence")) {
      for (const row of db
        .prepare(`SELECT loop_id, kind, reference, detail, outcome, observed_at FROM orla_evidence`)
        .all() as Array<Record<string, unknown>>) {
        const observedAtMs = parseTimestampMs(row.observed_at);
        if (observedAtMs === null || typeof row.loop_id !== "string") continue;
        trackMax(observedAtMs);
        evidence.push({
          loopId: row.loop_id,
          kind: typeof row.kind === "string" ? row.kind : "",
          reference: typeof row.reference === "string" ? row.reference : null,
          detail: typeof row.detail === "string" ? row.detail : null,
          outcome: typeof row.outcome === "string" ? row.outcome : null,
          observedAtMs,
        });
      }
    }

    const events: ConnectEventRow[] = [];
    if (existingTables.has("orla_events")) {
      for (const row of db
        .prepare(`SELECT source, event_id, thread, loop_id, happened_at FROM orla_events`)
        .all() as Array<Record<string, unknown>>) {
        const happenedAtMs = parseTimestampMs(row.happened_at);
        if (happenedAtMs === null || typeof row.event_id !== "string") continue;
        trackMax(happenedAtMs);
        events.push({
          source: typeof row.source === "string" ? row.source : "",
          eventId: row.event_id,
          thread: typeof row.thread === "string" ? row.thread : null,
          loopId: typeof row.loop_id === "string" ? row.loop_id : null,
          happenedAtMs,
        });
      }
    }

    const aliasesByClient = new Map<string, Set<string>>();
    const registerAlias = (rawName: string, rawCode: string) => {
      const cleanName = rawName
        .replace(/^csv-client:/i, "")
        .trim()
        .toLowerCase();
      const cleanCode = rawCode.trim().toUpperCase();
      if (cleanName.length === 0 || cleanCode.length === 0) return;
      const set = aliasesByClient.get(cleanName) ?? new Set<string>();
      set.add(cleanCode);
      aliasesByClient.set(cleanName, set);
    };
    for (const loop of loops) {
      if (loop.clientName && loop.clientCode) {
        registerAlias(loop.clientName, loop.clientCode);
      }
    }
    if (existingTables.has("orla_aliases") && existingTables.has("clients")) {
      for (const row of db
        .prepare(
          `SELECT a.code AS code, c.source_id AS source_id
           FROM orla_aliases a
           JOIN clients c ON c.project_id = a.client_id`,
        )
        .all() as Array<Record<string, unknown>>) {
        if (typeof row.code !== "string" || typeof row.source_id !== "string") continue;
        registerAlias(row.source_id, row.code);
      }
    }

    return { loops, evidence, events, aliasesByClient, maxObservedAtMs };
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

function readWatermarkState(watermarkPath: string): WakeWatermarkState | null {
  try {
    if (!NodeFS.existsSync(watermarkPath)) return null;
    const parsed = JSON.parse(NodeFS.readFileSync(watermarkPath, "utf8")) as {
      watermarkMs?: unknown;
      seenEventKeys?: unknown;
      seenEvidenceKeys?: unknown;
      loopSummaries?: unknown;
    };
    if (typeof parsed.watermarkMs !== "number" || !Number.isFinite(parsed.watermarkMs)) {
      return null;
    }
    const seenEventKeys = Array.isArray(parsed.seenEventKeys)
      ? parsed.seenEventKeys.filter((item): item is string => typeof item === "string")
      : [];
    const seenEvidenceKeys = Array.isArray(parsed.seenEvidenceKeys)
      ? parsed.seenEvidenceKeys.filter((item): item is string => typeof item === "string")
      : [];
    const loopSummaries: Record<string, string> = {};
    if (parsed.loopSummaries && typeof parsed.loopSummaries === "object") {
      for (const [key, value] of Object.entries(parsed.loopSummaries as Record<string, unknown>)) {
        if (typeof value === "string") loopSummaries[key] = value;
      }
    }
    return { watermarkMs: parsed.watermarkMs, seenEventKeys, seenEvidenceKeys, loopSummaries };
  } catch {
    return null;
  }
}

function writeWatermarkState(watermarkPath: string, state: WakeWatermarkState): void {
  try {
    NodeFS.mkdirSync(NodePath.dirname(watermarkPath), { recursive: true, mode: 0o700 });
    const temp = `${watermarkPath}.${process.pid}.${NodeCrypto.randomBytes(4).toString("hex")}.tmp`;
    NodeFS.writeFileSync(temp, `${JSON.stringify(state)}\n`, { mode: 0o600 });
    NodeFS.renameSync(temp, watermarkPath);
  } catch {
    // Non-fatal; next sweep will retry.
  }
}

export class SettledThreadWakeService extends Context.Service<
  SettledThreadWakeService,
  {
    readonly start: () => Effect.Effect<void>;
    readonly sweep: () => Effect.Effect<number>;
  }
>()("t3/orchestration-v2/SettledThreadWakeService") {}

const make = Effect.gen(function* () {
  const config = yield* ServerConfig.ServerConfig;
  const projectionStore = yield* ProjectionStoreV2.ProjectionStoreV2;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const projects = yield* Effect.serviceOption(ProjectService.ProjectService);
  const watermarkPath = NodePath.join(config.stateDir, WATERMARK_FILENAME);

  const sweep: SettledThreadWakeService["Service"]["sweep"] = Effect.fn(
    "SettledThreadWakeService.sweep",
  )(function* () {
    const dbPath = resolveDefaultFrontDeskDbPath();
    const nowMs = yield* Clock.currentTimeMillis;
    const snapshot = readConnectSnapshot(dbPath);
    const existing = readWatermarkState(watermarkPath);
    if (existing === null) {
      // If the Connect DB exists but could not be read (e.g. transient lock), retry next sweep
      // before capturing baseline summaries and event keys.
      if (snapshot === null && NodeFS.existsSync(dbPath)) return 0;
      // Establish baseline on first boot so pre-install Connect history never wakes settled chats.
      writeWatermarkState(watermarkPath, {
        watermarkMs: Math.max(nowMs, snapshot?.maxObservedAtMs ?? 0),
        seenEventKeys: snapshot ? snapshot.events.map(eventTrackingKey) : [],
        seenEvidenceKeys: snapshot ? snapshot.evidence.map(evidenceTrackingKey) : [],
        loopSummaries: buildLoopSummaryMap(snapshot),
      });
      return 0;
    }

    if (snapshot === null) return 0;

    const sectionNames = new Map<string, string>();
    if (Option.isSome(projects)) {
      const projectShells = yield* projects.value
        .listShells()
        .pipe(Effect.orElseSucceed(() => null));
      if (projectShells === null) return 0;
      for (const project of projectShells) {
        for (const section of project.sections ?? []) {
          sectionNames.set(`${project.id}:${section.id}`, section.name);
        }
      }
    }

    const shellSnapshot = yield* projectionStore.readShellSnapshot({ location: "active" }).pipe(
      Effect.flatten,
      Effect.orElseSucceed(() => null),
    );
    if (shellSnapshot === null) return 0;

    const settledThreads: SettledThreadCandidate[] = [];
    for (const shell of shellSnapshot.threads) {
      if (
        shell.archivedAt !== null ||
        shell.deletedAt !== null ||
        shell.settledOverride !== "settled" ||
        shell.settledAt === null
      ) {
        continue;
      }
      settledThreads.push({
        id: shell.id,
        title: shell.title,
        sectionId: shell.sectionId ?? null,
        sectionName:
          shell.sectionId != null
            ? (sectionNames.get(`${shell.projectId}:${shell.sectionId}`) ?? null)
            : null,
        settledAtMs: DateTime.toEpochMillis(shell.settledAt),
        settledAt: shell.settledAt,
        createdBy: shell.createdBy,
        creationSource: shell.creationSource,
        tags: shell.tags,
        delegatedFrom: shell.delegatedFrom,
        lineage: shell.lineage,
      });
    }

    const matches = matchConnectWorkToSettledThreads({
      settledThreads,
      snapshot,
      seenEventKeys: new Set(existing.seenEventKeys),
      seenEvidenceKeys: new Set(existing.seenEvidenceKeys),
      seenLoopSummaries: existing.loopSummaries,
    });

    let woken = 0;
    let failed = 0;
    for (const match of matches) {
      const outcome = yield* threads
        .dispatch({
          type: "thread.unsettle",
          commandId: CommandId.make(`connect-wake:${match.threadId}:${match.fingerprint}`),
          threadId: match.threadId,
          reason: "new_work",
          returnNote: match.returnNote,
          ...(match.settledAt ? { expectedSettledAt: match.settledAt } : {}),
        })
        .pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
      if (outcome) woken += 1;
      else failed += 1;
    }

    const nextWatermark = Math.max(existing.watermarkMs, snapshot.maxObservedAtMs);
    const nextEventKeys = mergeTrackedKeys(
      existing.seenEventKeys,
      snapshot.events.map(eventTrackingKey),
    );
    const nextEvidenceKeys = mergeTrackedKeys(
      existing.seenEvidenceKeys,
      snapshot.evidence.map(evidenceTrackingKey),
    );
    const nextSummaries = buildLoopSummaryMap(snapshot);
    if (
      failed === 0 &&
      (nextWatermark > existing.watermarkMs ||
        nextEventKeys !== existing.seenEventKeys ||
        nextEvidenceKeys !== existing.seenEvidenceKeys ||
        !summariesEqual(existing.loopSummaries, nextSummaries))
    ) {
      writeWatermarkState(watermarkPath, {
        watermarkMs: nextWatermark,
        seenEventKeys: nextEventKeys,
        seenEvidenceKeys: nextEvidenceKeys,
        loopSummaries: nextSummaries,
      });
    }
    return woken;
  });

  const start: SettledThreadWakeService["Service"]["start"] = Effect.fn(
    "SettledThreadWakeService.start",
  )(function* () {
    yield* sweep().pipe(
      Effect.catchCause(() => Effect.void),
      Effect.repeat(Schedule.spaced(SWEEP_INTERVAL)),
      Effect.forkDetach,
      Effect.asVoid,
    );
  });

  return { start, sweep } satisfies SettledThreadWakeService["Service"];
});

export const layer = Layer.effect(SettledThreadWakeService, make);
