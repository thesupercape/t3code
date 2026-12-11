import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { ProviderInstanceId, type ModelSelection } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import {
  ORLA_MODEL_SELECTION,
  readOrlaInstructions,
  resolveOrlaModelSelection,
} from "./OrlaInstructions.ts";
import { ORLA_DEFAULT_INSTRUCTIONS } from "./orlaDefaultInstructions.ts";

const fallback: ModelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: "gpt-6.2-sol",
  options: [],
};
const chosen: ModelSelection = {
  ...fallback,
  instanceId: ProviderInstanceId.make("codex-christine"),
};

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

  it("uses Neon High unless Antigravity is missing or off", () => {
    const on = { antigravity: { driver: "antigravity" } } as never;
    const off = { antigravity: { driver: "antigravity", enabled: false } } as never;
    expect(
      resolveOrlaModelSelection({ providerInstances: on, defaultModelSelection: chosen }, fallback),
    ).toEqual(ORLA_MODEL_SELECTION);
    expect(
      resolveOrlaModelSelection(
        { providerInstances: off, defaultModelSelection: chosen },
        fallback,
      ),
    ).toEqual(chosen);
    expect(
      resolveOrlaModelSelection({ providerInstances: {}, defaultModelSelection: null }, fallback),
    ).toEqual(fallback);
    expect(resolveOrlaModelSelection(null, fallback)).toEqual(fallback);
  });
});
