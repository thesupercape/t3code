import { describe, expect, it } from "vite-plus/test";
import type { SpokenLine, SpokenRoom } from "@t3tools/contracts";
import { makeThreadFixture } from "../../test-fixtures";
import { spokenCards, spokenSentence } from "./spoken.logic";

const room: SpokenRoom = {
  paused: true,
  speaking: true,
  hold: false,
  sink: "desk",
  current: null,
  revision: 1,
  server_at: 200000,
  has_more: false,
  messages: [],
};
const ask: SpokenLine = {
  id: "one",
  arrived: 199990,
  text: "River needs your answer.",
  state: "pending",
  speech_chat: "desk:t3:thread-test",
  kind: "needs_action",
};
describe("spoken chat cards", () => {
  it("uses the newest line and T3 waiting state to remove answered asks", () => {
    const thread = makeThreadFixture();
    const waiting = [
      {
        thread,
        kind: "input" as const,
        sectionName: "Blue Finch",
        sectionId: null,
        since: thread.updatedAt,
      },
    ];
    const latest = { ...ask, id: "two", arrived: 200000 };
    const state = { ...room, messages: [ask, latest] };
    expect(
      spokenCards(state, [thread], [], waiting, "Waiting").needs[0]?.earlier.map((i) => i.line.id),
    ).toEqual(["one"]);
    expect(spokenCards(state, [thread], [], [], "Waiting").count).toBe(0);
    expect(
      spokenCards(
        { ...state, messages: [ask, { ...latest, kind: "answer" }] },
        [thread],
        [],
        waiting,
        "Today",
      ).count,
    ).toBe(0);
    expect(spokenCards(room, [thread], [], waiting, "Waiting").missing).toHaveLength(1);
    expect(spokenSentence(ask)).toBe("");
  });
  it("counts unresolved external asks once per chat and groups saved updates by newest section", () => {
    const older = { ...ask, id: "old", arrived: 100000 };
    const external = { ...ask, client: "Birch", speech_resolved_at: 190000 };
    const state = {
      ...room,
      messages: [
        older,
        external,
        { ...ask, id: "new", speech_chat: "remote:codex:abc", client: "Fern", arrived: 200000 },
      ],
    };
    const result = spokenCards(state, [], [], [], "Today");
    expect(result.needs.map((c) => c.face.section)).toEqual(["Fern"]);
    expect(result.sections.get("Birch")?.[0]?.earlier).toHaveLength(0);
    expect(
      spokenCards(state, [], [], [], "All saved").sections.get("Birch")?.[0]?.earlier,
    ).toHaveLength(1);
  });
});
