import type { MessageId, ThreadReadingBookmark } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { BookmarkIcon, PlusIcon, XIcon } from "lucide-react";
import {
  Fragment,
  createContext,
  startTransition,
  use,
  useEffect,
  useLayoutEffect,
  useOptimistic,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { observeResize } from "~/lib/observeResize";
import { cn, randomUUID } from "~/lib/utils";
import { MessageTime } from "./TimelineRowParts";
import { ComposerEmojiPicker } from "./ComposerEmojiPicker";
import { Button } from "../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { composerFloatingLayerProps } from "./composerEventScope";
import {
  ReadingBookmarksSchema,
  addReadingBookmark,
  findReadingBlock,
  findReadingBookmarkAt,
  mergeReadingBookmarks,
  readingBlockFromTarget,
  readingBookmarkStorageKey,
  removeReadingBookmark,
  type ReadingBookmark,
  type ReadingSpotCapture,
} from "./readingBookmark.logic";

interface ReadingBookmarkTimeline {
  capture: (rowId?: string, block?: HTMLElement) => ReadingSpotCapture | null;
  jump: (bookmark: ReadingBookmark) => void;
}

const NO_BOOKMARKS: ReadonlyArray<ReadingBookmark> = [];

export const ReadingBookmarkContext = createContext<{
  threadKey: string;
  bookmarks: ReadonlyArray<ReadingBookmark>;
  timeline: React.RefObject<ReadingBookmarkTimeline | null>;
  /** Saves where she is reading, a row's top, or one block. A place saved twice keeps one bookmark. */
  add: (rowId?: string, block?: HTMLElement) => void;
  remove: (id: string) => void;
  clear: () => void;
  saved: boolean;
} | null>(null);

export function ReadingBookmarkProvider({
  threadKey,
  synced,
  children,
}: {
  threadKey: string;
  synced?:
    | {
        marks: readonly ThreadReadingBookmark[];
        remove: (ids: readonly MessageId[]) => void | Promise<void>;
      }
    | undefined;
  children: ReactNode;
}) {
  const [stored, setStored] = useLocalStorage(
    readingBookmarkStorageKey(threadKey),
    null,
    ReadingBookmarksSchema,
  );
  const [syncedMarks, hideSynced] = useOptimistic(
    synced?.marks,
    (marks, removed: ThreadReadingBookmark) => marks?.filter((mark) => mark !== removed),
  );
  const bookmarks = mergeReadingBookmarks(stored ?? NO_BOOKMARKS, syncedMarks);
  const timeline = useRef<ReadingBookmarkTimeline>(null);
  const [feedback, setFeedback] = useState<{ threadKey: string } | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Owns the timer for the brief save confirmation.
  useEffect(() => {
    if (!feedback) return;
    const timer = window.setTimeout(() => setFeedback(null), 1200);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  return (
    <ReadingBookmarkContext
      value={{
        threadKey,
        bookmarks,
        timeline,
        saved: bookmarks.length > 0 && feedback?.threadKey === threadKey,
        add: (rowId, block) => {
          const spot = timeline.current?.capture(rowId, block);
          if (!spot || findReadingBookmarkAt(bookmarks, spot)?.synced) return;
          const saved = { id: randomUUID(), createdAt: Date.now() };
          setStored((current) => addReadingBookmark(current ?? NO_BOOKMARKS, spot, saved));
          setFeedback({ threadKey });
        },
        remove: (id) => {
          const mark = bookmarks.find((bookmark) => bookmark.id === id)?.synced;
          setFeedback(null);
          if (mark) {
            startTransition(async () => {
              hideSynced(mark);
              await synced?.remove([mark.messageId]);
            });
            if (!stored?.some((bookmark) => bookmark.id === id)) return;
          }
          setStored((current) => {
            const next = removeReadingBookmark(current ?? NO_BOOKMARKS, id);
            return next.length === 0 ? null : next;
          });
        },
        clear: () => {
          if (synced?.marks.length) synced.remove(synced.marks.map((mark) => mark.messageId));
          setStored(null);
          setFeedback(null);
        },
      }}
    >
      {children}
    </ReadingBookmarkContext>
  );
}

export function ComposerEmojiAndBookmark(props: React.ComponentProps<typeof ComposerEmojiPicker>) {
  return (
    <>
      <ComposerEmojiPicker {...props} />
      <ComposerReadingBookmark />
    </>
  );
}

function ComposerReadingBookmark() {
  const gt = useGT();
  const reading = use(ReadingBookmarkContext);
  const [open, setOpen] = useState(false);
  const jumped = useRef(false);
  if (!reading) return null;
  const { bookmarks, timeline, add, remove, clear, saved } = reading;
  const count = bookmarks.length;
  const saveLabel = gt`Bookmark where you left off`;
  const listLabel = gt`Bookmarks`;
  const savedLabel = gt`Bookmarked`;
  const savedSpot = gt`Saved spot`;

  return (
    <div className="relative flex shrink-0 items-center" data-reading-bookmark-controls="">
      {count === 0 ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                aria-label={saveLabel}
                variant="ghost-muted"
                size="icon-sm"
                onClick={() => add()}
              >
                <BookmarkIcon aria-hidden="true" />
              </Button>
            }
          />
          <TooltipPopup>{saveLabel}</TooltipPopup>
        </Tooltip>
      ) : (
        <Popover
          open={open}
          onOpenChange={(nextOpen) => {
            if (nextOpen) jumped.current = false;
            setOpen(nextOpen);
          }}
        >
          <Tooltip>
            <TooltipTrigger
              render={
                <PopoverTrigger
                  render={
                    <Button
                      variant="reading-bookmark"
                      size="sm-pill"
                      data-saved={saved ? "" : undefined}
                    />
                  }
                  aria-label={gt`Bookmarks (${{ count }})`}
                >
                  <BookmarkIcon aria-hidden="true" />
                  <span className="hidden @min-[31rem]/composer-surface:inline">{listLabel}</span>
                  <span
                    aria-hidden="true"
                    className="rounded-full bg-orla/20 px-1.5 text-2xs font-semibold tabular-nums dark:bg-orla/30"
                  >
                    {count}
                  </span>
                </PopoverTrigger>
              }
            />
            <TooltipPopup>{listLabel}</TooltipPopup>
          </Tooltip>
          <PopoverPopup
            aria-label={listLabel}
            {...composerFloatingLayerProps}
            side="top"
            align="start"
            width="md"
            padding="none"
            // After a jump she is reading the timeline, so focus stays off the button.
            finalFocus={() => !jumped.current}
          >
            <div className="flex flex-col" data-reading-bookmark-list="">
              <ul role="list" className="flex max-h-64 flex-col gap-0.5 overflow-y-auto p-1.5">
                {bookmarks.map((bookmark) => {
                  const name = bookmark.label || savedSpot;
                  return (
                    <li key={bookmark.id} className="group/bookmark flex items-center gap-0.5">
                      <button
                        type="button"
                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm text-foreground hover:bg-orla/10 focus-visible:ring-2 focus-visible:ring-orla/60 focus-visible:outline-none focus-visible:ring-inset"
                        onClick={() => {
                          jumped.current = true;
                          setOpen(false);
                          timeline.current?.jump(bookmark);
                        }}
                      >
                        <BookmarkIcon
                          aria-hidden="true"
                          className="size-3.5 shrink-0 fill-current text-orla-ink dark:text-orla-glow"
                        />
                        <span className="min-w-0 flex-1 truncate" dir="auto">
                          {name}
                          {bookmark.synced?.note && (
                            <span className="block whitespace-normal wrap-anywhere text-xs text-muted-foreground">
                              {bookmark.synced.note}
                            </span>
                          )}
                        </span>
                      </button>
                      <Button
                        aria-label={gt`Remove bookmark: ${{ name }}`}
                        title={gt`Remove bookmark`}
                        variant="ghost-muted"
                        size="icon-xs"
                        className="shrink-0"
                        onClick={() => {
                          if (count === 1) setOpen(false);
                          remove(bookmark.id);
                        }}
                      >
                        <XIcon aria-hidden="true" />
                      </Button>
                    </li>
                  );
                })}
              </ul>
              <div className="flex items-center justify-between gap-2 border-t border-border/60 px-1.5 py-1.5">
                <Button variant="ghost" size="xs" onClick={() => add()}>
                  <PlusIcon aria-hidden="true" />
                  {gt`Bookmark here`}
                </Button>
                <Button
                  variant="ghost-muted"
                  size="xs"
                  onClick={() => {
                    setOpen(false);
                    clear();
                  }}
                >
                  {gt`Clear all`}
                </Button>
              </div>
            </div>
          </PopoverPopup>
        </Popover>
      )}
      <span
        role="status"
        className={
          saved
            ? "pointer-events-none absolute bottom-full start-0 z-10 mb-1 rounded-md bg-popover px-2 py-1 text-xs whitespace-nowrap text-orla-ink shadow-sm dark:text-orla-glow"
            : "sr-only"
        }
      >
        {saved ? savedLabel : null}
      </span>
    </div>
  );
}

function ReadingBookmarkMarker({
  id,
  createdAt,
  top,
  fallback,
  block,
  onClear,
}: {
  id: string;
  createdAt: string | null;
  top?: number | undefined;
  fallback?: boolean;
  block?: boolean;
  onClear: () => void;
}) {
  const gt = useGT();
  return (
    <div
      data-reading-bookmark-marker=""
      data-reading-bookmark-id={id}
      data-reading-bookmark-block-marker={block ? "" : undefined}
      className={cn(
        "@container/mark pointer-events-none z-10 flex h-8 justify-center border-t-3 border-orla select-none",
        top === undefined ? "relative" : "absolute inset-x-0",
        block && "chat-content-lane",
        fallback && "group-has-[[data-reading-bookmark-block-marker]]/reading-frame:hidden",
      )}
      style={top === undefined ? undefined : { top: `min(${top}px, 100%)` }}
    >
      <span className="pointer-events-auto flex min-h-6 max-w-[calc(100%-3rem)] items-center gap-1 self-start rounded-b-xl bg-orla-ink ps-3 pe-1 text-xs leading-tight font-semibold whitespace-nowrap text-white">
        <span className="flex min-w-0 flex-col items-center leading-none @min-[23rem]/mark:flex-row @min-[23rem]/mark:gap-2">
          <span>{gt`Left off here`}</span>
          <MessageTime createdAt={createdAt} />
        </span>
        <Button
          aria-label={gt`Clear reading bookmark`}
          title={gt`Clear bookmark`}
          variant="ghost-muted"
          size="icon-micro"
          onClick={onClear}
        >
          <XIcon aria-hidden="true" className="text-white [button:hover_&]:text-foreground" />
        </Button>
      </span>
    </div>
  );
}

function ReadingBookmarkToggle({
  active,
  block,
  onToggle,
}: {
  active: boolean;
  block?: { id: string | undefined; onFocus: () => void };
  onToggle: () => void;
}) {
  const gt = useGT();
  const label = active ? gt`Remove bookmark` : block ? gt`Bookmark this line` : gt`Bookmark here`;
  return (
    <Button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      data-reading-bookmark-toggle={block?.id}
      variant="ghost-muted"
      size="icon-micro"
      onFocus={block?.onFocus}
      onClick={onToggle}
    >
      <BookmarkIcon aria-hidden="true" className={cn("size-4", active && "fill-orla text-orla")} />
    </Button>
  );
}

export function ReadingBookmarkRow({
  rowId,
  createdAt,
  canBookmark,
}: {
  rowId: string;
  createdAt: string | null;
  canBookmark: boolean;
}) {
  const reading = use(ReadingBookmarkContext);
  if (!reading) return null;
  const { bookmarks, add, remove } = reading;
  const matches = bookmarks.filter((bookmark) => bookmark.rowId === rowId);
  const isBookmarked = matches.length > 0;
  return (
    <>
      {matches.map((bookmark) => (
        <ReadingBookmarkMarker
          key={bookmark.id}
          id={bookmark.id}
          createdAt={createdAt}
          top={bookmark.block || bookmark.offset !== 0 ? bookmark.offset : undefined}
          fallback={!!bookmark.block}
          onClear={() => remove(bookmark.id)}
        />
      ))}
      {canBookmark ? (
        <span
          className={cn(
            "absolute end-0 top-0 z-20 flex rounded-sm bg-background/90",
            isBookmarked
              ? "pointer-events-auto opacity-100"
              : "pointer-events-none opacity-0 group-hover/reading-row:pointer-events-auto group-hover/reading-row:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100",
          )}
        >
          <ReadingBookmarkToggle
            active={isBookmarked}
            onToggle={() => {
              if (!isBookmarked) return add(rowId);
              for (const bookmark of matches) remove(bookmark.id);
            }}
          />
        </span>
      ) : null}
    </>
  );
}

// Keep the focused button mounted when a hover target becomes a saved block, including after reflow.
const blockKeys = new WeakMap<HTMLElement, string>();

interface BlockPosition {
  key: string;
  element: HTMLElement;
  top: number;
  left: number;
  gutter: number;
}

export const READING_BOOKMARK_GUTTER = 20;

function blockPosition(element: HTMLElement | null, frame: HTMLElement): BlockPosition | null {
  if (!element?.isConnected || element.closest("[hidden]")) return null;
  const rect = element.getBoundingClientRect();
  const fold = element.closest("[data-thread-find-fold]");
  if (!rect.width || (fold && rect.top >= fold.getBoundingClientRect().bottom)) return null;
  const innerScroll = element.closest("[data-reading-bookmark-scroll]");
  if (innerScroll) {
    const clip = innerScroll.getBoundingClientRect();
    if (rect.top < clip.top || rect.top >= clip.bottom) return null;
  }
  const frameRect = frame.getBoundingClientRect();
  const body = element.closest("[data-reading-bookmark-body]")!.getBoundingClientRect();
  const viewport = frame.closest<HTMLElement>(".messages-timeline-scroll");
  const viewportLeft = viewport
    ? viewport.getBoundingClientRect().left + viewport.clientLeft
    : frameRect.left;
  let key = blockKeys.get(element);
  if (!key) {
    key = randomUUID();
    blockKeys.set(element, key);
  }
  return {
    key,
    element,
    top: rect.top - frameRect.top,
    left: rect.left - frameRect.left,
    gutter:
      Math.max(0, viewportLeft, frameRect.left, body.left - READING_BOOKMARK_GUTTER) -
      frameRect.left,
  };
}

function sameBlockPosition(before: BlockPosition | null, after: BlockPosition | null) {
  return (
    before?.element === after?.element &&
    before?.top === after?.top &&
    before?.left === after?.left &&
    before?.gutter === after?.gutter
  );
}

interface BlockMarker extends BlockPosition {
  id: string;
}

const NO_MARKERS: ReadonlyArray<BlockMarker> = [];

function sameBlockMarkers(before: ReadonlyArray<BlockMarker>, after: ReadonlyArray<BlockMarker>) {
  return (
    before.length === after.length &&
    before.every(
      (marker, index) => marker.id === after[index]?.id && sameBlockPosition(marker, after[index]),
    )
  );
}

export function ReadingBookmarkBlocks({
  rowId,
  createdAt,
}: {
  rowId: string;
  createdAt: string | null;
}) {
  const reading = use(ReadingBookmarkContext);
  const overlayRef = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState<HTMLElement | null>(null);
  const [action, setAction] = useState<BlockPosition | null>(null);
  const [markers, setMarkers] = useState(NO_MARKERS);
  const pinned = (reading?.bookmarks ?? []).flatMap((bookmark) =>
    bookmark.rowId === rowId && bookmark.block ? [{ id: bookmark.id, block: bookmark.block }] : [],
  );
  const pinnedKey = pinned.length > 0 ? JSON.stringify(pinned) : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Delegates hover across static Markdown without mounting controls in each block.
  useEffect(() => {
    const overlay = overlayRef.current;
    const frame = overlay?.parentElement;
    if (!frame || !overlay) return;
    const hover = (event: PointerEvent) => {
      if (event.target instanceof Node && overlay.contains(event.target)) return;
      setHovered(readingBlockFromTarget(event.target));
    };
    const leave = (event: PointerEvent) => {
      if (event.pointerType !== "touch") setHovered(null);
    };
    frame.addEventListener("pointerover", hover);
    frame.addEventListener("pointerleave", leave);
    return () => {
      frame.removeEventListener("pointerover", hover);
      frame.removeEventListener("pointerleave", leave);
    };
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps absolute controls aligned while the Markdown reflows or streams.
  useLayoutEffect(() => {
    const frame = overlayRef.current?.parentElement;
    if (!frame || (!hovered && !pinnedKey)) return;
    const row = frame.querySelector<HTMLElement>(`[data-timeline-row-id="${CSS.escape(rowId)}"]`);
    if (!row) return;
    const saved: typeof pinned = pinnedKey ? JSON.parse(pinnedKey) : [];
    const resolve = () =>
      saved.map(({ id, block }) => ({ id, element: findReadingBlock(row, block) }));
    let targets = resolve();
    const reserveSpace = (enabled: boolean) => {
      for (const { element } of targets) {
        element?.toggleAttribute("data-reading-bookmark-space", enabled);
      }
    };
    reserveSpace(true);
    const update = () => {
      const nextAction = blockPosition(hovered, frame);
      const nextMarkers = targets.flatMap(({ id, element }) => {
        const position = blockPosition(element, frame);
        return position ? [{ ...position, id }] : [];
      });
      setAction((previous) => (sameBlockPosition(previous, nextAction) ? previous : nextAction));
      setMarkers((previous) => (sameBlockMarkers(previous, nextMarkers) ? previous : nextMarkers));
    };
    const stopResize = observeResize(hovered ? [row, hovered] : row, update);
    const observer = new MutationObserver(() => {
      reserveSpace(false);
      targets = resolve();
      reserveSpace(true);
      update();
    });
    observer.observe(row, {
      childList: true,
      characterData: true,
      subtree: true,
      attributes: true,
      attributeFilter: ["hidden", "data-thread-find-fold"],
    });
    const dismissTouch = (event: PointerEvent) => {
      if (
        event.pointerType === "touch" &&
        event.target instanceof Node &&
        !frame.contains(event.target)
      ) {
        setHovered(null);
      }
    };
    if (hovered) frame.ownerDocument.addEventListener("pointerdown", dismissTouch);
    frame.addEventListener("scroll", update, true);
    update();
    return () => {
      reserveSpace(false);
      stopResize();
      observer.disconnect();
      frame.ownerDocument.removeEventListener("pointerdown", dismissTouch);
      frame.removeEventListener("scroll", update, true);
    };
  }, [pinnedKey, hovered, rowId]);

  // A marker outlives its bookmark until the next layout pass, so only saved ones show.
  const shownMarkers = markers.filter((marker) => pinned.some(({ id }) => id === marker.id));
  const hoveredAction = hovered && action?.element === hovered ? action : null;
  const controls = new Map<HTMLElement, BlockPosition>();
  for (const marker of shownMarkers) controls.set(marker.element, marker);
  if (hoveredAction) controls.set(hoveredAction.element, hoveredAction);

  return (
    <div ref={overlayRef} data-thread-find-ignore>
      {[...controls.values()].map((position) => {
        const matches = shownMarkers.filter((marker) => marker.element === position.element);
        const saved = matches[0];
        return (
          <Fragment key={position.key}>
            {saved ? (
              <ReadingBookmarkMarker
                id={saved.id}
                createdAt={createdAt}
                top={position.top}
                block
                onClear={() => reading?.remove(saved.id)}
              />
            ) : null}
            <div
              className="pointer-events-auto absolute z-20 flex h-5 items-start opacity-100"
              style={{
                top: position.top,
                left: position.gutter,
                minWidth: saved ? 0 : Math.max(0, position.left - position.gutter),
              }}
            >
              <ReadingBookmarkToggle
                active={!!saved}
                block={{ id: saved?.id, onFocus: () => setHovered(position.element) }}
                onToggle={() => {
                  if (!saved) return reading?.add(rowId, position.element);
                  for (const marker of matches) reading?.remove(marker.id);
                }}
              />
            </div>
          </Fragment>
        );
      })}
    </div>
  );
}
