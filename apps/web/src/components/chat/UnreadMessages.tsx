import { T, useGT } from "gt-react";
import { MailOpenIcon } from "lucide-react";
import { use, useEffect, useLayoutEffect, useRef, useState, type Ref } from "react";
import { useDelayedStatus } from "~/hooks/useDelayedStatus";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useStableCallback } from "~/hooks/useStableCallback";
import { getDocumentActivity, subscribeDocumentActivity } from "~/lib/documentActivity";
import { Button } from "../ui/button";
import { HiddenThreadContext, InactiveChatPaneContext } from "./backgroundThread";
import type { MessagesTimelineHistoryControls } from "./MessagesTimeline";
import type { MessagesTimelineRow } from "./MessagesTimeline.logic";
import type { TimelineViewport } from "./timelineViewport";
import { ReadPositionSchema, readPositionKey, resolveUnreadMessages } from "./unreadMessages.logic";

export function useUnreadMessages(
  threadKey: string,
  rows: readonly MessagesTimelineRow[],
  lastVisitedAt: string | null | undefined,
  syncing: boolean,
  history: MessagesTimelineHistoryControls | undefined,
) {
  const [stored, save] = useLocalStorage(readPositionKey(threadKey), null, ReadPositionSchema);
  const result =
    lastVisitedAt === undefined || (!stored && syncing && !lastVisitedAt)
      ? null
      : resolveUnreadMessages(rows, stored, lastVisitedAt);
  const read = result?.read;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Persist the opening snapshot before the sidebar records this visit, and confirmed human sends.
  useLayoutEffect(() => {
    if (read && read !== stored) save(read);
  }, [read, stored, save]);
  const unread = result?.unread;
  // If the whole loaded page is new, ask for the same targeted history page as a bookmark.
  const earlier =
    history?.hasMoreHistory &&
    !history.loading &&
    !history.error &&
    !syncing &&
    unread &&
    read?.id &&
    unread.index === rows.findIndex((row) => row.kind === "message")
      ? read.id
      : null;
  const requested = useRef<string | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The history request is targeted once per missing read position, even when its row was removed.
  useEffect(() => {
    if (!earlier || !history) return;
    const key = `${threadKey}:${earlier}`;
    if (requested.current === key) return;
    requested.current = key;
    void history.onLoadEarlier(earlier);
  }, [earlier, history, threadKey]);

  const markRead = () => {
    if (!unread) return;
    // A delayed leave must not roll back a newer send or a read in another window.
    save((current) =>
      current?.id === read?.id && current?.at === read?.at ? unread.latest : current,
    );
  };
  return { unread, markRead };
}

export function UnreadDivider({
  ref,
  count,
  onMarkRead,
}: {
  ref: Ref<HTMLDivElement>;
  count: number;
  onMarkRead: () => void;
}) {
  const gt = useGT();
  return (
    <div
      ref={ref}
      data-unread-divider=""
      className="chat-content-lane flex justify-center border-t-2 border-warning pb-2 select-none"
    >
      <div className="flex max-w-full items-center gap-2 rounded-b-2xl bg-warning/20 py-1 ps-3 pe-1 text-xs font-semibold text-foreground">
        <span>{gt`Unread from here · ${{ count }} new`}</span>
        <Button size="xs" variant="outline" onClick={onMarkRead}>
          <T>Mark read</T>
        </Button>
      </div>
    </div>
  );
}

export function UnreadNavigation(props: {
  viewport: TimelineViewport;
  marker: HTMLElement | null;
  bottom: number;
  inset: number;
  latestId: string | null;
  paused: boolean;
  onMarkRead: () => void;
  onJump: () => void;
}) {
  const { viewport, marker, bottom, inset, latestId, paused } = props;
  const onMarkRead = useStableCallback(props.onMarkRead);
  const hidden = use(HiddenThreadContext);
  const reading = !hidden && !use(InactiveChatPaneContext);
  const [visibleMarker, setVisibleMarker] = useState<Element | null>(null);
  const markerVisible = marker !== null && marker === visibleMarker;
  const seen = useRef(false);
  const scrolledThrough = useRef<string | null>(null);
  const readOnLeave = useRef(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Leaving the thread should acknowledge only an end the reader actually saw.
  useLayoutEffect(() => {
    if (!reading) return;
    return () => {
      if (readOnLeave.current) onMarkRead();
    };
  }, [reading, onMarkRead]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Only a focused window can finish reading the thread.
  useLayoutEffect(() => {
    if (!reading || paused) {
      scrolledThrough.current = null;
      return;
    }
    const node = viewport.scrollNode;
    const view = node.ownerDocument.defaultView ?? window;

    let timer: number | undefined;
    const cancel = () => {
      view.clearTimeout(timer);
      timer = undefined;
      readOnLeave.current = false;
    };
    const update = () => {
      const { visible, focused } = getDocumentActivity(view);
      if (!visible || !focused) {
        if (readOnLeave.current) onMarkRead();
        cancel();
        return;
      }
      if (node.clientHeight <= inset) return cancel();
      if (markerVisible) seen.current = true;
      if (!seen.current || node.scrollHeight - node.scrollTop - node.clientHeight > 2)
        return cancel();
      if (timer !== undefined) return;
      // Landing at the end (restore, follow, or jump) alone never clears the divider.
      timer = view.setTimeout(() => {
        if (node.scrollHeight - node.scrollTop - node.clientHeight > 2) return cancel();
        readOnLeave.current = true;
        if (latestId !== null && scrolledThrough.current === latestId) onMarkRead();
      }, 3000);
    };
    const stopNavigation = viewport.subscribe((event) => {
      if (!seen.current) return;
      if (
        ((event.source === "wheel" || event.source === "key") && event.direction === "down") ||
        event.source === "touch" ||
        (event.source === "pointer" && event.onScrollbar)
      ) {
        scrolledThrough.current = latestId;
        cancel();
        update();
      }
    });
    const stopActivity = subscribeDocumentActivity(update, view);
    node.addEventListener("scroll", update);

    update();
    return () => {
      node.removeEventListener("scroll", update);
      stopNavigation();
      stopActivity();
      cancel();
    };
  }, [viewport, markerVisible, inset, latestId, paused, reading, onMarkRead]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A row can leave the draw buffer on either side of the viewport.
  useLayoutEffect(() => {
    if (!marker) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        setVisibleMarker(entry && entry.intersectionRatio >= 0.5 ? entry.target : null);
      },
      { root: viewport.scrollNode, rootMargin: `0px 0px -${inset}px 0px`, threshold: 0.5 },
    );
    observer.observe(marker);
    return () => observer.disconnect();
  }, [viewport, marker, inset]);

  // Give the opening scroll and the first intersection report time to settle.
  const showJump = useDelayedStatus("jump-unread", markerVisible ? null : true, 150);
  if (hidden || markerVisible || !showJump) return null;
  return (
    <div
      className="chat-scroll-to-bottom pointer-events-none absolute z-30 flex justify-center py-1.5"
      style={{ bottom }}
    >
      <Button
        onPointerDown={(event) => event.preventDefault()}
        onClick={props.onJump}
        className="pointer-events-auto"
        size="xs"
        variant="glass"
      >
        <MailOpenIcon className="size-3.5 text-warning-foreground" />
        <T>Jump to first unread</T>
      </Button>
    </div>
  );
}
