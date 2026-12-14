import { describe, expect, it } from "vite-plus/test";
import { Schema } from "effect";
import {
  readingBookmarkAnchor,
  ReadingBookmarkSchema,
  resolveReadingBlockIndex,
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

  it("reads old pixel bookmarks alongside block bookmarks", () => {
    const saved = { rowId: "reply-row", entryId: "reply-row", offset: 125, scrollTop: 635 };
    const decode = Schema.decodeUnknownSync(ReadingBookmarkSchema);
    expect(decode(saved)).toEqual(saved);
    expect(decode({ ...saved, block: anchor })).toEqual({ ...saved, block: anchor });
  });
});
