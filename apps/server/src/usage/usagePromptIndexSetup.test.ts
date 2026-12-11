import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import { UsageDay } from "@t3tools/contracts";
import { setupUsagePromptIndex } from "./usagePromptIndexSetup.ts";
import { readPromptWordIndex, warmPromptWordIndexBatch } from "./promptWordIndex.ts";

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))("V2 prompt word index", (it) => {
  it.effect("indexes real prompts and updates or deletes their derived words", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      yield* sql`CREATE TABLE orchestration_v2_projection_messages (
      message_id TEXT PRIMARY KEY, thread_id TEXT, role TEXT, created_at TEXT, updated_at TEXT, payload_json TEXT)`;
      yield* sql`CREATE VIEW usage_prompt_messages_v2 AS SELECT message_id, thread_id, role, created_at, updated_at,
      json_extract(payload_json, '$.text') AS text FROM orchestration_v2_projection_messages
      WHERE json_extract(payload_json, '$.notification') IS NULL`;
      yield* setupUsagePromptIndex;
      yield* setupUsagePromptIndex;
      const at = "2026-10-19T06:00:00.000Z";
      yield* sql`INSERT INTO orchestration_v2_projection_messages VALUES ('prompt', 'thread', 'user', ${at}, ${at}, '{"text":"build build"}')`;
      yield* sql`INSERT INTO orchestration_v2_projection_messages VALUES ('notice', 'thread', 'user', ${at}, ${at}, '{"text":"private notice", "notification":{"summary":"notice"}}')`;
      assert.strictEqual(yield* warmPromptWordIndexBatch(sql), 1);
      const input = {
        mode: "prompts" as const,
        sinceDay: UsageDay.make("2026-10-19"),
        untilDay: UsageDay.make("2026-10-19"),
        timeZone: "UTC",
      };
      const report = yield* readPromptWordIndex(sql, input, at);
      assert.strictEqual(report.totals.prompts, 1);
      assert.strictEqual(report.totals.words, 2);
      yield* setupUsagePromptIndex;
      assert.strictEqual((yield* readPromptWordIndex(sql, input, at)).totals.words, 2);
      yield* sql`UPDATE orchestration_v2_projection_messages SET payload_json = '{"text":"updated"}' WHERE message_id = 'prompt'`;
      assert.strictEqual(yield* warmPromptWordIndexBatch(sql), 1);
      assert.strictEqual((yield* readPromptWordIndex(sql, input, at)).totals.words, 1);
      yield* sql`DELETE FROM orchestration_v2_projection_messages WHERE message_id = 'prompt'`;
      assert.strictEqual((yield* readPromptWordIndex(sql, input, at)).totals.prompts, 0);
    }),
  );
});

it.layer(NodeSqliteClient.layer({ filename: ":memory:" }))(
  "V2 prompt word index human-only filtering and covering index",
  (it) => {
    it.effect(
      "excludes agent-authored user messages, purges stale agent rows on trigger upgrade, and uses covering term index",
      () =>
        Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient;
          const at = "2026-10-20T06:00:00.000Z";
          yield* sql`CREATE TABLE orchestration_v2_projection_messages (
          message_id TEXT PRIMARY KEY, thread_id TEXT, role TEXT, created_at TEXT, updated_at TEXT, payload_json TEXT)`;
          yield* sql`CREATE VIEW usage_prompt_messages_v2 AS
          SELECT message_id, thread_id, role, created_at, updated_at,
            coalesce(json_extract(payload_json, '$.text'), '') AS text
          FROM orchestration_v2_projection_messages
          WHERE json_extract(payload_json, '$.notification') IS NULL
            AND coalesce(json_extract(payload_json, '$.createdBy'), 'user') = 'user'`;
          // Simulate pre-upgrade tables + old trigger that indexed agent-created user messages.
          yield* sql`CREATE TABLE usage_prompt_words_v1 (
          message_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, created_at TEXT NOT NULL,
          words INTEGER, characters INTEGER NOT NULL)`;
          yield* sql`CREATE TABLE usage_prompt_terms_v1 (
          message_id TEXT NOT NULL REFERENCES usage_prompt_words_v1(message_id) ON DELETE CASCADE,
          word TEXT NOT NULL, occurrences INTEGER NOT NULL, frequent INTEGER NOT NULL,
          PRIMARY KEY(word, message_id))`;
          yield* sql`CREATE TABLE usage_prompt_pending_v1 (
          message_id TEXT PRIMARY KEY, generation INTEGER NOT NULL DEFAULT 1)`;
          yield* sql`CREATE TRIGGER usage_prompt_words_v2_inserted
          AFTER INSERT ON orchestration_v2_projection_messages WHEN NEW.role = 'user' AND json_extract(NEW.payload_json, '$.notification') IS NULL
          BEGIN INSERT INTO usage_prompt_pending_v1(message_id) VALUES (NEW.message_id); END`;
          yield* sql`INSERT INTO orchestration_v2_projection_messages VALUES ('human-1', 't1', 'user', ${at}, ${at}, '{"text":"reconcile bank", "createdBy":"user"}')`;
          yield* sql`INSERT INTO orchestration_v2_projection_messages VALUES ('agent-1', 't2', 'user', ${at}, ${at}, '{"text":"automated subagent boilerplate", "createdBy":"agent"}')`;
          yield* sql`INSERT INTO usage_prompt_words_v1 VALUES ('agent-1', 't2', ${at}, 3, 30)`;
          yield* sql`INSERT INTO usage_prompt_terms_v1 VALUES ('agent-1', 'boilerplate', 1, 1)`;

          yield* setupUsagePromptIndex;
          assert.strictEqual(yield* warmPromptWordIndexBatch(sql), 1);

          // New agent message after upgrade must not enqueue.
          yield* sql`INSERT INTO orchestration_v2_projection_messages VALUES ('agent-2', 't3', 'user', ${at}, ${at}, '{"text":"more boilerplate", "createdBy":"agent"}')`;
          assert.strictEqual(yield* warmPromptWordIndexBatch(sql), 0);

          const input = {
            mode: "prompts" as const,
            sinceDay: UsageDay.make("2026-10-20"),
            untilDay: UsageDay.make("2026-10-20"),
            timeZone: "UTC",
          };
          const report = yield* readPromptWordIndex(sql, input, at);
          assert.strictEqual(report.totals.prompts, 1);
          assert.strictEqual(report.totals.words, 2);
          assert.strictEqual(report.totals.threads, 1);
          assert.deepStrictEqual(
            report.words.map((row) => row.word),
            ["bank", "reconcile"],
          );

          const plan = yield* sql<{ readonly detail: string }>`
          EXPLAIN QUERY PLAN
          SELECT t.word, sum(t.occurrences) AS count
          FROM usage_prompt_words_v1 w
          JOIN usage_prompt_terms_v1 t ON t.message_id = w.message_id
          WHERE w.created_at >= '2026-10-20T00:00:00.000Z'
            AND w.created_at < '2026-10-21T00:00:00.000Z'
            AND t.frequent = 1
          GROUP BY t.word
        `;
          assert.isTrue(
            plan.some((row) => row.detail.includes("idx_usage_prompt_terms_v1_frequent_message")),
          );
        }),
    );
  },
);
