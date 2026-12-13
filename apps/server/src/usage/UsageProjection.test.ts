import {
  AuthOrchestrationReadScope,
  AuthAccessReadScope,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { clientUsageMonth } from "@t3tools/shared/clientUsage";
import { layerEnvironmentAuth } from "../peer/PeerLinks.testkit.ts";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { layerClientUsageRoute } from "../http.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import clientUsageIndex from "../persistence/Migrations/141_ClientUsageIndex.ts";
import * as ClientUsage from "./ClientUsage.ts";
import { assert, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as UsageProjection from "./UsageProjection.ts";

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))("V2 usage projection", (it) => {
  it.effect("maps exact native sessions and preserves ambiguous matches", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE orchestration_v2_projection_messages (message_id TEXT PRIMARY KEY, thread_id TEXT, role TEXT, created_at TEXT, updated_at TEXT, payload_json TEXT)`;
      yield* sql`CREATE TABLE orchestration_v2_projection_provider_threads (thread_id TEXT, driver TEXT, payload_json TEXT)`;
      yield* sql`CREATE TABLE orchestration_events (sequence INTEGER)`;
      yield* sql`INSERT INTO orchestration_events VALUES (5)`;
      for (const [thread, strength] of [
        ["one", "strong"],
        ["two", "strong"],
        ["weak", "weak"],
      ] as const) {
        yield* sql`INSERT INTO orchestration_v2_projection_provider_threads VALUES (${thread}, 'codex', ${JSON.stringify({ nativeThreadRef: { nativeId: "synthetic-native-session", strength } })})`;
      }
      const context = yield* Layer.build(UsageProjection.layer);
      const projection = Context.get(context, UsageProjection.UsageProjection);
      assert.strictEqual((yield* projection.getSnapshotSequence()).snapshotSequence, 5);
      const query = projection.findThreadMappingsByProviderSessionIds;
      assert(query !== undefined);
      const mappings = yield* query(["synthetic-native-session"]);
      assert.deepStrictEqual(
        mappings
          .toSorted((a, b) => a.threadId.localeCompare(b.threadId))
          .map((row) => ({ threadId: row.threadId, threadCount: row.threadCount })),
        [
          { threadId: "one", threadCount: 2 },
          { threadId: "two", threadCount: 2 },
        ],
      );
    }).pipe(Effect.scoped),
  );
});

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))(
  "V2 usage projection section attribution",
  (it) => {
    it.effect("attributes native sessions to their client section and project title", () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`CREATE TABLE orchestration_v2_projection_messages (message_id TEXT PRIMARY KEY, thread_id TEXT, role TEXT, created_at TEXT, updated_at TEXT, payload_json TEXT)`;
        yield* sql`CREATE TABLE orchestration_v2_projection_provider_threads (thread_id TEXT, driver TEXT, payload_json TEXT)`;
        yield* sql`CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, payload_json TEXT NOT NULL)`;
        yield* sql`CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, title TEXT NOT NULL, sections_json TEXT NOT NULL, deleted_at TEXT)`;
        yield* sql`CREATE TABLE orchestration_events (sequence INTEGER)`;
        yield* sql`INSERT INTO projection_projects VALUES ('proj-1', 'Elora Codex Workroom', ${JSON.stringify([{ id: "sec-ita", name: "HT ITA IT Ally" }])}, NULL)`;
        yield* sql`INSERT INTO orchestration_v2_projection_threads VALUES ('thread-ita', 'proj-1', ${JSON.stringify({ sectionId: "sec-ita" })})`;
        yield* sql`INSERT INTO orchestration_v2_projection_threads VALUES ('thread-unsorted', 'proj-1', '{}')`;
        yield* sql`INSERT INTO orchestration_v2_projection_provider_threads VALUES ('thread-ita', 'antigravity', ${JSON.stringify({ nativeThreadRef: { nativeId: "ag-sess-1", strength: "strong" } })})`;
        yield* sql`INSERT INTO orchestration_v2_projection_provider_threads VALUES ('thread-unsorted', 'codex', ${JSON.stringify({ nativeThreadRef: { nativeId: "codex-sess-1", strength: "strong" } })})`;

        const context = yield* Layer.build(UsageProjection.layer);
        const projection = Context.get(context, UsageProjection.UsageProjection);
        const mappings = yield* projection.findThreadMappingsByProviderSessionIds!([
          "ag-sess-1",
          "codex-sess-1",
        ]);
        assert.deepStrictEqual(
          mappings.toSorted((a, b) => a.providerSessionId.localeCompare(b.providerSessionId)),
          [
            {
              threadId: "thread-ita",
              threadCount: 1,
              providerName: "antigravity",
              providerSessionId: "ag-sess-1",
              projectId: "proj-1",
              projectTitle: "Elora Codex Workroom",
              sectionId: "sec-ita",
              sectionName: "HT ITA IT Ally",
            },
            {
              threadId: "thread-unsorted",
              threadCount: 1,
              providerName: "codex",
              providerSessionId: "codex-sess-1",
              projectId: "proj-1",
              projectTitle: "Elora Codex Workroom",
              sectionId: null,
              sectionName: null,
            },
          ],
        );
      }).pipe(Effect.scoped),
    );
  },
);

it.effect(
  "rolls child and helper turns up once and serves only the requested Central month and client",
  () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE projection_projects(project_id TEXT PRIMARY KEY, sections_json TEXT, deleted_at TEXT)`;
      yield* sql`INSERT INTO projection_projects VALUES('p','[{"id":"one","name":"First"},{"id":"two","name":"Second"}]',NULL)`;
      yield* sql`CREATE TABLE orchestration_v2_projection_threads(thread_id TEXT PRIMARY KEY, project_id TEXT, payload_json TEXT)`;
      yield* sql`INSERT INTO orchestration_v2_projection_threads VALUES
      ('root','p','{"sectionId":"one"}'),('child','p','{"lineage":{"parentThreadId":"root"}}'),
      ('helper','p','{"lineage":{"parentThreadId":"child","rootThreadId":"root"},"sectionId":"two"}'),
      ('other','p','{}')`;
      yield* sql`CREATE TABLE orchestration_v2_projection_provider_threads(provider_thread_id TEXT PRIMARY KEY, driver TEXT, provider_instance_id TEXT)`;
      yield* sql`INSERT INTO orchestration_v2_projection_provider_threads VALUES ('plan','codex','plan'), ('api','claudeAgent','api')`;
      yield* sql`CREATE TABLE orchestration_v2_projection_run_attempts(attempt_id TEXT PRIMARY KEY,run_id TEXT)`;
      yield* sql`CREATE TABLE orchestration_v2_projection_runs(run_id TEXT PRIMARY KEY,payload_json TEXT)`;
      yield* sql`CREATE TABLE orchestration_v2_projection_provider_turns(thread_id TEXT, provider_thread_id TEXT,run_attempt_id TEXT,started_at TEXT,payload_json TEXT)`;
      yield* clientUsageIndex;
      for (const [thread, provider, start] of [
        ["other", "plan", "2026-03-01T05:59:59.999Z"],
        ["root", "plan", "2026-03-01T06:00:00.000Z"],
        ["root", "plan", "2026-03-02T06:00:00.000Z"],
        ["child", "plan", "2026-03-08T06:00:00.000Z"],
        ["other", "plan", "2026-03-09T06:00:00.000Z"],
        ["helper", "api", "2026-04-01T04:59:59.999Z"],
        ["helper", "api", "2026-04-01T05:00:00.000Z"],
      ] as const) {
        const payload = JSON.stringify({
          model: provider === "api" ? "claude-haiku-5-5" : "gpt-6.2-sol",
          turnTokenUsage: {
            usageStatus: "complete",
            usageScope: "main_agent",
            hasSubagents: false,
            inputTokens: 1000,
            cachedInputTokens: 500,
            outputTokens: 100,
            reasoningTokens: 25,
          },
        });
        yield* sql`INSERT INTO orchestration_v2_projection_provider_turns VALUES(${thread},${provider},NULL,${start},${payload})`;
      }
      const provider = (id: string, type: string): ServerProvider => ({
        instanceId: ProviderInstanceId.make(id),
        driver: ProviderDriverKind.make(id === "api" ? "claudeAgent" : "codex"),
        enabled: true,
        installed: true,
        version: null,
        status: "ready",
        models: [],
        skills: [],
        slashCommands: [],
        checkedAt: "2026-03-01T00:00:00Z",
        auth: { status: "authenticated", type },
      });
      const registry = Context.get(
        yield* Layer.build(ProviderRegistry.layerEmpty),
        ProviderRegistry.ProviderRegistry,
      );
      const layer = ClientUsage.layer.pipe(
        Layer.provide(
          Layer.succeed(ProviderRegistry.ProviderRegistry, {
            ...registry,
            getProviders: Effect.succeed([provider("api", "apiKey"), provider("plan", "chatgpt")]),
          }),
        ),
      );
      const service = Context.get(yield* Layer.build(layer), ClientUsage.ClientUsage);
      const report = yield* service.read(clientUsageMonth("2026-03")!);
      assert.deepStrictEqual(
        report.sections.map((s) => [s.clientName, s.tokens, s.chatCount]),
        [
          ["First", 4400, 3],
          ["No client", 1100, 1],
          ["Second", 0, 0],
        ],
      );
      const first = report.sections[0]!;
      assert.deepStrictEqual(
        first.rows.map((r) => [r.billing, r.provider, r.tokens, r.chatCount]),
        [
          ["API key", "Claude", 1100, 1],
          ["Plan", "Codex", 3300, 2],
        ],
      );
      assert.closeTo(first.estimatedCostUsd!, 0.006255, 1e-9);
      const auth = Context.get(
        yield* Layer.build(layerEnvironmentAuth("t3-client-usage-")),
        EnvironmentAuth.EnvironmentAuth,
      );
      const reader = yield* auth.issueSession({ scopes: [AuthOrchestrationReadScope] });
      const restricted = yield* auth.issueSession({ scopes: [AuthAccessReadScope] });
      const route = yield* HttpRouter.toHttpEffect(layerClientUsageRoute);
      const request = (query: string, deny = false) =>
        route.pipe(
          Effect.provideService(EnvironmentAuth.EnvironmentAuth, auth),
          Effect.provideService(ClientUsage.ClientUsage, service),
          Effect.provideService(
            HttpServerRequest.HttpServerRequest,
            HttpServerRequest.fromWeb(
              new Request("http://localhost/api/usage/client?" + query, {
                headers: { authorization: "Bearer " + (deny ? restricted : reader).token },
              }),
            ),
          ),
        );
      const response = yield* request("sectionId=one&month=2026-03");
      assert.strictEqual(response.status, 200);
      assert.deepStrictEqual(
        yield* Effect.promise(() => HttpServerResponse.toWeb(response).json()),
        {
          ...report,
          sections: [first],
        },
      );
      assert.strictEqual((yield* request("sectionId=one&month=2026-13")).status, 400);
      assert.strictEqual((yield* request("sectionId=absent&month=2026-03")).status, 404);
      assert.strictEqual((yield* request("sectionId=one&month=2026-03", true)).status, 403);
    }).pipe(Effect.scoped, Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
