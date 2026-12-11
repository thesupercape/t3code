import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import { buildPendingUserInputAnswers } from "@t3tools/client-runtime/state/pending-user-input";
import { derivePendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { CheckIcon, MessageCircleQuestionIcon, Volume2Icon, VolumeXIcon } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { cn, newMessageId } from "../../lib/utils";
import { readAloudController } from "../../speech/readAloud";
import { TextFieldSpeechControls, useTextFieldSpeech } from "../../speech/useTextFieldSpeech";
import { readThreadShell, useThreadProjection, useThreadShell } from "../../state/entities";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { Button } from "../ui/button";
import { Popover, PopoverPopup } from "../ui/popover";
import { askingPart, canAnswerFromSidebar } from "./answerPopover.logic";

const OPEN_DELAY_MS = 250;
const CLOSE_DELAY_MS = 400;
const SENT_NOTICE_MS = 600;
const READ_ALOUD_ID = "sidebar-answer";

interface Target {
  readonly key: string;
  readonly ref: ScopedThreadRef;
  readonly element: HTMLElement;
}

function eligibleRow(node: EventTarget | null): Target | null {
  if (!(node instanceof Element)) return null;
  const element = node.closest<HTMLElement>("[data-sidebar-row]");
  const key = element?.dataset.sidebarRow;
  const ref = key ? parseScopedThreadKey(key) : null;
  if (!element || !key || !ref) return null;
  const shell = readThreadShell(ref);
  return shell && canAnswerFromSidebar(shell) ? { key, ref, element } : null;
}

/**
 * One popover for the whole chat list. Resting the pointer on a chat that waits on her, or
 * focusing it with the keyboard, opens the question beside the row with a box to answer in.
 * The answer goes to that chat and the chat she has open stays open.
 */
export function SidebarAnswerPopover(props: {
  readonly containerRef: RefObject<HTMLElement | null>;
}) {
  const [target, setTarget] = useState<Target | null>(null);
  const hasText = useRef(false);
  const current = useRef<Target | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // The list's listeners and the popup's handlers share these; they touch only refs and the setter.
  const actions = useRef({ show: (_next: Target | null) => {}, scheduleClose: () => {} });
  const { containerRef } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens on the chat list's DOM node so rows need no handlers of their own
  useEffect(() => {
    const show = (next: Target | null) => {
      clearTimeout(timer.current);
      current.current = next;
      if (next === null) hasText.current = false;
      setTarget(next);
    };
    const scheduleClose = () => {
      clearTimeout(timer.current);
      // A started answer keeps the box open until she sends it or presses Escape.
      timer.current = setTimeout(() => {
        if (!hasText.current) show(null);
      }, CLOSE_DELAY_MS);
    };
    actions.current = { show, scheduleClose };
    const container = containerRef.current;
    if (!container) return;
    const consider = (event: Event, delay: number) => {
      const next = eligibleRow(event.target);
      const open = current.current;
      if (next === null) return;
      if (open?.key === next.key) {
        clearTimeout(timer.current);
        return;
      }
      if (open !== null && hasText.current) return;
      clearTimeout(timer.current);
      timer.current = setTimeout(() => show(next), delay);
    };
    const over = (event: PointerEvent) => {
      if (event.pointerType === "mouse") consider(event, OPEN_DELAY_MS);
    };
    const out = (event: PointerEvent) => {
      const row =
        event.target instanceof Element ? event.target.closest("[data-sidebar-row]") : null;
      if (!row || (event.relatedTarget instanceof Node && row.contains(event.relatedTarget)))
        return;
      scheduleClose();
    };
    const focus = (event: FocusEvent) => {
      if (event.target instanceof Element && event.target.matches(":focus-visible"))
        consider(event, 0);
    };
    container.addEventListener("pointerover", over);
    container.addEventListener("pointerout", out);
    container.addEventListener("focusin", focus);
    return () => {
      clearTimeout(timer.current);
      container.removeEventListener("pointerover", over);
      container.removeEventListener("pointerout", out);
      container.removeEventListener("focusin", focus);
    };
  }, [containerRef]);

  return (
    <Popover
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) actions.current.show(null);
      }}
    >
      {target ? (
        <PopoverPopup
          anchor={target.element}
          side="right"
          align="start"
          sideOffset={8}
          width="md"
          padding="compact"
          initialFocus={false}
          finalFocus={false}
          aria-label="Answer this chat"
          data-sidebar-answer={target.key}
          onPointerEnter={() => clearTimeout(timer.current)}
          onPointerLeave={() => actions.current.scheduleClose()}
        >
          <AnswerBody
            key={target.key}
            threadRef={target.ref}
            onTextChange={(text) => {
              hasText.current = text.trim().length > 0;
            }}
            onDone={() => actions.current.show(null)}
          />
        </PopoverPopup>
      ) : null}
    </Popover>
  );
}

function AnswerBody(props: {
  readonly threadRef: ScopedThreadRef;
  readonly onTextChange: (text: string) => void;
  readonly onDone: () => void;
}) {
  const { threadRef } = props;
  const shell = useThreadShell(threadRef);
  const projection = useThreadProjection(threadRef)?.projection ?? null;
  const pending = projection
    ? (derivePendingThreadRequests(projection).userInputs[0] ?? null)
    : null;
  const [text, setTextState] = useState("");
  const [step, setStep] = useState(0);
  const [drafts, setDrafts] = useState<
    Record<string, { customAnswer?: string; selectedOptionValues?: ReadonlyArray<string> }>
  >({});
  const [expanded, setExpanded] = useState(false);
  const [status, setStatus] = useState<"idle" | "sending" | "sent" | "failed">("idle");
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const setText = (next: string) => {
    setTextState(next);
    props.onTextChange(next);
  };
  const speech = useTextFieldSpeech({
    environmentId: threadRef.environmentId,
    projectId: shell?.projectId ?? null,
    ownerKey: `sidebar-answer:${threadRef.environmentId}:${threadRef.threadId}`,
    label: shell?.title ?? null,
    text,
    textareaRef,
    onTextChange: setText,
    disabled: status === "sending",
  });
  const readAloudSettings = useClientSettings((settings) => settings.readAloud);
  const reading = useSyncExternalStore(readAloudController.subscribe, () =>
    readAloudController.isReading(READ_ALOUD_ID),
  );
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const respond = useOrchestrationCommand(threadEnvironment.respondToUserInput, {
    reportFailure: false,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stops speech this box started when the box goes away
  useEffect(
    () => () => {
      if (readAloudController.isReading(READ_ALOUD_ID)) readAloudController.stop();
    },
    [],
  );

  // A structured question is answered one question at a time, through its own answer path.
  const structured = pending !== null && pending.responseMode !== "message" ? pending : null;
  const question = structured?.questions[Math.min(step, structured.questions.length - 1)] ?? null;
  const lastReply =
    projection?.messages.findLast((message) => message.role === "assistant" && !message.streaming)
      ?.text ?? "";
  const plainQuestion =
    pending?.questions.map((entry) => entry.question).join("\n\n") ||
    shell?.source.pendingRuntimeRequest?.text ||
    lastReply;
  const asking = askingPart(plainQuestion);
  const shownQuestion = question
    ? question.question
    : expanded
      ? plainQuestion.trim()
      : asking.text;
  // Until the chat's detail arrives, a waiting question could still be a structured one.
  const loading = projection === null && shell?.source.pendingRuntimeRequest?.kind === "user_input";
  const answerable = structured === null || structured.responseCapability !== "not_resumable";
  const selected = question ? (drafts[question.id]?.selectedOptionValues ?? []) : [];

  const finish = (ok: boolean) => {
    setStatus(ok ? "sent" : "failed");
    if (!ok) return;
    setText("");
    setTimeout(props.onDone, SENT_NOTICE_MS);
  };

  const submit = async (override?: {
    customAnswer?: string;
    selectedOptionValues?: ReadonlyArray<string>;
  }) => {
    if (status === "sending" || status === "sent" || !shell || loading) return;
    const typed = text.trim();
    if (structured && question) {
      const draft = override ?? {
        ...(selected.length > 0 ? { selectedOptionValues: selected } : {}),
        ...(typed ? { customAnswer: typed } : {}),
      };
      const next = { ...drafts, [question.id]: draft };
      if (step < structured.questions.length - 1) {
        if (buildPendingUserInputAnswers([question], next) === null) return;
        setDrafts(next);
        setStep(step + 1);
        setText("");
        return;
      }
      const answers = buildPendingUserInputAnswers(structured.questions, next);
      if (answers === null) return;
      setStatus("sending");
      const result = await respond({
        environmentId: threadRef.environmentId,
        input: { threadId: threadRef.threadId, requestId: structured.requestId, answers },
      });
      finish(result._tag === "Success");
      return;
    }
    if (!typed) return;
    setStatus("sending");
    const result = await startTurn({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        message: { messageId: newMessageId(), role: "user", text: typed, attachments: [] },
        runtimeMode: shell.runtimeMode,
        interactionMode: shell.interactionMode,
        // A running chat takes the answer after its current turn, as the composer does.
        dispatchMode: shell.runtime?.activeRunId ? "queue" : "auto",
      },
    });
    finish(result._tag === "Success");
  };

  const toggleRead = () => {
    if (reading) return readAloudController.stop();
    if (!shownQuestion) return;
    void readAloudController.start(
      READ_ALOUD_ID,
      shownQuestion,
      // Reading is asked for by the click, so a voice that is switched off falls back to the system voice.
      readAloudSettings.provider === "off"
        ? { ...readAloudSettings, provider: "system" }
        : readAloudSettings,
    );
  };

  return (
    <div className="flex flex-col gap-2 py-1">
      <div className="flex items-start gap-2">
        <MessageCircleQuestionIcon
          aria-hidden
          className="mt-0.5 size-4 shrink-0 text-info-foreground"
        />
        <div className="min-w-0 flex-1">
          <div className="truncate text-xs font-medium text-muted-foreground">
            {shell?.title}
            {structured && structured.questions.length > 1
              ? ` · question ${step + 1} of ${structured.questions.length}`
              : ""}
          </div>
          <p
            data-sidebar-answer-question
            className="max-h-48 overflow-y-auto text-sm leading-snug wrap-anywhere whitespace-pre-wrap text-foreground"
          >
            {shownQuestion ||
              (projection === null ? "Loading the question…" : "This chat is waiting on you.")}
          </p>
          {!question && asking.more ? (
            <button
              type="button"
              className="text-xs font-medium text-info-foreground hover:underline"
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? "Show less" : "Show more"}
            </button>
          ) : null}
        </div>
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label={reading ? "Stop reading" : "Read the question aloud"}
          title={reading ? "Stop reading" : "Read the question aloud"}
          onClick={toggleRead}
        >
          {reading ? <VolumeXIcon aria-hidden /> : <Volume2Icon aria-hidden />}
        </Button>
      </div>
      {question && question.options.length > 0 ? (
        <div className="flex flex-col gap-1" role="group" aria-label="Choices">
          {question.options.map((option) => {
            const value = option.value ?? option.label;
            const checked = selected.includes(value);
            return (
              <Button
                key={value}
                size="xs"
                variant={checked ? "secondary" : "outline"}
                aria-pressed={question.multiSelect ? checked : undefined}
                title={option.description}
                disabled={!answerable || status === "sending"}
                onClick={() => {
                  if (!question.multiSelect) return void submit({ selectedOptionValues: [value] });
                  setDrafts({
                    ...drafts,
                    [question.id]: {
                      selectedOptionValues: checked
                        ? selected.filter((entry) => entry !== value)
                        : [...selected, value],
                    },
                  });
                }}
              >
                <span className="min-w-0 truncate">{option.label}</span>
              </Button>
            );
          })}
        </div>
      ) : null}
      {answerable ? (
        question?.allowCustomAnswer === false ? null : (
          <div className="flex flex-wrap items-end gap-1.5">
            <textarea
              ref={textareaRef}
              rows={2}
              value={text}
              aria-label="Your answer"
              placeholder={
                question && question.options.length > 0 ? "Or type your answer" : "Type your answer"
              }
              disabled={status === "sending"}
              className="min-h-14 min-w-0 flex-1 resize-none rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              onChange={(event) => setText(event.target.value)}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing)
                  return;
                event.preventDefault();
                void submit();
              }}
            />
            <TextFieldSpeechControls speech={speech} disabled={status === "sending"} />
          </div>
        )
      ) : (
        <p className="text-xs text-muted-foreground">Open the chat to answer this one.</p>
      )}
      <div className="flex min-h-4 items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>Enter sends · Esc closes</span>
        <span
          role="status"
          className={cn(
            "flex items-center gap-1",
            status === "failed" && "text-destructive-foreground",
          )}
        >
          {status === "sent" ? (
            <>
              <CheckIcon aria-hidden className="size-3" /> Sent
            </>
          ) : status === "failed" ? (
            "Didn't send. Try again."
          ) : status === "sending" ? (
            "Sending…"
          ) : null}
        </span>
      </div>
    </div>
  );
}
