import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";

export const buildFoldIndexes = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;

  // A thread open scans its window by ordinal and plans folds from every item of its runs. Read
  // from the table, each row brings its payload, tool output included. The inline flag is never
  // negative: the predicate keeps every row, and only a read that names it can use these indexes.
  // ProjectionStore must spell the predicates and the two expressions the same way.
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_turn_items_window_ordinal_idx
    ON orchestration_v2_projection_turn_items(
      thread_id, ordinal, turn_item_id, run_id, type, status, node_id, inline_work_output
    )
    WHERE inline_work_output >= 0
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_turn_items_fold_run_idx
    ON orchestration_v2_projection_turn_items(
      run_id, ordinal, turn_item_id, thread_id, type, status, node_id, parent_item_id,
      inline_work_output,
      CASE WHEN type = 'dynamic_tool' AND json_valid(payload_json) THEN json_extract(payload_json, '$.toolName') END,
      CASE WHEN type = 'command_execution' AND json_valid(payload_json) THEN json_extract(payload_json, '$.input') = 'Preparing workspace' END
    )
    WHERE inline_work_output >= 0
  `;
  // The fold plan finds each item's attempt through its node's root, and node rows carry payloads.
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_nodes_root_idx
    ON orchestration_v2_projection_nodes(node_id, root_node_id)
    WHERE root_node_id IS NOT NULL
  `;
});

// The covering indexes are optional. A multi-gigabyte history can take minutes
// per table scan, longer than the desktop's entire first-start health window.
// The existing ordinal indexes still serve those reads until offline compaction.
export default Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const [size] = yield* sql<{ readonly bytes: number }>`
    SELECT page_count * page_size AS bytes FROM pragma_page_count, pragma_page_size
  `;
  if (size && size.bytes >= 4 * 1024 ** 3) {
    yield* Effect.logInfo("Deferring history covering indexes to offline database compaction");
    return;
  }
  yield* buildFoldIndexes;
});
