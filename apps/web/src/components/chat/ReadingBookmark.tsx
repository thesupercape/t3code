import { useGT } from "gt-react";
import { BookmarkIcon, MapPinIcon, XIcon } from "lucide-react";
import { createContext, use, useEffect, useRef, useState, type ReactNode } from "react";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { ComposerEmojiPicker } from "./ComposerEmojiPicker";
import { Button } from "../ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  ReadingBookmarkSchema,
  readingBookmarkStorageKey,
  type ReadingBookmark,
} from "./readingBookmark.logic";

interface ReadingBookmarkTimeline {
  capture: (rowId?: string) => ReadingBookmark | null;
  jump: (bookmark: ReadingBookmark) => void;
}

export const ReadingBookmarkContext = createContext<{
  threadKey: string;
  bookmark: ReadingBookmark | null;
  timeline: React.RefObject<ReadingBookmarkTimeline | null>;
  save: (rowId?: string) => void;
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
        save: (rowId) => {
          const spot = timeline.current?.capture(rowId);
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
          className="group/reading-marker pointer-events-none absolute inset-x-0 z-10 flex items-start justify-center border-t border-orla/75 text-orla-ink dark:text-orla-glow"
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
