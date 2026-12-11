import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import { buildPendingUserInputAnswers } from "@t3tools/client-runtime/state/pending-user-input";
import { derivePendingThreadRequests } from "@t3tools/client-runtime/state/thread-requests";
import type { ScopedThreadRef } from "@t3tools/contracts";
import {
  CheckIcon,
  LockIcon,
  MessageCircleQuestionIcon,
  SendIcon,
  Volume2Icon,
  VolumeXIcon,
} from "lucide-react";
import { T, useGT } from "gt-react";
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
import { askingPart, canAnswerFromSidebar, resolveAnswerMode } from "./answerPopover.logic";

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
  const gt = useGT();
  // Work in the box (text, a choice, dictation, a send) and focus inside it both keep it open.
  const holding = useRef(false);
  const focusInside = useRef(false);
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
      if (next === null) {
        holding.current = false;
        focusInside.current = false;
      }
      setTarget(next);
    };
    const scheduleClose = () => {
      clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        if (!holding.current && !focusInside.current) show(null);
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
      if (open !== null && (holding.current || focusInside.current)) return;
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
    // Tabbing on past a waiting chat lets the box go, unless she moved into it.
    const blur = () => {
      if (current.current !== null) scheduleClose();
    };
    container.addEventListener("pointerover", over);
    container.addEventListener("pointerout", out);
    container.addEventListener("focusin", focus);
    container.addEventListener("focusout", blur);
    return () => {
      clearTimeout(timer.current);
      container.removeEventListener("pointerover", over);
      container.removeEventListener("pointerout", out);
      container.removeEventListener("focusin", focus);
      container.removeEventListener("focusout", blur);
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
          aria-label={gt`Answer this chat`}
          data-sidebar-answer={target.key}
          onPointerEnter={() => clearTimeout(timer.current)}
          onPointerLeave={() => actions.current.scheduleClose()}
          onFocusCapture={() => {
            focusInside.current = true;
            clearTimeout(timer.current);
          }}
          onBlurCapture={(event) => {
            if (
              event.relatedTarget instanceof Node &&
              event.currentTarget.contains(event.relatedTarget)
            )
              return;
            focusInside.current = false;
            actions.current.scheduleClose();
          }}
        >
          <AnswerBody
            key={target.key}
            threadRef={target.ref}
            onHoldChange={(hold) => {
              holding.current = hold;
            }}
            onDone={() => {
              // A slow "Sent" notice must not close the box of a chat she moved on to.
              if (current.current?.key === target.key) actions.current.show(null);
            }}
          />
        </PopoverPopup>
      ) : null}
    </Popover>
  );
}

function AnswerBody(props: {
  readonly threadRef: ScopedThreadRef;
  readonly onHoldChange: (hold: boolean) => void;
  readonly onDone: () => void;
}) {
  const { threadRef } = props;
  const gt = useGT();
  const shell = useThreadShell(threadRef);
  const projection = useThreadProjection(threadRef)?.projection ?? null;
  const request = shell?.source.pendingRuntimeRequest ?? null;
  const pending =
    projection && request
      ? (derivePendingThreadRequests(projection).userInputs.find(
          (input) => input.requestId === request.id,
        ) ?? null)
      : null;
  const mode = resolveAnswerMode({
    request,
    detailLoaded: projection !== null,
    describedQuestion: pending !== null,
    answerable: pending?.responseCapability !== "not_resumable",
  });
  // What she is answering. A draft belongs to the question it was started on and to no other.
  const subject = mode === "question" && pending ? pending.requestId : mode;
  const [text, setText] = useState("");
  const [step, setStep] = useState(0);
  const [drafts, setDrafts] = useState<
    Record<string, { customAnswer?: string; selectedOptionValues?: ReadonlyArray<string> }>
  >({});
  const [startedOn, setStartedOn] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [status, setStatus] = useState<"idle" | "sending" | "sent" | "failed" | "changed">("idle");
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const doneTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  // One id per answer, so a retry after an uncertain send cannot post it twice.
  const messageId = useRef(newMessageId());
  const begin = () => {
    if (startedOn === null) setStartedOn(subject);
    if (status === "failed" || status === "changed") setStatus("idle");
  };
  const speech = useTextFieldSpeech({
    environmentId: threadRef.environmentId,
    projectId: shell?.projectId ?? null,
    ownerKey: `sidebar-answer:${threadRef.environmentId}:${threadRef.threadId}`,
    label: shell?.title ?? null,
    text,
    textareaRef,
    onTextChange: (next) => {
      begin();
      setText(next);
    },
    disabled: status === "sending",
  });
  const dictating = (speech.state?.phase ?? "idle") !== "idle";
  const hold =
    status === "sending" ||
    dictating ||
    text.trim().length > 0 ||
    Object.values(drafts).some((draft) => (draft.selectedOptionValues?.length ?? 0) > 0);
  const { onHoldChange } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the list's close timer whether this box holds unfinished work
  useEffect(() => {
    onHoldChange(hold);
  }, [hold, onHoldChange]);
  const readAloudSettings = useClientSettings((settings) => settings.readAloud);
  const reading = useSyncExternalStore(readAloudController.subscribe, () =>
    readAloudController.isReading(READ_ALOUD_ID),
  );
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const respond = useOrchestrationCommand(threadEnvironment.respondToUserInput, {
    reportFailure: false,
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stops the speech and the close timer this box started when the box goes away
  useEffect(
    () => () => {
      clearTimeout(doneTimer.current);
      if (readAloudController.isReading(READ_ALOUD_ID)) readAloudController.stop();
    },
    [],
  );

  const questions = mode === "question" && pending ? pending.questions : [];
  const question = questions[Math.min(step, Math.max(0, questions.length - 1))] ?? null;
  const lastReply =
    projection?.messages.findLast((message) => message.role === "assistant" && !message.streaming)
      ?.text ?? "";
  const plainQuestion = request?.text || lastReply;
  const asking = askingPart(plainQuestion);
  const shownQuestion = question
    ? question.question
    : mode === "private"
      ? ""
      : expanded
        ? plainQuestion.trim()
        : asking.text;
  const selected = question ? (drafts[question.id]?.selectedOptionValues ?? []) : [];
  const hasField =
    mode === "message" || (question !== null && question.allowCustomAnswer !== false);
  const canAnswer = mode === "message" || mode === "question";
  const lastStep = question === null || step >= questions.length - 1;
  const ready = text.trim().length > 0 || selected.length > 0;

  const finish = (ok: boolean) => {
    setStatus(ok ? "sent" : "failed");
    if (!ok) return;
    setText("");
    setDrafts({});
    doneTimer.current = setTimeout(props.onDone, SENT_NOTICE_MS);
  };

  const submit = async () => {
    if (status === "sending" || status === "sent" || !shell || !canAnswer) return;
    // The question was answered or replaced elsewhere: nothing typed for it goes anywhere else.
    if (startedOn !== null && startedOn !== subject) {
      setText("");
      setDrafts({});
      setStep(0);
      setStartedOn(null);
      setStatus("changed");
      return;
    }
    const typed = text.trim();
    if (mode === "question" && pending && question) {
      const next = {
        ...drafts,
        [question.id]: {
          ...(selected.length > 0 ? { selectedOptionValues: selected } : {}),
          ...(typed ? { customAnswer: typed } : {}),
        },
      };
      if (!lastStep) {
        if (buildPendingUserInputAnswers([question], next) === null) return;
        setDrafts(next);
        setStep(step + 1);
        setText("");
        return;
      }
      const answers = buildPendingUserInputAnswers(pending.questions, next);
      if (answers === null) return;
      setStatus("sending");
      const result = await respond({
        environmentId: threadRef.environmentId,
        input: { threadId: threadRef.threadId, requestId: pending.requestId, answers },
      });
      finish(result._tag === "Success");
      return;
    }
    if (mode !== "message" || !typed) return;
    setStatus("sending");
    const result = await startTurn({
      environmentId: threadRef.environmentId,
      input: {
        threadId: threadRef.threadId,
        message: { messageId: messageId.current, role: "user", text: typed, attachments: [] },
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
    <div className="flex flex-col gap-2 py-1" data-answer-mode={mode}>
      <div className="flex items-start gap-2">
        {mode === "private" ? (
          <LockIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
        ) : (
          <MessageCircleQuestionIcon
            aria-hidden
            className="mt-0.5 size-4 shrink-0 text-info-foreground"
          />
        )}
        <div className="min-w-0 flex-1">
          <div className="truncate text-xs font-medium text-muted-foreground">
            {questions.length > 1
              ? gt`${{ title: shell?.title ?? "" }} · question ${{ current: step + 1 }} of ${{ total: questions.length }}`
              : shell?.title}
          </div>
          <p
            data-sidebar-answer-question
            className="max-h-48 overflow-y-auto text-sm leading-snug wrap-anywhere whitespace-pre-wrap text-foreground"
          >
            {mode === "private"
              ? gt`This chat is asking for something private, like a password or a sign-in. Open the chat and answer it there, where it stays protected.`
              : shownQuestion ||
                (mode === "loading" ? gt`Loading the question…` : gt`This chat is waiting on you.`)}
          </p>
          {!question && mode !== "private" && asking.more ? (
            <button
              type="button"
              className="text-xs font-medium text-info-foreground hover:underline"
              onClick={() => setExpanded(!expanded)}
            >
              {expanded ? gt`Show less` : gt`Show more`}
            </button>
          ) : null}
        </div>
        {mode === "private" ? null : (
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={reading ? gt`Stop reading` : gt`Read the question aloud`}
            title={reading ? gt`Stop reading` : gt`Read the question aloud`}
            onClick={toggleRead}
          >
            {reading ? <VolumeXIcon aria-hidden /> : <Volume2Icon aria-hidden />}
          </Button>
        )}
      </div>
      {question && question.options.length > 0 ? (
        <div className="flex flex-col gap-1" role="group" aria-label={gt`Choices`}>
          {question.options.map((option) => {
            const value = option.value ?? option.label;
            const checked = selected.includes(value);
            return (
              <Button
                key={value}
                size="xs"
                variant={checked ? "secondary" : "outline"}
                aria-pressed={checked}
                title={option.description}
                disabled={status === "sending"}
                // Picking a choice only marks it; Send is what answers.
                onClick={() => {
                  begin();
                  setDrafts({
                    ...drafts,
                    [question.id]: {
                      selectedOptionValues: checked
                        ? selected.filter((entry) => entry !== value)
                        : question.multiSelect
                          ? [...selected, value]
                          : [value],
                    },
                  });
                }}
              >
                {checked ? <CheckIcon aria-hidden /> : null}
                <span className="min-w-0 truncate">{option.label}</span>
              </Button>
            );
          })}
        </div>
      ) : null}
      {canAnswer ? (
        <div className="flex flex-wrap items-end gap-1.5">
          {hasField ? (
            <textarea
              ref={textareaRef}
              rows={2}
              value={text}
              aria-label={gt`Your answer`}
              placeholder={
                question && question.options.length > 0
                  ? gt`Or type your answer`
                  : gt`Type your answer`
              }
              disabled={status === "sending"}
              className="min-h-14 min-w-0 flex-1 resize-none rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
              onChange={(event) => {
                begin();
                setText(event.target.value);
              }}
              onKeyDown={(event) => {
                if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing)
                  return;
                event.preventDefault();
                void submit();
              }}
            />
          ) : (
            <span className="flex-1" />
          )}
          {hasField ? (
            <TextFieldSpeechControls speech={speech} disabled={status === "sending"} />
          ) : null}
          <Button
            size="xs"
            aria-label={lastStep ? gt`Send answer` : gt`Next question`}
            disabled={!ready || status === "sending" || status === "sent"}
            onClick={() => void submit()}
          >
            {lastStep ? <SendIcon aria-hidden /> : null}
            {lastStep ? gt`Send` : gt`Next`}
          </Button>
        </div>
      ) : mode === "open-chat" ? (
        <p className="text-xs text-muted-foreground">
          <T>Open the chat to answer this one.</T>
        </p>
      ) : null}
      <div className="flex min-h-4 items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>{canAnswer ? gt`Enter sends · Esc closes` : gt`Esc closes`}</span>
        <span
          role="status"
          className={cn(
            "flex items-center gap-1",
            status === "failed" && "text-destructive-foreground",
          )}
        >
          {status === "sent" ? (
            <>
              <CheckIcon aria-hidden className="size-3" /> <T>Sent</T>
            </>
          ) : status === "failed" ? (
            gt`Didn't send. Try again.`
          ) : status === "changed" ? (
            gt`This question changed. Read it again.`
          ) : status === "sending" ? (
            gt`Sending…`
          ) : null}
        </span>
      </div>
    </div>
  );
}
