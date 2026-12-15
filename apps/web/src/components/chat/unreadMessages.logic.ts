import { resolveUserMessagePresentation } from "@t3tools/client-runtime/user-message";
import { Schema } from "effect";
import { writeLocalStorageValue } from "~/hooks/useLocalStorage";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";

export const ReadPositionSchema = Schema.NullOr(
  Schema.Struct({
    id: Schema.NullOr(Schema.String),
    at: Schema.Finite,
    ordinal: Schema.NullOr(Schema.Int),
  }),
);
type ReadPosition = NonNullable<typeof ReadPositionSchema.Type>;
type MessageRow = Extract<MessagesTimelineRow, { kind: "message" }>;

export function readPositionKey(threadKey: string) {
  return `t3code:read-position:v1:${threadKey}`;
}

function position(row: MessageRow): ReadPosition {
  return {
    id: row.message.id,
    at: Date.parse(row.message.createdAt),
    ordinal: row.projectedItem?.item.ordinal ?? null,
  };
}

// Queued sends may not appear in the list until much later. Only advance on acceptance.
export function recordAcceptedSend(threadKey: string, id: string, createdAt: string) {
  const at = Date.parse(createdAt);
  writeLocalStorageValue(
    readPositionKey(threadKey),
    (current) => (current && current.at >= at ? current : { id, at, ordinal: null }),
    null,
    ReadPositionSchema,
  );
}

export function resolveUnreadMessages(
  rows: readonly MessagesTimelineRow[],
  stored: ReadPosition | null,
  lastVisitedAt: string | null,
) {
  // The sidebar advances its visit as soon as the thread opens. Only seed from it once.
  const visited = lastVisitedAt === null ? NaN : Date.parse(lastVisitedAt);
  const last = rows.findLast(
    (row): row is MessageRow => row.kind === "message" && !row.message.streaming,
  );
  const start =
    stored ??
    (!Number.isFinite(visited) && last
      ? position(last)
      : { id: null, at: Number.isFinite(visited) ? visited : 0, ordinal: null });
  const anchor =
    start.id === null
      ? -1
      : rows.findLastIndex((row) => row.kind === "message" && row.message.id === start.id);
  let read = start;
  let first = -1;
  let count = 0;
  let latest = start;
  let streaming = false;
  for (let i = anchor + 1; i < rows.length; i++) {
    const row = rows[i];
    if (row?.kind !== "message" || row.message.role === "system") continue;
    const message = row.message;
    // A paged-out or folded anchor must not turn older history into new messages.
    if (
      anchor < 0 &&
      (start.ordinal !== null && row.projectedItem
        ? row.projectedItem.item.ordinal <= start.ordinal
        : Date.parse(message.createdAt) <= start.at)
    )
      continue;
    if (
      message.role === "user" &&
      message.createdBy !== "system" &&
      resolveUserMessagePresentation(message).attribution === null
    ) {
      // An optimistic row can disappear on a failed send.
      if (message.createdBy === "user") {
        read = position(row);
        first = -1;
        count = 0;
        streaming = false;
      }
      continue;
    }
    if (first < 0) first = i;
    count++;
    latest = position(row);
    streaming ||= message.streaming;
  }
  return {
    read,
    unread: first < 0 ? null : { index: first, rowId: rows[first]!.id, count, latest, streaming },
  };
}
