// @effect-diagnostics nodeBuiltinImport:off -- Uses the same read-only SQLite snapshot on each Mac.
import * as NodeChildProcess from "node:child_process";
import { ScheduledTaskSchedule, type TodayEntry } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { nextScheduledRunAt } from "../scheduledTasks/Schedule.ts";

const decodeSchedule = Schema.decodeUnknownOption(Schema.fromJsonString(ScheduledTaskSchedule));
const currentRuns = "('queued', 'requested', 'starting', 'running')";
const details = `
  r.run_id AS id, r.thread_id AS threadId, t.title,
  t.project_id AS projectId, json_extract(t.payload_json, '$.sectionId') AS sectionId,
  t.updated_at AS updatedAt, r.requested_at AS requestedAt, r.completed_at AS completedAt,
  r.status, json_extract(t.payload_json, '$.paused') AS paused,
  json_extract(r.payload_json, '$.queueHeld') AS held,
  json_extract(r.payload_json, '$.startedAt') AS startedAt,
  json_extract(r.payload_json, '$.userMessageId') AS userMessageId,
  (SELECT json_extract(u.payload_json, '$.scheduledTaskId')
   FROM orchestration_v2_projection_messages u
   WHERE u.message_id = json_extract(r.payload_json, '$.userMessageId')) AS taskId
`;
export const todayQuery = `
WITH runs AS MATERIALIZED (
  SELECT ${details},
    (SELECT m.message_id FROM orchestration_v2_projection_messages m INDEXED BY orchestration_v2_projection_messages_run_idx
     WHERE m.thread_id = r.thread_id AND m.run_id = r.run_id AND m.role = 'assistant'
       AND m.streaming = 0 AND trim(COALESCE(NULLIF(m.search_text, ''), json_extract(m.payload_json, '$.text'), '')) <> ''
     ORDER BY m.created_at DESC, m.message_id DESC LIMIT 1) AS messageId,
    (SELECT EXISTS (SELECT 1 FROM orchestration_v2_projection_runs active
       WHERE active.thread_id = r.thread_id AND active.run_id <> r.run_id
       AND active.status = 'running')) AS busy
  FROM orchestration_v2_projection_runs r
  JOIN orchestration_v2_projection_threads t USING(thread_id)
  WHERE t.deleted_at IS NULL AND (
    (t.archived_at IS NULL AND r.status IN ${currentRuns}) OR
    (r.status IN ('completed', 'failed', 'cancelled', 'interrupted')
       AND r.completed_at >= strftime('%Y-%m-%dT%H:%M:%S.000Z', 'now', '-2 days'))
  )
), tasks AS (
  SELECT task_id AS id, title, project_id AS projectId, section_id AS sectionId,
    thread_id AS threadId, next_run_at AS nextAt, last_run_at AS lastAt,
    last_run_status AS status, schedule_json AS scheduleJson
  FROM scheduled_tasks WHERE enabled = 1
), lastTaskRuns AS (
  SELECT a.id AS taskId, (SELECT r.run_id FROM orchestration_v2_projection_messages u
    JOIN orchestration_v2_projection_runs r ON r.run_id = u.run_id AND r.thread_id = u.thread_id
    WHERE u.role = 'user' AND u.message_id >= 'scheduled-task-message:' || a.id || ':'
      AND u.message_id < 'scheduled-task-message:' || a.id || ';'
    ORDER BY r.requested_at DESC LIMIT 1) AS runId FROM tasks a
)
SELECT json_object(
  'waiting', json((SELECT json_group_array(json_object(
    'threadId', t.thread_id, 'title', t.title, 'projectId', t.project_id,
    'sectionId', json_extract(t.payload_json, '$.sectionId'), 'createdAt', waiting.created_at,
    'kind', waiting.kind,
    'detail', (SELECT COALESCE(NULLIF(trim(json_extract(i.payload_json, '$.questions[0].question')), ''),
      NULLIF(trim(json_extract(i.payload_json, '$.reason')), ''),
      CASE WHEN waiting.kind <> 'command' THEN NULLIF(trim(json_extract(i.payload_json, '$.prompt')), '') END)
      FROM orchestration_v2_projection_turn_items i
      WHERE i.thread_id = t.thread_id AND json_extract(i.payload_json, '$.requestId') = waiting.runtime_request_id
        AND i.type IN ('approval_request', 'user_input_request')
      ORDER BY i.updated_at DESC LIMIT 1)
  )) FROM orchestration_v2_projection_threads t
    JOIN orchestration_v2_projection_runtime_requests waiting ON waiting.runtime_request_id = (
      SELECT w.runtime_request_id FROM orchestration_v2_projection_runtime_requests w
      WHERE w.thread_id = t.thread_id AND w.status = 'pending'
        AND w.kind NOT IN ('dynamic_tool_call', 'auth_refresh')
      ORDER BY (w.kind = 'user_input'), w.created_at DESC LIMIT 1
    )
    WHERE t.deleted_at IS NULL AND t.archived_at IS NULL
      AND json_extract(t.payload_json, '$.settledOverride') IS NOT 'settled')),
  'runs', json((SELECT json_group_array(json_object(
     'id', q.id, 'threadId', q.threadId, 'title', q.title, 'projectId', q.projectId,
     'sectionId', q.sectionId, 'requestedAt', q.requestedAt, 'startedAt', q.startedAt,
     'completedAt', q.completedAt, 'status', q.status, 'held', q.held, 'paused', q.paused,
     'busy', q.busy, 'taskId', q.taskId, 'userMessageId', q.userMessageId,
     'messageId', q.messageId,
     'text', (SELECT substr(json_extract(m.payload_json, '$.text'), 1, 1200)
       FROM orchestration_v2_projection_messages m WHERE m.message_id = q.messageId)
   )) FROM runs q)),
  'tasks', json((SELECT json_group_array(json_object(
    'id', a.id, 'title', a.title, 'projectId', a.projectId, 'sectionId', a.sectionId,
    'threadId', COALESCE(t.thread_id, a.threadId), 'nextAt', a.nextAt, 'lastAt', a.lastAt,
    'status', a.status, 'scheduleJson', a.scheduleJson, 'runStatus', t.status,
    'runAt', t.requested_at, 'finishedAt', t.completed_at,
    'runSectionId', json_extract(p.payload_json, '$.sectionId'),
    'runProjectId', p.project_id,
    'messageId', (SELECT q.messageId FROM runs q WHERE q.id = t.run_id)
   )) FROM tasks a
     JOIN lastTaskRuns l ON l.taskId = a.id
     LEFT JOIN orchestration_v2_projection_runs t ON t.run_id = l.runId
     LEFT JOIN orchestration_v2_projection_threads p ON p.thread_id = t.thread_id AND p.deleted_at IS NULL))
) AS snapshot;
`;

export const EASTERN = "America/New_York";
const localDay = new Intl.DateTimeFormat("en-CA", { timeZone: EASTERN });

export function easternDay(at: number | Date) {
  return localDay.format(at);
}

export function execute(file: string, args: readonly string[], input?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = NodeChildProcess.execFile(
      file,
      [...args],
      { timeout: 8_000, maxBuffer: 8 * 1024 * 1024 },
      (error, out) => (error ? reject(new Error("Today source unavailable")) : resolve(out)),
    );
    child.stdin?.on("error", () => {});
    child.stdin?.end(input);
  });
}

export type Mac = { name: string; environmentId: string; webOrigin: string | null };
type Run = {
  id: string;
  threadId: string;
  title: string;
  projectId: string;
  sectionId: string | null;
  requestedAt: string;
  startedAt: string | null;
  completedAt: string | null;
  status: string;
  held: 1 | null;
  paused: 1 | null;
  busy: 0 | 1;
  taskId: string | null;
  userMessageId: string | null;
  messageId: string | null;
  text: string | null;
};
type Task = {
  id: string;
  title: string;
  projectId: string;
  sectionId: string | null;
  threadId: string | null;
  nextAt: string | null;
  lastAt: string | null;
  status: string;
  trigger: ScheduledTaskSchedule["type"] | null;
  runStatus: string | null;
  runAt: string | null;
  finishedAt: string | null;
  messageId: string | null;
  runSectionId: string | null;
  runProjectId: string | null;
};

function nextOccurrence(
  task: Pick<Task, "nextAt" | "lastAt">,
  schedule: ScheduledTaskSchedule | undefined,
  now: DateTime.Zoned,
): string | null {
  if (!schedule || schedule.type === "webhook") return null;
  if (schedule.type === "fixed_time") {
    const next = nextScheduledRunAt(schedule, now);
    return next ? DateTime.formatIso(DateTime.toUtc(next)) : null;
  }
  // Intervals advance from the last dispatch. An early manual run leaves the one-time due time intact.
  if (task.nextAt === null || !Number.isFinite(Date.parse(task.nextAt))) return null;
  if (
    schedule.type === "once" &&
    task.lastAt !== null &&
    Date.parse(task.lastAt) >= Date.parse(schedule.runAt)
  ) {
    return null;
  }
  return task.nextAt;
}

export async function readT3(
  read: (sql: string) => Promise<string>,
  mac: Mac,
  now: number,
  includeWaiting = false,
): Promise<TodayEntry[]> {
  const data = JSON.parse(await read(todayQuery)) as {
    runs: Run[];
    tasks: (Omit<Task, "trigger"> & { scheduleJson: string })[];
    waiting: {
      threadId: string;
      title: string;
      projectId: string;
      sectionId: string | null;
      createdAt: string;
      kind: string;
      detail: string | null;
    }[];
  };
  const easternNow = DateTime.makeZonedUnsafe(now, { timeZone: EASTERN });
  const tasks = new Map<string, Task>(
    data.tasks.map(({ scheduleJson, ...task }) => {
      const schedule = Option.getOrUndefined(decodeSchedule(scheduleJson));
      return [
        task.id,
        {
          ...task,
          trigger: schedule?.type ?? null,
          nextAt: nextOccurrence(task, schedule, easternNow),
        },
      ];
    }),
  );
  const waiting: TodayEntry[] = includeWaiting
    ? data.waiting.map((row) => ({
        ...emptyEntry,
        id: "remote-waiting:" + row.threadId,
        area: "needs",
        machine: mac.name,
        title: row.title,
        projectId: row.projectId,
        sectionId: row.sectionId,
        lastAt: row.createdAt,
        status: row.kind === "user_input" ? "Needs your answer" : "Needs your approval",
        detail: row.detail?.trim().replace(/\s+/g, " ").slice(0, 180) || null,
        nextAction: "Christine answers.",
        destination: "Request in T3",
        chat: chatTarget(mac, row.threadId, null),
      }))
    : [];
  return [
    ...waiting,
    ...data.runs.flatMap((run) =>
      runEntry(run, mac, now, run.taskId ? tasks.get(run.taskId) : undefined),
    ),
    ...[...tasks.values()]
      .filter((task) => task.nextAt !== null || task.trigger === "webhook")
      .map((task) => taskEntry(task, mac)),
  ];
}

export const emptyEntry = {
  client: null,
  sectionId: null,
  projectId: null,
  detail: null,
  status: null,
  lastAt: null,
  nextAt: null,
  chat: null,
  url: null,
} as const;

export function chatTarget(mac: Mac, threadId: string, messageId: string | null) {
  return { environmentId: mac.environmentId, webOrigin: mac.webOrigin, threadId, messageId };
}

export function queuedWork(
  run: Pick<Run, "paused" | "held" | "busy" | "requestedAt">,
  now: number,
) {
  const stuck = now - Date.parse(run.requestedAt) >= 15 * 60_000;
  const status = stuck ? "Stuck" : "Waiting to start";
  if (run.paused)
    return {
      status,
      detail: "This chat is paused.",
      nextAction: "Otis checks whether this chat can resume.",
    };
  if (run.held)
    return {
      status,
      detail: "T3 held this work before it could start.",
      nextAction: "Otis checks what held it.",
    };
  if (run.busy)
    return {
      status,
      detail: "An earlier request is still running in this chat.",
      nextAction: stuck
        ? "Otis checks the earlier request."
        : "T3 starts this when the chat is free.",
    };
  return {
    status,
    detail: "T3 has saved this work and has yet to start it.",
    nextAction: stuck ? "Otis checks why it has not started." : "T3 starts this work.",
  };
}

export function plainResult(text: string | null): string {
  if (!text) return "The chat contains no written result";
  for (const line of text.split("\n")) {
    const sentence = line
      .replace(/^\s*(?:#{1,6}\s+|[-*]\s+|\d+\.\s+)/, "")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/[*_`]/g, "")
      .trim()
      .match(/^.*?(?:[.!?](?=\s+[A-Z]|$)|$)/)?.[0];
    if (
      sentence &&
      sentence.length >= 24 &&
      sentence.length <= 300 &&
      !/^(I['’]ll\b|https?:)|\b(?:tokens?|quota|model|profiles?)\b|[/\\]{2}|\|.*\|/i.test(sentence)
    ) {
      return sentence.replace(/[.!?]+$/, "");
    }
  }
  return "The result is in the final reply";
}

function runEntry(run: Run, mac: Mac, now: number, task: Task | undefined): TodayEntry[] {
  const common = {
    ...emptyEntry,
    id: run.id,
    machine: mac.name,
    title: run.title,
    projectId: run.projectId,
    sectionId: run.sectionId ?? task?.sectionId ?? null,
    nextAt: task?.nextAt ?? null,
  };
  if (run.status === "running")
    return [
      {
        ...common,
        area: "working",
        status: "Running",
        lastAt: run.startedAt,
        nextAction: "The agent is working.",
        destination: "Chat in T3",
        chat: chatTarget(mac, run.threadId, run.userMessageId),
      },
    ];
  if (["queued", "requested", "starting"].includes(run.status))
    return [
      {
        ...common,
        ...queuedWork(run, now),
        area: "working",
        lastAt: run.requestedAt,
        destination: "Waiting request in T3",
        chat: chatTarget(mac, run.threadId, run.userMessageId),
      },
    ];
  if (
    run.status !== "completed" ||
    !run.completedAt ||
    easternDay(Date.parse(run.completedAt)) !== easternDay(now)
  )
    return [];
  return [
    {
      ...common,
      area: "done",
      status: "Finished",
      lastAt: run.completedAt,
      detail: plainResult(run.text),
      nextAction: task?.nextAt ? "T3 runs it again at the scheduled time." : "",
      destination: run.messageId ? "Final reply in T3" : "Run request in T3",
      chat: chatTarget(mac, run.threadId, run.messageId ?? run.userMessageId),
    },
  ];
}

function taskEntry(task: Task, mac: Mac): TodayEntry {
  const last =
    task.runAt && task.lastAt && Date.parse(task.runAt) >= Date.parse(task.lastAt) - 60_000
      ? task.runStatus
      : null;
  const statuses: Record<string, string> = {
    completed: "Finished",
    failed: "Did not finish",
    cancelled: "Stopped",
    interrupted: "Interrupted",
    succeeded: "Request saved in T3",
    running: "Running",
    queued: "Waiting to start",
    requested: "Waiting to start",
    starting: "Starting",
  };
  const outcome = last ?? task.status;
  return {
    ...emptyEntry,
    id: "schedule:" + task.id,
    area: "working",
    machine: mac.name,
    title: task.title,
    status: "Scheduled",
    projectId: task.runProjectId ?? task.projectId,
    sectionId: task.runSectionId ?? task.sectionId,
    lastAt: (last ? task.finishedAt : null) ?? task.lastAt,
    nextAt: task.nextAt,
    detail: statuses[outcome] ? `Last run: ${statuses[outcome]}.` : null,
    nextAction:
      outcome === "failed" || outcome === "interrupted"
        ? "Otis checks why it stopped."
        : task.trigger === "webhook"
          ? "It runs when requested."
          : "T3 starts the next run.",
    destination: task.threadId ? "Chat in T3" : "Scheduled tasks in T3",
    chat: task.threadId ? chatTarget(mac, task.threadId, task.messageId) : null,
  };
}
