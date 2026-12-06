import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as SqlClient from "effect/sql/SqlClient";
import * as Sqlite from "../persistence/Sqlite.ts";
import { easternDay, plainResult, queuedWork, readT3, todayQuery } from "./TodayT3.ts";

const mac = { name: "Elora", environmentId: "environment", webOrigin: null };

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
    const entries = await readT3(async () => JSON.stringify(snapshot), mac, Date.parse(now));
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
      const userMessageId = "scheduled-task-message:dispatching:occurrence";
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
      const [row] = yield* sql.unsafe<{ snapshot: string }>(todayQuery);
      const entries = yield* Effect.promise(() =>
        readT3(async () => row!.snapshot, mac, Date.parse(now)),
      );
      expect(entries.toSorted((left, right) => left.id.localeCompare(right.id))).toMatchObject([
        {
          id: "active-run",
          status: "Running",
          nextAt: null,
          chat: { threadId: "thread", messageId: userMessageId },
        },
        { id: "schedule:early-manual", nextAt: future },
        { id: "schedule:still-due", nextAt: past },
      ]);
    }).pipe(Effect.provide(Sqlite.layerMemory)),
  );
});
