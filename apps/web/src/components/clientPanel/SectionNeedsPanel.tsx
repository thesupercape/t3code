import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { createEnvironmentRpcCommand } from "@t3tools/client-runtime/state/runtime";
import {
  WS_METHODS,
  type EnvironmentId,
  type ProjectId,
  type SectionNeedsItem,
  type SectionNeedsRefresh,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { BotIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useRef, useSyncExternalStore } from "react";

import { connectionAtomRuntime } from "../../connection/runtime";
import { cn } from "../../lib/utils";
import { useThreadShells } from "../../state/entities";
import { useAtomCommand } from "../../state/use-atom-command";
import { buildThreadRouteParams } from "../../threadRoutes";
import { Button } from "../ui/button";
import {
  loadSectionNeeds,
  readSectionNeeds,
  sectionNeedsKey,
  subscribeSectionNeeds,
} from "./sectionNeedsStore";

const sectionNeedsView = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "section-needs-view",
  tag: WS_METHODS.sectionNeedsView,
});

const KIND_LABEL: Record<SectionNeedsItem["kind"], string> = {
  question: "Needs your answer",
  blocked: "Stuck",
  due: "Due",
  follow_up: "Follow up",
  next: "In progress",
};
const KIND_CLASS: Record<SectionNeedsItem["kind"], string> = {
  question: "text-info-foreground",
  blocked: "text-warning-foreground",
  due: "text-warning-foreground",
  follow_up: "text-muted-foreground",
  next: "text-muted-foreground",
};

const updatedTime = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  hour: "numeric",
  minute: "2-digit",
});

/**
 * What is still open for one client section. Every chat in the section shows the same list:
 * the list is keyed by section, so moving between its chats neither reloads nor redraws it.
 */
export function SectionNeedsPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly sectionId: string;
  readonly sectionName: string;
}) {
  const { environmentId, projectId, sectionId } = props;
  const key = sectionNeedsKey(environmentId, projectId, sectionId);
  const entry = useSyncExternalStore(subscribeSectionNeeds, () => readSectionNeeds(key));
  const run = useAtomCommand(sectionNeedsView, { reportFailure: false });
  const navigate = useNavigate();
  const load = (refresh: SectionNeedsRefresh) =>
    loadSectionNeeds(key, refresh, async (kind) => {
      const result = await run({ environmentId, input: { projectId, sectionId, refresh: kind } });
      return result._tag === "Success" ? result.value : null;
    });
  const latest = useRef(load);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the request callback current for the effects that call the server
  useEffect(() => {
    latest.current = load;
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- asks the server for this section's list when the section changes; the server answers from its cache unless it is over ten minutes old
  useEffect(() => {
    if (!readSectionNeeds(key).loading) void latest.current("auto");
  }, [key]);

  // The newest finished turn among the section's chats; a later one means a chat just finished.
  const lastFinished = useThreadShells().reduce<string>(
    (newest, thread) =>
      thread.environmentId === environmentId &&
      thread.projectId === projectId &&
      thread.sectionId === sectionId &&
      (thread.latestRun?.completedAt ?? "") > newest
        ? (thread.latestRun?.completedAt ?? "")
        : newest,
    "",
  );
  const seenFinished = useRef({ key, lastFinished });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the server a chat in this section finished a turn; the server refreshes at most once per five minutes
  useEffect(() => {
    const seen = seenFinished.current;
    seenFinished.current = { key, lastFinished };
    if (seen.key === key && lastFinished > seen.lastFinished) void latest.current("turn");
  }, [key, lastFinished]);

  const view = entry.view;
  const items = view?.items ?? [];
  const name =
    view?.sectionName && view.sectionName !== "this client" ? view.sectionName : props.sectionName;
  const failed = entry.unreachable || (view?.error ?? null) !== null;
  return (
    <section
      aria-label={`What's needed for ${name}`}
      data-section-needs={sectionId}
      className="flex flex-col gap-2 px-4 pt-3 pb-3"
    >
      <div className="flex items-start justify-between gap-2">
        <h3 className="flex min-w-0 items-start gap-2 text-sm leading-snug font-semibold text-foreground">
          <BotIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 wrap-anywhere">What&rsquo;s needed for {name}</span>
        </h3>
        <Button
          size="icon-xs"
          variant="ghost-muted"
          aria-label="Refresh the list"
          title="Refresh the list"
          disabled={entry.loading}
          onClick={() => void load("manual")}
        >
          <RefreshCwIcon aria-hidden className={cn(entry.loading && "opacity-50")} />
        </Button>
      </div>
      {items.length > 0 ? (
        <ul className="flex flex-col gap-1">
          {items.map((item, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- the model returns no stable id and two items can share a chat and text
            <li key={`${item.threadId}:${index}`}>
              <button
                type="button"
                data-section-need={item.threadId}
                className="flex w-full flex-col gap-0.5 rounded-md px-2 py-1.5 text-left hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset"
                onClick={() =>
                  void navigate({
                    to: "/$environmentId/$threadId",
                    params: buildThreadRouteParams(scopeThreadRef(environmentId, item.threadId)),
                  })
                }
              >
                <span className="text-sm leading-snug text-foreground">{item.text}</span>
                <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                  <span className={cn("shrink-0 font-medium", KIND_CLASS[item.kind])}>
                    {item.kind === "due" && item.due ? `Due ${item.due}` : KIND_LABEL[item.kind]}
                  </span>
                  {item.kind !== "due" && item.due ? (
                    <span className="shrink-0">· {item.due}</span>
                  ) : null}
                  <span className="min-w-0 truncate">· {item.chatTitle}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-2 py-1 text-sm text-muted-foreground" role="status">
          {view === null
            ? entry.loading
              ? "Looking through this client's chats…"
              : failed
                ? "The list isn't ready yet."
                : ""
            : `Nothing open for ${name}.`}
        </p>
      )}
      <p className="px-2 text-xs text-muted-foreground">
        {entry.loading && view !== null
          ? "Checking for changes…"
          : view?.updatedAt
            ? `Updated ${updatedTime.format(Date.parse(view.updatedAt))} CT`
            : null}
        {failed && !entry.loading ? (
          <span data-section-needs-stale>
            {view?.updatedAt ? " · " : ""}Couldn&rsquo;t refresh just now
          </span>
        ) : null}
      </p>
    </section>
  );
}
