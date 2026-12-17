import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as FeatureFlags from "@t3tools/shared/FeatureFlags";
import * as SourceControlRateLimit from "@t3tools/source-control-core/server/SourceControlRateLimit";
import * as TestSourceControlHost from "@t3tools/source-control-testing/TestSourceControlHost";
import * as Effect from "effect/Effect";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as GitManager from "../git/GitManager.ts";
import * as GitWorkflow from "../git/GitWorkflowService.ts";
import * as BackgroundCompactionService from "./BackgroundCompactionService.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as LegacyV1ThreadImporter from "./legacy/LegacyV1ThreadImporter.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import * as ThreadViewers from "./ThreadViewers.ts";
import * as TurnItemPositionStore from "./TurnItemPositionStore.ts";
import * as PullRequestFilesViewed from "../persistence/PullRequestFilesViewed.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ProjectEnrichmentService from "../project/ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "../project/ProjectFaviconResolver.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as RepositoryIdentityResolver from "../project/RepositoryIdentityResolver.ts";
import * as T3ProjectFileLoader from "../project/T3ProjectFileLoader.ts";
import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as PullRequestProviderRegistry from "../pullRequest/PullRequestProviderRegistry.ts";
import * as PullRequestReadCache from "../pullRequest/PullRequestReadCache.ts";
import * as PullRequestService from "../pullRequest/PullRequestService.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as VcsProjectConfig from "../vcs/VcsProjectConfig.ts";
import * as LayoutCommandApprovals from "../workspace/LayoutCommandApprovals.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";
import * as TaskFolderStore from "../workspace/TaskFolderStore.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";

const layerNode = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);

const layerNoScriptRunner = Layer.succeed(
  ProjectSetupScriptRunner.ProjectSetupScriptRunner,
  ProjectSetupScriptRunner.ProjectSetupScriptRunner.of({
    runForThread: () => Effect.succeed({ status: "no-script" as const }),
  }),
);

const layerEmptyIdentityResolver = Layer.succeed(
  RepositoryIdentityResolver.RepositoryIdentityResolver,
  RepositoryIdentityResolver.RepositoryIdentityResolver.of({
    resolve: () => Effect.succeed(null),
  }),
);

const makeIsolatedSupport = (prefix: string) => {
  const layerConfig = ServerConfig.layerTest(process.cwd(), { prefix }).pipe(
    Layer.provide(NodeServices.layer),
  );
  const layerSettings = ServerSettings.layerTest();
  const layerPolicy = ManagedPolicy.layerTest();
  const layerDatabase = SqlitePersistence.layerMemory;
  const layerBase = Layer.mergeAll(
    layerConfig,
    layerSettings,
    layerPolicy,
    layerDatabase,
    FeatureFlags.layer,
    FetchHttpClient.layer,
  ).pipe(Layer.provideMerge(layerNode));
  const layerWorkspacePaths = WorkspacePaths.layer.pipe(Layer.provide(layerNode));
  const layerVcsProcess = VcsProcess.layer.pipe(Layer.provide(layerNode));
  const layerGitVcsDriver = GitVcsDriver.layer.pipe(
    Layer.provide(layerVcsProcess),
    Layer.provide(layerNode),
  );
  const layerVcsRegistry = VcsDriverRegistry.layer.pipe(
    Layer.provide(VcsProjectConfig.layer),
    Layer.provide(layerVcsProcess),
    Layer.provide(layerNode),
  );
  const layerSourceControlRegistry = Layer.effect(
    SourceControlProviderRegistry.SourceControlProviderRegistry,
    SourceControlProviderRegistry.makeWithProviders([]),
  ).pipe(
    Layer.provide(Layer.mergeAll(layerVcsRegistry, TestSourceControlHost.layer())),
    Layer.provide(layerBase),
  );
  const layerProjectionStore = ProjectionStore.layer.pipe(Layer.provide(layerBase));
  const layerProjectStore = ProjectStore.layer.pipe(Layer.provide(layerBase));
  const layerEventSink = EventSink.layerFromStores.pipe(
    Layer.provide(
      Layer.mergeAll(
        EventStore.layer,
        CommandReceiptStore.layer,
        EffectOutbox.layer,
        TurnItemPositionStore.layer,
        ThreadViewers.layer,
      ),
    ),
    Layer.provide(Layer.mergeAll(layerProjectStore, layerProjectionStore)),
    Layer.provide(layerBase),
  );
  const layerProjectEnrichment = ProjectEnrichmentService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerEmptyIdentityResolver,
        ProjectFaviconResolver.layer.pipe(
          Layer.provide(Layer.mergeAll(layerWorkspacePaths, T3ProjectFileLoader.layer)),
        ),
      ),
    ),
    Layer.provide(layerNode),
  );
  const layerProjectService = ProjectService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerProjectStore,
        layerProjectionStore,
        layerEventSink,
        IdAllocator.layer,
        LegacyV1ThreadImporter.layer.pipe(Layer.provide(layerEventSink)),
        ThreadCommandExecutor.layer,
        layerWorkspacePaths,
        layerProjectEnrichment,
      ),
    ),
    Layer.provide(layerBase),
  );
  const layerPullRequestService = PullRequestService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        PullRequestProviderRegistry.layer,
        PullRequestFilesViewed.layer,
        PullRequestReadCache.layer,
        SourceControlRateLimit.layer,
        layerProjectService,
        layerEmptyIdentityResolver,
      ),
    ),
    Layer.provide(layerSourceControlRegistry),
    Layer.provide(layerBase),
  );
  const layerTextGeneration = TextGeneration.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        ProviderInstanceRegistry.layerEmpty,
        layerSourceControlRegistry,
        ProviderInstallationGate.layer,
        FetchHttpClient.layer,
      ),
    ),
    Layer.provide(layerBase),
  );
  const layerGitWorkflow = GitWorkflow.layer.pipe(
    Layer.provide(
      GitManager.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            layerSourceControlRegistry,
            layerTextGeneration,
            ProviderRegistry.layerEmpty,
            layerNoScriptRunner,
            layerProjectionStore,
            layerProjectStore,
            layerPullRequestService,
          ),
        ),
      ),
    ),
    Layer.provide(Layer.mergeAll(layerVcsRegistry, layerGitVcsDriver, layerVcsProcess)),
    Layer.provide(layerBase),
  );
  const layerTaskFolders = TaskFolders.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        TaskFolderStore.layer,
        LayoutCommandApprovals.layer,
        layerProjectStore,
        layerProjectionStore,
        layerGitWorkflow,
        layerGitVcsDriver,
        layerVcsProcess,
      ),
    ),
    Layer.provide(layerBase),
  );

  return {
    layerConfig,
    layerGitVcsDriver,
    layerVcsProcess,
    layerGitWorkflow,
    layerProjectService,
    layerTaskFolders,
  };
};

// Build isolated support layers in a private MemoMap so internal stores/services
// never collide with the caller's memoized layers (e.g. SqlitePersistence, ProjectService).
const isolateMemoMap = <A, E, R>(layer: Layer.Layer<A, E, R>): Layer.Layer<A, E, R> =>
  Layer.fromBuild((_, scope) =>
    Effect.flatMap(Layer.makeMemoMap, (isolatedMemoMap) =>
      Layer.buildWithMemoMap(layer, isolatedMemoMap, scope),
    ),
  );

// Keep repository detection, branch selection and worktree creation on the real Git path.
export const layerRealGit = isolateMemoMap(
  Layer.unwrap(
    Effect.sync(() => {
      const support = makeIsolatedSupport("t3-recreate-");
      return support.layerGitWorkflow.pipe(
        Layer.provideMerge(support.layerGitVcsDriver),
        Layer.provideMerge(support.layerVcsProcess),
        Layer.provideMerge(support.layerConfig),
        Layer.provideMerge(layerNode),
      );
    }),
  ).pipe(Layer.orDie),
);

// Real TaskFolders over an empty isolated SQLite store: no project tracks folders unless created.
export const layerNoTaskFolders = isolateMemoMap(
  Layer.unwrap(Effect.sync(() => makeIsolatedSupport("t3-task-folders-").layerTaskFolders)).pipe(
    Layer.orDie,
  ),
);

export const layer = Layer.mergeAll(
  BackgroundCompactionService.layer,
  layerNoScriptRunner,
  isolateMemoMap(
    Layer.unwrap(
      Effect.sync(() => {
        const support = makeIsolatedSupport("t3-turn-start-");
        return Layer.mergeAll(
          support.layerTaskFolders,
          support.layerGitWorkflow,
          support.layerProjectService,
        );
      }),
    ).pipe(Layer.orDie),
  ),
);
