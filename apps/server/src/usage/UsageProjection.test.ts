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
