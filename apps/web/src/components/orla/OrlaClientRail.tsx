/* oxlint-disable t3code/no-untranslated-copy -- Orla's internal English client rail for Christine */
import { type EnvironmentId, type ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowLeftIcon,
  BotIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  MessageSquarePlusIcon,
  PanelRightCloseIcon,
  SearchIcon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import { memo, useEffect, useState, useSyncExternalStore } from "react";
import { OrlaTriageRail } from "./TriageFeed";
import { seeInConnectUrl } from "../../connectLinks";
import { cn } from "../../lib/utils";
import { useProjects, useVisibleThreadShells } from "../../state/entities";
import { buildThreadRouteParams } from "../../threadRoutes";
import { openConnect, ReviewOpenItemsConnectLink } from "../ConnectButtons";
import { Button } from "../ui/button";
import {
  buildAskOrlaPrompt,
  buildOrlaClientRailItems,
  filterOrlaClientRailItems,
  formatOrlaRailTimestamp,
  type OrlaClientRailItem,
  type OrlaRailProjectInput,
  type OrlaRailThreadInput,
  type OrlaRailThreadStatus,
} from "./orlaClientRail.logic";

const DESKTOP_RAIL_MEDIA_QUERY = "(min-width: 1024px)";
const INITIAL_VISIBLE_THREADS = 12;

function subscribeDesktopViewport(onStoreChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {};
  }
  const media = window.matchMedia(DESKTOP_RAIL_MEDIA_QUERY);
  media.addEventListener("change", onStoreChange);
  return () => media.removeEventListener("change", onStoreChange);
}

function getDesktopViewportSnapshot(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return true;
  }
  return window.matchMedia(DESKTOP_RAIL_MEDIA_QUERY).matches;
}

function statusPillClasses(status: OrlaRailThreadStatus): {
  readonly badge: string;
  readonly dot: string;
  readonly pulse: boolean;
} {
  switch (status.kind) {
    case "needs_you":
      return {
        badge: "bg-warning/15 text-warning-foreground",
        dot: "bg-warning",
        pulse: false,
      };
    case "running":
      return {
        badge: "bg-info/15 text-info-foreground",
        dot: "bg-info",
        pulse: true,
      };
    case "error":
      return {
        badge: "bg-destructive/15 text-destructive-foreground",
        dot: "bg-destructive",
        pulse: false,
      };
    case "open":
      return {
        badge: "bg-orla/15 text-orla-ink dark:bg-orla/20 dark:text-orla-glow",
        dot: "bg-orla-ink dark:bg-orla",
        pulse: false,
      };
    case "settled":
      return {
        badge: "bg-muted text-muted-foreground",
        dot: "bg-muted-foreground/60",
        pulse: false,
      };
  }
}

function summarizeClientCounts(item: OrlaClientRailItem): string {
  const parts: string[] = [];
  if (item.needsYouCount > 0) parts.push(`${item.needsYouCount} needs you`);
  if (item.runningCount > 0) parts.push(`${item.runningCount} running`);
  if (item.openCount > 0) {
    parts.push(`${item.openCount} open`);
  }
  if (item.connectReviewCount > 0) {
    parts.push(
      `${item.connectReviewCount} Connect review${item.connectReviewCount === 1 ? "" : "s"}`,
    );
  }
  if (item.settledCount > 0) {
    parts.push(`${item.settledCount} settled`);
  }
  if (parts.length === 0) return "No chats yet";
  return parts.join(" · ");
}

export interface OrlaClientRailProps {
  readonly hasViewBar?: boolean;
  readonly environmentId: EnvironmentId;
  readonly rightPanelOpen?: boolean;
  readonly onAskOrla: (promptStarter: string) => void;
  /** Optional seam for tests or embedded hosts to intercept thread jumps. */
  readonly onOpenThread?: ((ref: ScopedThreadRef) => void) | undefined;
  /** Optional non-blocking Connect open review counts keyed by client code or name. */
  readonly connectReviewCounts?: Readonly<Record<string, number>> | undefined;
  /** Test seam to supply projects directly without mounting the global store. */
  readonly projectsOverride?: readonly OrlaRailProjectInput[] | undefined;
  /** Test seam to supply thread shells directly without mounting the global store. */
  readonly threadsOverride?: readonly OrlaRailThreadInput[] | undefined;
  /** Test seam for deterministic relative/CT timestamps. */
  readonly nowMs?: number | undefined;
}

export const OrlaClientRail = memo(function OrlaClientRail({
  environmentId,
  rightPanelOpen = false,
  hasViewBar = false,
  onAskOrla,
  onOpenThread,
  connectReviewCounts,
  projectsOverride,
  threadsOverride,
  nowMs,
}: OrlaClientRailProps) {
  const storeProjects = useProjects();
  const storeThreads = useVisibleThreadShells(threadsOverride === undefined);
  const projects = projectsOverride ?? storeProjects;
  const threads = threadsOverride ?? storeThreads;

  const isDesktop = useSyncExternalStore(
    subscribeDesktopViewport,
    getDesktopViewportSnapshot,
    () => true,
  );

  const [desktopCollapsed, setDesktopCollapsed] = useState(false);
  const [overlayOpen, setOverlayOpen] = useState(false);
  const [filterQuery, setFilterQuery] = useState("");
  const [selectedClientKey, setSelectedClientKey] = useState<string | null>(null);
  const [expandedThreadsForKey, setExpandedThreadsForKey] = useState<string | null>(null);
  const [clockNowMs, setClockNowMs] = useState(() => nowMs ?? Date.now());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- refreshes relative chat timestamps once per minute while mounted
  useEffect(() => {
    if (nowMs !== undefined) return;
    const timer = window.setInterval(() => setClockNowMs(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, [nowMs]);

  const items = buildOrlaClientRailItems({
    projects,
    threads,
    environmentId,
    connectReviewCounts,
  });

  const filteredItems = filterOrlaClientRailItems(items, filterQuery);

  const selectedClient =
    selectedClientKey === null
      ? null
      : (items.find((entry) => entry.key === selectedClientKey) ?? null);

  const totalOpenClients = items.filter(
    (entry) => entry.openCount > 0 || entry.connectReviewCount > 0,
  ).length;
  const totalOpenChats = items.reduce((sum, entry) => sum + entry.openCount, 0);
  const totalActiveRunning = items.reduce(
    (sum, entry) => sum + entry.runningCount + entry.needsYouCount,
    0,
  );

  const dockedMode = isDesktop && !rightPanelOpen && !desktopCollapsed;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers a window keydown listener to close the open client drawer or mobile sheet on Escape
  useEffect(() => {
    if (selectedClientKey === null && !overlayOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (selectedClientKey !== null) {
        setSelectedClientKey(null);
      } else if (overlayOpen) {
        setOverlayOpen(false);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [selectedClientKey, overlayOpen]);

  const handleSelectClient = (clientKey: string) => {
    setSelectedClientKey((current) => (current === clientKey ? null : clientKey));
    setExpandedThreadsForKey(null);
  };

  const handleAskOrlaForClient = (item: OrlaClientRailItem) => {
    const starter = buildAskOrlaPrompt(item);
    onAskOrla(starter);
    if (!dockedMode) {
      setOverlayOpen(false);
      setSelectedClientKey(null);
    }
  };

  const handleJumpToThread = (ref: ScopedThreadRef) => {
    if (!dockedMode) {
      setOverlayOpen(false);
      setSelectedClientKey(null);
    }
    onOpenThread?.(ref);
  };

  const effectiveNowMs = nowMs ?? clockNowMs;

  if (dockedMode) {
    return (
      <>
        {selectedClient ? (
          <OrlaClientDetailDrawer
            item={selectedClient}
            nowMs={effectiveNowMs}
            showAllThreads={expandedThreadsForKey === selectedClient.key}
            onShowAllThreads={() => setExpandedThreadsForKey(selectedClient.key)}
            onClose={() => setSelectedClientKey(null)}
            onAskOrla={() => handleAskOrlaForClient(selectedClient)}
            onOpenThread={onOpenThread ? handleJumpToThread : undefined}
            className="absolute top-3 right-[calc(16rem+0.75rem)] z-30 flex max-h-[calc(100%-1.5rem)] w-80 max-w-[calc(100%-17.5rem)] flex-col overflow-hidden rounded-xl border border-orla/35 bg-card/98 shadow-2xl backdrop-blur-md sm:w-96"
          />
        ) : null}

        <aside
          aria-label="Orla client rail"
          data-orla-client-rail="docked"
          className="flex h-full w-64 shrink-0 flex-col border-l border-orla/20 bg-background/95"
        >
          <OrlaRailListBody
            items={filteredItems}
            totalCount={items.length}
            totalOpenClients={totalOpenClients}
            filterQuery={filterQuery}
            onFilterQueryChange={setFilterQuery}
            selectedClientKey={selectedClient?.key ?? null}
            onSelectClient={handleSelectClient}
            onCollapse={() => {
              setSelectedClientKey(null);
              setDesktopCollapsed(true);
            }}
          />
        </aside>
      </>
    );
  }

  return (
    <>
      <div
        className={cn(
          "pointer-events-none absolute right-3 z-20 flex items-center",
          hasViewBar ? "-top-8" : "top-2.5",
        )}
      >
        <button
          type="button"
          data-orla-client-rail-toggle="true"
          aria-label="Open Orla clients rail"
          aria-expanded={overlayOpen}
          onClick={() => {
            if (isDesktop && !rightPanelOpen && desktopCollapsed) {
              setDesktopCollapsed(false);
              return;
            }
            setOverlayOpen(true);
          }}
          className="pointer-events-auto inline-flex items-center gap-1.5 rounded-full border border-orla/35 bg-card/95 px-2.5 py-1 text-xs font-medium text-orla-ink shadow-sm backdrop-blur-sm transition-colors hover:border-orla/55 hover:bg-orla/15 focus-visible:ring-2 focus-visible:ring-orla/60 focus-visible:outline-none focus-visible:ring-inset dark:border-orla/40 dark:bg-card/90 dark:text-orla-glow dark:hover:bg-orla/20"
        >
          {totalActiveRunning > 0 ? (
            <span className="size-1.5 rounded-full bg-orla motion-safe:animate-pulse" aria-hidden />
          ) : (
            <UsersIcon className="size-3.5 shrink-0" aria-hidden />
          )}
          <span>Triage &amp; clients</span>
          {totalOpenChats > 0 ? (
            <span className="rounded-full bg-orla/20 px-1.5 py-0.25 text-2xs font-semibold tabular-nums text-orla-ink dark:bg-orla/30 dark:text-orla-glow">
              {totalOpenChats}
            </span>
          ) : null}
        </button>
      </div>

      {overlayOpen ? (
        <div
          data-orla-client-rail="overlay"
          className="absolute inset-0 z-40 flex justify-end bg-black/45 backdrop-blur-xs"
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              setOverlayOpen(false);
              setSelectedClientKey(null);
            }
          }}
        >
          <aside
            aria-label="Orla client rail"
            className="flex h-full w-[min(22rem,calc(100%-0.75rem))] max-w-full flex-col border-l border-orla/30 bg-background shadow-2xl"
          >
            {selectedClient ? (
              <OrlaClientDetailDrawer
                item={selectedClient}
                nowMs={effectiveNowMs}
                showAllThreads={expandedThreadsForKey === selectedClient.key}
                onShowAllThreads={() => setExpandedThreadsForKey(selectedClient.key)}
                onBack={() => setSelectedClientKey(null)}
                onClose={() => {
                  setSelectedClientKey(null);
                  setOverlayOpen(false);
                }}
                onAskOrla={() => handleAskOrlaForClient(selectedClient)}
                onOpenThread={onOpenThread ? handleJumpToThread : undefined}
                onAfterNavigate={() => {
                  setOverlayOpen(false);
                  setSelectedClientKey(null);
                }}
                className="flex h-full flex-col overflow-hidden"
              />
            ) : (
              <OrlaRailListBody
                items={filteredItems}
                totalCount={items.length}
                totalOpenClients={totalOpenClients}
                filterQuery={filterQuery}
                onFilterQueryChange={setFilterQuery}
                selectedClientKey={null}
                onSelectClient={handleSelectClient}
                onCollapse={() => setOverlayOpen(false)}
                isOverlay
              />
            )}
          </aside>
        </div>
      ) : null}
    </>
  );
});

function OrlaRailListBody({
  items,
  totalCount,
  totalOpenClients,
  filterQuery,
  onFilterQueryChange,
  selectedClientKey,
  onSelectClient,
  onCollapse,
  isOverlay = false,
}: {
  readonly items: readonly OrlaClientRailItem[];
  readonly totalCount: number;
  readonly totalOpenClients: number;
  readonly filterQuery: string;
  readonly onFilterQueryChange: (value: string) => void;
  readonly selectedClientKey: string | null;
  readonly onSelectClient: (clientKey: string) => void;
  readonly onCollapse: () => void;
  readonly isOverlay?: boolean;
}) {
  return (
    <>
      <OrlaTriageRail />
      <div className="flex flex-col gap-2 border-b border-orla/15 bg-orla/[0.05] px-3 py-2.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <BotIcon className="size-4 shrink-0 text-orla-ink dark:text-orla-glow" aria-hidden />
            <span className="truncate text-xs font-semibold tracking-wide text-foreground uppercase">
              Clients &amp; Topics
            </span>
            {totalOpenClients > 0 ? (
              <span className="shrink-0 rounded-full bg-orla/20 px-1.5 py-0.25 text-2xs font-semibold tabular-nums text-orla-ink dark:bg-orla/25 dark:text-orla-glow">
                {totalOpenClients}
              </span>
            ) : null}
          </div>
          <Button
            type="button"
            variant="ghost-muted"
            size="icon-xs"
            aria-label={isOverlay ? "Close clients drawer" : "Collapse client rail"}
            onClick={onCollapse}
          >
            {isOverlay ? (
              <XIcon className="size-3.5" aria-hidden />
            ) : (
              <PanelRightCloseIcon className="size-3.5" aria-hidden />
            )}
          </Button>
        </div>

        <ReviewOpenItemsConnectLink variant="rail" />

        <div className="relative">
          <SearchIcon
            className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
            aria-hidden
          />
          <input
            type="text"
            value={filterQuery}
            onChange={(event) => onFilterQueryChange(event.target.value)}
            placeholder="Filter clients or topics…"
            aria-label="Filter clients or topics"
            className="h-7 w-full rounded-md border border-border/70 bg-background/90 pr-7 pl-7 text-xs text-foreground placeholder:text-muted-foreground focus:border-orla/60 focus:ring-1 focus:ring-orla/50 focus:outline-none focus:ring-inset"
          />
          {filterQuery.length > 0 ? (
            <button
              type="button"
              aria-label="Clear filter"
              onClick={() => onFilterQueryChange("")}
              className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-0.5 text-muted-foreground hover:text-foreground"
            >
              <XIcon className="size-3" aria-hidden />
            </button>
          ) : null}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 py-2">
        {items.length > 0 ? (
          <ul className="flex flex-col gap-1" role="list">
            {items.map((item) => {
              const isSelected = selectedClientKey === item.key;
              const hasActiveAttention = item.needsYouCount > 0 || item.runningCount > 0;
              return (
                <li key={item.key}>
                  <button
                    type="button"
                    data-orla-client-row={item.sectionId}
                    aria-pressed={isSelected}
                    onClick={() => onSelectClient(item.key)}
                    className={cn(
                      "group flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors focus-visible:ring-2 focus-visible:ring-orla/60 focus-visible:outline-none focus-visible:ring-inset",
                      isSelected
                        ? "border-orla/50 bg-orla/15 text-foreground shadow-2xs"
                        : "border-transparent bg-transparent text-foreground/90 hover:border-orla/25 hover:bg-orla/[0.07]",
                    )}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        {item.needsYouCount > 0 ? (
                          <span className="size-1.5 shrink-0 rounded-full bg-warning" aria-hidden />
                        ) : item.runningCount > 0 ? (
                          <span
                            className="size-1.5 shrink-0 rounded-full bg-info motion-safe:animate-pulse"
                            aria-hidden
                          />
                        ) : null}
                        <span className="truncate text-xs font-semibold text-foreground">
                          {item.label.code}
                        </span>
                      </div>
                      {item.label.subtitle ? (
                        <div className="truncate text-2xs leading-tight text-muted-foreground">
                          {item.label.subtitle}
                        </div>
                      ) : null}
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      {item.connectReviewCount > 0 ? (
                        <span
                          aria-label={`${item.connectReviewCount} open in Connect`}
                          className="rounded-full border border-orla/35 bg-orla/10 px-1.5 py-0.25 text-3xs font-semibold tabular-nums text-orla-ink dark:text-orla-glow"
                        >
                          C:{item.connectReviewCount}
                        </span>
                      ) : null}
                      {item.openCount > 0 ? (
                        <span
                          data-orla-client-open-badge={item.sectionId}
                          aria-label={`${item.openCount} open chat${item.openCount === 1 ? "" : "s"}`}
                          className={cn(
                            "rounded-full px-1.5 py-0.25 text-2xs font-semibold tabular-nums",
                            hasActiveAttention
                              ? "bg-orla text-primary-foreground"
                              : "bg-orla/18 text-orla-ink dark:bg-orla/25 dark:text-orla-glow",
                          )}
                        >
                          {item.openCount}
                        </span>
                      ) : item.settledCount > 0 ? (
                        <span
                          aria-label={`${item.settledCount} settled chat${item.settledCount === 1 ? "" : "s"}`}
                          className="text-2xs tabular-nums text-muted-foreground/75"
                        >
                          {item.settledCount}
                        </span>
                      ) : null}
                      <ChevronRightIcon
                        className={cn(
                          "size-3.5 shrink-0 transition-transform",
                          isSelected
                            ? "text-orla-ink dark:text-orla-glow"
                            : "text-muted-foreground/50 group-hover:text-orla-ink dark:group-hover:text-orla-glow",
                        )}
                        aria-hidden
                      />
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="flex flex-col items-center gap-2 px-3 py-8 text-center">
            <p className="text-xs text-muted-foreground">
              {totalCount === 0
                ? "Client sections from your sidebar will show up here."
                : "No matching clients or topics."}
            </p>
            {filterQuery.length > 0 ? (
              <Button
                type="button"
                size="xs"
                variant="outline"
                onClick={() => onFilterQueryChange("")}
              >
                Clear filter
              </Button>
            ) : null}
          </div>
        )}
      </div>
    </>
  );
}

function OrlaClientDetailDrawer({
  item,
  nowMs,
  showAllThreads,
  onShowAllThreads,
  onBack,
  onClose,
  onAskOrla,
  onOpenThread,
  onAfterNavigate,
  className,
}: {
  readonly item: OrlaClientRailItem;
  readonly nowMs: number;
  readonly showAllThreads: boolean;
  readonly onShowAllThreads: () => void;
  readonly onBack?: (() => void) | undefined;
  readonly onClose: () => void;
  readonly onAskOrla: () => void;
  readonly onOpenThread?: ((ref: ScopedThreadRef) => void) | undefined;
  readonly onAfterNavigate?: (() => void) | undefined;
  readonly className?: string | undefined;
}) {
  const visibleThreads = showAllThreads
    ? item.threads
    : item.threads.slice(0, INITIAL_VISIBLE_THREADS);
  const hiddenCount = Math.max(0, item.threads.length - visibleThreads.length);

  return (
    <section
      aria-label={`${item.label.displayTitle} details`}
      data-orla-client-drawer={item.sectionId}
      className={className}
    >
      <div className="flex flex-col gap-2.5 border-b border-orla/20 bg-orla/[0.08] px-4 py-3">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            {onBack ? (
              <button
                type="button"
                onClick={onBack}
                className="mb-1 inline-flex items-center gap-1 text-xs font-medium text-orla-ink hover:underline dark:text-orla-glow"
              >
                <ArrowLeftIcon className="size-3" aria-hidden />
                <span>All clients</span>
              </button>
            ) : null}
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="rounded-md bg-orla/20 px-2 py-0.5 text-xs font-semibold text-orla-ink dark:bg-orla/25 dark:text-orla-glow">
                {item.label.code}
              </span>
              {item.label.subtitle ? (
                <h3 className="truncate text-sm font-semibold text-foreground">
                  {item.label.subtitle}
                </h3>
              ) : null}
            </div>
            <p className="mt-1 text-xs text-muted-foreground">{summarizeClientCounts(item)}</p>
          </div>
          <Button
            type="button"
            variant="ghost-muted"
            size="icon-xs"
            aria-label="Close client details"
            onClick={onClose}
            className="shrink-0"
          >
            <XIcon className="size-4" aria-hidden />
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            data-orla-ask-client={item.sectionId}
            onClick={onAskOrla}
            className="inline-flex h-7 items-center gap-1.5 rounded-lg border border-orla-ink bg-orla-ink px-2.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-orla focus-visible:ring-2 focus-visible:ring-orla/60 focus-visible:outline-none focus-visible:ring-inset dark:border-orla dark:bg-orla dark:hover:bg-orla/90"
          >
            <MessageSquarePlusIcon className="size-3.5 shrink-0" aria-hidden />
            <span>Ask Orla about {item.label.code}</span>
          </button>
          <ReviewOpenItemsConnectLink variant="drawer" />
          {item.connectClient ? (
            <button
              type="button"
              onClick={() => void openConnect(seeInConnectUrl(item.connectClient!, "tasks"))}
              className="inline-flex items-center gap-1 rounded-lg border border-border/70 bg-background/80 px-2 py-1 text-xs font-medium text-muted-foreground transition-colors hover:border-orla/40 hover:text-foreground focus-visible:ring-2 focus-visible:ring-orla/60 focus-visible:outline-none focus-visible:ring-inset"
            >
              <span>Client page</span>
              <ExternalLinkIcon className="size-3" aria-hidden />
            </button>
          ) : null}
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2.5">
        <div className="mb-1.5 flex items-center justify-between px-1">
          <span className="text-2xs font-semibold tracking-wide text-muted-foreground uppercase">
            Open &amp; recent chats
          </span>
          {item.threads.length > 0 ? (
            <span className="text-2xs tabular-nums text-muted-foreground">
              {item.threads.length} total
            </span>
          ) : null}
        </div>

        {visibleThreads.length > 0 ? (
          <ul className="flex flex-col gap-1" role="list">
            {visibleThreads.map((thread) => {
              const pill = statusPillClasses(thread.status);
              const timestamp = formatOrlaRailTimestamp(thread.lastActivityMs, nowMs);
              return (
                <li key={thread.key}>
                  <OrlaClientThreadButton
                    threadRef={thread.ref}
                    onOpenThread={onOpenThread}
                    onAfterNavigate={onAfterNavigate}
                    className="group flex w-full flex-col gap-1 rounded-lg border border-border/60 bg-background/70 px-2.5 py-2 text-left transition-colors hover:border-orla/40 hover:bg-orla/[0.06] focus-visible:ring-2 focus-visible:ring-orla/60 focus-visible:outline-none focus-visible:ring-inset"
                  >
                    <span className="line-clamp-2 text-xs leading-snug font-medium text-foreground">
                      {thread.title}
                    </span>
                    <div className="flex flex-wrap items-center justify-between gap-1.5 text-2xs">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <span
                          className={cn(
                            "inline-flex items-center gap-1 rounded-full px-1.5 py-0.25 text-3xs font-medium",
                            pill.badge,
                          )}
                        >
                          <span
                            className={cn(
                              "size-1.5 rounded-full",
                              pill.dot,
                              pill.pulse && "motion-safe:animate-pulse",
                            )}
                            aria-hidden
                          />
                          {thread.status.label}
                        </span>
                        {thread.childSectionName ? (
                          <span className="truncate text-muted-foreground">
                            · {thread.childSectionName}
                          </span>
                        ) : null}
                      </div>
                      {timestamp ? (
                        <span className="shrink-0 tabular-nums text-muted-foreground">
                          {timestamp}
                        </span>
                      ) : null}
                    </div>
                  </OrlaClientThreadButton>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="rounded-lg border border-dashed border-orla/25 bg-orla/[0.03] px-3 py-4 text-center text-xs text-muted-foreground">
            No chats in this section yet. Click{" "}
            <strong className="font-medium text-foreground">
              Ask Orla about {item.label.code}
            </strong>{" "}
            above to check in.
          </p>
        )}

        {hiddenCount > 0 ? (
          <div className="mt-2 flex justify-center">
            <Button type="button" size="xs" variant="ghost" onClick={onShowAllThreads}>
              Show {hiddenCount} more chat{hiddenCount === 1 ? "" : "s"}
            </Button>
          </div>
        ) : null}
      </div>
    </section>
  );
}

function OrlaClientThreadButton({
  threadRef,
  onOpenThread,
  onAfterNavigate,
  className,
  children,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly onOpenThread?: ((ref: ScopedThreadRef) => void) | undefined;
  readonly onAfterNavigate?: (() => void) | undefined;
  readonly className?: string | undefined;
  readonly children: React.ReactNode;
}) {
  if (onOpenThread) {
    return (
      <button
        type="button"
        data-orla-client-thread={threadRef.threadId}
        onClick={() => onOpenThread(threadRef)}
        className={className}
      >
        {children}
      </button>
    );
  }

  return (
    <OrlaRouterThreadButton
      threadRef={threadRef}
      onAfterNavigate={onAfterNavigate}
      className={className}
    >
      {children}
    </OrlaRouterThreadButton>
  );
}

function OrlaRouterThreadButton({
  threadRef,
  onAfterNavigate,
  className,
  children,
}: {
  readonly threadRef: ScopedThreadRef;
  readonly onAfterNavigate?: (() => void) | undefined;
  readonly className?: string | undefined;
  readonly children: React.ReactNode;
}) {
  const navigate = useNavigate();
  return (
    <button
      type="button"
      data-orla-client-thread={threadRef.threadId}
      onClick={() => {
        onAfterNavigate?.();
        void navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(threadRef),
        });
      }}
      className={className}
    >
      {children}
    </button>
  );
}
