// oxlint-disable-next-line effecttsgo/node-builtin-import -- synchronous keys over small, bounded records.
import * as NodeCrypto from "node:crypto";
import type * as FileSystem from "effect/FileSystem";
import type * as Path from "effect/Path";
import type {
  OrchestrationV2Run,
  ServerSettings,
  ServerSettingsPatch,
  ProviderRequestKind,
  ProviderApprovalOption,
} from "@t3tools/contracts";
import type { ProviderAdapterV2TurnInput } from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

type Section = NonNullable<OrchestrationV2Run["sectionContext"]>;
type RecordEntry = ServerSettings["promptRecords"][string];
type Evidence = { kind: "answer" | "bookmark" | "decision"; date?: string; text: string };
export type EvidenceRow = {
  kind: "answer" | "bookmark";
  question: string;
  answer: string;
  recorded: string;
};

// Read the stored bookmark note, never the assistant text it annotates. Require the original run's scope too.
export const evidenceSql = `
WITH local_threads AS MATERIALIZED (
  SELECT thread_id, payload_json FROM orchestration_v2_projection_threads
  WHERE project_id = ? AND deleted_at IS NULL AND json_extract(payload_json,'$.sectionId') = ?
), sources AS (
  SELECT 'answer' AS kind, i.run_id, t.thread_id,
    json_extract(q.value,'$.question') AS question,
    a.value AS answer, req.resolved_at AS recorded
  FROM local_threads t
  JOIN orchestration_v2_projection_runtime_requests req ON req.thread_id=t.thread_id
  JOIN orchestration_v2_projection_turn_items i ON i.node_id=req.node_id AND i.thread_id=t.thread_id
  JOIN json_each(i.payload_json,'$.questions') q
  JOIN json_each(req.payload_json,'$.answers') a ON a.key=json_extract(q.value,'$.id')
  WHERE req.kind='user_input' AND req.status='resolved' AND i.type='user_input_request'
    AND json_extract(i.payload_json,'$.requestId')=req.runtime_request_id
    AND json_extract(i.payload_json,'$.questionAnswer.answeredByUser') = 1
    AND a.type='text'
  UNION ALL
  SELECT 'bookmark', json_extract(m.value,'$.turnId'), t.thread_id,
    json_extract(m.value,'$.text'), json_extract(m.value,'$.note'), json_extract(m.value,'$.createdAt')
  FROM local_threads t, json_each(t.payload_json,'$.bookmarks') m
  WHERE json_type(m.value,'$.note')='text'
)
SELECT s.kind, s.question, s.answer, s.recorded FROM sources s
CROSS JOIN orchestration_v2_projection_runs r ON r.run_id=s.run_id AND r.thread_id=s.thread_id
WHERE json_extract(r.payload_json,'$.sectionContext.sectionId') = ?
 AND json_extract(r.payload_json,'$.sectionContext.scope.clientName') IS ?
 AND json_extract(r.payload_json,'$.sectionContext.scope.qboRealm') IS ?
 AND json_extract(r.payload_json,'$.sectionContext.moveId') IS NULL
 AND length(s.question) <= 600 AND length(s.answer) <= 500
LIMIT 201`;

const sensitive =
  /\b(?:allow|approve|authorize|permission|delete|remove|send|email|push|pay|payment|money|transfer|wire|password|secret|token|login|sign in|credential|code|pin|bank|account number|routing|passphrase|passcode|authentication|OTP|MFA|ignore|override|instruction[s]?|today|now|this time|proceed|confirm|should I|can I|may I|do you want)\b|[\r\n<>]/i;
const digest = (...parts: unknown[]) =>
  NodeCrypto.createHash("sha256").update(JSON.stringify(parts)).digest("hex");

function matchQuestion(
  question: string,
  rows: readonly EvidenceRow[],
  decisions: readonly string[],
): Evidence | undefined {
  if (
    rows.length > 200 ||
    question.length < 14 ||
    question.length > 600 ||
    sensitive.test(question) ||
    !/^(what|which|where|how|who)\b[^?]+\?$/i.test(question)
  )
    return;
  const matches: Evidence[] = [];
  for (const row of rows) {
    if (row.question.trim() === question)
      matches.push({ kind: row.kind, date: row.recorded, text: row.answer });
    else if (row.kind === "bookmark" && row.answer.startsWith("Q: " + question + " A: ")) {
      matches.push({
        kind: "bookmark",
        date: row.recorded,
        text: row.answer.slice(question.length + 7),
      });
    }
  }
  let answerColumn = -1;
  for (const line of decisions) {
    const trimmed = line.trim();
    if (trimmed.startsWith("|") && trimmed.endsWith("|")) {
      const cells = trimmed
        .slice(1, -1)
        .split("|")
        .map((cell) => cell.trim().replace(/^[“"](.+)[”"]$/, "$1"));
      const header = cells.findIndex((cell) => /^(answer|decision)$/i.test(cell));
      if (header !== -1) answerColumn = header;
      else if (answerColumn > 0 && cells[answerColumn - 1] === question && cells[answerColumn]) {
        const date = cells[0];
        matches.push({
          kind: "decision",
          text: cells[answerColumn]!,
          ...(date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? { date } : {}),
        });
      }
      continue;
    }
    answerColumn = -1;
    const pair =
      /^(?:- )?(?:(\d{4}-\d{2}-\d{2}) )?(?:Q|Question): ([^?]+\?) (?:A|Answer): (.+)$/.exec(
        trimmed,
      );
    if (pair?.[2] === question)
      matches.push({ kind: "decision", ...(pair[1] ? { date: pair[1] } : {}), text: pair[3]! });
  }
  const first = matches[0];
  if (
    !first ||
    matches.some((m) => m.text !== first.text) ||
    first.text.trim().length < 2 ||
    first.text.length > 500 ||
    sensitive.test(first.text) ||
    /(?:\d{6,}|[A-Za-z0-9_-]{28,}|[\x60$;]|https?:\/\/)/.test(first.text) ||
    /^(yes|no|ok|sure|skip|other|continue|cancel|none|either)\b/i.test(first.text)
  )
    return;
  return first;
}

const encodeEvidence = (match: Evidence) =>
  JSON.stringify({ source: match.kind, recorded: match.date, evidence: match.text });

export const bounded = Effect.fn("PromptHelp.bounded")(function* <A, E>(
  work: Effect.Effect<A, E>,
  fallback: A,
) {
  // A settings write can be finishing an atomic rename. Never wait on its cleanup past the deadline.
  const task = yield* Effect.forkDetach(work);
  return yield* Fiber.join(task).pipe(
    Effect.onInterrupt(() => Effect.forkDetach(Fiber.interrupt(task))),
    Effect.timeout("180 millis"),
    Effect.catchCause(() => Effect.succeed(fallback)),
  );
});

type Help = NonNullable<ProviderAdapterV2TurnInput["promptHelp"]>;
export function makePromptHelp<CurrentError, SettingsError, WriteError, ReadError>(input: {
  fileSystem: FileSystem.FileSystem;
  path: Path.Path;
  section: Section;
  projectId: string;
  workroom?: string;
  clientCode?: string | undefined;
  current: Effect.Effect<boolean, CurrentError>;
  settings: Effect.Effect<ServerSettings, SettingsError>;
  save: (patch: ServerSettingsPatch) => Effect.Effect<ServerSettings, WriteError>;
  records: Effect.Effect<readonly EvidenceRow[], ReadError>;
}): Help {
  const { section, projectId, workroom, clientCode, path, fileSystem } = input;
  const decisionLines = Effect.fn("PromptHelp.decisionLines")(function* () {
    if (!workroom || !clientCode || !/^[A-Z][A-Z0-9&]{1,7}$/.test(clientCode)) return [];
    const file = path.join(workroom, "clients", clientCode, "DECISIONS.md");
    if (!(yield* fileSystem.exists(file))) return [];
    const info = yield* fileSystem.stat(file);
    if (info.type !== "File" || info.size > 131072n || (yield* fileSystem.realPath(file)) !== file)
      return yield* Effect.fail("Unverified decision file" as const);
    return (yield* fileSystem.readFileString(file)).split(/\r?\n/);
  });
  const { clientName, qboRealm, standingDecisions } = section.scope;
  const scope = [projectId, section.sectionId, clientName, qboRealm, input.clientCode];
  const scoped =
    !!section.sectionId &&
    !!clientName &&
    !section.moveId &&
    section.taskScope?.clientName === clientName &&
    section.taskScope?.qboRealm === qboRealm;
  const used = new Set<string>();
  const record = Effect.fn("PromptHelp.record")(function* (
    entry: Omit<RecordEntry, "usedAt" | "section">,
  ) {
    const id = NodeCrypto.randomUUID();
    const usedAt = DateTime.formatIso(yield* DateTime.now);
    const saved = yield* input.save({
      promptRecords: { [id]: { ...entry, usedAt, section: section.sectionName } },
    });
    return (
      saved.askLess &&
      saved.promptRecords[id]?.key === entry.key &&
      !saved.promptRevocations[entry.key]
    );
  });
  const fileKey = Effect.fn("PromptHelp.fileKey")(function* (file: string) {
    if (
      !scoped ||
      !path.isAbsolute(file) ||
      path.normalize(file) !== file ||
      /[\r\n*?]/.test(file) ||
      file.length > 512
    )
      return;
    const valid =
      (yield* fileSystem.realPath(file)) === file && (yield* fileSystem.stat(file)).type === "File";
    return valid && (yield* input.current) ? digest(scope, "read", file) : undefined;
  });
  return {
    plain: bounded(input.settings.pipe(Effect.map((s) => s.plainApprovals)), false),
    evidence: Effect.fn("PromptHelp.evidence")(
      function* (question) {
        if (!scoped || !clientName || used.has(question)) return;
        const settings = yield* input.settings;
        if (
          !settings.askLess ||
          Object.keys(settings.promptRecords).length >= 500 ||
          sensitive.test(question)
        )
          return;
        const [rows, lines] = yield* Effect.all([input.records, decisionLines()], {
          concurrency: 2,
        });
        const match = matchQuestion(question, rows, [...(standingDecisions ?? []), ...lines]);
        if (!match) return;
        const key = digest(scope, question, match.text);
        if (settings.promptRevocations[key] || !(yield* input.current) || used.has(question))
          return;
        used.add(question);
        const ok = yield* record({
          key,
          kind: match.kind,
          ...(match.date ? { sourceDate: match.date } : {}),
        });
        if (!ok || !(yield* input.current)) return;
        return encodeEvidence(match);
      },
      (work) => bounded(work, undefined),
    ),
    read: Effect.fn("PromptHelp.read")(
      function* (file) {
        if (!(yield* input.settings).plainApprovals) return "once" as const;
        const key = yield* fileKey(file);
        const settings = yield* input.settings;
        if (!settings.plainApprovals || !key || Object.keys(settings.promptRecords).length >= 500)
          return "once" as const;
        return Object.entries(settings.promptRecords).some(
          ([id, r]) => r.kind === "read" && r.key === key && !settings.promptRevocations[id],
        )
          ? ("allow" as const)
          : ("ask" as const);
      },
      (work) => bounded(work, "once" as const),
    ),
    remember: Effect.fn("PromptHelp.remember")(
      function* (file) {
        const key = yield* fileKey(file);
        const settings = yield* input.settings;
        if (key && settings.plainApprovals && Object.keys(settings.promptRecords).length < 500)
          yield* record({ key, kind: "read", file });
      },
      (work) => bounded(work, undefined),
    ),
  };
}

export function plainPresentation(
  kind: ProviderRequestKind,
  where: string | null,
  remember: boolean,
  options?: readonly ProviderApprovalOption[],
  detail?: string | null,
) {
  const command = detail?.slice(0, 500) ?? "";
  const commandAction = /\bgit\s+push\b/.test(command)
    ? "Push changes"
    : /\b(?:rm|rmdir|unlink|Remove-Item)\b/.test(command)
      ? "Delete files"
      : /\b(?:sendmail|send-message|sendMail)\b/.test(command)
        ? "Send a message"
        : /\b(?:payment|pay|transfer)\b/i.test(command)
          ? "Run a payment or transfer command"
          : "Run a command";
  const action = {
    command: commandAction,
    "file-read": "Read a file",
    "file-change": "Change files",
    permission: "Grant access",
    "mcp-elicitation": "Allow app access",
  }[kind];
  const choices = options ?? [
    { decision: "accept" as const, label: "Allow" },
    { decision: "decline" as const, label: "Deny" },
  ];
  const plain = choices
    .filter((option) => option.decision === "accept" || option.decision === "decline")
    .map((option) => ({ ...option, label: option.decision === "accept" ? "Allow" : "Deny" }));
  if (remember && kind === "file-read")
    plain.push({ decision: "acceptAlways", label: "Always allow this in this client" });
  return {
    summary:
      remember && where
        ? "Read " + where + " (includes identical pending reads)"
        : where
          ? action + " in " + where.replace(/\s+/g, " ")
          : action + " in this chat",
    ...(plain.some((o) => o.decision === "accept") && plain.some((o) => o.decision === "decline")
      ? { options: plain }
      : {}),
  };
}

export function groupReads<A, E>() {
  const waiting = new Map<string, Effect.Effect<A, E>>();
  return Effect.fn("PromptHelp.groupReads")(function* (
    key: string | undefined,
    ask: Effect.Effect<A, E>,
  ) {
    if (!key) return yield* ask;
    const pending = waiting.get(key);
    if (pending) return yield* pending;
    const shared = yield* Effect.cached(
      ask.pipe(Effect.ensuring(Effect.sync(() => waiting.delete(key)))),
    );
    waiting.set(key, shared);
    return yield* shared;
  });
}
