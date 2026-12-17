/* oxlint-disable t3code/no-untranslated-copy -- Orla's internal English triage board for Christine */
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import { isOtisWorkThread, isSectionHelperThread } from "../sidebar/projectSections.logic";
import type { StartThreadTurnInput } from "@t3tools/client-runtime/operations";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import type { AtomCommandResult } from "@t3tools/client-runtime/state/runtime";
import {
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  type TriageChange,
  type TriageAnswer,
  type TriageHeldBack,
  type MessageId,
  type ModelSelection,
  type ServerSettings,
  ORLA_THREAD_ID,
  ThreadId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import { useNavigate } from "@tanstack/react-router";
import * as Schema from "effect/Schema";
import {
  ChevronRightIcon,
  LightbulbIcon,
  WrenchIcon,
  CircleCheckIcon,
  TriangleAlertIcon,
  Clock3Icon,
  MessageSquarePlusIcon,
  SendIcon,
  ArrowUpRightIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { TriageSearch, initialFilter } from "./TriageSearch";
import { useNowMinute } from "../../hooks/useNowMinute";
import { useTriageScroll, useTriageValue } from "./triageView";
import { useTriageUndo } from "./triageUndo";
import { useLocalStorage } from "../../hooks/useLocalStorage";
import { cn, newMessageId, newThreadId } from "../../lib/utils";
import { resolveProjectDefaultProviderModelSelection } from "../../providerInstances";
import { useProject, useQuietThreadShell, useVisibleThreadShells } from "../../state/entities";
import {
  readEnvironmentProviders,
  readEnvironment,
  useEnvironment,
} from "../../state/environments";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { DEFAULT_INTERACTION_MODE } from "../../types";
import { Button } from "../ui/button";
import { ReviewOpenItemsConnectLink } from "../ConnectButtons";
import { Textarea } from "../ui/textarea";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { isOrlaSideQuest } from "./orlaSideQuests.logic";
import {
  matchTriageSection,
  parseOrlaTriageBoard,
  triagePrompt,
  triageTarget,
  type Point,
  type Tone,
  type TriageBox,
} from "./orlaTriage.logic";

import {
  displayTitle,
  systemNote,
  comparePriority,
  exactMatch,
  pointRevision,
  privateTriageChat,
  rankPoint,
  reviewBoundary,
  triageDay,
  triageProgress,
} from "./liveTriage";
import {
  cleanClientName,
  formatApproxMinutes,
  formatDueDay,
  formatFullDollars,
  formatShortClockCentral,
  formatSnoozeReturnLabel,
  formatSourceTimestamp,
  kindOrder,
  shapeDecisionPoint,
  type DecisionKind,
  type ShapedDecision,
} from "./triageFormat";
import { classifyOrlaRailThread } from "./orlaClientRail.logic";

const State = Schema.Struct({
  touches: Schema.optionalKey(Schema.Record(Schema.String, Schema.Number)),
  marks: Schema.Record(
    Schema.String,
    Schema.Struct({
      state: Schema.Literals(["waiting", "settled"]),
      at: Schema.Number,
      revision: Schema.String,
    }),
  ),
  bumps: Schema.Record(Schema.String, Schema.Number),
  expanded: Schema.Array(Schema.String),
  chats: Schema.Record(
    Schema.String,
    Schema.Struct({
      threadId: ThreadId,
      environmentId: EnvironmentId,
      sectionName: Schema.String,
      started: Schema.optionalKey(Schema.Number),
      projectId: Schema.optionalKey(Schema.String),
      sectionId: Schema.optionalKey(Schema.String),
    }),
  ),
});
const empty: typeof State.Type = { marks: {}, bumps: {}, expanded: [], chats: {} };
const border = {
  red: "border-destructive/50",
  amber: "border-warning/60",
  blue: "border-primary/50",
};
const tint = {
  red: "bg-destructive/10 text-destructive-foreground",
  amber: "bg-warning/15 text-warning-foreground",
  blue: "bg-primary/10 text-primary",
  neutral: "bg-muted text-muted-foreground",
};
const pill = "rounded-full px-2 py-0.5 text-xs font-medium";
const green = "bg-success/10 text-success-foreground";
type Board = NonNullable<ReturnType<typeof parseOrlaTriageBoard>>;

type Props = { threadRef: ScopedThreadRef; canOperateHost: boolean };

export function OrlaTriageCardGate({
  fallback,
  code,
  isStreaming,
  ...props
}: Props & { code: string; isStreaming: boolean; fallback: ReactNode }) {
  const main = props.threadRef.threadId === ORLA_THREAD_ID;
  const shell = useQuietThreadShell(props.threadRef);
  if (!main && (!shell || !isOrlaSideQuest(shell, props.threadRef.environmentId))) return fallback;
  if (isStreaming)
    return (
      <div className="my-3 text-sm text-muted-foreground">Orla is preparing your triage list…</div>
    );
  const board = parseOrlaTriageBoard(code);
  if (!board) return fallback;
  return (
    <ConnectedBoard
      key={JSON.stringify([props.threadRef.environmentId, props.threadRef.threadId, board.id])}
      board={board}
      shell={shell}
      {...props}
    />
  );
}

interface Host {
  changeTriage?: ((change: TriageChange) => Promise<string | null>) | undefined;
  answers?: readonly TriageAnswer[] | undefined;
  heldBack?: readonly TriageHeldBack[] | undefined;
  visits?: Readonly<Record<string, string>> | undefined;
  environmentId: EnvironmentId;
  project: EnvironmentProject | null;
  available: boolean;
  settings: ServerSettings;
  activeModel: ModelSelection | null;
  threads?: readonly EnvironmentThreadShell[];
  writable?: ReadonlySet<EnvironmentId>;
  openReview?: (() => Promise<boolean>) | undefined;
  startTurn: (command: {
    environmentId: EnvironmentId;
    input: StartThreadTurnInput;
  }) => Promise<AtomCommandResult<unknown, unknown>>;
}

function ConnectedBoard({
  board,
  threadRef,
  canOperateHost,
  shell,
}: Props & { board: Board; shell: ReturnType<typeof useQuietThreadShell> }) {
  const { environmentId } = threadRef;
  const project = useProject(shell ? scopeProjectRef(environmentId, shell.projectId) : null);
  const environment = useEnvironment(environmentId);
  const threads = useVisibleThreadShells();
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  return (
    <OrlaTriageCard
      board={board}
      host={{
        environmentId,
        project,
        threads,
        startTurn,
        activeModel: shell?.modelSelection ?? null,
        settings: environment?.serverConfig?.settings ?? DEFAULT_SERVER_SETTINGS,
        available: canOperateHost && environment?.connection.phase === "connected" && !!project,
      }}
    />
  );
}

type Draft = {
  key: string;
  sectionId: string;
  reply: ScopedThreadRef | null;
  note: string;
  threadId: ThreadId;
  messageId: MessageId;
};
type RankedPoint = Point & {
  rank: ReturnType<typeof rankPoint>;
  shaped: ShapedDecision;
  worked: number;
  search: string;
  snoozed: boolean;
  bucket: "Done" | "Waiting" | "Open";
};
type RankedBox = TriageBox & {
  open: RankedPoint[];
  waiting: RankedPoint[];
  snoozed: RankedPoint[];
  settled: RankedPoint[];
  tone: Tone;
};
type ReplyBox = {
  id: string;
  key: string;
  point: RankedPoint;
  mode: "answer" | "ask" | "no" | "yes_date" | "yes_detail" | "answer_date";
  routeTo: string;
  note: string;
  date: string;
};
type SentTriageAction = {
  kind: "answer" | "ask";
  text: string;
  routeTo: string;
  clientName: string;
  title: string;
  at: number;
  delivered: boolean;
  threadRef: ScopedThreadRef | null;
};
type BoardProps = {
  board: Board;
  host: Host;
  live?: boolean;
  compact?: boolean;
  limit?: number;
  viewId?: string | undefined;
  searchBar?: HTMLElement | null | undefined;
};

function canWrite(host: Host, environmentId: EnvironmentId) {
  return (
    host.writable?.has(environmentId) ?? (host.available && host.environmentId === environmentId)
  );
}

async function launch(
  host: Host,
  project: EnvironmentProject,
  draft: Draft,
  title: string,
  text: string,
) {
  const { environmentId } = project;
  const settings =
    environmentId === host.environmentId
      ? host.settings
      : readEnvironment(environmentId)?.serverConfig?.settings;
  if (!settings || !canWrite(host, environmentId)) return false;
  const defaults = resolveProjectSettings(settings, project.id, project).settings;
  const providers = readEnvironmentProviders(environmentId) ?? [];
  const modelSelection = resolveNewThreadModelSelection({
    defaultSelection:
      defaults.defaultModelSelection ??
      (host.project === project ? host.activeModel : null) ??
      resolveProjectDefaultProviderModelSelection(providers, settings, project.id),
    fallbackSelection: settings.fallbackModelSelection ?? null,
    providers,
    settings,
    projectId: project.id,
    now: Date.now(),
  }).selection;
  if (!modelSelection) return false;
  const modes = {
    modelSelection,
    runtimeMode: defaults.defaultRuntimeMode,
    interactionMode: DEFAULT_INTERACTION_MODE,
  };
  const result = await host.startTurn({
    environmentId,
    input: {
      threadId: draft.threadId,
      ...modes,
      message: { messageId: draft.messageId, role: "user", text, attachments: [] },
      bootstrap: {
        createThread: {
          ...modes,
          projectId: project.id,
          sectionId: draft.sectionId || null,
          title: title.slice(0, 120),
          branch: null,
          worktreePath: null,
          createdAt: new Date().toISOString(),
        },
      },
    },
  });
  return result._tag === "Success";
}

function prepareBoard(board: Board, host: Host, state: typeof State.Type, now: number) {
  const threads = new Map(
    (host.threads ?? [])
      .filter((t) => t.archivedAt === null && t.deletedAt == null && !privateTriageChat(t))
      .map((t) => [scopedThreadKey(scopeThreadRef(t.environmentId, t.id)), t]),
  );
  function savedChat(box: TriageBox, point?: Point) {
    const saved = state.chats[point?.id ?? box.id];
    const project = box.project ?? host.project;
    if (!saved || !project || saved.environmentId !== project.environmentId) return undefined;
    const section = box.project
      ? project.sections?.find((entry) => entry.id === box.sectionId)
      : matchTriageSection(project.sections ?? [], triageTarget(box, point));
    if (saved.projectId && saved.projectId !== project.id) return undefined;
    if (
      saved.sectionId !== undefined
        ? saved.sectionId !== (section?.id ?? "")
        : saved.sectionName !== section?.name
    )
      return undefined;
    // A stored launch also has a projectId, which makes a generic scoped key identify the project.
    const ref = scopeThreadRef(saved.environmentId, saved.threadId);
    const thread = threads.get(scopedThreadKey(ref));
    if (!thread) {
      // Bridge the short gap between launch confirmation and the first shell update.
      return saved.started &&
        now - saved.started < 60_000 &&
        !host.threads?.some(
          (t) => t.environmentId === saved.environmentId && t.id === saved.threadId,
        )
        ? ref
        : undefined;
    }
    return thread.projectId === project.id &&
      (thread.sectionId ?? "") === (section?.id ?? "") &&
      eligible(thread, project)
      ? ref
      : undefined;
  }
  function eligible(thread: EnvironmentThreadShell, project: EnvironmentProject) {
    return (
      !isSectionHelperThread(thread) &&
      !isOtisWorkThread(thread, [project]) &&
      !effectiveSnoozed(thread, { now: new Date(now).toISOString() })
    );
  }
  const inferred = new Map<string, Point | null>();
  function resolvePoint(box: TriageBox, source: Point): Point {
    if (source.chatOnly) return source;
    const saved = savedChat(box, source);
    if (saved) {
      const launched = threads.get(scopedThreadKey(saved));
      const created = Date.parse(launched?.createdAt ?? "") || state.chats[source.id]?.started || 0;
      if (!source.thread || created >= Date.parse(source.thread.createdAt))
        return { ...source, link: saved, thread: launched };
    }
    if (source.link) return source;
    if (source.titleMatch) {
      const { thread } = source.titleMatch;
      const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
      inferred.set(key, inferred.has(key) ? null : source);
      return source;
    }
    // Live rows are matched only against the visible shells in their own environment.
    const project = host.project;
    if (box.project || !project) return source;
    const section = matchTriageSection(project.sections ?? [], triageTarget(box, source));
    if (!section) return source;
    const candidates = [...threads.values()].filter(
      (t) =>
        t.environmentId === project.environmentId &&
        t.projectId === project.id &&
        t.sectionId === section.id &&
        eligible(t, project),
    );
    const thread = source.threadId
      ? candidates.find((t) => t.id === source.threadId)
      : exactMatch(source.text, candidates, now);
    if (!thread) return source;
    const link = scopeThreadRef(thread.environmentId, thread.id);
    if (source.threadId) return { ...source, thread, link };
    const key = scopedThreadKey(link);
    inferred.set(key, inferred.has(key) ? null : source);
    return source;
  }
  const bound = new Set<string>();
  const resolved = new Map<Point, Point>();
  for (const tier of board.tiers)
    for (const box of tier.boxes) {
      const cardChat = savedChat(box);
      if (cardChat) inferred.set(scopedThreadKey(cardChat), null);
      for (const source of box.points) {
        const point = resolvePoint(box, source);
        resolved.set(source, point);
        if (point.link && !point.chatOnly && !point.done) bound.add(scopedThreadKey(point.link));
      }
    }
  for (const [key, source] of inferred) {
    if (!source || bound.has(key)) continue;
    bound.add(key);
    const thread = source.titleMatch?.thread ?? threads.get(key)!;
    resolved.set(source, {
      ...source,
      thread,
      unread: source.titleMatch?.unread,
      link: scopeThreadRef(thread.environmentId, thread.id),
    });
  }
  const answers = new Map<string, TriageAnswer>();
  const itemAnswers = new Map<string, TriageAnswer>();
  for (const answer of host.answers ?? []) {
    const key = JSON.stringify([answer.threadId, answer.item]);
    if ((answers.get(key)?.savedAt ?? "") < answer.savedAt) answers.set(key, answer);
    if (
      answer.item &&
      !answer.threadId &&
      (itemAnswers.get(answer.item)?.savedAt ?? "") < answer.savedAt
    ) {
      itemAnswers.set(answer.item, answer);
    }
  }
  const boxes: RankedBox[] = [];
  for (const tier of board.tiers)
    for (const box of tier.boxes) {
      const open: RankedPoint[] = [];
      const waiting: RankedPoint[] = [];
      const snoozed: RankedPoint[] = [];
      const settled: RankedPoint[] = [];
      for (const source of box.points) {
        if (
          source.chatOnly &&
          source.link &&
          bound.has(scopedThreadKey(source.link)) &&
          !source.needs
        )
          continue;
        const point = resolved.get(source)!;
        const rank = rankPoint(
          point,
          tier.tone,
          point.source || point.chatOnly ? undefined : state.marks[point.id],
          state.bumps[point.id] ?? 0,
          now,
        );
        const isSnoozed = Boolean(
          !rank.settled && point.snoozedUntil && Date.parse(point.snoozedUntil) > now,
        );
        const bucket = rank.settled ? settled : isSnoozed ? snoozed : rank.waiting ? waiting : open;
        const thread = point.thread;
        const ref = point.link;
        let answer: TriageAnswer | undefined;
        if (answers.size && thread && ref?.environmentId === host.environmentId) {
          const match = answers.get(JSON.stringify([ref.threadId, point.chatOnly ? "" : point.id]));
          if (
            match &&
            (point.chatOnly || match.revision === point.revision) &&
            match.projectId === thread.projectId &&
            match.sectionId === thread.sectionId &&
            !thread.source.pendingRuntimeRequest &&
            Date.parse(match.savedAt) >=
              Math.max(
                Date.parse(thread.latestUserMessageAt ?? "") || 0,
                Date.parse(point.chatOnly ? "" : (point.settledAt ?? "")) || 0,
              )
          )
            answer = match;
        }
        if (!answer && !point.chatOnly && !thread && !ref && !point.threadId && itemAnswers.size) {
          const match = itemAnswers.get(point.id);
          if (
            match &&
            match.revision === point.revision &&
            Date.parse(match.savedAt) >= (Date.parse(point.settledAt ?? "") || 0)
          )
            answer = match;
        }
        const worked = Math.max(
          state.touches?.[point.id] ?? 0,
          state.marks[point.id]?.at ?? 0,
          state.bumps[point.id] ?? 0,
          Date.parse(point.settledAt ?? "") || 0,
          Date.parse(thread?.latestRun?.completedAt ?? "") || 0,
          Date.parse(thread?.latestRun?.startedAt ?? "") || 0,
          Date.parse(thread?.updatedAt ?? "") || 0,
          Date.parse(thread?.latestUserMessageAt ?? "") || 0,
          Date.parse(thread?.lastVisitedAt ?? "") || 0,
          Date.parse(ref ? (host.visits?.[scopedThreadKey(ref)] ?? "") : "") || 0,
        );
        const needsYouRow =
          !rank.settled &&
          !rank.waiting &&
          !isSnoozed &&
          !point.id.startsWith("dragon:") &&
          (rank.followUp ||
            (point.owner === "Christine" && !point.assignedElsewhere) ||
            (!point.assignedElsewhere &&
              (point.needs || triageProgress(point).includes("Ready for your check"))));
        const shaped = shapeDecisionPoint(
          { ...point, answer },
          box.clientLabel ?? box.title,
          rank.due,
          needsYouRow || isSnoozed,
          now,
          rank.followUp,
        );
        const search = [
          box.title,
          box.section,
          box.clientLabel,
          shaped.clientName,
          shaped.title,
          shaped.amount,
          shaped.dueText,
          shaped.waitingFor,
          shaped.kindLabel,
          shaped.change,
          point.clientName,
          point.clientCode,
          point.label,
          point.text,
          point.actionTitle,
          point.question,
          point.askedSummary,
          point.replyText,
          point.answeredText,
          thread?.title,
          answer?.think ?? point.detail,
          answer?.fix ?? point.fix,
          answer?.changed ?? point.changes,
          answer?.unchecked ?? point.unchecked,
          point.prompt,
          point.facts?.join(" "),
        ]
          .join(" ")
          .toLowerCase();
        bucket.push({
          ...point,
          ...(point.source || point.chatOnly
            ? {
                text:
                  needsYouRow || isSnoozed
                    ? shaped.title
                    : displayTitle({ ...point, text: formatFullDollars(point.text) }),
                prompt: point.prompt || point.question || point.text,
              }
            : {}),
          rank,
          shaped,
          worked,
          search,
          snoozed: isSnoozed,
          answer,
          bucket: rank.waiting ? "Waiting" : rank.settled ? "Done" : "Open",
        });
      }
      if (!open.length && !waiting.length && !snoozed.length && !settled.length) continue;
      open.sort((a, b) => comparePriority(a.rank, b.rank));
      boxes.push({
        ...box,
        open,
        waiting,
        snoozed,
        settled,
        tone: open[0]?.rank.tone ?? tier.tone,
      });
    }
  boxes.sort((a, b) =>
    a.open[0] && b.open[0]
      ? comparePriority(a.open[0].rank, b.open[0].rank)
      : Number(!!b.open.length) - Number(!!a.open.length),
  );
  return { boxes, threads, savedChat };
}

function filterPoints(
  boxes: RankedBox[],
  filter: typeof initialFilter,
  pinned?: { id: string; index: number } | null,
) {
  const terms = filter.query.toLowerCase().trim().split(/\s+/);
  const results = boxes.flatMap((box) => {
    if (filter.company && filter.company !== (box.clientLabel ?? box.title)) return [];
    return [...box.open, ...box.snoozed, ...box.waiting, ...box.settled]
      .filter(
        (point) =>
          (filter.status === "All" || filter.status === point.bucket) &&
          terms.every((word) => point.search.includes(word)),
      )
      .map((point) => ({ box, point }));
  });
  if (filter.recent) results.sort((a, b) => b.point.worked - a.point.worked);
  if (filter.due) results.sort((a, b) => a.point.rank.due - b.point.rank.due);
  if ((filter.due || filter.recent) && pinned) {
    const index = results.findIndex((r) => r.point.id === pinned.id);
    if (index >= 0 && index !== pinned.index)
      results.splice(pinned.index, 0, ...results.splice(index, 1));
  }
  return results;
}

const stockAnswers = new Set([
  "none",
  "nothing",
  "n/a",
  "na",
  "not applicable",
  "not provided",
  "not recorded",
  "unknown",
  "no further step recorded",
  "the original request matches this item",
  "the work still needs separate proof",
  "keep the request open until the result is checked against the original",
  "nothing left",
  "nothing to report",
  "nothing to change",
  "no further checks",
  "no further checks needed",
  "no outstanding checks",
  "confirm what would finish this request",
  "verify the result after your decision",
  "check the original request with orla before approving this",
  "the request alone doesn't confirm the result or give permission to act",
  "nothing to check",
  "nothing left to check",
  "nothing outstanding",
  "nothing changed",
  "nothing yet",
  "no further action needed",
  "no action needed",
]);

function answerText(value?: string) {
  if (value && systemNote(value)) return;
  const text = value?.trim();
  if (!text) return;
  const key = text
    .toLowerCase()
    .replaceAll("’", "'")
    .replace(
      /^(?:what we think|the fix|proposed action|suggestion|what changed|what it changes|not checked yet|what's left|latest update)\s*[·:]\s*/,
      "",
    )
    .replace(/\s+/g, " ")
    .replace(/[.!…:–—\s-]+$/, "");
  if (
    !key ||
    stockAnswers.has(key) ||
    /^no (?:assessment|fix|changes?|updates?|checks?|further steps?|details?|answer)(?: (?:(?:was|were) )?(?:recorded|made|listed|provided|needed|reported|available))?(?: yet)?$/.test(
      key,
    )
  )
    return;
  return text;
}

function reviewFields(point: RankedPoint) {
  const answer = point.answer;
  if (!answer) return [];
  const fields = [
    {
      label: "What we think",
      icon: LightbulbIcon,
      color: "text-sky-800 dark:text-sky-300",
      accent: "border-sky-500",
      value: answer.think,
    },
    {
      label: "The fix",
      icon: WrenchIcon,
      color: "text-violet-800 dark:text-violet-300",
      accent: "border-violet-500",
      value: answer.fix,
    },
    {
      label: "What changed",
      icon: CircleCheckIcon,
      color: "text-emerald-800 dark:text-emerald-300",
      accent: "border-emerald-500",
      value: answer.changed,
    },
    {
      label: "Not checked yet",
      icon: TriangleAlertIcon,
      color: "text-amber-900 dark:text-amber-200",
      accent: "border-amber-500 bg-amber-50 dark:bg-amber-950",
      value:
        /\b(?:verified|completed|saved|sent|posted|filed|confirmed)\b/i.test(answer.unchecked) &&
        !answer.unchecked.includes("?") &&
        !/^\s*(?:was|were|is|are|did|does|do|can|could|has|have|had|will|would|when|what|why|who|where|which|how|should)\b/i.test(
          answer.unchecked,
        ) &&
        !/\b(?:verify|check|confirm|whether|not|never|yet|still|unverified|pending|need|missing)\b/i.test(
          answer.unchecked,
        )
          ? undefined
          : answer.unchecked,
    },
  ];
  return fields.filter((field) => answerText(field.value));
}

function ReviewLink({ host }: { host: Host }) {
  if (!host.openReview) return <ReviewOpenItemsConnectLink variant="rail" />;
  return (
    <div>
      <Button
        size="sm"
        variant="outline"
        onClick={async () => {
          if (!(await host.openReview?.()))
            toastManager.add({ type: "error", title: "Couldn’t open Dragon Review." });
        }}
      >
        Open Dragon Review <ArrowUpRightIcon />
      </Button>
    </div>
  );
}

const kindTint: Record<DecisionKind, string> = {
  approve: "border border-emerald-500/35 bg-emerald-500/15 text-emerald-900 dark:text-emerald-200",
  answer: "border border-sky-500/35 bg-sky-500/15 text-sky-900 dark:text-sky-200",
  review: "border border-amber-500/40 bg-amber-500/15 text-amber-900 dark:text-amber-200",
};

function PointReview({
  point,
  host,
  fields,
}: {
  point: RankedPoint;
  host: Host;
  fields: ReturnType<typeof reviewFields>;
}) {
  const boundary = reviewBoundary(point);
  const latest = point.thread?.source.latestVisibleMessage;
  const update =
    !fields.length &&
    !(point.assignedElsewhere && point.thread?.source.pendingRuntimeRequest) &&
    latest?.role === "assistant"
      ? answerText(latest.text)
      : undefined;
  const prompt = answerText(point.prompt);
  const summary =
    (!point.done && prompt?.endsWith("?") && prompt.length <= 145 ? prompt : undefined) ??
    answerText(point.detail) ??
    point.facts?.map(answerText).find(Boolean) ??
    point.text;
  const when = Date.parse(point.settledAt ?? "");
  const sourceTime = formatSourceTimestamp(point.sourceAt);
  const sourceHeader =
    point.sourceLabel || sourceTime
      ? [point.sourceLabel || "Source", sourceTime].filter(Boolean).join(" · ")
      : "";
  const isDragonReview = point.id.startsWith("dragon:");
  if (!fields.length)
    return (
      <div className="my-2 grid gap-1.5 rounded-lg bg-muted/40 p-3">
        <strong>
          {boundary}
          {point.done && Number.isFinite(when) ? " · " + dueLabel.format(when) + " CT" : ""}
        </strong>
        {sourceHeader && <p className="text-xs text-muted-foreground">Source: {sourceHeader}</p>}
        <p>{summary.length > 200 ? summary.slice(0, 196).replace(/\s+\S*$/, "") + "…" : summary}</p>
        {update && update !== summary && (
          <p>
            <strong>Latest update</strong> · {update}
          </p>
        )}
        {!point.link && isDragonReview && <ReviewLink host={host} />}
        {!point.link &&
          !isDragonReview &&
          point.source &&
          !answerText(point.detail) &&
          !point.facts?.map(answerText).find(Boolean) && (
            <ReviewOpenItemsConnectLink variant="rail" />
          )}
      </div>
    );
  return (
    <div className="my-2 grid min-w-0 gap-3 rounded-lg bg-white p-3 text-sm text-triage-ink dark:bg-triage-ink dark:text-triage-paper">
      <div className="flex flex-wrap items-center gap-2">
        <span
          className={cn(
            pill,
            "w-fit",
            point.done ? green : boundary === "Ready for your OK" ? tint.amber : tint.blue,
          )}
        >
          {boundary}
        </span>
        {sourceHeader && <span className="text-xs opacity-80">Source: {sourceHeader}</span>}
      </div>
      <dl className="grid min-w-0 gap-3">
        {fields.map(({ label, value, icon: Icon, color, accent }) => (
          <div
            key={label}
            className={cn("grid min-w-0 gap-1 rounded-r-md border-l-4 px-3 py-2", accent)}
          >
            <dt className={cn("flex items-center gap-2 font-bold", color)}>
              <Icon aria-hidden className="size-4 shrink-0" />
              {label}
            </dt>
            <dd className="whitespace-pre-wrap leading-relaxed">{value}</dd>
          </div>
        ))}
      </dl>
      {isDragonReview && <ReviewLink host={host} />}
      {(isDragonReview || boundary === "Ready for your OK") && (
        <p className="text-xs">
          Goes to {point.shaped.routeTo}. Nothing moves money or emails a client on its own.
        </p>
      )}
    </div>
  );
}

const dueLabel = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

export function OrlaTriageCard({
  board,
  host,
  live = false,
  compact = false,
  limit,
  viewId,
  searchBar,
}: BoardProps) {
  const navigate = useNavigate();
  const now = Date.parse(useNowMinute() + ":00Z");
  const storageKey =
    "t3code:orla-triage:v2:" +
    JSON.stringify([host.environmentId, live ? "live" : host.project?.id, board.id]);
  const recordCheck = useTriageUndo();
  const [state, save] = useLocalStorage(storageKey, empty, State);
  const [jump, setJump] = useLocalStorage(
    "t3code:orla-triage:jump-to-chat:v1",
    false,
    Schema.Boolean,
  );
  const [draft, setDraft] = useState<Draft | null>(null);
  const [replyBox, setReplyBox] = useState<ReplyBox | null>(null);
  const [changing, setChanging] = useState(false);
  const [hold, setHold] = useState<{ key: string; who: "Client" | "Vendor"; date: string } | null>(
    null,
  );
  const [bulk, setBulk] = useState<{ box: string; keys: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const viewKey = JSON.stringify([storageKey, viewId, compact, limit]);
  const scroll = useTriageScroll(live ? viewKey : undefined);
  const [details, setDetails] = useTriageValue<string | null>(viewKey + ":details", null);
  const [cards, setCards] = useTriageValue<Record<string, boolean>>(viewKey + ":cards", {});
  const [openLanes, setOpenLanes] = useTriageValue<Record<string, boolean>>(viewKey + ":lanes", {});
  const [digestOpen, setDigestOpen] = useTriageValue<boolean>(viewKey + ":digest", false);
  const [heldOpen, setHeldOpen] = useTriageValue<boolean>(viewKey + ":held", false);
  const [sentLog, setSentLog] = useTriageValue<Record<string, SentTriageAction>>(
    viewKey + ":sent",
    {},
  );
  const [more, setMore] = useTriageValue<readonly string[]>(viewKey + ":more", []);
  const { boxes, threads, savedChat } = prepareBoard(board, host, state, now);
  const [filter, updateFilter] = useTriageValue(viewKey + ":search", initialFilter);
  const [pinned, pin] = useTriageValue<{ id: string; index: number } | null>(
    viewKey + ":reading",
    null,
  );
  const searching =
    live &&
    !limit &&
    (filter.status !== "All" ||
      filter.query.trim() !== "" ||
      !!filter.company ||
      filter.recent ||
      filter.due);
  const results = searching ? filterPoints(boxes, filter, pinned) : [];
  const clients = [...new Set(boxes.map((box) => box.clientLabel ?? box.title))].sort((a, b) =>
    a.localeCompare(b),
  );
  const toolbar =
    live && !limit ? (
      <TriageSearch
        filter={filter}
        clients={viewId ? [] : clients}
        update={(value) => {
          pin(null);
          updateFilter(value);
        }}
      />
    ) : null;
  const done = boxes.flatMap((b) => b.settled);
  const total = boxes.reduce((n, b) => n + b.open.length + b.waiting.length + b.settled.length, 0);
  const waiting = boxes.reduce((n, b) => n + b.waiting.length, 0);
  const doneTodayAll = boxes.flatMap((box) =>
    box.settled
      .filter((p) => {
        const at = p.done ? Date.parse(p.settledAt ?? "") : state.marks[p.id]?.at;
        return at && Number.isFinite(at) && triageDay(at) === triageDay(now);
      })
      .map((point) => ({ box, point })),
  );
  // Count only verified completed work in the evening digest, never answered decisions, review receipts, or dismissals.
  const digestItems = doneTodayAll.filter(
    ({ point }) =>
      !point.id.startsWith("review:") &&
      (point.outcome === "proved_done" || (point.done && !point.outcome)),
  );
  const digestClients = new Map<
    string,
    { name: string; items: { box: RankedBox; point: RankedPoint }[] }
  >();
  for (const entry of digestItems) {
    const label = cleanClientName(
      entry.point.clientName || entry.box.clientLabel || entry.box.title,
    );
    const group = digestClients.get(label) ?? { name: label, items: [] };
    group.items.push(entry);
    digestClients.set(label, group);
  }
  const digestGroups = [...digestClients.values()].sort(
    (a, b) => b.items.length - a.items.length || a.name.localeCompare(b.name),
  );
  const settledToday = doneTodayAll.length;
  function togglePoint(point: RankedPoint, at: number) {
    const show = details !== point.id;
    setDetails(show ? point.id : null);
    pin(
      (filter.recent || filter.due) && show
        ? { id: point.id, index: results.findIndex((r) => r.point.id === point.id) }
        : null,
    );
    if (show && live) {
      save((prev) => ({ ...prev, touches: { ...prev.touches, [point.id]: at } }));
    }
  }
  function open(ref: ScopedThreadRef, item?: Point) {
    if (item && live) setDetails(item.id);
    void navigate({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(ref) });
  }
  async function dispatchAgentNote(
    point: RankedPoint,
    kind: "answer" | "ask" | "undo",
    text: string,
    routeTo: string,
    overrideRef?: ScopedThreadRef | null,
  ): Promise<{ delivered: boolean; threadRef: ScopedThreadRef | null }> {
    const linked = overrideRef
      ? threads.get(scopedThreadKey(overrideRef))
      : point.link
        ? (threads.get(scopedThreadKey(point.link)) ?? point.thread)
        : undefined;
    const orlaThread =
      threads.get(
        scopedThreadKey(scopeThreadRef(host.environmentId, ThreadId.make(ORLA_THREAD_ID))),
      ) ??
      host.threads?.find((t) => t.id === ORLA_THREAD_ID && t.environmentId === host.environmentId);
    const target =
      linked && canWrite(host, linked.environmentId)
        ? linked
        : orlaThread && canWrite(host, orlaThread.environmentId)
          ? orlaThread
          : undefined;
    if (!target) return { delivered: false, threadRef: null };
    const ref = scopeThreadRef(target.environmentId, target.id);
    const body =
      kind === "undo"
        ? `Undo from Christine (for ${routeTo}): disregard the previous triage update for ${point.shaped.clientName} ("${point.text}"). The item has been restored in Connect.`
        : kind === "ask"
          ? `Triage question from Christine (for ${routeTo}) about ${point.shaped.clientName} ("${point.text}"): ${text}\nKeep this item on her Needs you list and reply in Connect with "Triage reply (${routeTo} at <time>): ..." or in this chat.`
          : `Triage answer from Christine (for ${routeTo}) on ${point.shaped.clientName} ("${point.text}"): ${text}\nSaved in Connect. Act on this and update Connect with proof when done. Never move money or email a client without her explicit approval.`;
    try {
      const result = await host.startTurn({
        environmentId: target.environmentId,
        input: {
          threadId: target.id,
          message: {
            messageId: newMessageId(),
            role: "user",
            text: body,
            attachments: [],
          },
          runtimeMode: target.runtimeMode,
          interactionMode: target.interactionMode,
          dispatchMode: target.runtime?.activeRunId ? "queue" : "auto",
        },
      });
      return {
        delivered: result._tag === "Success",
        threadRef: result._tag === "Success" ? ref : null,
      };
    } catch {
      return { delivered: false, threadRef: null };
    }
  }

  async function changeConnect(
    change: TriageChange,
    targetPoint?: RankedPoint,
    at = now,
  ): Promise<boolean> {
    if (!host.changeTriage) return false;
    setChanging(true);
    let token: string | null;
    try {
      token = await host.changeTriage(change);
    } catch {
      token = null;
    }
    if (!token) {
      setChanging(false);
      toastManager.add({
        type: "error",
        title: "Couldn’t confirm the change. Refresh and check Connect.",
      });
      return false;
    }
    let delivery: { delivered: boolean; threadRef: ScopedThreadRef | null } = {
      delivered: false,
      threadRef: null,
    };
    const routeTo =
      change.action === "answer" || change.action === "ask"
        ? change.routeTo || targetPoint?.shaped.routeTo || "Orla"
        : "Orla";
    const summaryText =
      change.action === "answer"
        ? change.note?.trim()
          ? `${change.reply}: ${change.note.trim()}`
          : change.reply
        : change.action === "ask"
          ? change.note.trim()
          : "";
    if (targetPoint && (change.action === "answer" || change.action === "ask")) {
      delivery = await dispatchAgentNote(targetPoint, change.action, summaryText, routeTo);
      setSentLog((prev) => ({
        ...prev,
        [targetPoint.id]: {
          kind: change.action,
          text: summaryText,
          routeTo,
          clientName: targetPoint.shaped.clientName,
          title: targetPoint.text,
          at,
          delivered: delivery.delivered,
          threadRef: delivery.threadRef,
        },
      }));
    }
    setChanging(false);
    if (change.action !== "undo") {
      setHold(null);
      setBulk(null);
      setReplyBox(null);
      const clock = formatShortClockCentral(at);
      const snoozeReturn = change.action === "defer" ? formatSnoozeReturnLabel(change.until) : "";
      const label =
        change.action === "settle"
          ? "Closed in Connect"
          : change.action === "answer"
            ? delivery.delivered
              ? `Sent to ${routeTo} at ${clock}`
              : `Queued for ${routeTo} at ${clock}`
            : change.action === "defer"
              ? `Snoozed · Back on your list ${snoozeReturn}`
              : change.action === "unsnooze"
                ? "Returned to Needs you"
                : change.action === "ask"
                  ? delivery.delivered
                    ? `Asked ${routeTo} at ${clock} · waiting for a reply`
                    : `Question queued for ${routeTo} at ${clock}`
                  : "Waiting updated in Connect";
      const undoPoint = targetPoint;
      const undoThreadRef = delivery.threadRef;
      const undoRoute = routeTo;
      recordCheck(label, () => {
        void (async () => {
          const restored = await changeConnect({ action: "undo", token });
          if (!restored) return;
          if (undoPoint && (change.action === "answer" || change.action === "ask")) {
            setSentLog((prev) => {
              const next = { ...prev };
              delete next[undoPoint.id];
              return next;
            });
            if (undoThreadRef) {
              void dispatchAgentNote(undoPoint, "undo", summaryText, undoRoute, undoThreadRef);
            }
          }
        })();
        return true;
      });
    }
    return true;
  }
  function mark(
    points: readonly RankedPoint[],
    value: "waiting" | "settled" | "open",
    at: number,
    card?: string,
  ) {
    if (live) {
      const keys = points.flatMap((p) => (p.actionKey ? [p.actionKey] : []));
      if (keys.length && keys.length === points.length)
        void changeConnect({ action: value === "settled" ? "settle" : "return", keys });
      return;
    }
    type Mark = (typeof state.marks)[string];
    const changes: { id: string; before: Mark | undefined; after: Mark }[] = [];

    save((previous) => {
      const touches = { ...previous.touches };
      const marks = { ...previous.marks };
      const bumps = { ...previous.bumps };
      for (const p of points) {
        if (p.done) continue;
        touches[p.id] = at;
        if (value === "open") {
          delete marks[p.id];
          delete bumps[p.id];
        } else {
          if (value === "settled" && p.rank.settled) continue;
          const after = { state: value, at, revision: pointRevision(p) };
          changes.push({ id: p.id, before: marks[p.id], after });
          marks[p.id] = after;
        }
      }
      return { ...previous, marks, bumps, touches };
    });
    if (!changes.length) return;
    recordCheck(
      value === "waiting" ? "Moved to Waiting" : card ? "Card checked off" : "Item checked off",
      () => {
        let restored = false;
        save((previous) => {
          const marks = { ...previous.marks };
          for (const { id, before, after } of changes) {
            const current = marks[id];
            if (
              current?.state !== after.state ||
              current.at !== after.at ||
              current.revision !== after.revision
            )
              continue;
            if (before) marks[id] = before;
            else delete marks[id];
            restored = true;
          }
          return { ...previous, marks };
        });
        return restored;
      },
    );
  }
  function toggleTray(id: string) {
    save((prev) => ({
      ...prev,
      expanded: prev.expanded.includes(id)
        ? prev.expanded.filter((k) => k !== id)
        : [...prev.expanded, id],
    }));
  }
  function begin(box: RankedBox, point?: Point, reply: ScopedThreadRef | null = null) {
    const project = box.project ?? host.project;
    const key = point?.id ?? box.id;
    const match = matchTriageSection(project?.sections ?? [], triageTarget(box, point));
    setDraft({
      key,
      sectionId: box.sectionId ?? match?.id ?? "",
      reply,
      note: draft?.key === key ? draft.note : "",
      threadId: newThreadId(),
      messageId: newMessageId(),
    });
  }

  function waitingControl(point: RankedPoint, name: string) {
    if (point.done || point.rank.settled || (live && !point.actionKey)) return null;
    if (live && point.actionKey && hold?.key === point.actionKey) {
      const { who, date, key } = hold;
      return (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <label>
            Waiting on{" "}
            <select
              value={who}
              onChange={(e) =>
                setHold({ ...hold, who: e.target.value === "Vendor" ? "Vendor" : "Client" })
              }
            >
              <option>Client</option>
              <option>Vendor</option>
            </select>
          </label>
          <label>
            Remind me{" "}
            <input
              type="date"
              value={date}
              min={triageDay(now)}
              onChange={(e) => setHold({ ...hold, date: e.target.value })}
            />
          </label>
          <Button
            disabled={changing || !date || date < triageDay(now) || !host.changeTriage}
            onClick={() => void changeConnect({ action: "wait", keys: [key], who, date })}
          >
            Save waiting
          </Button>
          <Button variant="ghost" onClick={() => setHold(null)}>
            Cancel
          </Button>
        </div>
      );
    }
    return (
      <Button
        variant="ghost-muted"
        size="xs"
        title={point.rank.waiting ? "Return to action" : "Waiting on client or other"}
        aria-label={(point.rank.waiting ? "Return to action · " : "Waiting · ") + name}
        aria-pressed={point.rank.waiting}
        disabled={live && (changing || !host.changeTriage)}
        onClick={() =>
          live && point.actionKey && !point.rank.waiting
            ? setHold({ key: point.actionKey, who: "Client", date: "" })
            : mark([point], point.rank.waiting ? "open" : "waiting", Date.now())
        }
      >
        <Clock3Icon aria-hidden />
        <span className="hidden pointer-coarse:inline max-sm:inline">
          {point.rank.waiting ? "Return" : "Waiting"}
        </span>
      </Button>
    );
  }
  function controls(box: RankedBox, point?: RankedPoint) {
    const name = point ? (point.label ?? point.text) : box.title;
    const project = box.project ?? host.project;
    const ref = point?.link ?? (!point ? savedChat(box) : undefined);
    const thread = ref ? (threads.get(scopedThreadKey(ref)) ?? point?.thread) : undefined;
    const status = point
      ? point.rank.followUp
        ? "Follow up today"
        : triageProgress(point)
      : thread
        ? triageProgress({ id: box.id, text: box.title, thread })
        : "";
    return (
      <div className="flex min-w-0 flex-wrap items-center gap-0.5">
        {ref ? (
          <Button
            size="xs-pill"
            variant="secondary"
            title={thread?.title ?? name}
            onClick={() => open(ref, point)}
          >
            {status && status + " · "}Open in chat ↗
          </Button>
        ) : point ? (
          <span className={cn(pill, "text-muted-foreground")}>{status}</span>
        ) : null}
        {ref && thread && (
          <Button
            size="xs"
            variant="ghost"
            aria-label={"Message agent about " + name}
            disabled={busy || !canWrite(host, ref.environmentId)}
            onClick={() => begin(box, point, ref)}
          >
            <SendIcon aria-hidden /> Message <span className="hidden @sm/triage:inline">agent</span>
          </Button>
        )}
        {point && waitingControl(point, name)}
        {live && point?.rank.waiting && point.actionKey && hold?.key !== point.actionKey && (
          <Button
            size="xs"
            variant="outline"
            disabled={changing || !host.changeTriage}
            onClick={() =>
              setHold({
                key: point.actionKey!,
                who: point.waitingOn === "Vendor" ? "Vendor" : "Client",
                date: point.remind ?? "",
              })
            }
          >
            Set reminder
          </Button>
        )}
        <Button
          size="xs"
          variant="ghost-muted"
          aria-label={"Start chat for " + name}
          title="Start chat"
          disabled={busy || !project || !canWrite(host, project.environmentId)}
          onClick={() => begin(box, point)}
        >
          <MessageSquarePlusIcon aria-hidden />
          {point ? (
            <span className="hidden pointer-coarse:inline max-sm:inline">Start chat</span>
          ) : (
            "Start chat"
          )}
        </Button>
      </div>
    );
  }

  function editor(box: RankedBox, point?: RankedPoint, question?: ScopedThreadRef) {
    const key = point?.id ?? box.id;
    const current = draft?.key === key && (!question || draft.reply) ? draft : undefined;
    if (!current && !question) return null;
    const project = box.project ?? host.project;
    const sections = project?.sections ?? [];
    const selected = sections.find((s) => s.id === current?.sectionId);
    const context = point ? [point] : box.open.length ? box.open : box.waiting;
    const ref = point?.link ?? (!point ? savedChat(box) : undefined);
    const existing = ref ? (threads.get(scopedThreadKey(ref)) ?? point?.thread) : undefined;
    const existingRef = existing ? scopeThreadRef(existing.environmentId, existing.id) : undefined;
    const reply = current ? current.reply : question;
    const changed =
      reply && (!existingRef || scopedThreadKey(existingRef) !== scopedThreadKey(reply));
    const duplicate = existing && classifyOrlaRailThread(existing).isOpen;
    const disabled =
      busy ||
      !current ||
      (reply
        ? changed || !current.note.trim() || !canWrite(host, reply.environmentId)
        : !project || !canWrite(host, project.environmentId) || (!!current.sectionId && !selected));
    async function submit() {
      if (disabled || !current) return;
      setBusy(true);
      const sentAt = Date.now();
      let ok = false;
      try {
        if (reply && existing) {
          const result = await host.startTurn({
            environmentId: reply.environmentId,
            input: {
              threadId: reply.threadId,
              message: {
                messageId: current.messageId,
                role: "user",
                text: current.note.trim(),
                attachments: [],
              },
              runtimeMode: existing.runtimeMode,
              interactionMode: existing.interactionMode,
              dispatchMode: existing.runtime?.activeRunId ? "queue" : "auto",
            },
          });
          ok = result._tag === "Success";
        } else if (!reply && project) {
          ok = await launch(
            host,
            project,
            current,
            point?.label ?? point?.text ?? box.title,
            triagePrompt(box, context, current.note),
          );
        }
      } catch {
        ok = false;
      }
      setBusy(false);
      if (!ok) {
        toastManager.add({
          type: "error",
          title: reply
            ? "Couldn’t confirm delivery. Your message is still here."
            : "Couldn’t start chat. Your note is still here.",
        });
        return;
      }
      const link = reply ?? scopeThreadRef(project!.environmentId, current.threadId);
      const sectionName = selected?.name ?? "Unsorted";
      save((previous) => {
        const bumps = { ...previous.bumps };
        if (reply) for (const item of context) bumps[item.id] = sentAt;
        return {
          ...previous,
          bumps,
          touches: { ...previous.touches, [key]: sentAt },
          chats:
            reply || point?.chatOnly || (point?.link && current.sectionId !== box.sectionId)
              ? previous.chats
              : {
                  ...previous.chats,
                  [key]: {
                    ...link,
                    sectionName,
                    started: sentAt,
                    projectId: project!.id,
                    sectionId: current.sectionId,
                  },
                },
        };
      });
      setDraft(null);
      if (!reply && jump) open(link, point);
      else
        toastManager.add({
          type: "success",
          title: question ? "Question sent" : reply ? "Message sent" : "Started in " + sectionName,
        });
    }

    return (
      <div
        key={key}
        className="my-2 grid min-w-0 gap-2 rounded-lg border border-primary/30 bg-background p-2.5"
        onKeyDown={(event) => {
          if (event.key === "Escape" && !event.nativeEvent.isComposing) {
            event.stopPropagation();
            if (!busy) setDraft(null);
          }
        }}
      >
        {question && reply ? (
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <Button size="sm" variant="outline" onClick={() => open(question, point)}>
              Open chat <ArrowUpRightIcon aria-hidden />
            </Button>
            <span className="text-xs text-muted-foreground">{existing?.title}</span>
          </div>
        ) : (
          <strong className="text-xs">
            {reply ? "Message agent · " + (existing?.title ?? "Chat unavailable") : box.title}
          </strong>
        )}
        {!reply && current && (
          <>
            <div className="max-h-36 overflow-auto text-sm">
              {context.map((item) => (
                <div key={item.id}>
                  {item.label && <strong>{item.label} · </strong>}
                  {item.text}
                  {item.prompt && (
                    <div className="whitespace-pre-wrap text-muted-foreground">{item.prompt}</div>
                  )}
                </div>
              ))}
            </div>
            {duplicate && existingRef && (
              <div className="grid justify-items-start gap-1 rounded-md bg-warning/10 p-2 text-xs">
                <span>Already open · {existing.title}</span>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy || !canWrite(host, existingRef.environmentId)}
                  onClick={() => begin(box, point, existingRef)}
                >
                  Message existing chat
                </Button>
              </div>
            )}
            <label className="grid gap-1 text-xs font-medium">
              Client section
              <select
                className="min-w-0 rounded-md border border-input bg-card p-2 text-sm"
                value={current.sectionId}
                disabled={busy}
                onChange={(e) => setDraft({ ...current, sectionId: e.target.value })}
              >
                {current.sectionId && !selected && (
                  <option disabled value={current.sectionId}>
                    Choose another section
                  </option>
                )}
                <option value="">Unsorted</option>
                {sections.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
          </>
        )}
        {changed && <p role="alert">This chat changed. Check the link before sending.</p>}
        <Textarea
          key={reply ? "reply" : "launch"}
          autoFocus={!question}
          size="sm"
          aria-label={
            question && reply ? "Ask a question" : reply ? "Message agent" : "Optional note"
          }
          disabled={
            busy || Boolean(question && (changed || !canWrite(host, question.environmentId)))
          }
          value={current?.note ?? ""}
          placeholder={
            question && reply
              ? "Ask a question in this chat…"
              : reply
                ? "Ask for an update or give direction…"
                : "Optional note · Enter to launch, Shift+Enter for a new line"
          }
          onChange={(event) =>
            setDraft({
              ...(current ?? {
                key,
                sectionId: box.sectionId ?? "",
                reply: question ?? null,
                threadId: question!.threadId,
                messageId: newMessageId(),
              }),
              note: event.target.value,
            })
          }
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              event.stopPropagation();
              void submit();
            }
          }}
        />
        <div className="flex flex-wrap items-center gap-2">
          {!reply && (
            <label className="mr-auto flex cursor-pointer items-center gap-2 text-xs font-medium">
              <input
                type="checkbox"
                className="size-4 accent-primary"
                checked={jump}
                disabled={busy}
                onChange={(e) => setJump(e.target.checked)}
              />
              Jump to chat when started
            </label>
          )}
          <div className="ml-auto flex flex-wrap items-center gap-1">
            {current && (
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => setDraft(null)}>
                Cancel
              </Button>
            )}
            <Button size="sm" disabled={Boolean(disabled)} onClick={() => void submit()}>
              {busy && <Spinner />}
              {reply
                ? question
                  ? "Send question"
                  : "Send message"
                : duplicate
                  ? "Start a new chat"
                  : "Launch chat"}
            </Button>
          </div>
        </div>
      </div>
    );
  }

  function submitReplyBox() {
    if (!replyBox || changing || !host.changeTriage) return;
    const note = replyBox.note.trim();
    const dateLabel = replyBox.date ? formatDueDay(replyBox.date).replace(/^Due /, "") : "";
    if (replyBox.mode === "no") {
      void changeConnect(
        {
          action: "answer",
          keys: [replyBox.key],
          reply: "No",
          ...(note ? { note } : {}),
          routeTo: replyBox.routeTo,
        },
        replyBox.point,
      );
      return;
    }
    if (replyBox.mode === "yes_date") {
      if (!dateLabel && !note) return;
      const reply = dateLabel ? `Yes, payment date ${dateLabel}` : "Yes";
      void changeConnect(
        {
          action: "answer",
          keys: [replyBox.key],
          reply,
          ...(note ? { note } : {}),
          routeTo: replyBox.routeTo,
        },
        replyBox.point,
      );
      return;
    }
    if (replyBox.mode === "yes_detail") {
      if (!note) return;
      void changeConnect(
        {
          action: "answer",
          keys: [replyBox.key],
          reply: "Yes",
          note,
          routeTo: replyBox.routeTo,
        },
        replyBox.point,
      );
      return;
    }
    if (replyBox.mode === "answer_date") {
      if (!dateLabel && !note) return;
      const reply = dateLabel ? `Payment date ${dateLabel}` : note;
      void changeConnect(
        {
          action: "answer",
          keys: [replyBox.key],
          reply,
          ...(dateLabel && note ? { note } : {}),
          routeTo: replyBox.routeTo,
        },
        replyBox.point,
      );
      return;
    }
    if (!note) return;
    if (replyBox.mode === "answer") {
      void changeConnect(
        {
          action: "answer",
          keys: [replyBox.key],
          reply: note,
          routeTo: replyBox.routeTo,
        },
        replyBox.point,
      );
    } else {
      void changeConnect(
        {
          action: "ask",
          keys: [replyBox.key],
          note,
          routeTo: replyBox.routeTo,
        },
        replyBox.point,
      );
    }
  }

  function row(box: RankedBox, point: RankedPoint, lane = "") {
    const expanded = details === point.id;
    const finished = point.bucket === "Done";
    const fields = expanded ? reviewFields(point) : [];
    const askOnly = expanded && !fields.length && point.link && draft?.key !== point.id;
    const name = [point.label, point.text].filter(Boolean).join(" · ");
    const decisionCard =
      live &&
      (lane === "Needs you" || lane === "Do first") &&
      !finished &&
      !point.rank.settled &&
      !point.snoozed &&
      !point.id.startsWith("dragon:");
    const { shaped } = point;
    const writeKey = point.answerKey || point.actionKey;
    const deferKey = point.actionKey;
    const canAnswer = Boolean(writeKey && host.changeTriage);
    const canDefer = Boolean(deferKey && host.changeTriage && shaped.canSnooze);
    const activeReply = replyBox?.id === point.id ? replyBox : null;
    const localAction = sentLog[point.id];
    const askedOwner = point.askedOwner || (localAction?.kind === "ask" ? localAction.routeTo : "");
    const askedTime =
      point.askedAt || (localAction?.kind === "ask" ? formatShortClockCentral(localAction.at) : "");
    const askedText = point.askedSummary || (localAction?.kind === "ask" ? localAction.text : "");
    const shownReply = point.replyText || "";

    if (decisionCard) {
      const factParts = [
        { slot: "client", value: shaped.clientName },
        { slot: "amount", value: shaped.amount },
        { slot: "due", value: shaped.dueText },
        { slot: "waiting", value: shaped.waitingFor },
      ].filter((part) => Boolean(part.value));
      const { consequences } = shaped;
      const dueTint =
        shaped.dueUrgency === "red"
          ? tint.red
          : shaped.dueUrgency === "amber"
            ? tint.amber
            : tint.neutral;
      const replyCanSubmit =
        activeReply &&
        (activeReply.mode === "no"
          ? true
          : activeReply.mode === "yes_date" || activeReply.mode === "answer_date"
            ? Boolean(activeReply.date || activeReply.note.trim())
            : Boolean(activeReply.note.trim()));
      return (
        <div
          key={point.id}
          data-triage-item={point.id}
          data-decision-kind={shaped.kind}
          data-urgent={shaped.urgent ? "true" : undefined}
          className="min-w-0 border-t border-border/60 py-2.5"
        >
          <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => togglePoint(point, Date.now())}
              className="min-w-0 flex-1 basis-56 cursor-pointer text-left font-semibold leading-snug text-foreground hover:underline"
            >
              {point.text}
            </button>
            <div className="flex shrink-0 items-center gap-1.5">
              {shaped.urgent && <span className={cn(pill, tint.red)}>Urgent</span>}
              <span className={cn(pill, kindTint[shaped.kind])}>{shaped.kindLabel}</span>
              <span className="text-xs font-medium tabular-nums text-muted-foreground">
                {shaped.minutes} min
              </span>
            </div>
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground">
            {factParts.map((part, idx) => (
              <span key={part.slot} className="inline-flex items-center gap-1.5">
                {idx > 0 && <span aria-hidden>·</span>}
                <span
                  className={cn(
                    part.slot === "amount" && "font-semibold tabular-nums text-foreground",
                    part.slot === "due" && cn(pill, dueTint, "px-1.5 py-0 font-semibold"),
                  )}
                >
                  {part.value}
                </span>
              </span>
            ))}
            {shaped.change && (
              <span className={cn(pill, "bg-orla/15 text-orla-ink")}>{shaped.change}</span>
            )}
          </div>
          <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
            {consequences.yesEffect ? (
              <>
                <strong className="text-foreground">Yes:</strong> {consequences.yesEffect}
                {consequences.noEffect && (
                  <>
                    {" "}
                    <strong className="text-foreground">No:</strong> {consequences.noEffect}
                  </>
                )}
              </>
            ) : (
              consequences.defaultNote
            )}
            {consequences.snoozeNote && <> {consequences.snoozeNote}</>}
          </p>
          {askedText && (
            <div className="mt-1.5 rounded-md border border-primary/25 bg-primary/5 px-2.5 py-1.5 text-xs">
              <div className="font-medium text-foreground">
                You asked {askedOwner || shaped.routeTo}
                {askedTime ? ` at ${askedTime}` : ""}, waiting for a reply:{" "}
                <span className="font-normal text-muted-foreground">{askedText}</span>
              </div>
              {shownReply && (
                <div className="mt-1 font-medium text-success">
                  {askedOwner || shaped.routeTo} replied:{" "}
                  <span className="font-normal text-foreground">{shownReply}</span>
                </div>
              )}
            </div>
          )}
          <div className="mt-2 flex min-w-0 flex-wrap items-center gap-1.5">
            {consequences.mode === "yes_no" && (
              <>
                <Button
                  size="xs"
                  variant="default"
                  disabled={changing || !canAnswer}
                  onClick={() =>
                    writeKey &&
                    void changeConnect(
                      {
                        action: "answer",
                        keys: [writeKey],
                        reply: "Yes",
                        routeTo: shaped.routeTo,
                      },
                      point,
                    )
                  }
                >
                  Yes
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={changing || !canAnswer}
                  onClick={() =>
                    writeKey &&
                    setReplyBox({
                      id: point.id,
                      key: writeKey,
                      point,
                      mode: "no",
                      routeTo: shaped.routeTo,
                      note: activeReply?.id === point.id ? activeReply.note : "",
                      date: "",
                    })
                  }
                >
                  No
                </Button>
              </>
            )}
            {consequences.mode === "self_task" && (
              <Button
                size="xs"
                variant="default"
                disabled={changing || !canAnswer}
                onClick={() =>
                  writeKey &&
                  void changeConnect(
                    {
                      action: "answer",
                      keys: [writeKey],
                      reply: "Done, I did it",
                      routeTo: shaped.routeTo,
                    },
                    point,
                  )
                }
              >
                Done, I did it
              </Button>
            )}
            {consequences.mode === "yes_no_date" && (
              <>
                <Button
                  size="xs"
                  variant="default"
                  disabled={changing || !canAnswer}
                  onClick={() =>
                    writeKey &&
                    setReplyBox({
                      id: point.id,
                      key: writeKey,
                      point,
                      mode: "yes_date",
                      routeTo: shaped.routeTo,
                      note: activeReply?.id === point.id ? activeReply.note : "",
                      date: activeReply?.id === point.id ? activeReply.date : "",
                    })
                  }
                >
                  Yes + payment date
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={changing || !canAnswer}
                  onClick={() =>
                    writeKey &&
                    setReplyBox({
                      id: point.id,
                      key: writeKey,
                      point,
                      mode: "no",
                      routeTo: shaped.routeTo,
                      note: activeReply?.id === point.id ? activeReply.note : "",
                      date: "",
                    })
                  }
                >
                  No
                </Button>
              </>
            )}
            {consequences.mode === "yes_no_detail" && (
              <>
                <Button
                  size="xs"
                  variant="default"
                  disabled={changing || !canAnswer}
                  onClick={() =>
                    writeKey &&
                    setReplyBox({
                      id: point.id,
                      key: writeKey,
                      point,
                      mode: "yes_detail",
                      routeTo: shaped.routeTo,
                      note: activeReply?.id === point.id ? activeReply.note : "",
                      date: "",
                    })
                  }
                >
                  Yes + details
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={changing || !canAnswer}
                  onClick={() =>
                    writeKey &&
                    setReplyBox({
                      id: point.id,
                      key: writeKey,
                      point,
                      mode: "no",
                      routeTo: shaped.routeTo,
                      note: activeReply?.id === point.id ? activeReply.note : "",
                      date: "",
                    })
                  }
                >
                  No
                </Button>
              </>
            )}
            {consequences.mode === "choice" &&
              consequences.choices.map((choice) => (
                <Button
                  key={choice}
                  size="xs"
                  variant="default"
                  disabled={changing || !canAnswer}
                  onClick={() =>
                    writeKey &&
                    void changeConnect(
                      {
                        action: "answer",
                        keys: [writeKey],
                        reply: choice,
                        routeTo: shaped.routeTo,
                      },
                      point,
                    )
                  }
                >
                  {choice}
                </Button>
              ))}
            {(consequences.mode === "reply" || consequences.mode === "reply_date") && (
              <Button
                size="xs"
                variant="default"
                disabled={changing || !canAnswer}
                onClick={() =>
                  writeKey &&
                  setReplyBox({
                    id: point.id,
                    key: writeKey,
                    point,
                    mode: consequences.mode === "reply_date" ? "answer_date" : "answer",
                    routeTo: shaped.routeTo,
                    note: activeReply?.id === point.id ? activeReply.note : "",
                    date: activeReply?.id === point.id ? activeReply.date : "",
                  })
                }
              >
                Answer
              </Button>
            )}
            {canDefer && (
              <Button
                size="xs"
                variant="outline"
                title={`Back on your list ${shaped.snoozeReturnLabel}`}
                disabled={changing}
                onClick={() =>
                  deferKey &&
                  void changeConnect(
                    {
                      action: "defer",
                      keys: [deferKey],
                      until: shaped.snoozeUntilDate,
                    },
                    point,
                  )
                }
              >
                Not now
              </Button>
            )}
            <Button
              size="xs"
              variant="ghost"
              disabled={changing || (!canAnswer && !point.link && !box.project)}
              onClick={() => {
                if (writeKey && host.changeTriage) {
                  setReplyBox({
                    id: point.id,
                    key: writeKey,
                    point,
                    mode: "ask",
                    routeTo: shaped.routeTo,
                    note: activeReply?.id === point.id ? activeReply.note : "",
                    date: "",
                  });
                } else if (point.link) {
                  begin(box, point, point.link);
                } else {
                  begin(box, point);
                }
              }}
            >
              Ask a question
            </Button>
            <Button
              size="xs"
              variant="ghost-muted"
              className="ml-auto"
              aria-expanded={expanded}
              onClick={() => togglePoint(point, Date.now())}
            >
              Background
              <ChevronRightIcon
                className={cn("size-3.5 text-muted-foreground", expanded && "rotate-90")}
                aria-hidden
              />
            </Button>
          </div>
          {activeReply && (
            <div className="mt-2 grid min-w-0 gap-2 rounded-lg border border-primary/30 bg-background p-2.5">
              <label className="text-xs font-medium text-foreground">
                {activeReply.mode === "no"
                  ? `Say No to ${activeReply.routeTo} (optional reason)`
                  : activeReply.mode === "yes_date"
                    ? `Yes + payment date for ${activeReply.routeTo}`
                    : activeReply.mode === "yes_detail"
                      ? `Yes + details for ${activeReply.routeTo}`
                      : activeReply.mode === "answer_date"
                        ? `Payment date or timing for ${activeReply.routeTo}`
                        : activeReply.mode === "answer"
                          ? `Your answer for ${activeReply.routeTo}`
                          : `Question for ${activeReply.routeTo} (item stays on your list)`}
              </label>
              {(activeReply.mode === "yes_date" || activeReply.mode === "answer_date") && (
                <label className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  Payment date
                  <input
                    type="date"
                    aria-label="Payment date"
                    min={triageDay(now)}
                    value={activeReply.date}
                    disabled={changing}
                    className="rounded-md border border-input bg-card px-2 py-1 text-sm text-foreground"
                    onChange={(e) => setReplyBox({ ...activeReply, date: e.target.value })}
                  />
                </label>
              )}
              <Textarea
                autoFocus={activeReply.mode !== "yes_date" && activeReply.mode !== "answer_date"}
                size="sm"
                aria-label={
                  activeReply.mode === "no"
                    ? `Optional reason for saying No to ${activeReply.routeTo}`
                    : activeReply.mode === "ask"
                      ? `Ask a question for ${activeReply.routeTo}`
                      : `Your answer for ${activeReply.routeTo}`
                }
                placeholder={
                  activeReply.mode === "no"
                    ? "Optional short reason (or click Send No right away)…"
                    : activeReply.mode === "yes_date" || activeReply.mode === "answer_date"
                      ? "Optional note (or type timing if no exact date)…"
                      : activeReply.mode === "yes_detail"
                        ? "Add the missing detail…"
                        : activeReply.mode === "answer"
                          ? "Type a short answer…"
                          : "Type a short question…"
                }
                value={activeReply.note}
                disabled={changing}
                onChange={(e) => setReplyBox({ ...activeReply, note: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === "Escape" && !e.nativeEvent.isComposing) {
                    e.stopPropagation();
                    setReplyBox(null);
                  } else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    e.stopPropagation();
                    submitReplyBox();
                  }
                }}
              />
              <div className="flex flex-wrap items-center justify-end gap-1.5">
                <Button
                  size="xs"
                  variant="ghost"
                  disabled={changing}
                  onClick={() => setReplyBox(null)}
                >
                  Cancel
                </Button>
                <Button size="xs" disabled={changing || !replyCanSubmit} onClick={submitReplyBox}>
                  {activeReply.mode === "no"
                    ? "Send No"
                    : activeReply.mode === "ask"
                      ? "Send question"
                      : "Send answer"}
                </Button>
              </div>
            </div>
          )}
          {expanded && (
            <div className="mt-2 grid min-w-0 gap-2">
              <PointReview point={point} host={host} fields={fields} />
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/60 bg-muted/20 px-2.5 py-1.5 text-xs">
                {point.actionKey && (
                  <label className="flex cursor-pointer items-center gap-2 font-medium text-muted-foreground">
                    <input
                      className="size-4 shrink-0 cursor-pointer accent-success"
                      type="checkbox"
                      aria-label={name}
                      disabled={changing || !host.changeTriage}
                      checked={point.rank.settled}
                      onChange={(e) =>
                        mark([point], e.target.checked ? "settled" : "open", Date.now())
                      }
                    />
                    Not needed
                  </label>
                )}
                {controls(box, point)}
              </div>
              {editor(box, point, askOnly && point.link ? point.link : undefined)}
            </div>
          )}
          {!expanded && editor(box, point)}
        </div>
      );
    }

    return (
      <div
        key={point.id}
        data-triage-item={point.id}
        className="min-w-0 border-t border-border/60 py-1.5"
      >
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-1">
          <div className="flex min-w-0 flex-1 basis-48 items-start gap-2 py-0.5">
            {(!live || point.actionKey || point.done) && (
              <input
                className="mt-0.5 size-4 shrink-0 cursor-pointer accent-success"
                type="checkbox"
                aria-label={name}
                disabled={point.done || (live && (changing || !host.changeTriage))}
                checked={point.rank.settled}
                onChange={(e) => mark([point], e.target.checked ? "settled" : "open", Date.now())}
              />
            )}
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => togglePoint(point, Date.now())}
              className={cn(
                "min-w-0 flex-1 cursor-pointer text-left leading-snug hover:underline",
                point.rank.settled && "text-muted-foreground line-through",
              )}
            >
              {point.label && <strong>{point.label} · </strong>}
              {point.text}
              <ChevronRightIcon
                className={cn(
                  "ml-1 inline size-3.5 text-muted-foreground",
                  expanded && "rotate-90",
                )}
                aria-hidden
              />
            </button>
          </div>
          {finished ? (
            <div className="flex items-center gap-1">
              <Button
                size="xs-pill"
                variant="secondary"
                aria-expanded={expanded}
                onClick={() => togglePoint(point, Date.now())}
              >
                {point.rank.waiting ? "Waiting · Done" : "Done"}{" "}
                <ChevronRightIcon aria-hidden className={cn(expanded && "rotate-90")} />
              </Button>
              {waitingControl(point, point.label ?? point.text)}
            </div>
          ) : (
            controls(box, point)
          )}
        </div>
        {!point.rank.settled && (
          <div className="flex flex-wrap items-center gap-1.5 pl-6 text-xs text-muted-foreground">
            {shaped.amount && (
              <span className="font-semibold tabular-nums text-foreground">{shaped.amount}</span>
            )}
            {point.thread &&
              !point.chatOnly &&
              !systemNote(point.thread.title) &&
              !point.thread.title.includes("?") &&
              point.thread.title.length < 110 && (
                <span className="font-medium text-primary">{point.thread.title}</span>
              )}
            {point.owner === "Client contact" && (
              <strong>
                {point.rank.followUp ? "Follow up · " : "Waiting on "}
                {point.waitingOn || "Client"}
                {point.remind
                  ? " · Follow up " + formatDueDay(point.remind).replace(/^Due /, "")
                  : point.due
                    ? ""
                    : " · No reminder set"}
              </strong>
            )}
            {point.unread && <span className={cn(pill, tint.blue)}>Unread</span>}
            {point.owner && point.owner !== "Client contact" && point.owner !== "Christine" && (
              <span>{point.owner}</span>
            )}
            {shaped.change && (
              <span className={cn(pill, "bg-orla/15 text-orla-ink")}>{shaped.change}</span>
            )}
            {Number.isFinite(point.rank.due) && (
              <span className={cn(pill, tint[point.rank.tone])}>
                {point.due?.length === 10
                  ? formatDueDay(point.due, point.rank.due)
                  : "Due " + dueLabel.format(point.rank.due) + " CT"}
              </span>
            )}
          </div>
        )}
        {expanded && <PointReview point={point} host={host} fields={fields} />}
        {expanded && !finished && !point.link && !point.id.startsWith("dragon:") && (
          <Button
            size="sm"
            disabled={busy || !box.project || !canWrite(host, box.project.environmentId)}
            onClick={() => begin(box, point)}
          >
            Start chat
          </Button>
        )}
        {expanded && (finished || askOnly) ? (
          point.link ? (
            editor(box, point, point.link)
          ) : (
            <div className="text-xs text-muted-foreground">
              {controls(box, point)}
              {editor(box, point)}
            </div>
          )
        ) : (
          !finished && editor(box, point)
        )}
      </div>
    );
  }

  function renderBox(box: RankedBox, lane = "", expanded = true) {
    const panel = JSON.stringify([lane, box.id]);
    const show =
      (cards[panel] ?? expanded) ||
      box.open.some((p) => p.id === details || p.id === draft?.key || p.id === replyBox?.id);
    const entire = boxes.find((b) => b.id === box.id) ?? box;
    const isNeedsLane = live && (lane === "Needs you" || lane === "Do first");
    const compareUrgencyFirst = (a: RankedPoint, b: RankedPoint) =>
      Number(b.shaped.urgent) - Number(a.shaped.urgent) ||
      a.rank.due - b.rank.due ||
      kindOrder(a.shaped.kind) - kindOrder(b.shaped.kind) ||
      comparePriority(a.rank, b.rank);
    const remaining = isNeedsLane ? [...box.open].sort(compareUrgencyFirst) : box.open;
    const { settled, waiting: held } = box;
    const all = [...remaining, ...held, ...settled];
    const keys = [...entire.open, ...entire.waiting]
      .flatMap((p) => (p.actionKey ? [p.actionKey] : []))
      .sort();
    const codes = new Set(
      [...entire.open, ...entire.waiting].filter((p) => p.actionKey).map((p) => p.clientCode),
    );
    const verified = !!box.sectionId && codes.size === 1 && !![...codes][0];
    const allDone = !remaining.length && !held.length;
    const showAll = more.includes(panel) || !live;
    const visible = showAll
      ? remaining
      : remaining.filter(
          (p, index) =>
            index < (compact ? 3 : 5) ||
            p.id === draft?.key ||
            p.id === details ||
            p.id === replyBox?.id,
        );
    const clientDisplay = live ? cleanClientName(box.clientLabel ?? box.title) : box.title;
    const clientMinutes = isNeedsLane ? remaining.reduce((sum, p) => sum + p.shaped.minutes, 0) : 0;
    const visibleKinds = new Set(visible.map((p) => p.shaped.kind));
    const hasMixedDue =
      visible.some((p) => Number.isFinite(p.rank.due)) &&
      visible.some((p) => !Number.isFinite(p.rank.due));
    const showKindHeaders =
      isNeedsLane &&
      visibleKinds.size > 1 &&
      !hasMixedDue &&
      visible.every((p) => !p.shaped.urgent);
    const cardHasUrgent = remaining.some((p) => p.shaped.urgent);
    const cardClass = live
      ? cardHasUrgent
        ? "border-destructive/50 border-l-4 border-l-destructive bg-destructive/[0.03]"
        : allDone
          ? "border-success/40"
          : "border-border/80"
      : remaining.length
        ? cn("border-l-4", border[box.tone])
        : allDone
          ? "border-l-4 border-success/40"
          : "border-l-4 border-muted-foreground/30";
    function tray(id: string, label: string, items: RankedPoint[]) {
      if (!items.length) return null;
      const expanded = state.expanded.includes(id);
      return (
        <div className="border-t border-border/60 pt-1">
          <Button
            variant="ghost-muted"
            size="xs"
            aria-expanded={expanded}
            onClick={() => toggleTray(id)}
          >
            <ChevronRightIcon className={cn(expanded && "rotate-90")} aria-hidden />
            {label + " (" + items.length + ")"}
          </Button>
          {expanded && items.map((p) => row(box, p, lane))}
        </div>
      );
    }
    return (
      <article
        key={box.id}
        aria-label={
          lane === "Agents handling" || lane === "Dragon Review"
            ? box.title + " · " + lane
            : box.title
        }
        className={cn("min-w-0 rounded-xl border bg-card p-3", cardClass)}
      >
        <div className="mb-1 flex min-w-0 flex-wrap items-center gap-1.5">
          <div className="mr-auto flex w-full min-w-0 flex-wrap items-center justify-between gap-2 font-semibold">
            {(!live ||
              (!isNeedsLane &&
                verified &&
                !!keys.length &&
                remaining.some((p) => p.actionKey))) && (
              <label
                className={
                  live
                    ? "order-last flex min-h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border px-2 text-xs font-medium max-sm:hidden"
                    : ""
                }
              >
                <input
                  aria-label={live ? "Close Connect items for " + box.title : box.title}
                  type="checkbox"
                  className="size-4 shrink-0 accent-success"
                  checked={allDone}
                  disabled={live ? changing || !host.changeTriage : all.every((p) => p.done)}
                  onChange={(e) =>
                    live
                      ? setBulk({ box: panel, keys })
                      : mark(all, e.target.checked ? "settled" : "open", Date.now(), box.title)
                  }
                />
                {live && <>All lanes · {keys.length}</>}
              </label>
            )}
            {live ? (
              <button
                type="button"
                className="min-h-9 min-w-0 flex-1 basis-32 cursor-pointer text-left"
                aria-expanded={show}
                onClick={() => {
                  if (show && all.some((p) => p.id === details)) setDetails(null);
                  setCards({ ...cards, [panel]: !show });
                }}
              >
                <ChevronRightIcon
                  aria-hidden
                  className={cn("mr-1 inline size-4", show && "rotate-90")}
                />
                {clientDisplay} · {all.length}
                {clientMinutes > 0 && (
                  <span className="ml-1.5 whitespace-nowrap text-xs font-normal tabular-nums text-muted-foreground">
                    ({clientMinutes} min)
                  </span>
                )}
              </button>
            ) : (
              box.title
            )}
          </div>
          {box.badges.map((badge) => (
            <span key={badge.label} className={cn(pill, tint[badge.tone])}>
              {badge.label}
            </span>
          ))}
          {!!settled.length && (
            <span className={cn(pill, green)}>
              {settled.length}/{all.length} settled
            </span>
          )}
          {!live && controls(box)}
        </div>
        {bulk?.box === panel && (
          <div
            role="group"
            className="flex flex-wrap items-center gap-2 rounded-lg border p-2 text-xs"
          >
            Close {bulk.keys.length} Connect {bulk.keys.length === 1 ? "item" : "items"} for{" "}
            {clientDisplay} across all lanes?{" "}
            {keys.length - (show ? visible.filter((p) => p.actionKey).length : 0)} outside this
            visible list · {entire.waiting.filter((p) => p.actionKey).length} waiting. This gives no
            approval.
            {JSON.stringify(keys) === JSON.stringify(bulk.keys) ? (
              <Button
                size="xs"
                disabled={changing || !host.changeTriage}
                onClick={() => void changeConnect({ action: "settle", keys })}
              >
                Confirm close
              </Button>
            ) : (
              <span>The list changed. Check again.</span>
            )}
            <Button size="xs" variant="ghost" onClick={() => setBulk(null)}>
              Cancel
            </Button>
          </div>
        )}
        {show && (
          <>
            {!live && editor(box)}
            {box.body && (
              <div className="my-2 whitespace-pre-wrap text-muted-foreground">{box.body}</div>
            )}
            {showKindHeaders
              ? (["approve", "answer", "review"] as const).map((kind) => {
                  const group = visible.filter((p) => p.shaped.kind === kind);
                  if (!group.length) return null;
                  const heading =
                    kind === "approve" ? "Approve" : kind === "answer" ? "Answer" : "Review";
                  return (
                    <div key={kind} className="mt-1">
                      <div className="py-1 text-2xs font-semibold uppercase tracking-wider text-muted-foreground">
                        {heading}
                      </div>
                      {group.map((p) => row(box, p, lane))}
                    </div>
                  );
                })
              : visible.map((p) => row(box, p, lane))}
            {visible.length < remaining.length && (
              <Button size="xs" variant="ghost" onClick={() => setMore([...more, panel])}>
                Show {remaining.length - visible.length} more
              </Button>
            )}
            {tray(box.id + ":waiting", "Waiting", held)}
            {tray(box.id, "Settled", settled)}
          </>
        )}
      </article>
    );
  }

  const shown = boxes;
  const lanes = ["Needs you", "Waiting on client or vendor", "Agents handling", "Dragon Review"];
  function laneOf(p: RankedPoint) {
    if (p.snoozed) return -1;
    if (
      p.chatOnly &&
      !p.needs &&
      !p.unread &&
      (!triageProgress(p) || triageProgress(p) === "Finished · Ready for your check")
    )
      return -1;
    if (p.rank.waiting) return 1;
    if (p.id.startsWith("dragon:")) return 3;
    if (
      p.rank.followUp ||
      (p.owner === "Christine" && !p.assignedElsewhere) ||
      (!p.assignedElsewhere && (p.needs || triageProgress(p).includes("Ready for your check")))
    )
      return 0;
    return 2;
  }
  const filtered = searching ? (
    <>
      <div role="status" className="text-xs font-medium text-muted-foreground">
        {results.length === 0
          ? "No matching items."
          : results.length + (results.length === 1 ? " item" : " items")}
      </div>
      {results.slice(0, filter.count).map(({ box, point }) => (
        <article
          key={point.id}
          aria-label={box.title}
          className="grid min-w-0 gap-1 rounded-xl border bg-card px-3 pt-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <strong>{cleanClientName(box.clientLabel ?? box.title)}</strong>
            {filter.recent && (
              <span className="text-muted-foreground">
                {point.worked ? dueLabel.format(point.worked) + " CT" : "No visit recorded"}
              </span>
            )}
            {point.snoozed && (
              <span className={cn(pill, tint.neutral)}>
                Snoozed · Back {formatSnoozeReturnLabel(point.snoozedUntil)}
              </span>
            )}
            {point.rank.waiting && <span className={cn(pill, tint.neutral)}>Waiting</span>}
          </div>
          {row(box, point, laneOf(point) === 0 ? "Needs you" : "")}
        </article>
      ))}
      {results.length > filter.count && (
        <Button
          variant="outline"
          onClick={() => updateFilter({ ...filter, count: filter.count + 50 })}
        >
          Show more items
        </Button>
      )}
    </>
  ) : null;
  const compareUrgency = (a: RankedPoint, b: RankedPoint) =>
    b.rank.bump - a.rank.bump ||
    Number(b.shaped.urgent) - Number(a.shaped.urgent) ||
    Number(b.priority === "urgent") - Number(a.priority === "urgent") ||
    a.rank.due - b.rank.due ||
    kindOrder(a.shaped.kind) - kindOrder(b.shaped.kind) ||
    comparePriority(a.rank, b.rank);
  const groups = lanes.map((label, i) => {
    const clients = boxes
      .flatMap((box) => {
        const open = [...box.open, ...box.waiting].filter((p) => laneOf(p) === i);
        if (!open.length) return [];
        const sorted = i === 0 ? [...open].sort(compareUrgency) : open;
        return [{ ...box, open: sorted, waiting: [], settled: [], tone: sorted[0]!.rank.tone }];
      })
      .sort((a, b) =>
        i === 0
          ? compareUrgency(a.open[0]!, b.open[0]!)
          : comparePriority(a.open[0]!.rank, b.open[0]!.rank),
      );
    return { label, clients, count: clients.reduce((n, b) => n + b.open.length, 0) };
  });
  const needsGroup = groups[0]!;
  const waitingGroup = groups[1]!;
  const agentsGroup = groups[2]!;
  const bumpedNeedsClients = needsGroup.clients
    .map((box) => ({ ...box, open: box.open.filter((p) => p.rank.bump > 0) }))
    .filter((box) => box.open.length > 0);
  const doFirstBoxes = needsGroup.clients
    .map((box) => ({ ...box, open: box.open.filter((p) => p.rank.bump === 0 && p.shaped.urgent) }))
    .filter((box) => box.open.length > 0);
  const doFirstCount = doFirstBoxes.reduce((sum, box) => sum + box.open.length, 0);
  const regularNeedsClients = needsGroup.clients
    .map((box) => ({ ...box, open: box.open.filter((p) => p.rank.bump === 0 && !p.shaped.urgent) }))
    .filter((box) => box.open.length > 0);
  const snoozedItems = boxes
    .flatMap((box) => box.snoozed.map((point) => ({ box, point })))
    .sort(
      (a, b) => Date.parse(a.point.snoozedUntil ?? "") - Date.parse(b.point.snoozedUntil ?? ""),
    );
  const heldBack = host.heldBack ?? [];
  const sentProgressItems: {
    id: string;
    clientName: string;
    title: string;
    answerText: string;
    owner: string;
    statusText: string;
    done: boolean;
    proof?: string | undefined;
    threadRef?: ScopedThreadRef | null | undefined;
  }[] = [];
  const seenSent = new Set<string>();
  for (const box of boxes) {
    for (const point of [...box.open, ...box.settled]) {
      if (!point.answeredText) continue;
      if (seenSent.has(point.id)) continue;
      seenSent.add(point.id);
      const local = sentLog[point.id];
      const owner = point.answeredOwner || local?.routeTo || point.shaped.routeTo;
      const running = point.thread && classifyOrlaRailThread(point.thread).kind === "running";
      const isDone = point.outcome === "proved_done";
      const doneClock =
        isDone && point.settledAt && Number.isFinite(Date.parse(point.settledAt))
          ? formatShortClockCentral(Date.parse(point.settledAt))
          : "";
      const statusText = isDone
        ? `Done${doneClock ? ` at ${doneClock}` : ""}`
        : running
          ? `${owner} working on it`
          : `Sent to ${owner}${point.answeredAt ? ` · ${point.answeredAt}` : ""}`;
      sentProgressItems.push({
        id: point.id,
        clientName: point.shaped.clientName,
        title: point.text,
        answerText: point.answeredText,
        owner,
        statusText,
        done: isDone,
        proof: isDone ? answerText(point.detail) : undefined,
        threadRef: point.link ?? local?.threadRef,
      });
    }
  }
  for (const [id, entry] of Object.entries(sentLog)) {
    if (entry.kind !== "answer" || seenSent.has(id)) continue;
    seenSent.add(id);
    sentProgressItems.push({
      id,
      clientName: entry.clientName,
      title: entry.title,
      answerText: entry.text,
      owner: entry.routeTo,
      statusText: `${entry.delivered ? "Sent" : "Queued"} to ${entry.routeTo} at ${formatShortClockCentral(entry.at)}`,
      done: false,
      threadRef: entry.threadRef,
    });
  }
  const needsMinutes = needsGroup.clients.reduce(
    (totalMin, box) => totalMin + box.open.reduce((m, p) => m + p.shaped.minutes, 0),
    0,
  );
  function expandAll(show: boolean) {
    if (!show) setDetails(null);
    setOpenLanes(Object.fromEntries([...lanes.slice(1), "Snoozed"].map((label) => [label, show])));
    setCards(
      Object.fromEntries([
        ...doFirstBoxes.map((b) => [JSON.stringify(["Do first", b.id]), show]),
        ...groups.flatMap((g) => g.clients.map((b) => [JSON.stringify([g.label, b.id]), show])),
      ]),
    );
  }
  const activeGroups = groups.filter((g) => g.clients.length);
  const secondaryGroups = activeGroups.filter((g) => g.label !== "Needs you");
  const visibleBumpedNeeds = bumpedNeedsClients.slice(0, limit);
  const visibleDoFirstBoxes = doFirstBoxes.slice(
    0,
    limit ? Math.max(0, limit - visibleBumpedNeeds.length) : undefined,
  );
  const visibleRegularNeeds = regularNeedsClients.slice(
    0,
    limit ? Math.max(0, limit - visibleBumpedNeeds.length - visibleDoFirstBoxes.length) : undefined,
  );
  const liveList = (
    <>
      {!limit && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-card/60 px-3 py-2 text-xs">
          <p className="min-w-0 leading-relaxed" role="status">
            <strong className="text-foreground tabular-nums">{needsGroup.count} need you</strong>
            {needsGroup.count > 0 && (
              <span className="text-muted-foreground"> ({formatApproxMinutes(needsMinutes)})</span>
            )}
            <span className="text-muted-foreground">
              {snoozedItems.length > 0 && (
                <>
                  ,{" "}
                  <button
                    type="button"
                    data-inline-link=""
                    className="cursor-pointer underline-offset-2 hover:underline"
                    onClick={() => setOpenLanes({ ...openLanes, Snoozed: !openLanes.Snoozed })}
                  >
                    {snoozedItems.length} snoozed
                  </button>
                </>
              )}
              ,{" "}
              <button
                type="button"
                data-inline-link=""
                className="cursor-pointer underline-offset-2 hover:underline"
                onClick={() =>
                  setOpenLanes({
                    ...openLanes,
                    "Waiting on client or vendor": !openLanes["Waiting on client or vendor"],
                  })
                }
              >
                {waitingGroup.count} waiting on clients
              </button>
              ,{" "}
              <button
                type="button"
                data-inline-link=""
                className="cursor-pointer underline-offset-2 hover:underline"
                onClick={() =>
                  setOpenLanes({
                    ...openLanes,
                    "Agents handling": !openLanes["Agents handling"],
                  })
                }
              >
                {agentsGroup.count} agents handling
              </button>
              {heldBack.length > 0 && (
                <>
                  ,{" "}
                  <button
                    type="button"
                    data-inline-link=""
                    className="cursor-pointer underline-offset-2 hover:underline"
                    onClick={() => setHeldOpen(!heldOpen)}
                  >
                    {heldBack.length} held for cleanup
                  </button>
                </>
              )}
            </span>
          </p>
          <div className="flex shrink-0 items-center gap-1">
            <Button size="xs" variant="ghost" onClick={() => expandAll(true)}>
              Expand all
            </Button>
            <Button size="xs" variant="ghost" onClick={() => expandAll(false)}>
              Collapse all
            </Button>
          </div>
        </div>
      )}
      {visibleBumpedNeeds.length > 0 && (
        <div className="grid min-w-0 gap-2">
          {visibleBumpedNeeds.map((box) => renderBox(box, "Needs you", true))}
        </div>
      )}
      {visibleDoFirstBoxes.length > 0 && (
        <div data-do-first="" className="grid min-w-0 gap-2">
          <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-xs font-semibold text-destructive">
            <span>Do first · {doFirstCount}</span>
            <span className="font-normal text-muted-foreground">
              Urgent, security, or due within 2 days
            </span>
          </div>
          {visibleDoFirstBoxes.map((box) => renderBox(box, "Do first", true))}
        </div>
      )}
      {visibleRegularNeeds.length > 0 && (
        <div className="grid min-w-0 gap-2">
          {visibleRegularNeeds.map((box, index) =>
            renderBox(box, "Needs you", !!limit || !!viewId || index < 3),
          )}
        </div>
      )}
      {!needsGroup.clients.length && !secondaryGroups.length && !snoozedItems.length && (
        <p>No open items here.</p>
      )}
      {!needsGroup.clients.length && (secondaryGroups.length > 0 || snoozedItems.length > 0) && (
        <p className="rounded-lg border border-success/40 bg-success/5 px-3 py-2 text-sm text-foreground">
          Nothing needs your decision right now.
          {snoozedItems.length > 0 && (
            <>
              {" "}
              {snoozedItems.length} snoozed{" "}
              {snoozedItems.length === 1 ? "item comes" : "items come"} back{" "}
              {formatSnoozeReturnLabel(snoozedItems[0]!.point.snoozedUntil)}.
            </>
          )}
        </p>
      )}
      {!limit && sentProgressItems.length > 0 && (
        <div className="grid min-w-0 gap-1.5 rounded-xl border border-primary/25 bg-primary/[0.03] px-3 py-2 text-xs">
          <div className="font-semibold text-foreground">
            Sent to your team · {sentProgressItems.length}
          </div>
          {sentProgressItems.slice(0, 6).map((item) => (
            <div
              key={item.id}
              className="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-1.5"
            >
              <div className="min-w-0 flex-1">
                <strong className="text-foreground">{item.clientName}</strong> · {item.title}{" "}
                <span className="text-muted-foreground">({item.answerText})</span>
                {item.proof && <div className="text-muted-foreground">{item.proof}</div>}
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <span className={cn(pill, item.done ? green : tint.blue)}>{item.statusText}</span>
                {item.threadRef && (
                  <Button size="xs-pill" variant="secondary" onClick={() => open(item.threadRef!)}>
                    Open chat ↗
                  </Button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      {!limit && digestItems.length > 0 && (
        <div className="grid min-w-0 gap-2 rounded-xl border border-success/35 bg-success/5 px-3 py-2">
          <button
            type="button"
            aria-expanded={digestOpen}
            className="flex min-w-0 cursor-pointer items-center justify-between gap-2 text-left text-xs font-medium text-foreground"
            onClick={() => setDigestOpen(!digestOpen)}
          >
            <span>
              <strong>Done today:</strong> {digestItems.length}{" "}
              {digestItems.length === 1 ? "item" : "items"} across {digestGroups.length}{" "}
              {digestGroups.length === 1 ? "client" : "clients"}
            </span>
            <ChevronRightIcon
              aria-hidden
              className={cn("size-4 shrink-0 text-muted-foreground", digestOpen && "rotate-90")}
            />
          </button>
          {digestOpen && (
            <div className="grid gap-2 border-t border-success/25 pt-2 text-xs">
              {digestGroups.map((group) => (
                <div key={group.name} className="grid gap-1">
                  <strong className="text-foreground">
                    {group.name} ({group.items.length})
                  </strong>
                  <ul className="grid gap-0.5 pl-3 text-muted-foreground">
                    {group.items.slice(0, 5).map(({ point }) => (
                      <li key={point.id}>
                        <button
                          type="button"
                          className="cursor-pointer text-left hover:text-foreground hover:underline"
                          onClick={() => togglePoint(point, Date.now())}
                        >
                          {point.text}
                        </button>
                        {details === point.id && (
                          <PointReview point={point} host={host} fields={reviewFields(point)} />
                        )}
                      </li>
                    ))}
                    {group.items.length > 5 && (
                      <li>+{group.items.length - 5} more completed today</li>
                    )}
                  </ul>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      {!limit && snoozedItems.length > 0 && (
        <div className="grid min-w-0 gap-2">
          <button
            type="button"
            aria-expanded={Boolean(openLanes.Snoozed)}
            onClick={() => setOpenLanes({ ...openLanes, Snoozed: !openLanes.Snoozed })}
            className="flex min-w-0 cursor-pointer items-center gap-1.5 rounded-lg border border-border/60 bg-muted/25 px-3 py-2 text-left text-xs font-semibold text-muted-foreground hover:text-foreground"
          >
            <ChevronRightIcon
              aria-hidden
              className={cn("size-4 shrink-0", openLanes.Snoozed && "rotate-90")}
            />
            <span>Snoozed · {snoozedItems.length}</span>
          </button>
          {openLanes.Snoozed && (
            <div className="grid min-w-0 gap-1.5 rounded-xl border border-border/70 bg-card p-3 text-xs">
              {snoozedItems.map(({ point }) => {
                const key = point.actionKey || point.answerKey;
                return (
                  <div
                    key={point.id}
                    className="flex flex-wrap items-center justify-between gap-2 border-t border-border/50 pt-1.5 first:border-t-0 first:pt-0"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="font-medium text-foreground">{point.text}</div>
                      <div className="text-muted-foreground">
                        {point.shaped.clientName} · Back on your list{" "}
                        {formatSnoozeReturnLabel(point.snoozedUntil)}
                      </div>
                    </div>
                    {key && host.changeTriage && (
                      <Button
                        size="xs"
                        variant="outline"
                        disabled={changing}
                        onClick={() =>
                          void changeConnect({ action: "unsnooze", keys: [key] }, point)
                        }
                      >
                        Bring back now
                      </Button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
      {!limit &&
        secondaryGroups.map(({ label, clients, count }) => {
          const laneExpanded = openLanes[label] ?? Boolean(viewId);
          return (
            <div key={label} className="grid min-w-0 gap-2">
              <button
                type="button"
                aria-expanded={laneExpanded}
                onClick={() => setOpenLanes({ ...openLanes, [label]: !laneExpanded })}
                className="flex min-w-0 cursor-pointer items-center gap-1.5 rounded-lg border border-border/60 bg-muted/25 px-3 py-2 text-left text-xs font-semibold text-muted-foreground hover:text-foreground"
              >
                <ChevronRightIcon
                  aria-hidden
                  className={cn("size-4 shrink-0", laneExpanded && "rotate-90")}
                />
                <span>
                  {label} · {count}
                </span>
              </button>
              {laneExpanded &&
                clients.map((box) =>
                  renderBox(
                    box,
                    label,
                    Boolean(viewId) || Boolean(cards[JSON.stringify([label, box.id])]),
                  ),
                )}
            </div>
          );
        })}
      {!limit && heldBack.length > 0 && (
        <div className="grid min-w-0 gap-2 rounded-xl border border-warning/35 bg-warning/5 px-3 py-2 text-xs">
          <button
            type="button"
            aria-expanded={heldOpen}
            className="flex min-w-0 cursor-pointer items-center justify-between gap-2 text-left font-medium text-foreground"
            onClick={() => setHeldOpen(!heldOpen)}
          >
            <span>
              {heldBack.length} {heldBack.length === 1 ? "item" : "items"} held for cleanup ·{" "}
              {heldBack.length === 1
                ? `${heldBack[0]!.owner} is fixing it`
                : "sent to owners to fix"}
            </span>
            <ChevronRightIcon
              aria-hidden
              className={cn("size-4 shrink-0 text-muted-foreground", heldOpen && "rotate-90")}
            />
          </button>
          {heldOpen && (
            <ul className="grid gap-1.5 border-t border-warning/25 pt-2 text-muted-foreground">
              {heldBack.map((item) => {
                // oxlint-disable-next-line t3code/no-rpc-permission-bypass -- Client business name from Connect.
                const { client: heldClient } = item;
                return (
                  <li key={item.id}>
                    <strong className="text-foreground">{cleanClientName(heldClient)}</strong> ·{" "}
                    {item.reason} ({item.owner} fixing): {item.detail}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}
    </>
  );
  const regular = searching ? null : live ? (
    liveList
  ) : (
    <>
      {board.title && (
        <div>
          <div className="text-lg font-semibold">{board.title}</div>
          {board.subtitle && <div className="text-muted-foreground">{board.subtitle}</div>}
        </div>
      )}
      {!limit && (
        <>
          <div className="grid min-w-0 grid-cols-3 gap-1.5">
            {board.tiers.map((tier) => {
              const left = boxes.filter((b) => b.open.length && b.tone === tier.tone).length;
              return (
                <div
                  key={tier.tone}
                  className={cn(
                    "min-w-0 rounded-lg border p-2",
                    border[tier.tone],
                    tint[tier.tone],
                  )}
                >
                  <div className="text-xs font-medium">
                    {compact
                      ? ["Today", "This week", "Later"][board.tiers.indexOf(tier)]
                      : tier.label}
                  </div>
                  <div className="mt-1 font-semibold tabular-nums">
                    {live
                      ? left + (left === 1 ? " item" : " items")
                      : left
                        ? left + " left"
                        : "All done!"}
                  </div>
                  {tier.summarySub && <div className="text-xs">{tier.summarySub}</div>}
                </div>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-success/40 bg-success/5 p-2 text-xs">
            {board.alreadyDone && (
              <div>
                <strong>Already off your plate</strong> · {board.alreadyDone}
              </div>
            )}
            {live && <strong>Settled today · {settledToday}</strong>}
            <span className={cn(pill, green)}>
              {done.length} of {total}{" "}
              {live ? (total === 1 ? "item" : "items") : total === 1 ? "step" : "steps"} settled
            </span>
            {waiting > 0 && <span className={cn(pill, tint.neutral)}>{waiting} waiting</span>}
            {!live && (
              <Button
                size="xs"
                variant="ghost-muted"
                onClick={() => save({ ...empty, chats: state.chats })}
              >
                Reset
              </Button>
            )}
          </div>
        </>
      )}
      {!host.available && !live && (
        <div className="text-muted-foreground">
          Starting chats requires a connected project with write access.
        </div>
      )}
      {board.tiers.map((tier) => {
        const items = shown.filter((b) => b.tone === tier.tone && (b.open.length || !live));
        return items.length ? (
          <div key={tier.tone} className="grid min-w-0 gap-2">
            <div>
              <strong>{tier.label}</strong> {tier.hint}
            </div>
            <div
              className={cn(
                "grid min-w-0 items-start gap-2",
                tier.tone === "amber" && "@3xl/triage:grid-cols-2",
              )}
            >
              {items.map((b) => renderBox(b))}
            </div>
          </div>
        ) : null;
      })}
      {!shown.length && <p className="text-muted-foreground">No open points here.</p>}
    </>
  );
  return (
    <section
      ref={scroll}
      data-live-triage={live || undefined}
      aria-label={board.title ?? "Triage"}
      className="@container/triage grid min-w-0 gap-3 text-sm text-foreground [overflow-wrap:anywhere]"
    >
      {searchBar && toolbar ? createPortal(toolbar, searchBar) : toolbar}
      {searching ? filtered : regular}
    </section>
  );
}
