import { Link } from "@tanstack/react-router";
import { BotIcon, ChartNoAxesColumnIcon, RefreshCwIcon } from "lucide-react";
import { useState } from "react";
import { formatDayShort, makeWindow } from "@t3tools/shared/usageFormat";
import { mergeRepeatedInputSummaries } from "@t3tools/shared/usageRepeatedInput";

import { isElectron } from "../../env";
import { useUsage } from "../../state/usage";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { SidebarInset } from "../ui/sidebar";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import { RepeatedInputSection } from "./RepeatedInputSection";

const PERIODS = [
  [7, "7 days"],
  [30, "30 days"],
  [90, "90 days"],
  [120, "120 days"],
  [365, "1 year"],
] as const;

const SELECT_CLASS =
  "min-h-10 min-w-0 rounded-lg border border-border bg-background px-3 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-ring";

export function RepeatedInputPage() {
  const [selection, setSelection] = useState(() => ({ days: 30, window: makeWindow(30) }));
  const [environmentId, setEnvironmentId] = useState("all");
  const { environments, refresh } = useUsage({
    ...selection.window,
    includeRepeatedInput: true,
  });
  const selected = (() =>
    environments.filter(
      (entry) => environmentId === "all" || entry.environmentId === environmentId,
    ))();
  const data = (() => mergeRepeatedInputSummaries(selected))();
  const pending = selected.some((entry) => entry.isPending);
  const incomplete = selected.filter(
    (entry) =>
      entry.error !== null ||
      entry.isPending ||
      entry.summary?.repeatedInput?.catalog === undefined,
  );
  const failed = selected.some((entry) => entry.error !== null);
  const refreshWindow = () => {
    const window = makeWindow(selection.days);
    if (
      window.sinceDay === selection.window.sinceDay &&
      window.untilDay === selection.window.untilDay
    ) {
      void refresh();
    } else {
      setSelection({ days: selection.days, window });
    }
  };

  return (
    <SidebarInset className="isolate h-dvh min-h-0 overflow-hidden overscroll-y-none">
      <WorkspacePageHeader electron={isElectron}>
        <div className="flex w-full min-w-0 items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-2">
            <BotIcon aria-hidden className="size-4 shrink-0 text-orla-ink dark:text-orla-glow" />
            <span className="truncate text-sm font-medium">Skills</span>
          </div>
          <Link
            to="/usage"
            className="inline-flex min-h-10 shrink-0 items-center gap-1.5 rounded-md px-2 text-sm text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <ChartNoAxesColumnIcon aria-hidden className="size-4" />
            Usage
          </Link>
        </div>
      </WorkspacePageHeader>
      <ScrollArea className="min-h-0 flex-1">
        <WorkspacePageContainer width="wide" className="gap-8 pb-12">
          <div className="space-y-5">
            <div className="flex items-start gap-3.5">
              <div
                aria-hidden
                className="mt-0.5 flex size-11 shrink-0 items-center justify-center rounded-xl border border-orla/20 bg-orla/10 text-orla-ink dark:border-orla/25 dark:bg-orla/15 dark:text-orla-glow"
              >
                <BotIcon className="size-6" />
              </div>
              <div className="min-w-0 space-y-1">
                <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Skills</h1>
                <p className="max-w-2xl text-sm leading-relaxed text-muted-foreground">
                  The playbooks and helper guides your assistants read during your chats, how often
                  they&apos;re used, and when they were last active.
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-end gap-3">
              <label className="flex min-w-0 flex-1 flex-col gap-1.5 text-xs text-muted-foreground sm:flex-none">
                Time range
                <select
                  aria-label="Skills period"
                  className={SELECT_CLASS}
                  value={selection.days}
                  onChange={(event) => {
                    const days = Number(event.target.value);
                    setSelection({ days, window: makeWindow(days) });
                  }}
                >
                  {PERIODS.map(([days, label]) => (
                    <option key={days} value={days}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex min-w-0 flex-1 flex-col gap-1.5 text-xs text-muted-foreground sm:max-w-64">
                Computer
                <select
                  aria-label="Skills computer"
                  className={SELECT_CLASS}
                  value={environmentId}
                  onChange={(event) => setEnvironmentId(event.target.value)}
                >
                  <option value="all">All computers</option>
                  {environments.map((entry) => (
                    <option key={entry.environmentId} value={entry.environmentId}>
                      {entry.label}
                    </option>
                  ))}
                  {environmentId !== "all" &&
                  !environments.some((entry) => entry.environmentId === environmentId) ? (
                    <option value={environmentId}>Disconnected computer</option>
                  ) : null}
                </select>
              </label>
              <Button
                variant="outline"
                className="min-h-10"
                aria-label="Refresh skills"
                aria-busy={pending}
                disabled={pending}
                onClick={refreshWindow}
              >
                <RefreshCwIcon aria-hidden className="size-4" />
                <span className="hidden sm:inline">Refresh</span>
              </Button>
              <p className="basis-full text-xs text-muted-foreground sm:ml-auto sm:basis-auto sm:pb-2.5">
                {formatDayShort(selection.window.sinceDay)} to{" "}
                {formatDayShort(selection.window.untilDay)}
              </p>
            </div>
          </div>

          {data && incomplete.length > 0 ? (
            <div
              role="status"
              className="rounded-xl border border-border bg-muted/25 px-4 py-3 text-sm"
            >
              <p>Showing what&apos;s available so far. Some computers are still catching up.</p>
              <ul className="mt-2 space-y-1 text-xs text-muted-foreground">
                {incomplete.map((entry) => (
                  <li key={entry.environmentId}>
                    {entry.label}:{" "}
                    {entry.error ??
                      (entry.isPending
                        ? "Updating"
                        : entry.summary?.repeatedInput
                          ? "Skill list unavailable"
                          : "Unavailable")}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {data ? (
            <RepeatedInputSection data={data} />
          ) : (
            <div
              role="status"
              className="rounded-xl border border-border bg-card/40 px-5 py-10 sm:px-8"
            >
              <div className="flex items-center gap-2.5">
                <BotIcon aria-hidden className="size-5 text-orla-ink dark:text-orla-glow" />
                <h2 className="text-lg font-medium">
                  {pending
                    ? "Checking your skills"
                    : failed
                      ? "Could not load skills right now"
                      : "No skills to show yet"}
                </h2>
              </div>
              <p className="mt-2 max-w-xl text-sm leading-relaxed text-muted-foreground">
                {pending
                  ? "Reading recent chat history to see which playbooks and guides were used."
                  : failed
                    ? "A selected computer could not be reached. Reconnect it and click Refresh to try again."
                    : selected.length === 0
                      ? "Connect a computer to see your skills and helper guides."
                      : "The selected computer did not return a skills summary yet. Try choosing another computer or refreshing."}
              </p>
            </div>
          )}
        </WorkspacePageContainer>
      </ScrollArea>
    </SidebarInset>
  );
}
