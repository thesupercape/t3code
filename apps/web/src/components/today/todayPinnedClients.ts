import type { TodayClient, TodayEntry, TodayPreferences } from "@t3tools/contracts";
import { todayClientKey } from "./todayLogic";

const reviewNameKey = (name: string) =>
  todayClientKey(name).replace(/(?: (?:llc|inc|pllc|ltd|corp|corporation|llp))+$/, "");

const twoDays = 2 * 86_400_000;

export function myClients(
  clients: readonly TodayClient[],
  preferences: TodayPreferences | undefined,
  rows: readonly TodayEntry[],
  now: number,
) {
  const catalog = new Map(clients.map((client) => [client.key, client]));
  const sections = new Map<string, string>();
  const aliases = new Map<string, string | null>();
  for (const client of clients) {
    for (const section of client.sections) {
      sections.set(
        JSON.stringify([section.environmentId, section.projectId, section.sectionId]),
        client.key,
      );
    }
    for (const name of client.aliases) {
      const alias = reviewNameKey(name);
      if (alias)
        aliases.set(
          alias,
          !aliases.has(alias) || aliases.get(alias) === client.key ? client.key : null,
        );
    }
  }
  const questions = new Map<string, TodayEntry[]>();
  const chats = new Map<string, Set<string>>();
  for (const row of rows) {
    if (row.area !== "needs") continue;
    // oxlint-disable-next-line t3code/no-rpc-permission-bypass -- This field is the bookkeeping client name.
    const { client: name } = row;
    if (row.review && name) {
      const key = aliases.get(reviewNameKey(name));
      if (!key) continue;
      const cards = questions.get(key) ?? [];
      cards.push(row);
      questions.set(key, cards);
    } else if (row.chat) {
      const key = sections.get(
        JSON.stringify([row.chat.environmentId, row.projectId, row.sectionId]),
      );
      if (!key) continue;
      const waiting = chats.get(key) ?? new Set();
      waiting.add(JSON.stringify([row.chat.environmentId, row.chat.threadId]));
      chats.set(key, waiting);
    }
  }
  const pins = (preferences?.pins ?? [])
    .map((pin) => {
      const client = catalog.get(pin.key);
      return {
        ...pin,
        name: client?.name ?? pin.name,
        lastAt: client?.lastAt ?? null,
        chat: client?.chat ?? null,
        waiting: chats.get(pin.key)?.size ?? 0,
        questions: questions.get(pin.key) ?? [],
      };
    })
    .sort((a, b) => Number(b.color === "orange") - Number(a.color === "orange"));
  const pinned = new Set(pins.map((pin) => pin.key));
  const available = clients.filter(({ key }) => !pinned.has(key));
  const recent = available
    .filter(({ lastAt }) => {
      const timestamp = Date.parse(lastAt ?? "");
      return timestamp <= now && timestamp >= now - twoDays;
    })
    .sort((a, b) => Date.parse(b.lastAt!) - Date.parse(a.lastAt!));
  const recentKeys = new Set(recent.map(({ key }) => key));
  const others = available
    .filter(({ key }) => !recentKeys.has(key))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { pins, recent, others };
}
