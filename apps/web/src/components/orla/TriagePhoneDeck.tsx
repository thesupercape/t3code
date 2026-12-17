/* oxlint-disable t3code/no-untranslated-copy -- Christine's private phone one-at-a-time decision deck (Finding 14) */
import type { ReactNode } from "react";
import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";

export interface TriagePhoneDeckProps {
  readonly itemId: string;
  readonly index: number;
  readonly total: number;
  readonly hasPrev: boolean;
  readonly hasNext: boolean;
  readonly onPrev: () => void;
  readonly onNext: () => void;
  readonly onShowFullList: () => void;
  readonly clientName: string;
  readonly title: string;
  readonly urgent: boolean;
  readonly isNew?: boolean | undefined;
  readonly changedSummary?: string | undefined;
  readonly waitingReturnedLabel?: string | undefined;
  readonly facts: readonly { readonly slot: string; readonly value: string }[];
  readonly whatWeThink?: string | undefined;
  readonly recommendedAction?: string | undefined;
  readonly pendingLabel?: string | undefined;
  readonly consequenceLine: ReactNode;
  readonly primaryActions: ReactNode;
  readonly secondaryActions: ReactNode;
  readonly extraContent?: ReactNode;
}

const pill = "inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold";

export function TriagePhoneDeck({
  itemId,
  index,
  total,
  hasPrev,
  hasNext,
  onPrev,
  onNext,
  onShowFullList,
  clientName,
  title,
  urgent,
  isNew,
  changedSummary,
  waitingReturnedLabel,
  facts,
  whatWeThink,
  recommendedAction,
  pendingLabel,
  consequenceLine,
  primaryActions,
  secondaryActions,
  extraContent,
}: TriagePhoneDeckProps) {
  return (
    <section
      aria-label="One decision at a time"
      data-triage-phone-deck=""
      className="grid min-w-0 gap-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="font-semibold text-foreground tabular-nums">
          Decision {index + 1} of {total}
        </span>
        <Button size="xs" variant="ghost" onClick={onShowFullList}>
          Full list ({total})
        </Button>
      </div>

      <article
        aria-label={clientName}
        data-triage-item={itemId}
        data-urgent={urgent ? "true" : undefined}
        className={cn(
          "grid min-w-0 gap-2 rounded-xl border bg-card p-3",
          urgent
            ? "border-destructive/50 border-l-4 border-l-destructive bg-destructive/[0.03]"
            : "border-border/80",
        )}
      >
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <strong className="text-foreground">{clientName}</strong>
          {urgent && <span className={cn(pill, "bg-destructive/15 text-destructive")}>Urgent</span>}
          {isNew && <span className={cn(pill, "bg-primary/15 text-primary")}>New</span>}
          {changedSummary && (
            <span className={cn(pill, "bg-orla/15 text-orla-ink")}>Changed: {changedSummary}</span>
          )}
          {waitingReturnedLabel && (
            <span className={cn(pill, "bg-warning/15 text-warning-foreground")}>
              {waitingReturnedLabel}
            </span>
          )}
        </div>

        <h2 className="text-base font-semibold leading-snug text-foreground">{title}</h2>

        {facts.length > 0 && (
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground">
            {facts.map((fact, idx) => (
              <span key={fact.slot} className="inline-flex items-center gap-1.5">
                {idx > 0 && <span aria-hidden>·</span>}
                <span
                  className={cn(
                    fact.slot === "amount" && "font-semibold tabular-nums text-foreground",
                  )}
                >
                  {fact.value}
                </span>
              </span>
            ))}
          </div>
        )}

        {(whatWeThink || recommendedAction) && (
          <div
            data-triage-inline-think=""
            className="grid gap-0.5 rounded-md border-l-2 border-primary/50 bg-primary/[0.04] px-2 py-1 text-xs leading-snug text-foreground"
          >
            {whatWeThink && (
              <p className="line-clamp-2">
                <strong className="text-primary">What we think:</strong> {whatWeThink}
              </p>
            )}
            {recommendedAction && recommendedAction !== whatWeThink && (
              <p className="line-clamp-1 text-muted-foreground">
                <strong className="text-orla-ink dark:text-orla-glow">Recommended:</strong>{" "}
                {recommendedAction}
              </p>
            )}
          </div>
        )}

        <p className="line-clamp-2 text-xs leading-snug text-muted-foreground">{consequenceLine}</p>

        {pendingLabel && (
          <div
            data-triage-saving=""
            role="status"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-primary"
          >
            <Spinner className="size-3.5" />
            <span>{pendingLabel}</span>
          </div>
        )}

        <div className="grid min-w-0 gap-2" data-triage-phone-primary="">
          {primaryActions}
        </div>

        <div className="flex flex-wrap items-center gap-1.5 border-t border-border/50 pt-2">
          {secondaryActions}
        </div>

        {extraContent}
      </article>

      <div className="flex items-center justify-between gap-2">
        <Button
          size="lg"
          variant="outline"
          className="min-h-11 flex-1"
          disabled={!hasPrev}
          onClick={onPrev}
        >
          <ChevronLeftIcon className="size-4" aria-hidden />
          Prev
        </Button>
        <Button
          size="lg"
          variant="secondary"
          className="min-h-11 flex-1"
          disabled={!hasNext}
          onClick={onNext}
        >
          Next
          <ChevronRightIcon className="size-4" aria-hidden />
        </Button>
      </div>
    </section>
  );
}
