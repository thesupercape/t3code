import { AuthAccessWriteScope, AuthSessionId } from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import * as NodeZlib from "node:zlib";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { HttpRouter, HttpServerRequest } from "effect/http";
import * as TestClock from "effect/testing/TestClock";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { layerLocalActivityRoute } from "../http.ts";
import * as LocalActivityLog from "./LocalActivityLog.ts";

const first = "2026-12-09T23:59:58.000-06:00";
const firstUtc = "2026-12-10T05:59:58.000Z";
const next = "2026-12-10T00:00:01.000-06:00";
const sectionId = "tsx:907d7231-b873-4557-9bfe-0a973a9aa946";
const threadId = "ccf1136a-9ddc-456c-a777-b3d32524ef3c";
const configured = (directory: string) =>
  ConfigProvider.layer(ConfigProvider.fromUnknown({ T3_LOCAL_ACTIVITY_DIR: directory }));
const activityLayer = (directory: string) =>
  LocalActivityLog.layer.pipe(Layer.provide(configured(directory)));

describe("local activity", () => {
  it.effect("strips private text and indexes only closed categories and opaque IDs", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-local-activity-" });
      yield* TestClock.setTime(Date.parse(first));
      const accepted = yield* LocalActivityLog.LocalActivityLog.use((log) =>
        log.append({
          events: [
            {
              ev: "search",
              target: "PRIVATE SEARCH TARGET",
              ts: firstUtc,
              dayCt: "2026-12-31",
              queryLen: 13,
              query: "PRIVATE SEARCH TEXT",
              threadTitle: "PRIVATE THREAD TITLE",
              message: "PRIVATE MESSAGE",
              prompt: "PRIVATE PROMPT",
              attachment: "PRIVATE ATTACHMENT",
              threadId: "PRIVATE NON-OPAQUE ID",
            },
            {
              ev: "chat_switch",
              toThreadId: threadId,
              source: "section_list",
              sectionId,
              sectionName: "PRIVATE SECTION NAME",
            },
            { ev: "sidebar_button", target: "usage", sectionName: "STRAY SECTION NAME" },
            { ev: "sidebar_button", target: "PRIVATE BUTTON CONTENT" },
            { ev: "search", queryLen: "PRIVATE TEXT" },
            { ev: "chat_open", source: "PRIVATE SOURCE CONTENT" },
          ],
        }),
      ).pipe(Effect.provide(activityLayer(directory)));
      assert.isTrue(accepted);

      const days = path.join(directory, "days");
      const logFile = path.join(days, "2026-12-09.jsonl");
      const indexFile = path.join(directory, "index.json");
      const lines = yield* fs.readFileString(logFile);
      assert.deepStrictEqual(
        lines
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line)),
        [
          { ts: first, dayCt: "2026-12-09", ev: "search", queryLen: 13 },
          {
            ts: first,
            dayCt: "2026-12-09",
            ev: "chat_switch",
            threadId,
            sectionId,
            sectionName: "PRIVATE SECTION NAME",
            source: "section_list",
          },
          { ts: first, dayCt: "2026-12-09", ev: "sidebar_button", target: "usage" },
        ],
      );
      const indexText = yield* fs.readFileString(indexFile);
      assert.notInclude(indexText, "PRIVATE");
      assert.notInclude(indexText, threadId);
      assert.deepInclude(JSON.parse(indexText)["2026-12-09"], {
        eventCount: 3,
        distinctSections: 1,
        distinctThreads: 1,
        sectionIds: [sectionId],
        activeHoursCt: [23],
        countsByEvent: { search: 1, chat_switch: 1, sidebar_button: 1 },
        countsByButton: { usage: 1 },
        countsBySource: { section_list: 1 },
      });
      for (const directoryPath of [directory, days]) {
        assert.strictEqual((yield* fs.stat(directoryPath)).mode & 0o777, 0o700);
      }
      for (const filePath of [indexFile, logFile]) {
        assert.strictEqual((yield* fs.stat(filePath)).mode & 0o777, 0o600);
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "compresses at Central midnight and on startup, preserving events queued across midnight",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-local-rollover-" });
        yield* TestClock.setTime(Date.parse(first));
        yield* Effect.gen(function* () {
          const log = yield* LocalActivityLog.LocalActivityLog;
          yield* log.append({ events: [{ ev: "window_focus" }] });
          yield* TestClock.setTime(Date.parse(next));
          yield* log.append({
            events: [{ ev: "window_blur", ts: firstUtc }, { ev: "window_focus" }],
          });
        }).pipe(Effect.provide(activityLayer(directory)));

        const days = path.join(directory, "days");
        const closed = path.join(days, "2026-12-09.jsonl.zst");
        assert.deepStrictEqual((yield* fs.readDirectory(days)).sort(), [
          "2026-12-09.jsonl.zst",
          "2026-12-10.jsonl",
        ]);
        const archive = yield* fs.readFile(closed);
        assert.strictEqual((yield* fs.stat(closed)).mode & 0o777, 0o600);
        assert.deepStrictEqual(
          NodeZlib.zstdDecompressSync(archive)
            .toString()
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line)),
          [
            { ts: first, dayCt: "2026-12-09", ev: "window_focus" },
            { ts: first, dayCt: "2026-12-09", ev: "window_blur" },
          ],
        );

        yield* fs.writeFile(
          path.join(days, "2026-12-09.jsonl"),
          NodeZlib.zstdDecompressSync(archive),
          { mode: 0o600 },
        );
        yield* TestClock.setTime(Date.parse("2026-12-11T12:00:00-06:00"));
        yield* LocalActivityLog.LocalActivityLog.pipe(Effect.provide(activityLayer(directory)));
        assert.deepStrictEqual((yield* fs.readDirectory(days)).sort(), [
          "2026-12-09.jsonl.zst",
          "2026-12-10.jsonl.zst",
        ]);
        const index = JSON.parse(yield* fs.readFileString(path.join(directory, "index.json")));
        assert.deepInclude(index["2026-12-09"], {
          file: "days/2026-12-09.jsonl.zst",
          compressed: true,
          eventCount: 2,
          bytes: archive.byteLength,
          rawBytes: NodeZlib.zstdDecompressSync(archive).byteLength,
        });
        assert.deepInclude(index["2026-12-10"], {
          firstAtCt: next,
          lastAtCt: next,
          activeHoursCt: [0],
          eventCount: 1,
        });
      }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect("accepts only direct loopback requests authenticated as an owner", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const directory = yield* fs.makeTempDirectoryScoped({ prefix: "t3-local-activity-route-" });
      const auth = Layer.mock(EnvironmentAuth.EnvironmentAuth, {
        authenticateHttpRequest: (request) => {
          const token = request.headers.authorization;
          if (!token) return Effect.fail(new EnvironmentAuth.ServerAuthMissingCredentialError({}));
          return Effect.succeed({
            sessionId: AuthSessionId.make("local-activity-test"),
            subject: token === "Bearer paired" ? "one-time-token" : "desktop-bootstrap",
            method: "bearer-access-token",
            scopes: token === "Bearer limited" ? [] : [AuthAccessWriteScope],
          });
        },
      });
      const routeLayer = layerLocalActivityRoute.pipe(HttpRouter.provideRequest(auth));
      const enabled = yield* HttpRouter.toHttpEffect(
        routeLayer.pipe(Layer.provide(configured(directory))),
      );
      const disabled = yield* HttpRouter.toHttpEffect(
        routeLayer.pipe(Layer.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({})))),
      );
      const request = (peer: string, headers?: Record<string, string>) =>
        HttpServerRequest.fromWeb(
          new Request("http://localhost:7331/api/local-activity", {
            method: "POST",
            body: JSON.stringify({ events: [{ ev: "window_focus" }] }),
            headers: {
              "content-type": "application/json",
              host: "localhost:7331",
              authorization: "Bearer owner",
              ...headers,
            },
          }),
        ).modify({ peerAddress: Option.some(peer) });
      assert.strictEqual(
        (yield* disabled.pipe(
          Effect.provideService(HttpServerRequest.HttpServerRequest, request("127.0.0.1")),
        )).status,
        404,
      );

      for (const [peer, headers, status] of [
        ["127.0.0.1", {}, 204],
        ["::ffff:127.0.0.1", { origin: "t3code://app" }, 204],
        ["::1", { origin: "http://localhost:7331" }, 204],
        ["127.0.0.1", { origin: "https://foreign.example" }, 404],
        ["127.0.0.1", { "x-forwarded-for": "203.0.113.1" }, 404],
        ["192.0.2.3", { "x-forwarded-for": "127.0.0.1" }, 404],
        ["127.0.0.1", { authorization: "" }, 401],
        ["127.0.0.1", { authorization: "Bearer paired" }, 403],
        ["127.0.0.1", { authorization: "Bearer limited" }, 403],
      ] as const) {
        const response = yield* enabled.pipe(
          Effect.provideService(HttpServerRequest.HttpServerRequest, request(peer, headers)),
        );
        assert.strictEqual(response.status, status);
      }
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
