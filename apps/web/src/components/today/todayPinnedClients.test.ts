import type { TodayClient, TodayPreferences } from "@t3tools/contracts";
import { expect, it } from "vite-plus/test";
import { myClients } from "./todayPinnedClients";

it("moves orange pins to the top and only suggests unpinned clients with work in the last 48 hours", () => {
  const now = Date.parse("2026-12-06T14:00:00Z");
  const make = (key: string, lastAt: string): TodayClient => ({
    key,
    name: key,
    lastAt,
    aliases: [],
    sections: [],
    chatAt: null,
    chat: null,
  });
  const recent = "2026-12-05T14:00:00Z";
  const clients = [
    make("fine", recent),
    make("watch", recent),
    make("alert", recent),
    make("new", recent),
    make("old", "2026-12-04T13:59:00Z"),
  ];
  const preferences: TodayPreferences = {
    revision: 3,
    dragon: "egg",
    pins: [
      { key: "fine", name: "fine", color: "green" },
      { key: "watch", name: "watch", color: "yellow" },
      { key: "alert", name: "alert", color: "orange" },
    ],
  };
  const result = myClients(clients, preferences, [], now);
  expect(result.pins.map(({ key }) => key)).toEqual(["alert", "fine", "watch"]);
  expect(result.recent.map(({ key }) => key)).toEqual(["new"]);
  expect(result.others.map(({ key }) => key)).toEqual(["old"]);
});
