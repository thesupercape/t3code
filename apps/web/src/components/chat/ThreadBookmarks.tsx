import {
  createContext,
  use,
  useImperativeHandle,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import {
  MessageId,
  TurnItemId,
  type AssistantCitation,
  type BookmarkChange,
  type ResponseContextRecord,
  type ScopedThreadRef,
  type ThreadBookmark,
} from "@t3tools/contracts";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { replySourceLabel } from "@t3tools/shared/composerContextReferences";
import { splitsSurrogatePair } from "@t3tools/shared/assistantCitations";
import { useNavigate } from "@tanstack/react-router";
import { BookmarkIcon, PencilIcon, ReplyIcon, Trash2Icon } from "lucide-react";
import { useGT } from "gt-react";
import { captureAssistantMessageOpening } from "~/lib/assistantTextSelection";
import { openAssistantCitation, sideChatParentId } from "~/lib/assistantCitationNavigation";
import { observeResize } from "~/lib/observeResize";
import { responseContextRecord } from "~/lib/composerContextRecords";
import { readResponseSubagents, readThreadShell, useQuietThreadProjection } from "~/state/entities";
import { threadEnvironment } from "~/state/threads";
import { useOrchestrationCommand } from "~/state/use-orchestration-command";
import type { ChatMessage } from "~/types";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTitle, PopoverTrigger } from "../ui/popover";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";
import {
  resolveTimelineMinimapHeightStyle,
  resolveTimelineMinimapTopPercent,
} from "./MessagesTimeline.logic";
import type { TimelineMinimapItem } from "./timelineMinimapItems";

type Target = Pick<ChatMessage, "id" | "createdAt" | "text" | "runId" | "role">;
type Reply = (response: ResponseContextRecord) => boolean;

type BookmarkEditor = (mark: ThreadBookmark) => void;
type BookmarkState = {
  thread: ScopedThreadRef;
  marks: readonly ThreadBookmark[];
  reply: Reply;
};
const BookmarkContext = createContext<(BookmarkState & { edit: BookmarkEditor }) | null>(null);

function bookmarkCitation(thread: ScopedThreadRef, mark: ThreadBookmark): AssistantCitation {
  const { messageId, start, text, prefix, suffix } = mark;
  return {
    version: 1,
    ...thread,
    messageId,
    start,
    text,
    prefix,
    suffix,
    end: start + text.length,
  };
}

export function MessageActions({
  message,
  itemId,
  selected,
  dismiss,
}: {
  message: Target;
  itemId?: TurnItemId | undefined;
  selected?: AssistantCitation;
  dismiss?: () => void;
}) {
  const ctx = use(BookmarkContext);
  const gt = useGT();
  if (!ctx || message.role === "system") return null;
  const { thread, marks, reply, edit } = ctx;
  const existing = marks.find(
    (mark) =>
      mark.messageId === message.id &&
      (selected ? mark.start === selected.start : mark.start === 0),
  );
  const act = (button: HTMLElement, action: "reply" | "bookmark") => {
    const viewport = button.closest("[data-assistant-citation-viewport]");
    const source = viewport?.querySelector<HTMLElement>(
      `[data-assistant-citation-source="${CSS.escape(message.id)}"]`,
    );
    const range =
      selected ??
      captureAssistantMessageOpening(source ?? null, message.text.trim() || "(attachment)");
    if (!range) return;
    const normalized = range.text.replace(/\s+/g, " ");
    const shortened = normalized.slice(0, splitsSurrogatePair(normalized, 300) ? 299 : 300);
    const text = shortened.trim();
    if (!text) return;
    const leading = shortened.length - shortened.trimStart().length;
    const start = range.start + leading;
    const mark: ThreadBookmark = {
      role: message.role === "user" ? "user" : "assistant",
      messageId: message.id,
      createdAt: message.createdAt,
      turnId: message.runId,
      text,
      start,
      prefix: range.prefix,
      suffix: normalized.length > shortened.length ? "" : range.suffix,
    };
    if (action === "bookmark") edit(existing ?? mark);
    else if (
      !reply(
        responseContextRecord({
          citation: bookmarkCitation(thread, mark),
          source: { role: mark.role, turnId: mark.turnId, createdAt: mark.createdAt },
          itemId,
          subagents:
            itemId && mark.role === "assistant" ? readResponseSubagents(thread, itemId) : [],
        }),
      )
    )
      return;
    dismiss?.();
  };
  const replyLabel =
    message.role === "assistant" ? gt`Reply to this response` : gt`Reply to this message`;
  const bookmarkLabel = existing ? gt`Edit bookmark` : gt`Bookmark`;
  return (
    <>
      <Button
        type="button"
        size="icon-xs"
        variant="ghost-muted"
        title={replyLabel}
        aria-label={replyLabel}
        onClick={(event) => act(event.currentTarget, "reply")}
      >
        <ReplyIcon />
      </Button>
      <Button
        type="button"
        size="icon-xs"
        variant="ghost-muted"
        title={bookmarkLabel}
        aria-label={bookmarkLabel}
        onClick={(event) => act(event.currentTarget, "bookmark")}
      >
        <BookmarkIcon className={existing ? "fill-orla text-orla" : undefined} />
      </Button>
    </>
  );
}

export function assistantItemTarget(
  row: Extract<MessagesTimelineRow, { kind: "sent-message" | "proposed-plan" }>,
): Target {
  return {
    id: MessageId.make(row.id),
    role: "assistant",
    createdAt: row.createdAt,
    text: row.kind === "sent-message" ? row.text : row.proposedPlan.planMarkdown,
    runId: row.kind === "sent-message" ? row.runId : row.proposedPlan.runId,
  };
}

export function SelectionActions({
  rows,
  citation,
  dismiss,
}: {
  rows: readonly MessagesTimelineRow[];
  citation: AssistantCitation;
  dismiss: () => void;
}) {
  const row = rows.find((row) =>
    row.kind === "message"
      ? row.message.id === citation.messageId
      : (row.kind === "sent-message" || row.kind === "proposed-plan") &&
        row.id === citation.messageId,
  );
  if (row?.kind === "sent-message" || row?.kind === "proposed-plan")
    return (
      <MessageActions
        selected={citation}
        dismiss={dismiss}
        message={assistantItemTarget(row)}
        itemId={TurnItemId.make(row.id)}
      />
    );
  return row?.kind === "message" ? (
    <MessageActions
      selected={citation}
      dismiss={dismiss}
      message={row.message}
      itemId={row.projectedItem?.sourceItemId}
    />
  ) : null;
}

export function ThreadBookmarks({
  composerInset,
  thread,
  reply,
  children,
}: {
  composerInset: number;
  thread: ScopedThreadRef | null;
  reply: Reply | undefined;
  children: ReactNode;
}) {
  const projection = useQuietThreadProjection(thread);
  const editor = useRef<BookmarkEditor>(null);
  const value: BookmarkState | null =
    thread && reply
      ? {
          thread,
          reply,
          marks: projection?.projection.thread.bookmarks ?? [],
        }
      : null;
  // Only the editor resets on navigation. LegendList keeps its viewport across thread changes.
  return (
    <BookmarkContext value={value && { ...value, edit: (mark) => editor.current?.(mark) }}>
      {children}
      {value && (
        <BookmarkMenu
          key={scopedThreadKey(value.thread)}
          ref={editor}
          state={value}
          composerInset={composerInset}
        />
      )}
    </BookmarkContext>
  );
}

function BookmarkMenu({
  ref,
  state,
  composerInset,
}: {
  ref: Ref<BookmarkEditor>;
  state: BookmarkState;
  composerInset: number;
}) {
  const { thread, marks, reply } = state;
  const [editing, edit] = useState<ThreadBookmark | null>(null);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const navigate = useNavigate();
  const gt = useGT();
  const update = useOrchestrationCommand(
    threadEnvironment.updateMetadata,
    gt`Could not update bookmark`,
  );
  useImperativeHandle(
    ref,
    () => (mark: ThreadBookmark) => {
      edit(mark);
      setOpen(true);
    },
    [],
  );
  const close = () => {
    edit(null);
    setOpen(false);
  };
  const change = async (bookmark: BookmarkChange) => {
    setSaving(true);
    const result = await update({
      environmentId: thread.environmentId,
      input: { threadId: thread.threadId, bookmark },
    });
    setSaving(false);
    if (result._tag === "Success") edit(null);
  };
  const jump = (mark: ThreadBookmark) => {
    close();
    openAssistantCitation(
      navigate,
      bookmarkCitation(thread, mark),
      sideChatParentId(readThreadShell(thread)),
    );
  };
  return (
    <div className="absolute left-1 z-40" style={{ bottom: Math.max(12, composerInset + 4) }}>
      <Popover open={open} onOpenChange={(value) => (value ? setOpen(true) : close())}>
        <PopoverTrigger
          render={
            <Button
              type="button"
              size="icon-sm"
              variant="ghost-muted"
              title={gt`Bookmarks`}
              aria-label={gt`Bookmarks`}
            />
          }
        >
          <BookmarkIcon className={marks.length ? "fill-orla text-orla" : undefined} />
        </PopoverTrigger>
        <PopoverPopup width="md" side="top" align="start" padding="compact">
          <PopoverTitle>{editing ? gt`Bookmark` : gt`Bookmarks`}</PopoverTitle>
          {editing ? (
            <form
              key={editing.messageId + ":" + editing.start}
              className="mt-2 grid gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                const note = String(new FormData(event.currentTarget).get("note") ?? "").trim();
                void change({ save: { ...editing, note } });
              }}
            >
              <span className="line-clamp-2 text-xs text-muted-foreground">{editing.text}</span>
              <Input
                name="note"
                autoFocus
                maxLength={200}
                defaultValue={editing.note ?? ""}
                placeholder={gt`Optional note`}
                aria-label={gt`Optional note`}
              />
              <div className="flex justify-end gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={close}
                >{gt`Cancel`}</Button>
                <Button type="submit" size="sm" disabled={saving}>{gt`Save bookmark`}</Button>
              </div>
            </form>
          ) : (
            <div className="mt-2 max-h-[50dvh] overflow-y-auto">
              {!marks.length && (
                <p className="py-2 text-sm text-muted-foreground">{gt`No bookmarks in this thread yet.`}</p>
              )}
              {marks.map((mark) => (
                <div
                  key={mark.messageId + ":" + mark.start}
                  className="flex items-center gap-1 border-t border-border py-1"
                >
                  <button
                    type="button"
                    className="min-w-0 flex-1 cursor-pointer rounded-md px-1 py-1 text-left hover:bg-muted"
                    onClick={() => jump(mark)}
                  >
                    <span className="block truncate text-sm font-medium">
                      {mark.note || mark.text}
                    </span>
                    {mark.note && (
                      <span className="block truncate text-xs text-muted-foreground">
                        {mark.text}
                      </span>
                    )}
                    <span className="block truncate text-xs text-muted-foreground">
                      {replySourceLabel(mark)}
                    </span>
                  </button>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={gt`Reply to bookmark`}
                    title={gt`Reply to bookmark`}
                    onClick={() => {
                      if (
                        reply(
                          responseContextRecord({
                            citation: bookmarkCitation(thread, mark),
                            source: {
                              role: mark.role,
                              turnId: mark.turnId,
                              createdAt: mark.createdAt,
                            },
                            subagents: [],
                          }),
                        )
                      )
                        close();
                    }}
                  >
                    <ReplyIcon />
                  </Button>
                  <Button
                    type="button"
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={gt`Rename bookmark`}
                    title={gt`Rename bookmark`}
                    onClick={() => edit(mark)}
                  >
                    <PencilIcon />
                  </Button>
                  <Button
                    type="button"
                    disabled={saving}
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={gt`Remove bookmark`}
                    title={gt`Remove bookmark`}
                    onClick={() =>
                      void change({ remove: { messageId: mark.messageId, start: mark.start } })
                    }
                  >
                    <Trash2Icon />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </PopoverPopup>
      </Popover>
    </div>
  );
}

export function BookmarkRail({
  items,
  rows,
  left,
}: {
  items: readonly TimelineMinimapItem[];
  rows: readonly MessagesTimelineRow[];
  left: number;
}) {
  const ctx = use(BookmarkContext);
  const navigate = useNavigate();
  const gt = useGT();
  const [height, setHeight] = useState(0);
  if (!ctx?.marks.length) return null;
  const { thread, marks } = ctx;
  const turns = new Map<string, number>();
  let turn = 0;
  for (const [index, row] of rows.entries()) {
    if (items[turn + 1]?.rowIndex === index) turn++;
    if (row.kind === "message") turns.set(row.message.id, turn);
    if (row.kind === "sent-message" || row.kind === "proposed-plan") turns.set(row.id, turn);
  }
  const ordered = marks
    .map((mark) => ({ mark, turn: turns.get(mark.messageId) ?? 0 }))
    .toSorted((a, b) => a.turn - b.turn || a.mark.start - b.mark.start);
  // Leave room for each touch target, including two passages from the same turn.
  const gap = Math.min(24, height / Math.max(1, marks.length - 1));
  const positions: number[] = [];
  for (const [index, entry] of ordered.entries()) {
    const desired = (resolveTimelineMinimapTopPercent(entry.turn, items.length) / 100) * height;
    const minimum = (positions.at(-1) ?? -gap) + gap;
    const maximum = height - (marks.length - index - 1) * gap;
    positions.push(Math.min(Math.max(desired, minimum), maximum));
  }
  return (
    <div className="pointer-events-none absolute bottom-0 left-0 top-[calc(-1*var(--chat-header-height,0px))] z-40">
      <div
        className="absolute top-1/2 -translate-y-1/2"
        ref={(node) => {
          if (!node) return;
          return observeResize(node, ([entry]) => {
            if (entry) setHeight(entry.contentRect.height);
          });
        }}
        style={{
          left,
          height: resolveTimelineMinimapHeightStyle(items.length),
          minHeight: `min(65%, ${(marks.length - 1) * 24}px)`,
        }}
      >
        {ordered.map(({ mark }, index) => {
          const label = gt`Jump to bookmark: ${{ text: mark.note || mark.text }}`;
          return (
            <SharedTooltipTrigger
              key={mark.messageId + ":" + mark.start}
              label={label}
              side="right"
              render={
                <button
                  type="button"
                  aria-label={label}
                  className="pointer-events-auto absolute flex size-4 -translate-y-1/2 cursor-pointer touch-manipulation items-center justify-center text-orla-ink hover:scale-125 pointer-coarse:size-6 dark:text-orla"
                  style={{ top: positions[index], left: 0 }}
                  onClick={() =>
                    openAssistantCitation(
                      navigate,
                      bookmarkCitation(thread, mark),
                      sideChatParentId(readThreadShell(thread)),
                    )
                  }
                />
              }
            >
              <BookmarkIcon className="size-3.5 fill-current drop-shadow-sm pointer-coarse:size-4" />
            </SharedTooltipTrigger>
          );
        })}
      </div>
    </div>
  );
}
