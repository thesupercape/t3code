import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Migrator from "effect/sql/Migrator";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as SqlError from "effect/sql/SqlError";
import * as Option from "effect/Option";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";
import * as Ref from "effect/Ref";
import * as DatabaseMigrationProgress from "./DatabaseMigrationProgress.ts";
import {
  DATABASE_MIGRATIONS_FINISHED_MESSAGE,
  DATABASE_MIGRATIONS_STARTED_MESSAGE,
  formatDatabaseMigrationProgress,
} from "@t3tools/shared/databaseMigrationLog";
import { reconcileForkMigrations, recognizedForkHistory } from "./reconcileForkMigrations.ts";
import {
  reconciledV2PreviewHistory,
  reconcileV2PreviewMigration,
} from "./reconcileV2PreviewMigration.ts";

const migrationEntries = [
  [1, "OrchestrationEvents", () => import("./Migrations/001_OrchestrationEvents.ts")],
  [
    2,
    "OrchestrationCommandReceipts",
    () => import("./Migrations/002_OrchestrationCommandReceipts.ts"),
  ],
  [3, "CheckpointDiffBlobs", () => import("./Migrations/003_CheckpointDiffBlobs.ts")],
  [4, "ProviderSessionRuntime", () => import("./Migrations/004_ProviderSessionRuntime.ts")],
  [5, "Projections", () => import("./Migrations/005_Projections.ts")],
  [
    6,
    "ProjectionThreadSessionRuntimeModeColumns",
    () => import("./Migrations/006_ProjectionThreadSessionRuntimeModeColumns.ts"),
  ],
  [
    7,
    "ProjectionThreadMessageAttachments",
    () => import("./Migrations/007_ProjectionThreadMessageAttachments.ts"),
  ],
  [
    8,
    "ProjectionThreadActivitySequence",
    () => import("./Migrations/008_ProjectionThreadActivitySequence.ts"),
  ],
  [9, "ProviderSessionRuntimeMode", () => import("./Migrations/009_ProviderSessionRuntimeMode.ts")],
  [
    10,
    "ProjectionThreadsRuntimeMode",
    () => import("./Migrations/010_ProjectionThreadsRuntimeMode.ts"),
  ],
  [
    11,
    "OrchestrationThreadCreatedRuntimeMode",
    () => import("./Migrations/011_OrchestrationThreadCreatedRuntimeMode.ts"),
  ],
  [
    12,
    "ProjectionThreadsInteractionMode",
    () => import("./Migrations/012_ProjectionThreadsInteractionMode.ts"),
  ],
  [
    13,
    "ProjectionThreadProposedPlans",
    () => import("./Migrations/013_ProjectionThreadProposedPlans.ts"),
  ],
  [
    14,
    "ProjectionThreadProposedPlanImplementation",
    () => import("./Migrations/014_ProjectionThreadProposedPlanImplementation.ts"),
  ],
  [
    15,
    "ProjectionTurnsSourceProposedPlan",
    () => import("./Migrations/015_ProjectionTurnsSourceProposedPlan.ts"),
  ],
  [
    16,
    "CanonicalizeModelSelections",
    () => import("./Migrations/016_CanonicalizeModelSelections.ts"),
  ],
  [
    17,
    "ProjectionThreadsArchivedAt",
    () => import("./Migrations/017_ProjectionThreadsArchivedAt.ts"),
  ],
  [
    18,
    "ProjectionThreadsArchivedAtIndex",
    () => import("./Migrations/018_ProjectionThreadsArchivedAtIndex.ts"),
  ],
  [
    19,
    "ProjectionSnapshotLookupIndexes",
    () => import("./Migrations/019_ProjectionSnapshotLookupIndexes.ts"),
  ],
  [20, "AuthAccessManagement", () => import("./Migrations/020_AuthAccessManagement.ts")],
  [21, "AuthSessionClientMetadata", () => import("./Migrations/021_AuthSessionClientMetadata.ts")],
  [
    22,
    "AuthSessionLastConnectedAt",
    () => import("./Migrations/022_AuthSessionLastConnectedAt.ts"),
  ],
  [
    23,
    "ProjectionThreadShellSummary",
    () => import("./Migrations/023_ProjectionThreadShellSummary.ts"),
  ],
  [
    24,
    "BackfillProjectionThreadShellSummary",
    () => import("./Migrations/024_BackfillProjectionThreadShellSummary.ts"),
  ],
  [
    25,
    "CleanupInvalidProjectionPendingApprovals",
    () => import("./Migrations/025_CleanupInvalidProjectionPendingApprovals.ts"),
  ],
  [
    26,
    "CanonicalizeModelSelectionOptions",
    () => import("./Migrations/026_CanonicalizeModelSelectionOptions.ts"),
  ],
  [
    27,
    "ProviderSessionRuntimeInstanceId",
    () => import("./Migrations/027_ProviderSessionRuntimeInstanceId.ts"),
  ],
  [
    28,
    "ProjectionThreadSessionInstanceId",
    () => import("./Migrations/028_ProjectionThreadSessionInstanceId.ts"),
  ],
  [
    29,
    "ProjectionThreadDetailOrderingIndexes",
    () => import("./Migrations/029_ProjectionThreadDetailOrderingIndexes.ts"),
  ],
  [
    30,
    "ProjectionThreadShellArchiveIndexes",
    () => import("./Migrations/030_ProjectionThreadShellArchiveIndexes.ts"),
  ],
  [31, "AuthAuthorizationScopes", () => import("./Migrations/031_AuthAuthorizationScopes.ts")],
  [
    32,
    "AuthPairingProofKeyThumbprint",
    () => import("./Migrations/032_AuthPairingProofKeyThumbprint.ts"),
  ],
  [33, "ProjectionThreadsSettled", () => import("./Migrations/033_ProjectionThreadsSettled.ts")],
  [34, "ProjectionThreadsSnoozed", () => import("./Migrations/034_ProjectionThreadsSnoozed.ts")],
  [
    35,
    "ProjectionThreadTitleRegeneration",
    () => import("./Migrations/035_ProjectionThreadTitleRegeneration.ts"),
  ],
  [36, "ProjectionThreadsPinned", () => import("./Migrations/036_ProjectionThreadsPinned.ts")],
  [
    37,
    "ProjectionTurnsKeysetIndex",
    () => import("./Migrations/037_ProjectionTurnsKeysetIndex.ts"),
  ],
  [
    38,
    "ProjectionThreadsPinOrderKey",
    () => import("./Migrations/038_ProjectionThreadsPinOrderKey.ts"),
  ],
  [
    39,
    "ProjectionProjectsDefaultThreadEnvMode",
    () => import("./Migrations/039_ProjectionProjectsDefaultThreadEnvMode.ts"),
  ],
  [
    40,
    "ProjectionProjectFaviconPath",
    () => import("./Migrations/040_ProjectionProjectFaviconPath.ts"),
  ],
  [
    41,
    "AuthSessionClientConnection",
    () => import("./Migrations/041_AuthSessionClientConnection.ts"),
  ],
  [
    42,
    "ProjectionThreadLinkedPullRequest",
    () => import("./Migrations/042_ProjectionThreadLinkedPullRequest.ts"),
  ],
  [
    43,
    "ProjectionThreadsUnsettledAt",
    () => import("./Migrations/043_ProjectionThreadsUnsettledAt.ts"),
  ],
  [
    44,
    "ClearAutomaticProjectModelDefaults",
    () => import("./Migrations/044_ClearAutomaticProjectModelDefaults.ts"),
  ],
  [
    45,
    "ProjectionProjectsAutoPull",
    () => import("./Migrations/045_ProjectionProjectsAutoPull.ts"),
  ],
  [
    46,
    "RepairAutomaticSettlementTimestamps",
    () => import("./Migrations/046_RepairAutomaticSettlementTimestamps.ts"),
  ],
  [47, "ProjectionProjectIcon", () => import("./Migrations/047_ProjectionProjectIcon.ts")],
  [
    48,
    "ProjectionThreadBranchPullRequest",
    () => import("./Migrations/048_ProjectionThreadBranchPullRequest.ts"),
  ],
  [
    49,
    "ProjectionThreadsActiveOrderKey",
    () => import("./Migrations/049_ProjectionThreadsActiveOrderKey.ts"),
  ],
  [
    50,
    "ProjectionThreadPullRequests",
    () => import("./Migrations/050_ProjectionThreadPullRequests.ts"),
  ],
  [
    51,
    "ProjectionThreadMessageContext",
    () => import("./Migrations/051_ProjectionThreadMessageContext.ts"),
  ],
  [
    52,
    "ProjectionThreadTitleState",
    () => import("./Migrations/052_ProjectionThreadTitleState.ts"),
  ],
  [53, "PullRequestFilesViewed", () => import("./Migrations/053_PullRequestFilesViewed.ts")],
  [
    54,
    "ProjectionThreadsAutoSettleDisabledAt",
    () => import("./Migrations/054_ProjectionThreadsAutoSettleDisabledAt.ts"),
  ],
  [55, "OrchestrationV2", () => import("./Migrations/055_OrchestrationV2.ts")],
  [
    56,
    "RemoveRedundantProjectionIndexes",
    () => import("./Migrations/056_RemoveRedundantProjectionIndexes.ts"),
  ],
  [57, "ScheduledTaskWebhooks", () => import("./Migrations/057_ScheduledTaskWebhooks.ts")],
  [58, "WebhookRelayDeliveries", () => import("./Migrations/058_WebhookRelayDeliveries.ts")],
  [59, "McpAppModelContext", () => import("./Migrations/059_McpAppModelContext.ts")],
  [
    60,
    "ThreadSnapshotWindowIndexes",
    () => import("./Migrations/060_ThreadSnapshotWindowIndexes.ts"),
  ],
  [61, "PullRequestReviewGuides", () => import("./Migrations/061_PullRequestReviewGuides.ts")],
  [62, "ThreadFailureLookupIndex", () => import("./Migrations/062_ThreadFailureLookupIndex.ts")],
  [63, "DropUnusedV1Projections", () => import("./Migrations/063_DropUnusedV1Projections.ts")],
  [
    64,
    "CanonicalizeThreadPullRequestLinks",
    () => import("./Migrations/064_CanonicalizeThreadPullRequestLinks.ts"),
  ],
  [65, "CodexUsageNativeTurnIndex", () => import("./Migrations/065_CodexUsageNativeTurnIndex.ts")],
  [
    66,
    "RepairClientSettlementTimestamps",
    () => import("./Migrations/066_RepairClientSettlementTimestamps.ts"),
  ],
  [67, "WebhookDedupe", () => import("./Migrations/067_WebhookDedupe.ts")],
  [68, "ShellStopRequestIndex", () => import("./Migrations/068_ShellStopRequestIndex.ts")],
  [69, "ThreadMessageSearch", () => import("./Migrations/069_ThreadMessageSearch.ts")],
  [70, "PeerLinks", () => import("./Migrations/070_PeerLinks.ts")],
  [71, "PeerLinkFence", () => import("./Migrations/071_PeerLinkFence.ts")],
  [72, "WaitingLinkRequestIndex", () => import("./Migrations/072_WaitingLinkRequestIndex.ts")],
  [73, "ActiveTurnItemIndexes", () => import("./Migrations/073_ActiveTurnItemIndexes.ts")],
  [
    74,
    "ExcludeAttachmentPlaceholdersFromSearch",
    () => import("./Migrations/074_ExcludeAttachmentPlaceholdersFromSearch.ts"),
  ],
  [75, "SubagentDeliveryState", () => import("./Migrations/075_SubagentDeliveryState.ts")],
  [
    76,
    "ProjectionProjectsPinArchive",
    () => import("./Migrations/076_ProjectionProjectsPinArchive.ts"),
  ],
  [
    77,
    "RepairBooleanSettledOverride",
    () => import("./Migrations/077_RepairBooleanSettledOverride.ts"),
  ],
  [
    78,
    "DropOrchestrationEventCorrelationIndex",
    () => import("./Migrations/078_DropOrchestrationEventCorrelationIndex.ts"),
  ],
  [79, "DelegatedRecoveryIndexes", () => import("./Migrations/079_DelegatedRecoveryIndexes.ts")],
  [80, "ScheduledTaskThreadMode", () => import("./Migrations/080_ScheduledTaskThreadMode.ts")],
  [81, "ProjectSections", () => import("./Migrations/081_ProjectSections.ts")],
  [82, "ProjectSectionHistory", () => import("./Migrations/082_ProjectSectionHistory.ts")],
  [83, "MessageFeedback", () => import("./Migrations/083_MessageFeedback.ts")],
  [
    84,
    "ProjectionMessageSearchText",
    () => import("./Migrations/084_ProjectionMessageSearchText.ts"),
  ],
  [85, "TurnItemConversationIndex", () => import("./Migrations/085_TurnItemConversationIndex.ts")],
  [86, "CommandReadIndexes", () => import("./Migrations/086_CommandReadIndexes.ts")],
  [87, "LastExecutedRunIndex", () => import("./Migrations/087_LastExecutedRunIndex.ts")],
  [88, "TurnItemCounts", () => import("./Migrations/088_TurnItemCounts.ts")],
  [89, "ScheduledTaskSection", () => import("./Migrations/089_ScheduledTaskSection.ts")],
  [90, "ProjectSectionSortOrder", () => import("./Migrations/090_ProjectSectionSortOrder.ts")],
  [91, "QueuedTurnInputIndex", () => import("./Migrations/091_QueuedTurnInputIndex.ts")],
  [
    92,
    "ProjectionProjectsCustomTitle",
    () => import("./Migrations/092_ProjectionProjectsCustomTitle.ts"),
  ],
  [93, "TurnItemTypeStatusIndex", () => import("./Migrations/093_TurnItemTypeStatusIndex.ts")],
  [94, "ShellThreadReadIndexes", () => import("./Migrations/094_ShellThreadReadIndexes.ts")],
  [95, "AuthConnectDevices", () => import("./Migrations/095_AuthConnectDevices.ts")],
  [96, "AuthConnectDeniedRequests", () => import("./Migrations/096_AuthConnectDeniedRequests.ts")],
  [
    97,
    "QueuedTurnInputIndexJsonValid",
    () => import("./Migrations/097_QueuedTurnInputIndexJsonValid.ts"),
  ],
  [98, "ProviderTurnAttemptIndex", () => import("./Migrations/098_ProviderTurnAttemptIndex.ts")],
  [
    99,
    "TurnItemMessageOrdinalIndex",
    () => import("./Migrations/099_TurnItemMessageOrdinalIndex.ts"),
  ],
  [100, "TurnItemInlineWorkOutput", () => import("./Migrations/100_TurnItemInlineWorkOutput.ts")],
  [
    101,
    "RepairStaleTitleRegeneration",
    () => import("./Migrations/101_RepairStaleTitleRegeneration.ts"),
  ],
  [102, "IssueTrackerBindings", () => import("./Migrations/102_IssueTrackerBindings.ts")],
  [103, "ActiveShellIndexIndexes", () => import("./Migrations/103_ActiveShellIndexIndexes.ts")],
  [104, "BackgroundRecoveryIndexes", () => import("./Migrations/104_BackgroundRecoveryIndexes.ts")],
  [105, "TurnStartReadIndexes", () => import("./Migrations/105_TurnStartReadIndexes.ts")],
  [106, "DelegatedTaskReadIndexes", () => import("./Migrations/106_DelegatedTaskReadIndexes.ts")],
  [107, "ThreadItemCounts", () => import("./Migrations/107_ThreadItemCounts.ts")],
  [
    108,
    "IssueTrackerAdditionalScopes",
    () => import("./Migrations/108_IssueTrackerAdditionalScopes.ts"),
  ],
  [
    109,
    "ProjectionProjectsTrackedFolders",
    () => import("./Migrations/109_ProjectionProjectsTrackedFolders.ts"),
  ],
  [110, "TaskFolders", () => import("./Migrations/110_TaskFolders.ts")],
  [111, "WorktreePathKeyIndex", () => import("./Migrations/111_WorktreePathKeyIndex.ts")],
  [112, "DeferredSlashCommandIndex", () => import("./Migrations/112_DeferredSlashCommandIndex.ts")],
  [113, "AgentFeedback", () => import("./Migrations/113_AgentFeedback.ts")],
  [114, "IssueTrackerAccounts", () => import("./Migrations/114_IssueTrackerAccounts.ts")],
  [115, "Workflows", () => import("./Migrations/115_Workflows.ts")],
  [116, "SupersededRunAttemptIndex", () => import("./Migrations/116_SupersededRunAttemptIndex.ts")],
  [117, "LayoutCommandApprovals", () => import("./Migrations/117_LayoutCommandApprovals.ts")],
  [118, "WorkflowSkippedRuns", () => import("./Migrations/118_WorkflowSkippedRuns.ts")],
  [119, "WorkflowRunIndexes", () => import("./Migrations/119_WorkflowRunIndexes.ts")],
  [120, "WorkflowRunTags", () => import("./Migrations/120_WorkflowRunTags.ts")],
  [121, "ForkHistoryMembership", () => import("./Migrations/121_ForkHistoryMembership.ts")],
  [122, "WorkflowMailSender", () => import("./Migrations/122_WorkflowMailSender.ts")],
  [123, "WorkflowPools", () => import("./Migrations/123_WorkflowPools.ts")],
  [124, "WorkflowRunSubject", () => import("./Migrations/124_WorkflowRunSubject.ts")],
  [
    125,
    "PeerLinkReachabilityErrors",
    () => import("./Migrations/125_PeerLinkReachabilityErrors.ts"),
  ],
  [126, "AgentFeedbackErrorCode", () => import("./Migrations/126_AgentFeedbackErrorCode.ts")],
  [127, "WorkflowOpenedRunReceipts", () => import("./Migrations/127_WorkflowOpenedRunReceipts.ts")],
  [128, "WorkflowRunTagIndex", () => import("./Migrations/128_WorkflowRunTagIndex.ts")],
  [129, "PullRequestThreadIndex", () => import("./Migrations/129_PullRequestThreadIndex.ts")],
  [
    130,
    "WorkflowRunReferenceLookup",
    () => import("./Migrations/130_WorkflowRunReferenceLookup.ts"),
  ],
  [
    131,
    "ScheduledTaskPendingOutcome",
    () => import("./Migrations/131_ScheduledTaskPendingOutcome.ts"),
  ],
  [132, "ScheduledRunPromptIndex", () => import("./Migrations/132_ScheduledRunPromptIndex.ts")],
  [
    133,
    "RunRestartContinuationIndex",
    () => import("./Migrations/133_RunRestartContinuationIndex.ts"),
  ],
  [134, "PendingSettleScripts", () => import("./Migrations/134_PendingSettleScripts.ts")],
  [135, "CleanMessageSearchIndex", () => import("./Migrations/135_CleanMessageSearchIndex.ts")],
  [136, "WorkflowRunResultPreviews", () => import("./Migrations/136_WorkflowRunResultPreviews.ts")],
  [
    137,
    "DropCommandReceiptSequenceIndex",
    () => import("./Migrations/137_DropCommandReceiptSequenceIndex.ts"),
  ],
  [
    138,
    "StripStoredToolOutputImageBytes",
    () => import("./Migrations/138_StripStoredToolOutputImageBytes.ts"),
  ],
  [
    139,
    "RefreshLinkLabelSearchText",
    () => import("./Migrations/139_RefreshLinkLabelSearchText.ts"),
  ],
  [140, "ScheduledTaskGateScript", () => import("./Migrations/140_ScheduledTaskGateScript.ts")],
  [141, "ClientUsageIndex", () => import("./Migrations/141_ClientUsageIndex.ts")],
  [
    142,
    "DropUnusedNodeAndTurnItemIndexes",
    () => import("./Migrations/142_DropUnusedNodeAndTurnItemIndexes.ts"),
  ],
  [143, "EffectClaimIndex", () => import("./Migrations/143_EffectClaimIndex.ts")],
  [
    144,
    "ActiveShellIndexDelegatedFrom",
    () => import("./Migrations/144_ActiveShellIndexDelegatedFrom.ts"),
  ],
  [
    145,
    "TurnItemFoldPlanningIndexes",
    () => import("./Migrations/145_TurnItemFoldPlanningIndexes.ts"),
  ],
  [146, "LimitRecoveryWakeIndex", () => import("./Migrations/146_LimitRecoveryWakeIndex.ts")],
  [147, "PendingHandoffIndex", () => import("./Migrations/147_PendingHandoffIndex.ts")],
  [148, "ThreadWorktreeLookupIndex", () => import("./Migrations/148_ThreadWorktreeLookupIndex.ts")],
  [149, "IssueThreadIndex", () => import("./Migrations/149_IssueThreadIndex.ts")],
  [150, "ScheduledTaskSendMode", () => import("./Migrations/150_ScheduledTaskSendMode.ts")],
  [
    151,
    "SubagentResultTransferIndex",
    () => import("./Migrations/151_SubagentResultTransferIndex.ts"),
  ],
  [152, "EffectOutboxPruneIndex", () => import("./Migrations/152_EffectOutboxPruneIndex.ts")],
  [153, "WorkflowStepThreadIndex", () => import("./Migrations/153_WorkflowStepThreadIndex.ts")],
  [154, "HomeWidgets", () => import("./Migrations/154_HomeWidgets.ts")],
  [
    155,
    "HomeWidgetInlineWorkOutput",
    () => import("./Migrations/155_HomeWidgetInlineWorkOutput.ts"),
  ],
  [156, "ActiveThreadGroupIndex", () => import("./Migrations/156_ActiveThreadGroupIndex.ts")],
  [157, "WebhookTaskDueIndex", () => import("./Migrations/157_WebhookTaskDueIndex.ts")],
  [158, "GuestShareLookupIndex", () => import("./Migrations/158_GuestShareLookupIndex.ts")],
  [159, "RunUpdatedEventIndex", () => import("./Migrations/159_RunUpdatedEventIndex.ts")],
  [
    160,
    "WorkflowRunsByWorkflowIndex",
    () => import("./Migrations/160_WorkflowRunsByWorkflowIndex.ts"),
  ],
  [161, "WorkflowExpiryIndexes", () => import("./Migrations/161_WorkflowExpiryIndexes.ts")],
  [162, "WorkflowRunningStepIndex", () => import("./Migrations/162_WorkflowRunningStepIndex.ts")],
  [163, "FreshContextRunIndex", () => import("./Migrations/163_FreshContextRunIndex.ts")],
  [
    164,
    "WorkflowRunsParentWaitIndex",
    () => import("./Migrations/164_WorkflowRunsParentWaitIndex.ts"),
  ],
  [165, "LiveRunForkIndex", () => import("./Migrations/165_LiveRunForkIndex.ts")],
  [
    166,
    "ProjectSettledThreadsIndex",
    () => import("./Migrations/166_ProjectSettledThreadsIndex.ts"),
  ],
  [
    167,
    "TimelineHistoryReadIndexes",
    () => import("./Migrations/167_TimelineHistoryReadIndexes.ts"),
  ],
] as const;

export const migrationManifest = migrationEntries.map(([id, name]) => [id, name] as const);

// Startup screens warn before steps that scan or rewrite every turn item, event, or message.
const LONG_MIGRATION_IDS: ReadonlySet<number> = new Set([
  60, 62, 64, 66, 68, 69, 72, 73, 84, 85, 88, 91, 93, 97, 99, 100, 104, 135, 138, 139, 145, 155,
  159, 167,
]);

// On cold APFS files, skipping overflow pages defeats read-ahead during the item and event scans.
// Read sequentially alongside SQLite. Closing a second descriptor in this process would release
// SQLite's POSIX locks, so a scoped child does the read and discards the bytes.
const prefetchMigrationPages = Effect.fn("prefetchMigrationPages")(function* () {
  if ((yield* HostProcess.Platform) !== "darwin") return;
  const spawner = yield* Effect.serviceOption(ChildProcessSpawner.ChildProcessSpawner);
  if (Option.isNone(spawner)) return;
  const sql = yield* SqlClient.SqlClient;
  const [db] = yield* sql<{ file: string; bytes: number }>`
    SELECT file, page_count * page_size AS bytes
    FROM pragma_database_list, pragma_page_count, pragma_page_size
    WHERE name = 'main'
  `;
  const MiB = 1024 * 1024;
  if (!db?.file || db.bytes < 128 * MiB) return;
  const totalMemory = yield* HostProcess.TotalMemoryBytes;
  const blocks = Math.floor(totalMemory() / 2 / MiB);
  yield* spawner.value.spawn(
    ChildProcess.make("/bin/dd", [`if=${db.file}`, "of=/dev/null", "bs=1m", `count=${blocks}`], {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
    }),
  );
}, Effect.ignore);

const makeMigrationLoader = (throughId?: number): Migrator.Loader<never> =>
  Effect.succeed(
    migrationEntries
      .filter(([id]) => throughId === undefined || id <= throughId)
      .map(([id, name, load]) => [id, name, Effect.promise(load)] as const),
  );

const FIRST_V2_MIGRATION_ID = 55;
const manifestNames = new Map<number, string>(migrationManifest);
export const BUILD_MIGRATION_HEAD = Math.max(...migrationManifest.map(([id]) => id));
type MigrationRow = { readonly id: number; readonly name: string };

// A track switch is safe only when this build knows the recorded V2 history. Older
// databases can have site-local migrations before V2, so those remain warnings.
export function checkMigrationHistory(
  recorded: ReadonlyArray<MigrationRow>,
  throughId = BUILD_MIGRATION_HEAD,
) {
  const unknown = recorded.findLast(
    ({ id }) => id >= FIRST_V2_MIGRATION_ID && !manifestNames.has(id),
  );
  if (unknown) {
    return {
      reason: `This T3 Code build does not support database migration ${unknown.id}_${unknown.name}. Its latest migration is ${BUILD_MIGRATION_HEAD}. Start the build that wrote the database or update to a release that includes this migration.`,
    };
  }

  // Preview ids move before the migrator skips everything up to the highest recorded id.
  const history =
    throughId < FIRST_V2_MIGRATION_ID ? recorded : reconciledV2PreviewHistory(recorded);
  if (history === null) {
    return {
      reason:
        "Cannot upgrade V2 preview with unexpected later migrations. Start the build that wrote this database.",
    };
  }
  const latest = history.at(-1)?.id ?? 0;
  const names = new Map(history.map(({ id, name }) => [id, name]));
  for (const [id, name] of migrationManifest) {
    if (id < FIRST_V2_MIGRATION_ID || id > latest || id > throughId) continue;
    const actual = names.get(id);
    if (actual !== name) {
      return {
        reason: `This database's migration history would skip ${id}_${name} (recorded: ${actual ?? "nothing"}). Start the build that wrote it, or report this migration history so an upgrade path can be added.`,
      };
    }
  }
  return { history, latest, preview: history !== recorded };
}

export const checkMigrations = Effect.fn("checkMigrations")(function* (throughId?: number) {
  const sql = yield* SqlClient.SqlClient;
  const tables = yield* sql`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'effect_sql_migrations'
  `;
  if (tables.length === 0) return { latest: 0, preview: false };
  const recorded = yield* sql<MigrationRow>`
    SELECT migration_id AS id, name FROM effect_sql_migrations ORDER BY migration_id
  `;
  if (
    (throughId ?? BUILD_MIGRATION_HEAD) >= FIRST_V2_MIGRATION_ID &&
    recognizedForkHistory(recorded)
  ) {
    const v2 =
      yield* sql`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'orchestration_v2_events'`;
    if (v2.length === 0) {
      // Fork reconciliation replaces the pre-V2 ledger through 54, including a different row at 55.
      return { latest: FIRST_V2_MIGRATION_ID - 1, preview: false };
    }
  }
  const result = checkMigrationHistory(recorded, throughId);
  if (result.reason !== undefined) {
    return yield* new Migrator.MigrationError({ kind: "BadState", message: result.reason });
  }
  const divergent = result.history.flatMap(({ id, name }) => {
    const expected = manifestNames.get(id);
    return expected === name ? [] : [`${id}:${name} (this build: ${expected ?? "unknown"})`];
  });
  if (divergent.length > 0) {
    yield* Effect.logWarning(
      "Database migration history diverges from this build; recorded migration ids are skipped, not reconciled by name.",
    ).pipe(Effect.annotateLogs({ divergent }));
  }
  return { latest: result.latest, preview: result.preview };
});

export const isDatabaseBusy = (cause: unknown) =>
  SqlError.isSqlError(cause) && cause.reason._tag === "LockTimeoutError";

// Closing a writer can checkpoint a WAL left by a crashed server, even without a single write.
export const checkDatabaseFile = Effect.fn("checkDatabaseFile")(function* (
  filename: string,
  options?: { readonly writerWorker: boolean },
) {
  yield* checkMigrations().pipe(
    Effect.provide(NodeSqliteClient.layer({ ...options, filename, readonly: true })),
  );
});

const run = Migrator.make({});

export interface RunMigrationsOptions {
  readonly toMigrationInclusive?: number | undefined;
}

export const runMigrations = Effect.fn("runMigrations")(function* ({
  toMigrationInclusive,
}: RunMigrationsOptions = {}) {
  const progress = yield* Effect.serviceOption(DatabaseMigrationProgress.DatabaseMigrationProgress);
  const { latest: latestRecordedId, preview } = yield* checkMigrations(toMigrationInclusive);
  // The desktop waits past its readiness budget until the finished line follows this one.
  if (preview || latestRecordedId < (toMigrationInclusive ?? BUILD_MIGRATION_HEAD)) {
    yield* Effect.log(DATABASE_MIGRATIONS_STARTED_MESSAGE);
  }
  const forkMigrations =
    latestRecordedId > 0 &&
    latestRecordedId <= 55 &&
    (toMigrationInclusive === undefined || toMigrationInclusive >= FIRST_V2_MIGRATION_ID)
      ? yield* reconcileForkMigrations()
      : [];
  const previewMigrations = preview ? yield* reconcileV2PreviewMigration() : [];
  const pending = migrationEntries.filter(
    ([id]) =>
      id > latestRecordedId && (toMigrationInclusive === undefined || id <= toMigrationInclusive),
  );
  // One transaction per migration: an index build on a large database can take minutes, and a
  // restart then resumes after the last finished migration instead of rolling all of them back.
  const executedMigrations: Array<readonly [id: number, name: string]> = [
    ...forkMigrations,
    ...previewMigrations,
  ];
  yield* Effect.gen(function* () {
    if (latestRecordedId > 0 && pending.some(([id]) => id === 145 || id === 155 || id === 159)) {
      yield* prefetchMigrationPages();
    }
    for (const [index, [id, name]] of pending.entries()) {
      const step = {
        current: index + 1,
        total: pending.length,
        ...(LONG_MIGRATION_IDS.has(id) ? { long: true } : {}),
      };
      if (Option.isSome(progress)) {
        yield* Ref.set(progress.value.current, step);
      }
      if (latestRecordedId > 0) {
        yield* Effect.log(formatDatabaseMigrationProgress(step)).pipe(
          Effect.annotateLogs({
            migration: `${id}_${name}`,
            progress: `${index + 1} of ${pending.length}`,
          }),
        );
      }
      executedMigrations.push(...(yield* run({ loader: makeMigrationLoader(id) })));
    }
  }).pipe(
    Effect.scoped,
    Effect.ensuring(Option.isSome(progress) ? Ref.set(progress.value.current, null) : Effect.void),
  );
  const migrations = executedMigrations.map(([id, name]) => `${id}_${name}`);
  yield* migrations.length === 0
    ? Effect.logDebug("Database schema is current")
    : Effect.log(DATABASE_MIGRATIONS_FINISHED_MESSAGE).pipe(Effect.annotateLogs({ migrations }));

  return executedMigrations;
});
