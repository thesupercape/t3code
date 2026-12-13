import { setupUsagePromptIndex } from "./usagePromptIndexSetup.ts";
import { UsageReadError, type UsageReportInput, type UsageReportPrompts } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import type { PromptUsageMessage } from "./usagePromptReport.ts";
import { readPromptWordIndex, runPromptWordIndexer } from "./promptWordIndex.ts";

export interface ProviderSessionThreadMapping {
  readonly threadId: string;
  readonly threadCount: number;
  readonly providerName: string | null;
  readonly providerSessionId: string;
  readonly projectId?: string | null;
  readonly projectTitle?: string | null;
  readonly sectionId?: string | null;
  readonly sectionName?: string | null;
}

function parseProjectSections(sectionsJson: string): Map<string, string> {
  const names = new Map<string, string>();
  try {
    const parsed = JSON.parse(sectionsJson) as unknown;
    if (!Array.isArray(parsed)) return names;
    for (const entry of parsed) {
      if (
        typeof entry === "object" &&
        entry !== null &&
        typeof (entry as { id?: unknown }).id === "string" &&
        typeof (entry as { name?: unknown }).name === "string"
      ) {
        const id = (entry as { id: string }).id.trim();
        const name = (entry as { name: string }).name.trim();
        if (id.length > 0 && name.length > 0) names.set(id, name);
      }
    }
  } catch {
    // Malformed sections_json should never break usage reads.
  }
  return names;
}

export class UsageProjection extends Context.Service<
  UsageProjection,
  {
    readonly getSnapshotSequence: () => Effect.Effect<
      { readonly snapshotSequence: number },
      UsageReadError
    >;
    readonly listPromptUsageMessages?: (input: {
      readonly sinceTime: string;
      readonly untilTime: string;
      readonly beforeCreatedAt: string;
      readonly beforeMessageId: string;
    }) => Effect.Effect<readonly PromptUsageMessage[], UsageReadError>;
    readonly readPromptWordIndex?: (
      input: UsageReportInput,
      readAt: string,
    ) => Effect.Effect<UsageReportPrompts, UsageReadError>;
    readonly findThreadMappingsByProviderSessionIds?: (
      ids: readonly string[],
    ) => Effect.Effect<readonly ProviderSessionThreadMapping[], UsageReadError>;
  }
>()("t3/usage/UsageProjection") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const failure = (cause: unknown) =>
    new UsageReadError({
      reason: "scanFailed",
      detail: "Usage projections could not be read.",
      cause,
    });
  // This view keeps the existing derived index on V2's authoritative human user messages.
  const existingView = yield* sql<{ readonly sql: string | null }>`
    SELECT sql FROM sqlite_master WHERE type = 'view' AND name = 'usage_prompt_messages_v2'
  `.pipe(Effect.mapError(failure));
  if (existingView.length === 0 || !(existingView[0]?.sql ?? "").includes("createdBy")) {
    yield* sql`DROP VIEW IF EXISTS usage_prompt_messages_v2`.pipe(Effect.mapError(failure));
    yield* sql`CREATE VIEW usage_prompt_messages_v2 AS
      SELECT message_id, thread_id, role, created_at, updated_at,
        coalesce(json_extract(payload_json, '$.text'), '') AS text
      FROM orchestration_v2_projection_messages
      WHERE json_extract(payload_json, '$.notification') IS NULL
        AND coalesce(json_extract(payload_json, '$.createdBy'), 'user') = 'user'`.pipe(
      Effect.mapError(failure),
    );
  }
  yield* setupUsagePromptIndex.pipe(Effect.mapError(failure));
  yield* Effect.forkScoped(runPromptWordIndexer(sql, "usage_prompt_messages_v2"));
  const schemaTables = new Set(
    (yield* sql<{ readonly name: string }>`
        SELECT name FROM sqlite_master
        WHERE type = 'table' AND name IN (
          'orchestration_v2_projection_threads',
          'projection_projects'
        )
      `.pipe(Effect.mapError(failure))).map((row) => row.name),
  );
  const hasThreadsTable = schemaTables.has("orchestration_v2_projection_threads");
  const hasProjectsTable = schemaTables.has("projection_projects");

  return UsageProjection.of({
    getSnapshotSequence: Effect.fn("UsageProjection.getSnapshotSequence")(() =>
      sql<{ snapshotSequence: number }>`
      SELECT coalesce(max(sequence), 0) AS snapshotSequence FROM orchestration_events`.pipe(
        Effect.map((rows) => rows[0] ?? { snapshotSequence: 0 }),
        Effect.mapError(failure),
      ),
    ),
    listPromptUsageMessages: Effect.fn("UsageProjection.listPromptUsageMessages")((input) =>
      sql<PromptUsageMessage>`
      SELECT message_id AS messageId, thread_id AS threadId, created_at AS createdAt,
        substr(text, 1, 262144) AS text, length(text) AS textLength
      FROM usage_prompt_messages_v2
      WHERE role = 'user' AND created_at >= ${input.sinceTime} AND created_at < ${input.untilTime}
        AND (created_at < ${input.beforeCreatedAt} OR
          (created_at = ${input.beforeCreatedAt} AND message_id < ${input.beforeMessageId}))
      ORDER BY created_at DESC, message_id DESC LIMIT 32`.pipe(Effect.mapError(failure)),
    ),
    readPromptWordIndex: Effect.fn("UsageProjection.readPromptWordIndex")((input, readAt) =>
      readPromptWordIndex(sql, input, readAt, "usage_prompt_messages_v2").pipe(
        Effect.mapError(failure),
      ),
    ),
    findThreadMappingsByProviderSessionIds: Effect.fn(
      "UsageProjection.findThreadMappingsByProviderSessionIds",
    )((ids) =>
      ids.length === 0
        ? Effect.succeed([])
        : Effect.gen(function* () {
            if (!hasThreadsTable) {
              return yield* sql<ProviderSessionThreadMapping>`WITH native AS (
                SELECT DISTINCT thread_id AS threadId, driver AS providerName,
                  json_extract(payload_json, '$.nativeThreadRef.nativeId') AS providerSessionId
                FROM orchestration_v2_projection_provider_threads
                WHERE thread_id IS NOT NULL
                  AND json_extract(payload_json, '$.nativeThreadRef.strength') = 'strong'
                  AND json_extract(payload_json, '$.nativeThreadRef.nativeId') IN ${sql.in(ids)}
              ) SELECT threadId, providerName, providerSessionId,
                count(*) OVER (PARTITION BY providerName, providerSessionId) AS threadCount FROM native`;
            }
            const rows = yield* sql<{
              readonly threadId: string;
              readonly threadCount: number;
              readonly providerName: string | null;
              readonly providerSessionId: string;
              readonly projectId: string | null;
              readonly sectionId: string | null;
            }>`WITH native AS (
              SELECT DISTINCT pt.thread_id AS threadId, pt.driver AS providerName,
                json_extract(pt.payload_json, '$.nativeThreadRef.nativeId') AS providerSessionId,
                coalesce(root.project_id, t.project_id) AS projectId,
                coalesce(json_extract(root.payload_json,'$.sectionId'),
                  json_extract(t.payload_json,'$.sectionId')) AS sectionId
              FROM orchestration_v2_projection_provider_threads pt
              LEFT JOIN orchestration_v2_projection_threads t ON t.thread_id = pt.thread_id
              LEFT JOIN orchestration_v2_projection_threads root ON root.thread_id =
                coalesce(json_extract(t.payload_json,'$.lineage.rootThreadId'),json_extract(t.payload_json,'$.lineage.parentThreadId'))
              WHERE pt.thread_id IS NOT NULL
                AND json_extract(pt.payload_json, '$.nativeThreadRef.strength') = 'strong'
                AND json_extract(pt.payload_json, '$.nativeThreadRef.nativeId') IN ${sql.in(ids)}
            ) SELECT threadId, providerName, providerSessionId, projectId, sectionId,
              count(*) OVER (PARTITION BY providerName, providerSessionId) AS threadCount FROM native`;
            if (!hasProjectsTable || rows.length === 0) return rows;
            const projects = yield* sql<{
              readonly project_id: string;
              readonly title: string;
              readonly sections_json: string;
            }>`SELECT project_id, title, sections_json FROM projection_projects WHERE deleted_at IS NULL`;
            const projectTitles = new Map<string, string>();
            const sectionNames = new Map<string, string>();
            for (const project of projects) {
              projectTitles.set(project.project_id, project.title);
              for (const [sectionId, sectionName] of parseProjectSections(project.sections_json)) {
                sectionNames.set(sectionId, sectionName);
              }
            }
            return rows.map((row): ProviderSessionThreadMapping => ({
              ...row,
              projectTitle:
                row.projectId === null ? null : (projectTitles.get(row.projectId) ?? null),
              sectionName:
                row.sectionId === null ? null : (sectionNames.get(row.sectionId) ?? null),
            }));
          }).pipe(Effect.mapError(failure)),
    ),
  });
});

export const layer = Layer.effect(UsageProjection, make);
