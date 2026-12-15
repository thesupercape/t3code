import type { ReactNode } from "react";
import { T, useGT } from "gt-react";
import { ClockIcon } from "lucide-react";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { SidebarMenuButton } from "../ui/sidebar";
import { isRecentDateScope, type RecentScope } from "./recentActivity.logic";

export function SidebarRecentToggle(props: {
  active: boolean;
  followUpCount: number;
  onToggle: () => void;
}) {
  return (
    <SidebarMenuButton aria-pressed={props.active} isActive={props.active} onClick={props.onToggle}>
      <ClockIcon aria-hidden />
      <span>
        <T context="sidebar view of recent chats">Recent</T>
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
  scope: RecentScope;
  showSettled: boolean;
  followUpCount: number;
  onScopeChange: (scope: RecentScope) => void;
  onToggleSettled: () => void;
}) {
  const gt = useGT();
  const scopes = [
    ["today_yesterday", gt`Today & Yesterday`],
    ["last_3_days", gt`Last 3 days`],
    ["all_unsettled", gt`All unsettled`],
    ["followup", gt`Follow-up (${{ count: props.followUpCount }})`],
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
      {isRecentDateScope(props.scope) ? (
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
