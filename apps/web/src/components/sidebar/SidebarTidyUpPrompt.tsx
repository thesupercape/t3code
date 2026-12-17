import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { part, plural, T, useGT } from "gt-react";
import { ChevronDownIcon, Undo2Icon, XIcon } from "lucide-react";
import { useState } from "react";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";
import { TIDY_UP_DISMISSED_AT_KEY, type TidyUpCandidate } from "./tidyUp.logic";

function readDismissedAtMs(): number | null {
  try {
    const raw = window.localStorage.getItem(TIDY_UP_DISMISSED_AT_KEY);
    if (!raw) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function writeDismissedAtMs(timestampMs: number): void {
  try {
    window.localStorage.setItem(TIDY_UP_DISMISSED_AT_KEY, String(timestampMs));
  } catch {
    // Ignore storage write restrictions.
  }
}

export interface SidebarTidyUpPromptProps {
  readonly candidates: readonly TidyUpCandidate[];
  readonly canShow: boolean;
  readonly onSettle: (
    threads: readonly EnvironmentThreadShell[],
  ) => Promise<readonly EnvironmentThreadShell[]>;
  readonly onUndo: (
    threads: readonly EnvironmentThreadShell[],
  ) => Promise<readonly EnvironmentThreadShell[]>;
  readonly onDismissed?: (timestampMs: number) => void;
}

export function readTidyUpDismissedAtMs(): number | null {
  return readDismissedAtMs();
}

export function SidebarTidyUpPrompt(props: SidebarTidyUpPromptProps) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [recentSettled, setRecentSettled] = useState<readonly EnvironmentThreadShell[]>([]);

  if (recentSettled.length > 0) {
    const settledCount = recentSettled.length;
    const settledSummary = gt`${plural({ count: settledCount }, { one: "Settled 1 chat.", other: part`Settled ${{ count: settledCount }} chats.` })}`;
    return (
      <li className="px-2 pt-2" data-tidy-up-undo>
        <div className="flex items-center gap-1.5 rounded-md border border-sidebar-border/80 bg-sidebar-control-surface px-2.5 py-2 text-xs text-sidebar-foreground">
          <span className="min-w-0 flex-1">{settledSummary}</span>
          <Button
            size="xs"
            variant="ghost"
            disabled={busy}
            onClick={() => {
              if (busy) return;
              const toRestore = recentSettled;
              setBusy(true);
              void props
                .onUndo(toRestore)
                .then((remaining) => {
                  setRecentSettled(remaining);
                })
                .finally(() => {
                  setBusy(false);
                });
            }}
          >
            <Undo2Icon aria-hidden className="size-3" /> <T>Undo</T>
          </Button>
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt`Dismiss settled notice`}
            disabled={busy}
            onClick={() => setRecentSettled([])}
          >
            <XIcon aria-hidden className="size-3" />
          </Button>
        </div>
      </li>
    );
  }

  if (!props.canShow || props.candidates.length === 0) return null;

  const count = props.candidates.length;
  const heading = gt`${plural({ count }, { one: "This chat looks finished:", other: part`These ${{ count }} chats look finished:` })}`;

  return (
    <li className="px-2 pt-2" data-tidy-up-prompt>
      <div className="rounded-md border border-sidebar-border/80 bg-sidebar-control-surface px-2.5 py-2 text-xs text-sidebar-foreground">
        <div className="font-medium leading-snug">{heading}</div>
        {expanded ? (
          <ul className="mt-1.5 space-y-1 border-t border-sidebar-border/60 pt-1.5 text-2xs text-sidebar-muted-foreground">
            {props.candidates.map((candidate) => (
              <li key={candidate.threadKey} className="truncate">
                <span className="text-sidebar-foreground">{candidate.thread.title}</span>
                {" · "}
                <span>{candidate.sectionName}</span>
              </li>
            ))}
          </ul>
        ) : null}
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <Button
            size="xs"
            variant="secondary"
            disabled={busy}
            onClick={() => {
              if (busy) return;
              const chosen = props.candidates.map((candidate) => candidate.thread);
              setBusy(true);
              void props
                .onSettle(chosen)
                .then((settled) => {
                  setExpanded(false);
                  if (settled.length > 0) {
                    setRecentSettled(settled);
                  }
                })
                .finally(() => {
                  setBusy(false);
                });
            }}
          >
            {busy ? <T>Settling…</T> : <T>Settle them</T>}
          </Button>
          <Button
            size="xs"
            variant="ghost-muted"
            disabled={busy}
            onClick={() => {
              const nowMs = Date.now();
              writeDismissedAtMs(nowMs);
              setExpanded(false);
              props.onDismissed?.(nowMs);
            }}
          >
            <T>Not now</T>
          </Button>
          <Button
            size="micro"
            variant="ghost-muted"
            className="ml-auto"
            aria-expanded={expanded}
            onClick={() => setExpanded((current) => !current)}
          >
            <span>{expanded ? <T>Hide</T> : <T>See which ones</T>}</span>
            <ChevronDownIcon
              aria-hidden
              className={cn("size-3 shrink-0 transition-transform", expanded && "rotate-180")}
            />
          </Button>
        </div>
      </div>
    </li>
  );
}
