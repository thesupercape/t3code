/* oxlint-disable t3code/no-untranslated-copy -- Christine's private English client view */
import { LegendList } from "@legendapp/list/react";
import { createEnvironmentRpcQueryAtomFamily } from "@t3tools/client-runtime/state/runtime";
import { WS_METHODS, type EnvironmentId } from "@t3tools/contracts";
import { ChevronDownIcon } from "lucide-react";
import { useState, type ReactElement, type ReactNode } from "react";
import { connectionAtomRuntime } from "../../connection/runtime";
import { cn } from "../../lib/utils";
import type { TimelineEntry } from "../../session-logic";
import { useProjects } from "../../state/entities";
import { useEnvironmentQuery } from "../../state/query";
import type { ChatMessage } from "../../types";
import type { MessagesTimelineRow } from "../chat/MessagesTimeline.logic";
import { clientMatcher, groupClientMessages, type ClientGroup } from "./clientMessages";

const directory = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "today:client-directory",
  tag: WS_METHODS.todayClientDirectory,
  staleTimeMs: 60_000,
  idleTtlMs: 300_000,
});

const central = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

type Item =
  | { kind: "card"; key: string; group: ClientGroup<ChatMessage> }
  | { kind: "reply"; key: string; row: MessagesTimelineRow };

export function ClientTimeline({
  environmentId,
  entries,
  rows,
  renderItem,
  footer,
  header,
}: {
  environmentId: EnvironmentId;
  entries: readonly TimelineEntry[];
  rows: readonly MessagesTimelineRow[];
  renderItem: (args: { item: MessagesTimelineRow }) => ReactNode;
  footer: ReactElement;
  header: ReactElement;
}) {
  const [opened, setOpened] = useState<string | null>(null);
  const projects = useProjects();
  const roster = useEnvironmentQuery(directory({ environmentId, input: {} }));
  const match = clientMatcher(
    roster.data ?? [],
    projects
      .filter((p) => p.environmentId === environmentId && !p.isScratch)
      .flatMap((p) => p.sections ?? []),
  );
  const messages = entries.filter((entry) => entry.kind === "message");
  const groups = groupClientMessages(
    messages.map((entry) => entry.message),
    match,
  );
  const byId = new Map(
    rows.filter((row) => row.kind === "message").map((row) => [row.message.id, row]),
  );
  const items: Item[] = [];
  for (const group of groups) {
    items.push({ kind: "card", key: "card:" + group.key, group });
    if (opened !== group.key) continue;
    for (const message of group.messages) {
      // The ordinary work log can fold intermediate replies. Use the same message
      // component for those replies even when there is no visible row to reuse.
      const normal = byId.get(message.id);
      const assistant = message.role === "assistant";
      const row: MessagesTimelineRow = normal
        ? {
            ...normal,
            showAssistantMeta: normal.showAssistantMeta || !!normal.assistantMetaBelow,
            assistantMetaBelow: false,
          }
        : {
            kind: "message",
            id: message.id,
            createdAt: message.createdAt,
            message,
            showAssistantMeta: assistant && !message.streaming,
            showAssistantCopyButton: assistant,
            assistantCopyStreaming: message.streaming,
          };
      items.push({ kind: "reply", key: group.key + ":" + message.id, row });
    }
  }

  return (
    <LegendList<Item>
      data={items}
      extraData={{ opened, renderItem }}
      keyExtractor={(item) => item.key}
      getItemType={(item) => item.kind}
      estimatedItemSize={86}
      recycleItems={false}
      maintainVisibleContentPosition={false}
      showsHorizontalScrollIndicator={false}
      className="messages-timeline-scroll scrollbar-gutter-both h-full min-h-0 overflow-x-hidden overscroll-y-contain"
      ListHeaderComponent={header}
      ListFooterComponent={footer}
      renderItem={({ item }) => {
        if (item.kind === "reply") return renderItem({ item: item.row });
        const { group } = item;
        const expanded = opened === group.key;
        return (
          <div className="messages-timeline-row-frame pb-2 sm:pb-2.5">
            <div className="chat-content-lane">
              <button
                type="button"
                data-client-card={group.key}
                aria-expanded={expanded}
                onClick={() => setOpened(expanded ? null : group.key)}
                className={cn(
                  "group flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-xl border px-3 py-2.5 text-left sm:py-3 transition-colors hover:border-orla/45 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-orla focus-visible:outline-none sm:gap-3 sm:px-4",
                  expanded
                    ? "border-orla/45 bg-orla/[0.08]"
                    : "border-border/80 bg-card hover:bg-orla/[0.04]",
                )}
              >
                <ChevronDownIcon
                  aria-hidden
                  className={cn(
                    "size-4 shrink-0 text-orla-ink dark:text-orla-glow",
                    !expanded && "-rotate-90",
                  )}
                />
                <span className="flex min-w-0 flex-1 flex-col gap-1">
                  <span className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                    <span className="min-w-0 text-sm font-semibold text-foreground wrap-anywhere">
                      {group.name}
                    </span>
                    <time
                      className="shrink-0 text-2xs tabular-nums text-muted-foreground"
                      dateTime={new Date(group.latest).toISOString()}
                    >
                      {central.format(group.latest)} CT
                    </time>
                  </span>
                  <span className="truncate text-xs text-muted-foreground">
                    {group.status || "No reply yet"}
                  </span>
                </span>
              </button>
            </div>
          </div>
        );
      }}
    />
  );
}
