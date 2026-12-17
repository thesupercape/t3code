import type { ReactNode } from "react";
import { T, useGT, useMessages } from "gt-react";
import { ClockIcon, RotateCcwIcon } from "lucide-react";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SidebarMenuButton } from "../ui/sidebar";
import {
  canRestoreChatTrailEntry,
  formatChatMovedHeadline,
  formatChatTrailActor,
  type ChatTrailEntry,
  type RecentOpenedChat,
} from "./chatTrailStore";
import { isRecentDateScope, type RecentScope } from "./recentActivity.logic";

export type RecentViewTab = RecentScope | "changes";

export function SidebarRecentToggle(props: {
  active: boolean;
  followUpCount: number;
  onToggle: () => void;
}) {
  return (
    <SidebarMenuButton aria-pressed={props.active} isActive={props.active} onClick={props.onToggle}>
      <ClockIcon aria-hidden />
      <span>
        <T context="sidebar view of recent chats">Recent chats</T>
      </span>
      {props.followUpCount > 0 ? (
        <Badge size="sm" variant="secondary">
          {props.followUpCount}
        </Badge>
      ) : null}
    </SidebarMenuButton>
  );
}

export function SidebarRecentFilters(props: {
  scope: RecentViewTab;
  showSettled: boolean;
  followUpCount: number;
  changeCount: number;
  onScopeChange: (scope: RecentViewTab) => void;
  onToggleSettled: () => void;
}) {
  const gt = useGT();
  const changesLabel =
    props.changeCount > 0 ? gt`Changes (${{ count: props.changeCount }})` : gt`Changes`;
  const scopes = [
    ["today_yesterday", gt`Today & Yesterday`],
    ["last_3_days", gt`Last 3 days`],
    ["all_unsettled", gt`All unsettled`],
    ["followup", gt`Follow-up (${{ count: props.followUpCount }})`],
    ["changes", changesLabel],
  ] as const;
  return (
    <div
      aria-label={gt`Recent chat filters`}
      role="group"
      className="flex flex-wrap items-center gap-1 px-1 py-1"
    >
      {scopes.map(([scope, label]) => (
        <Button
          key={scope}
          size="xs"
          variant={props.scope === scope ? "secondary" : "ghost"}
          aria-pressed={props.scope === scope}
          onClick={() => props.onScopeChange(scope)}
        >
          {label}
        </Button>
      ))}
      {props.scope !== "changes" && isRecentDateScope(props.scope) ? (
        <label className="mx-1 inline-flex items-center gap-1.5 py-1 text-xs text-sidebar-muted-foreground">
          <input type="checkbox" checked={props.showSettled} onChange={props.onToggleSettled} />
          <T>Show settled</T>
        </label>
      ) : null}
    </div>
  );
}

export function SidebarRecentGroup(props: { name: string; children: ReactNode }) {
  return (
    <li className="list-none pb-1">
      <h3 className="px-2 pt-2 pb-0.5 text-xs font-medium text-sidebar-muted-foreground">
        {props.name}
      </h3>
      <ul aria-label={props.name} className="min-w-0">
        {props.children}
      </ul>
    </li>
  );
}

export interface JustOpenedRow {
  readonly chat: RecentOpenedChat;
  readonly locationLabel: string;
  readonly isCurrent: boolean;
}

export function SidebarJustOpenedList(props: {
  readonly items: readonly JustOpenedRow[];
  readonly onOpen: (chat: RecentOpenedChat) => void;
}) {
  const gt = useGT();
  if (props.items.length === 0) return null;
  return (
    <li className="list-none pb-1.5" data-recent-just-opened>
      <h3 className="px-2 pt-2 pb-1 text-xs font-medium text-sidebar-muted-foreground">
        <T>Just opened</T>
      </h3>
      <ul aria-label={gt`Just opened`} className="min-w-0 space-y-0.5 px-1">
        {props.items.map(({ chat, locationLabel, isCurrent }) => (
          <li key={chat.threadKey} className="list-none">
            <button
              type="button"
              aria-current={isCurrent ? "page" : undefined}
              onClick={() => props.onOpen(chat)}
              className="flex w-full flex-col rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-sidebar-row-hover aria-[current=page]:bg-sidebar-row-active"
            >
              <span className="truncate font-medium text-sidebar-foreground">{chat.title}</span>
              <span className="truncate text-2xs text-sidebar-muted-foreground">
                {locationLabel}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </li>
  );
}

function formatTrailTime(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return "";
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Chicago",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date(ms));
  } catch {
    return "";
  }
}

export function SidebarChatTrailList(props: {
  readonly entries: readonly ChatTrailEntry[];
  readonly onGoBack: (entry: ChatTrailEntry) => void;
  readonly onPutBack: (entry: ChatTrailEntry) => Promise<boolean>;
}) {
  const gt = useGT();
  const m = useMessages();
  if (props.entries.length === 0) {
    return (
      <li className="list-none px-2 py-6 text-center text-xs text-sidebar-muted-foreground">
        <T>No sidebar changes recorded yet.</T>
      </li>
    );
  }
  return (
    <li className="list-none space-y-1.5 px-2 py-2" data-recent-changes-list>
      {props.entries.map((entry) => {
        const when = formatTrailTime(entry.at);
        const actor = formatChatTrailActor(entry.actor, m);
        const meta = when ? gt`${{ actor }} · ${{ when }} CT` : actor;
        return (
          <div
            key={entry.id}
            className="rounded-md border border-sidebar-border/70 bg-sidebar-control-surface px-2.5 py-2 text-xs text-sidebar-foreground"
          >
            <p className="font-medium leading-snug">{formatChatMovedHeadline(entry, m)}</p>
            <p className="mt-0.5 text-2xs text-sidebar-muted-foreground">{meta}</p>
            <div className="mt-1.5 flex items-center gap-1.5">
              <Button size="xs" variant="secondary" onClick={() => props.onGoBack(entry)}>
                <T>Go back</T>
              </Button>
              {canRestoreChatTrailEntry(entry) ? (
                <Button size="xs" variant="ghost" onClick={() => void props.onPutBack(entry)}>
                  <RotateCcwIcon aria-hidden className="size-3" /> <T>Put it back</T>
                </Button>
              ) : null}
            </div>
          </div>
        );
      })}
    </li>
  );
}
