/* oxlint-disable effecttsgo/node-builtin-import -- Verifies Today disk cache round-trip in a temporary folder. */
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as Sqlite from "../persistence/Sqlite.ts";
import {
  isMavisLocalHostname,
  MAVIS_CONNECT_ORIGIN,
  MAVIS_T3_ORIGIN,
  MAVIS_TAILSCALE_HOST,
} from "@t3tools/contracts";
import { withClientAliases } from "./clientAliases.ts";
import { readTodayCache, writeTodayCache } from "./TodayCache.ts";
import { easternDay, plainResult, queuedWork, readT3, todayQuery } from "./TodayT3.ts";

const mac = { name: "Mavis", environmentId: "environment", webOrigin: null };

describe("Mavis host resolution", () => {
  it("uses one Mavis Tailscale host and accepts Mavis and legacy local hostnames", () => {
    expect(MAVIS_TAILSCALE_HOST).toBe("mavis.taila26515.ts.net");
    expect(MAVIS_T3_ORIGIN).toBe("https://mavis.taila26515.ts.net:3774");
    expect(MAVIS_CONNECT_ORIGIN).toBe("https://mavis.taila26515.ts.net:3463");
    expect(isMavisLocalHostname("Mavis.local")).toBe(true);
    expect(isMavisLocalHostname("elora.local")).toBe(true);
    expect(isMavisLocalHostname("Elora-Mavis.local")).toBe(true);
    expect(isMavisLocalHostname("millie.local")).toBe(false);
  });
});

describe("Today run status", () => {
  const requestedAt = "2026-12-05T19:00:00.000Z";
  const queued = { requestedAt, held: null, paused: null, busy: 0 } as const;

  it("calls a queued request stuck at fifteen minutes", () => {
    const start = Date.parse(requestedAt);
    expect(queuedWork(queued, start + 15 * 60_000 - 1).status).toBe("Waiting to start");
    expect(queuedWork(queued, start + 15 * 60_000).status).toBe("Stuck");
  });

  it("distinguishes a paused chat, a held run and an active earlier request", () => {
    const now = Date.parse("2026-12-07T13:00:00.000Z");
    expect(queuedWork({ ...queued, paused: 1, held: 1 }, now)).toMatchObject({
      status: "Stuck",
      detail: "This chat is paused.",
    });
    expect(queuedWork({ ...queued, held: 1 }, now).nextAction).toBe("Otis checks what held it.");
    expect(queuedWork({ ...queued, busy: 1 }, now).detail).toContain("earlier request");
  });

  it("uses the Eastern calendar day at the UTC date boundary", () => {
    expect(easternDay(Date.parse("2026-12-06T04:30:00Z"))).toBe("2026-12-05");
    expect(easternDay(Date.parse("2026-12-06T05:00:00Z"))).toBe("2026-12-06");
  });

  it("keeps a sentence from the result and handles missing written evidence", () => {
    expect(plainResult("**Filed the December statement in Connect.**\n\nFurther detail.")).toBe(
      "Filed the December statement in Connect",
    );
    expect(plainResult(null)).toBe("The chat contains no written result");
  });
});

describe("Today schedules", () => {
  it.each([
    ["2026-03-07T12:01:00Z", "2026-03-10T11:00:00.000Z"],
    ["2026-10-31T11:01:00Z", "2026-11-03T12:00:00.000Z"],
    ["2026-12-08T11:59:00Z", "2026-12-08T12:00:00.000Z"],
  ])("uses the next Eastern Tuesday or Saturday at 7 AM after %s", async (now, nextAt) => {
    const intervalAt = DateTime.formatIso(DateTime.add(DateTime.makeUnsafe(now), { minutes: 17 }));
    const snapshot = {
      runs: [],
      waiting: [],
      tasks: [
        {
          id: "fixed",
          title: "Check orders",
          status: "never",
          scheduleJson: '{"type":"fixed_time","timeOfDay":"07:00","weekdays":[2,6]}',
          nextAt: null,
        },
        {
          id: "interval",
          title: "Check messages",
          status: "never",
          scheduleJson: '{"type":"interval","everyMs":3600000}',
          nextAt: intervalAt,
        },
      ],
    };
    const { entries } = await readT3(async () => JSON.stringify(snapshot), mac, Date.parse(now));
    expect(entries).toMatchObject([
      { id: "schedule:fixed", nextAt, detail: null },
      { id: "schedule:interval", nextAt: intervalAt },
    ]);
  });

  it.effect("omits disabled and fired one-time schedules while keeping pending occurrences", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const now = "2026-12-06T14:00:00.000Z";
      const future = "2026-12-06T15:00:00.000Z";
      const past = "2026-12-06T13:00:00.000Z";
      const userMessageId = `scheduled-task-message:dispatching:${Date.parse(past)}:scheduled`;
      for (const { id, enabled, runAt, nextAt, lastAt, status } of [
        {
          id: "disabled",
          enabled: 0,
          runAt: future,
          nextAt: future,
          lastAt: null,
          status: "never",
        },
        {
          id: "fired",
          enabled: 1,
          runAt: past,
          nextAt: null,
          lastAt: past,
          status: "succeeded",
        },
        {
          id: "dispatching",
          enabled: 1,
          runAt: past,
          nextAt: past,
          lastAt: past,
          status: "running",
        },
        {
          id: "early-manual",
          enabled: 1,
          runAt: future,
          nextAt: future,
          lastAt: past,
          status: "succeeded",
        },
        {
          id: "still-due",
          enabled: 1,
          runAt: past,
          nextAt: past,
          lastAt: null,
          status: "never",
        },
      ]) {
        yield* sql`INSERT INTO scheduled_tasks ${sql.insert({
          task_id: id,
          title: id,
          prompt: "Run",
          enabled,
          schedule_json: JSON.stringify({ type: "once", runAt }),
          project_id: "project",
          workspace_strategy_json: '{"type":"root"}',
          model_selection_json: "{}",
          runtime_mode: "full-access",
          interaction_mode: "default",
          created_by: "user",
          creation_source: "web",
          created_at: past,
          updated_at: now,
          next_run_at: nextAt,
          last_run_at: lastAt,
          last_run_status: status,
          run_count: 0,
        })}`;
      }
      yield* sql`INSERT INTO orchestration_v2_projection_threads ${sql.insert({
        thread_id: "thread",
        title: "Working chat",
        project_id: "project",
        default_provider: "codex",
        runtime_mode: "full-access",
        interaction_mode: "default",
        created_at: past,
        updated_at: now,
        payload_json: "{}",
      })}`;
      yield* sql`INSERT INTO orchestration_v2_projection_runs ${sql.insert({
        run_id: "active-run",
        thread_id: "thread",
        ordinal: 1,
        provider: "codex",
        status: "running",
        requested_at: past,
        payload_json: JSON.stringify({ startedAt: past, userMessageId }),
      })}`;
      yield* sql`INSERT INTO orchestration_v2_projection_messages ${sql.insert({
        message_id: userMessageId,
        thread_id: "thread",
        run_id: "active-run",
        role: "user",
        streaming: 0,
        created_at: past,
        updated_at: past,
        payload_json: '{"scheduledTaskId":"dispatching"}',
      })}`;
      const [row] = yield* sql.unsafe<{ snapshot: string }>(todayQuery(Date.parse(now)));
      const { entries, dayProgress } = yield* Effect.promise(() =>
        readT3(async () => row!.snapshot, mac, Date.parse(now)),
      );
      expect(dayProgress).toEqual({ done: 0, total: 3 });
      expect(entries.toSorted((left, right) => left.id.localeCompare(right.id))).toMatchObject([
        {
          id: "active-run",
          status: "Running",
          watchable: true,
          nextAt: null,
          chat: { threadId: "thread", messageId: userMessageId },
        },
        { id: "schedule:early-manual", nextAt: future },
        { id: "schedule:still-due", nextAt: past },
      ]);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
  );

  it("counts each real scheduled occurrence and remaining interval slot once", async () => {
    const now = "2026-12-07T02:25:00.000Z";
    const active = "2026-12-07T02:20:00.000Z";
    const taskId = "hourly";
    const run = (id: string, at: string, status: string, trigger = "scheduled") => ({
      id,
      threadId: "thread",
      title: "Hourly",
      taskId,
      status,
      requestedAt: at,
      completedAt: status === "completed" ? now : null,
      userMessageId: `scheduled-task-message:${taskId}:${Date.parse(at)}:${trigger}`,
      messageId: "message:" + id,
    });
    const runs = [
      run("completed", "2026-12-06T23:20:00.000Z", "completed"),
      run("failed", "2026-12-07T00:20:00.000Z", "failed"),
      run("cancelled", "2026-12-07T01:20:00.000Z", "cancelled"),
      run("active", active, "running"),
      run("manual", "2026-12-06T22:00:00.000Z", "completed", "manual"),
      run("yesterday", "2026-12-06T04:59:59.000Z", "completed"),
    ];
    const continuation = {
      ...runs[1]!,
      id: "resumed",
      messageId: "message:resumed",
      status: "completed",
      completedAt: now,
    };
    const pendingAt = Date.parse("2026-12-07T02:23:00.000Z");
    const result = await readT3(
      async () =>
        JSON.stringify({
          runs: [...runs, continuation],
          waiting: [
            { threadId: "waiting", requestId: "exact-request", kind: "user_input", detail: null },
          ],
          scheduledRequests: [
            ...runs
              .filter((entry) => entry.userMessageId.endsWith(":scheduled"))
              .map((entry) => ({
                messageId: entry.userMessageId,
                taskId,
                runId: entry.id,
                runStatus: entry.status,
                completedAt: entry.completedAt,
              })),
            {
              messageId: `scheduled-task-message:separate:${pendingAt}:scheduled`,
              taskId: "separate",
              runId: null,
              runStatus: null,
              completedAt: null,
            },
          ],
          tasks: [
            {
              id: taskId,
              title: "Hourly",
              status: "running",
              scheduleJson: '{"type":"interval","everyMs":3600000}',
              nextAt: active,
              lastAt: active,
            },
          ],
        }),
      mac,
      Date.parse(now),
      true,
    );
    expect(result.dayProgress).toEqual({ done: 2, total: 7 });
    expect(result.entries.find((entry) => entry.id === "completed")).toMatchObject({
      watchable: true,
      countsTowardDay: true,
      chat: { threadId: "thread", messageId: "message:completed" },
    });
    expect(result.entries.find((entry) => entry.id === "manual")).toMatchObject({
      watchable: true,
      chat: { threadId: "thread", messageId: "message:manual" },
    });
    expect(result.entries.find((entry) => entry.id === "resumed")).toMatchObject({
      countsTowardDay: true,
      chat: { threadId: "thread", messageId: "message:resumed" },
    });
    expect(result.entries.find((entry) => entry.id === "manual")).not.toHaveProperty(
      "countsTowardDay",
    );
    expect(result.entries.find((entry) => entry.id === "schedule:" + taskId)).not.toHaveProperty(
      "watchable",
    );
    expect(result.entries.find((entry) => entry.id === "remote-waiting:waiting")).toMatchObject({
      requestId: "exact-request",
    });
  });

  it.each([
    ["2026-03-08T05:00:00Z", "2026-03-08T06:00:00Z", 22],
    ["2026-11-01T04:00:00Z", "2026-11-01T05:00:00Z", 24],
  ])(
    "counts hourly occurrences through the Eastern daylight-saving change at %s",
    async (now, nextAt, total) => {
      const { dayProgress } = await readT3(
        async () =>
          JSON.stringify({
            runs: [],
            waiting: [],
            scheduledRequests: [],
            tasks: [
              {
                id: "interval",
                status: "never",
                scheduleJson: '{"type":"interval","everyMs":3600000}',
                nextAt,
              },
            ],
          }),
        mac,
        Date.parse(now),
      );
      expect(dayProgress).toEqual({ done: 0, total });
    },
  );
});

describe("Today client chats", () => {
  it("only shares names, codes and aliases from Connect and keeps fallback codes available", () => {
    const records = [{ code: "RSQ NH", name: "North Hills", notes: "private" }];
    const clients = withClientAliases(records);
    expect(clients[0]).toEqual({ code: "RSQ NH", name: "North Hills", aliases: ["New Hope"] });
    expect(clients.some((client) => client.code === "NH")).toBe(false);
    expect(clients.find((client) => client.code === "HT")?.aliases).toContain("HTA");
  });
  it.effect("jumps to the latest work in the active client section", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const early = "2026-12-05T12:00:00.000Z";
      const recent = "2026-12-06T12:00:00.000Z";
      const newer = "2026-12-06T13:00:00.000Z";
      const now = "2026-12-06T14:00:00.000Z";
      yield* sql`INSERT INTO projection_projects ${sql.insert({
        project_id: "project",
        title: "Clients",
        workspace_root: "/work",
        scripts_json: "[]",
        created_at: early,
        updated_at: early,
        sections_json: JSON.stringify([
          { id: "alpha", name: "HT AL Alpha", collapsed: false },
          { id: "alpha-child", name: "Bank work", parentSectionId: "alpha", collapsed: false },
          { id: "beta", name: "HT BE Beta", collapsed: false },
        ]),
      })}`;
      for (const [id, section, activity, archived, settled, deleted] of [
        ["older", "alpha", early, false, false, false],
        ["latest", "alpha-child", recent, false, false, false],
        ["archived", "alpha", newer, true, false, false],
        ["settled", "alpha", newer, false, true, false],
        ["deleted", "alpha", now, false, false, true],
        ["beta", "beta", newer, false, false, false],
      ] as const) {
        yield* sql`INSERT INTO orchestration_v2_projection_threads ${sql.insert({
          thread_id: id,
          title: id,
          project_id: "project",
          default_provider: "codex",
          runtime_mode: "full-access",
          interaction_mode: "default",
          created_at: early,
          updated_at: id === "older" ? now : activity,
          archived_at: archived ? activity : null,
          deleted_at: deleted ? activity : null,
          payload_json: JSON.stringify({
            sectionId: section,
            settledOverride: settled ? "settled" : null,
          }),
        })}`;
        yield* sql`INSERT INTO orchestration_v2_projection_messages ${sql.insert({
          message_id: "message-" + id,
          thread_id: id,
          role: "user",
          streaming: 0,
          created_at: activity,
          updated_at: activity,
          payload_json: "{}",
        })}`;
      }
      const [row] = yield* sql.unsafe<{ snapshot: string }>(todayQuery(Date.parse(now)));
      const { clients } = yield* Effect.promise(() =>
        readT3(async () => row!.snapshot, mac, Date.parse(now)),
      );
      expect(clients).toMatchObject([
        {
          key: "code:HT AL",
          name: "HT AL Alpha",
          lastAt: newer,
          chatAt: recent,
          chat: { threadId: "latest" },
        },
        { key: "code:HT BE", chat: { threadId: "beta" } },
      ]);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
  );
});

describe("Today disk cache", () => {
  it("persists and reloads the same-day snapshot and per-source slices, ignoring stale days", async () => {
    const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "today-cache-"));
    try {
      const updatedAt = Date.parse("2026-12-13T18:00:00Z");
      const snapshot = {
        entries: [],
        unavailable: [],
        updatedAt,
        refreshing: true,
      };
      const slice = { entries: [], unavailable: ["Millie"] };
      await writeTodayCache(dir, "2026-12-13", updatedAt, snapshot, { millie: slice });

      const loaded = await readTodayCache(dir, "2026-12-13");
      expect(loaded).not.toBeNull();
      expect(loaded?.updatedAt).toBe(updatedAt);
      expect(loaded?.snapshot.refreshing).toBe(false);
      expect(loaded?.sourceSlices.millie?.unavailable).toEqual(["Millie"]);

      expect(await readTodayCache(dir, "2026-12-14")).toBeNull();
    } finally {
      await NodeFSP.rm(dir, { recursive: true, force: true });
    }
  });
});

describe("Today dragon chat replies", () => {
  it.effect("reads only human follow-ups after actual assistant messages from SQLite", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const early = "2026-12-01T12:00:00.000Z";
      const response = "2026-12-01T12:01:00.000Z";
      const followup = "2026-12-01T12:02:00.000Z";
      const now = Date.parse("2026-12-06T14:00:00.000Z");
      for (const thread of ["chat", "new", "subagent", "deleted", "archived"]) {
        yield* sql`INSERT INTO orchestration_v2_projection_threads ${sql.insert({
          thread_id: thread,
          title: thread,
          project_id: "project",
          default_provider: "codex",
          runtime_mode: "full-access",
          interaction_mode: "default",
          created_at: early,
          updated_at: followup,
          archived_at: thread === "archived" ? followup : null,
          deleted_at: thread === "deleted" ? followup : null,
          payload_json: JSON.stringify(
            thread === "subagent" ? { lineage: { relationshipToParent: "subagent" } } : {},
          ),
        })}`;
      }
      const human = { createdBy: "user", creationSource: "web", text: "Human text" };
      const assistant = { createdBy: "agent", creationSource: "provider", text: "Assistant text" };
      const add = (
        id: string,
        thread: string,
        role: "user" | "assistant" | "system",
        at: string,
        payload: object,
        streaming = 0,
      ) =>
        sql`INSERT INTO orchestration_v2_projection_messages ${sql.insert({
          message_id: id,
          thread_id: thread,
          role,
          streaming,
          created_at: at,
          updated_at: at,
          payload_json: JSON.stringify(payload),
        })}`;
      yield* add("opening", "chat", "user", early, human);
      yield* add("response", "chat", "assistant", response, assistant);
      yield* add("reply", "chat", "user", followup, human);
      yield* add("mobile-reply", "chat", "user", followup, { ...human, creationSource: "mobile" });
      yield* add("file-reply", "chat", "user", followup, { ...human, text: "", attachments: [{}] });
      yield* add("async-answer:request", "chat", "user", followup, {
        ...human,
        creationSource: "server",
      });
      yield* add("future", "chat", "user", "2026-12-06T14:01:00.000Z", human);
      yield* add("bot", "chat", "user", followup, { ...human, createdBy: "agent" });
      yield* add("auto", "chat", "user", followup, { ...human, creationSource: "server" });
      yield* add("relay", "chat", "user", followup, { ...human, senderThreadId: "other" });
      yield* add("notification", "chat", "user", followup, { ...human, notification: {} });
      yield* add("scheduled-task-message:dispatch", "chat", "user", followup, human);
      yield* add("scheduled", "chat", "user", followup, { ...human, scheduledTaskId: "task" });
      yield* add("blank", "chat", "user", followup, { ...human, text: "\t\n " });
      yield* add("system", "new", "system", early, assistant);
      yield* add("empty-assistant", "new", "assistant", early, { ...assistant, text: "\n" });
      yield* add("assistant-notification", "new", "assistant", early, {
        ...assistant,
        notification: {},
      });
      yield* add("streaming-assistant", "new", "assistant", early, assistant, 1);
      yield* add("without-response", "new", "user", followup, human);
      for (const thread of ["subagent", "deleted", "archived"]) {
        yield* add(thread + ":assistant", thread, "assistant", response, assistant);
        yield* add(thread + ":reply", thread, "user", followup, human);
      }
      const [row] = yield* sql.unsafe<{ snapshot: string }>(todayQuery(now));
      const { dragonChatReplies } = yield* Effect.promise(() =>
        readT3(async () => row!.snapshot, mac, now),
      );
      expect(dragonChatReplies?.toSorted()).toEqual([
        ["t3:environment:archived:reply", followup],
        ["t3:environment:async-answer:request", followup],
        ["t3:environment:file-reply", followup],
        ["t3:environment:mobile-reply", followup],
        ["t3:environment:reply", followup],
      ]);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
  );
});

describe("Today disk cache", () => {
  it("persists and reloads the same-day snapshot and per-source slices, ignoring stale days", async () => {
    const dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "today-cache-"));
    try {
      const updatedAt = Date.parse("2026-12-13T18:00:00Z");
      const snapshot = {
        entries: [],
        unavailable: [],
        updatedAt,
        refreshing: true,
      };
      const slice = { entries: [], unavailable: ["Millie"] };
      await writeTodayCache(dir, "2026-12-13", updatedAt, snapshot, { millie: slice });

      const loaded = await readTodayCache(dir, "2026-12-13");
      expect(loaded).not.toBeNull();
      expect(loaded?.updatedAt).toBe(updatedAt);
      expect(loaded?.snapshot.refreshing).toBe(false);
      expect(loaded?.sourceSlices.millie?.unavailable).toEqual(["Millie"]);

      expect(await readTodayCache(dir, "2026-12-14")).toBeNull();
    } finally {
      await NodeFSP.rm(dir, { recursive: true, force: true });
    }
  });
});
