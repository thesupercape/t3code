import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import type { SpokenLine, SpokenRoom } from "@t3tools/contracts";
import type { WaitingOnYouEntry } from "../sidebar/waitingOnYou.logic";

export type SpokenFilter = "Today" | "Waiting" | "All saved";
const day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" });

export function spokenSentence(line: SpokenLine) {
  const sentence = line.speech_words?.trim() || line.text;
  return /^(?:.*?\s+)?needs your answer[.!]?$/i.test(sentence) ? "" : sentence;
}

export function spokenCards(
  room: SpokenRoom,
  threads: readonly EnvironmentThreadShell[],
  projects: readonly EnvironmentProject[],
  waiting: readonly WaitingOnYouEntry[],
  filter: SpokenFilter,
) {
  const byPath = new Map(
    threads.map((t) => [`/${encodeURIComponent(t.environmentId)}/${encodeURIComponent(t.id)}`, t]),
  );
  const byId = new Map(threads.map((t) => [String(t.id), t]));
  const sections = new Map(
    projects.flatMap((p) =>
      (p.sections ?? []).map(
        (s) => [JSON.stringify([p.environmentId, p.id, s.id]), s.name] as const,
      ),
    ),
  );
  const waitingKeys = new Set(
    waiting.map((w) => JSON.stringify([w.thread.environmentId, w.thread.id])),
  );
  const today = day.format(room.server_at * 1000);
  const items = room.messages
    .toSorted((a, b) => b.arrived - a.arrived)
    .map((line) => {
      const url = line.chat_url && URL.canParse(line.chat_url) ? new URL(line.chat_url) : null;
      const speechId = line.speech_chat?.match(/^[^:]+:t3:(.+)$/)?.[1];
      const thread =
        url?.protocol === "t3code:" && url.host === "threads"
          ? byPath.get(url.pathname)
          : byId.get(speechId || line.thread_id || "");
      const threadKey = thread && JSON.stringify([thread.environmentId, thread.id]);
      const agent = line.speaker || line.agent;
      // oxlint-disable-next-line t3code/no-rpc-permission-bypass -- Deck's client field names the bookkeeping client.
      const { client: clientName } = line;
      const section = thread
        ? (sections.get(
            JSON.stringify([thread.environmentId, thread.projectId, thread.sectionId]),
          ) ??
          waiting.find(
            (w) => w.thread.id === thread.id && w.thread.environmentId === thread.environmentId,
          )?.sectionName ??
          "Unsorted")
        : clientName || agent || line.speech_label || "Updates";
      const href = [line.chat_web_url, line.chat_url].find(
        (value) => value && /^(https?:\/\/|t3code:\/\/threads\/)/i.test(value),
      );
      return {
        line,
        thread,
        threadKey,
        section,
        agent,
        href,
        message: url?.searchParams.get("message") || line.message_id,
        title: thread?.title || line.chat_alert?.title || line.speech_label || section,
        today: day.format(line.arrived * 1000) === today,
      };
    });
  const byLine = new Map(items.map((item) => [item.line.id, item]));
  const groups = new Map<string, typeof items>();
  const aliases = new Map(
    items
      .filter((i) => i.threadKey && i.line.speech_chat)
      .map((i) => [i.threadKey, i.line.speech_chat]),
  );
  for (const item of items) {
    const { line, threadKey } = item;
    const key =
      line.speech_chat || aliases.get(threadKey) || threadKey || line.thread_id || line.id;
    const group = groups.get(key);
    if (group) group.push(item);
    else groups.set(key, [item]);
  }
  const observed = new Set(items.map((i) => i.threadKey));
  const missing = waiting.filter(
    (w) => !observed.has(JSON.stringify([w.thread.environmentId, w.thread.id])),
  );
  const needs = [];
  const sectionsByName = new Map<
    string,
    Array<{ face: (typeof items)[number]; earlier: typeof items }>
  >();
  for (const group of groups.values()) {
    const [face, ...older] = group;
    if (!face) continue;
    const open =
      face.line.kind === "needs_action" &&
      face.line.speech_resolved_at == null &&
      (!face.threadKey || waitingKeys.has(face.threadKey));
    const card = { face, earlier: older.filter((i) => filter === "All saved" || i.today) };
    if (open) {
      needs.push(card);
      continue;
    }
    if (
      filter === "Waiting" ||
      (filter === "Today" &&
        (!face.today || (face.line.state === "superseded" && face.line.covered_by)))
    )
      continue;
    const section = face.line.id.startsWith("digest-") ? "Catch-up" : face.section;
    const cards = sectionsByName.get(section);
    if (cards) cards.push(card);
    else sectionsByName.set(section, [card]);
  }
  return { needs, sections: sectionsByName, missing, byLine, count: needs.length + missing.length };
}
export type SpokenItem = NonNullable<ReturnType<typeof spokenCards>["needs"][number]>["face"];
