import {
  AuthOrchestrationOperateScope,
  ORLA_THREAD_ID,
  type EnvironmentId,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { scopeThreadRef, scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { threadRuntimeCanArchive } from "@t3tools/client-runtime/state/models";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { ArchiveIcon, ArrowLeftIcon, ChevronDownIcon, PauseIcon, PlayIcon } from "lucide-react";
import { useLocation, useRouter } from "@tanstack/react-router";
import {
  matchActiveGoToReturn,
  returnFromGoTo,
  useGoToReturnStore,
} from "../../lib/goToReturnStore";
import {
  memo,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { flushSync } from "react-dom";
import { isTrailingDoubleClick } from "../Sidebar.logic";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { MiddleTruncate } from "../ui/middle-truncate";
import { toastManager } from "../ui/toast";
import { useThreadActionMenu } from "~/hooks/useThreadActionMenu";
import { readLocalApi } from "~/localApi";
import { useProjects } from "../../state/entities";
import { useProjectIconFallbacks } from "../../state/projects";
import { threadEnvironment } from "../../state/threads";
import { canShareWithGuestAtom } from "./guestShareAvailability";
import { shortcutLabelForCommand } from "../../keybindings";
import { primaryServerKeybindingsAtom } from "../../state/server";
import { useAtomValue } from "@effect/atom-react";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { readEnvironmentScope, useEnvironmentScope } from "../../state/session";
import { useQuietThreadShell } from "../../state/entities";
import { ProjectFavicon } from "../ProjectFavicon";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
  WorkspaceBreadcrumbText,
} from "../WorkspaceBreadcrumb";
import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";
import { textDirection } from "~/textDirection";
import { useClientSettings } from "../../hooks/useSettings";
import { ComputerBadge } from "../ComputerBadge";
import { AgentBrowserBadge } from "../AgentBrowserBadge";
import { GuestShareIndicator } from "./GuestShareControls";
import { useRightPanelStore } from "../../rightPanelStore";
import { connectClientForSection } from "../../connectLinks";
import {
  ReviewOpenItemsConnectLink,
  SeeInConnectButton,
  SendToConnectButton,
} from "../ConnectButtons";
import { contextMenuSourceOf } from "~/contextMenuSource";
import { OrlaToggle } from "../orla/OrlaDockControls";
import { OrlaSideQuestButton } from "../orla/OrlaSideQuestButton";
import { TriageChatChip } from "../orla/TriageChatChip";
import {
  resolveProjectDisplayTitle,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import { T, useGT, Var } from "gt-react";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const ORLA_FULL_NAME = "Operational Rhythm and Life Anchor";

interface ChatHeaderProps {
  fromTriage?: boolean;
  activeThreadEnvironmentId: EnvironmentId;
  activeThreadId: ThreadId;
  activeThreadTitle: string;
  activeThreadPaused?: boolean;
  activeThreadLinkOrigin?: string | null | undefined;
  activeThreadSectionId?: string | null | undefined;
  isServerThread: boolean;
  activeProject: EnvironmentProject | null;
  parentThreadLink: { threadId: ThreadId; title: string } | null;
  onOpenThread: (threadId: ThreadId) => void;
  rightPanelOpen: boolean;
  /** Omitted where the project is a plain label: a thread pop-out starts no threads. */
  onNewThreadInProject?: (() => void) | undefined;
  onOpenProjectSettings?: (() => void) | undefined;
  onFindInThread?: ((threadRef: ScopedThreadRef) => void) | undefined;
}

function resolveRenameCommit(input: {
  readonly title: string;
  readonly originalTitle: string;
}): { action: "commit"; title: string } | { action: "reject-empty" } | { action: "noop" } {
  const trimmed = input.title.trim();
  if (trimmed.length === 0) return { action: "reject-empty" };
  if (trimmed === input.originalTitle) return { action: "noop" };
  return { action: "commit", title: trimmed };
}

function OrlaTagline() {
  const slotRef = useRef<HTMLSpanElement>(null);
  const labelRef = useRef<HTMLSpanElement>(null);
  const [widths, setWidths] = useState({ available: 0, natural: 0 });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes the remaining breadcrumb space and the intrinsic label width, including font changes
  useEffect(() => {
    const slot = slotRef.current;
    const label = labelRef.current;
    if (!slot || !label) return;
    return observeResize([slot, label], () => {
      setWidths({
        available: slot.getBoundingClientRect().width,
        natural: label.getBoundingClientRect().width,
      });
    });
  }, []);

  const breathingRoom = 20;
  const maxWidth = Math.min(widths.natural, Math.max(0, widths.available - breathingRoom));
  const progress = widths.natural > 0 ? maxWidth / widths.natural : 0;
  const opacity = progress * progress * (3 - 2 * progress);
  const fadeWidth = Math.min(20, widths.natural - maxWidth, maxWidth);
  const maskImage =
    fadeWidth > 0
      ? `linear-gradient(to right, black calc(100% - ${fadeWidth}px), transparent)`
      : undefined;

  return (
    <span ref={slotRef} className="min-w-0 flex-1 [contain:inline-size]">
      <span
        className="block w-max overflow-hidden text-xs font-normal text-orla-ink/85 motion-safe:transition-opacity motion-safe:duration-100 dark:text-orla-glow/85"
        data-orla-tagline
        dir="ltr"
        aria-hidden={progress === 0}
        style={{ maxWidth, opacity, maskImage }}
      >
        <span ref={labelRef} className="flex w-max items-center gap-1.5 whitespace-nowrap">
          <span aria-hidden className="opacity-65">
            ·
          </span>
          <span>{ORLA_FULL_NAME}</span>
        </span>
      </span>
    </span>
  );
}

export const ChatHeader = memo(function ChatHeader({
  fromTriage = false,
  activeThreadEnvironmentId,
  activeThreadId,
  activeThreadTitle,
  activeThreadPaused = false,
  activeThreadLinkOrigin,
  activeThreadSectionId,
  isServerThread,
  activeProject,
  parentThreadLink,
  onOpenThread,
  rightPanelOpen,
  onNewThreadInProject,
  onOpenProjectSettings,
  onFindInThread,
}: ChatHeaderProps) {
  const gt = useGT();
  const router = useRouter();
  const locationPathname = useLocation({ select: (location) => location.pathname });
  const locationHref = useLocation({ select: (location) => location.href });
  const goToReturnEntries = useGoToReturnStore((state) => state.entries);
  const activeGoToReturn = matchActiveGoToReturn(goToReturnEntries, locationPathname, locationHref);
  const projects = useProjects();
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  const iconFallbacks = useProjectIconFallbacks(activeProject, projectGroupingSettings);
  const activeProjectName = activeProject
    ? activeProject.isScratch
      ? gt`No project`
      : resolveProjectDisplayTitle(activeProject, projects, projectGroupingSettings)
    : undefined;
  const activeProjectCwd = activeProject?.workspaceRoot ?? null;
  const activeSection = activeProject?.sections?.find(
    (section) => section.id === activeThreadSectionId,
  );
  const parentSection = activeProject?.sections?.find(
    (section) => section.id === activeSection?.parentSectionId,
  );
  const isOrlaThread = activeThreadId === ORLA_THREAD_ID;
  const connectClient =
    !isOrlaThread && activeSection
      ? connectClientForSection(activeProject?.sections ?? [], activeSection.id)
      : null;
  const interfaceFont = useClientSettings((settings) => settings.fontFamilySans);
  const breadcrumbContainerRef = useRef<HTMLDivElement>(null);
  const [collapseParentTitle, setCollapseParentTitle] = useState(false);
  const activeThreadRef = scopeThreadRef(activeThreadEnvironmentId, activeThreadId);
  const activeThread = useQuietThreadShell(isServerThread ? activeThreadRef : null);
  const canOperateThread = useEnvironmentScope(
    activeThreadEnvironmentId,
    AuthOrchestrationOperateScope,
  );
  const canShareWithGuest = useAtomValue(canShareWithGuestAtom(activeThreadEnvironmentId));
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const [renaming, setRenaming] = useState<{
    threadId: ThreadId;
    environmentId: EnvironmentId;
    title: string;
  } | null>(null);
  if (
    renaming !== null &&
    (renaming.threadId !== activeThreadId ||
      renaming.environmentId !== activeThreadEnvironmentId ||
      !canOperateThread)
  ) {
    setRenaming(null);
  }
  const renamingTitle =
    canOperateThread &&
    renaming?.threadId === activeThreadId &&
    renaming.environmentId === activeThreadEnvironmentId
      ? renaming.title
      : null;
  const isRenamingTitle = renamingTitle !== null;
  const showOrlaTagline = isOrlaThread && renamingTitle === null;
  const threadTitleTooltip = showOrlaTagline
    ? `${activeThreadTitle} (${ORLA_FULL_NAME})`
    : activeThreadTitle;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- measures the breadcrumb list DOM via ResizeObserver, a frame and font loads to collapse the parent title
  useEffect(() => {
    const list = breadcrumbContainerRef.current?.querySelector("ol");
    if (!list || !parentThreadLink) return;
    const measure = () => {
      const gap = Number.parseFloat(getComputedStyle(list).columnGap) || 0;
      const width = Array.from(list.children).reduce(
        (total, item) => {
          const label = item.querySelector('[data-slot="workspace-breadcrumb-text"]');
          const ellipsis = item.querySelector("[data-parent-breadcrumb-ellipsis]");
          return (
            total +
            (item.firstElementChild?.getBoundingClientRect().width ?? 0) +
            (label && getComputedStyle(label).maxWidth === "none"
              ? label.scrollWidth - label.clientWidth
              : 0) -
            (ellipsis?.getBoundingClientRect().width ?? 0)
          );
        },
        gap * (list.children.length - 1),
      );
      setCollapseParentTitle(width > list.clientWidth);
    };
    measure();
    const frame = requestAnimationFrame(measure);
    document.fonts.addEventListener("loadingdone", measure);
    const stopObserving = observeResize(list, measure);
    return () => {
      cancelAnimationFrame(frame);
      document.fonts.removeEventListener("loadingdone", measure);
      stopObserving();
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- Title, font and rename changes can resize breadcrumb text while the list stays the same width.
  }, [activeProjectName, activeThreadTitle, parentThreadLink, interfaceFont, isRenamingTitle]);
  const renameCommittedRef = useRef(false);
  const titleButtonRef = useRef<HTMLButtonElement>(null);
  const startRename = () => {
    if (
      !isServerThread ||
      !readEnvironmentScope(activeThreadEnvironmentId, AuthOrchestrationOperateScope)
    )
      return;
    renameCommittedRef.current = false;
    setRenaming({
      environmentId: activeThreadEnvironmentId,
      threadId: activeThreadId,
      title: activeThreadTitle,
    });
  };
  const closeRename = () => {
    flushSync(() => setRenaming(null));
    titleButtonRef.current?.focus({ preventScroll: true });
  };
  const commitRename = (title: string) => {
    setRenaming(null);
    if (!readEnvironmentScope(activeThreadEnvironmentId, AuthOrchestrationOperateScope)) return;
    const resolution = resolveRenameCommit({
      title,
      originalTitle: renamingTitle ?? activeThreadTitle,
    });
    if (resolution.action === "reject-empty") {
      toastManager.add({ type: "warning", title: gt`Thread title cannot be empty` });
      return;
    }
    if (resolution.action === "noop") return;
    void updateThreadMetadata({
      environmentId: activeThreadEnvironmentId,
      input: { threadId: activeThreadId, title: resolution.title },
    }).then((result) => {
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add({
          type: "error",
          title: gt`Failed to rename thread`,
          description: error instanceof Error ? error.message : gt`An error occurred.`,
        });
      }
    });
  };
  const { openMenu, closeMenu, archive } = useThreadActionMenu({
    threadRef: isServerThread ? activeThreadRef : null,
    projectCwd: activeProjectCwd,
    onStartRename: startRename,
    onFind: onFindInThread,
    canShareWithGuest,
    shortcutLabel: (command) => shortcutLabelForCommand(keybindings, command),
  });
  const openMenuFromTitle = (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (isTrailingDoubleClick(event.detail)) return;
    const rect = event.currentTarget.getBoundingClientRect();
    openMenu({ x: rect.left, y: rect.bottom + 4 }, contextMenuSourceOf(event));
  };
  // A native menu takes the second click, so only the in-page menu lets a double-click reach here.
  const handleTitleDoubleClick = (event: ReactMouseEvent) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    if ((event.target as HTMLElement).closest("[data-thread-title-chevron]") !== null) return;
    closeMenu();
    startRename();
  };
  const handleHeaderContextMenu = (event: ReactMouseEvent) => {
    if (renamingTitle !== null) return;
    if (!isServerThread && onOpenProjectSettings === undefined) return;
    event.preventDefault();
    if (!isServerThread) {
      const api = readLocalApi();
      if (!api) return;
      void api.contextMenu
        .show(
          [{ id: "project-settings", label: gt`Project settings`, icon: "settings" }],
          { x: event.clientX, y: event.clientY },
          contextMenuSourceOf(event),
        )
        .then((action) => {
          if (action === "project-settings") onOpenProjectSettings?.();
        });
      return;
    }
    openMenu({ x: event.clientX, y: event.clientY }, contextMenuSourceOf(event));
  };
  const handleRenameKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      renameCommittedRef.current = true;
      commitRename(event.currentTarget.value);
      closeRename();
    } else if (event.key === "Escape") {
      event.preventDefault();
      renameCommittedRef.current = true;
      closeRename();
    }
  };
  const projectLabel = activeProject ? (
    <>
      <ProjectFavicon
        project={activeProject}
        fallbackProjects={iconFallbacks}
        className="size-3.5"
      />
      <MiddleTruncate
        data-slot="workspace-breadcrumb-text"
        value={activeProjectName ?? ""}
        showTitle={false}
        variant="cap-aligned"
      />
    </>
  ) : null;
  return (
    <div
      ref={breadcrumbContainerRef}
      className={cn(
        "flex min-w-0 flex-1 items-center gap-2 sm:gap-3",
        rightPanelOpen ? "pr-10" : "pr-24",
      )}
      onContextMenu={handleHeaderContextMenu}
    >
      {activeGoToReturn && !fromTriage ? (
        <SharedTooltipTrigger
          render={
            <Button
              type="button"
              variant="outline"
              size="xs"
              data-go-to-back-button=""
              aria-label={gt`Back to ${{ label: activeGoToReturn.fromLabel }}`}
              onClick={() => {
                returnFromGoTo(router);
              }}
              className="max-w-44 shrink-0"
            />
          }
          label={gt`Return to ${{ label: activeGoToReturn.fromLabel }}`}
          side="bottom"
        >
          <ArrowLeftIcon aria-hidden className="size-3.5 shrink-0" />
          <span className="truncate max-sm:hidden">
            <T>
              Back to <Var>{activeGoToReturn.fromLabel}</Var>
            </T>
          </span>
          <span className="sm:hidden">
            <T>Back</T>
          </span>
        </SharedTooltipTrigger>
      ) : null}
      <ComputerBadge
        environmentId={activeThreadEnvironmentId}
        className="max-w-36 shrink-0 max-sm:hidden"
      />
      <AgentBrowserBadge threadRef={activeThreadRef} />
      <WorkspaceBreadcrumb
        ariaLabel={gt`Thread breadcrumb`}
        className={cn(
          "flex-1 overflow-clip [overflow-clip-margin:2px]",
          fromTriage && "max-sm:invisible",
        )}
      >
        {activeProject ? (
          <>
            <WorkspaceBreadcrumbItem className="shrink max-sm:hidden">
              {onNewThreadInProject === undefined ? (
                <SharedTooltipTrigger
                  render={
                    <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 text-muted-foreground" />
                  }
                  label={activeProjectName}
                >
                  {projectLabel}
                </SharedTooltipTrigger>
              ) : (
                <SharedTooltipTrigger
                  render={
                    <button
                      type="button"
                      aria-label={gt`New thread in ${{ project: activeProjectName }}`}
                      onClick={onNewThreadInProject}
                      className="inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1.5 rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                    />
                  }
                  label={
                    <>
                      <T>
                        New thread in <Var>{activeProjectName}</Var>
                      </T>
                    </>
                  }
                >
                  {projectLabel}
                </SharedTooltipTrigger>
              )}
            </WorkspaceBreadcrumbItem>
            <WorkspaceBreadcrumbSeparator className="max-sm:hidden">
              <WorkspaceBreadcrumbText>/</WorkspaceBreadcrumbText>
            </WorkspaceBreadcrumbSeparator>
          </>
        ) : null}
        {parentThreadLink ? (
          <>
            <WorkspaceBreadcrumbItem>
              <SharedTooltipTrigger
                render={
                  <button
                    type="button"
                    aria-label={gt`Open parent thread: ${{ title: parentThreadLink.title }}`}
                    onClick={() => onOpenThread(parentThreadLink.threadId)}
                    className="inline-flex min-w-0 max-w-full cursor-pointer items-center rounded-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  />
                }
                label={parentThreadLink.title}
              >
                <WorkspaceBreadcrumbText
                  aria-hidden
                  className={collapseParentTitle ? "w-0" : undefined}
                >
                  {parentThreadLink.title}
                </WorkspaceBreadcrumbText>
                {collapseParentTitle ? (
                  <span aria-hidden data-parent-breadcrumb-ellipsis>
                    ...
                  </span>
                ) : null}
              </SharedTooltipTrigger>
            </WorkspaceBreadcrumbItem>
            <WorkspaceBreadcrumbSeparator>
              <WorkspaceBreadcrumbText>/</WorkspaceBreadcrumbText>
            </WorkspaceBreadcrumbSeparator>
          </>
        ) : null}
        <WorkspaceBreadcrumbItem
          current
          className={cn("min-w-10 flex-1", showOrlaTagline && "min-w-max")}
        >
          {renamingTitle !== null ? (
            <input
              autoFocus
              dir="auto"
              aria-label={gt`Thread title`}
              className="min-w-0 flex-1 rounded-sm bg-transparent text-sm font-medium text-foreground outline-none ring-1 ring-inset ring-ring/50 focus:ring-ring"
              defaultValue={renamingTitle}
              onBlur={(event) => {
                if (renameCommittedRef.current) return;
                if (
                  event.relatedTarget instanceof HTMLElement &&
                  event.relatedTarget.closest("button")
                ) {
                  setRenaming(null);
                  return;
                }
                commitRename(event.currentTarget.value);
              }}
              onFocus={(event) => event.currentTarget.select()}
              onKeyDown={handleRenameKeyDown}
            />
          ) : isServerThread ? (
            <SharedTooltipTrigger
              render={
                <button
                  ref={titleButtonRef}
                  type="button"
                  aria-label={gt`Thread actions for ${{ title: activeThreadTitle }}`}
                  aria-haspopup="menu"
                  onClick={openMenuFromTitle}
                  onDoubleClick={canOperateThread ? handleTitleDoubleClick : undefined}
                  className="group/thread-title inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1 rounded-sm text-left focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                />
              }
              label={threadTitleTooltip}
            >
              <h2 className="min-w-0" dir={textDirection(activeThreadTitle)}>
                <WorkspaceBreadcrumbText>{activeThreadTitle}</WorkspaceBreadcrumbText>
              </h2>
              <ChevronDownIcon
                aria-hidden
                data-thread-title-chevron
                className="size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/thread-title:opacity-100 group-focus-visible/thread-title:opacity-100 max-sm:hidden"
              />
            </SharedTooltipTrigger>
          ) : (
            <SharedTooltipTrigger
              render={
                <h2
                  aria-label={activeThreadTitle}
                  className={cn("min-w-0", !showOrlaTagline && "flex-1")}
                  dir={textDirection(activeThreadTitle)}
                />
              }
              label={threadTitleTooltip}
            >
              <WorkspaceBreadcrumbText>{activeThreadTitle}</WorkspaceBreadcrumbText>
            </SharedTooltipTrigger>
          )}
          {showOrlaTagline ? <OrlaTagline /> : null}
          {renamingTitle === null && activeThreadLinkOrigin ? (
            <SharedTooltipTrigger
              render={<Badge variant="info" size="sm" />}
              label={
                <>
                  <T>
                    Started by an agent on <Var>{activeThreadLinkOrigin}</Var> through a linked
                    environment.
                  </T>
                </>
              }
            >
              <T>
                From <Var>{activeThreadLinkOrigin}</Var>
              </T>
            </SharedTooltipTrigger>
          ) : null}
        </WorkspaceBreadcrumbItem>
      </WorkspaceBreadcrumb>
      {activeProject && activeSection ? (
        <div
          className={cn("w-24 min-w-0 shrink sm:w-auto sm:max-w-48", fromTriage && "max-sm:hidden")}
        >
          <Button
            variant="outline"
            size="xs"
            className="max-w-full"
            aria-label={gt`Open ${{ section: activeSection.name }} section`}
            onClick={() =>
              useRightPanelStore
                .getState()
                .openSection(
                  activeThreadRef,
                  scopeProjectRef(activeThreadEnvironmentId, activeProject.id),
                  activeSection.id,
                  activeSection.name,
                )
            }
          >
            <span className="truncate">
              {parentSection ? `${parentSection.name} › ` : ""}
              {activeSection.name}
            </span>
          </Button>
        </div>
      ) : null}
      {isServerThread && !isOrlaThread && !fromTriage ? (
        <TriageChatChip environmentId={activeThreadEnvironmentId} threadId={activeThreadId} />
      ) : null}
      {isOrlaThread ? (
        <div className="flex shrink-0 items-center gap-1">
          <ReviewOpenItemsConnectLink variant="header" />
          {isServerThread ? (
            <OrlaSideQuestButton environmentId={activeThreadEnvironmentId} />
          ) : null}
        </div>
      ) : null}
      {!isOrlaThread && (connectClient || isServerThread) ? (
        <div className="flex shrink-0 items-center gap-1">
          <OrlaToggle />
          {connectClient ? <SeeInConnectButton client={connectClient} /> : null}
          {isServerThread ? (
            <SendToConnectButton
              client={connectClient}
              environmentId={activeThreadEnvironmentId}
              threadId={activeThreadId}
              title={activeThreadTitle}
            />
          ) : null}
        </div>
      ) : null}
      {isServerThread && canOperateThread ? (
        <Button
          variant="ghost"
          size="sm"
          aria-label={activeThreadPaused ? gt`Resume thread` : gt`Pause thread`}
          title={gt`Pause holds the next work. The current turn may finish. Resume releases waiting work.`}
          onClick={() =>
            void updateThreadMetadata({
              environmentId: activeThreadEnvironmentId,
              input: { threadId: activeThreadId, paused: !activeThreadPaused },
            })
          }
        >
          {fromTriage &&
            (activeThreadPaused ? (
              <PlayIcon className="sm:hidden" aria-hidden />
            ) : (
              <PauseIcon className="sm:hidden" aria-hidden />
            ))}
          <span className={fromTriage ? "max-sm:hidden" : undefined}>
            {activeThreadPaused ? gt`Resume` : gt`Pause`}
          </span>
        </Button>
      ) : null}
      {activeThread && canOperateThread ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          className="shrink-0 sm:hidden"
          aria-label={gt`Archive thread`}
          title={gt`Archive thread`}
          disabled={!threadRuntimeCanArchive(activeThread.runtime)}
          onClick={() => void archive()}
        >
          <ArchiveIcon aria-hidden />
        </Button>
      ) : null}
      {isServerThread ? <GuestShareIndicator threadRef={activeThreadRef} /> : null}
    </div>
  );
});
