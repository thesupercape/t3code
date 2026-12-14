/* oxlint-disable t3code/no-untranslated-copy -- Orla's internal English side quests for Christine */
import type { EnvironmentId } from "@t3tools/contracts";
import { CompassIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { summarizeSideQuests } from "./orlaSideQuests.logic";
import { setOrlaSideQuestOpen, useOrlaSideQuestView } from "./orlaSideQuestStore";
import {
  useOrlaSideQuestExit,
  useOrlaSideQuests,
  useOrlaSideQuestsOffered,
} from "./useOrlaSideQuests";

/** Orla's header entry to her side quests; it opens and closes the drawer over the chat. */
export function OrlaSideQuestButton({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const offered = useOrlaSideQuestsOffered(environmentId);
  const { open } = useOrlaSideQuestView(environmentId);
  const { count, working, needsYou } = summarizeSideQuests(useOrlaSideQuests(environmentId));
  const { close } = useOrlaSideQuestExit(environmentId);
  if (!offered) return null;
  const status = needsYou
    ? "One is waiting on you."
    : working
      ? "One is still answering."
      : count > 0
        ? "Pick up where you left off."
        : "Ask a quick question without losing your place with Orla.";
  return (
    <SharedTooltipTrigger
      side="bottom"
      align="end"
      label={
        <span className="block max-w-72 py-1 text-sm leading-snug whitespace-normal">{status}</span>
      }
      render={
        <button
          type="button"
          data-orla-side-quest-button=""
          aria-label={count > 0 ? `Side Quest, ${count} open` : "Side Quest"}
          aria-pressed={open}
          onClick={() => (open ? close() : setOrlaSideQuestOpen(environmentId, true))}
          className={cn(
            "inline-flex h-6 shrink-0 cursor-pointer items-center gap-1.5 rounded-md border border-orla/30 bg-orla/10 px-2 text-xs font-medium text-orla-ink transition-colors hover:border-orla/50 hover:bg-orla/18 focus-visible:ring-2 focus-visible:ring-orla/60 focus-visible:outline-none focus-visible:ring-inset dark:border-orla/35 dark:bg-orla/15 dark:text-orla-glow dark:hover:bg-orla/25",
            open && "border-orla/60 bg-orla/22 dark:border-orla/60 dark:bg-orla/30",
          )}
        />
      }
    >
      <CompassIcon className="size-3.5 shrink-0" aria-hidden />
      <span className="hidden sm:inline">Side Quest</span>
      {count > 0 ? (
        <span
          data-orla-side-quest-count=""
          aria-hidden
          className="rounded-full bg-orla/20 px-1.5 text-2xs font-semibold tabular-nums dark:bg-orla/30"
        >
          {count}
        </span>
      ) : null}
      {working || needsYou ? (
        <span
          data-orla-side-quest-dot={needsYou ? "needs-you" : "working"}
          aria-hidden
          className={cn(
            "size-1.5 shrink-0 rounded-full",
            needsYou ? "bg-warning" : "bg-orla motion-safe:animate-pulse",
          )}
        />
      ) : null}
    </SharedTooltipTrigger>
  );
}
