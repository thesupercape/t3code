// oxlint-disable effecttsgo/node-builtin-import -- Hashes stable item IDs. Reads T3 and FrontDesk read-only; writes only Connect items through orla_loops.
import * as NodeCrypto from "node:crypto";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import {
  ORLA_THREAD_ID,
  OTIS_THREAD_ID,
  connectClientForSection,
  type ConnectClientDirectory,
  type ProjectSection,
} from "@t3tools/contracts";
import { OTIS_WORK_SECTION_ID, isAgentInternalThread } from "../mcp/threadSectionGuards.ts";
import { execute } from "./TodayT3.ts";

// Every chat that starts work for Christine gets a Connect item that points at the chat and names
// its client. This only writes Connect items. It never changes a chat, its section, its order,
// its settle state or the selection, so her sidebar cannot move because of it.

export const CHAT_WORK_KIND = "chat_work";
const OPEN = new Set(["watching", "ready_for_signoff"]);
const UNASSIGNED_CLIENT = "Unassigned";
const HELPER_OWNERS = new Set([
  "Orla",
  "orla-main",
  "Millie",
  "Tricia",
  "Wanda",
  "Micky",
  "Christine",
]);
const FIRM_PREFIX = /^(?:HTA?|HTC|HST|BEC?|RSQ)\s+/i;
// The firms themselves. In a chat's first message these name the firm, not a client.
const FIRM_CODES = new Set(["HT", "HTA", "RSQ", "BE"]);
const TRIAGE_PROMPT = /^Please help me work through this triage item\.\s*\n\s*Client:\s*(.+)$/m;
const LEGAL_SUFFIX = /,?\s+(?:LLC|L\.L\.C\.|Inc\.?|Co\.?|Corp\.?|Ltd\.?|PLLC|LLP|PC)\.?$/i;

export interface ChatLinkThread {
  readonly id: string;
  readonly projectId: string;
  readonly sectionId: string | null;
  readonly title: string;
  readonly createdBy: string | null;
  readonly creationSource: string | null;
  readonly lineage: {
    readonly parentThreadId?: string | null;
    readonly relationshipToParent?: string | null;
    readonly sideChat?: boolean;
    readonly workflowStep?: boolean;
  } | null;
  readonly delegated: boolean;
  readonly tags: readonly string[];
  readonly firstUserText: string | null;
  readonly latestUserAt: string | null;
}

export interface ChatLinkProject {
  readonly id: string;
  readonly sections: readonly ProjectSection[];
}

export interface ChatLinkLoop {
  readonly id: string;
  readonly status: string;
  readonly clientCode: string;
  readonly clientName: string;
  readonly ownerThreadId: string;
  readonly workKind: string;
  readonly title: string;
  readonly updatedAt: string;
  /** Closed by this linker, not by Christine or an agent. Only these may reopen. */
  readonly foldedReview?: boolean | undefined;
  readonly autoParked?: boolean | undefined;
}

export interface ChatLinkInput {
  /** Open chats only: not settled, archived or deleted. */
  readonly threads: readonly ChatLinkThread[];
  readonly projects: readonly ChatLinkProject[];
  /** Threads that belong to scheduled routines. */
  readonly scheduled: readonly string[];
  /** Open Connect items plus every chat-work item. */
  readonly loops: readonly ChatLinkLoop[];
  readonly directory: ConnectClientDirectory;
  /** Connect's own client records, read from its database. */
  readonly frontdeskClients?: FrontdeskClients | undefined;
  /** Snapshot time. Writes carry this time so a settle after the snapshot is never woken. */
  readonly at: string;
}

export type ChatLinkOp =
  | {
      readonly op: "create";
      readonly id: string;
      readonly threadId: string;
      readonly clientCode: string;
      readonly clientName: string;
      readonly title: string;
      readonly summary: string;
    }
  | {
      readonly op: "link";
      readonly loopId: string;
      readonly threadId: string;
      readonly expectedUpdatedAt: string;
      readonly expectedOwnerThreadId: string;
    }
  | {
      readonly op: "reopen";
      readonly loopId: string;
      readonly threadId: string;
      readonly expectedUpdatedAt: string;
      readonly title: string;
      readonly summary: string;
    }
  | {
      readonly op: "touch";
      readonly loopId: string;
      readonly threadId: string;
      readonly expectedUpdatedAt: string;
      readonly updatedAt: string;
      readonly title: string;
    }
  | {
      readonly op: "park";
      readonly loopId: string;
      readonly threadId: string;
      readonly expectedUpdatedAt: string;
      readonly reason: string;
    };

type Client = { readonly code: string; readonly name: string };

function ms(value: string | null | undefined) {
  const parsed = Date.parse(value ?? "");
  return Number.isFinite(parsed) ? parsed : 0;
}

function plainCode(code: string) {
  return code.trim().replace(FIRM_PREFIX, "").toUpperCase();
}

function words(text: string) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Chat titles carry a date prefix and sometimes an emoji. Connect titles do not. */
function chatTitle(title: string) {
  return (
    title
      .replace(/^[^\p{L}\p{N}]+/u, "")
      .replace(/^\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\s+/, "")
      .trim()
      .slice(0, 220) || "Chat work"
  );
}

function clientNames(entry: ConnectClientDirectory[number]) {
  const names = [entry.name, entry.name.replace(LEGAL_SUFFIX, ""), ...(entry.aliases ?? [])];
  return [...new Set(names.map((name) => name.trim()).filter(Boolean))];
}

function directoryMatch(directory: ConnectClientDirectory, code?: string, names: string[] = []) {
  const wanted = code ? plainCode(code) : "";
  const byCode = wanted ? directory.filter((entry) => plainCode(entry.code) === wanted) : [];
  if (byCode.length === 1) return byCode[0]!;
  const keys = new Set(names.map(words).filter((name) => name.length >= 3));
  const byName = directory.filter((entry) =>
    clientNames(entry).some((name) => keys.has(words(name))),
  );
  return byName.length === 1 ? byName[0]! : undefined;
}

function sectionClient(
  project: ChatLinkProject | undefined,
  sectionId: string | null,
  directory: ConnectClientDirectory,
): Client | null {
  if (!project || !sectionId) return null;
  const client = connectClientForSection(project.sections, sectionId);
  if (!client || client.multipleClients) return null;
  const known = directoryMatch(
    directory,
    client.code,
    [client.clientName, client.name, client.label].filter((name): name is string => !!name),
  );
  if (known) return { code: known.code, name: known.name };
  const code = client.code ? plainCode(client.code) : "";
  const name = client.clientName ?? client.name ?? client.label;
  return code || name ? { code, name: name ?? code } : null;
}

/** Connect's own client records: names, reviewed alias codes, and prospects only Connect items name. */
export interface FrontdeskClients {
  readonly clients: readonly {
    readonly id: number;
    readonly codes: readonly (string | null)[];
    readonly names: readonly (string | null)[];
  }[];
  readonly aliases: readonly { readonly code: string; readonly id: number }[];
  readonly loopClients: readonly { readonly code: string; readonly name: string }[];
}

/** One client and every code and name it goes by. */
interface Known {
  readonly code: string;
  readonly name: string;
  readonly codes: string[];
  readonly names: string[];
}

// The firm itself is not a client. Its own work files under the topic section it belongs to.
const FIRM_CLIENT_CODES = new Set(["RSQ", "INTERNAL"]);
// T3 and app-building chats are not client work and get no triage item.
const SYSTEM_CHAT = /\b(?:T3|sidebar|bookmarks?|apps?|Connect|Orla|Otis|Codex)\b/i;
const ASSISTANT_SECTION = /^right hand$/i;
// Assistant chats about these topics file under the matching topic section.
const TOPICS: readonly (readonly [RegExp, RegExp])[] = [
  [/\b(?:prospects?|referrals?)\b/i, /prospect/i],
  [/\bpayroll\b/i, /payroll/i],
];

/** Lowercase word pieces, so "Ta-Dah!", "Ta Dah" and "TADAH" compare equal when joined. */
function pieces(text: string) {
  return [...text.normalize("NFKC").matchAll(/[\p{L}\p{N}]+/gu)].map((m) => ({
    raw: m[0],
    low: m[0].toLowerCase(),
  }));
}

function squash(text: string) {
  return pieces(text)
    .map((piece) => piece.low)
    .join("");
}

function codeLike(text: string) {
  return /^[A-Z0-9][A-Z0-9 &]{0,11}$/.test(text.trim());
}

/** Connect's directory plus Connect's client records, one entry per client. */
function clientBook(directory: ConnectClientDirectory, frontdesk?: FrontdeskClients): Known[] {
  const book: Known[] = directory.map((entry) => ({
    code: entry.code,
    name: entry.name,
    codes: [entry.code, ...(entry.aliases ?? []).filter(codeLike)].filter(Boolean),
    names: clientNames(entry).filter((name) => !codeLike(name)),
  }));
  const connect = book.length;
  if (!frontdesk) return book;
  // Reviewed alias codes win over imported codes, which can collide.
  const aliasOwner = new Map(frontdesk.aliases.map((a) => [a.code.toUpperCase(), a.id]));
  const records = [
    ...frontdesk.clients.map((client) => ({
      codes: [
        ...frontdesk.aliases.filter((a) => a.id === client.id).map((a) => a.code),
        ...client.codes.filter(
          (code): code is string =>
            !!code && (aliasOwner.get(code.toUpperCase()) ?? client.id) === client.id,
        ),
      ],
      names: client.names.filter((name): name is string => !!name?.trim()),
    })),
    ...frontdesk.loopClients.map((client) => ({ codes: [client.code], names: [client.name] })),
  ];
  for (const record of records) {
    const codes = [...new Set(record.codes.map((code) => code.trim()).filter(Boolean))];
    const names = [...new Set(record.names.flatMap((name) => [name, ...name.split(/\s+dba\s+/i)]))]
      .map((name) => name.replace(LEGAL_SUFFIX, "").trim())
      .filter(Boolean);
    if (!codes.length && !names.length) continue;
    const plain = new Set(codes.map(plainCode));
    const keys = new Set(names.map(squash).filter((key) => key.length >= 5));
    const same = book
      .slice(0, connect)
      .filter(
        (entry) =>
          entry.codes.some((code) => plain.has(plainCode(code))) ||
          entry.names.some((name) => keys.has(squash(name))),
      );
    if (same.length === 1) {
      same[0]!.codes.push(...codes);
      same[0]!.names.push(...names);
    } else {
      book.push({ code: codes[0] ?? "", name: names[0] ?? codes[0]!, codes, names });
    }
  }
  return book;
}

function isFirm(entry: Known) {
  return entry.codes.some((code) => FIRM_CLIENT_CODES.has(plainCode(code)));
}

/**
 * Where each client is named in the text: names and longer codes ignoring case, spaces and
 * punctuation, short codes only as the exact capitalized word. Firm codes count only in a title.
 */
function namedClients(text: string, book: readonly Known[], title: boolean) {
  const words = pieces(text);
  const loose = new Map<string, Set<number>>();
  const exact = new Map<string, Set<number>>();
  const add = (map: Map<string, Set<number>>, key: string, index: number) =>
    map.set(key, (map.get(key) ?? new Set()).add(index));
  book.forEach((entry, index) => {
    for (const name of entry.names) {
      const key = squash(name);
      if (key.length >= 5) add(loose, key, index);
    }
    for (const code of new Set([...entry.codes, ...entry.codes.map(plainCode)])) {
      const key = squash(code);
      if (!title && (FIRM_CODES.has(plainCode(code)) || key.length < 3)) continue;
      if (key.length >= 2) add(exact, code.replace(/[^A-Za-z0-9]+/g, ""), index);
      if (title && key.length >= 4) add(loose, key, index);
    }
  });
  const found = new Map<number, number>();
  for (let start = 0; start < words.length; start += 1) {
    let joined = "";
    let raw = "";
    for (let end = start; end < Math.min(words.length, start + 6); end += 1) {
      joined += words[end]!.low;
      raw += words[end]!.raw;
      const hits = [
        ...(end > start ? (loose.get(joined) ?? []) : []),
        ...(exact.get(raw) ?? []),
        ...(end === start && joined.length >= 5 ? (loose.get(joined) ?? []) : []),
      ];
      // A name that fits two clients names neither.
      if (new Set(hits).size === 1 && !found.has(hits[0]!)) found.set(hits[0]!, start);
    }
  }
  return [...found.entries()].sort((a, b) => a[1] - b[1]);
}

/** The client a chat names: the first one in its title, else the only one in its first message. */
function mentionedClient(
  title: string,
  body: string,
  directory: ConnectClientDirectory,
  book: readonly Known[],
): Client | null {
  const prompt = TRIAGE_PROMPT.exec(body);
  if (prompt) {
    const named = directoryMatch(directory, undefined, [prompt[1]!.trim()]);
    if (named) return { code: named.code, name: named.name };
  }
  const clients = (found: [number, number][]) => found.filter(([index]) => !isFirm(book[index]!));
  const client = (index: number) => ({ code: book[index]!.code, name: book[index]!.name });
  const inTitle = clients(namedClients(title, book, true));
  if (inTitle.length) {
    const first = inTitle.filter(([, at]) => at === inTitle[0]![1]);
    return first.length === 1 ? client(first[0]![0]) : null;
  }
  const inBody = clients(namedClients(body, book, false));
  return inBody.length === 1 ? client(inBody[0]![0]) : null;
}

/**
 * No client named: the chat's own section is its link. Assistant chats about a topic that has its
 * own section, like prospects or payroll, file there. Triage boxes items by section name.
 */
function topicFor(chat: ChatLinkThread, project: ChatLinkProject | undefined): Client | null {
  const section = project?.sections.find((s) => s.id === chat.sectionId);
  let target = section;
  if (project && (!section || ASSISTANT_SECTION.test(section.name))) {
    const title = chatTitle(chat.title);
    for (const [about, named] of TOPICS) {
      const matches = project.sections.filter((s) => named.test(s.name));
      if (about.test(title) && matches.length === 1) {
        target = matches[0];
        break;
      }
    }
  }
  return target ? { code: "", name: target.name } : null;
}

/** Item identity: the client code, or the topic section an uncoded chat files under. */
function linkKey(client: Client | null) {
  return client?.code || (client ? "@" + client.name : "");
}

export function chatWorkId(threadId: string, clientCode: string) {
  const digest = NodeCrypto.createHash("sha256")
    .update(threadId + "\u0000" + (clientCode.startsWith("@") ? clientCode : plainCode(clientCode)))
    .digest("hex");
  return "chatwork-" + digest.slice(0, 24);
}

/** A chat that starts work: her own chats and the chats Orla launches, never helpers or Otis jobs. */
function isWorkChat(
  thread: ChatLinkThread,
  projects: ReadonlyMap<string, ChatLinkProject>,
  scheduled: ReadonlySet<string>,
) {
  if (thread.id === ORLA_THREAD_ID || thread.id === OTIS_THREAD_ID) return false;
  if (scheduled.has(thread.id) || !thread.firstUserText) return false;
  if (/\[private\]/i.test(thread.title) || thread.tags.includes("otis-infrastructure"))
    return false;
  const project = projects.get(thread.projectId);
  if (!project || !project.sections.some((s) => connectClientForSection(project.sections, s.id)))
    return false;
  const section = project.sections.find((s) => s.id === thread.sectionId);
  if (thread.sectionId === OTIS_WORK_SECTION_ID || section?.name === "Otis work") return false;
  const parent = thread.lineage?.parentThreadId ?? null;
  // Helpers and side chats belong to the chat that started them.
  if (parent && parent !== ORLA_THREAD_ID) return false;
  const guard = {
    id: thread.id,
    title: thread.title,
    sectionId: thread.sectionId,
    createdBy: thread.createdBy ?? undefined,
    creationSource: thread.creationSource ?? undefined,
    tags: thread.tags,
    delegatedFrom: thread.delegated ? true : undefined,
    lineage: {
      relationshipToParent: thread.lineage?.relationshipToParent ?? null,
      sideChat: thread.lineage?.sideChat === true,
      workflowStep: thread.lineage?.workflowStep === true,
    },
  };
  return !isAgentInternalThread(guard);
}

function summaryFor(thread: ChatLinkThread, sectionName: string | null, client: Client | null) {
  const filed =
    client && !client.code && client.name !== sectionName ? " · filed under " + client.name : "";
  return [
    "Active chat: " + chatTitle(thread.title) + ".",
    "Chat: " + (sectionName ?? "Unsorted") + (client ? filed : " · client not clear yet"),
    "What's next: the chat is working on this. Open it to follow along.",
    "This item follows the chat and closes on its own when the chat is settled.",
  ].join("\n");
}

function loopKey(title: string) {
  const key = words(chatTitle(title));
  return key.length >= 10 && key.includes(" ") ? key : "";
}

export function planChatTriageLinks(input: ChatLinkInput): ChatLinkOp[] {
  const projects = new Map(input.projects.map((project) => [project.id, project]));
  const scheduled = new Set(input.scheduled);
  const openThreads = new Map(input.threads.map((thread) => [thread.id, thread]));
  const chats = input.threads.filter((thread) => isWorkChat(thread, projects, scheduled));
  const chatIds = new Set(chats.map((chat) => chat.id));
  const items = input.loops.filter(
    (loop) =>
      loop.workKind !== CHAT_WORK_KIND &&
      !loop.workKind.endsWith("_queue") &&
      OPEN.has(loop.status),
  );
  const chatWork = input.loops.filter((loop) => loop.workKind === CHAT_WORK_KIND);
  const ops: ChatLinkOp[] = [];

  const book = clientBook(input.directory, input.frontdeskClients);
  const clientOf = new Map<string, Client | null>();
  for (const chat of chats) {
    const project = projects.get(chat.projectId);
    clientOf.set(
      chat.id,
      sectionClient(project, chat.sectionId, input.directory) ??
        mentionedClient(chatTitle(chat.title), chat.firstUserText ?? "", input.directory, book) ??
        topicFor(chat, project),
    );
  }
  const sameClient = (loop: ChatLinkLoop, client: Client | null | undefined) =>
    !!client &&
    ((!!loop.clientCode && plainCode(loop.clientCode) === plainCode(client.code)) ||
      (!!loop.clientName && words(loop.clientName) === words(client.name)));
  // An item without a live chat may take one. Helper names are not chats.
  const free = (loop: ChatLinkLoop) =>
    !loop.ownerThreadId ||
    HELPER_OWNERS.has(loop.ownerThreadId) ||
    !openThreads.has(loop.ownerThreadId);

  const linked = new Set(items.map((loop) => loop.ownerThreadId).filter((id) => chatIds.has(id)));
  // An open chat can outlive its completed request. Don't create another card for
  // the same work on the next tick. A new user request makes the chat eligible again.
  for (const loop of input.loops) {
    const chat = openThreads.get(loop.ownerThreadId);
    if (loop.foldedReview && chat && ms(chat.latestUserAt) <= ms(loop.updatedAt)) {
      linked.add(chat.id);
    }
  }
  const taken = new Set<string>();

  // A chat started from a triage item names that item in its first message.
  for (const chat of chats) {
    if (linked.has(chat.id)) continue;
    const text = chat.firstUserText ?? "";
    if (!TRIAGE_PROMPT.test(text)) continue;
    const client = clientOf.get(chat.id);
    const lines = text
      .split("\n")
      .filter((line) => line.startsWith("- "))
      .map((line) => words(line.slice(2)));
    const matches = items.filter((loop) => {
      const key = words(loop.title);
      return (
        free(loop) &&
        !taken.has(loop.id) &&
        sameClient(loop, client) &&
        key.length >= 10 &&
        lines.some((line) => line.includes(key))
      );
    });
    if (matches.length !== 1) continue;
    const loop = matches[0]!;
    ops.push({
      op: "link",
      loopId: loop.id,
      threadId: chat.id,
      expectedUpdatedAt: loop.updatedAt,
      expectedOwnerThreadId: loop.ownerThreadId,
    });
    taken.add(loop.id);
    linked.add(chat.id);
  }

  // An item and a chat with the same plain title and client belong together when both are unique.
  const byTitle = new Map<string, ChatLinkThread[]>();
  for (const chat of chats) {
    if (linked.has(chat.id)) continue;
    const key = loopKey(chat.title);
    if (!key) continue;
    byTitle.set(key, [...(byTitle.get(key) ?? []), chat]);
  }
  const loopsByTitle = new Map<string, ChatLinkLoop[]>();
  for (const loop of items) {
    if (!free(loop) || taken.has(loop.id)) continue;
    const key = loopKey(loop.title);
    if (key) loopsByTitle.set(key, [...(loopsByTitle.get(key) ?? []), loop]);
  }
  for (const [key, candidates] of byTitle) {
    const loops = loopsByTitle.get(key) ?? [];
    if (candidates.length !== 1 || loops.length !== 1) continue;
    const [chat] = candidates as [ChatLinkThread];
    const [loop] = loops as [ChatLinkLoop];
    if (!sameClient(loop, clientOf.get(chat.id))) continue;
    ops.push({
      op: "link",
      loopId: loop.id,
      threadId: chat.id,
      expectedUpdatedAt: loop.updatedAt,
      expectedOwnerThreadId: loop.ownerThreadId,
    });
    taken.add(loop.id);
    linked.add(chat.id);
  }

  // Every other working chat gets its own item under its client, or under Unassigned.
  const handled = new Set<string>();
  for (const chat of chats) {
    const client = clientOf.get(chat.id) ?? null;
    const project = projects.get(chat.projectId);
    const sectionName = project?.sections.find((s) => s.id === chat.sectionId)?.name ?? null;
    const id = chatWorkId(chat.id, linkKey(client));
    // T3 and app-building chats stay out of client triage.
    const appWork = !client?.code && SYSTEM_CHAT.test(chatTitle(chat.title));
    const mine = chatWork.filter((loop) => loop.ownerThreadId === chat.id);
    for (const loop of mine) {
      handled.add(loop.id);
      if (!OPEN.has(loop.status)) continue;
      if (linked.has(chat.id) || appWork) {
        ops.push({
          op: "park",
          loopId: loop.id,
          threadId: chat.id,
          expectedUpdatedAt: loop.updatedAt,
          reason: appWork
            ? "T3 and app work stays out of triage."
            : "Linked to its own Connect item.",
        });
      } else if (loop.id !== id) {
        ops.push({
          op: "park",
          loopId: loop.id,
          threadId: chat.id,
          expectedUpdatedAt: loop.updatedAt,
          reason: "The chat now files under a different client or section.",
        });
      }
    }
    if (linked.has(chat.id) || appWork) continue;
    const current = mine.find((loop) => loop.id === id);
    const title = chatTitle(chat.title);
    if (!current) {
      ops.push({
        op: "create",
        id,
        threadId: chat.id,
        clientCode: client?.code ?? "",
        clientName: client?.name ?? UNASSIGNED_CLIENT,
        title,
        summary: summaryFor(chat, sectionName, client),
      });
    } else if (!OPEN.has(current.status)) {
      // Christine or an agent closed it on purpose. Leave it closed.
      if (current.status !== "parked" || !current.autoParked) continue;
      ops.push({
        op: "reopen",
        loopId: current.id,
        threadId: chat.id,
        expectedUpdatedAt: current.updatedAt,
        title,
        summary: summaryFor(chat, sectionName, client),
      });
    } else if (ms(chat.latestUserAt) > ms(current.updatedAt) || current.title !== title) {
      // Keep the item's time at the chat's newest message so a reply in this chat is not read as an
      // answer to some other item, and never later than the snapshot.
      const touchedAt =
        ms(chat.latestUserAt) > ms(current.updatedAt) && ms(chat.latestUserAt) <= ms(input.at)
          ? (chat.latestUserAt as string)
          : current.updatedAt;
      ops.push({
        op: "touch",
        loopId: current.id,
        threadId: chat.id,
        expectedUpdatedAt: current.updatedAt,
        updatedAt: touchedAt,
        title,
      });
    }
  }

  // Settled, archived or deleted chats leave Agents handling.
  for (const loop of chatWork) {
    if (handled.has(loop.id) || !OPEN.has(loop.status)) continue;
    const open = openThreads.get(loop.ownerThreadId);
    ops.push({
      op: "park",
      loopId: loop.id,
      threadId: loop.ownerThreadId,
      expectedUpdatedAt: loop.updatedAt,
      reason: open
        ? "The chat no longer counts as client work."
        : "The chat was settled or closed.",
    });
  }
  return ops;
}

const threadQuery = String.raw`
SELECT json_object(
  'projects', json((SELECT json_group_array(json_object('id', p.project_id,
      'sections', json(coalesce(p.sections_json, '[]'))))
    FROM projection_projects p WHERE p.deleted_at IS NULL AND p.archived_at IS NULL)),
  'scheduled', json((SELECT json_group_array(s.thread_id) FROM scheduled_tasks s
    WHERE s.thread_id IS NOT NULL)),
  'threads', json((SELECT json_group_array(json_object(
      'id', t.thread_id, 'projectId', t.project_id, 'title', coalesce(t.title, ''),
      'sectionId', json_extract(t.payload_json, '$.sectionId'),
      'createdBy', json_extract(t.payload_json, '$.createdBy'),
      'creationSource', json_extract(t.payload_json, '$.creationSource'),
      'lineage', json(coalesce(json_extract(t.payload_json, '$.lineage'), 'null')),
      'delegated', json(CASE WHEN json_extract(t.payload_json, '$.delegatedFrom') IS NULL
        THEN 'false' ELSE 'true' END),
      'tags', json(coalesce(json_extract(t.payload_json, '$.tags'), '[]')),
      'firstUserText', (SELECT substr(json_extract(m.payload_json, '$.text'), 1, 4000)
        FROM orchestration_v2_projection_messages m
        WHERE m.thread_id = t.thread_id AND m.role = 'user'
        ORDER BY m.created_at, m.message_id LIMIT 1),
      'latestUserAt', (SELECT max(m.created_at) FROM orchestration_v2_projection_messages m
        WHERE m.thread_id = t.thread_id AND m.role = 'user')))
    FROM orchestration_v2_projection_threads t
    WHERE t.deleted_at IS NULL AND t.archived_at IS NULL
      AND json_extract(t.payload_json, '$.settledOverride') IS NOT 'settled'))
);`;

const clientQuery = String.raw`
SELECT json_object(
  'clients', json((SELECT coalesce(json_group_array(json_object('id', p.project_id,
      'codes', json_array(json_extract(p.body, '$.code'),
        json_extract(p.body, '$.client_info.identity.code')),
      'names', json_array(json_extract(p.body, '$.client_info.identity.name'),
        json_extract(p.body, '$.client_info.identity.legal_business_name'),
        json_extract(p.body, '$.client_info.identity.dba'),
        json_extract(p.body, '$.client_info.identity.qbo_company_name')))), '[]')
    FROM client_properties p)),
  'aliases', json((SELECT coalesce(json_group_array(json_object('code', code, 'id', client_id)), '[]')
    FROM orla_aliases WHERE coalesce(code, '') <> '')),
  'loopClients', json((SELECT coalesce(json_group_array(json_object('code', client_code,
      'name', client_name)), '[]')
    FROM (SELECT DISTINCT client_code, client_name FROM orla_loops
      WHERE coalesce(client_id, '') = '' AND coalesce(work_kind, '') <> 'chat_work'
        AND coalesce(client_code, '') NOT IN ('', 'SYS')
        AND coalesce(client_name, '') NOT IN ('', 'Unassigned'))))
);`;

const loopQuery = String.raw`
SELECT coalesce(json_group_array(json_object('id', id, 'status', status,
  'clientCode', coalesce(client_code, ''), 'clientName', coalesce(client_name, ''),
  'ownerThreadId', coalesce(owner_thread_id, ''), 'workKind', coalesce(work_kind, ''),
  'title', coalesce(title, ''), 'updatedAt', coalesce(updated_at, ''),
  'foldedReview', json(CASE WHEN decision = 'not_needed' AND instr(summary, char(10) || 'Covered by: ') > 0
    THEN 'true' ELSE 'false' END),
  'autoParked', json(CASE WHEN status = 'parked' AND coalesce(decision, '') = ''
    AND instr(coalesce(summary, ''), char(10) || 'Closed: ') > 0 THEN 'true' ELSE 'false' END))), '[]')
FROM orla_loops WHERE status IN ('watching', 'ready_for_signoff') OR work_kind = 'chat_work'
  OR (decision='not_needed' AND owner_thread_id<>'' AND instr(summary, char(10) || 'Covered by: ')>0);`;

// Mirrors the triage writer: one transaction, compare before write, orla_loops validation.
const writer = String.raw`
import json, sqlite3, sys
from pathlib import Path
root=Path.home()/'Codex_Workroom/Projects/FrontDesk'
sys.path.insert(0,str(root))
import orla_loops as loops
change=json.load(sys.stdin)
at=change['at']
OPEN=('watching','ready_for_signoff')
DONE='The chat finishes its work and Christine settles it.'
db=sqlite3.connect((root/'var/frontdesk.db').as_uri()+'?mode=rw',uri=True,timeout=10)
db.row_factory=sqlite3.Row
applied, skipped = [], []
def row_of(loop_id):
    cur=db.execute('SELECT * FROM orla_loops WHERE id=?',(loop_id,)).fetchone()
    return dict(cur) if cur else None
def save(row):
    loops.validate(row)
    loops.save_row(db,row)
def note_title(old, new, loop_id):
    if old!=new and db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='orla_title_history'").fetchone():
        db.execute('INSERT INTO orla_title_history VALUES (?,?,?,?)',(loop_id,old,new,at))
with db:
    db.execute('BEGIN IMMEDIATE')
    for op in change['ops']:
        key=op.get('id') or op.get('loopId')
        try:
            kind=op['op']
            if kind=='create':
                if row_of(op['id']) is not None:
                    skipped.append(key); continue
                row=dict(id=op['id'],client_code=op['clientCode'],client_name=op['clientName'],
                    title=op['title'],status='watching',priority='normal',due_at='',
                    owner_thread_id=op['threadId'],summary=op['summary'],proof_text='',proof_uri='',
                    decision_prompt='',snooze_until='',created_at=at,updated_at=at,owner='Orla',
                    client_id=loops.project_id(db,op['clientCode']) if op['clientCode'] else None,
                    work_kind='chat_work',done_looks_like=DONE,done_source='known',
                    needs_clarification=0,decision='',confirmed_at='',due_source='',workroom_task='')
                if 'action_owner' in getattr(loops,'COLUMNS',()):
                    row['action_owner']=''
                save(row)
            else:
                row=row_of(op['loopId'])
                if row is None or row['updated_at']!=op['expectedUpdatedAt'] or row['owner_thread_id']!=(op.get('expectedOwnerThreadId',op['threadId'])):
                    skipped.append(key); continue
                if kind=='link':
                    if row['status'] not in OPEN:
                        skipped.append(key); continue
                    later=loops.instant(at)>=loops.instant(row['updated_at'])
                    row.update(owner_thread_id=op['threadId'],updated_at=at if later else row['updated_at'])
                elif row['work_kind']!='chat_work':
                    skipped.append(key); continue
                elif kind=='touch':
                    if row['status'] not in OPEN:
                        skipped.append(key); continue
                    note_title(row['title'],op['title'],row['id'])
                    row.update(title=op['title'],updated_at=op['updatedAt'])
                elif kind=='reopen':
                    if row['status']!='parked' or row['decision'] or '\nClosed: ' not in row['summary']:
                        skipped.append(key); continue
                    note_title(row['title'],op['title'],row['id'])
                    row.update(status='watching',title=op['title'],summary=op['summary'],snooze_until='',updated_at=at)
                elif kind=='park':
                    if row['status'] not in OPEN:
                        skipped.append(key); continue
                    row.update(status='parked',snooze_until='',updated_at=at,
                        summary=(row['summary'].split('\nClosed:')[0]+'\nClosed: '+op['reason'])[:15000])
                else:
                    skipped.append(key); continue
                save(row)
            applied.append(key)
        except (ValueError, KeyError, sqlite3.IntegrityError):
            skipped.append(key)
print(json.dumps(dict(applied=applied,skipped=skipped)))
`;

type Run = typeof execute;

export interface ChatLinkPaths {
  readonly t3Db: string;
  readonly frontdeskDb: string;
}

export function defaultFrontdeskDb() {
  return NodePath.join(NodeOS.homedir(), "Codex_Workroom/Projects/FrontDesk/var/frontdesk.db");
}

let directoryCache: { at: number; clients: ConnectClientDirectory } | null = null;

async function readChatLinkInput(
  paths: ChatLinkPaths,
  directory: () => Promise<ConnectClientDirectory>,
  now: number,
  run: Run = execute,
): Promise<ChatLinkInput> {
  // Take the snapshot time before reading, so every write is stamped no later than what was read.
  // oxlint-disable-next-line effecttsgo/global-date -- Formats the snapshot time the FrontDesk writer stores.
  const at = new Date(now).toISOString().replace("Z", "+00:00");
  const t3 = JSON.parse(
    await run("/usr/bin/sqlite3", ["-readonly", paths.t3Db], threadQuery, 20_000),
  ) as Pick<ChatLinkInput, "projects" | "scheduled" | "threads">;
  const loops = JSON.parse(
    await run("/usr/bin/sqlite3", ["-readonly", paths.frontdeskDb], loopQuery, 20_000),
  ) as ChatLinkLoop[];
  // Older or partial FrontDesk databases may lack the client tables. Matching then uses Connect only.
  const frontdeskClients = await run(
    "/usr/bin/sqlite3",
    ["-readonly", paths.frontdeskDb],
    clientQuery,
    20_000,
  )
    .then((output) => JSON.parse(output) as FrontdeskClients)
    .catch(() => undefined);
  if (!directoryCache || now - directoryCache.at > 10 * 60_000) {
    const clients = await directory().catch(() => [] as ConnectClientDirectory);
    if (clients.length || !directoryCache) directoryCache = { at: now, clients };
  }
  return {
    at,
    projects: t3.projects ?? [],
    scheduled: (t3.scheduled ?? []).filter(Boolean),
    threads: t3.threads ?? [],
    loops,
    directory: directoryCache.clients,
    frontdeskClients,
  };
}

export async function writeChatLinks(
  ops: readonly ChatLinkOp[],
  at: string,
  run: Run = execute,
): Promise<{ applied: string[]; skipped: string[] }> {
  if (!ops.length) return { applied: [], skipped: [] };
  const output = await run(
    "/usr/bin/python3",
    ["-I", "-B", "-c", writer],
    JSON.stringify({ at, ops }),
    30_000,
  );
  return JSON.parse(output) as { applied: string[]; skipped: string[] };
}

export async function linkChatsToTriage(
  paths: ChatLinkPaths,
  directory: () => Promise<ConnectClientDirectory>,
  now: number,
  run: Run = execute,
) {
  const input = await readChatLinkInput(paths, directory, now, run);
  const ops = planChatTriageLinks(input);
  return { ops, result: await writeChatLinks(ops, input.at, run) };
}
