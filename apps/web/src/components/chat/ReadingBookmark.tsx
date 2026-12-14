import { useGT } from "gt-react";
import { BookmarkIcon, MapPinIcon, XIcon } from "lucide-react";
import {
  createContext,
  use,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { observeResize } from "~/lib/observeResize";
import { ComposerEmojiPicker } from "./ComposerEmojiPicker";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  ReadingBookmarkSchema,
  findReadingBlock,
  readingBlockFromTarget,
  readingBookmarkStorageKey,
  type ReadingBookmark,
} from "./readingBookmark.logic";

interface ReadingBookmarkTimeline {
  capture: (rowId?: string, block?: HTMLElement) => ReadingBookmark | null;
  jump: (bookmark: ReadingBookmark) => void;
}

export const ReadingBookmarkContext = createContext<{
  threadKey: string;
  bookmark: ReadingBookmark | null;
  timeline: React.RefObject<ReadingBookmarkTimeline | null>;
  save: (rowId?: string, block?: HTMLElement) => void;
  clear: () => void;
  saved: boolean;
} | null>(null);

export function ReadingBookmarkProvider({
  threadKey,
  children,
}: {
  threadKey: string;
  children: ReactNode;
}) {
  const [bookmark, setBookmark] = useLocalStorage(
    readingBookmarkStorageKey(threadKey),
    null,
    ReadingBookmarkSchema,
  );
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
        bookmark,
        timeline,
        saved: bookmark !== null && feedback?.threadKey === threadKey,
        save: (rowId, block) => {
          const spot = timeline.current?.capture(rowId, block);
          if (!spot) return;
          setBookmark(spot);
          setFeedback({ threadKey });
        },
        clear: () => {
          setBookmark(null);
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
  const primary = useRef<HTMLButtonElement>(null);
  if (!reading) return null;
  const { bookmark, timeline, save, clear, saved } = reading;
  const label = bookmark ? gt`Go to bookmark` : gt`Bookmark where you left off`;
  const moveLabel = gt`Move bookmark here`;
  const clearLabel = gt`Clear bookmark`;
  const savedLabel = gt`Bookmarked`;

  return (
    <div className="relative flex shrink-0 items-center" data-reading-bookmark-controls="">
      <Tooltip>
        <TooltipTrigger
          render={
            <Button
              ref={primary}
              aria-label={label}
              variant={bookmark ? "reading-bookmark" : "ghost-muted"}
              size={bookmark ? "sm-pill" : "icon-sm"}
              data-saved={saved ? "" : undefined}
              onClick={() => (bookmark ? timeline.current?.jump(bookmark) : save())}
            >
              <BookmarkIcon aria-hidden="true" />
              {bookmark ? (
                <span className="hidden @min-[31rem]/composer-surface:inline">{label}</span>
              ) : null}
            </Button>
          }
        />
        <TooltipPopup>{label}</TooltipPopup>
      </Tooltip>
      {bookmark ? (
        <>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  aria-label={moveLabel}
                  variant="ghost-muted"
                  size="icon-xs"
                  onClick={() => save()}
                >
                  <MapPinIcon aria-hidden="true" />
                </Button>
              }
            />
            <TooltipPopup>{moveLabel}</TooltipPopup>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  aria-label={clearLabel}
                  variant="ghost-muted"
                  size="icon-xs"
                  onClick={() => {
                    clear();
                    primary.current?.focus();
                  }}
                >
                  <XIcon aria-hidden="true" />
                </Button>
              }
            />
            <TooltipPopup>{clearLabel}</TooltipPopup>
          </Tooltip>
        </>
      ) : null}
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

export function ReadingBookmarkRow({
  rowId,
  canBookmark,
}: {
  rowId: string;
  canBookmark: boolean;
}) {
  const gt = useGT();
  const reading = use(ReadingBookmarkContext);
  if (!reading) return null;
  const { bookmark, save, clear } = reading;
  const bookmarkHere = gt`Bookmark here`;
  return (
    <>
      {bookmark?.rowId === rowId ? (
        <div
          data-reading-bookmark-marker=""
          className="group/reading-marker pointer-events-none absolute inset-x-0 z-10 flex items-start justify-center border-t border-orla/75 text-orla-ink group-has-[[data-reading-bookmark-block-marker]]/reading-frame:hidden dark:text-orla-glow"
          style={{ top: `min(${bookmark.offset}px, 100%)` }}
        >
          <span className="pointer-events-auto flex h-5 items-center rounded-b-md bg-popover ps-2 pe-1 text-2xs font-medium">
            {gt`Left off here`}
            <span className="ms-0.5 opacity-0 group-hover/reading-marker:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
              <Button
                aria-label={gt`Clear reading bookmark`}
                title={gt`Clear bookmark`}
                variant="ghost-muted"
                size="icon-tiny"
                onClick={clear}
              >
                <XIcon aria-hidden="true" />
              </Button>
            </span>
          </span>
        </div>
      ) : null}
      {canBookmark ? (
        <span className="pointer-events-none absolute end-0 top-0 z-10 flex rounded-sm bg-background/90 opacity-0 group-hover/reading-row:pointer-events-auto group-hover/reading-row:opacity-100 focus-within:pointer-events-auto focus-within:opacity-100 pointer-coarse:pointer-events-auto pointer-coarse:opacity-100">
          <Button
            aria-label={bookmarkHere}
            title={bookmarkHere}
            variant="ghost-muted"
            size="icon-micro"
            onClick={() => save(rowId)}
          >
            <BookmarkIcon aria-hidden="true" />
          </Button>
        </span>
      ) : null}
    </>
  );
}

interface BlockPosition {
  element: HTMLElement;
  top: number;
  left: number;
  gutter: number;
}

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
  return {
    element,
    top: rect.top - frameRect.top,
    left: rect.left - frameRect.left,
    gutter: Math.max(0, viewportLeft, body.left - 20) - frameRect.left,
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

export function ReadingBookmarkBlocks({ rowId }: { rowId: string }) {
  const gt = useGT();
  const reading = use(ReadingBookmarkContext);
  const overlayRef = useRef<HTMLDivElement>(null);
  const [hovered, setHovered] = useState<HTMLElement | null>(null);
  const [action, setAction] = useState<BlockPosition | null>(null);
  const [marker, setMarker] = useState<BlockPosition | null>(null);
  const block = reading?.bookmark?.rowId === rowId ? reading.bookmark.block : undefined;
  const blockKey = block ? JSON.stringify(block) : null;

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
    if (!frame || (!hovered && !blockKey)) return;
    const row = frame.querySelector<HTMLElement>(`[data-timeline-row-id="${CSS.escape(rowId)}"]`);
    if (!row) return;
    const saved: ReadingBookmark["block"] = blockKey ? JSON.parse(blockKey) : undefined;
    let target = saved ? findReadingBlock(row, saved) : null;
    const update = () => {
      const nextAction = blockPosition(hovered, frame);
      const nextMarker = blockPosition(target, frame);
      setAction((previous) => (sameBlockPosition(previous, nextAction) ? previous : nextAction));
      setMarker((previous) => (sameBlockPosition(previous, nextMarker) ? previous : nextMarker));
    };
    const stopResize = observeResize(hovered ? [row, hovered] : row, update);
    const observer = new MutationObserver(() => {
      target = saved ? findReadingBlock(row, saved) : null;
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
      stopResize();
      observer.disconnect();
      frame.ownerDocument.removeEventListener("pointerdown", dismissTouch);
      frame.removeEventListener("scroll", update, true);
    };
  }, [blockKey, hovered, rowId]);

  const showMarker = block && marker;
  const showAction = hovered && action?.element === hovered ? action : null;
  const active = showAction && showMarker && showAction.element === showMarker.element;
  const bookmarkLine = gt`Bookmark this line`;
  const clearLine = gt`Clear reading bookmark`;
  return (
    <div ref={overlayRef} data-thread-find-ignore>
      {showMarker ? (
        <div
          data-reading-bookmark-block-marker=""
          data-reading-bookmark-marker=""
          className="group/reading-block pointer-events-none absolute z-10 h-5 border-s-2 border-orla/80 text-orla-ink dark:text-orla-glow"
          style={{ top: showMarker.top, left: showMarker.left - 3 }}
        >
          <span className="pointer-events-auto absolute bottom-full -start-0.5 flex h-4 items-center gap-1 rounded-t-sm bg-popover px-1 text-2xs font-medium whitespace-nowrap shadow-sm">
            <BookmarkIcon aria-hidden="true" className="size-2.5 fill-current" />
            {gt`Left off here`}
            <span className="pointer-events-auto opacity-0 group-hover/reading-block:opacity-100 focus-within:opacity-100 pointer-coarse:opacity-100">
              <Button
                type="button"
                aria-label={clearLine}
                title={clearLine}
                variant="ghost-muted"
                size="icon-tiny"
                onClick={reading?.clear}
              >
                <XIcon aria-hidden="true" />
              </Button>
            </span>
          </span>
        </div>
      ) : null}
      {showAction ? (
        <div
          className="absolute z-20 flex h-5 items-start text-orla-ink dark:text-orla-glow"
          style={{
            top: showAction.top,
            left: showAction.gutter,
            minWidth: Math.max(0, showAction.left - showAction.gutter),
          }}
        >
          <Button
            type="button"
            aria-label={bookmarkLine}
            aria-pressed={Boolean(active)}
            variant="reading-bookmark"
            size="icon-tiny"
            onClick={() => (active ? reading?.clear() : reading?.save(rowId, showAction.element))}
          >
            <BookmarkIcon
              aria-hidden="true"
              className={active ? "size-3 fill-current" : "size-3"}
            />
          </Button>
        </div>
      ) : null}
    </div>
  );
}
