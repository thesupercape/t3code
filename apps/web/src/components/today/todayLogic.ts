import { connectClientForSection, type TodayEntry } from "@t3tools/contracts";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { sortProjectSections } from "../sidebar/projectSections.logic";
import type { WaitingOnYouEntry } from "../sidebar/waitingOnYou.logic";

const zone = "America/New_York";
const dayMs = 86_400_000;
const dayKey = new Intl.DateTimeFormat("en-CA", { timeZone: zone });
export const todayDay = (now: number) => dayKey.format(now);
const weekday = new Intl.DateTimeFormat("en-US", { timeZone: zone, weekday: "short" });
const clock = new Intl.DateTimeFormat("en-US", {
  timeZone: zone,
  hour: "numeric",
  minute: "2-digit",
});
const calendar = new Intl.DateTimeFormat("en-US", {
  timeZone: zone,
  weekday: "short",
  month: "short",
  day: "numeric",
});
export const todayHeadingDate = new Intl.DateTimeFormat("en-US", {
  timeZone: zone,
  weekday: "long",
  month: "long",
  day: "numeric",
});

export function easternTime(value: string, now: number) {
  const at = Date.parse(value);
  if (!Number.isFinite(at)) return null;
  const day = dayKey.format(at);
  const today = dayKey.format(now);
  const prefix =
    day === today
      ? "Today"
      : Math.abs(at - now) < 6 * dayMs
        ? weekday.format(at)
        : calendar.format(at);
  return prefix + " " + clock.format(at);
}

export function elapsedTime(start: string, now: number) {
  const minutes = Math.floor(Math.max(0, now - Date.parse(start)) / 60_000);
  if (minutes < 1) return "Under a minute";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (minutes < 1_440) return `${hours} hr ${minutes % 60} min`;
  return `${Math.floor(hours / 24)} days ${hours % 24} hr`;
}

export function waitingRow({ thread, since, kind, sectionId }: WaitingOnYouEntry): TodayEntry {
  const request = thread.source.pendingRuntimeRequest;
  const text = request?.text?.trim();
  return {
    id: "waiting:" + thread.id,
    area: "needs",
    machine: null,
    client: null,
    projectId: thread.projectId,
    sectionId,
    title: thread.title,
    detail: text || "Open the chat to see the request.",
    status: kind === "approval" ? "Needs your approval" : "Needs your answer",
    lastAt: since,
    nextAt: null,
    nextAction: "Christine answers.",
    destination: "Request in T3",
    chat: {
      environmentId: thread.environmentId,
      threadId: thread.id,
      messageId: null,
      webOrigin: null,
    },
    url: null,
    ...(request ? { requestId: request.id } : {}),
  };
}

type Group = { id: string; label: string; clientName: string; rows: TodayEntry[] };
export const todayClientKey = (name: string) =>
  name
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

export function groupBySidebar(
  rows: readonly TodayEntry[],
  projects: readonly EnvironmentProject[],
  threads: readonly EnvironmentThreadShell[],
  now: number,
): Group[] {
  const groups = new Map<string, Group>();
  const aliases = new Map<string, string | null>();
  const sections = new Map<string, string | null>();
  const remember = (map: Map<string, string | null>, key: string, group: string) => {
    if (key) map.set(key, map.has(key) && map.get(key) !== group ? null : group);
  };
  for (const project of projects) {
    if (project.archivedAt != null) continue;
    const threadRows = threads.filter(
      (thread) => thread.environmentId === project.environmentId && thread.projectId === project.id,
    );
    const ordered = sortProjectSections(
      project.sections ?? [],
      threadRows,
      project.sectionSortOrder,
      now,
    );
    for (const section of ordered) {
      const id = `${project.environmentId}:${project.id}:${section.id}`;
      const match = connectClientForSection(ordered, section.id);
      groups.set(id, {
        id,
        label: section.name,
        clientName: match?.clientName ?? match?.name ?? section.name,
        rows: [],
      });
      remember(sections, `${project.id}:${section.id}`, id);
      for (const name of [match?.clientName, match?.name, section.name]) {
        if (name) remember(aliases, todayClientKey(name), id);
      }
    }
  }
  for (const row of rows) {
    // oxlint-disable-next-line t3code/no-rpc-permission-bypass -- This field is the bookkeeping client name.
    const { client: rawClient } = row;
    const rowClient = rawClient?.trim();
    const exact = `${row.chat?.environmentId}:${row.projectId}:${row.sectionId}`;
    const groupId = groups.has(exact)
      ? exact
      : (sections.get(`${row.projectId}:${row.sectionId}`) ??
        (rowClient ? aliases.get(todayClientKey(rowClient)) : null));
    const client = rowClient || (row.chat || row.projectId ? "Unsorted" : "General work");
    const id = groupId ?? `other:${todayClientKey(client)}`;
    const group = groups.get(id) ?? { id, label: client, clientName: client, rows: [] };
    group.rows.push(row);
    groups.set(id, group);
  }
  return [...groups.values()].filter((group) => group.rows.length > 0);
}

export function needsYou(groups: readonly Group[]) {
  const chats: { row: TodayEntry; clientName: string }[] = [];
  const clients = new Map<string, { id: string; name: string; cards: TodayEntry[] }>();
  let answers = 0;
  for (const group of groups) {
    for (const row of group.rows) {
      if (!row.review) {
        chats.push({ row, clientName: group.label });
        continue;
      }
      // oxlint-disable-next-line t3code/no-rpc-permission-bypass -- This field is the bookkeeping client name.
      const { client } = row;
      const id = todayClientKey(client?.trim() || group.label);
      const review = clients.get(id) ?? { id, name: group.label, cards: [] };
      review.cards.push(row);
      clients.set(id, review);
      answers += 1;
    }
  }
  return { chats, reviews: [...clients.values()], answers };
}

function counted(count: number, singular: string) {
  return `${count.toLocaleString("en-US")} ${singular}${count === 1 ? "" : "s"}`;
}

export function reviewCount(answers: number) {
  return counted(answers, "review answer");
}

export function needsCount({ chats, answers, reviews }: ReturnType<typeof needsYou>) {
  const summary = [];
  if (chats.length) summary.push(counted(chats.length, "chat"));
  if (answers) summary.push(`${reviewCount(answers)} in ${counted(reviews.length, "client")}`);
  return summary.join(", ") || "Nothing waiting";
}

const timelineLabels = [
  "Stuck",
  "Running now",
  "Next today",
  "Later this week",
  "Later dates",
  "Other work",
] as const;
type TimelineLabel = (typeof timelineLabels)[number];

export function workingTimeline(groups: readonly Group[], now: number) {
  const buckets = new Map(
    timelineLabels.map((label) => [label, [] as { row: TodayEntry; clientName: string }[]]),
  );
  const today = dayKey.format(now);
  // Compare Eastern calendar days, so the cutoff stays put through a clock change.
  const weekEnd = new Date(Date.parse(today) + 7 * dayMs).toISOString().slice(0, 10);
  for (const group of groups) {
    for (const row of group.rows) {
      const at = row.nextAt ? Date.parse(row.nextAt) : NaN;
      let label: TimelineLabel = "Other work";
      if (row.status === "Stuck") {
        label = "Stuck";
      } else if (
        row.status === "Waiting to start" ||
        (row.status === "Running" && (row.chat || row.lastAt))
      ) {
        label = "Running now";
      } else if (Number.isFinite(at)) {
        const due = dayKey.format(at);
        if (due === today) label = "Next today";
        else if (due > today) label = due <= weekEnd ? "Later this week" : "Later dates";
      }
      buckets.get(label)!.push({ row, clientName: group.label });
    }
  }
  return [...buckets].flatMap(([label, items]) => {
    if (items.length === 0) return [];
    const sortKey = label === "Stuck" || label === "Running now" ? "lastAt" : "nextAt";
    items.sort((a, b) => compareTimes(a.row[sortKey], b.row[sortKey]));
    return [{ label, items }];
  });
}

function compareTimes(a: string | null, b: string | null) {
  const first = a ? Date.parse(a) : NaN;
  const second = b ? Date.parse(b) : NaN;
  if (Number.isFinite(first) && Number.isFinite(second)) return first - second;
  return Number(Number.isFinite(second)) - Number(Number.isFinite(first));
}

export function chatHref(
  chat: NonNullable<TodayEntry["chat"]>,
  desktop: boolean,
  connected: boolean,
) {
  const thread = encodeURIComponent(chat.threadId);
  const query = chat.messageId ? `?message=${encodeURIComponent(chat.messageId)}` : "";
  if (desktop && connected && chat.messageId) return `t3code://thread/${thread}${query}`;
  return `${connected ? "" : (chat.webOrigin ?? "")}/${encodeURIComponent(chat.environmentId)}/${thread}${query}`;
}
