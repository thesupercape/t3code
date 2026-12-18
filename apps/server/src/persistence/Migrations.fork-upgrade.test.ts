import { assert, it } from "@effect/vitest";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

import { migrationManifest, runMigrations, checkMigrationHistory } from "./Migrations.ts";

const forkMigrationHistory = [
  [81, "ProjectSections"],
  [82, "ProjectSectionHistory"],
  [83, "MessageFeedback"],
  [84, "ProjectionMessageSearchText"],
  [85, "TurnItemConversationIndex"],
  [86, "CommandReadIndexes"],
  [87, "LastExecutedRunIndex"],
  [88, "TurnItemCounts"],
  [89, "ScheduledTaskSection"],
  [90, "ProjectSectionSortOrder"],
  [91, "QueuedTurnInputIndex"],
  [92, "ProjectionProjectsCustomTitle"],
  [93, "TurnItemTypeStatusIndex"],
  [94, "ShellThreadReadIndexes"],
  [95, "AuthConnectDevices"],
  [96, "AuthConnectDeniedRequests"],
  [97, "QueuedTurnInputIndexJsonValid"],
  [98, "ProviderTurnAttemptIndex"],
  [99, "TurnItemMessageOrdinalIndex"],
  [100, "TurnItemInlineWorkOutput"],
  [101, "RepairStaleTitleRegeneration"],
] as const;

it.effect("upgrades 278/279 and preserves its ledger and fork records", () =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* runMigrations({ toMigrationInclusive: 101 });
    const ledger = sql<{ readonly id: number; readonly name: string; readonly created_at: string }>`
      SELECT migration_id AS id, name, created_at FROM effect_sql_migrations ORDER BY id
    `;
    const old = yield* ledger;
    assert.deepEqual(
      old.filter((row) => row.id >= 81).map(({ id, name }) => [id, name] as const),
      [...forkMigrationHistory],
    );

    yield* sql`
      INSERT INTO projection_projects (
        project_id, title, workspace_root, scripts_json, created_at, updated_at,
        sections_json, section_history_json, unsorted_section_collapsed, section_sort_order
      ) VALUES ('project', 'Test', '/fixture', '[]', '2026-12-01', '2026-12-01',
                '[{"id":"section"}]', '[{"id":"section"}]', 1, 'manual')
    `;
    yield* sql`
      INSERT INTO scheduled_tasks (
        task_id, title, prompt, enabled, schedule_json, project_id, thread_id, thread_mode,
        workspace_strategy_json, model_selection_json, runtime_mode, interaction_mode,
        created_by, creation_source, created_at, updated_at, last_run_status, run_count, section_id
      ) VALUES ('task', 'Test', 'Test', 0, '{}', 'project', 'thread', 'continue',
                '{}', '{}', 'full-access', 'default', 'user', 'web',
                '2026-12-01', '2026-12-01', 'never', 0, 'section')
    `;
    yield* sql`
      INSERT INTO message_feedback_events (request_id, thread_id, message_id, payload_json)
      VALUES ('request', 'thread', 'message', '{"rating":"helpful"}')
    `;
    yield* sql`
      INSERT INTO message_feedback_current (thread_id, message_id, sequence, payload_json)
      VALUES ('thread', 'message', 1, '{"rating":"helpful"}')
    `;

    const forkRows = Effect.all([
      sql`SELECT sections_json, section_history_json, unsorted_section_collapsed, section_sort_order FROM projection_projects`,
      sql`SELECT task_id, section_id, thread_id FROM scheduled_tasks`,
      sql`SELECT * FROM message_feedback_events`,
      sql`SELECT * FROM message_feedback_current`,
    ]);
    const before = yield* forkRows;

    const appended = yield* runMigrations();
    assert.lengthOf(appended, 66);
    assert.deepEqual(appended[0], [102, "IssueTrackerBindings"]);
    assert.deepEqual(appended[39], [141, "ClientUsageIndex"]);
    assert.deepEqual(appended[55], [157, "WebhookTaskDueIndex"]);
    assert.deepEqual(appended.at(-1), [167, "TimelineHistoryReadIndexes"]);
    const after = yield* ledger;
    assert.deepEqual(after.slice(0, 101), old);
    assert.deepEqual(
      after.map(({ id, name }) => [id, name] as const),
      migrationManifest,
    );
    assert.deepEqual(yield* forkRows, before);
    assert.equal(checkMigrationHistory(after, 101).reason, undefined);
    assert.deepEqual(yield* runMigrations(), []);
    assert.deepEqual(yield* sql`PRAGMA integrity_check`, [{ integrity_check: "ok" }]);
  }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: ":memory:" }))),
);
