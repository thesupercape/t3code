import { MessageId, READING_BOOKMARK_LABEL_LENGTH, readingBookmarkLabel } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import { Schema } from "effect";
import {
  addReadingBookmark,
  readingBookmarkAnchor,
  mergeReadingBookmarks,
  ReadingBookmarksSchema,
  removeReadingBookmark,
  resolveReadingBlockIndex,
  type ReadingSpotCapture,
} from "./readingBookmark.logic";

describe("readingBookmarkAnchor", () => {
  const rows = [
    { id: "offscreen", top: -700, bottom: -120 },
    { id: "long-message", top: -90, bottom: 1800 },
    { id: "next-message", top: 1810, bottom: 1870 },
  ];

  it("captures the exact top inside a long message, even with offscreen rows mounted", () => {
    expect(readingBookmarkAnchor(23.5, 500, [...rows].reverse())).toEqual({
      rowId: "long-message",
      offset: 113.5,
    });
  });

  it("keeps the gap before the next row and excludes offscreen rows", () => {
    expect(readingBookmarkAnchor(1800, 2300, rows)).toEqual({
      rowId: "next-message",
      offset: -10,
    });
    expect(readingBookmarkAnchor(1870, 2300, rows)).toBeNull();
  });
});

describe("reading block anchors", () => {
  const anchor = { messageId: "reply", index: 2, tag: "li", snippet: "Review receipts" };

  it("keeps the saved occurrence when a message repeats the same bullet", () => {
    expect(resolveReadingBlockIndex(anchor, [anchor, { tag: "p", snippet: "Notes" }, anchor])).toBe(
      2,
    );
  });

  it("finds the nearest matching block after an insertion and rejects a removed block", () => {
    const heading = { tag: "h3", snippet: "Review receipts" };
    expect(resolveReadingBlockIndex(anchor, [anchor, heading, heading, anchor])).toBe(3);
    expect(resolveReadingBlockIndex(anchor, [heading])).toBe(-1);
  });

  it("keeps a streamed block when its text grows", () => {
    expect(
      resolveReadingBlockIndex(anchor, [
        anchor,
        anchor,
        { ...anchor, snippet: "Review receipts for December" },
      ]),
    ).toBe(2);
  });
});

describe("stored reading bookmarks", () => {
  const anchor = { messageId: "reply", index: 2, tag: "li", snippet: "Review receipts" };
  const position = { rowId: "reply-row", entryId: "reply-row", offset: 125, scrollTop: 635 };
  const codec = Schema.fromJsonString(ReadingBookmarksSchema);
  const decode = Schema.decodeUnknownSync(codec);
  const encode = Schema.encodeSync(codec);

  it("keeps the single bookmark saved before a thread could hold several", () => {
    expect(decode(JSON.stringify(position))).toEqual([
      { ...position, id: "saved", label: "", createdAt: 0 },
    ]);
    expect(decode(JSON.stringify({ ...position, block: anchor }))).toEqual([
      { ...position, block: anchor, id: "saved", label: "Review receipts", createdAt: 0 },
    ]);
  });

  it("writes a migrated bookmark back as a list that reads the same", () => {
    const migrated = decode(JSON.stringify({ ...position, block: anchor }));
    const stored = encode(migrated);
    expect(JSON.parse(stored)).toEqual(migrated);
    expect(decode(stored)).toEqual(migrated);
  });

  it("reads a list in saved order and treats none as empty", () => {
    const list = [
      { ...position, id: "b", label: "Second saved first", createdAt: 20 },
      { ...position, offset: 300, block: anchor, id: "a", label: "Review receipts", createdAt: 10 },
    ];
    expect(decode(JSON.stringify(list))).toEqual(list);
    expect(decode("null")).toBeNull();
    expect(decode("[]")).toBeNull();
  });

  it("rejects a list entry that is missing its position", () => {
    expect(() => decode(JSON.stringify([{ id: "a", label: "x", createdAt: 1 }]))).toThrow();
  });
});

describe("reading bookmark lists", () => {
  const block = (index: number, snippet: string) => ({
    messageId: "reply",
    index,
    tag: "li",
    snippet,
  });
  const spot = (
    offset: number,
    label: string,
    saved?: ReturnType<typeof block>,
  ): ReadingSpotCapture => ({
    rowId: "reply-row",
    entryId: "reply",
    offset,
    scrollTop: offset + 500,
    label,
    ...(saved ? { block: saved } : {}),
  });
  const receipts = spot(40, "Review receipts", block(2, "Review receipts"));
  const payroll = spot(90, "Run payroll", block(3, "Run payroll"));
  const first = addReadingBookmark([], receipts, { id: "one", createdAt: 1 });
  const both = addReadingBookmark(first, payroll, { id: "two", createdAt: 2 });

  it("includes a synced message anchor through refresh and removal without changing local blocks", () => {
    const mark = {
      messageId: MessageId.make("reply-row"),
      label: "Read this",
      note: "Review",
      createdAt: 3,
    };
    const merged = mergeReadingBookmarks(both, [mark]);
    expect(merged).toEqual([
      ...both,
      {
        id: "synced:reply-row",
        rowId: "reply-row",
        entryId: "reply-row",
        offset: 0,
        scrollTop: 0,
        label: mark.label,
        createdAt: 3,
        synced: mark,
      },
    ]);
    expect(mergeReadingBookmarks(both, [])).toBe(both);
    const withRow = addReadingBookmark(both, spot(0, "Here"), { id: "local", createdAt: 4 });
    expect(mergeReadingBookmarks(withRow, [mark])).toEqual([
      ...both,
      { ...withRow[2], synced: mark },
    ]);
  });

  it("adds each new place after the ones already saved", () => {
    expect(both.map((bookmark) => [bookmark.id, bookmark.label, bookmark.createdAt])).toEqual([
      ["one", "Review receipts", 1],
      ["two", "Run payroll", 2],
    ]);
  });

  it("keeps one bookmark for a block saved twice, even after its text grew", () => {
    expect(addReadingBookmark(both, receipts, { id: "three", createdAt: 3 })).toBe(both);
    const grown = spot(
      40,
      "Review receipts for December",
      block(2, "Review receipts for December"),
    );
    expect(addReadingBookmark(both, grown, { id: "three", createdAt: 3 })).toBe(both);
  });

  it("tells apart blocks, rows and positions", () => {
    const saved = { id: "three", createdAt: 3 };
    expect(addReadingBookmark(both, spot(40, "Other", block(2, "Other text")), saved)).toHaveLength(
      3,
    );
    expect(addReadingBookmark(both, { ...receipts, rowId: "other-row" }, saved)).toHaveLength(3);
    // A position in the same row is its own bookmark, not the block's.
    const withPosition = addReadingBookmark(both, spot(40, "Top of reply"), saved);
    expect(withPosition).toHaveLength(3);
    const again = { id: "four", createdAt: 4 };
    expect(addReadingBookmark(withPosition, spot(40.4, "Top of reply"), again)).toBe(withPosition);
    expect(addReadingBookmark(withPosition, spot(42, "Top of reply"), again)).toHaveLength(4);
  });

  it("takes a block's bookmark off and puts it back without touching the others", () => {
    const off = removeReadingBookmark(both, "one");
    expect(off.map((bookmark) => bookmark.id)).toEqual(["two"]);
    const on = addReadingBookmark(off, receipts, { id: "three", createdAt: 3 });
    expect(on.map((bookmark) => bookmark.id)).toEqual(["two", "three"]);
  });

  it("removes one bookmark and leaves an unknown id alone", () => {
    expect(removeReadingBookmark(both, "one").map((bookmark) => bookmark.id)).toEqual(["two"]);
    expect(removeReadingBookmark(both, "missing")).toBe(both);
    expect(removeReadingBookmark(removeReadingBookmark(both, "one"), "two")).toEqual([]);
  });
});

describe("readingBookmarkLabel", () => {
  it("collapses whitespace and keeps short text whole", () => {
    expect(readingBookmarkLabel("  Accounting\n   catches \t")).toBe("Accounting catches");
    expect(readingBookmarkLabel("   ")).toBe("");
  });

  it("cuts long text to the label length with an ellipsis", () => {
    const label = readingBookmarkLabel(`${"Reconcile the December statement ".repeat(4)}end`);
    expect(label).toHaveLength(READING_BOOKMARK_LABEL_LENGTH);
    expect(label.endsWith("…")).toBe(true);
    expect(label.startsWith("Reconcile the December statement Reconcile")).toBe(true);
    const exact = "x".repeat(READING_BOOKMARK_LABEL_LENGTH);
    expect(readingBookmarkLabel(exact)).toBe(exact);
  });
});
