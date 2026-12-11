import { useEffect, useRef, useState } from "react";
import { useGT } from "gt-react";
import { BotIcon, AudioLinesIcon } from "lucide-react";
import { ThreadId, type EnvironmentId, type ScopedThreadRef } from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { requestSpeech } from "../../voice/browserSpeech";

type Opening = "orla" | "otis" | null;

/**
 * Orla's entry at the top of the chat list, with the way back to the Otis voice chat under it.
 * It renders in every build: the Mac release leaves the Otis screen out, not this entry.
 */
export function OtisButton({
  environmentId,
  onOpen,
}: {
  environmentId: EnvironmentId | null;
  onOpen: (thread: ScopedThreadRef) => unknown;
}) {
  const abort = useRef<AbortController | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Unmount aborts the outstanding request to open the external assistant session.
  useEffect(() => () => abort.current?.abort(), []);
  const [opening, setOpening] = useState<Opening>(null);
  const [error, setError] = useState<string>();
  const gt = useGT();
  const open = async (who: "orla" | "otis") => {
    if (!environmentId || opening) return;
    const name = who === "orla" ? "Orla" : "Otis";
    const controller = new AbortController();
    abort.current = controller;
    setOpening(who);
    setError(undefined);
    try {
      const result = await requestSpeech(
        environmentId,
        { action: who === "orla" ? "orla.open" : "otis.open", callId: who },
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (!result.threadId) throw new Error(`${name} could not be opened.`);
      await onOpen(scopeThreadRef(environmentId, ThreadId.make(result.threadId)));
    } catch (error) {
      if (!controller.signal.aborted)
        setError(error instanceof Error ? error.message : `${name} is unavailable.`);
    } finally {
      if (!controller.signal.aborted) setOpening(null);
    }
  };
  const disabled = opening !== null || !environmentId;
  return (
    <div data-orla-entry className="flex flex-col gap-0.5">
      <button
        type="button"
        className="flex w-full items-center gap-2.5 rounded-xl border border-orla/25 bg-orla/10 px-3 py-2 text-left text-sm font-semibold text-foreground hover:bg-orla/16 focus-visible:ring-2 focus-visible:ring-orla/60 focus-visible:outline-none focus-visible:ring-inset disabled:opacity-60"
        disabled={disabled}
        onClick={() => void open("orla")}
      >
        <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-orla/20 text-orla-ink dark:text-orla-glow">
          <BotIcon aria-hidden className="size-4" />
        </span>
        {opening === "orla" ? gt`Opening Orla...` : "Orla"}
      </button>
      <button
        type="button"
        className="flex w-full items-center gap-2 rounded-md px-3 py-1 text-left text-xs text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset disabled:opacity-60"
        disabled={disabled}
        onClick={() => void open("otis")}
      >
        <AudioLinesIcon aria-hidden className="size-3.5 shrink-0" />
        {opening === "otis" ? gt`Opening Otis...` : gt`Open Otis voice`}
      </button>
      {error ? (
        <p role="alert" className="px-3 text-xs text-destructive-foreground">
          {error}
        </p>
      ) : null}
    </div>
  );
}
