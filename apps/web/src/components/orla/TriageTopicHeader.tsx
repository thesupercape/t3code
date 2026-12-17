/* oxlint-disable t3code/no-untranslated-copy -- Christine's private cross-lane topic header (Finding 15) */
import type { ReactNode } from "react";
import { ChevronRightIcon } from "lucide-react";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";

export interface TriageTopicHeaderProps {
  readonly summaryLine: string;
  readonly relatedCount: number;
  readonly relatedSummary?: string | undefined;
  readonly expanded: boolean;
  readonly onToggleRelated: () => void;
  readonly children?: ReactNode;
}

export function TriageTopicHeader({
  summaryLine,
  relatedCount,
  relatedSummary,
  expanded,
  onToggleRelated,
  children,
}: TriageTopicHeaderProps) {
  return (
    <div
      data-triage-topic-group=""
      className="mt-1.5 rounded-lg border border-border/60 bg-muted/20 px-2.5 py-1.5"
    >
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-xs">
        <span className="font-semibold text-foreground">{summaryLine}</span>
        {relatedCount > 0 && (
          <Button
            size="xs"
            variant="ghost-muted"
            aria-expanded={expanded}
            onClick={onToggleRelated}
          >
            <ChevronRightIcon
              aria-hidden
              className={cn("size-3.5 transition-transform", expanded && "rotate-90")}
            />
            <span>
              {expanded
                ? "Hide related"
                : relatedSummary
                  ? `Show ${relatedCount} related (${relatedSummary})`
                  : `Show ${relatedCount} related`}
            </span>
          </Button>
        )}
      </div>
      {expanded && children ? (
        <div className="mt-1.5 border-t border-border/50 pt-1.5">{children}</div>
      ) : null}
    </div>
  );
}
