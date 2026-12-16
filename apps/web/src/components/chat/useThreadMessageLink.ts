import type { LegendListRef } from "@legendapp/list/react";
import { useLocation, useRouter } from "@tanstack/react-router";
import type { MessageId, ScopedThreadRef } from "@t3tools/contracts";
import { threadMessageFromLocation } from "@t3tools/shared/threadLinks";
import { useEffect, useEffectEvent, useLayoutEffect, type RefObject } from "react";
import { measuredEndOffset, settleListScroll } from "./useTimelinePositionRestore";
import type { TimelineViewport } from "./timelineViewport";
import { useMessageLinkHistory } from "./citationProcedure";

export function useThreadMessageLink(thread: ScopedThreadRef | null) {
  const router = useRouter();
  const href = useLocation({ select: (l) => l.href });
  const key = useLocation({ select: (l) => l.state.__TSR_key }) ?? href;
  const link = thread && threadMessageFromLocation(href, thread);
  const messageId = link?.messageId;
  const history = useMessageLinkHistory(
    thread && messageId ? { ...thread, key, messageId, wholeMessage: true } : null,
  );
  const cleanHref = link?.cleanHref;
  const finish = () => {
    if (
      cleanHref &&
      router.state.location.href === href &&
      (router.state.location.state.__TSR_key ?? href) === key
    )
      void router.navigate({ href: cleanHref, replace: true, resetScroll: false });
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- consume an unavailable destination in the router
  useEffect(() => {
    if (!messageId || history._tag === "failed") finish();
  }, [messageId, history._tag, finish]);
  return messageId && history._tag !== "failed" ? { key, messageId, finish } : null;
}

export interface MessageLink {
  key: string;
  messageId: MessageId;
  finish: () => void;
}

export function useMessageLinkHighlight(
  link: MessageLink | null,
  linkedRowId: string | undefined,
  viewport: TimelineViewport | null,
  listRef: RefObject<LegendListRef | null>,
  ready: boolean,
) {
  const finishMessageLink = useEffectEvent(() => link?.finish());
  const linkKey = link?.key;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- position the virtual list after it has measured the linked row
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!linkKey || !linkedRowId || !viewport || !list || !ready) return;
    const selector = `[data-timeline-row-id="${CSS.escape(linkedRowId)}"]`;
    const node = viewport.scrollNode;
    let cancelled = false;
    let highlight: Animation | undefined;
    viewport.navigate({ releasesFollow: true });
    const unsubscribe = viewport.subscribe(() => {
      if (cancelled || highlight) return;
      cancelled = true;
      list.cancelScroll();
      finishMessageLink();
    });
    const land = async () => {
      // A DOM scroll can be undone by the list's queued opening scroll. Claim it by key,
      // then verify the measured row before starting the highlight.
      await list.scrollToKey({ key: linkedRowId, viewPosition: 0.5, animated: false });
      if (cancelled) return;
      const element = node.querySelector<HTMLElement>(selector);
      if (!element) return;
      await settleListScroll(
        list,
        (view) => {
          const box = element.getBoundingClientRect();
          const bounds = view.getBoundingClientRect();
          if (box.top >= bounds.top && box.bottom <= bounds.bottom) return view.scrollTop;
          const delta = box.top - bounds.top + (box.height - view.clientHeight) / 2;
          return Math.max(0, Math.min(measuredEndOffset(view), view.scrollTop + delta));
        },
        () => cancelled,
      );
      if (cancelled) return;
      const box = element.getBoundingClientRect();
      const bounds = node.getBoundingClientRect();
      if (box.bottom <= bounds.top || box.top >= bounds.bottom) return;
      const color = "color-mix(in srgb, var(--primary) 22%, transparent)";
      highlight = element.animate(
        [
          { backgroundColor: color },
          { backgroundColor: color, offset: 0.75 },
          {
            backgroundColor: matchMedia("(prefers-reduced-motion: reduce)").matches
              ? color
              : "transparent",
          },
        ],
        1600,
      );
      element.dataset.messageLinkHighlighted = "true";
      highlight.onfinish = () => {
        delete element.dataset.messageLinkHighlighted;
        if (!cancelled) finishMessageLink();
      };
    };
    void land();
    return () => {
      cancelled = true;
      unsubscribe();
      highlight?.cancel();
      const element = node.querySelector<HTMLElement>(selector);
      if (element) delete element.dataset.messageLinkHighlighted;
    };
  }, [linkedRowId, linkKey, viewport, ready, listRef]);
}
