import { Schema } from "effect";

const TimelinePositionSchema = Schema.Struct({
  rowId: Schema.NullOr(Schema.String),
  offset: Schema.Finite,
  scrollTop: Schema.Finite,
  entryId: Schema.NullOr(Schema.String),
});

export const ReadingBookmarkSchema = Schema.NullOr(TimelinePositionSchema);
export type ReadingBookmark = typeof TimelinePositionSchema.Type;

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
