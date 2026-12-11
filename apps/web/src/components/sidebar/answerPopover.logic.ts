/** A chat she can answer from the sidebar: it waits on her answer, or she marked it for follow-up. */
export function canAnswerFromSidebar(thread: {
  readonly hasPendingUserInput: boolean;
  readonly hasPendingApprovals: boolean;
  readonly followUpAt?: string | null | undefined;
  readonly archivedAt: string | null;
}): boolean {
  if (thread.archivedAt !== null || thread.hasPendingApprovals) return false;
  return thread.hasPendingUserInput || thread.followUpAt != null;
}

const ASKING_PART_MAX = 420;

/**
 * The part of a reply that asks: from its last paragraph holding a question mark to the end,
 * or the last paragraph when it asks nothing. `more` says the reply holds more than this.
 */
export function askingPart(text: string): { readonly text: string; readonly more: boolean } {
  const full = text.trim();
  const paragraphs = full
    .split(/\n\s*\n/)
    .map((paragraph) => paragraph.trim())
    .filter((paragraph) => paragraph.length > 0);
  if (paragraphs.length === 0) return { text: "", more: false };
  const asking = paragraphs.findLastIndex((paragraph) => paragraph.includes("?"));
  let part = paragraphs.slice(asking === -1 ? paragraphs.length - 1 : asking).join("\n\n");
  if (part.length > ASKING_PART_MAX) part = `${part.slice(0, ASKING_PART_MAX).trimEnd()}…`;
  return { text: part, more: part !== full };
}

export type AnswerMode = "loading" | "private" | "question" | "open-chat" | "message";

/**
 * How the box may answer. Only a question the chat detail describes is answered through the
 * question's own command, and only a chat with no open request takes a plain message. A secret or
 * link card, or any request the box cannot describe, is answered in the chat itself.
 */
export function resolveAnswerMode(input: {
  readonly request: { readonly kind: string; readonly userOnly?: boolean | undefined } | null;
  readonly detailLoaded: boolean;
  readonly describedQuestion: boolean;
  readonly answerable: boolean;
}): AnswerMode {
  if (input.request === null) return "message";
  if (input.request.userOnly === true) return "private";
  if (!input.detailLoaded) return "loading";
  return input.request.kind === "user_input" && input.describedQuestion && input.answerable
    ? "question"
    : "open-chat";
}
