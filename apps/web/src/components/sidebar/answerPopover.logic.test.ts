import { describe, expect, it } from "vite-plus/test";

import { askingPart, canAnswerFromSidebar, resolveAnswerMode } from "./answerPopover.logic";

const thread = {
  hasPendingUserInput: false,
  hasPendingApprovals: false,
  followUpAt: null,
  archivedAt: null,
};

describe("answering from the sidebar", () => {
  it("offers the box for a waiting question or a follow-up, never for an approval", () => {
    expect(canAnswerFromSidebar(thread)).toBe(false);
    expect(canAnswerFromSidebar({ ...thread, hasPendingUserInput: true })).toBe(true);
    expect(canAnswerFromSidebar({ ...thread, followUpAt: "2026-12-10T00:00:00Z" })).toBe(true);
    expect(
      canAnswerFromSidebar({ ...thread, hasPendingUserInput: true, hasPendingApprovals: true }),
    ).toBe(false);
    expect(
      canAnswerFromSidebar({ ...thread, hasPendingUserInput: true, archivedAt: "2026-12-10" }),
    ).toBe(false);
  });

  it("trims a reply to the part that asks", () => {
    expect(
      askingPart("I posted the October entries.\n\nDo you want November too?\n\nSay the word."),
    ).toEqual({ text: "Do you want November too?\n\nSay the word.", more: true });
    expect(askingPart("Which account?")).toEqual({ text: "Which account?", more: false });
    expect(askingPart("Done.\n\nAll reconciled.")).toEqual({ text: "All reconciled.", more: true });
    expect(askingPart("  ")).toEqual({ text: "", more: false });
  });
});

describe("how the hover box may answer", () => {
  const question = { kind: "user_input" };
  const ready = { detailLoaded: true, describedQuestion: true, answerable: true };
  it.each([
    ["a chat with no open request takes a plain message", { request: null, ...ready }, "message"],
    [
      "a password or sign-in card is never answered here",
      { request: { ...question, userOnly: true }, ...ready },
      "private",
    ],
    ["a described question uses its own answer", { request: question, ...ready }, "question"],
    [
      "a question still loading waits",
      { request: question, ...ready, detailLoaded: false },
      "loading",
    ],
    [
      "a question the box cannot describe is answered in the chat",
      { request: question, ...ready, describedQuestion: false },
      "open-chat",
    ],
    [
      "a question that can no longer be resumed is answered in the chat",
      { request: question, ...ready, answerable: false },
      "open-chat",
    ],
    [
      "an approval is answered in the chat",
      { request: { kind: "command" }, ...ready },
      "open-chat",
    ],
  ] as const)("%s", (_name, input, mode) => {
    expect(resolveAnswerMode(input)).toBe(mode);
  });
});
