import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  isOrlaPersonaThread,
  isOrlaSideQuestThread,
  isOrlaWorkroom,
  ORLA_MODEL_SELECTION,
  readOrlaInstructions,
  resolveOrlaModelSelection,
} from "./OrlaInstructions.ts";
import { ORLA_DEFAULT_INSTRUCTIONS } from "./orlaDefaultInstructions.ts";

describe("Orla instructions", () => {
  it.effect("seeds the file once and never overwrites her edits", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const baseDir = yield* fs.makeTempDirectoryScoped();
      expect(yield* readOrlaInstructions(baseDir)).toBe(ORLA_DEFAULT_INSTRUCTIONS);
      const file = path.join(baseDir, "orla", "ORLA.md");
      yield* fs.writeFileString(file, "Call me Mom.");
      expect(yield* readOrlaInstructions(baseDir)).toBe("Call me Mom.");
      expect(yield* fs.readFileString(file)).toBe("Call me Mom.");
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it("uses Neon High, and nothing else, for her chat", () => {
    const on = { antigravity: { driver: "antigravity" } } as never;
    const off = { antigravity: { driver: "antigravity", enabled: false } } as never;
    expect(resolveOrlaModelSelection({ providerInstances: on })).toEqual(ORLA_MODEL_SELECTION);
    expect(resolveOrlaModelSelection({ providerInstances: off })).toBeNull();
    expect(resolveOrlaModelSelection({ providerInstances: {} })).toBeNull();
    expect(resolveOrlaModelSelection(null)).toBeNull();
  });

  it("opens only in the folder named Codex_Workroom", () => {
    expect(isOrlaWorkroom("/Users/christinesmith/Codex_Workroom")).toBe(true);
    expect(isOrlaWorkroom("/Users/christinesmith/Codex_Workroom/HT_SEG_STEM")).toBe(false);
    expect(isOrlaWorkroom("/Users/christinesmith/Codex_Workroom_old")).toBe(false);
    expect(isOrlaWorkroom("/Users/christinesmith/OtisPrivate/t3-infrastructure")).toBe(false);
  });

  it("recognizes Orla main and Orla side quests, and excludes other threads", () => {
    expect(isOrlaPersonaThread({ id: "orla-main" })).toBe(true);
    expect(isOrlaSideQuestThread({ id: "orla-main" })).toBe(false);
    const sideQuest = {
      id: "side-quest-1",
      lineage: { parentThreadId: "orla-main", sideChat: true },
    };
    expect(isOrlaSideQuestThread(sideQuest)).toBe(true);
    expect(isOrlaPersonaThread(sideQuest)).toBe(true);
    expect(
      isOrlaPersonaThread({
        id: "child-subagent",
        lineage: { parentThreadId: "orla-main", sideChat: false },
      }),
    ).toBe(false);
    expect(
      isOrlaPersonaThread({
        id: "other-side-chat",
        lineage: { parentThreadId: "client-thread", sideChat: true },
      }),
    ).toBe(false);
  });
});
