/* oxlint-disable shadcn/no-unknown-classes -- These classes are defined in today.css. */
import { Link } from "@tanstack/react-router";
import { ArrowUpRightIcon, ChevronRightIcon } from "lucide-react";
import type { TodayEntry } from "@t3tools/contracts";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { useState } from "react";
import { isElectron } from "../../env";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { SidebarInset, useSidebarVisibility } from "../ui/sidebar";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import {
  chatHref,
  easternTime,
  elapsedTime,
  groupBySidebar,
  needsCount,
  needsYou,
  reviewCount,
  todayHeadingDate,
  workingTimeline,
} from "./todayLogic";
import { ReviewAnswer, type SaveReview } from "./ReviewAnswer";
import "./today.css";

const areas = [
  { id: "needs", label: "Needs you", empty: "No requests waiting for you." },
  { id: "working", label: "Working and scheduled", empty: "No work running or scheduled." },
  { id: "done", label: "Done today", empty: "No finished work recorded today." },
] as const;

type Props = {
  rows: readonly TodayEntry[];
  projects: readonly EnvironmentProject[];
  threads: readonly EnvironmentThreadShell[];
  unavailable: readonly string[];
  connected: ReadonlySet<string>;
  loading: boolean;
  now: number;
  saveReview?: SaveReview;
};
type RowProps = Pick<Props, "now" | "connected"> & { saveReview: SaveReview | undefined };

function RowLink({ row, connected }: { row: TodayEntry; connected: ReadonlySet<string> }) {
  const label =
    row.area === "done"
      ? "Open result"
      : row.area === "needs" && !row.chat
        ? "Open review card"
        : "Open chat";
  if (row.chat) {
    const { environmentId, threadId, messageId } = row.chat;
    const href = chatHref(row.chat, isElectron, connected.has(environmentId));
    if (href.startsWith("/")) {
      return (
        <Link
          className="today-open"
          to="/$environmentId/$threadId"
          params={{ environmentId, threadId }}
          search={messageId ? { message: messageId } : {}}
        >
          {label} <ArrowUpRightIcon />
        </Link>
      );
    }
    return (
      <a className="today-open" href={href}>
        {label} <ArrowUpRightIcon />
      </a>
    );
  }
  if (row.url)
    return (
      <a className="today-open" href={row.url} rel="noreferrer">
        {label} <ArrowUpRightIcon />
      </a>
    );
  if (row.status === "Scheduled")
    return (
      <Link className="today-open" to="/settings/scheduled-tasks">
        Open schedule <ArrowUpRightIcon />
      </Link>
    );
  return null;
}

function Row({
  row,
  now,
  connected,
  client,
  saveReview,
}: RowProps & {
  row: TodayEntry;
  client: string;
}) {
  // oxlint-disable-next-line t3code/no-rpc-permission-bypass -- This field is the bookkeeping client name.
  const { client: rowClient } = row;
  const detail =
    row.area === "done"
      ? `${rowClient?.trim() || client}: ${row.detail}. See ${row.destination.toLowerCase()}.`
      : row.detail;
  const last = row.lastAt ? easternTime(row.lastAt, now) : null;
  const next = row.nextAt ? easternTime(row.nextAt, now) : null;
  const timeline = row.area === "working";
  const decision = row.area === "needs";
  const footer = timeline
    ? [row.nextAction, row.destination].filter(Boolean).join(" · ")
    : row.area === "done"
      ? row.nextAction
      : "";
  return (
    <article className="today-row">
      {timeline || (decision && !row.review) ? (
        <p className="today-row-context">
          {timeline && next && row.status === "Scheduled" ? (
            <time dateTime={row.nextAt ?? undefined}>{next}</time>
          ) : null}
          <span>{client}</span>
        </p>
      ) : null}
      <div className="today-row-top">
        <h4>{row.title}</h4>
        {row.status && !(timeline && row.status === "Scheduled" && next) ? (
          <span className="today-status" data-state={row.status}>
            {row.status}
          </span>
        ) : null}
      </div>
      {detail ? <p className="today-detail">{detail}</p> : null}
      {row.review ? (
        <>
          {row.nextAction ? <p className="today-detail">{row.nextAction}</p> : null}
          <ReviewAnswer key={row.review.version} review={row.review} save={saveReview} />
        </>
      ) : null}
      {!decision && (row.machine || last || next) ? (
        <dl className="today-meta">
          {row.machine ? (
            <div>
              <dt>Where</dt>
              <dd>{row.machine}</dd>
            </div>
          ) : null}
          {last ? (
            <div>
              <dt>
                {row.status === "Running" ? "Started" : row.area === "done" ? "Finished" : "Last"}
              </dt>
              <dd>{last}</dd>
            </div>
          ) : null}
          {row.status === "Running" && last && row.lastAt ? (
            <div>
              <dt>Running for</dt>
              <dd>{elapsedTime(row.lastAt, now)}</dd>
            </div>
          ) : null}
          {next && !(timeline && row.status === "Scheduled") ? (
            <div>
              <dt>Next run</dt>
              <dd>{next}</dd>
            </div>
          ) : null}
        </dl>
      ) : null}
      {!decision || row.chat || row.url ? (
        <div className="today-row-foot">
          {footer ? <p>{footer}</p> : null}
          <RowLink row={row} connected={connected} />
        </div>
      ) : null}
    </article>
  );
}

function ReviewClient({
  review,
  initiallyOpen,
  ...rowProps
}: RowProps & {
  review: ReturnType<typeof needsYou>["reviews"][number];
  initiallyOpen: boolean;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  const [cards, setCards] = useState<"unopened" | "shown" | "hidden">("unopened");
  return (
    <details
      className="today-group"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        <ChevronRightIcon aria-hidden />
        <h3>{review.name}</h3>
        <span>{reviewCount(review.cards.length)} waiting</span>
      </summary>
      <div className="today-review-client">
        <button
          className="today-open"
          type="button"
          aria-expanded={cards === "shown"}
          onClick={() => setCards(cards === "shown" ? "hidden" : "shown")}
        >
          {cards === "shown" ? "Hide review cards" : "Show review cards"}
        </button>
        {cards !== "unopened" ? (
          <div hidden={cards === "hidden"}>
            {review.cards.map((row) => (
              <Row key={row.id} {...rowProps} row={row} client={review.name} />
            ))}
          </div>
        ) : null}
      </div>
    </details>
  );
}

export function TodayPage(props: Props) {
  const [areaId, setArea] = useState<(typeof areas)[number]["id"]>("needs");
  const visibleSidebar = useSidebarVisibility();
  const area = areas.find((item) => item.id === areaId)!;
  const current = props.rows.filter((row) => row.area === areaId);
  const groups = groupBySidebar(current, props.projects, props.threads, props.now);
  const needs = needsYou(
    areaId === "needs"
      ? groups
      : groupBySidebar(
          props.rows.filter((row) => row.area === "needs"),
          props.projects,
          props.threads,
          props.now,
        ),
  );
  const rowProps = { now: props.now, connected: props.connected, saveReview: props.saveReview };
  return (
    <SidebarInset
      {...workspaceAreaProps("home", 1, "Today")}
      role="main"
      className="h-dvh min-w-0 overflow-hidden"
    >
      {isElectron ? <WorkspacePageHeader electron /> : null}
      <div className="today-scroll">
        <div className={visibleSidebar ? "today-page" : "today-page today-menu-inset"}>
          <header className="today-heading">
            <h1>Today</h1>
            <p>
              {todayHeadingDate.format(props.now)} <span aria-hidden>·</span> Eastern time
            </p>
          </header>
          <nav aria-label="Today sections" className="today-tabs">
            {areas.map((item) => (
              <button
                key={item.id}
                type="button"
                aria-pressed={item.id === areaId}
                onClick={() => setArea(item.id)}
              >
                {item.label}{" "}
                {item.id === "needs" ? (
                  <span className="today-needs-count">
                    {props.loading ? "" : needsCount(needs)}
                  </span>
                ) : (
                  <span>{props.rows.filter((row) => row.area === item.id).length}</span>
                )}
              </button>
            ))}
          </nav>
          {props.loading ? (
            <p className="today-source" role="status">
              Checking today’s work…
            </p>
          ) : null}
          <section aria-label={area.label} className="today-groups">
            {groups.length === 0 && !props.loading ? (
              <p className="today-empty">
                {props.unavailable.length ? "No other items to show." : area.empty}
              </p>
            ) : null}
            {areaId === "needs" && needs.chats.length ? (
              <section className="today-timeline">
                <h2>Chats waiting for you</h2>
                <div className="today-group">
                  {needs.chats.map(({ row, clientName }) => (
                    <Row
                      key={`${row.chat?.environmentId}:${row.id}`}
                      {...rowProps}
                      row={row}
                      client={clientName}
                    />
                  ))}
                </div>
              </section>
            ) : null}
            {areaId === "needs" && needs.reviews.length ? (
              <section className="today-groups">
                <h2>Dragon Review</h2>
                {needs.reviews.map((review, index) => (
                  <ReviewClient
                    key={review.id}
                    {...rowProps}
                    review={review}
                    initiallyOpen={index < 3}
                  />
                ))}
              </section>
            ) : null}
            {areaId === "working" &&
              workingTimeline(groups, props.now).map(({ label, items }) => {
                const rows = items.map(({ row, clientName }) => (
                  <Row
                    key={`${row.machine}:${row.id}`}
                    {...rowProps}
                    row={row}
                    client={clientName}
                  />
                ));
                return label === "Other work" || label === "Later dates" ? (
                  <details className="today-group" key={label}>
                    <summary>
                      <ChevronRightIcon aria-hidden />
                      <h3>{label}</h3>
                    </summary>
                    {rows}
                  </details>
                ) : (
                  <section className="today-timeline" key={label}>
                    <h2>{label}</h2>
                    <div className="today-group">{rows}</div>
                  </section>
                );
              })}
            {areaId === "done" &&
              groups.map((group, index) => (
                <details key={group.id} className="today-group" open={index < 3}>
                  <summary>
                    <ChevronRightIcon />
                    <h3>{group.label}</h3>
                    <span>{group.rows.length}</span>
                  </summary>
                  <div>
                    {group.rows.map((row) => (
                      <Row
                        key={`${row.machine}:${row.id}`}
                        row={row}
                        {...rowProps}
                        client={group.clientName}
                      />
                    ))}
                  </div>
                </details>
              ))}
          </section>
          {props.unavailable.length > 0 ? (
            <div className="today-source today-source-note" role="status">
              {[...new Set(props.unavailable)].map((source) => (
                <p key={source}>Couldn't check {source} right now.</p>
              ))}
            </div>
          ) : null}
        </div>
      </div>
    </SidebarInset>
  );
}
