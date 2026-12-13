import { OTIS_THREAD_ID } from "@t3tools/contracts";
import { useGT } from "gt-react";
import { ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { WorkLogBlock } from "./WorkLog";
import { use } from "react";
import { V2LifecycleRow } from "./V2LifecycleRow";
import { FeedbackRequestCard } from "./FeedbackRequestCard";
import { HandoffRequestCard } from "./HandoffRequestCard";
import { LinkRequestCard } from "./LinkRequestCard";
import { SecretRequestCard } from "./SecretRequestCard";
import { TimelineRowCtx, type TimelineRow } from "./timelineRowContext";

export function V2EventTimelineRow({ row }: { row: Extract<TimelineRow, { kind: "event" }> }) {
  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const { item, visibility } = row.projectedItem;
  if (
    item.type === "system_notice" &&
    item.activity?.kind.startsWith("call.") &&
    ctx.threadRef?.threadId === OTIS_THREAD_ID
  ) {
    return (
      <div
        data-otis-call-status={item.activity.kind}
        className="my-3 ml-auto mr-4 flex w-fit items-center gap-2 rounded-full bg-otis-chip px-4.5 py-3 text-base text-otis-chip-text"
      >
        <svg
          data-otis-hang-up
          aria-hidden="true"
          width="22"
          height="12"
          viewBox="0 0 24 12"
          fill="currentColor"
        >
          <path d="M12 1C6.5 1 2.3 3 1.2 5.3c-.4.9-.1 1.9.6 2.5l1.6 1.3c.7.6 1.8.6 2.5 0l1.3-1.1c.5-.4.7-1 .6-1.6l-.2-1.1c1.4-.5 2.9-.7 4.4-.7s3 .2 4.4.7l-.2 1.1c-.1.6.1 1.2.6 1.6l1.3 1.1c.7.6 1.8.6 2.5 0l1.6-1.3c.7-.6 1-1.6.6-2.5C21.7 3 17.5 1 12 1Z" />
        </svg>
        <span>
          {new Intl.DateTimeFormat(undefined, {
            hour: "2-digit",
            minute: "2-digit",
            hour12: false,
          }).format(new Date(row.createdAt))}{" "}
          {"\u00b7"} {item.message}
        </span>
      </div>
    );
  }
  const retryRunId =
    visibility === "local" &&
    item.type === "run_interrupt_result" &&
    item.runId !== null &&
    ctx.retryableWorkspacePreparationRunIds.has(item.runId)
      ? item.runId
      : null;
  if (item.type === "subagent") {
    const disclosure = row.agentDisclosure;
    const Chevron = disclosure?.expanded ? ChevronUpIcon : ChevronDownIcon;
    return (
      <WorkLogBlock continues={row.continuesWorkLog}>
        {(row.subagents ?? [row.projectedItem]).map(({ item: child }) => (
          <V2LifecycleRow
            key={child.id}
            environmentId={ctx.activeThreadEnvironmentId}
            item={child}
            runs={ctx.runs}
            onOpenThread={ctx.onOpenThread}
          />
        ))}
        {disclosure ? (
          <button
            type="button"
            aria-expanded={disclosure.expanded}
            data-scroll-anchor-ignore
            onClick={() => ctx.onToggleWorkGroup(disclosure.groupId, row.id)}
            className="ms-7 flex min-h-6 cursor-pointer select-none items-center gap-1 rounded-md px-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
          >
            {disclosure.expanded ? gt`Show less` : gt`Show ${{ count: disclosure.count }} more`}
            <Chevron aria-hidden className="size-3.5 shrink-0" />
          </button>
        ) : null}
      </WorkLogBlock>
    );
  }
  if (item.type === "secret_request") {
    return (
      <SecretRequestCard
        environmentId={ctx.activeThreadEnvironmentId}
        item={item}
        visibility={visibility}
      />
    );
  }
  if (item.type === "feedback_request") {
    return (
      <FeedbackRequestCard
        environmentId={ctx.activeThreadEnvironmentId}
        item={item}
        visibility={visibility}
      />
    );
  }
  if (item.type === "handoff_request") {
    return (
      <HandoffRequestCard
        environmentId={ctx.activeThreadEnvironmentId}
        item={item}
        visibility={visibility}
      />
    );
  }
  if (item.type === "link_request") {
    return (
      <LinkRequestCard
        environmentId={ctx.activeThreadEnvironmentId}
        item={item}
        visibility={visibility}
      />
    );
  }
  const lifecycleRow = (
    <V2LifecycleRow
      environmentId={ctx.activeThreadEnvironmentId}
      item={item}
      resourceSummary={row.resourceSummary}
      runs={ctx.runs}
      onOpenThread={ctx.onOpenThread}
      onRetryWorkspacePreparation={
        retryRunId === null ? undefined : () => ctx.onRetryWorkspacePreparation?.(retryRunId)
      }
    />
  );
  return item.type === "run_interrupt_result" ? (
    <WorkLogBlock continues={row.continuesWorkLog}>{lifecycleRow}</WorkLogBlock>
  ) : (
    lifecycleRow
  );
}
