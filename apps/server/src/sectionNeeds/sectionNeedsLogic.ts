import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2ThreadShell,
  SectionNeedsItem,
  SectionNeedsItemKind,
  SectionNeedsRefresh,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Schema from "effect/Schema";

/** The most recent chats in a section that the model reads. */
const SECTION_NEEDS_MAX_CHATS = 12;
/** Messages per chat the model reads, newest last. */
export const SECTION_NEEDS_MESSAGES_PER_CHAT = 4;
const SECTION_NEEDS_MAX_ITEMS = 12;
const MESSAGE_CHARS = 700;
const ITEM_CHARS = 220;

/** A section change refreshes a list this old; a finished turn refreshes one this old. */
export const SECTION_NEEDS_AUTO_STALE_MS = 10 * 60_000;
export const SECTION_NEEDS_TURN_STALE_MS = 5 * 60_000;

export function shouldRegenerate(
  refresh: SectionNeedsRefresh,
  generatedAt: number | null,
  now: number,
): boolean {
  if (refresh === "manual" || generatedAt === null) return true;
  const age = now - generatedAt;
  return age >= (refresh === "turn" ? SECTION_NEEDS_TURN_STALE_MS : SECTION_NEEDS_AUTO_STALE_MS);
}

type ShellLike = Pick<
  OrchestrationV2ThreadShell,
  | "id"
  | "title"
  | "sectionId"
  | "archivedAt"
  | "deletedAt"
  | "updatedAt"
  | "lineage"
  | "delegatedFrom"
  | "status"
  | "pendingRuntimeRequest"
  | "followUpAt"
  | "latestRunId"
>;

type SectionLike = { readonly id: string; readonly parentSectionId?: string | null | undefined };

/** A client section and the sections filed under it, so a client's sub-folders count as that client. */
function sectionWithChildren(
  sectionId: string,
  sections: ReadonlyArray<SectionLike>,
): ReadonlySet<string> {
  const included = new Set([sectionId]);
  for (let grew = true; grew;) {
    grew = false;
    for (const section of sections)
      if (
        section.parentSectionId &&
        included.has(section.parentSectionId) &&
        !included.has(section.id)
      ) {
        included.add(section.id);
        grew = true;
      }
  }
  return included;
}

/** Chats in a section a person works in, newest first; subagents and delegated helpers stay out. */
export function selectSectionThreads<T extends ShellLike>(
  threads: ReadonlyArray<T>,
  sectionId: string,
  sections: ReadonlyArray<SectionLike> = [],
): ReadonlyArray<T> {
  const included = sectionWithChildren(sectionId, sections);
  return threads
    .filter(
      (thread) =>
        thread.sectionId != null &&
        included.has(thread.sectionId) &&
        thread.archivedAt === null &&
        thread.deletedAt == null &&
        thread.lineage.relationshipToParent !== "subagent" &&
        thread.delegatedFrom === undefined,
    )
    .toSorted((a, b) => DateTime.toEpochMillis(b.updatedAt) - DateTime.toEpochMillis(a.updatedAt))
    .slice(0, SECTION_NEEDS_MAX_CHATS);
}

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  const head = Math.floor(max * 0.6);
  return `${flat.slice(0, head)} … ${flat.slice(flat.length - (max - head - 3))}`;
}

export interface PromptChat {
  readonly threadId: ThreadId;
  readonly title: string;
  readonly status: string;
  readonly pendingQuestion: string | null;
  readonly followUp: boolean;
  readonly messages: ReadonlyArray<
    Pick<OrchestrationV2ConversationMessage, "role" | "text" | "createdAt">
  >;
}

export function recentMessages<
  M extends Pick<OrchestrationV2ConversationMessage, "role" | "streaming">,
>(messages: ReadonlyArray<M>): ReadonlyArray<M> {
  return messages
    .filter((message) => !message.streaming && message.role !== "system")
    .slice(-SECTION_NEEDS_MESSAGES_PER_CHAT);
}

const promptDate = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  weekday: "long",
  month: "long",
  day: "numeric",
  year: "numeric",
});
const promptStamp = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

export function buildSectionNeedsPrompt(input: {
  readonly sectionName: string;
  readonly chats: ReadonlyArray<PromptChat>;
  readonly now: number;
}): string {
  const lines: string[] = [
    `You help Christine, a bookkeeper, see what is still open for the client "${input.sectionName}".`,
    `Today is ${promptDate.format(input.now)} (Central time).`,
    "Below are her most recent chats for this client, newest first, with the last few messages of each.",
    "List only open items that still need something, drawn from these chats:",
    '- "question": a question an agent is waiting on Christine to answer;',
    '- "next": something an agent said it will do next or is in the middle of;',
    '- "blocked": something an agent cannot finish without her or someone else;',
    '- "follow_up": a follow-up someone promised that has not happened yet;',
    '- "due": a date or deadline that was mentioned.',
    "Rules: plain words, no jargon, at most one short sentence per item, newest and most urgent first,",
    "at most 12 items, skip anything already done or answered, never invent details,",
    'and put a mentioned date in "due" as plain text (for example "Dec 15") or null.',
    "Do not repeat the chat's title or status in the text; the chat is shown beside it.",
    "Use each chat's exact threadId. If nothing is open, return an empty items list.",
    "",
  ];
  for (const chat of input.chats) {
    lines.push(
      `## Chat "${clip(chat.title, 120)}" (threadId: ${chat.threadId}, status: ${chat.status})`,
    );
    if (chat.pendingQuestion)
      lines.push(`Waiting on Christine: ${clip(chat.pendingQuestion, 300)}`);
    if (chat.followUp) lines.push("Christine marked this chat for follow-up.");
    for (const message of chat.messages) {
      const who = message.role === "user" ? "Christine" : "Agent";
      lines.push(
        `${who} (${promptStamp.format(DateTime.toEpochMillis(message.createdAt))}): ${clip(message.text, MESSAGE_CHARS)}`,
      );
    }
    lines.push("");
  }
  return lines.join("\n");
}

export const SectionNeedsOutput = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      threadId: Schema.String,
      kind: Schema.Literals(["question", "next", "blocked", "follow_up", "due"]),
      text: Schema.String,
      due: Schema.NullOr(Schema.String),
    }),
  ),
});
export type SectionNeedsOutput = typeof SectionNeedsOutput.Type;

/** Keeps items that name a chat in the section, with the chat's current title. */
export function finalizeItems(
  output: SectionNeedsOutput,
  chats: ReadonlyArray<Pick<ShellLike, "id" | "title">>,
): ReadonlyArray<SectionNeedsItem> {
  const titles = new Map(chats.map((chat) => [chat.id as string, chat.title]));
  const items: SectionNeedsItem[] = [];
  for (const item of output.items) {
    const title = titles.get(item.threadId);
    const text = clip(item.text, ITEM_CHARS);
    if (title === undefined || text.length === 0) continue;
    items.push({
      threadId: item.threadId as ThreadId,
      chatTitle: title,
      kind: item.kind as SectionNeedsItemKind,
      text,
      due: item.due?.trim() ? clip(item.due, 40) : null,
    });
    if (items.length >= SECTION_NEEDS_MAX_ITEMS) break;
  }
  return items;
}
