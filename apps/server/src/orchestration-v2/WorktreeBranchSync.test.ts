import { assert, it } from "@effect/vitest";
import {
  ThreadId,
  type OrchestrationV2AppThread,
  type OrchestrationV2ServerCommand,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Stream from "effect/Stream";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as ProjectionStore from "./ProjectionStore.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ThreadManagement from "./ThreadManagementService.ts";
import * as WorktreeBranchSync from "./WorktreeBranchSync.ts";

it.effect.each([true])(
  "reconciles shared worktree branches without changing root checkouts or detached HEADs, conflict=%s",
  (conflict) => {
    const reconciled = Deferred.makeUnsafe<void>();
    const commands: OrchestrationV2ServerCommand[] = [];
    let linkResolutions = 0;
    const now = DateTime.makeUnsafe("2026-12-17T00:00:00.000Z");
    const thread = (
      id: string,
      branch: string,
      worktreePath: string | null,
      overrides: { readonly updatedAt?: DateTime.Utc; readonly archivedAt?: DateTime.Utc } = {},
    ) =>
      ({
        id: ThreadId.make(id),
        branch,
        worktreePath,
        updatedAt: now,
        archivedAt: null,
        deletedAt: null,
        ...overrides,
      }) as OrchestrationV2AppThread;
    const threads = [
      thread("generated", "t3/unify-converter-branches", "/worktree", {
        updatedAt: DateTime.add(now, { minutes: 1 }),
      }),
      thread("shared", "t3/bfc349ae", "/link/worktree"),
      thread("current", "union", "/worktree"),
      thread("root", "main", null),
      thread("other", "feature", "/other"),
      thread("archived", "t3/bfc349ae", "/worktree", { archivedAt: now }),
    ];
    return Effect.gen(function* () {
      yield* Layer.build(
        WorktreeBranchSync.layerWith({
          currentBranch: () => Effect.succeed("union"),
          branchChanges: Stream.fromIterable([null, "t3/bfc349ae", "union"]).pipe(
            Stream.map((refName) => ({ cwd: "/worktree", refName })),
            Stream.ensuring(Deferred.succeed(reconciled, undefined)),
          ),
        }),
      );
      yield* Deferred.await(reconciled);
      assert.deepEqual(
        commands.map((command) => {
          assert.equal(command.type, "thread.metadata.update");
          if (command.type !== "thread.metadata.update") throw new Error("Unexpected command");
          return [
            command.threadId,
            command.branch,
            command.expectedBranch,
            command.expectedWorktreePath,
          ];
        }),
        [
          ["shared", "union", "t3/bfc349ae", "/link/worktree"],
          ["generated", "union", "t3/unify-converter-branches", "/worktree"],
          ["archived", "union", "t3/bfc349ae", "/worktree"],
        ],
      );
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          FileSystem.layerNoop({
            // The link is retargeted to /worktree after the first event resolves it.
            realPath: (path) =>
              Effect.succeed(
                path === "/link/worktree"
                  ? linkResolutions++ === 0
                    ? "/elsewhere"
                    : "/worktree"
                  : path,
              ),
          }),
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getThreadWorktreePaths: () =>
              Effect.succeed(
                threads.flatMap((row) =>
                  row.worktreePath === null
                    ? []
                    : [{ threadId: row.id, worktreePath: row.worktreePath }],
                ),
              ),
            findThread: (threadId) =>
              Effect.succeed(threads.find((row) => row.id === threadId) ?? null),
          }),
          Layer.mock(ThreadManagement.ThreadManagementService)({
            dispatch: (command) =>
              Effect.gen(function* () {
                commands.push(command);
                if (
                  command.type === "thread.metadata.update" &&
                  command.threadId === ThreadId.make("generated") &&
                  conflict
                ) {
                  return yield* new Orchestrator.OrchestratorDispatchError({
                    commandId: command.commandId,
                    commandType: command.type,
                    cause: "Thread moved before branch metadata could be applied.",
                  });
                }
                return { sequence: commands.length, storedEvents: [] };
              }),
          }),
        ),
      ),
    );
  },
);
