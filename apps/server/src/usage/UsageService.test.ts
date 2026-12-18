// oxlint-disable effecttsgo/node-builtin-import -- real transcript trees are seeded on disk outside the service file system
import * as AntigravityUsage from "../provider/Drivers/AntigravityUsage.ts";
import * as CursorUsageAccounts from "@t3tools/provider-cursor/server/CursorUsageAccounts";
import { MuseUsageHome } from "@t3tools/provider-muse/server";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { assert, describe, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  Environment as HostProcessEnvironment,
  HomeDirectory as HostHomeDirectory,
} from "@t3tools/shared/HostProcess";
import {
  UsageDay,
  UsageSummary as UsageSummarySchema,
  UsageReport as UsageReportSchema,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfig,
  type UsageReportInput,
  type UsageSummary,
  type UsageSummaryInput,
} from "@t3tools/contracts";
import * as Duration from "effect/Duration";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Scheduler from "effect/Scheduler";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Statement from "effect/sql/Statement";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as Tracer from "effect/Tracer";
import * as TestClock from "effect/testing/TestClock";
import { HttpClient, HttpClientResponse } from "effect/http";

import * as ServerConfig from "../config.ts";
import * as CodexUsageHistory from "./CodexUsageHistory.ts";
import * as UsageProjection from "./UsageProjection.ts";
import * as ServerSettings from "../serverSettings.ts";
import { vi } from "vite-plus/test";
import * as UsageService from "./UsageService.ts";
import { UsageScanStore } from "./usageScanStore.ts";
import { initialCodexScanState } from "./usageTranscripts.ts";

const encodeProof = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const isUsageSummary = Schema.is(UsageSummarySchema);
const isUsageReport = Schema.is(UsageReportSchema);

function claudeLine(
  id: number,
  outputTokens: number,
  model = "claude-fable-5",
  sessionId = "session-1",
): string {
  return `${JSON.stringify({
    type: "assistant",
    timestamp: "2026-08-01T10:00:00Z",
    requestId: `req_${id}`,
    sessionId,
    message: {
      id: `msg_${id}`,
      model,
      usage: { input_tokens: 10, output_tokens: outputTokens },
    },
  })}\n`;
}

function codexTranscript(sessionId: string, outputTokens: number, turnId?: string): string {
  return [
    JSON.stringify({
      type: "session_meta",
      timestamp: "2026-08-01T10:00:00Z",
      payload: { type: "session_meta", id: sessionId },
    }),
    JSON.stringify({
      type: "turn_context",
      timestamp: "2026-08-01T10:00:01Z",
      payload: {
        type: "turn_context",
        model: "gpt-5.6-sol",
        ...(turnId === undefined ? {} : { turn_id: turnId }),
      },
    }),
    JSON.stringify({
      type: "event_msg",
      timestamp: "2026-08-01T10:00:02Z",
      payload: {
        type: "token_count",
        info: {
          last_token_usage: {
            input_tokens: 10,
            cached_input_tokens: 0,
            cache_write_input_tokens: 0,
            output_tokens: outputTokens,
            reasoning_output_tokens: 0,
          },
        },
      },
    }),
  ].join("\n");
}

const COPY_RATES = {
  "claude-fable-5": {
    input_cost_per_token: 1e-5,
    output_cost_per_token: 5e-5,
    cache_read_input_token_cost: 1e-6,
    cache_creation_input_token_cost: 1.25e-5,
  },
};

const WINDOW: UsageSummaryInput = {
  timeZone: "UTC",
  sinceDay: UsageDay.make("2026-07-31"),
  untilDay: UsageDay.make("2026-08-02"),
};

const setup = Effect.gen(function* () {
  const home = yield* Effect.promise(() =>
    NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "usage-service-test-")),
  );
  yield* Effect.addFinalizer(() =>
    Effect.promise(() => NodeFSP.rm(home, { recursive: true, force: true })),
  );
  const transcriptDir = NodePath.join(home, "claude", "projects", "proj");
  yield* Effect.promise(() => NodeFSP.mkdir(transcriptDir, { recursive: true }));
  return {
    home,
    transcript: NodePath.join(transcriptDir, "session.jsonl"),
    settings: {
      providerInstances: {
        claudeAgent: {
          driver: ProviderDriverKind.make("claudeAgent"),
          config: { homePath: NodePath.join(home, "claude") },
        },
        codex: {
          driver: ProviderDriverKind.make("codex"),
          config: { homePath: NodePath.join(home, "codex") },
        },
      },
    },
  };
});

const serviceLayers = (input: {
  readonly prefix: string;
  readonly home: string;
  readonly configBaseDir?: string;
  readonly settings: Parameters<typeof ServerSettings.layerTest>[0];
  readonly grantUsageAccess?: boolean;
  readonly onRatesFetch?: () => void;
  readonly neverRates?: boolean;
  /** Defaults to an unavailable price document. */
  readonly ratesDocument?: unknown;
  readonly ratesResponse?: () => Response;
}) =>
  ServerConfig.layerTest(process.cwd(), input.configBaseDir ?? { prefix: input.prefix }).pipe(
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    Layer.provideMerge(Layer.succeed(HostHomeDirectory, input.home)),
    Layer.provideMerge(Layer.mock(AntigravityUsage.AntigravityUsage)({})),
    Layer.provideMerge(Layer.mock(CursorUsageAccounts.CursorUsageAccounts)({})),
    Layer.provideMerge(
      Layer.succeed(MuseUsageHome.MuseUsageHome, { resolve: () => Effect.succeedNone }),
    ),
    Layer.provideMerge(
      ServerSettings.layerTest({
        ...input.settings,
        providerInstances: Object.fromEntries(
          Object.entries(input.settings?.providerInstances ?? {}).map(([id, instance]) => [
            id,
            input.grantUsageAccess === false || instance === undefined
              ? instance
              : { ...instance, usageAccess: instance.usageAccess ?? ("allowed" as const) },
          ]),
        ),
      }),
    ),
    Layer.provideMerge(
      Layer.succeed(CodexUsageHistory.CodexUsageHistory, {
        resolve: () => Effect.succeed(new Map()),
      }),
    ),
    Layer.provideMerge(
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) =>
          Effect.sync(() => {
            input.onRatesFetch?.();
            return HttpClientResponse.fromWeb(
              request,
              input.ratesResponse?.() ?? Response.json(input.ratesDocument ?? {}),
            );
          }).pipe(
            Effect.filterOrElse(
              () => input.neverRates !== true,
              () => Effect.never,
            ),
          ),
        ),
      ),
    ),
    Layer.provideMerge(
      Layer.succeed(HostProcessEnvironment, { GROK_HOME: NodePath.join(input.home, "grok") }),
    ),
  );

function totalOutputTokens(summary: { buckets: readonly { totals: { outputTokens: number } }[] }) {
  return summary.buckets.reduce((sum, bucket) => sum + bucket.totals.outputTokens, 0);
}

const encodeUnknownJsonString = Schema.encodeSync(Schema.fromJsonString(Schema.Unknown));
const seedCodexHistory = (input: {
  id: string;
  sessionId?: string;
  options?: readonly { id: string; value: string | boolean }[];
}) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const { id } = input;
    const selection = {
      instanceId: "codex",
      model: "gpt-6-astra",
      options: input.options ?? [{ id: "serviceTier", value: "priority" }],
    };
    const run = {
      id: `run-${id}`,
      activeAttemptId: `attempt-${id}`,
      status: "running",
      modelSelection: selection,
    };
    yield* sql`INSERT INTO orchestration_v2_projection_run_attempts ${sql.insert({
      attempt_id: run.activeAttemptId,
      thread_id: `thread-${id}`,
      run_id: run.id,
      attempt_ordinal: 1,
      root_node_id: `node-${id}`,
      provider: "codex",
      provider_thread_id: `provider-thread-${id}`,
      provider_turn_id: `turn-${id}`,
      status: "completed",
      payload_json: encodeUnknownJsonString({ nativeThreadId: input.sessionId ?? "session" }),
    })}`;
    yield* sql`INSERT INTO orchestration_v2_projection_provider_turns ${sql.insert({
      provider_turn_id: `turn-${id}`,
      thread_id: `thread-${id}`,
      provider_thread_id: `provider-thread-${id}`,
      node_id: `node-${id}`,
      run_attempt_id: run.activeAttemptId,
      ordinal: 1,
      status: "completed",
      payload_json: encodeUnknownJsonString({
        nativeTurnRef: { driver: "codex", nativeId: id, strength: "strong" },
      }),
    })}`;
    const changedSelection = {
      ...selection,
      options: [{ id: "serviceTier", value: "ultrafast" }],
    };
    // These selections disagree so reading the current projection or the wrong event is visible.
    yield* sql`INSERT INTO orchestration_v2_projection_runs ${sql.insert({
      run_id: run.id,
      thread_id: `thread-${id}`,
      ordinal: 1,
      provider: "codex",
      provider_thread_id: `provider-thread-${id}`,
      status: "completed",
      requested_at: "2026-08-01T10:00:00Z",
      payload_json: encodeUnknownJsonString({
        ...run,
        status: "completed",
        modelSelection: { ...selection, options: [] },
      }),
    })}`;
    for (const [index, payload] of [
      { ...run, activeAttemptId: "earlier-attempt", modelSelection: changedSelection },
      { ...run, status: "queued", modelSelection: changedSelection },
      run,
      { ...run, modelSelection: changedSelection },
    ].entries()) {
      yield* sql`INSERT INTO orchestration_events ${sql.insert({
        event_id: `event-${id}-${index}`,
        aggregate_kind: "thread",
        stream_id: `thread-${id}`,
        stream_version: index + 1,
        event_type: "run.updated",
        occurred_at: "2026-08-01T10:00:00Z",
        actor_kind: "system",
        metadata_json: "{}",
        application_event_version: 2,
        payload_json: encodeUnknownJsonString(payload),
      })}`;
    }
  });

describe("Codex usage history", () => {
  const historyLayer = CodexUsageHistory.layer.pipe(Layer.provideMerge(Sqlite.layerMemory));
  const request = (nativeTurnId: string) => ({
    sessionId: "session",
    nativeTurnId,
    model: "gpt-6-astra",
  });

  it.effect("resolves a batch from each attempt's first running selection", () =>
    Effect.gen(function* () {
      yield* seedCodexHistory({ id: "fast" });
      yield* seedCodexHistory({
        id: "ultrafast",
        options: [{ id: "serviceTier", value: "ultrafast" }],
      });
      yield* seedCodexHistory({ id: "legacy-option", options: [{ id: "fastMode", value: true }] });
      yield* seedCodexHistory({ id: "standard", options: [] });
      yield* seedCodexHistory({ id: "missing-first" });
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        UPDATE orchestration_events
        SET payload_json = json_remove(payload_json, '$.modelSelection')
        WHERE event_id = 'event-missing-first-2'
      `;
      const requests = [
        "fast",
        "ultrafast",
        "legacy-option",
        "standard",
        "fast",
        "missing-first",
      ].map(request);
      const history = yield* CodexUsageHistory.CodexUsageHistory;
      const statements: Array<readonly [string, ReadonlyArray<unknown>]> = [];
      const resolved = yield* history.resolve(requests).pipe(
        Effect.provideService(Statement.CurrentTransformer, (statement) => {
          statements.push(statement.compile());
          return Effect.succeed(statement);
        }),
      );
      assert.strictEqual(resolved.size, requests.length - 1);
      assert.deepStrictEqual(
        requests.map((item) => resolved.get(item)),
        ["fast", "ultrafast", "fast", "standard", "fast", undefined],
      );
      assert.strictEqual(statements.length, 1);
      const [query, params] = statements[0]!;
      const plan = (yield* sql.unsafe<{ readonly detail: string }>(
        `EXPLAIN QUERY PLAN ${query}`,
        params,
      ))
        .map((row) => row.detail)
        .join("\n");
      assert.notInclude(plan, "CORRELATED SCALAR SUBQUERY");
      assert.match(
        plan,
        /SEARCH event USING INDEX orchestration_events_v2_run_updated_idx \(stream_id=\?\)/,
      );
    }).pipe(Effect.provide(historyLayer)),
  );
});

describe("UsageService", () => {
  it.live.each([false, true])(
    "retains reconciled Codex usage and diagnostics through restart and repair, with old cache %s",
    (oldCache) =>
      Effect.gen(function* () {
        const { home, settings } = yield* setup;
        const configBaseDir = NodePath.join(home, "reconciled-state");
        const dir = NodePath.join(home, "codex", "sessions");
        const transcript = NodePath.join(dir, "rollout.jsonl");
        const counter = (input: number, output: number, totalInput: number, totalOutput: number) =>
          JSON.stringify({
            type: "event_msg",
            timestamp: "2026-08-01T10:00:02Z",
            payload: {
              type: "token_count",
              info: {
                last_token_usage: { input_tokens: input, output_tokens: output },
                total_token_usage: { input_tokens: totalInput, output_tokens: totalOutput },
              },
            },
          });
        const prefix =
          [
            JSON.stringify({ type: "session_meta", payload: { id: "native-run" } }),
            JSON.stringify({
              type: "turn_context",
              payload: { model: "gpt-6-astra", turn_id: "native-turn" },
            }),
            counter(100, 20, 100, 20),
            counter(20, 5, 100, 20),
          ].join("\n") + "\n";
        yield* Effect.promise(async () => {
          await NodeFSP.mkdir(dir, { recursive: true });
          await NodeFSP.writeFile(transcript, prefix + counter(10, 2, 130, 28) + "\n");
        });
        const layers = serviceLayers({ prefix: "reconciled-codex", home, settings, configBaseDir });
        const input: UsageSummaryInput = { ...WINDOW, providers: ["codex"], groupBy: "run" };
        if (oldCache) {
          const config = yield* ServerConfig.ServerConfig.pipe(Effect.provide(layers));
          const stats = yield* Effect.promise(() => NodeFSP.stat(transcript));
          yield* Effect.promise(() => NodeFSP.mkdir(config.stateDir, { recursive: true }));
          const store = UsageScanStore.open(
            NodePath.join(config.stateDir, "usage-scan-cache.sqlite"),
          );
          store.set(yield* Effect.promise(() => NodeFSP.realpath(transcript)), {
            provider: "codex",
            size: stats.size,
            mtimeMs: stats.mtimeMs,
            codexState: initialCodexScanState(),
            records: [
              {
                provider: "codex",
                model: "gpt-6-astra",
                sessionId: "native-run",
                timestampMs: Date.parse("2026-08-01T10:00:02Z"),
                totals: {
                  uncachedInputTokens: 1,
                  cachedInputTokens: 0,
                  cacheCreationTokens: 0,
                  outputTokens: 999,
                  reasoningTokens: 0,
                },
                reportedCostUsd: null,
                dedupeKey: "old-parser",
              },
            ],
          });
          store.writeFlag("codexRecoveryAndClaudeAdvisorsAndCacheTtlV12", "2026-11-12T00:00:00Z");
          store.close();
        }
        const first = yield* UsageService.make.pipe(Effect.provide(layers));
        const cold = yield* first.readSummary(input);
        assert.strictEqual(totalOutputTokens(cold), 20);
        assert.strictEqual(
          cold.sources.find((source) => source.fingerprint.provider === "codex")?.malformedRecords,
          1,
        );
        const restarted = yield* UsageService.make.pipe(Effect.provide(layers));
        const warm = yield* restarted.readSummary(input);
        assert.strictEqual(totalOutputTokens(warm), 20);
        assert.strictEqual(
          warm.sources.find((source) => source.fingerprint.provider === "codex")?.status,
          "partial",
        );
        assert.strictEqual(warm.buckets[0]?.runId, "native-run");
        yield* Effect.promise(() =>
          NodeFSP.writeFile(transcript, prefix + counter(10, 2, 110, 22) + "\n"),
        );
        const repaired = yield* restarted.readSummary({ ...input, refresh: true });
        assert.strictEqual(totalOutputTokens(repaired), 22);
        const source = repaired.sources.find((source) => source.fingerprint.provider === "codex");
        assert.strictEqual(source?.malformedRecords, 0);
        assert.strictEqual(source?.status, "ok");
      }).pipe(Effect.scoped),
  );

  it.live("keeps the contract-7 request and response consumed by Otis", () =>
    Effect.gen(function* () {
      const { home, settings, transcript } = yield* setup;
      yield* Effect.promise(() => NodeFSP.writeFile(transcript, claudeLine(1, 5)));
      const service = yield* UsageService.make.pipe(
        Effect.provide(serviceLayers({ prefix: "usage-contract-seven", home, settings })),
      );
      const summary = yield* service.readSummary({
        ...WINDOW,
        clientContractVersion: 7,
        resolution: "day",
        groupBy: "model",
        includeQuotaHistory: false,
        includeRepeatedInput: false,
      });
      assert.strictEqual(summary.contractVersion, 7);
      assert.strictEqual(isUsageSummary(summary), true);
      assert.strictEqual(
        summary.buckets.some((bucket) => bucket.provider === "claude"),
        true,
      );
      const report = yield* service.readReport({ ...WINDOW, mode: "overview", refresh: false });
      assert.strictEqual(report.mode, "overview");
      assert.strictEqual(isUsageReport(report), true);
    }).pipe(Effect.scoped),
  );

  it.live("counts default-home Claude logs only after usage access is granted", () =>
    Effect.gen(function* () {
      const { home, settings } = yield* setup;
      const directory = NodePath.join(home, ".claude", "projects", "external-project");
      yield* Effect.promise(() => NodeFSP.mkdir(directory, { recursive: true }));
      yield* Effect.promise(() =>
        NodeFSP.writeFile(
          NodePath.join(directory, "external-session.jsonl"),
          claudeLine(1, 5) + claudeLine(1, 5) + claudeLine(2, 99, "<synthetic>"),
        ),
      );
      const layers = serviceLayers({
        prefix: "usage-default-claude-home",
        home,
        grantUsageAccess: false,
        settings: {
          ...settings,
          providerInstances: {
            ...settings.providerInstances,
            [ProviderInstanceId.make("claudeAgent")]: {
              driver: ProviderDriverKind.make("claudeAgent"),
              enabled: true,
              config: {},
            },
          },
          usagePriceOverrides: {
            "claude-fable-5": { inputCostPerMillionTokens: 2, outputCostPerMillionTokens: 8 },
          },
        },
      });
      yield* Effect.gen(function* () {
        const service = yield* UsageService.make;
        const settingsService = yield* ServerSettings.ServerSettingsService;
        const request = { ...WINDOW, providers: ["claude"] as const };
        const unasked = yield* service.readSummary(request);
        assert.deepEqual(unasked.buckets, []);
        assert.isTrue(
          unasked.accessRequests?.some((request) => request.instanceId === "claudeAgent"),
        );
        yield* settingsService.updateSettings({
          providerInstances: {
            [ProviderInstanceId.make("claudeAgent")]: {
              driver: ProviderDriverKind.make("claudeAgent"),
              usageAccess: "allowed",
            },
          },
        });
        for (const refresh of [true, false]) {
          const summary = yield* service.readSummary({ ...request, refresh });
          assert.strictEqual(summary.buckets.length, 1);
          if (summary.revision) {
            const unchanged = yield* service.readSummary({
              ...request,
              ifRevision: summary.revision,
            });
            assert.isTrue(unchanged.notModified);
            assert.deepEqual(unchanged.buckets, []);
          }
          assert.strictEqual(summary.buckets[0]?.provider, "claude");
          assert.strictEqual(summary.buckets[0]?.records, 1);
          assert.strictEqual(summary.buckets[0]?.totals.uncachedInputTokens, 10);
          assert.strictEqual(totalOutputTokens(summary), 5);
          assert.closeTo(summary.buckets[0]?.costUsd ?? -1, 0.00006, 1e-12);
          assert.strictEqual(
            summary.sources[0]?.fingerprint.resolvedHomePath,
            yield* Effect.promise(() => NodeFSP.realpath(NodePath.dirname(directory))),
          );
        }
      }).pipe(Effect.provide(layers));
    }).pipe(Effect.scoped),
  );

  it.live(
    "dual-reads prompts, admits a receipt-gated subscriber and independently falls back",
    () =>
      Effect.gen(function* () {
        const { settings, home } = yield* setup;
        const service = yield* UsageService.make.pipe(
          Effect.provide(serviceLayers({ prefix: "otis-prompt-subscriber", home, settings })),
        );
        const input = {
          mode: "prompts" as const,
          sinceDay: UsageDay.make("2026-08-01"),
          untilDay: UsageDay.make("2026-08-01"),
          timeZone: "UTC",
        };
        const producer = yield* service.readReport({ ...input, promptSource: "t3" }).pipe(
          Effect.provideService(UsageProjection.UsageProjection, {
            getSnapshotSequence: () => Effect.succeed({ snapshotSequence: 1 }),
            listPromptUsageMessages: () =>
              Effect.succeed([
                {
                  messageId: "synthetic",
                  threadId: "thread",
                  createdAt: "2026-08-01T10:00:00Z",
                  text: "build build",
                  textLength: 11,
                },
              ]),
          } as never),
        );
        const analytics = {
          ...producer,
          schemaVersion: 1,
          authority: "Otis:usage-analytics",
          sourceId: "t3-local",
          countingPolicy: "unicode-runs-nfkc-v1",
          status: "available",
          window: {
            ...input,
            sinceTime: "2026-08-01T00:00:00.000Z",
            untilTime: "2026-08-02T00:00:00.000Z",
          },
          coverage: { ...producer.coverage, sourceMessages: 1 },
          freshness: {
            status: "current",
            sourceObservedAt: producer.readAt,
            ageMs: 0,
            revision: 1,
          },
        };
        vi.stubEnv("T3_OTIS_USAGE_ORIGIN", "http://127.0.0.1:5197");
        vi.stubEnv("T3_OTIS_USAGE_TOKEN", "synthetic-token");
        vi.stubEnv("T3_OTIS_USAGE_MODE", "dual");
        vi.stubGlobal("fetch", async () => Response.json(analytics));
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            vi.unstubAllEnvs();
            vi.unstubAllGlobals();
          }),
        );
        let localReads = 0;
        const read = (forced = false) =>
          service.readReport({ ...input, ...(forced ? { promptSource: "t3" as const } : {}) }).pipe(
            Effect.provideService(UsageProjection.UsageProjection, {
              readPromptWordIndex: () => {
                localReads++;
                return Effect.succeed(producer);
              },
            } as never),
          );
        assert.strictEqual((yield* read()).analytics?.parity, "matched");
        assert.strictEqual(localReads, 1);
        const receipt = NodePath.join(home, "synthetic-parity.json");
        const proof = yield* encodeProof({
          schemaVersion: 1,
          reportContractVersion: 1,
          countingPolicy: "unicode-runs-nfkc-v1",
          matched: true,
          sourceDrift: false,
          windows: [{ matched: true }],
        });
        yield* Effect.promise(() => NodeFSP.writeFile(receipt, proof));
        vi.stubEnv("T3_OTIS_USAGE_MODE", "otis");
        vi.stubEnv("T3_OTIS_USAGE_PARITY_RECEIPT", receipt);
        assert.strictEqual((yield* read()).analytics?.parity, "cutover-verified");
        assert.strictEqual(localReads, 1);
        assert.isUndefined((yield* read(true)).analytics);
        assert.strictEqual(localReads, 2);
        vi.stubGlobal("fetch", async () => new Response(null, { status: 503 }));
        assert.strictEqual((yield* read()).analytics?.reason, "otis-unavailable");
        assert.strictEqual(localReads, 3);
        vi.stubGlobal("fetch", async () => Response.json(analytics));
        assert.strictEqual((yield* read()).analytics?.authority, "Otis");
        yield* Effect.promise(() => NodeFSP.unlink(receipt));
        assert.strictEqual((yield* read()).analytics?.parity, "matched");
        assert.strictEqual(localReads, 4);
      }).pipe(Effect.scoped),
  );
  it.live("reads prompt projections without fetching pricing or scanning provider history", () =>
    Effect.gen(function* () {
      const { settings, home } = yield* setup;
      let ratesFetches = 0;
      const service = yield* UsageService.make.pipe(
        Effect.provide(
          serviceLayers({
            prefix: "prompt-usage-service",
            home,
            settings,
            onRatesFetch: () => {
              ratesFetches++;
            },
          }),
        ),
      );
      const input = {
        mode: "prompts" as const,
        sinceDay: UsageDay.make("2026-08-01"),
        untilDay: UsageDay.make("2026-08-01"),
        timeZone: "UTC",
      };
      const missing = yield* service.readReport(input);
      assert.strictEqual(missing.coverage.status, "missing");
      let queries = 0;
      const report = yield* service.readReport(input).pipe(
        Effect.provideService(UsageProjection.UsageProjection, {
          getSnapshotSequence: () => Effect.succeed({ snapshotSequence: 1 }),
          listPromptUsageMessages: (bounds: { sinceTime: string; untilTime: string }) => {
            queries++;
            assert.strictEqual(bounds.sinceTime, "2026-08-01T00:00:00.000Z");
            assert.strictEqual(bounds.untilTime, "2026-08-02T00:00:00.000Z");
            return Effect.succeed([
              {
                messageId: "m",
                threadId: "t",
                createdAt: "2026-08-01T10:00:00Z",
                text: "build build",
                textLength: 11,
              },
            ]);
          },
        } as never),
      );
      assert.strictEqual(queries, 1);
      assert.strictEqual(report.totals.prompts, 1);
      assert.strictEqual(report.totals.words, 2);
      assert.strictEqual(report.coverage.status, "complete");
      assert.strictEqual(ratesFetches, 0);
      let indexedReads = 0;
      const indexed = yield* service.readReport({ ...input, keyword: "build" }).pipe(
        Effect.provideService(UsageProjection.UsageProjection, {
          readPromptWordIndex: (request: UsageReportInput) => {
            indexedReads++;
            assert.strictEqual(request.keyword, "build");
            return Effect.succeed({ ...report, keyword: { word: "build", count: 2, prompts: 1 } });
          },
          listPromptUsageMessages: () =>
            Effect.die("Legacy scan should not run when the index is present"),
        } as never),
      );
      assert.strictEqual(indexedReads, 1);
      assert.strictEqual(indexed.keyword?.count, 2);
      const indexFailure = yield* service.readReport({ ...input, keyword: "build" }).pipe(
        Effect.provideService(UsageProjection.UsageProjection, {
          readPromptWordIndex: () => Effect.die("Fixture index unavailable"),
        } as never),
      );
      assert.strictEqual(indexFailure.coverage.status, "missing");
      assert.isUndefined(indexFailure.keyword);
      assert.include(indexFailure.coverage.reasons, "projection-read-failed");
      let sequence = 1;
      const changing = yield* service.readReport(input).pipe(
        Effect.provideService(UsageProjection.UsageProjection, {
          getSnapshotSequence: () => Effect.succeed({ snapshotSequence: sequence++ }),
          listPromptUsageMessages: () => Effect.succeed([]),
        } as never),
      );
      assert.strictEqual(changing.coverage.status, "partial");
      assert.include(changing.coverage.reasons, "projection-changed");
    }).pipe(Effect.scoped),
  );
  it.live("uses cached disk rates for the first summary", () =>
    Effect.gen(function* () {
      const { transcript, settings, home } = yield* setup;
      yield* Effect.promise(() => NodeFSP.writeFile(transcript, claudeLine(1, 5)));
      const configBaseDir = NodePath.join(home, "usage-service-cached-rates-state");
      const stateDir = NodePath.join(configBaseDir, "userdata");
      yield* Effect.promise(() => NodeFSP.mkdir(stateDir, { recursive: true }));
      yield* Effect.promise(() =>
        NodeFSP.writeFile(
          NodePath.join(stateDir, "usage-model-rates.json"),
          '{"fetchedAtMs":1700000000000,"document":{"claude-fable-5":{"input_cost_per_token":0.00001,"output_cost_per_token":0.00005}}}',
        ),
      );
      let ratesFetches = 0;
      const service = yield* UsageService.make.pipe(
        Effect.provide(
          serviceLayers({
            prefix: "usage-service-cached-rates-test",
            home,
            settings,
            configBaseDir,
            neverRates: true,
            onRatesFetch: () => {
              ratesFetches += 1;
            },
          }),
        ),
      );

      const summary = yield* service.readSummary(WINDOW);
      assert.strictEqual(summary.pricing.status, "cached");
      assert.strictEqual(summary.pricing.knownModels, 1);
      assert.closeTo(summary.buckets[0]?.costUsd ?? -1, 0.00035, 1e-12);
      assert.strictEqual(summary.buckets[0]?.unpricedRecords, 0);
      assert.strictEqual(ratesFetches, 1);
    }).pipe(Effect.scoped),
  );

  it.live("does not let a stalled rates request consume the usage read budget", () =>
    Effect.gen(function* () {
      const { transcript, settings, home } = yield* setup;
      yield* Effect.promise(() => NodeFSP.writeFile(transcript, claudeLine(1, 5)));
      let ratesFetches = 0;
      const service = yield* UsageService.make.pipe(
        Effect.provide(
          serviceLayers({
            prefix: "usage-service-stalled-rates-test",
            home,
            settings,
            neverRates: true,
            onRatesFetch: () => {
              ratesFetches += 1;
            },
          }),
        ),
      );

      const result = yield* service.readSummary(WINDOW).pipe(Effect.timeoutOption(2_000));
      assert.isTrue(result._tag === "Some", "usage read should finish while rates are stalled");
      if (result._tag === "Some") {
        assert.strictEqual(result.value.buckets[0]?.unpricedRecords, 1);
        assert.strictEqual(result.value.pricing.knownModels, 0);
      }
      assert.strictEqual(ratesFetches, 1);
    }).pipe(Effect.scoped),
  );

  it.live("counts a migrated rollout once across shared and isolated homes", () =>
    Effect.gen(function* () {
      const { settings, home } = yield* setup;
      yield* Effect.gen(function* () {
        const serverConfig = yield* ServerConfig.ServerConfig;
        const sharedFile = NodePath.join(
          home,
          "codex",
          "sessions",
          "2026",
          "08",
          "rollout-2026-08-01T10-00-00-019e487f-1234-7abc-8def-0123456789ab.jsonl",
        );
        const isolatedFile = NodePath.join(
          serverConfig.baseDir,
          "codex-home",
          "codex",
          "sessions",
          "2026",
          "08",
          "rollout-2026-08-01T10-00-00-019e487f-1234-7abc-8def-0123456789ab.jsonl",
        );
        const contents = codexTranscript("019e487f-1234-7abc-8def-0123456789ab", 10);
        yield* Effect.promise(() =>
          NodeFSP.mkdir(NodePath.dirname(sharedFile), { recursive: true }),
        );
        yield* Effect.promise(() =>
          NodeFSP.mkdir(NodePath.dirname(isolatedFile), { recursive: true }),
        );
        yield* Effect.promise(() => NodeFSP.writeFile(sharedFile, contents));
        yield* Effect.promise(() => NodeFSP.writeFile(isolatedFile, contents));

        const service = yield* UsageService.make;
        const summary = yield* service.readSummary(WINDOW);
        assert.strictEqual(totalOutputTokens(summary), 10);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          serviceLayers({ prefix: "usage-service-codex-isolation-test", home, settings }),
        ),
      );
    }).pipe(Effect.scoped),
  );

  it.live("returns an idempotent native session and turn attribution", () =>
    Effect.gen(function* () {
      const { settings, home } = yield* setup;
      const sessions = NodePath.join(home, "codex", "sessions", "2026", "08");
      yield* Effect.promise(() => NodeFSP.mkdir(sessions, { recursive: true }));
      yield* Effect.promise(() =>
        NodeFSP.writeFile(
          NodePath.join(
            sessions,
            "rollout-2026-08-01T10-00-00-019e487f-1234-7abc-8def-000000000001.jsonl",
          ),
          codexTranscript("parent-session", 30, "parent-turn"),
        ),
      );
      yield* Effect.promise(() =>
        NodeFSP.writeFile(
          NodePath.join(
            sessions,
            "rollout-2026-08-01T10-01-00-019e487f-1234-7abc-8def-000000000002.jsonl",
          ),
          codexTranscript("child-session", 20, "child-turn"),
        ),
      );

      const service = yield* UsageService.make.pipe(
        Effect.provide(
          serviceLayers({
            prefix: "usage-service-attribution-test",
            home,
            settings,
            ratesDocument: {
              "gpt-5.6-sol": { input_cost_per_token: 1e-6, output_cost_per_token: 2e-6 },
            },
          }),
        ),
      );
      const input: UsageSummaryInput = {
        ...WINDOW,
        providers: ["codex"],
        sessionIds: ["child-session"],
        turnIds: ["child-turn"],
        groupBy: "turn",
      };
      yield* service.refreshRates;
      const first = yield* service.readSummary(input);
      const replay = yield* service.readSummary(input);

      assert.deepStrictEqual(replay.buckets, first.buckets);
      assert.lengthOf(first.buckets, 1);
      assert.deepInclude(first.buckets[0], {
        day: UsageDay.make("2026-08-01"),
        provider: "codex",
        model: "gpt-5.6-sol",
        sessionId: "child-session",
        turnId: "child-turn",
        serviceTier: "unknown",
        serviceTierSource: "unknown",
        totals: {
          uncachedInputTokens: 10,
          cachedInputTokens: 0,
          cacheCreationTokens: 0,
          outputTokens: 20,
          reasoningTokens: 0,
        },
        cacheSavingsUsd: 0,
        costSource: "modelPriced",
        records: 1,
        unpricedRecords: 0,
        sessions: 1,
      });
      assert.closeTo(first.buckets[0]?.costUsd ?? -1, 0.00005, 1e-12);
      assert.strictEqual(
        first.sources.every((source) => source.fingerprint.provider === "codex"),
        true,
      );
      assert.match(first.pricing.revision ?? "", /^[a-f0-9]{64}$/);
    }).pipe(Effect.scoped),
  );

  it.effect(
    "asks without waiting on remote pricing when nothing is allowed, then prices once allowed",
    () =>
      Effect.gen(function* () {
        const { transcript, home } = yield* setup;
        yield* Effect.promise(() => NodeFSP.writeFile(transcript, claudeLine(1, 5)));
        const claude = {
          driver: ProviderDriverKind.make("claudeAgent"),
          config: { homePath: NodePath.join(home, "claude") },
          enabled: true,
        };
        const disabledAllowed = {
          driver: ProviderDriverKind.make("codex"),
          enabled: false,
          usageAccess: "allowed" as const,
        };
        const provisional = { ...WINDOW, provisional: true };
        const ratePayload = () =>
          Response.json({
            "claude-fable-5": { input_cost_per_token: 1e-5, output_cost_per_token: 5e-5 },
          });

        let coldFetches = 0;
        yield* Effect.gen(function* () {
          const settingsService = yield* ServerSettings.ServerSettingsService;
          const setInstances = (providerInstances: Record<string, ProviderInstanceConfig>) =>
            settingsService.updateSettings({ providerInstances });
          yield* setInstances({
            [ProviderInstanceId.make("claudeAgent")]: claude,
            [ProviderInstanceId.make("codex")]: disabledAllowed,
          });
          const service = yield* UsageService.make;
          const asked = yield* service.readSummary(provisional);
          assert.deepStrictEqual(asked.buckets, []);
          assert.strictEqual(asked.pricing.status, "unavailable");
          assert.isTrue(
            asked.accessRequests?.some((request) => request.instanceId === "claudeAgent"),
          );
          assert.strictEqual(coldFetches, 0);

          yield* setInstances({
            [ProviderInstanceId.make("claudeAgent")]: { ...claude, usageAccess: "allowed" },
            [ProviderInstanceId.make("codex")]: disabledAllowed,
          });
          const priced = yield* service.readSummary(provisional);
          assert.strictEqual(coldFetches, 1);
          assert.strictEqual(priced.pricing.status, "fresh");
          assert.closeTo(priced.buckets[0]?.costUsd ?? -1, 0.00035, 1e-12);
          assert.deepStrictEqual(priced.buckets, (yield* service.readSummary(WINDOW)).buckets);
        }).pipe(
          Effect.scoped,
          Effect.provide(
            serviceLayers({
              prefix: "usage-service-ungranted-pricing",
              home,
              settings: { providerInstances: {} },
              ratesResponse: () => {
                coldFetches += 1;
                return ratePayload();
              },
            }),
          ),
        );
      }),
  );
  it.effect(
    "parses each cold transcript once across overlapping windows and keeps the settled summary cached",
    () =>
      Effect.gen(function* () {
        const { transcript, settings, home } = yield* setup;
        const paths = Array.from({ length: 12 }, (_, i) =>
          NodePath.join(NodePath.dirname(transcript), `session-${i}.jsonl`),
        );
        yield* Effect.forEach(paths, (file, i) =>
          Effect.promise(() =>
            NodeFSP.writeFile(file, claudeLine(i, i + 1, "claude-fable-5", `session-${i % 5}`)),
          ),
        );
        const windows = ["2026-07-01", "2026-07-20", "2026-07-31"].map(
          (sinceDay): UsageSummaryInput => ({ ...WINDOW, sinceDay: UsageDay.make(sinceDay) }),
        );
        const serviceLayer = (prefix: string) =>
          serviceLayers({
            prefix,
            home,
            settings: {
              providerInstances: {
                ...settings.providerInstances,
                [ProviderInstanceId.make("codex")]: {
                  ...settings.providerInstances.codex,
                  config: { ...settings.providerInstances.codex.config, useDesktopAppDaemon: true },
                },
              },
            },
            ratesDocument: COPY_RATES,
          });
        const sequential = yield* Effect.gen(function* () {
          const service = yield* UsageService.make;
          yield* service.refreshRates;
          return yield* Effect.forEach(windows, (input) => service.readSummary(input));
        }).pipe(Effect.provide(serviceLayer("overlap-sequential")));

        const parsedFiles: unknown[] = [];
        let dirScans = 0;
        const parseTracer = Tracer.make({
          span(options) {
            const span = new Tracer.NativeSpan(options);
            const end = span.end.bind(span);
            span.end = (endTime, exit) => {
              end(endTime, exit);
              if (options.name === "UsageService.readSummaryUnlocked") {
                dirScans += 1;
                const parsed = span.attributes.get("usage.files_parsed");
                if (parsed !== undefined) parsedFiles.push(parsed);
              }
            };
            return span;
          },
        });
        const { overlapping, followUpDirScans } = yield* Effect.gen(function* () {
          const service = yield* UsageService.make;
          yield* service.refreshRates;
          const overlapping = yield* Effect.forEach(
            windows,
            (input) => service.readSummary(input),
            {
              concurrency: "unbounded",
            },
          );
          // Every overlapping window reused the settled cold cache entries, so a follow-up maxStaleMs read hits summaryCache.
          const scansBefore = dirScans;
          const cached = yield* Effect.forEach(windows, (input) =>
            service.readSummary({ ...input, maxStaleMs: 60_000 }),
          );
          for (const [index, summary] of cached.entries()) {
            assert.strictEqual(summary.revision, overlapping[index]!.revision);
          }
          return { overlapping, followUpDirScans: dirScans - scansBefore };
        }).pipe(Effect.withTracer(parseTracer), Effect.provide(serviceLayer("overlap-concurrent")));

        // Each window scans the same 12 cold transcripts; only one scan parses each.
        assert.strictEqual(
          parsedFiles.reduce((sum: number, count) => sum + Number(count), 0),
          paths.length,
        );
        assert.strictEqual(followUpDirScans, 0);
        for (const [index, summary] of overlapping.entries()) {
          assert.strictEqual(totalOutputTokens(summary), 78);
          assert.deepStrictEqual(summary.buckets, sequential[index]!.buckets);
          assert.deepStrictEqual(summary.sources, sequential[index]!.sources);
        }
      }).pipe(Effect.scoped),
  );
  it.effect("keeps daily rollups when a rates refresh returns the same prices", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-08-02T00:00:00Z"));
      const { transcript, settings, home } = yield* setup;
      const prefix = "usage-service-identical-rates";
      yield* Effect.promise(() =>
        NodeFSP.writeFile(transcript, claudeLine(1, 5) + claudeLine(2, 7)),
      );
      const fable = { input_cost_per_token: 1e-5, output_cost_per_token: 5e-5 };
      const other = { input_cost_per_token: 1e-6, output_cost_per_token: 2e-6 };
      // Same prices in a different key order, then a real price change.
      const documents = [
        { "claude-fable-5": fable, "other-model": other },
        { "other-model": other, "claude-fable-5": fable },
        { "claude-fable-5": { ...fable, output_cost_per_token: 1e-4 }, "other-model": other },
      ];
      let fetchCount = 0;
      const scans: Tracer.NativeSpan[] = [];
      const tracer = Tracer.make({
        span: (options) => {
          const span = new Tracer.NativeSpan(options);
          if (options.name === "UsageService.readSummaryUnlocked") scans.push(span);
          return span;
        },
      });
      const { service, stateDir } = yield* Effect.gen(function* () {
        const config = yield* ServerConfig.ServerConfig;
        const service = yield* UsageService.make;
        return { service, stateDir: config.stateDir };
      }).pipe(
        Effect.provide(
          serviceLayers({
            prefix,
            home,
            settings,
            ratesResponse: () => Response.json(documents[fetchCount++]),
          }),
        ),
      );
      const read = Effect.gen(function* () {
        const summary = yield* service.readSummary(WINDOW).pipe(Effect.withTracer(tracer));
        return { summary, rollupsBuilt: scans.at(-1)?.attributes.get("usage.rollups_built") };
      });
      const totalCost = (summary: UsageSummary) =>
        summary.buckets.reduce((sum, bucket) => sum + bucket.costUsd, 0);
      const refresh = Effect.gen(function* () {
        yield* TestClock.adjust("61 seconds");
        return yield* service.refreshRates;
      });
      const readSavedRates = Effect.promise(async () =>
        JSON.parse(
          await NodeFSP.readFile(NodePath.join(stateDir, "usage-model-rates.json"), "utf8"),
        ),
      );

      yield* service.refreshRates;
      assert.strictEqual((yield* read).rollupsBuilt, 1);
      const { summary: warm, rollupsBuilt: warmBuilt } = yield* read;
      assert.strictEqual(warmBuilt, 0);

      const identicalPricing = yield* refresh;
      assert.strictEqual(fetchCount, 2);
      const { summary: identical, rollupsBuilt: identicalBuilt } = yield* read;
      assert.strictEqual(identicalBuilt, 0);
      assert.deepStrictEqual(identical.buckets, warm.buckets);
      assert.strictEqual(identical.revision, warm.revision);
      assert.deepStrictEqual(identical.pricing, identicalPricing);
      assert.isAbove(Date.parse(identical.pricing.fetchedAt!), Date.parse(warm.pricing.fetchedAt!));
      const savedIdentical = yield* readSavedRates;
      assert.strictEqual(savedIdentical.fetchedAtMs, Date.parse(identicalPricing.fetchedAt!));
      assert.deepStrictEqual(savedIdentical.document, documents[1]);

      yield* refresh;
      const { summary: changed, rollupsBuilt: changedBuilt } = yield* read;
      assert.strictEqual(changedBuilt, 1);
      assert.closeTo(totalCost(warm), 20 * 1e-5 + 12 * 5e-5, 1e-12);
      assert.closeTo(totalCost(changed), 20 * 1e-5 + 12 * 1e-4, 1e-12);
      assert.notStrictEqual(changed.revision, warm.revision);
    }),
  );

  it.live("filters a runs report by exact provider-native session ID", () =>
    Effect.gen(function* () {
      const { transcript, settings, home } = yield* setup;
      yield* Effect.promise(() =>
        NodeFSP.writeFile(
          transcript,
          `${claudeLine(1, 5, "claude-fable-5", "selected-run")}${claudeLine(2, 7, "claude-fable-5", "other-run")}${claudeLine(3, 9, "claude-fable-5", "missing-run")}`,
        ),
      );
      const service = yield* UsageService.make.pipe(
        Effect.provide(
          serviceLayers({
            prefix: "usage-service-runs-filter-test",
            home,
            settings,
            ratesDocument: {
              "claude-fable-5": { input_cost_per_token: 1e-5, output_cost_per_token: 5e-5 },
            },
          }),
        ),
      );
      const input: UsageReportInput = {
        mode: "runs",
        sinceDay: UsageDay.make("2026-08-01"),
        untilDay: UsageDay.make("2026-08-01"),
        timeZone: "UTC",
        providers: ["claude"],
        runIds: ["selected-run"],
      };

      const report = yield* service.readReport(input);
      assert.strictEqual(report.mode, "runs");
      if (report.mode !== "runs") return;
      assert.deepStrictEqual(
        report.runs.map((run) => run.runId),
        ["selected-run"],
      );
      assert.strictEqual(report.runs[0]?.totals.outputTokens, 5);
      assert.strictEqual(report.runCoverage.status, "filtered");
      assert.strictEqual(report.threadMappingStatus, "notRequested");
      assert.strictEqual(report.runs[0]?.threadMapping, "unavailable");

      const allRuns = { ...input, runIds: undefined };
      const mapped = yield* service.readReport(allRuns).pipe(
        Effect.provideService(UsageProjection.UsageProjection, {
          findThreadMappingsByProviderSessionIds: (ids: readonly string[]) => {
            assert.deepStrictEqual([...ids].sort(), ["missing-run", "other-run", "selected-run"]);
            return Effect.succeed([
              {
                providerName: "claudeAgent",
                providerSessionId: "selected-run",
                threadId: "thread-selected",
                threadCount: 1,
              },
              {
                providerName: "claudeAgent",
                providerSessionId: "other-run",
                threadId: "thread-one",
                threadCount: 2,
              },
            ]);
          },
        } as never),
      );
      assert.strictEqual(mapped.mode, "runs");
      if (mapped.mode !== "runs") return;
      assert.strictEqual(mapped.threadMappingStatus, "complete");
      const byId = new Map(mapped.runs.map((run) => [run.runId, run]));
      assert.deepInclude(byId.get("selected-run"), {
        threadId: "thread-selected",
        threadMapping: "matched",
      });
      assert.deepInclude(byId.get("other-run"), { threadId: null, threadMapping: "ambiguous" });
      assert.deepInclude(byId.get("missing-run"), { threadId: null, threadMapping: "missing" });
      assert.deepStrictEqual(mapped.dailyRuns.map((run) => run.threadMapping).sort(), [
        "ambiguous",
        "matched",
        "missing",
      ]);

      const failed = yield* service.readReport(allRuns).pipe(
        Effect.provideService(UsageProjection.UsageProjection, {
          findThreadMappingsByProviderSessionIds: () => Effect.die("fixture lookup failure"),
        } as never),
      );
      assert.strictEqual(failed.mode, "runs");
      if (failed.mode !== "runs") return;
      assert.strictEqual(failed.threadMappingStatus, "partial");
      assert.strictEqual(
        failed.runs.every((run) => run.threadMapping === "unavailable" && run.threadId === null),
        true,
      );
    }).pipe(Effect.scoped),
  );

  it.live("projects repeated Codex input separately from the full session total", () =>
    Effect.gen(function* () {
      const { settings, home } = yield* setup;
      const codexHome = NodePath.join(home, "codex");
      const skillPath = NodePath.join(codexHome, "skills", "unslop", "SKILL.md");
      const unusedSkillPath = NodePath.join(codexHome, "skills", "never-used", "SKILL.md");
      const sessions = NodePath.join(codexHome, "sessions", "2026", "08");
      const skillText = "# Unslop\nUse plain language.\n";
      yield* Effect.promise(() => NodeFSP.mkdir(NodePath.dirname(skillPath), { recursive: true }));
      yield* Effect.promise(() =>
        NodeFSP.mkdir(NodePath.dirname(unusedSkillPath), { recursive: true }),
      );
      yield* Effect.promise(() => NodeFSP.mkdir(sessions, { recursive: true }));
      yield* Effect.promise(() => NodeFSP.writeFile(skillPath, skillText));
      yield* Effect.promise(() => NodeFSP.writeFile(unusedSkillPath, "# Never used\n"));
      const transcript = [
        JSON.stringify({
          type: "session_meta",
          timestamp: "2026-08-01T10:00:00Z",
          payload: { type: "session_meta", id: "repeated-session", cwd: "C:/project" },
        }),
        JSON.stringify({
          type: "turn_context",
          timestamp: "2026-08-01T10:00:01Z",
          payload: { type: "turn_context", model: "gpt-5.6-sol", turn_id: "repeated-turn" },
        }),
        JSON.stringify({
          type: "event_msg",
          timestamp: "2026-08-01T10:00:02Z",
          payload: {
            type: "token_count",
            info: {
              last_token_usage: {
                input_tokens: 100,
                cached_input_tokens: 40,
                cache_write_input_tokens: 10,
                output_tokens: 2,
                reasoning_output_tokens: 0,
              },
            },
          },
        }),
        JSON.stringify({
          type: "response_item",
          timestamp: "2026-08-01T10:00:03Z",
          payload: {
            type: "function_call_output",
            id: "skill-read-1",
            costUSD: 0.25,
            output: skillText,
          },
        }),
      ].join("\n");
      yield* Effect.promise(() =>
        NodeFSP.writeFile(
          NodePath.join(sessions, "rollout-2026-08-01T10-00-00-repeated-session.jsonl"),
          transcript,
        ),
      );

      const service = yield* UsageService.make.pipe(
        Effect.provide(
          serviceLayers({
            prefix: "usage-service-repeated-input-test",
            home,
            settings,
            ratesDocument: {
              "gpt-5.6-sol": { input_cost_per_token: 1e-6, output_cost_per_token: 2e-6 },
            },
          }),
        ),
      );
      yield* service.refreshRates;
      const ordinary = yield* service.readSummary({
        ...WINDOW,
        providers: ["codex"],
        groupBy: "turn",
      } as UsageSummaryInput);
      const summary = yield* service.readSummary({
        ...WINDOW,
        providers: ["codex"],
        groupBy: "turn",
        includeRepeatedInput: true,
      } as UsageSummaryInput);
      assert.deepStrictEqual(summary.buckets, ordinary.buckets);
      assert.deepStrictEqual(summary.sources, ordinary.sources);
      assert.deepStrictEqual(summary.pricing, ordinary.pricing);
      assert.deepInclude(summary.buckets[0], {
        totals: {
          uncachedInputTokens: 50,
          cachedInputTokens: 40,
          cacheCreationTokens: 10,
          outputTokens: 2,
          reasoningTokens: 0,
        },
      });
      const repeated = summary.repeatedInput;
      assert.ok(repeated);
      assert.lengthOf(repeated.items, 1);
      assert.lengthOf(repeated.catalog ?? [], 2);
      assert.deepInclude(repeated.catalog?.[0], {
        displayName: "unslop",
        observed: true,
        confidence: "confirmedPayload",
      });
      assert.isString(repeated.catalog?.[0]?.firstObservedAt);
      assert.isString(repeated.catalog?.[0]?.lastObservedAt);
      assert.deepInclude(
        repeated.catalog?.find((item) => item.displayName === "never-used"),
        {
          observed: false,
          firstObservedAt: null,
          lastObservedAt: null,
          confidence: null,
          occurrences: 0,
          estimatedApiCostUsd: null,
        },
      );
      assert.strictEqual(repeated.items[0]?.sourceKind, "skill");
      assert.strictEqual(repeated.items[0]?.displayName, "unslop");
      assert.strictEqual(repeated.items[0]?.occurrences, 1);
      assert.strictEqual(repeated.items[0]?.fullSessionInputTokens.exact, 50);
      assert.strictEqual(repeated.items[0]?.fullSessionInputTokens.cached, 40);
      assert.strictEqual(repeated.items[0]?.fullSessionInputTokens.cacheWrite, 10);
      assert.isAtLeast(
        (repeated.items[0]?.directTokens.exact ?? 0) +
          (repeated.items[0]?.directTokens.estimated ?? 0),
        0,
      );
      assert.isNotNull(repeated.items[0]?.modelCosts[0]?.estimatedApiCostUsd);
      assert.strictEqual(repeated.items[0]?.modelCosts[0]?.estimatedApiCostUsd, 0.25);
      assert.strictEqual(repeated.items[0]?.modelCosts[0]?.priceStatus, "providerReported");

      // Quota history is the reset-monitor projection, not ordinary Usage.
      // An opt-in repeated-input flag must not route data through that path.
      const historyOnly = yield* service.readSummary({
        ...WINDOW,
        providers: ["codex"],
        includeRepeatedInput: true,
        quotaHistoryOnly: true,
      } as UsageSummaryInput);
      assert.isUndefined(
        (historyOnly as UsageSummary & { readonly repeatedInput?: unknown }).repeatedInput,
      );
      const quotaProjection = yield* service.readSummary({
        ...WINDOW,
        providers: ["codex"],
        includeRepeatedInput: true,
        quotaIntervals: [],
      } as UsageSummaryInput);
      assert.isUndefined(
        (quotaProjection as UsageSummary & { readonly repeatedInput?: unknown }).repeatedInput,
      );
    }).pipe(Effect.scoped),
  );

  it.live("filters original models before aliases and isolates cached filtered indexes", () =>
    Effect.gen(function* () {
      const { transcript, settings, home } = yield* setup;
      yield* Effect.promise(() =>
        NodeFSP.writeFile(transcript, claudeLine(1, 5, "kept") + claudeLine(2, 7, "omitted")),
      );
      yield* Effect.gen(function* () {
        const settingsService = yield* ServerSettings.ServerSettingsService;
        yield* settingsService.updateSettings({ usageModelAliases: { omitted: "kept" } });
        const service = yield* UsageService.make;
        const filter = { include: [{ model: "kept" }], exclude: [{ model: "omitted" }] };
        const filtered = yield* service.readSummary({ ...WINDOW, modelFilter: filter });
        assert.strictEqual(totalOutputTokens(filtered), 5);
        assert.deepStrictEqual(filtered.modelFilter, filter);
        const unfiltered = yield* service.readSummary(WINDOW);
        assert.strictEqual(totalOutputTokens(unfiltered), 12);
        assert.isUndefined(unfiltered.modelFilter);
        const filteredAgain = yield* service.readSummary({ ...WINDOW, modelFilter: filter });
        assert.strictEqual(totalOutputTokens(filteredAgain), 5);
        const empty = yield* service.readSummary({ ...WINDOW, modelFilter: { include: [] } });
        assert.deepStrictEqual(empty.buckets, []);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          serviceLayers({ prefix: "usage-service-model-filter-test", home, settings }),
        ),
      );
    }).pipe(Effect.scoped),
  );

  it.live("reprices unchanged transcripts when custom prices are added, edited, or removed", () =>
    Effect.gen(function* () {
      const { transcript, settings, home } = yield* setup;
      yield* Effect.promise(() => NodeFSP.writeFile(transcript, claudeLine(1, 5, "example-model")));

      yield* Effect.gen(function* () {
        const settingsService = yield* ServerSettings.ServerSettingsService;
        const service = yield* UsageService.make;

        const original = yield* service.readSummary(WINDOW);
        assert.strictEqual(original.buckets[0]?.costUsd, 0);
        assert.strictEqual(original.buckets[0]?.unpricedRecords, 1);

        yield* settingsService.updateSettings({
          usagePriceOverrides: {
            "example-model": { inputCostPerMillionTokens: 2, outputCostPerMillionTokens: 8 },
          },
        });
        const overridden = yield* service.readSummary(WINDOW);
        assert.closeTo(overridden.buckets[0]?.costUsd ?? -1, 0.00006, 1e-12);
        assert.strictEqual(overridden.buckets[0]?.costSource, "modelPriced");
        assert.strictEqual(overridden.buckets[0]?.unpricedRecords, 0);
        assert.deepStrictEqual(overridden.buckets[0]?.totals, original.buckets[0]?.totals);

        yield* settingsService.updateSettings({
          usagePriceOverrides: {
            "example-model": { inputCostPerMillionTokens: 4, outputCostPerMillionTokens: 16 },
          },
        });
        const edited = yield* service.readSummary(WINDOW);
        assert.closeTo(edited.buckets[0]?.costUsd ?? -1, 0.00012, 1e-12);

        yield* settingsService.updateSettings({ usagePriceOverrides: { "example-model": null } });
        const restored = yield* service.readSummary(WINDOW);
        assert.deepStrictEqual(restored.buckets, original.buckets);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          serviceLayers({ prefix: "usage-service-price-overrides-test", home, settings }),
        ),
      );
    }).pipe(Effect.scoped),
  );

  it.live("counts appended usage on a rescan of a grown transcript", () =>
    Effect.gen(function* () {
      const { transcript, settings, home } = yield* setup;
      yield* Effect.promise(() => NodeFSP.writeFile(transcript, claudeLine(1, 5)));

      const service = yield* UsageService.make.pipe(
        Effect.provide(serviceLayers({ prefix: "usage-service-grow-test", home, settings })),
      );

      yield* service.refreshRates;
      const first = yield* service.readSummary(WINDOW);
      assert.strictEqual(totalOutputTokens(first), 5);

      yield* Effect.promise(() => NodeFSP.appendFile(transcript, claudeLine(2, 7)));
      const second = yield* service.readSummary(WINDOW);
      assert.strictEqual(totalOutputTokens(second), 12);
    }).pipe(Effect.scoped),
  );

  it.live("reuses an unchanged transcript's priced index without decoding it", () =>
    Effect.gen(function* () {
      const { transcript, settings, home } = yield* setup;
      yield* Effect.promise(() =>
        NodeFSP.writeFile(transcript, claudeLine(1, 5) + claudeLine(2, 7)),
      );

      const service = yield* UsageService.make.pipe(
        Effect.provide(serviceLayers({ prefix: "usage-service-index-test", home, settings })),
      );

      yield* service.refreshRates;
      const first = yield* service.readSummary(WINDOW);
      const loads = vi.spyOn(UsageScanStore.prototype, "load");
      try {
        const second = yield* service.readSummary({ ...WINDOW, groupBy: "session" });
        assert.strictEqual(totalOutputTokens(second), totalOutputTokens(first));
        assert.strictEqual(loads.mock.calls.length, 0);

        yield* Effect.promise(() => NodeFSP.appendFile(transcript, claudeLine(3, 11)));
        const grown = yield* service.readSummary(WINDOW);
        assert.strictEqual(totalOutputTokens(grown), 23);
      } finally {
        loads.mockRestore();
      }
    }).pipe(Effect.scoped),
  );

  it.live("does not share an in-flight scan after custom prices change", () =>
    Effect.gen(function* () {
      const { transcript, settings, home } = yield* setup;
      yield* Effect.promise(() => NodeFSP.writeFile(transcript, claudeLine(1, 5, "example-model")));

      yield* Effect.gen(function* () {
        const settingsService = yield* ServerSettings.ServerSettingsService;
        const fileSystem = yield* FileSystem.FileSystem;
        const firstScanStarted = yield* Deferred.make<void>();
        const secondScanStarted = yield* Deferred.make<void>();
        const releaseRates = yield* Deferred.make<void>();
        let homeProbes = 0;
        const service = yield* UsageService.make.pipe(
          Effect.provideService(FileSystem.FileSystem, {
            ...fileSystem,
            exists: (path) =>
              fileSystem.exists(path).pipe(
                Effect.tap(() => {
                  if (path !== NodePath.join(home, "claude", ".claude", "projects"))
                    return Effect.void;
                  homeProbes += 1;
                  return Deferred.succeed(
                    homeProbes === 1 ? firstScanStarted : secondScanStarted,
                    undefined,
                  );
                }),
              ),
          }),
          Effect.provideService(
            HttpClient.HttpClient,
            HttpClient.make((request) =>
              Deferred.await(releaseRates).pipe(
                Effect.as(HttpClientResponse.fromWeb(request, Response.json({}))),
              ),
            ),
          ),
        );

        const first = yield* service.readSummary(WINDOW).pipe(Effect.forkChild);
        yield* Deferred.await(firstScanStarted);
        yield* settingsService.updateSettings({
          usagePriceOverrides: {
            "example-model": { inputCostPerMillionTokens: 2, outputCostPerMillionTokens: 8 },
          },
        });
        const second = yield* service.readSummary(WINDOW).pipe(Effect.forkChild);
        yield* Deferred.await(secondScanStarted);
        yield* Deferred.succeed(releaseRates, undefined);

        const original = yield* Fiber.join(first);
        const updated = yield* Fiber.join(second);
        assert.strictEqual(original.buckets[0]?.costUsd, 0);
        assert.closeTo(updated.buckets[0]?.costUsd ?? -1, 0.00006, 1e-12);
      }).pipe(
        Effect.scoped,
        Effect.provide(serviceLayers({ prefix: "usage-service-price-race-test", home, settings })),
      );
    }).pipe(Effect.scoped),
  );

  it.live("shares pricing across concurrent reads and sees later transcript usage", () =>
    Effect.gen(function* () {
      const { transcript, settings, home } = yield* setup;
      yield* Effect.promise(() => NodeFSP.writeFile(transcript, claudeLine(1, 5)));

      let ratesFetches = 0;
      const service = yield* UsageService.make.pipe(
        Effect.provide(
          serviceLayers({
            prefix: "usage-service-flight-test",
            home,
            settings,
            ratesDocument: {
              "claude-fable-5": { input_cost_per_token: 1e-5, output_cost_per_token: 5e-5 },
            },
            onRatesFetch: () => {
              ratesFetches += 1;
            },
          }),
        ),
      );

      yield* service.refreshRates;
      const [first, second] = yield* Effect.all(
        [service.readSummary(WINDOW), service.readSummary(WINDOW)],
        { concurrency: 2 },
      );
      assert.deepStrictEqual(first.buckets, second.buckets);
      assert.strictEqual(ratesFetches, 1);

      assert.strictEqual(totalOutputTokens(first), 5);
      yield* Effect.promise(() => NodeFSP.appendFile(transcript, claudeLine(2, 7)));
      const later = yield* service.readSummary({ ...WINDOW, refresh: true });
      assert.strictEqual(totalOutputTokens(later), 12);
      assert.strictEqual(ratesFetches, 1);
    }).pipe(Effect.scoped),
  );

  it.live("refetches a rate table inside its TTL only when the client asks", () =>
    Effect.gen(function* () {
      const { transcript, settings, home } = yield* setup;
      yield* Effect.promise(() => NodeFSP.writeFile(transcript, claudeLine(1, 5)));

      let ratesFetches = 0;
      const service = yield* UsageService.make.pipe(
        Effect.provide(
          serviceLayers({
            prefix: "usage-service-rates-refresh-test",
            home,
            settings,
            ratesDocument: {
              "claude-fable-5": { input_cost_per_token: 1e-5, output_cost_per_token: 5e-5 },
            },
            onRatesFetch: () => {
              ratesFetches += 1;
            },
          }),
        ),
      );

      yield* service.refreshRates;
      const first = yield* service.readSummary(WINDOW);
      assert.strictEqual(ratesFetches, 1);
      assert.strictEqual(first.pricing.status, "fresh");

      // Inside the daily TTL a plain rescan keeps the cached table.
      yield* TestClock.adjust(Duration.minutes(2));
      yield* service.readSummary(WINDOW);
      assert.strictEqual(ratesFetches, 1);

      // An explicit refresh fetches again so a newly listed model gets priced.
      // A burst of refreshes shares that one fetch.
      const [refreshed] = yield* Effect.all([service.refreshRates, service.refreshRates], {
        concurrency: 2,
      });
      assert.strictEqual(ratesFetches, 2);
      assert.strictEqual(refreshed.status, "fresh");
      assert.strictEqual(refreshed.knownModels, 1);
    }).pipe(Effect.scoped, Effect.provide(TestClock.layer())),
  );

  it.live("does not orphan an in-flight scan when its first caller is interrupted", () =>
    Effect.gen(function* () {
      const { settings, home } = yield* setup;
      const service = yield* UsageService.make.pipe(
        Effect.provide(
          serviceLayers({ prefix: "usage-service-interruption-test", home, settings }),
        ),
      );

      let orphanedAt: number | undefined;
      // oxlint-disable-next-line t3code/no-polling-loop-in-tests -- Exercises independent deterministic scheduler interruption boundaries, not readiness polling.
      for (let interruptAt = 1; interruptAt <= 31; interruptAt += 1) {
        const tasks: Array<() => void> = [];
        const dispatcher: Scheduler.SchedulerDispatcher = {
          scheduleTask: (task) => tasks.push(task),
          flush: () => {
            let task: (() => void) | undefined;
            while ((task = tasks.shift()) !== undefined) task();
          },
        };

        let requestFiber: Fiber.Fiber<unknown, unknown> | undefined;
        let requestChecks = 0;
        const scheduler: Scheduler.Scheduler = {
          executionMode: "async",
          makeDispatcher: () => dispatcher,
          shouldYield: (fiber) => {
            if (fiber !== requestFiber) return false;
            requestChecks += 1;
            if (requestChecks !== interruptAt) return false;
            fiber.interruptUnsafe();
            return true;
          },
        };

        // Each candidate needs a distinct key because the broken case leaves
        // its entry in the service's private in-flight map. The invalid window
        // keeps the real scan synchronous once its detached fiber starts.
        const input: UsageSummaryInput = {
          ...WINDOW,
          sinceDay: UsageDay.make("2026-09-01"),
          untilDay: UsageDay.make(`2026-08-${String(interruptAt).padStart(2, "0")}`),
        };
        const first = yield* service
          .readSummary(input)
          .pipe(
            Effect.exit,
            Effect.provideService(Scheduler.Scheduler, scheduler),
            Effect.forkChild,
          );
        requestFiber = first;
        yield* Effect.yieldNow;
        dispatcher.flush();

        const second = yield* service.readSummary(input).pipe(
          Effect.match({
            onFailure: (error) => error.reason,
            onSuccess: () => "success" as const,
          }),
          Effect.provideService(Scheduler.Scheduler, scheduler),
          Effect.forkChild,
        );
        yield* Effect.yieldNow;
        dispatcher.flush();
        const secondExit = second.pollUnsafe();
        if (secondExit === undefined) {
          second.interruptUnsafe();
          orphanedAt = interruptAt;
          break;
        }
        if (Exit.isFailure(secondExit)) {
          assert.fail("the matching request fiber was interrupted");
        }
        assert.strictEqual(secondExit.value, "invalidWindow");
      }

      assert.isUndefined(
        orphanedAt,
        `interruption left the next matching request pending at scheduler check ${orphanedAt}`,
      );
    }).pipe(Effect.scoped),
  );
});

vi.mock(import("./usageProviderReaders.ts"), async (importOriginal) => {
  const original = await importOriginal();
  const Effect = await import("effect/Effect");
  return { ...original, makeProviderUsageReader: Effect.succeed(() => Effect.succeed([])) };
});
