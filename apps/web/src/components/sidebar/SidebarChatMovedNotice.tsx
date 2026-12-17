import { T, useGT, useMessages } from "gt-react";
import { RotateCcwIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "../ui/button";
import {
  canRestoreChatTrailEntry,
  formatChatMovedHeadline,
  formatChatTrailActor,
  type ChatTrailEntry,
} from "./chatTrailStore";

export interface SidebarChatMovedNoticeProps {
  readonly notice: ChatTrailEntry | null;
  readonly onGoBack: (entry: ChatTrailEntry) => void;
  readonly onPutBack: (entry: ChatTrailEntry) => Promise<boolean>;
  readonly onDismiss: () => void;
}

export function SidebarChatMovedNotice(props: SidebarChatMovedNoticeProps) {
  const gt = useGT();
  const m = useMessages();
  const [busy, setBusy] = useState(false);
  if (props.notice === null) return null;
  const entry = props.notice;
  const headline = formatChatMovedHeadline(entry, m);
  const actorNote = entry.actor.kind === "user" ? null : formatChatTrailActor(entry.actor, m);
  const restorable = canRestoreChatTrailEntry(entry);

  return (
    <li className="list-none px-2 pt-2" data-chat-moved-notice>
      <div
        role="status"
        className="rounded-md border border-primary/35 bg-primary/8 px-2.5 py-2 text-xs text-sidebar-foreground"
      >
        <div className="flex items-start gap-1.5">
          <div className="min-w-0 flex-1">
            <p className="font-medium leading-snug">{headline}</p>
            {actorNote ? (
              <p className="mt-0.5 text-2xs text-sidebar-muted-foreground">{actorNote}</p>
            ) : null}
          </div>
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt`Dismiss chat moved notice`}
            disabled={busy}
            onClick={props.onDismiss}
          >
            <XIcon aria-hidden className="size-3" />
          </Button>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <Button
            size="xs"
            variant="secondary"
            disabled={busy}
            onClick={() => props.onGoBack(entry)}
          >
            <T>Go back</T>
          </Button>
          {restorable ? (
            <Button
              size="xs"
              variant="ghost"
              disabled={busy}
              onClick={() => {
                if (busy) return;
                setBusy(true);
                void props
                  .onPutBack(entry)
                  .then((restored) => {
                    if (restored) props.onDismiss();
                  })
                  .finally(() => {
                    setBusy(false);
                  });
              }}
            >
              <RotateCcwIcon aria-hidden className="size-3" />
              {busy ? <T>Putting back…</T> : <T>Put it back</T>}
            </Button>
          ) : null}
        </div>
      </div>
    </li>
  );
}
