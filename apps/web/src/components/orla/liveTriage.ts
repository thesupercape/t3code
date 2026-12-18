/* oxlint-disable t3code/no-untranslated-copy -- Christine's private triage labels */
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import { hasUnseenCompletion } from "@t3tools/client-runtime/state/thread-status";
import {
  ORLA_THREAD_ID,
  OTIS_THREAD_ID,
  connectClientForSection,
  type EnvironmentId,
  type TodayEntry,
  type TodaySnapshot,
} from "@t3tools/contracts";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { isOtisWorkThread, isSectionHelperThread } from "../sidebar/projectSections.logic";
import { todayClientKey } from "../today/todayLogic";
import { classifyOrlaRailThread } from "./orlaClientRail.logic";
import {
  matchTriageSection,
  triageThreadId,
  type Point,
  type Tone,
  type TriageBox,
  type parseOrlaTriageBoard,
} from "./orlaTriage.logic";

import type { ShapedDecision } from "./triageFormat";

export type RankedPoint = Point & {
  rank: ReturnType<typeof rankPoint>;
  shaped: ShapedDecision;
  worked: number;
  search: string;
  snoozed: boolean;
  bucket: "Done" | "Waiting" | "Open";
};
export type RankedBox = TriageBox & {
  open: RankedPoint[];
  waiting: RankedPoint[];
  snoozed: RankedPoint[];
  settled: RankedPoint[];
  tone: Tone;
};
type Board = NonNullable<ReturnType<typeof parseOrlaTriageBoard>>;
type Shell = EnvironmentThreadShell;
type Project = EnvironmentProject;
export type Section = { environmentId: EnvironmentId; projectId: string; sectionId: string };
const refOf = (shell: Shell) => scopeThreadRef(shell.environmentId, shell.id);
const clientKey = (value: string) =>
  todayClientKey(value).replace(/(?: (?:llc|inc|pllc|ltd|corp|corporation|llp))+$/, "");
const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" });
const dayMs = 86_400_000;

export function triageDay(at: number) {
  return day.format(at);
}

// Calendar deadlines expire at the following Central midnight, including DST changes.
function dueAt(value: string | undefined) {
  if (value && /^\d{4}-\d\d-\d\d$/.test(value)) {
    const early = Date.parse(value + "T05:00:00Z") + dayMs;
    if (Number.isFinite(early)) return (triageDay(early) === value ? early + 3600000 : early) - 1;
  }
  const stamp = Date.parse(value ?? "");
  return Number.isFinite(stamp) ? stamp : Infinity;
}

function statedDeadline(text: string, at: number) {
  // Ignore parenthetical invoice terms like "($555, due Dec 11)" or past invoice payment due dates.
  const cleaned = text
    .replace(/\([^)]*\bdue\b[^)]*\)/gi, " ")
    .replace(/\bhad\s+a\s+[a-z]{3,9}\.?\s+\d{1,2}\s+payment\s+due\s+date\b/gi, " ")
    .replace(/\breply\s+by\s+[a-z]{3,9}\.?\s+\d{1,2}\b/gi, " ");
  const match =
    /\b(?:due(?: date)?|deadline|cutoff|file by|submit by|cancel by|notice by|close by|payroll by|no later than)\s*(?:is |on |: *)?(?:(20\d\d-\d\d-\d\d)|([a-z]{3,9})\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(20\d\d))?)\b/i.exec(
      cleaned,
    );
  if (!match) return undefined;
  if (match[1]) return match[1];
  const month =
    ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"].indexOf(
      match[2]!.slice(0, 3).toLowerCase(),
    ) + 1;
  if (!month) return undefined;
  const base = triageDay(at);
  const diff = month - Number(base.slice(5, 7));
  const year = match[4] ?? String(Number(base.slice(0, 4)) + (diff < -6 ? 1 : diff > 6 ? -1 : 0));
  const value = year + "-" + String(month).padStart(2, "0") + "-" + match[3]!.padStart(2, "0");
  return Number.isFinite(Date.parse(value)) && new Date(value).toISOString().startsWith(value)
    ? value
    : undefined;
}

export function systemNote(text: string) {
  return /(?:^\s*(?:system(?: message| status)?[:\]]|\[system\]|(?:Mavis|Millie) · Check T3|T3 held this work|Fix or escalate\.|Two consecutive successes|Verified staff installation|\/(?:root|agent)\b)|\b(?:tool_call|turn_aborted|heartbeat ok|runtime request id|auto[- ]resume|exit code \d+|subagent notification)\b)/i.test(
    text,
  );
}
export function displayTitle(point: Point) {
  const text = point.text.trim().replace(/\s+/g, " ");
  if (/(?:^|\s),\d{3}/.test(text)) return "Verify the payment amount";
  if (systemNote(text)) return "Review the follow-up";
  if (/stop before filing/i.test(text) && /confirmed|accepted|filed/i.test(point.detail ?? ""))
    return "Verify the return status";
  const topic =
    /\b(?:payroll|sales tax|income tax|bank statements?|statements?|invoices?|deposits?|payments?|bank feed|financials|billing|reconciliation|close meeting|1099|access|drafts?|follow-up)\b/i.exec(
      [text, point.detail, point.fix].join(" "),
    )?.[0];
  const fallback = topic
    ? "Review " + topic.toLowerCase()
    : point.done
      ? "Completed follow-up"
      : "Review the client request";
  if (
    !text ||
    /^(?:Check this item in Connect|Review the client follow-up|Is that possible\??|when would an agent|ok\b|i (?:want|need)|we need|please make sure|can you please)/i.test(
      text,
    ) ||
    text.length > 145
  )
    return fallback;
  const words = text
    .replace(/\?.*$/, "")
    .replace(
      /^(?:can you|could you|please|should we|may we|how should we|what should we|do we need to)\s+/i,
      "",
    );
  if (!words) return fallback;
  if (/^(?:can|could) you (?:verify|confirm|check|review|see) /i.test(text))
    return "Check " + words.replace(/^(?:see|verify|confirm|check|review) /i, "");
  if (/^(?:do we need to|should we|may we|can you|could you) /i.test(text))
    return "Decide whether to " + words;
  if (text.includes("?") && /^(?:approve|send|pay|file|submit|post|transfer|delete)\b/i.test(words))
    return "Review whether to " + words;
  if (/^was .*sign-in/i.test(text)) return "Confirm " + words.slice(4).replace(/ yours$/i, "");
  if (/^does .*need to restart payroll/i.test(text)) return "Confirm whether to restart payroll";
  if (/^is .*ready for you to send/i.test(text))
    return "Review " + words.slice(3).replace(/ ready for you to send/i, "");
  if (/^what timing can we give/i.test(text))
    return words.replace(/^what timing can we give/i, "Confirm timing for");
  if (/^what payment date can we give/i.test(text))
    return words.replace(/^what payment date can we give/i, "Choose a payment date for");
  if (/^what should we tell/i.test(text)) return "Decide what to " + words;
  if (/^how should we /i.test(text)) return "Decide how to " + words;
  const title =
    /^(?:what|when|where|why|which|who|how|is|does|do|was|are|should|can|would|have|has|will)\b/i.test(
      words,
    )
      ? "Review " + words[0]!.toLowerCase() + words.slice(1)
      : words[0]!.toUpperCase() + words.slice(1);
  return title.length > 95 ? title.slice(0, 95).replace(/\s+\S*$/, "") + "…" : title;
}

export function triageProgress(point: Point) {
  if (point.outcome === "answered" || (point.done && point.id.startsWith("review:")))
    return "Answered";
  if (point.outcome === "not_needed") return "Closed";
  if (point.outcome === "proved_done") return "Done";
  if (point.done) return "Done";
  if (point.owner === "Client contact")
    return "Waiting on " + (point.waitingOn || "client").toLowerCase();
  if (point.thread) {
    const status = classifyOrlaRailThread(point.thread);
    if (status.kind === "needs_you") return point.assignedElsewhere ? "Assigned" : "Waiting on you";
    if (
      point.thread.paused ||
      point.thread.blockedOnThreadWait ||
      point.thread.runtime?.status === "waiting"
    )
      return "On hold";
    if (status.kind === "running")
      return ["queued", "starting", "preparing"].includes(point.thread.runtime?.status ?? "")
        ? "Queued"
        : "Working now";
    if (status.kind === "error") return "Needs attention";
    if (status.kind === "settled" || status.label === "Done")
      return point.assignedElsewhere ? "Agent finished" : "Finished · Ready for your check";
  }
  if (point.assignedElsewhere) return "Assigned";
  if (point.needs) return "Waiting on you";
  return point.link && !point.thread ? "Starting…" : "";
}

export function reviewBoundary(point: Point) {
  if (point.done) {
    if (point.outcome === "proved_done") return "Proved / FYI";
    if (point.outcome === "not_needed") return "Closed / Not needed";
    if (point.outcome === "answered" || point.id.startsWith("review:"))
      return "Answered · Pending verify";
    return "Settled / FYI";
  }
  if (point.assignedElsewhere) return "For your information";
  const words = [point.text, point.status, point.detail, point.unchecked, point.fix].join(" ");
  if (
    /\b(?:outlook drafts?|drafts? (?:in|ready|waiting|for)|review (?:in )?(?:qbo|quickbooks)|(?:qbo|quickbooks) (?:review|draft)|(?:check|open|verify|waiting) in (?:qbo|quickbooks))\b/i.test(
      words,
    )
  )
    return "Waiting in Outlook Drafts / QBO";
  if (
    point.thread?.hasPendingApprovals ||
    /\b(?:approval needed|needs? (?:your )?(?:ok|approval)|ready for (?:your )?sign[ -]?off|do you approve|please approve)\b/i.test(
      [point.status, point.text].join(" "),
    )
  )
    return "Ready for your OK";
  if (point.chatOnly && triageProgress(point) === "Done" && !point.unread)
    return "FYI · Agent finished";
  return point.needs ? "Needs your check" : "For your information";
}

type Mark = { state: "waiting" | "settled"; at: number; revision: string };

export function pointRevision(point: Point) {
  return JSON.stringify([
    point.revision,
    point.status,
    point.due,
    point.needs,
    point.thread?.source.pendingRuntimeRequest?.id,
    point.thread?.latestUserMessageAt,
    point.thread?.latestRun?.completedAt,
    point.thread?.source.latestVisibleMessage?.id,
  ]);
}

export function rankPoint(
  point: Point,
  base: Tone,
  mark: Mark | undefined,
  bump: number,
  now: number,
) {
  const due = dueAt(point.due);
  const deadline = due <= now + 2 * dayMs;
  const changed = mark && mark.revision !== pointRevision(point);
  const asked = bump > (mark?.at ?? 0);
  const dueSince = deadline && mark && (due > mark.at + 2 * dayMs || (due > mark.at && due <= now));
  const wake = !!mark && !point.done && (asked || changed || dueSince);
  const settled = point.done || (!wake && mark?.state === "settled");
  const followUp =
    point.eligible !== false &&
    (!point.owner || point.owner === "Christine" || point.owner === "Client contact") &&
    ((Boolean(point.waitingReturned) &&
      !point.assignedElsewhere &&
      !(point.owner === "Client contact" && point.remind && point.remind > triageDay(now))) ||
      (point.owner === "Client contact" &&
        (point.status === "Client replied" || (!!point.remind && point.remind <= triageDay(now)))));
  const waiting =
    !settled &&
    !followUp &&
    (point.owner === "Client contact" || (!wake && mark?.state === "waiting"));
  const urgent =
    point.priority === "urgent" ||
    point.priority === "today" ||
    /urgent|overdue|client (?:answered|replied)|stuck|sign.off/i.test(point.status ?? "");
  const text = [point.text, point.status, point.detail].join(" ");
  const hard =
    /\b(payroll (?:cutoff|deadline)|sales tax due|call (?:today|this (?:morning|afternoon))|today.s call)\b/i.test(
      text,
    );
  const needs = point.needs || triageProgress(point) === "Waiting on you";
  const monthly = /\bmonthly\b/i.test(point.cadence || text);
  const cleanup = /\b(?:quarterly|annually|annual|year.end)\b/i.test(point.cadence || text);
  const hot = asked && bump >= now - dayMs;
  const tone: Tone = followUp
    ? "red"
    : point.assignedElsewhere
      ? "blue"
      : hot || deadline || urgent || needs || wake || base === "red" || hard
        ? "red"
        : due <= now + 7 * dayMs || point.unread || monthly || base === "amber"
          ? "amber"
          : "blue";
  const weight =
    (hot ? 1000 : 0) +
    (deadline ? 300 : 0) +
    (hard ? 160 : 0) +
    (urgent ? 110 : 0) +
    (needs ? 80 : 0) +
    (wake ? 60 : 0) +
    (monthly ? 35 : cleanup ? -20 : 0) +
    (point.unread ? 10 : 0);
  return {
    tone,
    weight,
    due,
    bump: hot ? bump : 0,
    settled: Boolean(settled),
    followUp,
    waiting: Boolean(waiting),
  };
}

export function comparePriority(a: ReturnType<typeof rankPoint>, b: ReturnType<typeof rankPoint>) {
  const tier = { red: 0, amber: 1, blue: 2 };
  return tier[a.tone] - tier[b.tone] || b.bump - a.bump || b.weight - a.weight || a.due - b.due;
}

export function needsOwnerDecision(point: Point, followUp: boolean) {
  if (point.eligible === false || point.blockedBy) return false;
  if (point.owner === "Client contact") return followUp;
  if (point.assignedElsewhere || (point.owner && point.owner !== "Christine")) return false;
  return (
    followUp ||
    point.owner === "Christine" ||
    point.needs ||
    triageProgress(point).includes("Ready for your check")
  );
}

const needsLabels = [
  "Do first",
  "Bumped",
  "Draft reviews",
  "Fast answers",
  "Today and follow-ups",
  "Other decisions",
] as const;

function readyDraft(point: RankedPoint) {
  return (
    (point.priorityKind ?? point.decisionClass) === "draft_review" &&
    !point.mayBeStale &&
    !point.checkRequired
  );
}

function needsLabel(point: RankedPoint) {
  if (point.shaped.protectedUrgency) return "Do first";
  if (point.priorityTier === "draft_review" && !point.checkRequired && !point.mayBeStale)
    return "Draft reviews";
  if (point.priorityTier === "fast_answer" && !point.checkRequired && !point.mayBeStale)
    return "Fast answers";
  if (point.priorityTier === "today") return "Today and follow-ups";
  if (point.priorityTier) return "Other decisions";
  if (point.rank.bump) return "Bumped";
  if (readyDraft(point)) return "Draft reviews";
  if (point.shaped.fastAnswer) return "Fast answers";
  if (point.priority === "today" || point.rank.followUp) return "Today and follow-ups";
  return "Other decisions";
}

function compareNeeds(a: RankedPoint, b: RankedPoint) {
  if (a.sortKey && b.sortKey) {
    for (let i = 0; i < a.sortKey.length; i++) {
      const left = a.sortKey[i]!;
      const right = b.sortKey[i]!;
      if (left !== right) return left < right ? -1 : 1;
    }
    return (a.questionOrder ?? 0) - (b.questionOrder ?? 0);
  }
  if (a.sortKey || b.sortKey) return a.sortKey ? -1 : 1;
  const protectedPair = a.shaped.protectedUrgency && b.shaped.protectedUrgency;
  return (
    b.rank.bump - a.rank.bump ||
    Number(b.priority === "urgent") - Number(a.priority === "urgent") ||
    (!protectedPair &&
      Number(b.priority === "today" || b.rank.followUp) -
        Number(a.priority === "today" || a.rank.followUp)) ||
    (a.reminderOnly ? Infinity : a.rank.due) - (b.reminderOnly ? Infinity : b.rank.due) ||
    (protectedPair && Number(readyDraft(b)) - Number(readyDraft(a))) ||
    a.shaped.minutes - b.shaped.minutes ||
    Number(a.priority === "low") - Number(b.priority === "low") ||
    Number(b.priority === "today") - Number(a.priority === "today") ||
    (a.questionOrder ?? 0) - (b.questionOrder ?? 0)
  );
}

// Group only consecutive decisions so a later deadline cannot jump ahead of another client.
export function partitionNeeds(boxes: readonly RankedBox[], limit = Infinity) {
  let remaining = limit;
  return needsLabels.flatMap((label) => {
    if (!remaining) return [];
    const ranked = boxes
      .flatMap((box) =>
        box.open.filter((point) => needsLabel(point) === label).map((point) => ({ box, point })),
      )
      .sort((a, b) => compareNeeds(a.point, b.point));
    const clients: RankedBox[] = [];
    for (const { box, point } of ranked) {
      const last = clients.at(-1);
      if (last?.id === box.id) {
        last.open.push(point);
      } else {
        if (!remaining) break;
        clients.push({ ...box, open: [point], tone: point.rank.tone });
        remaining--;
      }
    }
    return clients.length ? [{ label, clients, count: ranked.length }] : [];
  });
}

function reference(thread: Shell, localVisits: Readonly<Record<string, string>>) {
  const link = refOf(thread);
  return {
    thread,
    link,
    unread: hasUnseenCompletion({
      ...thread,
      lastVisitedAt: resolveThreadLastVisitedAt(
        thread.lastVisitedAt,
        localVisits[scopedThreadKey(link)],
      ),
    }),
  };
}

function single<T>(values: readonly T[]) {
  return values.length === 1 ? values[0] : undefined;
}

const datePrefix = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?(?:\s+|$)/;

export function privateTriageChat(thread: Shell) {
  return [
    thread.title,
    thread.source.latestVisibleMessage?.text,
    thread.source.pendingRuntimeRequest?.text,
  ].some((text) => text && /\[private\]/i.test(text));
}

function todayChat(thread: Shell, now: number) {
  const created = Date.parse(thread.createdAt);
  if (!Number.isFinite(created) || triageDay(created) !== triageDay(now)) return false;
  const stamp = datePrefix.exec(thread.title.trim());
  if (!stamp) return true;
  const [year, month, date] = triageDay(now).split("-");
  return (
    Number(stamp[1]) === Number(month) &&
    Number(stamp[2]) === Number(date) &&
    (!stamp[3] || year!.endsWith(stamp[3]))
  );
}

export function exactMatch(title: string, threads: readonly Shell[], now: number) {
  const key = todayClientKey(title);
  if (key.length < 10 || !key.includes(" ") || key === "check this item in connect")
    return undefined;
  return single(
    threads.filter(
      (thread) =>
        todayChat(thread, now) &&
        classifyOrlaRailThread(thread).isOpen &&
        todayClientKey(thread.title.trim().replace(datePrefix, "")) === key,
    ),
  );
}

export function liveTriageBoard(input: {
  primary: EnvironmentId;
  projects: readonly Project[];
  threads: readonly Shell[];
  rows: readonly TodayEntry[];
  snapshot?: TodaySnapshot | undefined;
  section?: Section | undefined;
  now: number;
  visits: Readonly<Record<string, string>>;
}): Board {
  const { primary, threads, rows, visits, now, section } = input;
  const projects = input.projects.filter((p) => p.archivedAt == null);
  const main = threads.find((t) => t.id === ORLA_THREAD_ID && t.environmentId === primary);
  const local = projects.filter((p) => p.environmentId === primary && p.sections?.length);
  const home = local.find((p) => p.id === main?.projectId) ?? single(local);
  const sections = projects.flatMap((project) =>
    (project.sections ?? []).map((s) => ({
      project,
      id: s.id,
      name: s.name,
      key: JSON.stringify([project.environmentId, project.id, s.id]),
      company: connectClientForSection(project.sections ?? [], s.id),
      parent: s.parentSectionId,
    })),
  );
  const byKey = new Map(sections.map((s) => [s.key, s]));
  const byClient = sections.filter(
    (s) => s.project.environmentId === primary && (!s.parent || s.company?.label === s.name),
  );
  const aliases = new Map<string, (typeof sections)[number] | null>();
  function remember(name: string | undefined, target: (typeof sections)[number]) {
    if (!name) return;
    const key = clientKey(name);
    if (key) aliases.set(key, aliases.has(key) && aliases.get(key) !== target ? null : target);
  }
  for (const entry of byClient) {
    remember(entry.name, entry);
    remember(entry.company?.clientName, entry);
    remember(entry.company?.name, entry);
  }
  for (const company of input.snapshot?.clients ?? []) {
    const mapping = single(company.sections.filter((s) => s.environmentId === primary));
    if (!mapping) continue;
    const target = byKey.get(JSON.stringify([primary, mapping.projectId, mapping.sectionId]));
    if (target) for (const alias of company.aliases) remember(alias, target);
  }
  const boxes = new Map<string, TriageBox>();
  const isoNow = new Date(now).toISOString();
  const visible = threads.filter(
    (t) =>
      t.archivedAt === null &&
      t.deletedAt == null &&
      !privateTriageChat(t) &&
      t.id !== ORLA_THREAD_ID &&
      t.id !== OTIS_THREAD_ID &&
      !isSectionHelperThread(t) &&
      !isOtisWorkThread(t, projects) &&
      !effectiveSnoozed(t, { now: isoNow }),
  );
  const keyOf = (t: Shell) => JSON.stringify([t.environmentId, t.projectId, t.sectionId]);
  const localShells = new Map(
    visible.filter((t) => t.environmentId === primary).map((t) => [String(t.id), t]),
  );
  const hasTriageThreads = visible.some((thread) => thread.id.startsWith("triage-"));
  const bySection = new Map<string, Shell[]>();
  for (const t of visible) {
    const key = keyOf(t);
    const group = bySection.get(key) ?? [];
    group.push(t);
    bySection.set(key, group);
  }

  function add(
    target: (typeof sections)[number] | undefined,
    title: string,
    point: Point,
    project = target?.project ?? home,
  ) {
    if (
      section &&
      (!target ||
        section.environmentId !== target.project.environmentId ||
        section.projectId !== target.project.id ||
        section.sectionId !== target.id)
    )
      return;
    const id =
      target?.key ??
      JSON.stringify(["unresolved", project?.environmentId, project?.id, clientKey(title)]);
    const box = boxes.get(id) ?? {
      id,
      title: target?.name ?? title,
      clientLabel: target?.company?.clientName || target?.company?.label || target?.name || title,
      badges: [],
      project,
      section: target?.name,
      sectionId: target?.id,
      points: [],
    };
    box.points.push(point);
    boxes.set(id, box);
  }

  for (const [questionOrder, row] of rows.entries()) {
    if (!row.triage && !row.review && !row.id.startsWith("remote-waiting:")) continue;
    // oxlint-disable-next-line t3code/no-rpc-permission-bypass -- A Connect client name is business data.
    const { client: rawClient } = row;
    const client = rawClient?.trim() || "";
    const code = row.triage?.clientCode;
    const name = clientKey(client);
    const exact = byKey.get(
      JSON.stringify([row.chat?.environmentId ?? primary, row.projectId, row.sectionId]),
    );
    const resolved =
      exact ??
      aliases.get(name) ??
      matchTriageSection(byClient, { clientCode: code, title: client }) ??
      undefined;
    if (systemNote(row.title) && row.area !== "needs") continue;
    const rawThread = row.triage?.threadId;
    const chat = row.chat;
    const owner = chat
      ? visible.find((t) => t.environmentId === chat.environmentId && t.id === chat.threadId)
      : rawThread
        ? localShells.get(rawThread)
        : undefined;
    const ownerSection = owner ? byKey.get(keyOf(owner)) : undefined;
    const sameScope =
      owner &&
      (!row.projectId || row.projectId === owner.projectId) &&
      (!row.sectionId || row.sectionId === owner.sectionId);
    const destination =
      resolved ?? (sameScope && !code && !aliases.has(name) ? ownerSection : undefined);
    const target =
      destination &&
      (!row.projectId || row.projectId === destination.project.id) &&
      (!row.sectionId || row.sectionId === destination.id) &&
      (!chat || chat.environmentId === destination.project.environmentId)
        ? destination
        : undefined;
    // An item that names its chat links to it wherever the chat sits in the sidebar.
    const linked =
      owner && ((sameScope && target?.key === keyOf(owner)) || (!chat && rawThread === owner.id))
        ? owner
        : undefined;
    const created =
      !linked && hasTriageThreads ? localShells.get(triageThreadId(row.id)) : undefined;
    const chatForItem =
      linked ??
      (created &&
      created.projectId === (target?.project ?? home)?.id &&
      created.environmentId === (target?.project ?? home)?.environmentId
        ? created
        : undefined);
    const facts = row.triage?.facts ?? row.review?.facts;
    const fact = (prefix: RegExp) =>
      facts
        ?.find((f) => prefix.test(f))
        ?.replace(prefix, "")
        .trim();
    add(target, client || "General / RSQ Ops", {
      id: row.id,
      source: true,
      mayBeStale: row.triage?.mayBeStale,
      checkedAt: row.triage?.checkedAt,
      eligible: row.triage?.eligible,
      priorityKind: row.triage?.priorityKind,
      priorityTier: row.triage?.priorityTier,
      questionOrder,
      sortKey: row.triage?.sortKey,
      checkRequired: row.triage?.checkRequired,
      readOnly: row.triage?.readOnly,
      actionKey: row.triage?.readOnly ? undefined : row.triage?.actionKey,
      answerKey: row.triage?.readOnly ? undefined : row.triage?.answerKey,
      actionTitle: row.triage?.actionTitle,
      question: row.triage?.question,
      workKind: row.triage?.workKind,
      decisionClass: row.triage?.decisionClass,
      reminderOnly: row.triage?.reminderOnly,
      choices: row.triage?.choices,
      sourceLabel: row.triage?.sourceLabel,
      sourceAt: row.triage?.sourceAt,
      owner: row.triage?.owner,
      actingOwner: row.triage?.actingOwner,
      yesEffect: row.triage?.yesEffect,
      noEffect: row.triage?.noEffect,
      snoozedUntil: row.triage?.snoozedUntil,
      askedSummary: row.triage?.askedSummary,
      askedOwner: row.triage?.askedOwner,
      askedAt: row.triage?.askedAt,
      replyText: row.triage?.replyText,
      answeredText: row.triage?.answeredText,
      answeredOwner: row.triage?.answeredOwner,
      answeredAt: row.triage?.answeredAt,
      waitingOn: row.triage?.waitingOn,
      blockedBy: row.triage?.blockedBy,
      remind: row.triage?.remind,
      waitingReturned: row.triage?.waitingReturned,
      waitingReturnReason: row.triage?.waitingReturnReason,
      nudgedOwner: row.triage?.nudgedOwner,
      nudgedAt: row.triage?.nudgedAt,
      suggestedAnswers: row.triage?.suggestedAnswers,
      suggestedPrompts: row.triage?.suggestedPrompts,
      whatWeThink: row.triage?.whatWeThink,
      whatHappened: row.triage?.whatHappened,
      recommendedAction: row.triage?.recommendedAction,
      whatsNext: row.triage?.whatsNext,
      expectedNextSteps: row.triage?.expectedNextSteps,
      threadId: chat?.threadId || rawThread,
      outcome: row.triage?.outcome,
      text: row.title,
      clientCode: code,
      clientName: client,
      status: row.status ?? undefined,
      detail: row.detail ?? undefined,
      priority: row.triage?.priority,
      cadence: row.triage?.cadence,
      due:
        row.nextAt ??
        statedDeadline(
          [row.title, row.detail, row.nextAction].join(" "),
          Date.parse(row.lastAt ?? "") || now,
        ),
      fix: row.triage?.fix || fact(/^(?:the fix|proposed action|suggestion)\s*[·:]\s*/i),
      changes: row.triage?.changes || fact(/^what it changes\s*[·:]\s*/i),
      unchecked:
        row.triage?.unchecked ||
        fact(/^(?:not checked yet|what.s left)\s*[·:]\s*/i) ||
        row.nextAction,
      facts,
      assignedElsewhere: row.triage?.assignedElsewhere,
      needs: row.area === "needs",
      done: row.area === "done",
      settledAt: row.lastAt ?? undefined,
      revision:
        row.triage?.revision ?? row.review?.version ?? row.requestId ?? row.nextAt ?? undefined,
      review: Boolean(row.review),
      ...(chatForItem ? reference(chatForItem, visits) : {}),
    });
  }
  for (const box of boxes.values()) {
    const reviews = box.points.filter((p) => p.id.startsWith("review:") && !p.done);
    if (reviews.length) {
      box.points = box.points.filter((p) => !reviews.includes(p));
      box.points.push({
        id: "dragon:" + box.id,
        refreshId: reviews[0]?.id,
        source: true,
        review: true,
        text:
          reviews.length +
          (reviews.length === 1 ? " transaction" : " transactions") +
          " to review in Dragon Review",
      });
    }
  }
  // Only infer a link when exactly one task and one chat agree within the section.
  for (const box of boxes.values()) {
    if (!box.sectionId) continue;
    const candidates = bySection.get(box.id);
    if (!candidates) continue;
    const titles = new Map<string, Point | null>();
    const owned = new Set<string>();
    for (const point of box.points) {
      if (point.done) continue;
      if (point.link) owned.add(point.link.threadId);
      const key = todayClientKey(point.text);
      titles.set(key, titles.has(key) ? null : point);
    }
    for (const point of titles.values()) {
      if (!point || point.threadId || point.id.startsWith("dragon:")) continue;
      const thread = exactMatch(point.text, candidates, now);
      if (thread && !owned.has(thread.id)) point.titleMatch = reference(thread, visits);
    }
  }
  for (const item of input.snapshot?.reviewCompletions ?? []) {
    // oxlint-disable-next-line t3code/no-rpc-permission-bypass -- The review client is a business name.
    const { client: company } = item;
    const target =
      aliases.get(clientKey(company)) ??
      matchTriageSection(byClient, { title: company }) ??
      undefined;
    add(target, company, {
      id: "review:" + item.id,
      text: "Review answer saved",
      detail: company,
      outcome: "answered",
      done: true,
      settledAt: item.at,
    });
  }
  for (const thread of visible) {
    const target = byKey.get(keyOf(thread));
    if (systemNote(thread.title) && !thread.hasPendingApprovals && !thread.hasPendingUserInput)
      continue;
    const progress = classifyOrlaRailThread(thread);
    const activity = reference(thread, visits);
    if (!target && progress.kind !== "needs_you" && progress.kind !== "running" && !activity.unread)
      continue;
    const message = thread.source.latestVisibleMessage;
    const request = thread.source.pendingRuntimeRequest;
    add(
      target,
      "Unsorted",
      {
        ...activity,
        id: "thread:" + scopedThreadKey(refOf(thread)),
        refreshId: (thread.environmentId === primary ? "thread:" : "remote-waiting:") + thread.id,
        text: thread.title,
        status: progress.label,
        chatOnly: true,
        needs: progress.kind === "needs_you",
        done: !progress.isOpen,
        settledAt: thread.settledAt ?? undefined,
        detail: request?.text || (message?.role === "assistant" ? message.text : undefined),
        unchecked: request?.text ?? undefined,
        revision: thread.latestRun?.runId ?? thread.createdAt,
      },
      projects.find((p) => p.id === thread.projectId && p.environmentId === thread.environmentId),
    );
  }
  for (const box of boxes.values()) {
    const cadence = box.points.find((p) => p.cadence)?.cadence ?? box.section;
    for (const point of box.points)
      if (!point.cadence && cadence && /\b(?:monthly|quarterly|annually|annual)\b/i.test(cadence))
        point.cadence = cadence;
  }
  return {
    id: "live:" + primary,
    title: undefined,
    subtitle: undefined,
    alreadyDone: undefined,
    tiers: (["red", "amber", "blue"] as const).map((tone, index) => ({
      tone,
      label: ["Red · Do Today", "Amber · This Week", "Blue · Later / Agents"][index]!,
      hint: undefined,
      summarySub: undefined,
      boxes: tone === "blue" ? [...boxes.values()] : [],
    })),
  };
}
