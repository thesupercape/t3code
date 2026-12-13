import type { SpokenCommand, SpokenRoom } from "@t3tools/contracts";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { groupBy } from "effect/Array";
import { useState } from "react";
import { T, useGT } from "gt-react";
import { Link } from "@tanstack/react-router";
import { PauseIcon, PlayIcon, RepeatIcon, SkipForwardIcon } from "lucide-react";
import type { WaitingOnYouEntry } from "../sidebar/waitingOnYou.logic";
import { Button } from "../ui/button";

import { spokenCards, type SpokenFilter } from "./spoken.logic";
import { SpokenCard } from "./SpokenCard";

type WithoutRequest<T> = T extends unknown ? Omit<T, "request_id"> : never;
type Action = WithoutRequest<SpokenCommand>;
export function SpokenPage(props: {
  room: SpokenRoom;
  projects?: readonly EnvironmentProject[];
  waiting: readonly WaitingOnYouEntry[];
  threads: readonly EnvironmentThreadShell[];
  disabled: boolean;
  send: (action: Action) => void;
  earlier?: (() => void) | undefined;
  insetTitle?: boolean;
  error?: string | undefined;
}) {
  const gt = useGT();
  const labels = { Today: gt`Today`, Waiting: gt`Waiting`, "All saved": gt`All saved` };
  const [filter, setFilter] = useState<SpokenFilter>("Today");
  const { room, send, disabled } = props;
  const resume = room.paused || room.hold || !room.speaking;
  const { needs, sections, missing, byLine, count } = spokenCards(
    room,
    props.threads,
    props.projects ?? [],
    props.waiting,
    filter,
  );
  const renderCard = (card: (typeof needs)[number], openAsk = false) => (
    <SpokenCard
      key={card.face.line.id}
      item={card.face}
      earlier={card.earlier}
      byLine={byLine}
      room={room}
      disabled={disabled}
      play={(id) => send({ action: "play", id })}
      openAsk={openAsk}
    />
  );
  return (
    <section className="mx-auto flex h-dvh w-full max-w-[860px] min-w-0 flex-1 flex-col bg-background text-base text-foreground">
      <header className="flex items-center gap-2 px-3 pt-4 sm:px-6">
        <h1
          className={`mr-auto text-xl font-semibold ${props.insetTitle ? "pl-(--workspace-titlebar-control-size)" : ""}`}
        >
          <T>Spoken</T>
        </h1>
        <Button
          variant="outline"
          size="sm-pill"
          disabled={disabled}
          aria-pressed={room.speaking}
          onClick={() => send({ action: "speaking", value: !room.speaking })}
        >
          {room.speaking ? gt`Speaking on` : gt`Speaking off`}
          <span
            aria-hidden="true"
            className={`flex h-3 w-5 items-center rounded-full bg-muted-foreground/30 px-0.5 ${room.speaking ? "justify-end text-success" : "text-muted-foreground"}`}
          >
            <span className="size-2 rounded-full bg-current" />
          </span>
        </Button>
        <Button
          variant="outline"
          size="sm-pill"
          disabled={disabled}
          aria-pressed={room.hold}
          onClick={() => send({ action: "hold", value: !room.hold })}
        >
          {room.hold ? gt`Release hold` : gt`Hold`}
          <span
            aria-hidden="true"
            className={`flex h-3 w-5 items-center rounded-full bg-muted-foreground/30 px-0.5 ${room.hold ? "justify-end text-success" : "text-muted-foreground"}`}
          >
            <span className="size-2 rounded-full bg-current" />
          </span>
        </Button>
      </header>
      <nav className="mx-3 mt-2 flex items-center gap-4 border-b text-sm sm:mx-6">
        {(["Today", "Waiting", "All saved"] as const).map((name) => (
          <button
            key={name}
            type="button"
            aria-pressed={filter === name}
            onClick={() => setFilter(name)}
            className="min-h-11 border-b-2 border-transparent text-muted-foreground aria-pressed:border-current aria-pressed:text-foreground"
          >
            {name === "Waiting" ? gt`Waiting ${{ count }}` : labels[name]}
          </button>
        ))}
        <button
          type="button"
          className="ml-auto min-h-11"
          disabled={disabled}
          onClick={() => send({ action: "today" })}
        >
          <T>Replay today</T>
        </button>
      </nav>
      <div className="min-h-0 flex-1 overflow-auto px-3 py-2 sm:px-6">
        {count > 0 && (
          <h2 className="mt-3 text-xs font-semibold uppercase tracking-wide text-warning-foreground">
            <T>Needs you</T>
          </h2>
        )}
        {Array.from(
          Object.entries(groupBy(needs, (card) => card.face.section)),
          ([name, cards]) => (
            <section key={name}>
              <h3 className="mt-3 text-sm font-semibold">{name}</h3>
              {cards.map((card) => renderCard(card, true))}
            </section>
          ),
        )}
        {missing.map(({ thread, sectionName, kind }) => (
          <Link
            key={thread.environmentId + thread.id}
            className="block border-t p-3"
            to="/$environmentId/$threadId"
            params={{ environmentId: thread.environmentId, threadId: thread.id }}
          >
            <strong className="block">{sectionName}</strong>
            {thread.title} ·
            {kind === "approval"
              ? gt`Wants your OK`
              : thread.source.pendingRuntimeRequest?.text
                ? gt`Asks`
                : gt`Asks you a question`}{" "}
            {thread.source.pendingRuntimeRequest?.text}
          </Link>
        ))}
        {sections.size > 0 && (
          <h2 className="mt-5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            {labels[filter]}
          </h2>
        )}
        {Array.from(sections, ([section, cards]) => (
          <section key={section}>
            <h3 className="mt-4 text-sm font-semibold">{section}</h3>
            {cards.map((card) => renderCard(card))}
          </section>
        ))}
        {!sections.size && !count && (
          <p className="p-3 text-muted-foreground">
            {filter === "Waiting" ? gt`Nothing waiting` : gt`No spoken lines`}
          </p>
        )}
        {props.earlier && (
          <Button variant="ghost" onClick={props.earlier}>
            <T>Show earlier messages</T>
          </Button>
        )}
      </div>
      {props.error && (
        <p className="px-4 text-sm" role="alert">
          {props.error}
        </p>
      )}
      <footer
        className="flex flex-wrap items-center gap-1 border-t bg-sidebar px-2 pt-2 sm:px-5"
        style={{ paddingBottom: "max(0.5rem, env(safe-area-inset-bottom))" }}
      >
        <Button
          variant="ghost"
          disabled={disabled}
          aria-label={gt`Repeat this message`}
          onClick={() => send({ action: "repeat" })}
        >
          <RepeatIcon />
          <T>Repeat</T>
        </Button>
        <Button
          variant="ghost"
          disabled={disabled}
          onClick={() => send({ action: resume ? "resume" : "pause" })}
        >
          {resume ? <PlayIcon /> : <PauseIcon />}
          {resume ? gt`Resume` : gt`Pause`}
        </Button>
        <Button
          variant="ghost"
          disabled={disabled}
          aria-label={gt`Skip this message`}
          onClick={() => send({ action: "skip" })}
        >
          <SkipForwardIcon />
          <T>Skip</T>
        </Button>
        {room.paused && (
          <span className="text-xs text-muted-foreground">
            {gt`Paused · ${{ count: room.pending ?? room.messages.filter((line) => line.state === "pending").length }} not played yet`}
          </span>
        )}
        <span className="ml-auto text-xs text-muted-foreground">
          {room.sink === "phone" ? gt`On your phone` : gt`At your desk`}
        </span>
      </footer>
    </section>
  );
}
