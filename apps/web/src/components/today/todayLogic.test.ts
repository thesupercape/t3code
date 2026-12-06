import { describe, expect, it } from "vite-plus/test";
import { chatHref, easternTime } from "./todayLogic";

describe("Today links and times", () => {
  const chat = {
    environmentId: "elora",
    threadId: "mcp:chat-1",
    messageId: "last:message/19",
    webOrigin: "https://example.invalid",
  };
  const now = Date.parse("2026-12-06T15:00:00Z");

  it("opens the same message on desktop and web", () => {
    expect(chatHref(chat, true, true)).toBe(
      "t3code://thread/mcp%3Achat-1?message=last%3Amessage%2F19",
    );
    expect(chatHref(chat, false, true)).toBe("/elora/mcp%3Achat-1?message=last%3Amessage%2F19");
    expect(chatHref(chat, false, false)).toBe(
      "https://example.invalid/elora/mcp%3Achat-1?message=last%3Amessage%2F19",
    );
  });

  it("shows today's and weekday run times in Eastern", () => {
    expect(easternTime("2026-12-06T21:00:00Z", now)).toBe("Today 4:00 PM");
    expect(easternTime("2026-12-08T12:00:00Z", now)).toBe("Tue 7:00 AM");
  });
});
