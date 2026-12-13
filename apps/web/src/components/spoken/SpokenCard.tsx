import type { ReactNode } from "react";
import { useState } from "react";
import type { SpokenLine, SpokenRoom } from "@t3tools/contracts";
import { Link } from "@tanstack/react-router";
import { PlayIcon } from "lucide-react";
import { useGT, T } from "gt-react";
import { createMarkdownRenderer } from "../chat/markdownRenderer";
import { spokenSentence, type SpokenItem } from "./spoken.logic";

const markdown = createMarkdownRenderer({
  markdown: { math: false, breaks: true, escapeHtml: true, insights: false, extensions: {} },
  urlTransform: (url) => (/^https?:\/\//i.test(url) ? url : ""),
  components: {
    a: ({ href, children }) =>
      href ? (
        <a href={href} rel="noreferrer" target="_blank" className="underline">
          {children}
        </a>
      ) : (
        <>{children}</>
      ),
    img: ({ alt }) => <>{alt}</>,
  },
});
const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
function Destination({ item, children }: { item: SpokenItem; children: ReactNode }) {
  const { thread, message, href } = item;
  if (thread)
    return (
      <Link
        to="/$environmentId/$threadId"
        params={{ environmentId: thread.environmentId, threadId: thread.id }}
        search={message ? { message } : {}}
      >
        {children}
      </Link>
    );
  return href ? <a href={href}>{children}</a> : null;
}

function Summary({ line, byLine }: { line: SpokenLine; byLine: ReadonlyMap<string, SpokenItem> }) {
  const gt = useGT();
  const [all, setAll] = useState(false);
  const summaries = new Map(line.written_summary?.map((s) => [s.id, s.text]));
  const sources = line.sources ?? [];
  return (
    <>
      <ul className="divide-y">
        {(all ? sources : sources.slice(0, 4)).map((id) => {
          const item = byLine.get(id);
          const text = (
            summaries.get(id) ||
            item?.line.speech_words ||
            item?.line.text ||
            ""
          ).replace(/^(?:[^:\n]{1,20}:\s+)+/, "");
          const content = (
            <span className="flex flex-wrap items-baseline gap-x-3 py-1">
              <strong className="font-medium">{item?.section}</strong>
              {text}
              {(item?.href || item?.thread) && " ›"}
            </span>
          );
          return (
            <li key={id}>
              {item && (item.thread || item.href) ? (
                <Destination item={item}>{content}</Destination>
              ) : (
                content
              )}
            </li>
          );
        })}
      </ul>
      {sources.length > 4 && (
        <button type="button" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? gt`Show fewer` : gt`${{ count: sources.length - 4 }} more`}
        </button>
      )}
    </>
  );
}

export function SpokenCard({
  item,
  earlier = [],
  byLine,
  room,
  disabled,
  play,
  openAsk = false,
}: {
  item: SpokenItem;
  earlier?: readonly SpokenItem[];
  byLine: ReadonlyMap<string, SpokenItem>;
  room: SpokenRoom;
  disabled: boolean;
  play: (id: string) => void;
  openAsk?: boolean;
}) {
  const gt = useGT();
  const [expanded, setExpanded] = useState(false);
  const [history, setHistory] = useState(false);
  const { line, title, agent } = item;
  const digest = line.id.startsWith("digest-");
  const playing =
    !room.paused &&
    !room.hold &&
    room.speaking &&
    room.lease?.id === line.id &&
    !room.lease.pending_start;
  const full = line.chat_alert?.full_text?.trim() || line.detail?.trim();
  const sentence = spokenSentence(line);
  return (
    <article
      className={`my-2 flex min-w-0 gap-3 rounded-lg border p-3 text-sm sm:p-4 ${openAsk ? "border-warning/30 bg-warning/5" : playing ? "border-success/50 bg-muted" : "bg-card"}`}
    >
      <button
        type="button"
        disabled={disabled}
        onClick={() => play(line.id)}
        aria-label={gt`Play ${{ title }}`}
        className="grid size-9 shrink-0 place-items-center rounded-full border hover:bg-muted"
      >
        <PlayIcon className="size-3.5 fill-current" />
      </button>
      <div className="min-w-0 flex-1 space-y-1 wrap-anywhere">
        <div className="flex items-baseline justify-between gap-2">
          <div>
            <strong className="font-semibold">
              {line.state === "pending" && (
                <span
                  aria-label={gt`Unplayed`}
                  role="img"
                  className="mr-2 inline-block size-2 rounded-full bg-success"
                />
              )}
              {digest ? gt`${{ count: line.sources?.length ?? 0 }} updates` : title}
            </strong>
            {!digest && agent && <span className="text-muted-foreground"> · {agent}</span>}
          </div>
          <time className="shrink-0 text-xs text-muted-foreground">
            {clock.format(line.arrived * 1000)}
          </time>
        </div>
        {digest ? (
          <Summary line={line} byLine={byLine} />
        ) : (
          <>
            {line.kind === "needs_action" && !openAsk ? (
              <p>
                <T>
                  Asked for your answer.{" "}
                  <span className="text-muted-foreground">You answered it.</span>
                </T>
              </p>
            ) : (
              sentence && <p>{sentence}</p>
            )}
            {full && (
              <div
                className={
                  expanded
                    ? "space-y-2 text-muted-foreground"
                    : "line-clamp-2 text-muted-foreground"
                }
              >
                {markdown.element(
                  markdown.parse(expanded ? full : line.detail || full.slice(0, 300)),
                )}
              </div>
            )}
          </>
        )}
        {(playing || line.state === "skipped") && (
          <small className={playing ? "text-success" : "text-muted-foreground"}>
            {playing ? gt`Playing now` : gt`Skipped`}
          </small>
        )}
        <div className="flex flex-wrap items-center gap-x-4 text-xs text-muted-foreground">
          <Destination item={item}>
            <span className="inline-block rounded-md border px-2 py-1 text-foreground">
              <T>Open chat ›</T>
            </span>
          </Destination>
          {full && !digest && (
            <button type="button" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
              {expanded ? gt`Show less` : gt`Read all`}
            </button>
          )}
          {earlier.length > 0 && (
            <button type="button" aria-expanded={history} onClick={() => setHistory(!history)}>
              {earlier.every((i) => i.today)
                ? gt`${{ count: earlier.length }} earlier today`
                : gt`${{ count: earlier.length }} earlier`}{" "}
              {history ? "▴" : "▾"}
            </button>
          )}
        </div>
        {history &&
          earlier.map((i) => (
            <SpokenCard
              key={i.line.id}
              item={i}
              byLine={byLine}
              room={room}
              disabled={disabled}
              play={play}
              openAsk={i.line.kind === "needs_action" && !i.line.speech_resolved_at}
            />
          ))}
      </div>
    </article>
  );
}
