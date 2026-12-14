import { Schema } from "effect";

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

export const ReadingBookmarkSchema = Schema.NullOr(TimelinePositionSchema);
export type ReadingBookmark = typeof TimelinePositionSchema.Type;
export type ReadingBlock = typeof ReadingBlockSchema.Type;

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

export function captureReadingBookmark(
  viewport: HTMLElement,
  rowId: string | undefined,
  entryIdForRow: (id: string) => string | null,
): ReadingBookmark | null {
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
  };
}

export function captureReadingBlock(
  viewport: HTMLElement,
  rowId: string,
  element: HTMLElement,
  entryId: string | null,
): ReadingBookmark | null {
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
  };
}
