import { readingBookmarkLabel, type ThreadReadingBookmark } from "@t3tools/contracts";
import { Schema } from "effect";
import * as SchemaTransformation from "effect/SchemaTransformation";

const ReadingBlockSchema = Schema.Struct({
  messageId: Schema.String,
  index: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  tag: Schema.String,
  snippet: Schema.String,
});

const TimelinePositionSchema = Schema.Struct({
  rowId: Schema.NullOr(Schema.String),
  offset: Schema.Finite,
  scrollTop: Schema.Finite,
  entryId: Schema.NullOr(Schema.String),
  block: Schema.optionalKey(ReadingBlockSchema),
});

const SavedBookmarkSchema = Schema.Struct({
  ...TimelinePositionSchema.fields,
  id: Schema.String,
  label: Schema.String,
  createdAt: Schema.Finite,
});

/** A place in the timeline, before it is saved. */
type ReadingSpot = typeof TimelinePositionSchema.Type;
/** A spot with the words that name it in the bookmark list. */
export type ReadingSpotCapture = ReadingSpot & { readonly label: string };
export type ReadingBookmark = typeof SavedBookmarkSchema.Type & {
  readonly synced?: ThreadReadingBookmark;
};
export type ReadingBlock = typeof ReadingBlockSchema.Type;

const LEGACY_BOOKMARK_ID = "saved";

const StoredBookmarksSchema = Schema.Union([
  Schema.Null,
  Schema.Array(SavedBookmarkSchema),
  // One bookmark per thread, as saved before a thread could hold several.
  TimelinePositionSchema,
]);
type StoredBookmarks = typeof StoredBookmarksSchema.Type;

const fromStoredBookmarks = (stored: StoredBookmarks): ReadonlyArray<ReadingBookmark> | null => {
  if (stored === null) return null;
  if ("rowId" in stored) {
    return [
      {
        ...stored,
        id: LEGACY_BOOKMARK_ID,
        label: readingBookmarkLabel(stored.block?.snippet ?? ""),
        createdAt: 0,
      },
    ];
  }
  return stored.length === 0 ? null : stored;
};

/** A thread's bookmarks in the order they were saved, or null when it has none. */
export const ReadingBookmarksSchema = StoredBookmarksSchema.pipe(
  Schema.decodeTo(
    Schema.NullOr(Schema.Array(Schema.toType(SavedBookmarkSchema))),
    SchemaTransformation.transform<ReadonlyArray<ReadingBookmark> | null, StoredBookmarks>({
      decode: fromStoredBookmarks,
      encode: (bookmarks) => bookmarks,
    }),
  ),
);

function sameReadingSpot(saved: ReadingSpot, spot: ReadingSpot) {
  if (saved.rowId !== spot.rowId) return false;
  if (!saved.block || !spot.block) {
    return !saved.block && !spot.block && Math.abs(saved.offset - spot.offset) < 1;
  }
  return (
    saved.block.messageId === spot.block.messageId &&
    saved.block.index === spot.block.index &&
    saved.block.tag === spot.block.tag &&
    // A streamed reply can finish a bookmarked paragraph after it was saved.
    spot.block.snippet.startsWith(saved.block.snippet)
  );
}

/** The bookmark already saved at `spot`, so one place never holds two. */
export function findReadingBookmarkAt(
  bookmarks: ReadonlyArray<ReadingBookmark>,
  spot: ReadingSpot,
) {
  return bookmarks.find((bookmark) => sameReadingSpot(bookmark, spot)) ?? null;
}

export function addReadingBookmark(
  bookmarks: ReadonlyArray<ReadingBookmark>,
  spot: ReadingSpotCapture,
  saved: Pick<ReadingBookmark, "id" | "createdAt">,
): ReadonlyArray<ReadingBookmark> {
  return findReadingBookmarkAt(bookmarks, spot) ? bookmarks : [...bookmarks, { ...spot, ...saved }];
}

/** Project server message anchors into the timeline without copying them into local storage. */
export function mergeReadingBookmarks(
  local: ReadonlyArray<ReadingBookmark>,
  synced: ReadonlyArray<ThreadReadingBookmark> | undefined,
): ReadonlyArray<ReadingBookmark> {
  if (!synced?.length) return local;
  const result = [...local];
  for (const mark of synced) {
    const spot = { rowId: mark.messageId, entryId: mark.messageId, offset: 0, scrollTop: 0 };
    const index = local.findIndex((bookmark) => sameReadingSpot(bookmark, spot));
    if (index >= 0) {
      result[index] = { ...local[index]!, synced: mark };
    } else {
      result.push({
        ...spot,
        id: `synced:${mark.messageId}`,
        label: mark.label,
        createdAt: mark.createdAt,
        synced: mark,
      });
    }
  }
  return result.sort((a, b) => a.createdAt - b.createdAt);
}

export function removeReadingBookmark(
  bookmarks: ReadonlyArray<ReadingBookmark>,
  id: string,
): ReadonlyArray<ReadingBookmark> {
  const next = bookmarks.filter((bookmark) => bookmark.id !== id);
  return next.length === bookmarks.length ? bookmarks : next;
}

const BLOCK_SELECTOR = "h1, h2, h3, h4, h5, h6, p, li, hr";
const BODY_SELECTOR = "[data-reading-bookmark-body]";
const IGNORE_SELECTOR =
  "pre, table, .chat-markdown-codeblock, [data-orla-decision-card], [data-thread-find-ignore]";
export const READING_BLOCK_MARGIN = 24;

export function readingBlockFromTarget(target: EventTarget | null) {
  if (!(target instanceof Element) || target.closest(IGNORE_SELECTOR)) return null;
  const block = target.closest<HTMLElement>(BLOCK_SELECTOR);
  const body = target.closest(".chat-markdown");
  return block && body?.matches(BODY_SELECTOR) && block.closest(".chat-markdown") === body
    ? block
    : null;
}

function readingBlocks(row: HTMLElement) {
  return [...row.querySelectorAll<HTMLElement>(`${BODY_SELECTOR} :is(${BLOCK_SELECTOR})`)].filter(
    (element) => readingBlockFromTarget(element) === element,
  );
}

function blockText(element: Element): string {
  if (element.matches("hr")) return element.nextElementSibling?.textContent ?? "";
  if (!element.matches("li")) return element.textContent;
  return [...element.childNodes]
    .filter((node) => !(node instanceof Element && node.matches("ol, ul")))
    .map((node) => node.textContent)
    .join(" ");
}

function describeBlock(element: HTMLElement) {
  return {
    tag: element.localName,
    snippet: blockText(element).replace(/\s+/g, " ").trim().slice(0, 120),
  };
}

export function resolveReadingBlockIndex(
  anchor: ReadingBlock,
  blocks: readonly Pick<ReadingBlock, "tag" | "snippet">[],
) {
  const indexed = blocks[anchor.index];
  if (indexed?.tag === anchor.tag && indexed.snippet === anchor.snippet) return anchor.index;
  // A streamed reply can finish a bookmarked paragraph after it was saved.
  if (anchor.snippet && indexed?.tag === anchor.tag && indexed.snippet.startsWith(anchor.snippet))
    return anchor.index;
  if (!anchor.snippet) return -1;
  let closest = -1;
  for (const [index, block] of blocks.entries()) {
    if (block.tag !== anchor.tag || block.snippet !== anchor.snippet) continue;
    if (closest < 0 || Math.abs(index - anchor.index) < Math.abs(closest - anchor.index))
      closest = index;
  }
  return closest;
}

export function findReadingBlock(row: HTMLElement, anchor: ReadingBlock) {
  if ((row.dataset.messageId ?? row.dataset.timelineRowId) !== anchor.messageId) return null;
  const blocks = readingBlocks(row);
  return blocks[resolveReadingBlockIndex(anchor, blocks.map(describeBlock))] ?? null;
}

export function readingBookmarkStorageKey(threadKey: string) {
  return `t3code:reading-bookmark:v1:${threadKey}`;
}

// The next row also anchors the space just above it, such as a history seam.
export function readingBookmarkAnchor(
  viewportTop: number,
  viewportBottom: number,
  rows: Iterable<{ id: string; top: number; bottom: number }>,
) {
  let anchor: { id: string; top: number } | null = null;
  for (const row of rows) {
    if (row.bottom <= viewportTop || row.top >= viewportBottom) continue;
    if (!anchor || row.top < anchor.top) anchor = row;
  }
  return anchor && { rowId: anchor.id, offset: viewportTop - anchor.top };
}

// The first line still on screen names a spot saved by position.
function spotLabel(viewport: HTMLElement, rowId: string | undefined, top: number) {
  const row = [...viewport.querySelectorAll<HTMLElement>("[data-timeline-row-id]")].find(
    (candidate) =>
      candidate.dataset.timelineRowId === rowId &&
      candidate.closest(".messages-timeline-scroll") === viewport,
  );
  if (!row) return "";
  const blocks = readingBlocks(row);
  const block = blocks.find((element) => element.getBoundingClientRect().bottom > top) ?? blocks[0];
  return block ? readingBookmarkLabel(blockText(block)) : "";
}

export function captureReadingBookmark(
  viewport: HTMLElement,
  rowId: string | undefined,
  entryIdForRow: (id: string) => string | null,
): ReadingSpotCapture | null {
  const bounds = viewport.getBoundingClientRect();
  const top = bounds.top + viewport.clientTop;
  const rows = [...viewport.querySelectorAll<HTMLElement>("[data-timeline-row-id]")]
    .filter((row) => row.closest(".messages-timeline-scroll") === viewport)
    .map((row) => {
      const { top, bottom } = row.getBoundingClientRect();
      return { id: row.dataset.timelineRowId!, top, bottom };
    });
  const row = rowId === undefined ? undefined : rows.find((candidate) => candidate.id === rowId);
  if (rowId !== undefined && !row) return null;
  const anchor = row
    ? { rowId: row.id, offset: 0 }
    : readingBookmarkAnchor(top, top + viewport.clientHeight, rows);
  return {
    rowId: anchor?.rowId ?? null,
    offset: anchor?.offset ?? 0,
    scrollTop: Math.max(0, viewport.scrollTop + (row ? row.top - top : 0)),
    entryId: anchor ? entryIdForRow(anchor.rowId) : null,
    label: spotLabel(viewport, anchor?.rowId, row ? row.top : top),
  };
}

export function captureReadingBlock(
  viewport: HTMLElement,
  rowId: string,
  element: HTMLElement,
  entryId: string | null,
): ReadingSpotCapture | null {
  const row = element.closest<HTMLElement>("[data-timeline-row-id]");
  if (row?.dataset.timelineRowId !== rowId || row.closest(".messages-timeline-scroll") !== viewport)
    return null;
  const index = readingBlocks(row).indexOf(element);
  if (index < 0) return null;
  const top = element.getBoundingClientRect().top;
  return {
    rowId,
    offset: top - row.getBoundingClientRect().top,
    scrollTop: Math.max(
      0,
      viewport.scrollTop +
        top -
        viewport.getBoundingClientRect().top -
        viewport.clientTop -
        READING_BLOCK_MARGIN,
    ),
    entryId,
    block: { messageId: row.dataset.messageId ?? rowId, index, ...describeBlock(element) },
    label: readingBookmarkLabel(blockText(element)),
  };
}
