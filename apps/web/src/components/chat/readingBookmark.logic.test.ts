import { describe, expect, it } from "vite-plus/test";
import { readingBookmarkAnchor } from "./readingBookmark.logic";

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
