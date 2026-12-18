/* oxlint-disable t3code/no-untranslated-copy -- Christine's private English triage workspace */
import { useRouter } from "@tanstack/react-router";
import { ArrowLeftIcon, ChevronDownIcon } from "lucide-react";
import { useState } from "react";
import { ComposerBanner } from "../chat/ComposerBanner";
import { Button } from "../ui/button";
import type { TriageBrief } from "./triageChat";

export function TriageBackground({
  brief,
  onInsert,
  canInsert,
}: {
  brief: TriageBrief;
  onInsert: (text: string) => void;
  canInsert: boolean;
}) {
  const router = useRouter();
  const [expanded, setExpanded] = useState(true);
  return (
    <ComposerBanner.Surface detached className="mb-2 px-3 py-2 text-sm">
      <div className="flex items-center gap-2">
        <Button size="xs" variant="outline" onClick={() => router.history.back()}>
          <ArrowLeftIcon aria-hidden /> Back to triage
        </Button>
        <span className="min-w-0 flex-1 truncate font-medium">{brief.clientName}</span>
        <Button
          size="xs"
          variant="ghost"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          Background <ChevronDownIcon aria-hidden className={expanded ? "rotate-180" : ""} />
        </Button>
      </div>
      {expanded && (
        <div className="mt-2 grid min-w-0 grid-cols-1 max-h-[min(36dvh,19rem)] gap-2 overflow-y-auto overscroll-contain [overflow-wrap:anywhere]">
          <strong className="leading-snug sm:hidden">{brief.title}</strong>
          <dl className="grid gap-1 leading-snug">
            {brief.facts.map(({ label, text }) => (
              <div key={label}>
                <dt className="mr-1 inline font-semibold">{label}</dt>
                <dd className="inline text-muted-foreground">{text}</dd>
              </div>
            ))}
          </dl>
          {canInsert && (
            <div className="grid min-w-0 grid-cols-1 gap-1.5">
              <span className="text-xs text-muted-foreground">
                Suggested replies · Choose one to edit
              </span>
              <div className="flex min-w-0 flex-wrap gap-1.5">
                {brief.suggestions.map((text) => (
                  <Button
                    key={text}
                    className="max-w-full"
                    size="xs-multiline"
                    variant="outline"
                    onClick={() => onInsert(text)}
                  >
                    <span className="min-w-0 text-left [overflow-wrap:anywhere]">{text}</span>
                  </Button>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </ComposerBanner.Surface>
  );
}
