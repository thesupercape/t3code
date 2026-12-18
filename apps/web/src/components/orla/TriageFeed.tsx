/* oxlint-disable t3code/no-untranslated-copy -- Private English triage workspace for Christine */
import {
  AuthOrchestrationOperateScope,
  DEFAULT_SERVER_SETTINGS,
  ORLA_THREAD_ID,
} from "@t3tools/contracts";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useEnvironments, usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentsWithScope } from "../../state/session";
import { threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { useUiStateStore } from "../../uiStateStore";
import type { TodayPageProps } from "../today/TodayPage";
import { useTodayFeed } from "../today/useTodayFeed";
import { Button } from "../ui/button";
import { OrlaToggle } from "./OrlaDockControls";
import { OrlaTriageCard } from "./OrlaTriageCard";
import { liveTriageBoard, type Section } from "./liveTriage";
import { useTriageVisit } from "./triageChat";
import { setTriageRouterValue } from "./triageView";

export function TriageFeed({
  feed,
  section,
  top = false,
  searchBar,
}: {
  feed: TodayPageProps;
  section?: Section | undefined;
  top?: boolean;
  searchBar?: HTMLElement | null;
}) {
  const { projects, threads, progress, now } = feed;
  const primary = usePrimaryEnvironmentId();
  const visit = useTriageVisit();
  const { environments } = useEnvironments();
  const writable = useEnvironmentsWithScope(
    environments.filter((e) => e.connection.phase === "connected"),
    AuthOrchestrationOperateScope,
  );
  const createThread = useOrchestrationCommand(threadEnvironment.create, { reportFailure: false });
  const startTurn = useOrchestrationCommand(threadEnvironment.startTurn, { reportFailure: false });
  const visits = useUiStateStore((state) => state.threadLastVisitedAtById);
  const environmentId = primary ?? section?.environmentId ?? projects[0]?.environmentId;
  if (!environmentId) return <p role="status">Connecting to your workspace…</p>;
  const orla = threads.find((t) => t.id === ORLA_THREAD_ID && t.environmentId === environmentId);
  const project =
    projects.find((p) => p.id === orla?.projectId && p.environmentId === environmentId) ?? null;
  const environment = environments.find((e) => e.environmentId === environmentId);
  const rows = primary ? (progress?.entries ?? feed.rows) : [];
  const board = liveTriageBoard({
    primary: environmentId,
    projects,
    threads,
    rows: rows.filter(
      (row) =>
        !row.id.startsWith("remote-waiting:") ||
        !row.chat ||
        !feed.connected.has(row.chat.environmentId),
    ),
    snapshot: primary ? progress : undefined,
    now,
    visits,
    section,
  });
  const compact = !!section || top;
  // The open card's choices fill the composer. Don't offer the same choices as instant answers beside it.
  if (compact && visit) {
    for (const tier of board.tiers) {
      for (const box of tier.boxes) {
        box.points = box.points.filter(
          (point) => point.id !== visit.brief.itemId && point.id !== "thread:" + visit.threadKey,
        );
      }
    }
  }
  const stale =
    feed.unavailable.some((name) => name === "Connect" || name === "Dragon Review") ||
    (!!primary && !feed.connected.has(primary) && !feed.loading);
  const empty = board.tiers.every((t) => t.boxes.every((box) => !box.points.length));
  if (compact && visit && empty && !stale && !feed.loading)
    return <p className="text-sm text-muted-foreground">No other items here.</p>;
  return (
    <>
      {feed.loading && (
        <p className="text-xs text-muted-foreground" role="status">
          Checking Connect…
        </p>
      )}
      {stale && (
        <p role="status" className="mb-2 text-xs text-warning-foreground">
          Some items could not be refreshed yet. We will retry automatically.
        </p>
      )}
      {!(empty && (stale || feed.loading)) && (
        <OrlaTriageCard
          key={JSON.stringify([environmentId, section])}
          live
          searchBar={searchBar}
          viewId={section?.sectionId}
          compact={compact}
          {...(top ? { limit: 3 } : {})}
          board={board}
          host={{
            environmentId,
            project,
            visits,
            answers: primary ? progress?.triageAnswers : undefined,
            triageSightings: primary ? progress?.triageSightings : undefined,
            heldBack: primary ? progress?.heldBack : undefined,
            threads,
            writable,
            available: writable.has(environmentId),
            createThread,
            startTurn,
            activeModel: orla?.modelSelection ?? null,
            settings: environment?.serverConfig?.settings ?? DEFAULT_SERVER_SETTINGS,
            openReview: feed.openReview,
            changeTriage: feed.changeTriage,
            markTriageSeen: feed.markTriageSeen,
          }}
        />
      )}
    </>
  );
}

export function SectionTriageRail({ section, name }: { section: Section; name: string }) {
  const navigate = useNavigate();
  const router = useRouter();
  const visit = useTriageVisit();
  const feed = useTodayFeed();
  return (
    <section aria-label={"Section triage · " + name} className="min-w-0 text-foreground">
      <div className="sticky top-0 z-10 grid gap-1 border-b bg-background px-2 py-2">
        <div className="flex flex-wrap items-center justify-between gap-1">
          {!visit && (
            <Button
              size="sm"
              onClick={() => {
                setTriageRouterValue(router, "today:show", false);
                void navigate({ to: "/" });
              }}
            >
              ← Back to Triage
            </Button>
          )}
          <OrlaToggle />
        </div>
        <h2 className="px-1 text-sm font-semibold [overflow-wrap:anywhere]">{name}</h2>
      </div>
      <div className="p-2">
        <TriageFeed feed={feed} section={section} />
      </div>
    </section>
  );
}

export function OrlaTriageRail() {
  const feed = useTodayFeed();
  const navigate = useNavigate();
  const router = useRouter();
  return (
    <div className="max-h-[45%] min-h-24 shrink-0 overflow-y-auto border-b px-2 pb-2">
      <div className="sticky top-0 z-10 grid bg-background py-2">
        <Button
          size="sm"
          onClick={() => {
            setTriageRouterValue(router, "today:show", false);
            void navigate({ to: "/" });
          }}
        >
          Open Full Triage
        </Button>
      </div>
      <TriageFeed feed={feed} top />
    </div>
  );
}
