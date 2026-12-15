import * as Schema from "effect/Schema";
import {
  EnvironmentId,
  IsoDateTime,
  RunId,
  TrimmedNonEmptyString,
  MessageId,
  NonNegativeInt,
  ThreadId,
} from "./baseSchemas.ts";

export const ASSISTANT_CITATION_MAX_TEXT_LENGTH = 8_000;
export const ASSISTANT_CITATION_MAX_COMMENT_LENGTH = 8_000;
export const ASSISTANT_CITATION_CONTEXT_LENGTH = 32;
// Provider message IDs nest and re-encode their thread and turn IDs, so they outgrow a few hundred characters.
export const ASSISTANT_CITATION_MAX_ID_LENGTH = 4_096;

/** Positions are UTF-16 offsets, not Markdown offsets. */
export const AssistantCitation = Schema.Struct({
  version: Schema.Literal(1),
  environmentId: EnvironmentId.check(Schema.isMaxLength(ASSISTANT_CITATION_MAX_ID_LENGTH)),
  threadId: ThreadId.check(Schema.isMaxLength(ASSISTANT_CITATION_MAX_ID_LENGTH)),
  messageId: MessageId.check(Schema.isMaxLength(ASSISTANT_CITATION_MAX_ID_LENGTH)),
  text: Schema.String.check(
    Schema.isNonEmpty(),
    Schema.isMaxLength(ASSISTANT_CITATION_MAX_TEXT_LENGTH),
  ),
  comment: Schema.optional(
    Schema.String.check(Schema.isMaxLength(ASSISTANT_CITATION_MAX_COMMENT_LENGTH)),
  ),
  start: NonNegativeInt.check(Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER)),
  end: NonNegativeInt.check(Schema.isLessThanOrEqualTo(Number.MAX_SAFE_INTEGER)),
  prefix: Schema.String.check(Schema.isMaxLength(ASSISTANT_CITATION_CONTEXT_LENGTH)),
  suffix: Schema.String.check(Schema.isMaxLength(ASSISTANT_CITATION_CONTEXT_LENGTH)),
}).check(
  Schema.makeFilter((citation) => citation.end > citation.start && citation.text.trim().length > 0),
);
export type AssistantCitation = typeof AssistantCitation.Type;

export const ReplySource = Schema.Struct({
  role: Schema.Literals(["assistant", "user"]),
  turnId: Schema.NullOr(RunId),
  createdAt: IsoDateTime,
  note: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
});
export type ReplySource = typeof ReplySource.Type;

export const ThreadBookmark = Schema.Struct({
  ...ReplySource.fields,
  messageId: AssistantCitation.fields.messageId,
  start: NonNegativeInt,
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(300)),
  prefix: Schema.String.check(Schema.isMaxLength(ASSISTANT_CITATION_CONTEXT_LENGTH)),
  suffix: Schema.String.check(Schema.isMaxLength(ASSISTANT_CITATION_CONTEXT_LENGTH)),
});
export type ThreadBookmark = typeof ThreadBookmark.Type;

export const READING_BOOKMARK_LABEL_LENGTH = 64;
export function readingBookmarkLabel(text: string) {
  const label = text.replace(/\s+/g, " ").trim();
  return label.length <= READING_BOOKMARK_LABEL_LENGTH
    ? label
    : `${label
        .slice(0, READING_BOOKMARK_LABEL_LENGTH - 1)
        .replace(/[\uD800-\uDBFF]$/, "")
        .trimEnd()}…`;
}

// Reading positions are separate from citation notes, which can supply answers to prompts.
export const ThreadReadingBookmark = Schema.Struct({
  messageId: AssistantCitation.fields.messageId,
  label: TrimmedNonEmptyString.check(Schema.isMaxLength(READING_BOOKMARK_LABEL_LENGTH)),
  note: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(200))),
  createdAt: NonNegativeInt,
});
export type ThreadReadingBookmark = typeof ThreadReadingBookmark.Type;

export const AddReadingBookmark = Schema.Struct({
  messageId: Schema.optional(ThreadReadingBookmark.fields.messageId),
  label: Schema.optional(ThreadReadingBookmark.fields.label),
  note: ThreadReadingBookmark.fields.note,
});

export const BookmarkChange = Schema.Union([
  Schema.Struct({ addReading: AddReadingBookmark }),
  Schema.Struct({
    removeReading: Schema.Array(ThreadReadingBookmark.fields.messageId).check(
      Schema.isMaxLength(100),
    ),
  }),
  Schema.Struct({ save: ThreadBookmark }),
  Schema.Struct({
    remove: Schema.Struct({ messageId: AssistantCitation.fields.messageId, start: NonNegativeInt }),
  }),
]);
export type BookmarkChange = typeof BookmarkChange.Type;
