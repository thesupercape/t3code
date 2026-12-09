import { expect, it } from "vite-plus/test";
import { createActivityBuffer } from "./usageActivityTracker";

it("keeps individual event times through batching and drains a batch once", () => {
  const buffer = createActivityBuffer();
  const before = new Date("2026-12-10T05:59:59Z");
  const after = new Date("2026-12-10T06:00:01Z");
  expect(buffer.push({ ev: "sidebar_button", target: "recent_toggle" }, before)).toBe(false);
  expect(buffer.push({ ev: "search", queryLen: 7 }, after)).toBe(false);
  expect(buffer.drain()).toEqual([
    { ev: "sidebar_button", target: "recent_toggle", ts: before.toISOString() },
    { ev: "search", queryLen: 7, ts: after.toISOString() },
  ]);
  expect(buffer.drain()).toEqual([]);
  for (let index = 0; index < 99; index++) {
    expect(buffer.push({ ev: "window_focus" }, after)).toBe(false);
  }
  expect(buffer.push({ ev: "window_blur" }, after)).toBe(true);
  expect(buffer.drain()).toHaveLength(100);
});
