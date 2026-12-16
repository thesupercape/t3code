import {
  connectClientForSection,
  type ConnectClientDirectory,
  type ProjectSection,
} from "@t3tools/contracts";
import type { ChatMessage } from "../../types";
import { parseOrlaDecisionDeck } from "./orlaDecisions.logic";

type Client = { key: string; name: string };
type Message = Pick<ChatMessage, "role" | "text" | "createdAt" | "runId">;
export type ClientGroup<T> = Client & { messages: T[]; latest: number; status: string };

function words(value: string) {
  return value
    .normalize("NFKC")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function shortCode(code: string) {
  return code.replace(/^(?:HTA?|HTC|HST|BEC?|RSQ)\s+/i, "").toUpperCase();
}

function companyName(name: string) {
  return name.replace(/,?\s+(?:LLC|Inc\.?|Ltd\.?|Corp\.?)$/i, "").trim();
}

// Prefer the saved company name over a conflicting short code. Several section codes
// predate Connect, and a section may contain more than one independent company.
export function clientMatcher(
  directory: ConnectClientDirectory,
  sections: readonly ProjectSection[],
) {
  const byAlias = new Map<string, Client>();
  const exact = new Set(["pr", "oil", "stem", "it", "be", "am"]);
  const keyOf = (value: string) => words(value).toLowerCase();
  const add = (client: Client, names: readonly (string | undefined)[]) => {
    for (const name of names) {
      if (!name) continue;
      const key = keyOf(name);
      if (key.length >= 2 && !byAlias.has(key)) byAlias.set(key, client);
    }
  };
  for (const { code, name, aliases } of directory) {
    const short = shortCode(code);
    const client = { key: short || keyOf(name), name: companyName(name) };
    add(client, [name, client.name, code, short, ...(aliases ?? [])]);
  }
  for (const section of sections) {
    const match = connectClientForSection(sections, section.id);
    if (match?.multipleClients) continue;
    const label = section.name.trim();
    if (section.parentSectionId && match?.label !== label) continue;
    const fallback = /^(?:HTA?|HTC|HST|BEC?|RSQ)\s+([A-Z][A-Z0-9&]{1,7})\s+(.+)$/.exec(label);
    if (!match && !fallback) continue;
    const code = shortCode(match?.code ?? fallback?.[1] ?? "");
    const name = match?.clientName || match?.name || fallback?.[2] || label;
    const client = byAlias.get(keyOf(name)) ??
      byAlias.get(keyOf(companyName(name))) ??
      byAlias.get(keyOf(match?.name ?? "")) ??
      byAlias.get(keyOf(code)) ?? { key: code || keyOf(name), name: companyName(name) };
    add(client, [label, name, companyName(name), match?.name, match?.code, code]);
  }

  const aliases = [...byAlias.keys()].sort((a, b) => b.length - a.length);
  const pattern = new RegExp(
    "(?<![\\p{L}\\p{N}])(?:" + aliases.join("|") + ")(?![\\p{L}\\p{N}])",
    "giu",
  );
  const memo = new WeakMap<
    Message,
    { clients: Client[]; lines: Map<string, string>; summary: string }
  >();
  return (message: Message) => {
    const cached = memo.get(message);
    if (cached) return cached;
    const found = new Set<Client>();
    const lines = new Map<string, string>();
    let summary = "";
    const text = message.text
      .replace(/\x60{3}orla-triage(?:-board)?\s+[\s\S]*?(?:\x60{3}|$)/gi, "\n")
      .replace(/\x60{3}orla-decisions?\s*([\s\S]*?)\x60{3}/gi, (_, code: string) => {
        const deck = parseOrlaDecisionDeck(code);
        if (!deck) return code;
        return [
          deck.title,
          ...deck.sections.flatMap((section) => [
            section.title + " · " + section.whatIsHappening,
            ...section.facts.map((fact) => fact.value),
            ...section.questions.map((question) => question.question),
          ]),
        ].join("\n");
      });
    for (const raw of text.split(/\r?\n/)) {
      const line = raw
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .replace(/(?:https?|t3-thread):\/\/\S+/g, "")
        .replace(/^[\s#>*•-]+|[*_\x60]+/g, "")
        .replace(/^\s*\{?\s*"\w+"\s*:\s*"([^"]*)".*$/, "$1")
        .trim();
      if (!line || /^[\s{}[\],]+$/.test(line) || line.startsWith("orla-decisions")) continue;
      if (!summary) summary = line;
      if (!aliases.length) continue;
      for (const [hit] of words(line).matchAll(pattern)) {
        const key = hit.toLowerCase();
        if (exact.has(key) && hit !== hit.toUpperCase()) continue;
        // HT identifies the firm on T3 section labels, not a second client.
        if (key === "ht" || key === "internal" || key === "blue") continue;
        const client = byAlias.get(key);
        if (!client) continue;
        found.add(client);
        if (!lines.has(client.key)) lines.set(client.key, line);
      }
    }
    const result = { clients: [...found], lines, summary };
    memo.set(message, result);
    return result;
  };
}

export function groupClientMessages<T extends Message>(
  messages: readonly T[],
  match: ReturnType<typeof clientMatcher>,
) {
  const groups = new Map<string, ClientGroup<T>>();
  const prompts = new Map<string, Client[]>();
  const general = { key: "", name: "General" };
  for (const message of messages) {
    const { clients, lines, summary } = match(message);
    if (message.role === "user" && message.runId) prompts.set(message.runId, clients);
    const reply = message.role === "assistant";
    const targets =
      clients.length || !reply || !message.runId ? clients : (prompts.get(message.runId) ?? []);
    for (const client of targets.length ? targets : [general]) {
      let group = groups.get(client.key);
      if (!group) {
        group = { ...client, messages: [], latest: 0, status: "" };
        groups.set(client.key, group);
      }
      group.messages.push(message);
      group.latest = Date.parse(message.createdAt);
      if (reply && summary) group.status = (lines.get(client.key) ?? summary).slice(0, 240);
    }
  }
  return [...groups.values()].sort((a, b) => b.latest - a.latest);
}
