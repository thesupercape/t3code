// @effect-diagnostics nodeBuiltinImport:off
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import {
  ProviderDriverKind,
  ProviderInstanceId,
  UsageDay,
  type ServerSettings as ServerSettingsValue,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as CursorUsageAccounts from "@t3tools/provider-cursor/server/CursorUsageAccounts";
import { MuseUsageHome } from "@t3tools/provider-muse/server";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpClient } from "effect/http";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AntigravityUsage from "../provider/Drivers/AntigravityUsage.ts";
import * as CodexUsageHistory from "./CodexUsageHistory.ts";
import * as UsageProjection from "./UsageProjection.ts";
import * as UsageService from "./UsageService.ts";
import { UsageScanStore } from "./usageScanStore.ts";
import { USAGE_PARSER_REVISION } from "./usageScanCache.ts";

const WINDOW = {
  clientContractVersion: 8,
  sinceDay: UsageDay.make("2026-12-08"),
  untilDay: UsageDay.make("2026-12-11"),
  timeZone: "UTC",
} as const;

const makeTestLayers = (input: {
  readonly baseDir: string;
  readonly homeDir: string;
  readonly settings: Partial<ServerSettingsValue>;
  readonly mappings?: ReadonlyArray<UsageProjection.ProviderSessionThreadMapping>;
}) => {
  const settingsValue = {
    providerInstances: {},
    usagePriceOverrides: {
      "gpt-6.2-sol": { inputCostPerMillionTokens: 2, outputCostPerMillionTokens: 8 },
      "claude-opus-5-5": { inputCostPerMillionTokens: 5, outputCostPerMillionTokens: 25 },
    },
    usageModelAliases: {},
    ...input.settings,
  } as ServerSettingsValue;

  const configLayer = ServerConfig.layerTest(input.baseDir, input.baseDir).pipe(
    Layer.provide(NodeServices.layer),
  );
  const providerHostLayer = Layer.succeed(ProviderHost.ProviderHost, {
    paths: {
      baseDir: input.baseDir,
      stateDir: NodePath.join(input.baseDir, "userdata"),
    },
  } as never);
  const hostLayer = Layer.mergeAll(
    Layer.succeed(HostProcess.HomeDirectory, input.homeDir),
    Layer.succeed(HostProcess.Environment, {}),
    Layer.succeed(HostProcess.Platform, "darwin"),
  );
  const settingsLayer = Layer.succeed(ServerSettings.ServerSettingsService, {
    getSettings: Effect.succeed(settingsValue),
    updateSettings: () => Effect.succeed(settingsValue),
  } as never);
  const httpLayer = Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make(() => Effect.die("Unexpected network request in offline usage test")),
  );
  const projectionLayer = Layer.succeed(
    UsageProjection.UsageProjection,
    UsageProjection.UsageProjection.of({
      getSnapshotSequence: () => Effect.succeed({ snapshotSequence: 1 }),
      findThreadMappingsByProviderSessionIds: (ids) => {
        const set = new Set(ids);
        return Effect.succeed(
          (input.mappings ?? []).filter((row) => set.has(row.providerSessionId)),
        );
      },
    }),
  );

  const baseLayers = Layer.mergeAll(
    NodeServices.layer,
    NodeCrypto.layer,
    configLayer,
    providerHostLayer,
    hostLayer,
    settingsLayer,
    httpLayer,
    projectionLayer,
    Layer.mock(CursorUsageAccounts.CursorUsageAccounts)({}),
    Layer.succeed(MuseUsageHome.MuseUsageHome, { resolve: () => Effect.succeedNone }),
    Layer.succeed(CodexUsageHistory.CodexUsageHistory, {
      resolve: () => Effect.succeed(new Map()),
    }),
  );
  return Layer.mergeAll(baseLayers, AntigravityUsage.layer.pipe(Layer.provide(baseLayers)));
};

it.effect(
  "unblocks upgraded installs with existing scan cache, settles migrated missing archives, and attributes client sections",
  () =>
    Effect.gen(function* () {
      const root = yield* Effect.promise(async () =>
        NodeFSP.realpath(await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "t3-usage-lane-"))),
      );
      const baseDir = NodePath.join(root, "t3");
      const stateDir = NodePath.join(baseDir, "userdata");
      const codexHome = NodePath.join(root, "codex-home");
      const codexSessions = NodePath.join(codexHome, "sessions");
      const claudeHome = NodePath.join(root, "claude-home");
      const claudeProjects = NodePath.join(claudeHome, ".claude", "projects");
      yield* Effect.promise(async () => {
        await NodeFSP.mkdir(stateDir, { recursive: true });
        await NodeFSP.mkdir(codexSessions, { recursive: true });
        await NodeFSP.mkdir(claudeProjects, { recursive: true });
      });

      // Seed an existing usage-scan-cache.sqlite with a migration-reset gone archive (scanCursor = 0, file absent on disk).
      const goneArchivePath = NodePath.join(codexSessions, "archived-session.jsonl");
      const store = UsageScanStore.open(NodePath.join(stateDir, "usage-scan-cache.sqlite"));
      store.writeFlag("legacyJsonImportedAt", "2026-12-08T00:00:00.000Z");
      store.writeFlag("providerJsonImportedAt", "2026-12-08T00:00:00.000Z");
      store.writeFlag(USAGE_PARSER_REVISION, "2026-12-09T05:43:29.023Z");
      store.set(goneArchivePath, {
        provider: "codex",
        size: 512,
        mtimeMs: Date.parse("2026-12-09T01:00:00.000Z"),
        scanCursor: 0,
        records: [
          {
            provider: "codex",
            timestampMs: Date.parse("2026-12-09T01:00:00.000Z"),
            model: "gpt-6.2-sol",
            sessionId: "sess-ita-archived",
            nativeSessionId: "sess-ita-archived",
            totals: {
              uncachedInputTokens: 1_000,
              cachedInputTokens: 0,
              cacheCreationTokens: 0,
              outputTokens: 500,
              reasoningTokens: 0,
            },
            reportedCostUsd: null,
            dedupeKey: "codex:sess-ita-archived:1",
          },
        ],
      });
      store.close();

      // Also write one live Codex transcript for a different client section, and one Claude transcript that is explicitly denied.
      const liveCodexPath = NodePath.join(codexSessions, "live-session.jsonl");
      const liveLines = [
        JSON.stringify({
          type: "session_meta",
          timestamp: "2026-12-10T10:00:00.000Z",
          payload: { id: "sess-rpkc-live" },
        }),
        JSON.stringify({
          type: "turn_context",
          timestamp: "2026-12-10T10:00:01.000Z",
          payload: { model: "gpt-6.2-sol" },
        }),
        JSON.stringify({
          type: "event_msg",
          timestamp: "2026-12-10T10:00:02.000Z",
          payload: {
            type: "token_count",
            info: {
              last_token_usage: {
                input_tokens: 2_000,
                cached_input_tokens: 0,
                output_tokens: 1_000,
                reasoning_output_tokens: 0,
              },
              total_token_usage: {
                input_tokens: 2_000,
                cached_input_tokens: 0,
                output_tokens: 1_000,
                reasoning_output_tokens: 0,
              },
            },
          },
        }),
      ].join("\n");
      yield* Effect.promise(() => NodeFSP.writeFile(liveCodexPath, `${liveLines}\n`, "utf8"));
      yield* Effect.promise(() =>
        NodeFSP.writeFile(
          NodePath.join(claudeProjects, "denied.jsonl"),
          `${JSON.stringify({
            type: "assistant",
            timestamp: "2026-12-10T10:00:00.000Z",
            sessionId: "claude-denied",
            requestId: "req-1",
            message: {
              id: "msg-1",
              model: "claude-opus-5-5",
              usage: { input_tokens: 500, output_tokens: 100 },
            },
          })}\n`,
          "utf8",
        ),
      );

      const layers = makeTestLayers({
        baseDir,
        homeDir: root,
        settings: {
          providerInstances: {
            [ProviderInstanceId.make("codex-christine")]: {
              driver: ProviderDriverKind.make("codex"),
              enabled: true,
              // usageAccess intentionally undefined (pre-upgrade settings.json)
              config: { homePath: codexHome, shadowHomePath: "", useDesktopAppDaemon: false },
            },
            [ProviderInstanceId.make("claudeAgent")]: {
              driver: ProviderDriverKind.make("claudeAgent"),
              enabled: true,
              // Explicit denial must still be respected even with prior usage history.
              usageAccess: "denied",
              config: { homePath: claudeHome },
            },
          },
        },
        mappings: [
          {
            threadId: "thread-ita",
            threadCount: 1,
            providerName: "codex",
            providerSessionId: "sess-ita-archived",
            projectId: "proj-1",
            projectTitle: "Elora Codex Workroom",
            sectionId: "sec-ita",
            sectionName: "HT ITA IT Ally",
          },
          {
            threadId: "thread-rpkc",
            threadCount: 1,
            providerName: "codex",
            providerSessionId: "sess-rpkc-live",
            projectId: "proj-1",
            projectTitle: "Elora Codex Workroom",
            sectionId: "sec-rpkc",
            sectionName: "RSQ RPKC River Pools",
          },
        ],
      });

      yield* Effect.gen(function* () {
        const service = yield* UsageService.make;
        const summary = yield* service.readSummary({ ...WINDOW, refresh: true });

        // Upgraded codex instance was unblocked without prompting; denied Claude stayed excluded.
        assert.isFalse(
          (summary.accessRequests ?? []).some((req) => req.instanceId === "codex-christine"),
        );
        assert.isFalse(summary.buckets.some((bucket) => bucket.provider === "claude"));

        // Migrated missing archive settled cleanly instead of marking status partial forever.
        const codexSource = summary.sources.find(
          (source) => source.fingerprint.provider === "codex",
        );
        assert.strictEqual(codexSource?.status, "ok");

        // Both archived and live Codex sessions counted with exact tokens (1500 + 3000 = 4500).
        const totalInput = summary.buckets.reduce(
          (sum, b) => sum + b.totals.uncachedInputTokens,
          0,
        );
        const totalOutput = summary.buckets.reduce((sum, b) => sum + b.totals.outputTokens, 0);
        assert.strictEqual(totalInput, 3_000);
        assert.strictEqual(totalOutput, 1_500);

        // Client section rollups reconcile to 100% of tokens and sessions.
        assert.isDefined(summary.sections);
        const byName = new Map(summary.sections!.map((s) => [s.sectionName, s]));
        assert.strictEqual(byName.get("HT ITA IT Ally")?.totals.uncachedInputTokens, 1_000);
        assert.strictEqual(byName.get("HT ITA IT Ally")?.sessions, 1);
        assert.strictEqual(byName.get("RSQ RPKC River Pools")?.totals.uncachedInputTokens, 2_000);
        assert.strictEqual(byName.get("RSQ RPKC River Pools")?.sessions, 1);

        // Run report also carries section attribution.
        const runs = yield* service.readReport({
          mode: "runs",
          sinceDay: WINDOW.sinceDay,
          untilDay: WINDOW.untilDay,
          timeZone: WINDOW.timeZone,
          providers: ["codex"],
        });
        const runById = new Map(runs.runs.map((r) => [r.runId, r]));
        assert.strictEqual(runById.get("sess-ita-archived")?.sectionName, "HT ITA IT Ally");
        assert.strictEqual(runById.get("sess-rpkc-live")?.sectionName, "RSQ RPKC River Pools");
      }).pipe(Effect.provide(layers), Effect.scoped);

      yield* Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true }));
    }),
);
