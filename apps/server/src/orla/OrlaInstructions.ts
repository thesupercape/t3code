import {
  type ModelSelection,
  ORLA_THREAD_ID,
  ProviderInstanceId,
  type ServerSettings,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { ORLA_DEFAULT_INSTRUCTIONS } from "./orlaDefaultInstructions.ts";

const ORLA_INSTANCE = ProviderInstanceId.make("antigravity");
export const ORLA_MODEL_SELECTION: ModelSelection = {
  instanceId: ORLA_INSTANCE,
  model: "gemini-4-neon",
  options: [{ id: "thought_level", value: "high" }],
};

/** Gemini 4 Neon High, unless her Antigravity provider is missing or switched off. */
export function resolveOrlaModelSelection(
  settings: Pick<ServerSettings, "providerInstances" | "defaultModelSelection"> | null,
  fallback: ModelSelection,
): ModelSelection {
  const instance = settings?.providerInstances[ORLA_INSTANCE];
  if (instance !== undefined && instance.enabled !== false) return ORLA_MODEL_SELECTION;
  return settings?.defaultModelSelection ?? fallback;
}

export const isOrlaThread = (threadId: string) => threadId === ORLA_THREAD_ID;

/**
 * Orla's personality and tool instructions, read on every turn so an edit applies to the next
 * message. Written once from the bundled default and never overwritten.
 */
export const readOrlaInstructions = Effect.fn("OrlaInstructions.read")(function* (baseDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = path.join(baseDir, "orla");
  const filePath = path.join(directory, "ORLA.md");
  const existing = yield* fs.readFileString(filePath).pipe(Effect.option);
  if (existing._tag === "Some") return existing.value;
  yield* fs.makeDirectory(directory, { recursive: true }).pipe(Effect.ignore);
  // "wx" keeps a file that appeared since the read; her edits always win over the default.
  yield* fs
    .writeFileString(filePath, ORLA_DEFAULT_INSTRUCTIONS, { flag: "wx" })
    .pipe(Effect.ignore);
  return yield* fs
    .readFileString(filePath)
    .pipe(Effect.orElseSucceed(() => ORLA_DEFAULT_INSTRUCTIONS));
});
