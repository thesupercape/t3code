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

/** Gemini 4 Neon High, or null when her Antigravity provider is missing or switched off. */
export function resolveOrlaModelSelection(
  settings: Pick<ServerSettings, "providerInstances"> | null,
): ModelSelection | null {
  const instance = settings?.providerInstances[ORLA_INSTANCE];
  return instance !== undefined && instance.enabled !== false ? ORLA_MODEL_SELECTION : null;
}

/** Her Workroom is the project rooted at the folder named exactly `Codex_Workroom`. */
export const isOrlaWorkroom = (workspaceRoot: string) =>
  /(^|[\\/])Codex_Workroom[\\/]?$/u.test(workspaceRoot);

export const isOrlaThread = (threadId: string) => threadId === ORLA_THREAD_ID;

export interface OrlaThreadIdentity {
  readonly id: string;
  readonly lineage?:
    | {
        readonly parentThreadId?: string | null | undefined;
        readonly sideChat?: boolean | undefined;
      }
    | null
    | undefined;
}

export const isOrlaSideQuestThread = (thread: OrlaThreadIdentity) =>
  thread.lineage?.sideChat === true && thread.lineage.parentThreadId === ORLA_THREAD_ID;

export const isOrlaPersonaThread = (thread: OrlaThreadIdentity) =>
  isOrlaThread(thread.id) || isOrlaSideQuestThread(thread);

export const ORLA_SIDE_QUEST_INSTRUCTIONS = [
  "## Side Quest Focus",
  "- This is an **Orla Side Quest**: a focused side chat for one specific detour or issue so Christine's main Orla pipeline stays calm and uncluttered.",
  "- To Christine, you are still Orla. Use her exact voice and rules above, manage subagents as needed, verify real evidence, and follow this single topic through to completion here.",
].join("\n");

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
