/* oxlint-disable shadcn/no-unknown-classes, t3code/no-untranslated-copy -- Private Today UI in English with styles in today.css. */
import { OrlaToggle } from "../orla/OrlaDockControls";
import { useTriageScroll, useTriageValue } from "../orla/triageView";
import { TriageFeed } from "../orla/TriageFeed";
import { Button } from "../ui/button";
import { Link } from "@tanstack/react-router";
import { ArrowUpRightIcon, ChevronRightIcon } from "lucide-react";
import type {
  TriageChange,
  TriageChangeOutcome,
  TodayDragon,
  TodayEntry,
  TodayPreferencesChange,
  TodaySnapshot,
} from "@t3tools/contracts";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { useEffect, useRef, useState } from "react";
import { isElectron } from "../../env";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { SidebarInset, useSidebarVisibility } from "../ui/sidebar";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import {
  chatHref,
  centralTime,
  elapsedTime,
  formatFreshnessNote,
  groupBySidebar,
  needsCount,
  needsYou,
  orderReviewClients,
  reviewCount,
  todayHeadingDate,
  todayDay,
  workingTimeline,
} from "./todayLogic";
import {
  advanceTodayRewards,
  initialTodayRewardState,
  reviewProgressByClient,
  watchedRunKey,
} from "./rewardPolicy";
import { recentTodayResponses } from "./todayRewardActions";
import { ReviewAnswer } from "./ReviewAnswer";
import { TodayRewardBurst } from "./TodayRewardBurst";
import { TodayDragonCollection } from "./TodayDragonCollection";
import { TodayHatch } from "./TodayHatch";
import { MyClients } from "./MyClients";
import { myClients } from "./todayPinnedClients";
import { todayDragons } from "./todayDragons";
import { focusTodayWithArrows, useTodayGamepad } from "./useTodayGamepad";
import "./today.css";

const triageHeading = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  weekday: "long",
  month: "long",
  day: "numeric",
});
const areas = [
  { id: "needs", label: "Needs you", empty: "No open chat prompts or review items here." },
  { id: "working", label: "Working and scheduled", empty: "A quiet schedule for now." },
  { id: "done", label: "Done today", empty: "Finished work will show up here." },
] as const;

export type TodayPageProps = {
  changeTriage?: (change: TriageChange) => Promise<TriageChangeOutcome | string | null>;
  reloadTriage?: () => Promise<boolean>;
  markTriageSeen?: (itemIds: readonly string[]) => Promise<boolean>;
  rows: readonly TodayEntry[];
  projects: readonly EnvironmentProject[];
  threads: readonly EnvironmentThreadShell[];
  unavailable: readonly string[];
  connected: ReadonlySet<string>;
  loading: boolean;
  refreshing?: boolean;
  updatedAt?: number | null;
  liveReady?: boolean;
  now: number;
  progress?: TodaySnapshot | undefined;
  openReview?: () => Promise<boolean>;
  onPreferencesChange?: (change: TodayPreferencesChange) => Promise<boolean>;
  onClaimHatch?: (dragon: TodayDragon) => Promise<boolean>;
};
type RowProps = Pick<TodayPageProps, "now" | "connected"> & {
  openReview: TodayPageProps["openReview"];
  watched: ReadonlySet<string>;
  onWatch: (key: string) => void;
};

let rewardHistory = initialTodayRewardState;
const openedReviewAt = new Map<string, string>();
let watchDay = "";
let watchedRuns: ReadonlySet<string> = new Set();

function Progress({ label, value, total }: { label: string; value: number; total: number }) {
  return (
    <>
      <span className="today-progress-label">{label}</span>
      <progress
        className="today-progress"
        value={Math.min(value, total)}
        max={Math.max(total, 1)}
        aria-label={label}
      />
    </>
  );
}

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
      <a className="today-open" href={href} target="_blank" rel="noopener noreferrer">
        {label} <ArrowUpRightIcon />
      </a>
    );
  }
  if (row.url)
    return (
      <a className="today-open" href={row.url} target="_blank" rel="noopener noreferrer">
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
  openReview,
  watched,
  onWatch,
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
  const last = row.lastAt ? centralTime(row.lastAt, now) : null;
  const next = row.nextAt ? centralTime(row.nextAt, now) : null;
  const timeline = row.area === "working";
  const decision = row.area === "needs";
  const run =
    timeline && row.watchable && row.chat ? watchedRunKey(row.chat.environmentId, row.id) : null;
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
        <ReviewAnswer
          review={row.review}
          due={row.nextAction}
          open={openReview}
          onOpen={(at) => {
            if (row.review) openedReviewAt.set(row.review.id, at);
          }}
        />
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
          <div className="today-row-actions">
            {run ? (
              <button
                type="button"
                className="today-watch"
                aria-pressed={watched.has(run)}
                onClick={() => onWatch(run)}
              >
                {watched.has(run) ? "Watching" : "Watch run"}
              </button>
            ) : null}
            <RowLink row={row} connected={connected} />
          </div>
        </div>
      ) : null}
    </article>
  );
}

function ReviewClient({
  review,
  initiallyOpen,
  progress,
  tone,
  ...rowProps
}: RowProps & {
  review: ReturnType<typeof needsYou>["reviews"][number];
  initiallyOpen: boolean;
  progress: { start: number; answered: number } | undefined;
  tone: number;
}) {
  const [open, setOpen] = useTriageValue("today:open:" + review.id, initiallyOpen);
  const [cards, setCards] = useTriageValue<"unopened" | "shown" | "hidden">(
    "today:cards:" + review.id,
    "unopened",
  );
  return (
    <details
      className="today-group today-review-group"
      data-tone={tone}
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        <ChevronRightIcon aria-hidden />
        <h3>{review.name}</h3>
        <span>{reviewCount(review.cards.length)} waiting</span>
        {progress ? (
          <div className="today-client-progress">
            <Progress
              label={`${progress.answered} of ${progress.start} answered today`}
              value={progress.answered}
              total={progress.start}
            />
          </div>
        ) : null}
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

function focusClientReview(element: HTMLHeadingElement | null) {
  element?.focus();
}

export function TodayPage(props: TodayPageProps) {
  const [searchBar, setSearchBar] = useState<HTMLDivElement | null>(null);
  const [reloadStatus, setReloadStatus] = useState("");
  async function reloadTriage() {
    setShowToday(false);
    if (!props.reloadTriage) return;
    setReloadStatus("Refreshing…");
    const loaded = await props.reloadTriage().catch(() => false);
    setReloadStatus(
      loaded
        ? "List refreshed. Use Check this to verify a card."
        : "Couldn’t refresh the list. Try again when connected.",
    );
  }
  const [showToday, setShowToday] = useTriageValue("today:show", false);
  const scroll = useTriageScroll(showToday ? "today:schedule" : undefined);
  const [areaId, setArea] = useTriageValue<(typeof areas)[number]["id"]>("today:area", "needs");
  const visibleSidebar = useSidebarVisibility();
  const [clientReviewKey, setClientReview] = useTriageValue<string | null>("today:review", null);
  const reviewTrigger = useRef<HTMLElement | null>(null);
  const gamepadRoot = useRef<HTMLDivElement>(null);
  useTodayGamepad(gamepadRoot);
  const clientReview = clientReviewKey
    ? myClients(
        props.progress?.clients ?? [],
        props.progress?.preferences,
        props.rows,
        props.now,
      ).pins.find((pin) => pin.key === clientReviewKey)
    : undefined;
  const { onPreferencesChange } = props;
  const collection = props.progress?.collection;
  const selectedDragon = collection?.selected ?? props.progress?.preferences?.dragon ?? "egg";
  const dragon = todayDragons[selectedDragon];
  const day = todayDay(props.now);
  const [watched, setWatched] = useState(() =>
    watchDay === day ? watchedRuns : new Set<string>(),
  );
  const [reward, setReward] = useState<ReturnType<typeof advanceTodayRewards>["reward"]>(null);
  const triageNeedsCount = (props.progress?.entries ?? []).filter(
    (entry) =>
      Boolean(entry.triage) &&
      entry.area === "needs" &&
      !entry.triage?.outcome &&
      !entry.triage?.assignedElsewhere &&
      !entry.triage?.blockedBy,
  ).length;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Observe live snapshots and show newly confirmed completions.
  useEffect(() => {
    if (props.loading || props.liveReady === false) return;
    for (const [id, at] of openedReviewAt) {
      if (todayDay(Date.parse(at)) !== day) openedReviewAt.delete(id);
    }
    const result = advanceTodayRewards(
      rewardHistory,
      {
        day,
        rows: props.rows,
        unavailable: props.unavailable,
        connectedEnvironmentIds: props.connected,
        needsComplete: props.connected.size > 0,
        triageNeedsCount,
        ...(props.progress?.reviewProgress
          ? { reviewProgress: props.progress.reviewProgress }
          : {}),
        ...(props.progress?.reviewCompletions
          ? { reviewCompletions: props.progress.reviewCompletions }
          : {}),
        ...(props.progress?.dayProgress ? { dayProgress: props.progress.dayProgress } : {}),
      },
      {
        watchedRunIds: watchDay === day ? watchedRuns : new Set(),
        openedReviewAt,
        resolvedRequestIds: recentTodayResponses(),
      },
    );
    rewardHistory = result.state;
    // oxlint-disable-next-line react/set-state-in-effect -- A confirmed live transition starts the transient reward.
    if (result.reward) setReward(result.reward);
  }, [
    day,
    props.rows,
    props.unavailable,
    props.connected,
    props.loading,
    props.liveReady,
    props.progress,
    triageNeedsCount,
  ]);
  const progressByClient = reviewProgressByClient(props.progress?.reviewProgress);
  const pinnedClientKeys = new Set((props.progress?.preferences?.pins ?? []).map((pin) => pin.key));
  const dayProgress = props.progress?.dayProgress;
  const activeWatches = watchDay === day ? watched : new Set<string>();
  const area = areas.find((item) => item.id === areaId)!;
  const current = props.rows.filter((row) => row.area === areaId);
  const groups = groupBySidebar(current, props.projects, props.threads, props.now);
  const rawNeeds = needsYou(
    areaId === "needs"
      ? groups
      : groupBySidebar(
          props.rows.filter((row) => row.area === "needs"),
          props.projects,
          props.threads,
          props.now,
        ),
  );
  const needs = {
    ...rawNeeds,
    reviews: orderReviewClients(rawNeeds.reviews, pinnedClientKeys),
  };
  const freshness = showToday
    ? formatFreshnessNote(props.updatedAt, Boolean(props.refreshing), props.now)
    : props.unavailable.includes("Connect") || !props.liveReady
      ? "Connect unavailable"
      : props.progress?.connectAt
        ? "Connect · " + formatFreshnessNote(props.progress.connectAt, false, props.now)
        : "Checking Connect…";
  const rowProps: RowProps = {
    now: props.now,
    connected: props.connected,
    openReview: props.openReview,
    watched: activeWatches,
    onWatch: (key) => {
      const next = new Set(activeWatches);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      watchDay = day;
      watchedRuns = next;
      setWatched(next);
    },
  };
  return (
    <SidebarInset
      {...workspaceAreaProps("home", 1, "Today")}
      role="main"
      className="h-dvh min-w-0 overflow-hidden"
    >
      {isElectron ? <WorkspacePageHeader electron /> : null}
      <div className="today-scroll" ref={gamepadRoot} onKeyDown={focusTodayWithArrows}>
        <div ref={scroll} className={visibleSidebar ? "today-page" : "today-page today-menu-inset"}>
          <header className={showToday ? "today-heading" : "today-heading triage-heading"}>
            <div className="today-heading-copy">
              <div className="flex flex-wrap items-center gap-3">
                <h1>{showToday ? "Today" : "Triage"}</h1>
                <OrlaToggle />
              </div>
              <p className="today-heading-meta">
                {(showToday ? todayHeadingDate : triageHeading).format(props.now)}{" "}
                <span aria-hidden>·</span> Central time
                {freshness ? (
                  <>
                    {" "}
                    <span aria-hidden>·</span>{" "}
                    <span
                      className="today-freshness"
                      data-refreshing={props.refreshing ? "true" : undefined}
                      role="status"
                    >
                      {freshness}
                    </span>
                  </>
                ) : null}
              </p>
              {showToday && dayProgress ? (
                <div className="today-day-progress">
                  <Progress
                    label={`Scheduled jobs: ${dayProgress.done} of ${dayProgress.total} ran today`}
                    value={dayProgress.done}
                    total={dayProgress.total}
                  />
                </div>
              ) : null}
            </div>
            <img className="today-header-dragon" src={dragon.portrait} alt="" />
          </header>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant={showToday ? "outline" : "default"}
              aria-pressed={!showToday}
              disabled={reloadStatus === "Refreshing…"}
              onClick={() => void reloadTriage()}
            >
              {showToday ? "Live triage" : "Refresh list"}
            </Button>
            <Button
              size="sm"
              variant={showToday ? "default" : "outline"}
              aria-pressed={showToday}
              onClick={() => setShowToday(true)}
            >
              <span className="max-sm:hidden">My clients &amp; schedule</span>
              <span className="sm:hidden">Schedule</span>
            </Button>
            {!showToday && (
              <span className="text-xs text-muted-foreground" role="status">
                {reloadStatus}
              </span>
            )}
          </div>
          {!showToday && <div ref={setSearchBar} className="triage-search" />}
          {!showToday ? (
            <TriageFeed feed={props} searchBar={searchBar} />
          ) : (
            <>
              <MyClients
                snapshot={props.progress}
                rows={props.rows}
                now={props.now}
                connected={props.connected}
                dragon={selectedDragon}
                onChange={onPreferencesChange}
                onReview={(key) => {
                  reviewTrigger.current =
                    document.activeElement instanceof HTMLElement ? document.activeElement : null;
                  setClientReview(key);
                }}
              />
              {clientReview ? (
                <section
                  className="today-groups today-pin-review"
                  aria-labelledby="today-pin-review-heading"
                >
                  <div className="today-pins-heading">
                    <h2
                      id="today-pin-review-heading"
                      tabIndex={-1}
                      key={clientReview.key}
                      ref={focusClientReview}
                    >
                      Dragon Review <span>· {clientReview.name}</span>
                    </h2>
                    <button
                      type="button"
                      className="today-open"
                      onClick={() => {
                        setClientReview(null);
                        reviewTrigger.current?.focus();
                      }}
                    >
                      Back to My clients
                    </button>
                  </div>
                  {clientReview.questions.length ? (
                    <div className="today-group">
                      {clientReview.questions.map((row) => (
                        <Row key={row.id} {...rowProps} row={row} client={clientReview.name} />
                      ))}
                    </div>
                  ) : (
                    <p className="today-empty">
                      {props.unavailable.includes("Dragon Review")
                        ? "Dragon Review is unavailable right now."
                        : "No open review questions."}
                    </p>
                  )}
                </section>
              ) : null}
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
                  areaId === "needs" && triageNeedsCount > 0 ? (
                    <div className="today-empty">
                      <p>
                        {triageNeedsCount} triage{" "}
                        {triageNeedsCount === 1 ? "item still needs" : "items still need"} your
                        answer.
                      </p>
                      <Button size="sm" variant="default" onClick={() => setShowToday(false)}>
                        Back to Live triage
                      </Button>
                    </div>
                  ) : (
                    <p className="today-empty">
                      {props.unavailable.length ? "No other items to show." : area.empty}
                    </p>
                  )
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
                        progress={progressByClient.get(review.id)}
                        tone={index % 3}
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
                    <details
                      key={group.id}
                      className="today-group"
                      data-tone={index % 3}
                      open={index < 3}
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
                            {...rowProps}
                            client={group.clientName}
                          />
                        ))}
                      </div>
                    </details>
                  ))}
              </section>
            </>
          )}
          {collection || props.progress?.preferences ? (
            <div className="today-dragons-footer">
              <TodayDragonCollection
                collection={collection}
                selected={selectedDragon}
                onSelect={
                  onPreferencesChange
                    ? (id) => onPreferencesChange({ action: "dragon", dragon: id })
                    : undefined
                }
              />
            </div>
          ) : null}
          {props.unavailable.length > 0 ? (
            <div className="today-source today-source-note" role="status">
              {[...new Set(props.unavailable)].map((source) => (
                <p key={source}>Couldn't check {source} right now.</p>
              ))}
            </div>
          ) : null}
        </div>
        <TodayHatch
          collection={collection}
          live={!props.loading && Boolean(props.onClaimHatch)}
          onClaim={props.onClaimHatch}
        />
      </div>
      {reward ? <TodayRewardBurst key={reward.id} reward={reward} dragon={dragon.badge} /> : null}
    </SidebarInset>
  );
}
