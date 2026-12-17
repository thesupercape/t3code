/* oxlint-disable t3code/no-untranslated-copy -- pre-existing English section management labels preserved to keep selectors stable */
import { T, useGT } from "gt-react";
import { useNavigate } from "@tanstack/react-router";
import { trackLocalActivity } from "../../lib/usageActivityTracker";
import { useSpokenWaiting } from "../../state/spoken";
import { useDraggable, useDroppable } from "@dnd-kit/core";
import {
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import type { ScopedProjectRef, ProjectSectionSortOrder, ThreadId } from "@t3tools/contracts";
import { ChevronDownIcon, Clock3Icon, InfoIcon, MoreHorizontalIcon, PlusIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useSectionLinkStore } from "../../sectionLinkStore";
import { connectClientForSection, type ConnectClient } from "../../connectLinks";
import { SeeInConnectButton } from "../ConnectButtons";
import { cn, randomUUID } from "~/lib/utils";
import { useUiStateStore } from "../../uiStateStore";
import {
  hasUnseenCompletion,
  resolveThreadListRowStatus,
} from "@t3tools/client-runtime/state/thread-status";
import { resolveThreadLastVisitedAt } from "../Sidebar.logic";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import {
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  MenuRadioGroup,
  MenuRadioItem,
} from "../ui/menu";
import {
  groupThreadsIntoSections,
  sortProjectSections,
  sortSectionThreads,
  pinProjectSection,
  projectSectionDropId,
  type ProjectSection,
} from "./projectSections.logic";
import type { DraftId } from "../../composerDraftStore";
import { SidebarTidyUpPrompt, readTidyUpDismissedAtMs } from "./SidebarTidyUpPrompt";
import { SidebarWaitingGroup } from "./SidebarWaitingGroup";
import { canShowTidyUpPrompt, selectTidyUpCandidates } from "./tidyUp.logic";
import {
  countWaitingBySection,
  resolveWaitingOnYou,
  type WaitingOnYouEntry,
} from "./waitingOnYou.logic";

export interface SectionDraft {
  readonly id: ThreadId;
  readonly draftId: DraftId;
  readonly createdAt: string;
  readonly promoting: boolean;
}

export interface SidebarProjectSectionsProps {
  readonly onOpenSpoken?: (() => void) | undefined;
  readonly linkedSection?:
    | (ScopedProjectRef & {
        readonly sectionId: string | null;
        readonly threadId?: ThreadId;
        readonly parentSectionId?: string | undefined;
        readonly rowThreadKey?: string | undefined;
        readonly rootThreadId?: ThreadId | undefined;
      })
    | null
    | undefined;
  // The user folded the linked section; whatever opened it stops holding it open.
  readonly onLinkedSectionFolded?: (() => void) | undefined;
  readonly projects: readonly EnvironmentProject[];
  readonly threads: readonly EnvironmentThreadShell[];
  readonly drafts?: ReadonlyMap<string, readonly SectionDraft[]>;
  readonly renderDraft?: (draft: SectionDraft) => ReactNode;
  readonly workThreads?: readonly EnvironmentThreadShell[];
  readonly workExpanded?: boolean;
  readonly onWorkExpandedChange?: (value: boolean) => void;
  readonly nativeSourceOnly?: boolean;
  readonly onNativeSourceOnlyChange?: (value: boolean) => void;
  readonly canUpdate: (project: ScopedProjectRef) => boolean;
  readonly onUpdate: (
    project: ScopedProjectRef,
    sections: readonly ProjectSection[],
    unsortedSectionCollapsed?: boolean,
    sectionSortOrder?: ProjectSectionSortOrder,
  ) => Promise<boolean>;
  readonly renderThread: (
    thread: EnvironmentThreadShell,
    parent: string,
    waiting?: WaitingOnYouEntry,
  ) => ReactNode;
  readonly onOpenSection: (project: ScopedProjectRef, section: ProjectSection) => void;
  readonly canNest?: (project: ScopedProjectRef) => boolean;
  readonly onNewThread?: (project: ScopedProjectRef, sectionId: string | null) => void;
  readonly onScheduledTasks?:
    | ((project: ScopedProjectRef, sectionId?: string | null) => void)
    | undefined;
  readonly onMakeSchedule?:
    | ((project: ScopedProjectRef, sectionId?: string | null) => void)
    | undefined;
  readonly canMakeSchedule?: (project: ScopedProjectRef) => boolean;
  readonly isSettled?: (thread: EnvironmentThreadShell) => boolean;
  readonly routeThreadKey?: string | null | undefined;
  readonly hasActiveWork?: boolean | undefined;
  readonly tidyUpSuppressed?: boolean | undefined;
  readonly onSettleTidyUp?:
    | ((threads: readonly EnvironmentThreadShell[]) => Promise<readonly EnvironmentThreadShell[]>)
    | undefined;
  readonly onUndoTidyUp?:
    | ((threads: readonly EnvironmentThreadShell[]) => Promise<readonly EnvironmentThreadShell[]>)
    | undefined;
}

function SectionGroup(props: {
  readonly project: ScopedProjectRef;
  readonly section: ProjectSection | null;
  readonly renderProjectHeader?: (toggle: ReactNode) => ReactNode;
  readonly showUnsortedToggle: boolean;
  readonly connectClient?: ConnectClient | null;
  readonly canUpdate: boolean;
  readonly count: number;
  readonly waiting: number;
  readonly unread: boolean;
  readonly hasActiveThread?: boolean;
  readonly collapsed: boolean;
  readonly children: ReactNode;
  readonly onToggle: () => void;
  readonly onUsage: () => void;
  readonly onRename: () => void;
  readonly onDelete: () => void;
  readonly onReorder: (direction: -1 | 1) => void;
  readonly onOpen: () => void;
  readonly onCreateChild: (() => void) | undefined;
  readonly onNewThread: (() => void) | undefined;
  readonly onScheduledTasks: (() => void) | undefined;
  readonly onMakeSchedule: (() => void) | undefined;
  readonly canMakeSchedule: boolean;
  readonly first: boolean;
  readonly last: boolean;
  readonly reveal?:
    | (ScopedProjectRef & {
        readonly threadId?: ThreadId;
        readonly rowThreadKey?: string | undefined;
      })
    | null
    | undefined;
  readonly revealScroll?: boolean;
  readonly waitingReveal: object | null;
}) {
  const gt = useGT();
  const name = props.section?.name ?? "Unsorted";
  const collapsed = props.collapsed;
  const id = projectSectionDropId(props.project, props.section?.id ?? null);
  const { setNodeRef, isOver } = useDroppable({ id, disabled: !props.canUpdate });
  const sectionRef = useRef<HTMLLIElement | null>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const lastWaitingRevealRef = useRef<object | null>(null);
  const lastSectionRevealRef = useRef<object | null>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- One-shot scroll only when the user explicitly clicked a Waiting group item.
  useLayoutEffect(() => {
    if (!props.waitingReveal || lastWaitingRevealRef.current === props.waitingReveal) return;
    lastWaitingRevealRef.current = props.waitingReveal;
    headerRef.current?.scrollIntoView({ block: "start" });
  }, [props.waitingReveal]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- One-shot scroll ONLY when the user explicitly clicked "Show in sidebar", "Go to section" or a section search result.
  useLayoutEffect(() => {
    // Going to a chat names its row; the sidebar centers that row itself.
    if (!props.reveal || props.revealScroll !== true || props.reveal.rowThreadKey) return;
    if (lastSectionRevealRef.current === props.reveal) return;
    lastSectionRevealRef.current = props.reveal;
    const container = sectionRef.current;
    if (!container) return;
    const targetRow = props.reveal.threadId
      ? container.querySelector<HTMLElement>(
          `[data-thread-item="${CSS.escape(
            scopedThreadKey(scopeThreadRef(props.reveal.environmentId, props.reveal.threadId)),
          )}"]`,
        )
      : null;
    if (targetRow) targetRow.scrollIntoView({ block: "center" });
    else container.scrollIntoView({ block: "start" });
  }, [props.reveal, props.revealScroll]);
  const {
    setNodeRef: setDragNodeRef,
    transform,
    attributes,
    listeners,
  } = useDraggable({
    id,
    disabled: !props.canUpdate || props.section === null,
    data: { sectionDrag: { project: props.project, sectionId: props.section?.id } },
  });
  const count = (
    <span
      data-waiting-mark={props.waiting > 0 || undefined}
      className={cn(
        "text-3xs tabular-nums",
        props.waiting > 0 &&
          "rounded-sm bg-warning/15 font-semibold text-warning-foreground ring-2 ring-warning/15",
      )}
    >
      {props.waiting || props.count}
    </span>
  );
  const newChat = props.onNewThread ? (
    <div className="pb-1 pl-8">
      <Button
        size="xs"
        variant="ghost-muted"
        aria-label={`New chat in ${name}`}
        onClick={props.onNewThread}
      >
        <PlusIcon aria-hidden /> New chat
      </Button>
    </div>
  ) : null;
  return (
    <li
      ref={(node) => {
        sectionRef.current = node;
        setNodeRef(node);
      }}
      style={
        transform
          ? {
              transform: `translate3d(0, ${transform.y}px, 0)`,
              position: "relative",
              zIndex: 1,
            }
          : undefined
      }
      data-project-section={props.section?.id ?? "unsorted"}
      className={cn(
        "rounded-md",
        props.section && "pb-1",
        isOver && "bg-primary/10 ring-1 ring-primary/40",
      )}
    >
      {props.renderProjectHeader ? (
        <div ref={headerRef}>
          {props.renderProjectHeader(
            props.showUnsortedToggle ? (
              <Button
                size="micro"
                variant="ghost-muted"
                aria-label={collapsed ? gt`Expand Unsorted section` : gt`Collapse Unsorted section`}
                aria-expanded={!collapsed}
                onClick={props.onToggle}
                disabled={!props.canUpdate}
              >
                <span
                  data-section-unread={props.unread || undefined}
                  className={cn(props.unread && "font-semibold text-sidebar-foreground")}
                >
                  <T>Unsorted</T>
                </span>
                {props.hasActiveThread ? (
                  <span
                    data-section-contains-active="true"
                    aria-label={gt`Contains open chat`}
                    className="size-1.5 shrink-0 rounded-full bg-primary"
                  />
                ) : null}
                {count}
                <ChevronDownIcon
                  aria-hidden
                  className={cn("size-3 shrink-0", collapsed && "-rotate-90")}
                />
              </Button>
            ) : null,
          )}
        </div>
      ) : (
        <div
          ref={(node) => {
            headerRef.current = node;
            setDragNodeRef(node);
          }}
          className="group/section-header flex min-h-8 items-center gap-1 px-1"
        >
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={`${collapsed ? "Expand" : "Collapse"} ${name} section`}
            aria-expanded={!collapsed}
            onClick={props.onToggle}
            disabled={!props.canUpdate}
          >
            <ChevronDownIcon
              aria-hidden
              className={cn("size-3 shrink-0", collapsed && "-rotate-90")}
            />
          </Button>
          <button
            {...(props.section && props.canUpdate ? attributes : undefined)}
            {...listeners}
            type="button"
            data-sidebar-row={id}
            aria-label={`${name} section`}
            onClick={props.section ? props.onOpen : props.onToggle}
            className="flex min-w-0 flex-1 items-center gap-1.5 rounded px-1 py-1 text-left text-xs font-medium text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
          >
            <span
              data-section-unread={props.unread || undefined}
              className={cn(
                "min-w-0 flex-1 truncate",
                props.unread && "font-semibold text-sidebar-foreground",
              )}
            >
              {name}
            </span>
            {props.hasActiveThread ? (
              <span
                data-section-contains-active="true"
                aria-label={gt`Contains open chat`}
                className="size-1.5 shrink-0 rounded-full bg-primary"
              />
            ) : null}
            {count}
          </button>
          {props.section ? (
            <div
              data-section-actions
              className="hidden shrink-0 items-center gap-1 group-hover/section-header:flex group-focus-within/section-header:flex has-[[data-popup-open]]:flex pointer-coarse:flex"
            >
              {props.connectClient ? (
                <SeeInConnectButton
                  client={props.connectClient}
                  compact
                  onOpen={() =>
                    trackLocalActivity({
                      ev: "sidebar_button",
                      target: "connect_link",
                      ...(props.section ? { sectionId: props.section.id, sectionName: name } : {}),
                    })
                  }
                />
              ) : null}
              <Button
                size="icon-xs"
                variant="ghost-muted"
                aria-label={`About ${name} section`}
                onClick={props.onOpen}
              >
                <InfoIcon aria-hidden />
              </Button>
              <Menu>
                <MenuTrigger
                  render={
                    <Button
                      size="icon-xs"
                      variant="ghost-muted"
                      aria-label={`Manage ${name} section`}
                    />
                  }
                >
                  <MoreHorizontalIcon aria-hidden />
                </MenuTrigger>
                <MenuPopup align="end">
                  <MenuItem onClick={props.onUsage}>
                    <T>Usage by client</T>
                  </MenuItem>
                  {props.onScheduledTasks ? (
                    <MenuItem onClick={props.onScheduledTasks}>
                      <Clock3Icon aria-hidden /> Scheduled tasks
                    </MenuItem>
                  ) : null}
                  {props.onMakeSchedule ? (
                    <MenuItem disabled={!props.canMakeSchedule} onClick={props.onMakeSchedule}>
                      <PlusIcon aria-hidden /> Make schedule
                    </MenuItem>
                  ) : null}
                  {props.onScheduledTasks || props.onMakeSchedule ? <MenuSeparator /> : null}
                  <MenuItem disabled={!props.canUpdate} onClick={props.onRename}>
                    Rename section
                  </MenuItem>
                  {props.onCreateChild ? (
                    <MenuItem disabled={!props.canUpdate} onClick={props.onCreateChild}>
                      Create child section
                    </MenuItem>
                  ) : null}
                  <MenuItem
                    disabled={!props.canUpdate || props.first}
                    onClick={() => props.onReorder(-1)}
                  >
                    Move section up
                  </MenuItem>
                  <MenuItem
                    disabled={!props.canUpdate || props.last}
                    onClick={() => props.onReorder(1)}
                  >
                    Move section down
                  </MenuItem>
                  <MenuItem
                    disabled={!props.canUpdate}
                    variant="destructive"
                    onClick={props.onDelete}
                  >
                    Delete section
                  </MenuItem>
                </MenuPopup>
              </Menu>
            </div>
          ) : null}
        </div>
      )}
      {props.section ? newChat : null}
      {!collapsed && (props.section || props.showUnsortedToggle) ? (
        <ul role="presentation" className="flex min-h-3 flex-col gap-px">
          {props.children}
        </ul>
      ) : null}
      {props.section ? null : newChat}
    </li>
  );
}

type Editor = {
  readonly project: EnvironmentProject;
  readonly section: ProjectSection | null;
  readonly deleting: boolean;
  readonly parentSectionId?: string;
};

export function SidebarProjectSections(props: SidebarProjectSectionsProps) {
  const navigate = useNavigate();
  const available = Boolean(props.onOpenSpoken);
  const localLastVisitedAtById = useUiStateStore((state) => state.threadLastVisitedAtById);
  const isUnread = (thread: EnvironmentThreadShell) => {
    const lastVisitedAt = resolveThreadLastVisitedAt(
      thread.lastVisitedAt,
      localLastVisitedAtById[scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id))],
    );
    return (
      hasUnseenCompletion({ latestRun: thread.latestRun, lastVisitedAt }) &&
      resolveThreadListRowStatus(thread) === "ready"
    );
  };
  const [editor, setEditor] = useState<Editor | null>(null);
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sectionLinkTarget = useSectionLinkStore((state) => state.target);
  const sectionLinkShouldScroll = useSectionLinkStore((state) => state.shouldScroll);
  const shouldScrollLinkedSection =
    sectionLinkTarget !== null && props.linkedSection === sectionLinkTarget
      ? sectionLinkShouldScroll
      : true;
  const [expandedSettled, setExpandedSettled] = useState<ReadonlySet<string>>(new Set());
  // Sections expanded in place when the user clicks "New chat" inside a collapsed section (no scroll jump).
  const [inPlaceExpanded, setInPlaceExpanded] = useState<ReadonlySet<string>>(new Set());
  const [localWorkExpanded, setLocalWorkExpanded] = useState(false);
  const workExpanded = props.workExpanded ?? localWorkExpanded;
  const [tidyUpDismissedAtMs, setTidyUpDismissedAtMs] = useState<number | null>(() =>
    readTidyUpDismissedAtMs(),
  );
  const waiting = resolveWaitingOnYou(props.projects, props.threads, props.isSettled);
  const tidyUpCandidates =
    props.onSettleTidyUp && props.onUndoTidyUp
      ? selectTidyUpCandidates({
          projects: props.projects,
          threads: props.threads,
          localLastVisitedAtById,
          routeThreadKey: props.routeThreadKey,
          isSettled: props.isSettled,
        })
      : [];
  const showTidyUp =
    props.onSettleTidyUp !== undefined &&
    props.onUndoTidyUp !== undefined &&
    canShowTidyUpPrompt({
      candidateCount: tidyUpCandidates.length,
      hasActiveWork: props.hasActiveWork === true,
      hasWaitingOnYou: waiting.length > 0,
      suppressed: props.tidyUpSuppressed === true || editor !== null,
      dismissedAtMs: tidyUpDismissedAtMs,
    });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the Spoken route reads this sidebar's filtered waiting list.
  useLayoutEffect(() => {
    if (!available) return;
    useSpokenWaiting.setState({ entries: waiting });
    return () => {
      useSpokenWaiting.setState({ entries: [] });
    };
  }, [available, waiting]);
  const byThread = new Map(waiting.map((entry) => [entry.thread, entry]));
  const [revealed, setRevealed] = useState<{ id: string } | null>(null);
  const revealWaiting = (entry: WaitingOnYouEntry) => {
    const project = props.projects.find(
      (p) => p.environmentId === entry.thread.environmentId && p.id === entry.thread.projectId,
    )!;
    const ref = scopeProjectRef(project.environmentId, project.id);
    const sections = project.sections ?? [];
    const parentId = sections.find((section) => section.id === entry.sectionId)?.parentSectionId;
    const expand = (section: ProjectSection) =>
      section.collapsed && (section.id === entry.sectionId || section.id === parentId);
    const unsorted = entry.sectionId === null && project.unsortedSectionCollapsed;
    if (props.canUpdate(ref) && (unsorted || sections.some(expand))) {
      void props.onUpdate(
        ref,
        sections.map((section) => (expand(section) ? { ...section, collapsed: false } : section)),
        unsorted ? false : undefined,
      );
    }
    setRevealed({ id: projectSectionDropId(ref, entry.sectionId) });
  };
  const startEdit = (
    project: EnvironmentProject,
    section: ProjectSection | null,
    deleting = false,
    parentSectionId?: string,
  ) => {
    setEditor({ project, section, deleting, ...(parentSectionId ? { parentSectionId } : {}) });
    setName(section?.name ?? "");
    setError(null);
  };
  const save = async () => {
    if (editor === null || saving) return;
    const project = props.projects.find(
      (candidate) =>
        candidate.environmentId === editor.project.environmentId &&
        candidate.id === editor.project.id,
    );
    if (!project) return;
    const sections = project.sections ?? [];
    const trimmed = name.trim();
    if (
      !editor.deleting &&
      (!trimmed ||
        sections.some(
          (section) =>
            section.id !== editor.section?.id &&
            section.parentSectionId ===
              (editor.section?.parentSectionId ?? editor.parentSectionId) &&
            section.name.toLocaleLowerCase() === trimmed.toLocaleLowerCase(),
        ))
    ) {
      setError(trimmed ? "A section with that name already exists." : "Enter a section name.");
      return;
    }
    const next = editor.deleting
      ? sections
          .filter((section) => section.id !== editor.section?.id)
          .map((section) =>
            section.parentSectionId === editor.section?.id
              ? { ...section, parentSectionId: undefined }
              : section,
          )
      : editor.section
        ? sections.map((section) =>
            section.id === editor.section?.id ? { ...section, name: trimmed } : section,
          )
        : [
            ...sections,
            {
              id: randomUUID(),
              name: trimmed,
              collapsed: false,
              ...(editor.parentSectionId ? { parentSectionId: editor.parentSectionId } : {}),
            },
          ];
    setSaving(true);
    const saved = await props.onUpdate(scopeProjectRef(project.environmentId, project.id), next);
    setSaving(false);
    if (saved) setEditor(null);
  };
  return (
    <>
      <SidebarWaitingGroup
        onOpenSpoken={props.onOpenSpoken}
        entries={waiting}
        onReveal={revealWaiting}
      />
      {props.onSettleTidyUp && props.onUndoTidyUp ? (
        <SidebarTidyUpPrompt
          candidates={tidyUpCandidates}
          canShow={showTidyUp}
          onSettle={props.onSettleTidyUp}
          onUndo={props.onUndoTidyUp}
          onDismissed={setTidyUpDismissedAtMs}
        />
      ) : null}
      {(props.workThreads?.length ?? 0) > 0 ? (
        <li className="pt-2" data-otis-work-group>
          <Button
            size="sm"
            variant="ghost-muted"
            aria-expanded={workExpanded}
            onClick={() => {
              trackLocalActivity({ ev: "sidebar_button", target: "otis_work" });
              setLocalWorkExpanded(!workExpanded);
              props.onWorkExpandedChange?.(!workExpanded);
            }}
          >
            Otis work ({props.workThreads!.length})
          </Button>
          {workExpanded ? (
            <ul role="presentation">
              {props.workThreads!.map((thread) =>
                props.renderThread(thread, "otis-work-visual-group"),
              )}
            </ul>
          ) : null}
        </li>
      ) : null}
      {props.projects.map((project) => {
        const projectRef = scopeProjectRef(project.environmentId, project.id);
        const projectThreads = props.threads.filter(
          (thread) =>
            thread.environmentId === project.environmentId && thread.projectId === project.id,
        );
        const sections = sortProjectSections(
          project.sections ?? [],
          projectThreads,
          project.sectionSortOrder,
        );
        const [unsorted, ...groups] = groupThreadsIntoSections(
          sections,
          projectThreads,
          project.unsortedSectionCollapsed ?? false,
          props.nativeSourceOnly ?? false,
        );
        const canUpdate = props.canUpdate(projectRef);
        const waitingBySection = countWaitingBySection(project, waiting);
        const renderGroup = (group: typeof unsorted | (typeof groups)[number]): ReactNode => {
          if (group.name === "Otis work") return null;
          const section =
            group.id === null ? null : sections.find((entry) => entry.id === group.id)!;
          const children = section
            ? groups.filter(
                (entry) =>
                  entry.id !== null &&
                  "parentSectionId" in entry &&
                  entry.parentSectionId === section.id,
              )
            : [];
          const siblings = sections.filter(
            (entry) => entry.parentSectionId === section?.parentSectionId,
          );
          const siblingIndex = siblings.findIndex((entry) => entry.id === section?.id);
          const parent = projectSectionDropId(projectRef, group.id);
          const sectionActivity = section
            ? { sectionId: section.id, sectionName: section.name }
            : {};
          const drafts = props.drafts?.get(parent) ?? [];
          const isSettled =
            props.isSettled ??
            ((thread: EnvironmentThreadShell) => thread.settledOverride === "settled");
          const settled = group.threads.filter(isSettled);
          const active = group.threads.filter((thread) => !isSettled(thread));
          const ordered =
            section && drafts.length > 0
              ? sortSectionThreads(section, [...active, ...drafts])
              : active;
          const sectionRows = ordered;
          const reveal = revealed?.id === parent ? revealed : null;
          const revealChild = children.some(
            (child) => projectSectionDropId(projectRef, child.id) === revealed?.id,
          );

          const containsOpenThread =
            props.routeThreadKey != null &&
            (active.some(
              (thread) =>
                scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)) ===
                props.routeThreadKey,
            ) ||
              settled.some(
                (thread) =>
                  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)) ===
                  props.routeThreadKey,
              ) ||
              drafts.some(
                (draft) =>
                  scopedThreadKey(scopeThreadRef(project.environmentId, draft.id)) ===
                  props.routeThreadKey,
              ));
          const containsOpenChild =
            props.routeThreadKey != null &&
            children.some((child) =>
              child.threads.some(
                (thread) =>
                  scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)) ===
                  props.routeThreadKey,
              ),
            );
          const linked =
            props.linkedSection?.environmentId === project.environmentId &&
            props.linkedSection.projectId === project.id &&
            (props.linkedSection.sectionId === group.id ||
              (group.id !== null && props.linkedSection.parentSectionId === group.id));
          // Never auto-expand collapsed sections or Settled lists on route change; only explicit
          // user actions ("Show in sidebar", "Go to section", clicking Waiting, or New chat in place) expand them.
          const showSettled =
            expandedSettled.has(parent) ||
            (linked &&
              settled.some(
                (thread) =>
                  thread.id === props.linkedSection?.threadId ||
                  thread.id === props.linkedSection?.rootThreadId,
              ));
          const expandedInPlace =
            inPlaceExpanded.has(parent) ||
            children.some((child) =>
              inPlaceExpanded.has(projectSectionDropId(projectRef, child.id)),
            );
          const collapsed =
            linked || reveal || revealChild || expandedInPlace ? false : group.collapsed;
          return (
            <SectionGroup
              key={group.id ?? "unsorted"}
              project={projectRef}
              section={section}
              {...(section === null ? { renderProjectHeader } : {})}
              showUnsortedToggle={section === null && group.threads.length > 0}
              connectClient={
                section ? connectClientForSection(project.sections ?? [], section.id) : null
              }
              canUpdate={canUpdate}
              canMakeSchedule={props.canMakeSchedule?.(projectRef) ?? false}
              onScheduledTasks={
                props.onScheduledTasks
                  ? () => props.onScheduledTasks?.(projectRef, group.id)
                  : undefined
              }
              onMakeSchedule={
                props.onMakeSchedule
                  ? () => props.onMakeSchedule?.(projectRef, group.id)
                  : undefined
              }
              count={
                sectionRows.length +
                children.reduce(
                  (count, entry) =>
                    count +
                    entry.threads.filter((thread) => !isSettled(thread)).length +
                    (props.drafts?.get(projectSectionDropId(projectRef, entry.id))?.length ?? 0),
                  0,
                )
              }
              waiting={waitingBySection.get(group.id) ?? 0}
              unread={
                collapsed &&
                (group.threads.some(isUnread) ||
                  children.some((child) => child.threads.some(isUnread)))
              }
              hasActiveThread={collapsed && (containsOpenThread || containsOpenChild)}
              reveal={
                linked && props.linkedSection?.sectionId === group.id ? props.linkedSection : null
              }
              revealScroll={shouldScrollLinkedSection}
              waitingReveal={reveal}
              collapsed={collapsed}
              first={siblingIndex === 0}
              last={siblingIndex === siblings.length - 1}
              onUsage={() => {
                if (section)
                  void navigate({
                    to: "/usage",
                    search: {
                      clients: true,
                      environmentId: project.environmentId,
                      projectId: project.id,
                      sectionId: section.id,
                    },
                  });
              }}
              onOpen={() => {
                if (section) {
                  trackLocalActivity({ ev: "section_panel_open", ...sectionActivity });
                  props.onOpenSection(projectRef, section);
                }
              }}
              onNewThread={
                props.onNewThread
                  ? () => {
                      if (
                        section &&
                        (group.collapsed ||
                          sections.some(
                            (entry) => entry.id === section.parentSectionId && entry.collapsed,
                          ))
                      ) {
                        // Expand in place so the draft row appears right below the button without scrolling.
                        setInPlaceExpanded((previous) => {
                          const next = new Set(previous);
                          next.add(parent);
                          return next;
                        });
                      }
                      trackLocalActivity({ ev: "section_new_chat", ...sectionActivity });
                      props.onNewThread?.(projectRef, group.id);
                    }
                  : undefined
              }
              onCreateChild={
                section && !section.parentSectionId && props.canNest?.(projectRef)
                  ? () => startEdit(project, null, false, section.id)
                  : undefined
              }
              onToggle={() => {
                const forcedOpen = linked || reveal || revealChild || expandedInPlace;
                trackLocalActivity({
                  ev: "section_toggle",
                  collapsed: forcedOpen ? true : !group.collapsed,
                  ...sectionActivity,
                });
                void props
                  .onUpdate(
                    projectRef,
                    section
                      ? sections.map((candidate) =>
                          candidate.id === section.id
                            ? {
                                ...candidate,
                                collapsed: forcedOpen ? true : !candidate.collapsed,
                              }
                            : candidate,
                        )
                      : sections,
                    section ? undefined : forcedOpen ? true : !group.collapsed,
                  )
                  .then((saved) => {
                    if (saved && (reveal || revealChild)) setRevealed(null);
                    if (saved && expandedInPlace) {
                      setInPlaceExpanded((previous) => {
                        const next = new Set(previous);
                        next.delete(parent);
                        return next;
                      });
                    }
                    if (saved && linked) {
                      useSectionLinkStore.setState({ target: null, shouldScroll: false });
                      props.onLinkedSectionFolded?.();
                    }
                  });
              }}
              onRename={() => startEdit(project, section)}
              onDelete={() => startEdit(project, section, true)}
              onReorder={(direction) => {
                if (section)
                  void props.onUpdate(
                    projectRef,
                    pinProjectSection(sections, section.id, siblings[siblingIndex + direction]!.id),
                    undefined,
                    "manual",
                  );
              }}
            >
              {sectionRows.map((row) =>
                "draftId" in row
                  ? props.renderDraft?.(row)
                  : props.renderThread(row, parent, byThread.get(row)),
              )}
              {settled.length > 0 ? (
                <li className="px-2">
                  <Button
                    size="xs"
                    variant="ghost-muted"
                    aria-expanded={showSettled}
                    onClick={() =>
                      setExpandedSettled((previous) => {
                        const next = new Set(previous);
                        if (next.has(parent)) next.delete(parent);
                        else next.add(parent);
                        return next;
                      })
                    }
                  >
                    Settled ({settled.length})
                  </Button>
                  {showSettled ? (
                    <ul role="presentation">
                      {settled.map((thread) => props.renderThread(thread, parent))}
                    </ul>
                  ) : null}
                </li>
              ) : null}
              {children.length ? (
                <li role="presentation" className="ml-3 border-l border-sidebar-border pl-1">
                  <ul role="presentation">{children.map(renderGroup)}</ul>
                </li>
              ) : null}
            </SectionGroup>
          );
        };
        const renderProjectHeader = (toggle: ReactNode) => (
          <div className="flex items-center gap-1 px-2 pb-1">
            <span className="min-w-0 flex-1 truncate text-sm font-medium text-sidebar-foreground">
              {project.title}
            </span>
            {toggle}
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    aria-label={`Manage ${project.title} project`}
                  />
                }
              >
                <MoreHorizontalIcon aria-hidden />
              </MenuTrigger>
              <MenuPopup align="end">
                <MenuRadioGroup
                  value={project.sectionSortOrder === "alphabetical" ? "alphabetical" : "manual"}
                >
                  {(
                    [
                      ["manual", "My order (default)"],
                      ["alphabetical", "Alphabetical"],
                    ] as const
                  ).map(([mode, label]) => (
                    <MenuRadioItem
                      key={mode}
                      value={mode}
                      closeOnClick
                      disabled={!canUpdate}
                      onClick={() => {
                        trackLocalActivity({ ev: "section_sort", target: mode });
                        void props.onUpdate(projectRef, project.sections ?? [], undefined, mode);
                      }}
                    >
                      {label}
                    </MenuRadioItem>
                  ))}
                </MenuRadioGroup>
                <MenuItem
                  disabled={!canUpdate}
                  onClick={() => {
                    trackLocalActivity({ ev: "section_sort", target: "manual" });
                    void props.onUpdate(
                      projectRef,
                      (project.sections ?? []).map(
                        ({ sidebarOrder: _order, ...section }) => section,
                      ),
                      undefined,
                      "manual",
                    );
                  }}
                >
                  Reset section order
                </MenuItem>
                {props.onScheduledTasks || props.onMakeSchedule ? <MenuSeparator /> : null}
                {props.onScheduledTasks ? (
                  <MenuItem onClick={() => props.onScheduledTasks?.(projectRef)}>
                    <Clock3Icon aria-hidden /> Scheduled tasks
                  </MenuItem>
                ) : null}
                {props.onMakeSchedule ? (
                  <MenuItem
                    disabled={!props.canMakeSchedule?.(projectRef)}
                    onClick={() => props.onMakeSchedule?.(projectRef)}
                  >
                    <PlusIcon aria-hidden /> Make schedule
                  </MenuItem>
                ) : null}
              </MenuPopup>
            </Menu>
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={`Create section in ${project.title}`}
              disabled={!canUpdate}
              onClick={() => startEdit(project, null)}
            >
              <PlusIcon aria-hidden />
            </Button>
          </div>
        );
        return (
          <li key={`${project.environmentId}:${project.id}`} className="pt-2">
            <ul role="presentation" className="flex flex-col gap-px">
              {renderGroup(unsorted)}
              {groups
                .filter((group) => !("parentSectionId" in group) || !group.parentSectionId)
                .map(renderGroup)}
            </ul>
          </li>
        );
      })}
      <Dialog
        open={editor !== null}
        onOpenChange={(open) => {
          if (!open && !saving) setEditor(null);
        }}
      >
        <DialogPopup>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <DialogHeader>
              <DialogTitle>
                {editor?.deleting
                  ? "Delete section?"
                  : editor?.section
                    ? "Rename section"
                    : "Create section"}
              </DialogTitle>
              <DialogDescription>
                {editor?.deleting
                  ? `Chats in ${editor.section?.name} will move to Unsorted. Child sections become top-level sections. No chats will be deleted.`
                  : "Group chats within this project. Changes appear on every connected device."}
              </DialogDescription>
            </DialogHeader>
            {!editor?.deleting ? (
              <div className="px-6 pb-4">
                <Input
                  aria-label="Section name"
                  autoFocus
                  maxLength={100}
                  value={name}
                  disabled={saving}
                  onChange={(event) => setName(event.target.value)}
                />
                {error ? (
                  <p role="alert" className="mt-2 text-xs text-error">
                    {error}
                  </p>
                ) : null}
              </div>
            ) : null}
            <DialogFooter>
              <DialogClose render={<Button variant="outline" disabled={saving} />}>
                Cancel
              </DialogClose>
              <Button
                type="submit"
                variant={editor?.deleting ? "destructive" : "default"}
                disabled={saving}
              >
                {saving ? "Saving…" : editor?.deleting ? "Delete section" : "Save section"}
              </Button>
            </DialogFooter>
          </form>
        </DialogPopup>
      </Dialog>
    </>
  );
}
