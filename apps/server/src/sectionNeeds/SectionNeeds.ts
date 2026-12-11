import {
  ClaudeSettings,
  ProviderInstanceId,
  type SectionNeedsRequest,
  SectionNeedsView,
  ThreadId,
} from "@t3tools/contracts";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import { toJsonSchemaObject } from "@t3tools/provider-core/server/textGenerationUtils";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import * as ServerConfig from "../config.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import {
  hasClaudeManagedMcpConfig,
  makeClaudeEnvironment,
} from "../provider/Drivers/ClaudeHome.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  buildSectionNeedsPrompt,
  finalizeItems,
  recentMessages,
  SECTION_NEEDS_MESSAGES_PER_CHAT,
  SectionNeedsOutput,
  selectSectionThreads,
  shouldRegenerate,
} from "./sectionNeedsLogic.ts";

/** Claude Haiku on Christine's own Claude account reads the section; nothing else runs. */
const SECTION_NEEDS_MODEL = "claude-haiku-5-5";
const CLAUDE_INSTANCE = ProviderInstanceId.make("claudeAgent");
const CLAUDE_TIMEOUT = "120 seconds";
/** A failed read is not tried again this soon unless she presses refresh. */
const FAILURE_RETRY_MS = 2 * 60_000;
/** Sections read at once, so opening many clients cannot start a pile of Claude runs. */
const CLAUDE_CONCURRENCY = 2;

export class SectionNeeds extends Context.Service<
  SectionNeeds,
  { readonly view: (input: SectionNeedsRequest) => Effect.Effect<SectionNeedsView> }
>()("t3/sectionNeeds/SectionNeeds") {}

const CachedView = Schema.Struct({
  view: SectionNeedsView,
  generatedAt: Schema.NullOr(Schema.Number),
});
type CachedView = typeof CachedView.Type;
const decodeCached = Schema.decodeUnknownEffect(Schema.fromJsonString(CachedView));
const encodeCached = Schema.encodeEffect(Schema.fromJsonString(CachedView));
const decodeClaudeSettings = Schema.decodeUnknownSync(ClaudeSettings);
const decodeOutput = Schema.decodeUnknownEffect(SectionNeedsOutput);
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const ClaudeResult = Schema.Union([
  Schema.Struct({ structured_output: Schema.Unknown }),
  Schema.Array(
    Schema.Struct({
      type: Schema.String,
      structured_output: Schema.optionalKey(Schema.Unknown),
      is_error: Schema.optionalKey(Schema.Boolean),
      result: Schema.optionalKey(Schema.String),
    }),
  ),
]);
const decodeClaudeResult = Schema.decodeUnknownEffect(Schema.fromJsonString(ClaudeResult));

class SectionNeedsFailure extends Schema.TaggedError<SectionNeedsFailure>()("SectionNeedsFailure", {
  detail: Schema.String,
}) {}

const isSectionNeedsFailure = Schema.is(SectionNeedsFailure);

const failureMessage = (cause: Cause.Cause<unknown>) => {
  const error = Cause.squash(cause);
  const text = isSectionNeedsFailure(error)
    ? error.detail
    : error instanceof Error
      ? error.message
      : String(error);
  const line = text
    .split("\n")
    .map((entry) => entry.trim())
    .findLast((entry) => entry.length > 0);
  return (line ?? "The list could not be refreshed.").slice(0, 200);
};

export const makeSectionNeeds = Effect.fn("SectionNeeds.make")(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const settings = yield* ServerSettings.ServerSettingsService;
  const config = yield* ServerConfig.ServerConfig;
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const cacheDir = path.join(config.stateDir, "section-needs");
  const workingDirectory = path.join(config.providerStatusCacheDir, "claude-section-needs");
  const memory = new Map<string, CachedView>();
  const inFlight = new Map<string, Deferred.Deferred<SectionNeedsView>>();
  const failures = new Map<string, { readonly at: number; readonly view: SectionNeedsView }>();
  const claudeRuns = yield* Semaphore.make(CLAUDE_CONCURRENCY);
  const outputSchema = yield* encodeJson(toJsonSchemaObject(SectionNeedsOutput)).pipe(Effect.orDie);

  const cacheKey = (input: SectionNeedsRequest) => `${input.projectId}:${input.sectionId}`;
  const cachePath = (input: SectionNeedsRequest) =>
    path.join(cacheDir, `${encodeURIComponent(cacheKey(input))}.json`);

  const readCached = Effect.fn("SectionNeeds.readCached")(function* (input: SectionNeedsRequest) {
    const key = cacheKey(input);
    const held = memory.get(key);
    if (held) return held;
    const stored = yield* fs
      .readFileString(cachePath(input))
      .pipe(Effect.flatMap(decodeCached), Effect.option);
    if (Option.isSome(stored)) memory.set(key, stored.value);
    return Option.getOrNull(stored);
  });

  const writeCached = Effect.fn("SectionNeeds.writeCached")(function* (
    input: SectionNeedsRequest,
    cached: CachedView,
  ) {
    memory.set(cacheKey(input), cached);
    yield* fs.makeDirectory(cacheDir, { recursive: true }).pipe(Effect.ignore);
    yield* encodeCached(cached).pipe(
      Effect.flatMap((contents) => fs.writeFileString(cachePath(input), contents)),
      Effect.ignore,
    );
  });

  const projectSections = Effect.fn("SectionNeeds.projectSections")(function* (
    input: SectionNeedsRequest,
  ) {
    const shell = yield* projects.getShell(input.projectId).pipe(Effect.option);
    return (Option.isSome(shell) ? Option.getOrUndefined(shell.value)?.sections : undefined) ?? [];
  });

  const runClaude = Effect.fn("SectionNeeds.runClaude")(function* (prompt: string) {
    const serverSettings = yield* settings.getSettings.pipe(
      Effect.mapError(() => new SectionNeedsFailure({ detail: "Settings are unavailable." })),
    );
    const claudeSettings = decodeClaudeSettings(
      serverSettings.providerInstances[CLAUDE_INSTANCE]?.config ?? {},
    );
    const environment = yield* makeClaudeEnvironment(claudeSettings);
    yield* fs.makeDirectory(workingDirectory, { recursive: true }).pipe(Effect.ignore);
    const managedMcpConfig = yield* hasClaudeManagedMcpConfig().pipe(
      Effect.orElseSucceed(() => false),
    );
    const spawn = yield* resolveSpawnCommand(
      claudeSettings.binaryPath || "claude",
      [
        "-p",
        "--output-format",
        "json",
        "--json-schema",
        outputSchema,
        "--model",
        SECTION_NEEDS_MODEL,
        "--settings",
        '{"disableAllHooks":true}',
        "--tools",
        "",
        "--disable-slash-commands",
        "--no-session-persistence",
        ...(managedMcpConfig ? [] : ["--strict-mcp-config"]),
        "--permission-mode",
        "dontAsk",
      ],
      { env: environment },
    );
    const child = yield* spawner
      .spawn(
        ChildProcess.make(spawn.command, spawn.args, {
          env: environment,
          cwd: workingDirectory,
          shell: spawn.shell,
          stdin: { stream: Stream.encodeText(Stream.make(prompt)) },
          forceKillAfter: "1 second",
        }),
      )
      .pipe(
        Effect.mapError(
          (cause) => new SectionNeedsFailure({ detail: `Claude could not start: ${cause}` }),
        ),
      );
    const collect = <E>(stream: Stream.Stream<Uint8Array, E>) =>
      stream.pipe(
        Stream.decodeText(),
        Stream.runFold(
          () => "",
          (acc, chunk) => acc + chunk,
        ),
        Effect.mapError(() => new SectionNeedsFailure({ detail: "Claude output was lost." })),
      );
    const [stdout, stderr, exitCode] = yield* Effect.all(
      [
        collect(child.stdout),
        collect(child.stderr),
        child.exitCode.pipe(
          Effect.mapError(() => new SectionNeedsFailure({ detail: "Claude did not finish." })),
        ),
      ],
      { concurrency: "unbounded" },
    );
    if (exitCode !== 0) {
      const detail = (stderr.trim() || stdout.trim()).slice(-400);
      return yield* new SectionNeedsFailure({
        detail: detail.length > 0 ? detail : `Claude exited with code ${exitCode}.`,
      });
    }
    const result = yield* decodeClaudeResult(stdout).pipe(
      Effect.mapError(
        () => new SectionNeedsFailure({ detail: "Claude returned something unexpected." }),
      ),
    );
    const envelope = Array.isArray(result)
      ? result.findLast((message) => message.type === "result")
      : result;
    if (envelope && "is_error" in envelope && envelope.is_error)
      return yield* new SectionNeedsFailure({
        detail: envelope.result ?? "Claude reported an error.",
      });
    return yield* decodeOutput(envelope?.structured_output).pipe(
      Effect.mapError(
        () => new SectionNeedsFailure({ detail: "Claude returned an unreadable list." }),
      ),
    );
  });

  const generate = Effect.fn("SectionNeeds.generate")(function* (
    input: SectionNeedsRequest,
    previous: CachedView | null,
  ) {
    const now = yield* DateTime.now;
    const sections = yield* projectSections(input);
    const name = sections.find((entry) => entry.id === input.sectionId)?.name ?? "this client";
    const base: SectionNeedsView = {
      projectId: input.projectId,
      sectionId: input.sectionId,
      sectionName: name,
      items: previous?.view.items ?? [],
      updatedAt: previous?.view.updatedAt ?? null,
      error: null,
    };
    const attempt = Effect.gen(function* () {
      const snapshot = yield* threads.getShellSnapshot({ projectId: input.projectId });
      const chats = selectSectionThreads(snapshot.threads, input.sectionId, sections);
      if (chats.length === 0) return { items: [] as const };
      const prompt = buildSectionNeedsPrompt({
        sectionName: name,
        now: DateTime.toEpochMillis(now),
        chats: yield* Effect.forEach(
          chats,
          (chat) =>
            threads
              .getThreadRecords(ThreadId.make(chat.id), ["messages"], {
                messageRoles: ["user", "assistant"],
                recentMessageLimit: SECTION_NEEDS_MESSAGES_PER_CHAT * 2,
              })
              .pipe(
                Effect.map((records) => ({
                  threadId: chat.id,
                  title: chat.title,
                  status: chat.status,
                  pendingQuestion: chat.pendingRuntimeRequest?.text ?? null,
                  followUp: chat.followUpAt != null,
                  messages: recentMessages(records.messages),
                })),
              ),
          { concurrency: 4 },
        ),
      });
      const output = yield* runClaude(prompt);
      return { items: finalizeItems(output, chats) };
    }).pipe(
      Effect.timeout(CLAUDE_TIMEOUT),
      Effect.scoped,
      claudeRuns.withPermits(1),
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path),
    );
    const outcome = yield* Effect.exit(attempt);
    if (outcome._tag === "Success")
      return {
        ok: true as const,
        cached: {
          view: { ...base, items: outcome.value.items, updatedAt: DateTime.formatIso(now) },
          generatedAt: DateTime.toEpochMillis(now),
        } satisfies CachedView,
      };
    yield* Effect.logWarning("section needs refresh failed").pipe(
      Effect.annotateLogs({ sectionId: input.sectionId, cause: Cause.pretty(outcome.cause) }),
    );
    return { ok: false as const, view: { ...base, error: failureMessage(outcome.cause) } };
  });

  const view = Effect.fn("SectionNeeds.view")(function* (input: SectionNeedsRequest) {
    const key = cacheKey(input);
    const cached = yield* readCached(input);
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    if (cached && !shouldRegenerate(input.refresh, cached.generatedAt, now)) {
      return cached.view;
    }
    const failed = failures.get(key);
    if (failed && input.refresh !== "manual" && now - failed.at < FAILURE_RETRY_MS)
      return failed.view;
    const running = inFlight.get(key);
    if (running) return yield* Deferred.await(running);
    const pending = yield* Deferred.make<SectionNeedsView>();
    inFlight.set(key, pending);
    const interrupted: SectionNeedsView = cached?.view ?? {
      projectId: input.projectId,
      sectionId: input.sectionId,
      sectionName: "this client",
      items: [],
      updatedAt: null,
      error: "The list could not be refreshed.",
    };
    return yield* Effect.gen(function* () {
      const next = yield* generate(input, cached);
      if (!next.ok) {
        // Only a good read is kept as the cache; a failure is remembered just long enough to pace retries.
        failures.set(key, { at: now, view: next.view });
        return next.view;
      }
      failures.delete(key);
      yield* writeCached(input, next.cached);
      return next.cached.view;
    }).pipe(
      // Waiters are released however this ends, including when the asking client goes away.
      Effect.onExit((exit) =>
        Effect.andThen(
          Effect.sync(() => inFlight.delete(key)),
          Deferred.succeed(pending, exit._tag === "Success" ? exit.value : interrupted),
        ),
      ),
    );
  });

  return SectionNeeds.of({ view });
});
