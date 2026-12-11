import { useEffect, useRef, useState } from "react";
import { useGT } from "gt-react";
import { BotIcon, AudioLinesIcon } from "lucide-react";
import {
  OTIS_THREAD_ID,
  ThreadId,
  type EnvironmentId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { useProjects, useThreadShell } from "../../state/entities";
import { requestSpeech } from "../../voice/browserSpeech";

type Opening = "orla" | "otis" | null;

/** Orla's entry and the link to Otis when the server can open it. */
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
  const [otisDestination, setOtisDestination] = useState<{
    environmentId: EnvironmentId;
    projects: ReturnType<typeof useProjects>;
    hasOtisThread: boolean;
  } | null>(null);
  const projects = useProjects();
  const hasOtisThread =
    useThreadShell(
      environmentId ? scopeThreadRef(environmentId, ThreadId.make(OTIS_THREAD_ID)) : null,
    ) !== null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Refresh the server's destination check when the environment or its chat and project inventory changes.
  useEffect(() => {
    if (!environmentId) return;
    let probe: AbortController | undefined;
    const check = () => {
      probe?.abort();
      const controller = new AbortController();
      probe = controller;
      void requestSpeech(
        environmentId,
        { action: "otis.available", callId: "otis" },
        controller.signal,
      ).then(
        (result) => {
          if (!controller.signal.aborted)
            setOtisDestination(
              result.available === true ? { environmentId, projects, hasOtisThread } : null,
            );
        },
        () => {
          if (!controller.signal.aborted) setOtisDestination(null);
        },
      );
    };
    check();
    window.addEventListener("focus", check);
    return () => {
      probe?.abort();
      window.removeEventListener("focus", check);
    };
  }, [environmentId, projects, hasOtisThread]);

  const hasOtisDestination =
    otisDestination !== null &&
    otisDestination.environmentId === environmentId &&
    otisDestination.projects === projects &&
    otisDestination.hasOtisThread === hasOtisThread;
  const gt = useGT();
  const open = async (who: "orla" | "otis") => {
    if (!environmentId || opening || (who === "otis" && !hasOtisDestination)) return;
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
      if (who === "otis" && result.available === false) {
        setOtisDestination(null);
        return;
      }
      if (!result.threadId) throw new Error(gt`${name} could not be opened.`);
      await onOpen(scopeThreadRef(environmentId, ThreadId.make(result.threadId)));
    } catch (error) {
      if (!controller.signal.aborted)
        setError(error instanceof Error ? error.message : gt`${name} is unavailable.`);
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
        {opening === "orla" ? gt`Opening Orla...` : gt`Orla`}
      </button>
      {hasOtisDestination ? (
        <button
          type="button"
          className="flex w-full items-center gap-2 rounded-md px-3 py-1 text-left text-xs text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none focus-visible:ring-inset disabled:opacity-60"
          disabled={disabled}
          onClick={() => void open("otis")}
        >
          <AudioLinesIcon aria-hidden className="size-3.5 shrink-0" />
          {opening === "otis" ? gt`Opening Otis...` : gt`Open Otis voice`}
        </button>
      ) : null}
      {error ? (
        <p role="alert" className="px-3 text-xs text-destructive-foreground">
          {error}
        </p>
      ) : null}
    </div>
  );
}
