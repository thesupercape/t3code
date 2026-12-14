/* oxlint-disable t3code/no-untranslated-copy -- Orla's internal English decision card for Christine */
import { ORLA_THREAD_ID, type ScopedThreadRef } from "@t3tools/contracts";
import {
  ArrowLeftIcon,
  BotIcon,
  CheckCircle2Icon,
  CheckIcon,
  ChevronRightIcon,
  CircleIcon,
  SendIcon,
  StarIcon,
} from "lucide-react";
import { memo, useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import { cn, newMessageId } from "../../lib/utils";
import { useQuietThreadShell, useThreadShell } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { Button } from "../ui/button";
import {
  answerKeyForQuestion,
  deriveOrlaDeckProgress,
  formatOrlaDecisionReply,
  isOrlaQuestionAnswered,
  parseOrlaDecisionDeck,
  summarizeSectionAnswers,
  toggleOrlaOption,
  type OrlaDecisionAnswerMap,
  type OrlaDecisionDeck,
  type OrlaDecisionSection,
} from "./orlaDecisions.logic";
import { isOrlaSideQuest } from "./orlaSideQuests.logic";

interface StoredDecisionState {
  answers: OrlaDecisionAnswerMap;
  submittedAt: string | null;
  submittedSummary: string | null;
}

const STORAGE_PREFIX = "t3code:orla-decisions:v1:";
const CENTRAL_TIME = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

function formatCentralTimestamp(iso: string): string {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return "";
  return `${CENTRAL_TIME.format(parsed)} CT`;
}

function readStoredState(storageKey: string): StoredDecisionState {
  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return { answers: {}, submittedAt: null, submittedSummary: null };
    const parsed = JSON.parse(raw) as Partial<StoredDecisionState>;
    const answers: OrlaDecisionAnswerMap =
      parsed.answers && typeof parsed.answers === "object" ? parsed.answers : {};
    return {
      answers,
      submittedAt: typeof parsed.submittedAt === "string" ? parsed.submittedAt : null,
      submittedSummary:
        typeof parsed.submittedSummary === "string" ? parsed.submittedSummary : null,
    };
  } catch {
    return { answers: {}, submittedAt: null, submittedSummary: null };
  }
}

function writeStoredState(storageKey: string, state: StoredDecisionState): void {
  try {
    window.localStorage.setItem(storageKey, JSON.stringify(state));
  } catch {
    // Ignore storage quota or private-mode restrictions.
  }
}

const AUTO_SEND_DELAY_MS = 1800;

export interface OrlaDecisionCardProps {
  readonly code: string;
  readonly threadRef: ScopedThreadRef;
  readonly canOperateHost?: boolean;
  readonly isStreaming?: boolean;
  /** Test seam to observe or intercept sending the formatted answers back to Orla. */
  readonly onSubmitAnswers?: ((formattedText: string) => Promise<boolean> | boolean) | undefined;
  /** Override auto-send delay in tests (default 1800ms). */
  readonly autoSendDelayMs?: number | undefined;
}

/** Renders `OrlaDecisionCard` on Orla main or an Orla Side Quest, else falls back to plain code. */
export function OrlaDecisionCardGate({
  fallback,
  ...props
}: OrlaDecisionCardProps & { readonly fallback: ReactNode }) {
  const isMainOrla = props.threadRef.threadId === ORLA_THREAD_ID;
  const shell = useQuietThreadShell(isMainOrla ? null : props.threadRef);
  const allowed =
    isMainOrla || (shell !== null && isOrlaSideQuest(shell, props.threadRef.environmentId));
  if (!allowed) return fallback;
  return <OrlaDecisionCard {...props} />;
}

export const OrlaDecisionCard = memo(function OrlaDecisionCard({
  code,
  threadRef,
  canOperateHost = true,
  isStreaming = false,
  onSubmitAnswers,
  autoSendDelayMs = AUTO_SEND_DELAY_MS,
}: OrlaDecisionCardProps) {
  const deck = isStreaming ? null : parseOrlaDecisionDeck(code);

  if (isStreaming) {
    return (
      <div
        data-orla-decision-card="streaming"
        className="my-3 rounded-xl border border-orla/25 bg-orla/[0.06] px-4 py-3 text-sm text-muted-foreground"
      >
        <div className="flex items-center gap-2 font-medium text-foreground">
          <BotIcon className="size-4 text-orla-ink dark:text-orla-glow" aria-hidden />
          <span>Orla is getting your decisions ready…</span>
        </div>
      </div>
    );
  }

  if (!deck) {
    return (
      <pre className="my-2 overflow-x-auto rounded-lg border border-border/70 bg-muted/40 p-3 text-xs">
        <code>{code}</code>
      </pre>
    );
  }

  return (
    <OrlaDecisionDeckView
      key={`${threadRef.environmentId}:${threadRef.threadId}:${deck.id}`}
      deck={deck}
      threadRef={threadRef}
      canOperateHost={canOperateHost}
      onSubmitAnswers={onSubmitAnswers}
      autoSendDelayMs={autoSendDelayMs}
    />
  );
});

function OrlaDecisionDeckView({
  deck,
  threadRef,
  canOperateHost,
  onSubmitAnswers,
  autoSendDelayMs,
}: {
  readonly deck: OrlaDecisionDeck;
  readonly threadRef: ScopedThreadRef;
  readonly canOperateHost: boolean;
  readonly onSubmitAnswers?: ((formattedText: string) => Promise<boolean> | boolean) | undefined;
  readonly autoSendDelayMs: number;
}) {
  const storageKey = `${STORAGE_PREFIX}${threadRef.environmentId}:${threadRef.threadId}:${deck.id}`;
  const [stored, setStored] = useState<StoredDecisionState>(() => readStoredState(storageKey));
  const [activeSectionId, setActiveSectionId] = useState<string | null>(null);
  const [reopenedAfterSubmit, setReopenedAfterSubmit] = useState(false);
  const [showSentSummary, setShowSentSummary] = useState(false);
  const [submitState, setSubmitState] = useState<"idle" | "sending" | "failed">("idle");
  const [autoSendPending, setAutoSendPending] = useState(false);
  const pendingMessageId = useRef(newMessageId());
  const cardRef = useRef<HTMLElement>(null);

  const shell = useThreadShell(threadRef);
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });

  const answers = stored.answers;
  const progress = deriveOrlaDeckProgress(deck, answers);
  const canSubmit = canOperateHost || Boolean(onSubmitAnswers);
  const activeSectionIndex =
    activeSectionId === null
      ? -1
      : deck.sections.findIndex((section) => section.id === activeSectionId);
  const activeSection =
    activeSectionIndex >= 0 ? (deck.sections[activeSectionIndex] ?? null) : null;

  const scrollCardToTop = () => {
    window.requestAnimationFrame(() => {
      cardRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
  };

  const openSection = (sectionId: string) => {
    setAutoSendPending(false);
    setActiveSectionId(sectionId);
    scrollCardToTop();
  };

  const persist = (updater: (current: StoredDecisionState) => StoredDecisionState) => {
    setStored((current) => {
      const next = updater(current);
      writeStoredState(storageKey, next);
      return next;
    });
  };

  const updateOption = (
    sectionId: string,
    questionId: string,
    optionId: string,
    multi: boolean,
  ) => {
    const key = answerKeyForQuestion(sectionId, questionId);
    if (submitState === "failed") setSubmitState("idle");
    const nextAnswers: OrlaDecisionAnswerMap = {
      ...answers,
      [key]: toggleOrlaOption(answers[key], optionId, multi),
    };
    const nextProgress = deriveOrlaDeckProgress(deck, nextAnswers);
    const shouldAutoSend =
      !multi && nextProgress.allComplete && stored.submittedAt === null && canSubmit;
    setAutoSendPending(shouldAutoSend);
    persist((current) => ({
      ...current,
      answers: {
        ...current.answers,
        [key]: toggleOrlaOption(current.answers[key], optionId, multi),
      },
    }));
  };

  const updateNote = (sectionId: string, questionId: string, note: string) => {
    const key = answerKeyForQuestion(sectionId, questionId);
    if (submitState === "failed") setSubmitState("idle");
    setAutoSendPending(false);
    persist((current) => ({
      ...current,
      answers: {
        ...current.answers,
        [key]: {
          selectedOptionIds: current.answers[key]?.selectedOptionIds ?? [],
          note,
        },
      },
    }));
  };

  const clearDrafts = () => {
    setAutoSendPending(false);
    setSubmitState("idle");
    setActiveSectionId(null);
    persist((current) => ({
      ...current,
      answers: {},
    }));
  };

  const nextUnansweredSection = (afterIndex: number): OrlaDecisionSection | null => {
    for (let offset = 1; offset <= deck.sections.length; offset += 1) {
      const candidate = deck.sections[(afterIndex + offset) % deck.sections.length];
      if (!candidate || candidate.id === activeSectionId) continue;
      if (!progress.bySectionId[candidate.id]?.isComplete) {
        return candidate;
      }
    }
    return null;
  };

  const sendAnswers = async () => {
    if (submitState === "sending" || !progress.hasAnyAnswer) return;
    setAutoSendPending(false);
    const formatted = formatOrlaDecisionReply(deck, answers);
    if (!formatted) return;

    setSubmitState("sending");
    let ok = false;
    try {
      if (onSubmitAnswers) {
        ok = Boolean(await onSubmitAnswers(formatted));
      } else if (canOperateHost && shell) {
        const result = await startTurn({
          environmentId: threadRef.environmentId,
          input: {
            threadId: threadRef.threadId,
            message: {
              messageId: pendingMessageId.current,
              role: "user",
              text: formatted,
              attachments: [],
            },
            runtimeMode: shell.runtimeMode,
            interactionMode: shell.interactionMode,
            dispatchMode: shell.runtime?.activeRunId ? "queue" : "auto",
          },
        });
        ok = result._tag === "Success";
      }
    } catch {
      ok = false;
    }

    if (!ok) {
      setSubmitState("failed");
      return;
    }

    const nowIso = new Date().toISOString();
    pendingMessageId.current = newMessageId();
    setSubmitState("idle");
    setActiveSectionId(null);
    setReopenedAfterSubmit(false);
    persist((current) => ({
      ...current,
      submittedAt: nowIso,
      submittedSummary: formatted,
    }));
  };

  const triggerAutoSend = useEffectEvent(() => {
    void sendAnswers();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Owns the cancelable auto-send timer once all topics are answered.
  useEffect(() => {
    if (!autoSendPending || submitState !== "idle" || !progress.allComplete) return;
    const timer = window.setTimeout(() => {
      triggerAutoSend();
    }, autoSendDelayMs);
    return () => window.clearTimeout(timer);
  }, [autoSendPending, autoSendDelayMs, submitState, progress.allComplete]);

  const isSubmittedCollapsed = stored.submittedAt !== null && !reopenedAfterSubmit;
  const progressPct =
    progress.totalQuestionCount === 0
      ? 0
      : Math.round((progress.answeredQuestionCount / progress.totalQuestionCount) * 100);

  if (isSubmittedCollapsed && stored.submittedAt) {
    const sentStamp = formatCentralTimestamp(stored.submittedAt);
    return (
      <div
        data-orla-decision-card="submitted"
        data-thread-find-ignore
        className="my-3 rounded-xl border border-success/30 bg-success/[0.06] px-4 py-3 text-foreground shadow-xs"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CheckCircle2Icon className="size-4.5 shrink-0 text-success-foreground" aria-hidden />
            <div>
              <div className="text-sm font-semibold">{deck.title}: Answers sent to Orla</div>
              {sentStamp ? (
                <div className="text-xs text-muted-foreground">Sent {sentStamp}</div>
              ) : null}
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <Button
              type="button"
              size="xs"
              variant="ghost"
              onClick={() => setShowSentSummary((open) => !open)}
            >
              {showSentSummary ? "Hide answers" : "View answers"}
            </Button>
            <Button
              type="button"
              size="xs"
              variant="outline"
              onClick={() => setReopenedAfterSubmit(true)}
            >
              Send an update
            </Button>
          </div>
        </div>
        {showSentSummary && stored.submittedSummary ? (
          <div className="mt-3 rounded-lg border border-border/60 bg-background/80 px-3 py-2.5 text-xs whitespace-pre-wrap text-foreground/90">
            {stored.submittedSummary}
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <section
      ref={cardRef}
      aria-label={deck.title}
      data-orla-decision-card={activeSection ? "section" : "list"}
      data-thread-find-ignore
      className="my-3 scroll-mt-4 overflow-hidden rounded-xl border border-orla/25 bg-card text-foreground shadow-xs"
    >
      {/* Top header */}
      <div className="border-b border-orla/15 bg-orla/[0.07] px-4 py-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 text-xs font-medium text-orla-ink dark:text-orla-glow">
              <BotIcon className="size-3.5 shrink-0" aria-hidden />
              <span>Orla decisions</span>
            </div>
            <h3 className="mt-0.5 text-base font-semibold tracking-tight text-foreground">
              {deck.title}
            </h3>
            {!activeSection && deck.intro ? (
              <p className="mt-0.5 text-sm text-muted-foreground">{deck.intro}</p>
            ) : null}
          </div>
          <span
            className={cn(
              "inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium",
              progress.allComplete
                ? "bg-success/15 text-success-foreground"
                : "bg-orla/15 text-orla-ink dark:bg-orla/25 dark:text-orla-glow",
            )}
          >
            {progress.allComplete ? (
              <>
                <CheckIcon className="size-3.5" aria-hidden />
                All {progress.totalSectionCount} ready
              </>
            ) : (
              <>
                {progress.answeredSectionCount} of {progress.totalSectionCount} topics answered
              </>
            )}
          </span>
        </div>
        <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-orla/15" aria-hidden>
          <div
            className={cn(
              "h-full rounded-full transition-all duration-200",
              progress.allComplete ? "bg-success" : "bg-orla-ink dark:bg-orla",
            )}
            style={{ width: `${progressPct}%` }}
          />
        </div>
      </div>

      {/* Body: either topic list or drilled-in topic */}
      {activeSection ? (
        <OrlaSectionDetailView
          section={activeSection}
          sectionIndex={activeSectionIndex}
          totalSections={deck.sections.length}
          answers={answers}
          isComplete={progress.bySectionId[activeSection.id]?.isComplete ?? false}
          allComplete={progress.allComplete}
          canSubmit={canSubmit}
          submitState={submitState}
          autoSendPending={autoSendPending}
          hasAnyAnswer={progress.bySectionId[activeSection.id]?.hasAnyAnswer ?? false}
          nextUnanswered={nextUnansweredSection(activeSectionIndex)}
          onToggleOption={updateOption}
          onChangeNote={updateNote}
          onFocusNote={() => setAutoSendPending(false)}
          onCancelAutoSend={() => setAutoSendPending(false)}
          onSendNow={() => void sendAnswers()}
          onBack={() => {
            setAutoSendPending(false);
            setActiveSectionId(null);
          }}
          onOpenSection={openSection}
        />
      ) : (
        <div className="p-3 sm:p-4">
          <div className="flex flex-col gap-2" role="list" aria-label="Topics needing decisions">
            {deck.sections.map((section) => {
              const sectionProgress = progress.bySectionId[section.id];
              const isComplete = sectionProgress?.isComplete ?? false;
              const answeredCount = sectionProgress?.answeredCount ?? 0;
              const totalCount = section.questions.length;
              const previews = summarizeSectionAnswers(section, answers);
              return (
                <button
                  key={section.id}
                  type="button"
                  role="listitem"
                  data-orla-topic-id={section.id}
                  onClick={() => openSection(section.id)}
                  className={cn(
                    "group flex w-full items-start gap-3 rounded-lg border px-3.5 py-3 text-left transition-colors",
                    isComplete
                      ? "border-success/30 bg-success/[0.04] hover:bg-success/[0.08]"
                      : "border-border/75 bg-background hover:border-orla/40 hover:bg-orla/[0.04]",
                  )}
                >
                  <span className="mt-0.5 flex shrink-0 items-center">
                    {isComplete ? (
                      <CheckCircle2Icon className="size-4.5 text-success-foreground" aria-hidden />
                    ) : (
                      <CircleIcon
                        className={cn(
                          "size-4.5",
                          answeredCount > 0
                            ? "text-orla-ink dark:text-orla-glow"
                            : "text-muted-foreground/60",
                        )}
                        aria-hidden
                      />
                    )}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-sm font-semibold text-foreground">{section.title}</span>
                      {section.category ? (
                        <span className="rounded-full border border-border/70 bg-muted/60 px-2 py-0.5 text-2xs font-medium text-muted-foreground">
                          {section.category}
                        </span>
                      ) : null}
                      <span className="rounded-full bg-muted px-2 py-0.5 text-2xs font-medium text-muted-foreground">
                        {totalCount} {totalCount === 1 ? "decision" : "decisions"}
                      </span>
                    </div>
                    {section.subtitle ? (
                      <p className="mt-0.5 text-xs text-muted-foreground">{section.subtitle}</p>
                    ) : section.whatIsHappening && previews.length === 0 ? (
                      <p className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">
                        {section.whatIsHappening}
                      </p>
                    ) : null}
                    {previews.length > 0 ? (
                      <div className="mt-1.5 flex flex-col gap-0.5 text-xs text-success-foreground">
                        {previews.map((line) => (
                          <span key={`${section.id}:${line}`} className="truncate">
                            ✓ {line}
                          </span>
                        ))}
                      </div>
                    ) : null}
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5 self-center">
                    <span
                      className={cn(
                        "hidden text-xs font-medium sm:inline",
                        isComplete
                          ? "text-success-foreground"
                          : answeredCount > 0
                            ? "text-orla-ink dark:text-orla-glow"
                            : "text-muted-foreground",
                      )}
                    >
                      {isComplete
                        ? "Answered"
                        : answeredCount > 0
                          ? `${answeredCount} of ${totalCount}`
                          : "Open"}
                    </span>
                    <ChevronRightIcon
                      className="size-4 text-muted-foreground transition-transform group-hover:translate-x-0.5"
                      aria-hidden
                    />
                  </div>
                </button>
              );
            })}
          </div>

          {/* Bottom submit bar */}
          <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-3">
            <div className="text-xs text-muted-foreground">
              {submitState === "failed" ? (
                <span className="font-medium text-destructive">
                  Could not send to Orla right now. Your answers are still saved, so please try
                  again.
                </span>
              ) : !canOperateHost && !onSubmitAnswers ? (
                <span>This view is read-only, so answers cannot be sent from here.</span>
              ) : progress.hasAnyAnswer ? (
                <span>Click any topic to review or change your notes before sending.</span>
              ) : (
                <span>Click a topic above to see what&rsquo;s happening and pick your answer.</span>
              )}
            </div>
            <div className="flex items-center gap-2">
              {progress.hasAnyAnswer ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={submitState === "sending"}
                  onClick={clearDrafts}
                >
                  Clear drafts
                </Button>
              ) : null}
              <Button
                type="button"
                size="sm"
                variant="default"
                disabled={
                  !progress.hasAnyAnswer ||
                  submitState === "sending" ||
                  (!canOperateHost && !onSubmitAnswers)
                }
                onClick={() => void sendAnswers()}
              >
                <SendIcon className="size-3.5" aria-hidden />
                {submitState === "sending"
                  ? "Sending to Orla…"
                  : progress.allComplete
                    ? "Send answers to Orla"
                    : `Send ${progress.partialOrAnsweredSectionCount} of ${progress.totalSectionCount} topics to Orla`}
              </Button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function OrlaSectionDetailView({
  section,
  sectionIndex,
  totalSections,
  answers,
  isComplete,
  allComplete,
  canSubmit,
  submitState,
  autoSendPending,
  hasAnyAnswer,
  nextUnanswered,
  onToggleOption,
  onChangeNote,
  onFocusNote,
  onCancelAutoSend,
  onSendNow,
  onBack,
  onOpenSection,
}: {
  readonly section: OrlaDecisionSection;
  readonly sectionIndex: number;
  readonly totalSections: number;
  readonly answers: OrlaDecisionAnswerMap;
  readonly isComplete: boolean;
  readonly allComplete: boolean;
  readonly canSubmit: boolean;
  readonly submitState: "idle" | "sending" | "failed";
  readonly autoSendPending: boolean;
  readonly hasAnyAnswer: boolean;
  readonly nextUnanswered: OrlaDecisionSection | null;
  readonly onToggleOption: (
    sectionId: string,
    questionId: string,
    optionId: string,
    multiSelect: boolean,
  ) => void;
  readonly onChangeNote: (sectionId: string, questionId: string, note: string) => void;
  readonly onFocusNote: () => void;
  readonly onCancelAutoSend: () => void;
  readonly onSendNow: () => void;
  readonly onBack: () => void;
  readonly onOpenSection: (sectionId: string) => void;
}) {
  return (
    <div className="p-3.5 sm:p-4">
      {/* Breadcrumb bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
        <Button type="button" size="xs" variant="ghost" onClick={onBack} className="-ms-1.5">
          <ArrowLeftIcon className="size-3.5" aria-hidden />
          Back to topics
        </Button>
        <div className="flex items-center gap-2 text-xs text-muted-foreground">
          <span>
            Topic {sectionIndex + 1} of {totalSections}
          </span>
          {isComplete ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-success/15 px-2 py-0.5 font-medium text-success-foreground">
              <CheckIcon className="size-3" aria-hidden />
              Answered
            </span>
          ) : null}
        </div>
      </div>

      {/* Topic title */}
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="text-base font-semibold text-foreground">{section.title}</h4>
        {section.category ? (
          <span className="rounded-full border border-border/70 bg-muted/60 px-2 py-0.5 text-xs font-medium text-muted-foreground">
            {section.category}
          </span>
        ) : null}
      </div>

      {/* Plain-English context ("What's happening & why") */}
      {section.whatIsHappening || section.whyItMatters || section.facts.length > 0 ? (
        <div className="mt-3 rounded-lg border border-border/70 bg-muted/35 px-3.5 py-3 text-sm">
          {section.whatIsHappening ? (
            <div>
              <div className="text-xs font-semibold tracking-wide text-orla-ink uppercase dark:text-orla-glow">
                What&rsquo;s happening
              </div>
              <p className="mt-1 leading-relaxed whitespace-pre-line text-foreground/90">
                {section.whatIsHappening}
              </p>
            </div>
          ) : null}
          {section.whyItMatters ? (
            <div
              className={section.whatIsHappening ? "mt-2.5 border-t border-border/50 pt-2.5" : ""}
            >
              <div className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
                Why it matters
              </div>
              <p className="mt-1 leading-relaxed whitespace-pre-line text-foreground/85">
                {section.whyItMatters}
              </p>
            </div>
          ) : null}
          {section.facts.length > 0 ? (
            <dl className="mt-2.5 grid grid-cols-1 gap-1.5 border-t border-border/50 pt-2.5 sm:grid-cols-2">
              {section.facts.map((fact) => (
                <div
                  key={`${section.id}:${fact.label ?? ""}:${fact.value}`}
                  className="rounded-md bg-background/70 px-2.5 py-1.5 text-xs"
                >
                  {fact.label ? (
                    <dt className="font-medium text-muted-foreground">{fact.label}</dt>
                  ) : null}
                  <dd className="font-medium text-foreground">{fact.value}</dd>
                </div>
              ))}
            </dl>
          ) : null}
        </div>
      ) : null}

      {/* Questions inside this topic */}
      <div className="mt-4 flex flex-col gap-4">
        {section.questions.map((question, qIndex) => {
          const key = answerKeyForQuestion(section.id, question.id);
          const draft = answers[key];
          const selectedIds = draft?.selectedOptionIds ?? [];
          const note = draft?.note ?? "";
          const answered = isOrlaQuestionAnswered(draft, question);
          const noteId = `orla-note-${section.id}-${question.id}`;

          return (
            <div
              key={question.id}
              data-orla-question-id={question.id}
              className="rounded-lg border border-border/70 bg-background p-3.5"
            >
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div>
                  {section.questions.length > 1 ? (
                    <div className="text-xs font-medium text-muted-foreground">
                      Decision {qIndex + 1} of {section.questions.length}
                    </div>
                  ) : null}
                  <div className="text-sm font-semibold text-foreground">{question.question}</div>
                  {question.detail ? (
                    <p className="mt-0.5 text-xs text-muted-foreground">{question.detail}</p>
                  ) : null}
                </div>
                <span className="shrink-0 text-xs text-muted-foreground">
                  {question.multiSelect ? "Pick all that apply" : "Pick one"}
                </span>
              </div>

              {/* Choices */}
              {question.options.length > 0 ? (
                <div
                  className="mt-2.5 flex flex-col gap-2"
                  role="group"
                  aria-label={question.question}
                >
                  {question.options.map((option) => {
                    const isSelected = selectedIds.includes(option.id);
                    return (
                      <button
                        key={option.id}
                        type="button"
                        aria-pressed={isSelected}
                        onClick={() =>
                          onToggleOption(section.id, question.id, option.id, question.multiSelect)
                        }
                        className={cn(
                          "flex w-full items-start gap-2.5 rounded-lg border px-3 py-2.5 text-left transition-colors",
                          isSelected
                            ? "border-orla bg-orla/[0.1] text-foreground shadow-2xs"
                            : "border-border/75 bg-card/50 text-foreground/90 hover:border-orla/45 hover:bg-orla/[0.04]",
                        )}
                      >
                        <span
                          aria-hidden
                          className={cn(
                            "mt-0.5 flex size-4.5 shrink-0 items-center justify-center border transition-colors",
                            question.multiSelect ? "rounded-sm" : "rounded-full",
                            isSelected
                              ? "border-orla-ink bg-orla-ink text-primary-foreground"
                              : "border-foreground/40 bg-background",
                          )}
                        >
                          {isSelected ? (
                            question.multiSelect ? (
                              <CheckIcon className="size-3 stroke-2" />
                            ) : (
                              <span className="size-2 rounded-full bg-primary-foreground" />
                            )
                          ) : null}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-sm font-medium">{option.label}</span>
                            {option.recommended ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-orla/15 px-2 py-0.5 text-2xs font-semibold text-orla-ink dark:bg-orla/25 dark:text-orla-glow">
                                <StarIcon className="size-3" aria-hidden />
                                Recommended
                              </span>
                            ) : null}
                          </div>
                          {option.description ? (
                            <p className="mt-0.5 text-xs text-muted-foreground">
                              {option.description}
                            </p>
                          ) : null}
                          {option.recommendedReason ? (
                            <p className="mt-0.5 text-xs text-orla-ink/90 dark:text-orla-glow/90">
                              Why recommended: {option.recommendedReason}
                            </p>
                          ) : null}
                        </div>
                      </button>
                    );
                  })}
                </div>
              ) : null}

              {/* Always-available optional note box */}
              <div className="mt-3">
                <div className="flex items-center justify-between gap-2">
                  <label htmlFor={noteId} className="text-xs font-medium text-muted-foreground">
                    Add a note or extra details (optional)
                  </label>
                  {answered ? (
                    <span className="text-2xs font-medium text-success-foreground">Saved</span>
                  ) : null}
                </div>
                <textarea
                  id={noteId}
                  rows={2}
                  value={note}
                  onFocus={onFocusNote}
                  onChange={(event) => onChangeNote(section.id, question.id, event.target.value)}
                  placeholder={
                    question.notePlaceholder ??
                    "Add any extra info, exceptions, or instructions to go with your choice…"
                  }
                  className="mt-1.5 w-full resize-y rounded-lg border border-border/80 bg-background px-3 py-2 text-sm text-foreground placeholder:text-muted-foreground/70 focus:border-orla focus:ring-2 focus:ring-orla/20 focus:ring-inset focus:outline-none"
                />
              </div>
            </div>
          );
        })}
      </div>

      {/* Footer actions returning to the topic list or auto-sending once all topics are answered */}
      <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-3">
        {autoSendPending && allComplete && canSubmit ? (
          <>
            <span className="text-xs font-medium text-orla-ink dark:text-orla-glow" role="status">
              All answered. Sending to Orla…
            </span>
            <div className="flex items-center gap-2">
              <Button type="button" size="sm" variant="ghost" onClick={onCancelAutoSend}>
                Wait / add note
              </Button>
              <Button
                type="button"
                size="sm"
                variant="default"
                disabled={submitState === "sending"}
                onClick={onSendNow}
              >
                <SendIcon className="size-3.5" aria-hidden />
                Send now
              </Button>
            </div>
          </>
        ) : allComplete && canSubmit ? (
          <>
            <Button
              type="button"
              size="sm"
              variant="default"
              disabled={submitState === "sending"}
              onClick={onSendNow}
            >
              <SendIcon className="size-3.5" aria-hidden />
              {submitState === "sending" ? "Sending to Orla…" : "Send answers to Orla"}
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={onBack}>
              Review all topics
            </Button>
          </>
        ) : (
          <>
            <Button
              type="button"
              size="sm"
              variant={hasAnyAnswer ? "default" : "outline"}
              onClick={onBack}
            >
              {hasAnyAnswer ? "Save & back to topics" : "Back to topics"}
            </Button>
            {nextUnanswered ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => onOpenSection(nextUnanswered.id)}
              >
                Next: {nextUnanswered.title}
                <ChevronRightIcon className="size-3.5" aria-hidden />
              </Button>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
