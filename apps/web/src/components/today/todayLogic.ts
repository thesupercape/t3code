import { connectClientForSection, type TodayEntry } from "@t3tools/contracts";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { sortProjectSections } from "../sidebar/projectSections.logic";
import type { WaitingOnYouEntry } from "../sidebar/waitingOnYou.logic";

const zone = "America/New_York";
const dayKey = new Intl.DateTimeFormat("en-CA", { timeZone: zone });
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
  if (!Number.isFinite(at)) return "Time unavailable";
  const day = dayKey.format(at);
  const today = dayKey.format(now);
  const prefix =
    day === today
      ? "Today"
      : Math.abs(at - now) < 6 * 86_400_000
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
    detail: text ?? "Open the chat to see the question.",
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
  };
}

type Group = { id: string; label: string; clientName: string; rows: TodayEntry[] };
const identity = (name: string) =>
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
        if (name) remember(aliases, identity(name), id);
      }
    }
  }
  for (const row of rows) {
    // oxlint-disable-next-line t3code/no-rpc-permission-bypass -- This field is the bookkeeping client name.
    const { client: rowClient } = row;
    const exact = `${row.chat?.environmentId}:${row.projectId}:${row.sectionId}`;
    const groupId = groups.has(exact)
      ? exact
      : (sections.get(`${row.projectId}:${row.sectionId}`) ??
        (rowClient ? aliases.get(identity(rowClient)) : null));
    const client = rowClient ?? (row.chat || row.projectId ? "Unsorted" : "General work");
    const id = groupId ?? `other:${identity(client)}`;
    const group = groups.get(id) ?? { id, label: client, clientName: client, rows: [] };
    group.rows.push(row);
    groups.set(id, group);
  }
  return [...groups.values()].filter((group) => group.rows.length > 0);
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
