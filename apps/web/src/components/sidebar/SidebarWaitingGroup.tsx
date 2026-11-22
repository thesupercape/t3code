import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useNavigate } from "@tanstack/react-router";
import { MessageCircleQuestionIcon, ShieldQuestionIcon } from "lucide-react";
import { useNowMinute } from "../../hooks/useNowMinute";
import { resolveThreadOpenRoute } from "../../lib/sideChatPane";
import { buildThreadRouteParams } from "../../threadRoutes";
import { formatRelativeTimeLabel } from "../../timestampFormat";
import { cn } from "~/lib/utils";
import { Badge } from "../ui/badge";
import { useSidebar } from "../ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import type { WaitingKind, WaitingOnYouEntry } from "./waitingOnYou.logic";

// The words, icons and colors of the matching sidebar row status.
const PILLS: Record<
  WaitingKind,
  { readonly label: string; readonly icon: typeof ShieldQuestionIcon; readonly className: string }
> = {
  approval: {
    label: "Approval",
    icon: ShieldQuestionIcon,
    className: "text-warning-foreground",
  },
  input: {
    label: "Input",
    icon: MessageCircleQuestionIcon,
    className: "text-indigo-600 dark:text-indigo-300",
  },
};

export function WaitingMark(props: { readonly count: number }) {
  return (
    <Badge variant="warning" size="sm" data-waiting-mark>
      {props.count}
    </Badge>
  );
}

function WaitedFor(props: { readonly since: string }) {
  const nowMinute = useNowMinute();
  const label = formatRelativeTimeLabel(props.since, Date.parse(`${nowMinute}:00.000Z`));
  return label === "just now" ? "now" : label.replace(/ ago$/, "");
}

function WaitingRow({ entry }: { readonly entry: WaitingOnYouEntry }) {
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebar();
  const pill = PILLS[entry.kind];
  const Icon = pill.icon;
  return (
    <li>
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              data-waiting-row={entry.thread.id}
              aria-label={`${entry.sectionName}, ${pill.label}, ${entry.thread.title}`}
              onClick={() => {
                const target = resolveThreadOpenRoute(
                  scopeThreadRef(entry.thread.environmentId, entry.thread.id),
                  entry.thread.source,
                );
                if (isMobile) setOpenMobile(false);
                void navigate({
                  to: "/$environmentId/$threadId",
                  params: buildThreadRouteParams(target),
                });
              }}
              className="flex h-7 w-full min-w-0 items-center gap-2 rounded px-2 text-left text-xs outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
            />
          }
        >
          <span className="min-w-0 flex-1 truncate font-medium text-sidebar-foreground">
            {entry.sectionName}
          </span>
          <span
            className={cn("inline-flex shrink-0 items-center gap-1 font-medium", pill.className)}
          >
            <Icon aria-hidden className="size-3 shrink-0" />
            {pill.label}
          </span>
          <span className="w-7 shrink-0 text-right tabular-nums text-sidebar-muted-foreground">
            <WaitedFor since={entry.since} />
          </span>
        </TooltipTrigger>
        <TooltipPopup side="right">{entry.thread.title}</TooltipPopup>
      </Tooltip>
    </li>
  );
}

export function SidebarWaitingGroup(props: { readonly entries: readonly WaitingOnYouEntry[] }) {
  if (props.entries.length === 0) return null;
  return (
    <li data-waiting-on-you className="border-b border-sidebar-border pt-2 pb-2">
      <div className="flex min-h-6 items-center gap-1.5 px-2 pb-1">
        <span className="min-w-0 truncate text-sm font-medium text-sidebar-foreground">
          Waiting on you
        </span>
        <WaitingMark count={props.entries.length} />
      </div>
      <ul aria-label="Waiting on you" className="flex flex-col gap-px">
        {props.entries.map((entry) => (
          <WaitingRow key={`${entry.thread.environmentId}:${entry.thread.id}`} entry={entry} />
        ))}
      </ul>
    </li>
  );
}
