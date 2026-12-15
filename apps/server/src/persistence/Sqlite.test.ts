// oxlint-disable effecttsgo/node-builtin-import -- makes temp database dirs synchronously; worker_threads is a type-only import for a mock
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type * as NodeWorkerThreads from "node:worker_threads";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import { vi } from "vite-plus/test";

import * as ServerConfig from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ServerOwnership from "../serverOwnership.ts";
import { BUILD_MIGRATION_HEAD, migrationManifest, runMigrations } from "./Migrations.ts";
import * as SqlitePersistence from "./Sqlite.ts";

const workerData = vi.hoisted((): Array<unknown> => []);

vi.mock("node:worker_threads", async (importOriginal) => {
  const actual = await importOriginal<typeof NodeWorkerThreads>();
  class RecordedWorker extends actual.Worker {
    constructor(...args: ConstructorParameters<typeof actual.Worker>) {
      super(...args);
      workerData.push(args[1]?.workerData);
    }
  }
  return { ...actual, Worker: RecordedWorker };
});

it.effect("upgrades an existing database on a read-write worker connection", () => {
  const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-sqlite-upgrade-"));
  const dbPath = NodePath.join(tempDir, "state.sqlite");

  return Effect.gen(function* () {
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`PRAGMA journal_mode = WAL;`;
      yield* runMigrations({ toMigrationInclusive: 84 });
    }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
    const startedBefore = workerData.length;

    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const rows = yield* sql<{ readonly migration_id: number; readonly name: string }>`
        SELECT migration_id, name FROM effect_sql_migrations ORDER BY migration_id
      `;
      assert.deepStrictEqual(
        rows.map((row) => [row.migration_id, row.name] as const),
        migrationManifest,
      );
      assert.deepStrictEqual(
        yield* sql`
          SELECT name FROM sqlite_schema WHERE type = 'index' AND name IN (
            'orchestration_v2_projection_nodes_parent_idx',
            'orchestration_v2_projection_nodes_provider_turn_idx',
            'orchestration_v2_projection_turn_items_provider_turn_idx'
          )
        `,
        [],
      );
    }).pipe(
      Effect.provide(
        SqlitePersistence.layerFromPath(dbPath).pipe(Layer.provide(NodeServices.layer)),
      ),
    );
    assert.deepInclude(workerData.slice(startedBefore), {
      filename: dbPath,
      readOnly: false,
      requireWal: false,
      allowExtension: false,
      prepareCacheSize: 200,
    });
  }).pipe(
    Effect.ensuring(Effect.sync(() => NodeFS.rmSync(tempDir, { recursive: true, force: true }))),
  );
});

const ownT3Home = Effect.fn(function* () {
  const { serverRuntimeStatePath } = yield* ServerConfig.ServerConfig;
  // An empty home, so no boot service installed on this machine is read.
  const home = yield* (yield* FileSystem.FileSystem).makeTempDirectoryScoped();
  yield* ServerOwnership.acquireServerOwnership(serverRuntimeStatePath).pipe(
    Effect.provide(ProcessRunner.layer),
    Effect.provideService(HostProcess.HomeDirectory, home),
    Effect.provideService(HostProcess.Environment, {}),
  );
});

const migrateTo = (toMigrationInclusive?: number) =>
  Effect.gen(function* () {
    const { dbPath } = yield* ServerConfig.ServerConfig;
    yield* runMigrations({ toMigrationInclusive }).pipe(
      Effect.provide(NodeSqliteClient.layer({ filename: dbPath })),
    );
  });

const latestRecordedMigrationId = Effect.gen(function* () {
  const { dbPath } = yield* ServerConfig.ServerConfig;
  const rows = yield* Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return yield* sql<{ readonly id: number }>`
      SELECT MAX(migration_id) AS id FROM effect_sql_migrations
    `;
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
  return rows[0]?.id;
});

const layerT3Home = ServerConfig.layerTest(process.cwd(), { prefix: "t3-sqlite-cli-" });

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("layerCliConfig", (it) => {
  it.effect("does not migrate a T3 home a running server owns", () =>
    Effect.gen(function* () {
      const recorded = BUILD_MIGRATION_HEAD - 1;
      yield* migrateTo(recorded);
      yield* ownT3Home();

      const opened = yield* Effect.void.pipe(
        Effect.provide(SqlitePersistence.layerCliConfig),
        Effect.result,
      );

      assert.equal(yield* latestRecordedMigrationId, recorded);
      assert.equal(opened._tag, "Failure");
      if (opened._tag === "Failure") {
        assert.instanceOf(opened.failure, SqlitePersistence.ServerOwnsDatabaseError);
      }
    }).pipe(Effect.scoped, Effect.provide(layerT3Home)),
  );

  it.effect("rejects a newer schema before changing the journal mode or clearing statistics", () =>
    Effect.gen(function* () {
      const { dbPath } = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      yield* migrateTo();
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`INSERT INTO effect_sql_migrations (migration_id, name)
          VALUES (${BUILD_MIGRATION_HEAD + 1}, 'FutureLayout')`;
        yield* sql`ANALYZE`;
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));

      const before = yield* fs.readFile(dbPath);
      const failure = yield* Effect.void.pipe(
        Effect.provide(SqlitePersistence.layerCliConfig),
        Effect.flip,
      );
      assert.include(failure.message, "FutureLayout");
      assert.deepEqual(yield* fs.readFile(dbPath), before);
    }).pipe(Effect.provide(layerT3Home)),
  );

  it.effect("refuses a migration committed only in the WAL without checkpointing it", () =>
    Effect.gen(function* () {
      const { dbPath } = yield* ServerConfig.ServerConfig;
      const fs = yield* FileSystem.FileSystem;
      yield* migrateTo();
      // Save a crash snapshot before closing the last connection checkpoints the WAL.
      const { main, wal } = yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`PRAGMA journal_mode = WAL`;
        const main = yield* fs.readFile(dbPath);
        yield* sql`INSERT INTO effect_sql_migrations (migration_id, name)
          VALUES (${BUILD_MIGRATION_HEAD + 1}, 'FutureInWal')`;
        return { main, wal: yield* fs.readFile(`${dbPath}-wal`) };
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: dbPath })));
      yield* fs.writeFile(dbPath, main);
      yield* fs.writeFile(`${dbPath}-wal`, wal);

      const startedBefore = workerData.length;
      const failure = yield* Effect.void.pipe(
        Effect.provide(SqlitePersistence.layerCliConfig),
        Effect.flip,
      );
      assert.include(failure.message, "FutureInWal");
      expect(workerData.slice(startedBefore)).not.toContainEqual(
        expect.objectContaining({ filename: dbPath, readOnly: false }),
      );
      assert.deepEqual(yield* fs.readFile(dbPath), main);
      assert.deepEqual(yield* fs.readFile(`${dbPath}-wal`), wal);
    }).pipe(Effect.provide(layerT3Home)),
  );

  it.effect("opens a current T3 home while a running server owns it", () =>
    Effect.gen(function* () {
      yield* migrateTo();
      yield* ownT3Home();

      yield* Effect.void.pipe(Effect.provide(SqlitePersistence.layerCliConfig));
    }).pipe(Effect.scoped, Effect.provide(layerT3Home)),
  );

  it.effect(
    "creates the native_child_node partial index on server startup without blocking CLI opens",
    () =>
      Effect.gen(function* () {
        const plan = yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const rows = yield* sql<{ readonly detail: string }>`
          EXPLAIN QUERY PLAN
          SELECT node.payload_json
          FROM orchestration_v2_projection_nodes node
          WHERE node.thread_id = 'thread-1'
            AND node.run_id IS NULL
            AND node.kind = 'root_turn'
            AND node.provider_thread_id = 'pt-1'
          ORDER BY node.started_at DESC, node.node_id DESC
          LIMIT 1
        `;
          return rows.map((row) => row.detail);
        }).pipe(Effect.provide(SqlitePersistence.layerConfig));

        assert.isTrue(
          plan.some((detail) =>
            detail.includes("orchestration_v2_projection_nodes_native_root_turn_idx"),
          ),
        );
        assert.isFalse(plan.some((detail) => detail.includes("USE TEMP B-TREE FOR ORDER BY")));
      }).pipe(Effect.scoped, Effect.provide(layerT3Home)),
  );

  it.effect(
    "creates usage query partial indexes for native thread lookups, Codex tier events, and human prompts",
    () =>
      Effect.gen(function* () {
        const plans = yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const nativeThreadPlan = yield* sql<{ readonly detail: string }>`
            EXPLAIN QUERY PLAN
            SELECT thread_id, driver, json_extract(payload_json, '$.nativeThreadRef.nativeId')
            FROM orchestration_v2_projection_provider_threads
            WHERE thread_id IS NOT NULL
              AND json_extract(payload_json, '$.nativeThreadRef.strength') = 'strong'
              AND json_extract(payload_json, '$.nativeThreadRef.nativeId') IN ('sess-1', 'sess-2')
          `;
          const codexEventPlan = yield* sql<{ readonly detail: string }>`
            EXPLAIN QUERY PLAN
            SELECT json_extract(attempt.payload_json, '$.nativeThreadId') AS native_thread_id,
              json_extract(turn.payload_json, '$.nativeTurnRef.nativeId') AS native_turn_id,
              (
                SELECT json_extract(event.payload_json, '$.modelSelection')
                FROM orchestration_events AS event
                WHERE event.aggregate_kind = 'thread'
                  AND event.application_event_version = 2
                  AND event.stream_id = attempt.thread_id
                  AND event.event_type = 'run.updated'
                  AND json_extract(event.payload_json, '$.id') = +attempt.run_id
                  AND json_extract(event.payload_json, '$.activeAttemptId') = +attempt.attempt_id
                  AND json_extract(event.payload_json, '$.status') = 'running'
                ORDER BY event.sequence
                LIMIT 1
              ) AS selection_json
            FROM orchestration_v2_projection_provider_turns AS turn
            LEFT JOIN orchestration_v2_projection_run_attempts AS attempt
              ON attempt.attempt_id = turn.run_attempt_id
              AND attempt.thread_id = turn.thread_id
              AND attempt.provider_thread_id = turn.provider_thread_id
            WHERE json_extract(turn.payload_json, '$.nativeTurnRef.driver') = 'codex'
              AND json_extract(turn.payload_json, '$.nativeTurnRef.nativeId') IN ('turn-1')
          `;
          const userPromptPlan = yield* sql<{ readonly detail: string }>`
            EXPLAIN QUERY PLAN
            SELECT count(*)
            FROM orchestration_v2_projection_messages
            WHERE role = 'user'
              AND json_extract(payload_json, '$.notification') IS NULL
              AND COALESCE(json_extract(payload_json, '$.createdBy'), 'user') = 'user'
              AND created_at >= '2026-11-11T06:00:00.000Z'
              AND created_at < '2026-12-12T06:00:00.000Z'
          `;
          return {
            nativeThread: nativeThreadPlan.map((row) => row.detail),
            codexEvent: codexEventPlan.map((row) => row.detail),
            userPrompt: userPromptPlan.map((row) => row.detail),
          };
        }).pipe(Effect.provide(SqlitePersistence.layerConfig));

        assert.isTrue(
          plans.nativeThread.some((detail) =>
            detail.includes("orchestration_v2_provider_threads_strong_native_id_idx"),
          ),
        );
        assert.isTrue(
          plans.codexEvent.some((detail) =>
            detail.includes("idx_orchestration_events_v2_run_updated_running"),
          ),
        );
        assert.isTrue(
          plans.userPrompt.some((detail) =>
            detail.includes("orchestration_v2_projection_messages_user_prompts_created_idx"),
          ),
        );
      }).pipe(Effect.scoped, Effect.provide(layerT3Home)),
  );
});
