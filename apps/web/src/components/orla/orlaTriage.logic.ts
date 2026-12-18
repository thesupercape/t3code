import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { sha256 } from "@noble/hashes/sha2";
import * as Hex from "effect/encoding/Hex";
import {
  ThreadId,
  type ScopedThreadRef,
  type TodayEntry,
  type TriageAnswer,
} from "@t3tools/contracts";
import * as Hash from "effect/Hash";

// One identity across windows, retries, section moves and revisions of the same card.
export function triageThreadId(itemId: string) {
  if (/^connect:[0-9a-f]{64}$/.test(itemId)) return ThreadId.make("triage-" + itemId.slice(8));
  return ThreadId.make("triage-" + Hex.encode(sha256(new TextEncoder().encode(itemId))));
}

export type Tone = "red" | "amber" | "blue";
type Fields = Record<string, unknown>;
type Target = {
  section?: string | undefined;
  clientCode?: string | undefined;
  label?: string | undefined;
  title?: string | undefined;
};

export interface Point extends Target {
  id: string;
  text: string;
  answer?: TriageAnswer | undefined;
  clientName?: string | undefined;
  prompt?: string | undefined;
  detail?: string | undefined;
  fix?: string | undefined;
  changes?: string | undefined;
  unchecked?: string | undefined;
  facts?: readonly string[] | undefined;
  status?: string | undefined;
  due?: string | undefined;
  priority?: string | undefined;
  cadence?: string | undefined;
  revision?: string | undefined;
  settledAt?: string | undefined;
  refreshId?: string | undefined;
  mayBeStale?: boolean | undefined;
  checkedAt?: string | undefined;
  actionKey?: string | undefined;
  answerKey?: string | undefined;
  actionTitle?: string | undefined;
  question?: string | undefined;
  workKind?: string | undefined;
  reminderOnly?: boolean | undefined;
  eligible?: boolean | undefined;
  readOnly?: boolean | undefined;
  checkRequired?: boolean | undefined;
  priorityKind?: NonNullable<TodayEntry["triage"]>["priorityKind"];
  priorityTier?: NonNullable<TodayEntry["triage"]>["priorityTier"];
  questionOrder?: number;
  sortKey?: NonNullable<TodayEntry["triage"]>["sortKey"];
  decisionClass?: NonNullable<TodayEntry["triage"]>["decisionClass"];
  choices?: readonly string[] | undefined;
  sourceLabel?: string | undefined;
  sourceAt?: string | undefined;
  owner?: string | undefined;
  actingOwner?: string | undefined;
  yesEffect?: string | undefined;
  noEffect?: string | undefined;
  snoozedUntil?: string | undefined;
  askedSummary?: string | undefined;
  askedOwner?: string | undefined;
  askedAt?: string | undefined;
  replyText?: string | undefined;
  answeredText?: string | undefined;
  answeredOwner?: string | undefined;
  answeredAt?: string | undefined;
  waitingOn?: string | undefined;
  blockedBy?: string | undefined;
  remind?: string | undefined;
  waitingReturned?: boolean | undefined;
  waitingReturnReason?: string | undefined;
  nudgedOwner?: string | undefined;
  nudgedAt?: string | undefined;
  suggestedAnswers?: readonly string[] | undefined;
  suggestedPrompts?: readonly string[] | undefined;
  whatWeThink?: string | undefined;
  whatHappened?: string | undefined;
  recommendedAction?: string | undefined;
  whatsNext?: string | undefined;
  expectedNextSteps?: string | undefined;
  source?: boolean | undefined;
  assignedElsewhere?: boolean | undefined;
  needs?: boolean | undefined;
  done?: boolean | undefined;
  outcome?: NonNullable<TodayEntry["triage"]>["outcome"];
  unread?: boolean | undefined;
  review?: boolean | undefined;
  thread?: EnvironmentThreadShell | undefined;
  link?: ScopedThreadRef | undefined;
  threadId?: string | undefined;
  chatOnly?: boolean | undefined;
  titleMatch?: { thread: EnvironmentThreadShell; unread: boolean } | undefined;
}

export interface TriageBox extends Target {
  id: string;
  title: string;
  badges: { label: string; tone: Tone | "neutral" }[];
  points: Point[];
  clientLabel?: string | undefined;
  body?: string | undefined;
  project?: EnvironmentProject | undefined;
  sectionId?: string | undefined;
}

function fields(value: unknown): Fields {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Fields) : {};
}

function text(value: unknown) {
  return typeof value === "string" ? value.trim() || undefined : undefined;
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function uniqueIds() {
  const used = new Set<string>();
  return (base: string) => {
    let id = base;
    let i = 1;
    while (used.has(id)) id = base + "-" + ++i;
    used.add(id);
    return id;
  };
}

function parseBadge(value: unknown): TriageBox["badges"] {
  const { label, tone } = fields(value);
  const name = text(value) ?? text(label);
  return name
    ? [
        {
          label: name,
          tone: tone === "red" || tone === "blue" || tone === "amber" ? tone : "neutral",
        },
      ]
    : [];
}

function parseTier(raw: unknown, tone: Tone, defaultLabel: string) {
  const tier = fields(raw);
  const blue = tone === "blue";
  const boxId = uniqueIds();
  const boxes: TriageBox[] = [];
  for (const entry of list(blue ? tier.groups : tier.items)) {
    const box = fields(entry);
    const title = text(box.title);
    if (!title) continue;
    const body = text(box.body);
    const id = boxId(JSON.stringify([tone, text(box.id) ?? title]));
    const pointId = uniqueIds();
    const points: Point[] = [];
    for (const item of list(blue ? box.chips : box.points)) {
      const point = fields(item);
      const content = text(item) ?? text(point.text);
      if (!content) continue;
      points.push({
        id: pointId(JSON.stringify([id, text(point.id) ?? content])),
        label: text(point.label),
        text: content,
        prompt: text(point.prompt),
        threadId: text(point.threadId),
        detail: text(point.whatWeThink) ?? text(point.detail),
        fix: text(point.fix) ?? text(point.suggestion),
        changes: text(point.changes),
        unchecked: text(point.unchecked),
        status: text(point.status),
        due: text(point.dueAt),
        cadence: text(point.cadence),
        priority: text(point.priority),
        clientCode: text(point.clientCode),
        section: text(point.section),
      });
    }
    const bodyOnly = blue && !points.length;
    if (bodyOnly)
      points.push({ id: JSON.stringify([id, "body"]), text: body ?? title, prompt: undefined });
    if (!points.length) continue;
    const badges = blue ? parseBadge(box.badge) : list(box.badges).flatMap(parseBadge);
    boxes.push({
      id,
      title,
      points,
      body: bodyOnly ? undefined : body,
      badges: [...new Map(badges.map((badge) => [badge.label, badge])).values()],
      clientCode: text(box.clientCode),
      section: text(box.section),
    });
  }
  return {
    tone,
    label: text(tier.label) ?? defaultLabel,
    hint: text(tier.hint),
    summarySub: text(tier.summarySub),
    boxes,
  };
}

export function parseOrlaTriageBoard(code: string) {
  let raw: Fields;
  try {
    raw = fields(JSON.parse(code));
  } catch {
    return null;
  }
  const source = fields(raw.tiers);
  const tiers = [
    parseTier(source.red, "red", "Red · Do Today"),
    parseTier(source.amber, "amber", "Amber · This Week"),
    parseTier(source.blue, "blue", "Blue · Later / Agents"),
  ];
  if (!tiers.some((tier) => tier.boxes.length)) return null;
  return {
    id: text(raw.id) ?? Hash.string(code.trim()).toString(36),
    title: text(raw.title),
    subtitle: text(raw.subtitle),
    alreadyDone: text(raw.alreadyDone),
    tiers,
  };
}

function normalize(value?: string) {
  return (value ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export function matchTriageSection<T extends { name: string }>(
  sections: readonly T[],
  target: Target,
): T | null {
  const candidates = sections.map((section) => ({ section, name: normalize(section.name) }));
  const hint = normalize(target.section);
  const exact = candidates.filter(({ name }) => hint && name === hint);
  if (exact.length) return exact.length === 1 ? exact[0]!.section : null;
  const code = normalize(target.clientCode).replace(/^(?:ht|hta|htc|hst|be|bec|rsq) /, "");
  for (const key of new Set([code, code.replace(/\d+$/, "")])) {
    if (!key) continue;
    const hits = candidates.filter(({ name }) => name.split(" ").includes(key));
    if (hits.length) return hits.length === 1 ? hits[0]!.section : null;
  }
  const title = normalize(target.title);
  const label = normalize(target.label);
  if (/^(?:general|general rsq ops|rsq ops)$/.test(label || title)) {
    const ops = candidates.filter(({ name }) => name === "rsq ops" || name === "general rsq ops");
    if (ops.length === 1) return ops[0]!.section;
  }
  if (/\bhta billing\b/.test(label || title)) {
    const billing = candidates.filter(({ name }) => name === "rsq client invoicing");
    if (billing.length === 1) return billing[0]!.section;
  }
  for (const phrase of [hint, normalize(target.label), title]) {
    if (!phrase) continue;
    const exactName = candidates.filter(({ name }) => name === phrase);
    if (exactName.length) return exactName.length === 1 ? exactName[0]!.section : null;
    const hits = candidates.filter(({ name }) => {
      if (!name) return false;
      if ((" " + name + " ").includes(" " + phrase + " ")) return true;
      const client = /^(?:ht|hta|htc|hst|be|bec|rsq) (\S+) (.+)$/.exec(name);
      if (client && phrase.split(" ").includes(client[1]!)) return true;
      const company = client?.[2] ?? name;
      if (company.length >= 3 && (" " + phrase + " ").includes(" " + company + " ")) return true;
      const compact = phrase.replaceAll(" ", "");
      return compact.length >= 4 && name.replaceAll(" ", "").includes(compact);
    });
    if (hits.length) return hits.length === 1 ? hits[0]!.section : null;
  }
  return null;
}

export function triageTarget(box: TriageBox, point?: Point): Target {
  if (point?.section || point?.clientCode) return point;
  if (point && normalize(point.label) === "steve" && /\bdeep ?red\b/.test(normalize(box.title)))
    return { section: "DeepRed", clientCode: "DRL" };
  if (point && /^(?:hta billing|general|rsq ops|general rsq ops)$/.test(normalize(point.label)))
    return { label: point.label };
  const destinations = new Set(
    box.points.map((item) => item.section ?? item.clientCode).filter(Boolean),
  );
  return {
    section: box.section,
    clientCode: box.clientCode,
    label: point?.label,
    title: destinations.size > 1 ? undefined : box.title,
  };
}

export function triagePrompt(box: TriageBox, points: readonly Point[], note: string) {
  const lines = points.map((point) => {
    const label = point.label ? point.label + ": " : "";
    return [
      "- " + label + point.text,
      point.prompt,
      point.detail,
      point.fix && "Suggested fix: " + point.fix,
      point.changes && "What it changes: " + point.changes,
      point.unchecked && "Still to check: " + point.unchecked,
    ]
      .filter(Boolean)
      .join("\n  ");
  });
  return [
    "Please help me work through this triage item.\nClient: " + box.title,
    lines.join("\n"),
    note.trim() || "Check where this stands and what we need to get it done.",
  ]
    .filter(Boolean)
    .join("\n\n");
}
