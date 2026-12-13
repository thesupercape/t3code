import * as NodeServices from "@effect/platform-node/NodeServices";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Deferred from "effect/Deferred";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import { groupReads, makePromptHelp, plainPresentation } from "./promptHelp.ts";
import { sectionTurnContext } from "./sectionTurnContext.ts";
import { assert, it, vi } from "@effect/vitest";
import {
  DEFAULT_SERVER_SETTINGS,
  NodeId,
  ProviderSessionId,
  RuntimeRequestId,
  ThreadId,
  ProjectId,
  RunId,
  CommandId,
  type OrchestrationV2ThreadProjection,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as RuntimeRequestService from "./RuntimeRequestService.ts";
import * as ProjectStore from "./ProjectStore.ts";

it.effect.each([
  { source: "Acme", destination: "Beacon", decision: "accept" as const, blocked: true },
  { source: undefined, destination: "Beacon", decision: "accept" as const, blocked: true },
  { source: "Acme", destination: "Acme", decision: "accept" as const, blocked: false },
  { source: undefined, destination: undefined, decision: "accept" as const, blocked: false },
  { source: "Acme", destination: "Beacon", decision: "decline" as const, blocked: false },
  {
    source: "Acme",
    destination: "Beacon",
    decision: "accept" as const,
    blocked: true,
    previousClient: "Acme",
  },
  {
    source: "Acme",
    destination: "Acme",
    decision: "accept" as const,
    blocked: true,
    previousClient: "Beacon",
  },
  {
    source: "Acme",
    destination: undefined,
    decision: "accept" as const,
    blocked: false,
    previousClient: "Acme",
  },
  {
    source: "Acme",
    destination: undefined,
    decision: "accept" as const,
    blocked: true,
    previousClient: "Beacon",
  },
])(
  "fences earlier client approvals before provider execution ($source → $destination, $decision)",
  (test) => {
    const threadId = ThreadId.make("approval-fence-thread");
    const providerSessionId = ProviderSessionId.make("approval-fence-session");
    const requestId = RuntimeRequestId.make("approval-fence-request");
    const nodeId = NodeId.make("approval-fence-node");
    const respond = vi.fn(() => Effect.void);
    const scope = test.source ? { clientName: test.source } : {};
    const layer = RuntimeRequestService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ProjectStore.ProjectStoreV2)({
            get: () =>
              Effect.succeedSome({
                sections: test.destination
                  ? [
                      {
                        id: "current",
                        name: test.destination,
                        collapsed: false,
                        scope: { clientName: test.destination },
                      },
                    ]
                  : [],
              } as never),
          }),
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getRuntimeRequest: () =>
              Effect.succeed({
                id: requestId,
                nodeId,
                status: "resolved",
                responseCapability: { type: "live", providerSessionId },
              } as never),
            getThreadRecords: () =>
              Effect.succeed({
                thread: {
                  id: threadId,
                  projectId: ProjectId.make("approval-project"),
                  sectionId: test.destination ? "current" : null,
                  ...("previousClient" in test
                    ? {
                        sectionMove: {
                          id: CommandId.make("approval-client-move"),
                          fromSectionId: null,
                          fromSectionName: "Unsorted",
                          toSectionId: test.destination ? "current" : null,
                          toSectionName: test.destination ?? "Unsorted",
                          previousClientScope: { clientName: test.previousClient },
                        },
                      }
                    : {}),
                },
                runs: [
                  {
                    id: RunId.make("approval-source-run"),
                    rootNodeId: nodeId,
                    sectionContext: {
                      sectionId: "old",
                      sectionName: test.source ?? "Unsorted",
                      scope,
                      taskScope: scope,
                      text: "",
                    },
                  },
                ],
                nodes: [],
              } as never),
          }),
          Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
            get: () => Effect.succeedSome({ respondToRuntimeRequest: respond } as never),
          }),
        ),
      ),
    );
    return Effect.gen(function* () {
      const service = yield* RuntimeRequestService.RuntimeRequestServiceV2;
      const result = yield* Effect.result(
        service.respond({ threadId, providerSessionId, requestId, decision: test.decision }),
      );
      if (test.blocked) {
        assert.equal(result._tag, "Failure");
        if (result._tag === "Failure") assert.equal(result.failure.reason, "client-scope-changed");
        assert.equal(respond.mock.calls.length, 0);
      } else {
        assert.equal(result._tag, "Success");
        assert.equal(respond.mock.calls.length, 1);
      }
    }).pipe(Effect.provide(layer));
  },
);

it.effect.each(["expired", "resolved"] as const)(
  "responds only to resolved requests and preserves feedback (%s)",
  (status) => {
    const threadId = ThreadId.make("thread-runtime-request-expired");
    const providerSessionId = ProviderSessionId.make("provider-session-runtime-request-expired");
    const requestId = RuntimeRequestId.make("request-expired");
    const respondToRuntimeRequest = vi.fn(
      (_input: ProviderAdapter.ProviderAdapterV2RuntimeRequestResponseInput) => Effect.void,
    );
    const getSession = vi.fn(() =>
      Effect.succeedSome({
        respondToRuntimeRequest,
      } as never),
    );
    const projection = {
      runtimeRequests: [
        {
          id: requestId,
          nodeId: NodeId.make("node-runtime-request-expired"),
          providerTurnId: null,
          nativeRequestRef: null,
          kind: "command",
          status,
          responseCapability: {
            type: "live",
            providerSessionId,
          },
          createdAt: DateTime.makeUnsafe("2026-07-29T00:00:00.000Z"),
          resolvedAt: DateTime.makeUnsafe("2026-07-29T00:00:01.000Z"),
        },
      ],
    } as unknown as OrchestrationV2ThreadProjection;
    const layerTest = RuntimeRequestService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.mock(ProjectStore.ProjectStoreV2)({ get: () => Effect.succeedNone }),
          Layer.mock(ProjectionStore.ProjectionStoreV2)({
            getRuntimeRequest: (_threadId, requestId) =>
              Effect.succeed(
                projection.runtimeRequests.find((request) => request.id === requestId),
              ),
          }),
          Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
            get: getSession,
          }),
        ),
      ),
    );

    return Effect.gen(function* () {
      const service = yield* RuntimeRequestService.RuntimeRequestServiceV2;
      const response = service.respond({
        threadId,
        providerSessionId,
        requestId,
        decision: "decline",
        feedback: "Use an explicit path.",
      });
      if (status === "resolved") {
        yield* response;
        assert.deepEqual(respondToRuntimeRequest.mock.calls, [
          [
            {
              requestId,
              decision: "decline",
              feedback: "Use an explicit path.",
            },
          ],
        ]);
        return;
      }
      const error = yield* response.pipe(Effect.flip);

      assert.equal(error.reason, "request-not-ready");
      assert.equal(
        error.message,
        `Runtime request ${requestId} on thread ${threadId} is not ready for response execution.`,
      );
      assert.isUndefined(error.cause);
      assert.equal(getSession.mock.calls.length, 0);
      assert.equal(respondToRuntimeRequest.mock.calls.length, 0);
    }).pipe(Effect.provide(layerTest));
  },
);

it.effect("uses only unambiguous saved evidence once, and honors undo and section changes", () =>
  Effect.gen(function* () {
    const question = "Which folder holds the signed reports?";
    const row = { kind: "answer" as const, question, answer: "Reports", recorded: "2026-12-03" };
    let settings = DEFAULT_SERVER_SETTINGS;
    const input = {
      section: sectionTurnContext({
        sections: [{ id: "one", name: "One", collapsed: false, scope: { clientName: "One" } }],
        sectionId: "one",
      }),
      projectId: "project",
      fileSystem: yield* FileSystem.FileSystem,
      path: yield* Path.Path,
      settings: Effect.sync(() => settings),
      save: (patch: Parameters<typeof applyServerSettingsPatch>[1]) =>
        Effect.sync(() => (settings = applyServerSettingsPatch(settings, patch))),
      current: Effect.succeed(true),
      records: Effect.succeed([row]),
    };
    const help = makePromptHelp(input);
    assert.isFalse(yield* help.plain);
    assert.isUndefined(yield* help.evidence(question));
    settings = { ...settings, askLess: true };
    assert.isUndefined(yield* help.evidence("Which account holds the signed reports?"));
    assert.isUndefined(
      yield* makePromptHelp({ ...input, current: Effect.succeed(false) }).evidence(question),
    );
    assert.isUndefined(
      yield* makePromptHelp({ ...input, records: Effect.die("offline") }).evidence(question),
    );
    assert.isUndefined(
      yield* makePromptHelp({
        ...input,
        records: Effect.succeed([row, { ...row, answer: "Elsewhere" }]),
      }).evidence(question),
    );
    assert.isUndefined(
      yield* makePromptHelp({ ...input, save: () => Effect.fail("disk") }).evidence(question),
    );
    const pending = yield* makePromptHelp({ ...input, records: Effect.never })
      .evidence(question)
      .pipe(Effect.forkScoped);
    yield* TestClock.adjust("180 millis");
    assert.isUndefined(yield* Fiber.join(pending));
    assert.deepEqual(settings.promptRecords, {});
    const result = yield* help.evidence(question);
    assert.deepEqual(JSON.parse(result!), {
      source: "answer",
      recorded: row.recorded,
      evidence: row.answer,
    });
    assert.isUndefined(yield* help.evidence(question));
    const entries = Object.values(settings.promptRecords);
    assert.lengthOf(entries, 1);
    assert.notInclude(JSON.stringify(entries), row.answer);
    settings = applyServerSettingsPatch(settings, {
      promptRevocations: { [entries[0]!.key]: true },
    });
    assert.isUndefined(yield* makePromptHelp(input).evidence(question));
    const note = { ...row, kind: "bookmark" as const, answer: "Archive" };
    assert.equal(
      JSON.parse(
        (yield* makePromptHelp({ ...input, records: Effect.succeed([note]) }).evidence(question))!,
      ).evidence,
      note.answer,
    );
    const section = {
      ...input.section,
      scope: {
        ...input.section.scope,
        standingDecisions: [
          "| Date | Question | Decision |",
          "| --- | --- | --- |",
          "| 2026-12-03 | “" + question + "” | Payroll folder |",
        ],
      },
    };
    assert.equal(
      JSON.parse(
        (yield* makePromptHelp({ ...input, section, records: Effect.succeed([]) }).evidence(
          question,
        ))!,
      ).source,
      "decision",
    );
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect(
  "groups simultaneous identical reads and scopes remembered access to a file and section",
  () =>
    Effect.gen(function* () {
      const group = groupReads<string, never>();
      const gate = yield* Deferred.make<string>();
      const entered = yield* Deferred.make<void>();
      const first = yield* group(
        "file",
        Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(gate))),
      ).pipe(Effect.forkScoped);
      yield* Deferred.await(entered);
      const second = yield* group("file", Effect.succeed("duplicate")).pipe(
        Effect.forkScoped({ startImmediately: true }),
      );
      assert.equal(yield* group("other", Effect.succeed("separate")), "separate");
      yield* Deferred.succeed(gate, "decline");
      assert.equal(yield* Fiber.join(first), "decline");
      assert.equal(yield* Fiber.join(second), "decline");
      assert.equal(yield* group("file", Effect.succeed("new")), "new");
      assert.deepEqual(
        plainPresentation("command", "folder", false).options?.map((o) => o.decision),
        ["accept", "decline"],
      );
      let settings = { ...DEFAULT_SERVER_SETTINGS, plainApprovals: true };
      const section = sectionTurnContext({
        sections: [{ id: "one", name: "One", collapsed: false, scope: { clientName: "One" } }],
        sectionId: "one",
      });
      const input = {
        section,
        projectId: "project",
        fileSystem: yield* FileSystem.FileSystem,
        path: yield* Path.Path,
        settings: Effect.sync(() => settings),
        current: Effect.succeed(true),
        records: Effect.succeed([]),
        save: (patch: Parameters<typeof applyServerSettingsPatch>[1]) =>
          Effect.sync(() => (settings = applyServerSettingsPatch(settings, patch))),
      };
      const file = import.meta.filename;
      const help = makePromptHelp(input);
      assert.equal(yield* help.read(file), "ask");
      yield* help.remember(file);
      assert.equal(yield* makePromptHelp(input).read(file), "allow");
      assert.equal(
        yield* makePromptHelp({ ...input, section: { ...section, sectionId: "two" } }).read(file),
        "ask",
      );
      assert.equal(yield* help.read(import.meta.dirname), "once");
      settings = applyServerSettingsPatch(settings, {
        promptRevocations: { [Object.keys(settings.promptRecords)[0]!]: true },
      });
      assert.equal(yield* help.read(file), "ask");
    }).pipe(Effect.provide(NodeServices.layer)),
);
