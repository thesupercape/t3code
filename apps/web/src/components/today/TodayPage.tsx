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
import { chatHref, easternTime, elapsedTime, groupBySidebar, todayHeadingDate } from "./todayLogic";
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
}: Pick<Props, "now" | "connected"> & {
  row: TodayEntry;
  client: string;
  saveReview: SaveReview | undefined;
}) {
  // oxlint-disable-next-line t3code/no-rpc-permission-bypass -- This field is the bookkeeping client name.
  const { client: rowClient } = row;
  const detail =
    row.area === "done"
      ? `${rowClient ?? client}: ${row.detail}. See ${row.destination.toLowerCase()}.`
      : row.detail;
  return (
    <article className="today-row">
      <div className="today-row-top">
        <h4>{row.title}</h4>
        {row.status ? (
          <span className="today-status" data-state={row.status}>
            {row.status}
          </span>
        ) : null}
      </div>
      {detail ? <p className="today-detail">{detail}</p> : null}
      {row.review ? (
        <ReviewAnswer key={row.review.version} review={row.review} save={saveReview} />
      ) : null}
      <dl className="today-meta">
        {row.machine ? (
          <div>
            <dt>Where</dt>
            <dd>{row.machine}</dd>
          </div>
        ) : null}
        <div>
          <dt>
            {row.status === "Running" ? "Started" : row.area === "done" ? "Finished" : "Last"}
          </dt>
          <dd>{row.lastAt ? easternTime(row.lastAt, now) : "Time unavailable"}</dd>
        </div>
        {row.status === "Running" && row.lastAt ? (
          <div>
            <dt>Running for</dt>
            <dd>{elapsedTime(row.lastAt, now)}</dd>
          </div>
        ) : null}
        <div>
          <dt>Next run</dt>
          <dd>{row.nextAt ? easternTime(row.nextAt, now) : "No time listed"}</dd>
        </div>
      </dl>
      <div className="today-row-foot">
        <p>
          {row.nextAction}
          {row.area === "done" ? "" : ` \u00B7 ${row.destination}`}
        </p>
        <RowLink row={row} connected={connected} />
      </div>
    </article>
  );
}

export function TodayPage(props: Props) {
  const [areaId, setArea] = useState<(typeof areas)[number]["id"]>("needs");
  const visibleSidebar = useSidebarVisibility();
  const area = areas.find((item) => item.id === areaId)!;
  const current = props.rows.filter((row) => row.area === areaId);
  const groups = groupBySidebar(current, props.projects, props.threads, props.now);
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
                {item.label} <span>{props.rows.filter((row) => row.area === item.id).length}</span>
              </button>
            ))}
          </nav>
          {props.unavailable.length > 0 ? (
            <div className="today-source" role="status">
              {props.unavailable.map((source) => (
                <p key={source}>Couldn't check {source} right now.</p>
              ))}
            </div>
          ) : null}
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
            {groups.map((group, index) => (
              <details
                key={group.id}
                className="today-group"
                open={index < 3 || group.rows.some((row) => row.status === "Stuck")}
              >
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
                      now={props.now}
                      connected={props.connected}
                      client={group.clientName}
                      saveReview={props.saveReview}
                    />
                  ))}
                </div>
              </details>
            ))}
          </section>
        </div>
      </div>
    </SidebarInset>
  );
}
