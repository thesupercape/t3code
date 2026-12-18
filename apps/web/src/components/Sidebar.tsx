import { dropPaneDrag, endPaneDrag, movePaneDrag } from "../chatPaneDrag";
import { resolveThreadOpenRoute } from "../lib/sideChatPane";
import { ORLA_THREAD_ID, OTIS_THREAD_ID } from "@t3tools/contracts";
import { OtisButton } from "./otis/OtisButton";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { type M, msg, T, useGT, useMessages, plural, part } from "gt-react";
import { useSearchQueryHistoryStore } from "../searchQueryHistoryStore";
import { attachSidebarTree } from "../lib/sidebarTree";
import { useArchivedThreadSnapshots } from "../lib/archivedThreadsState";
import { trackLocalActivity, type ActivitySource } from "../lib/usageActivityTracker";
import { EnvironmentId, type ScopedProjectRef } from "@t3tools/contracts";
import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import {
  dropThreadContext,
  endThreadContextDrag,
  moveThreadContextDrag as moveThreadContextDragGhost,
} from "./chat/threadContextDrag";
import { discardComposerDraft } from "../lib/discardComposerDraft";
import { requestCustomSnooze } from "./customSnoozeDialogStore";
import { useAtomValue } from "@effect/atom-react";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import * as Schema from "effect/Schema";
import {
  DndContext,
  pointerWithin,
  useSensor,
  useSensors,
  type AutoScrollOptions,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
  type Modifier,
} from "@dnd-kit/core";
import { SortableContext } from "@dnd-kit/sortable";
import { restrictToFirstScrollableAncestor, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  canSnooze,
  effectiveSnoozed,
  threadWokeAt,
} from "@t3tools/client-runtime/state/thread-settled";
import {
  asLaunchingThread,
  createInboxReturnTracker,
  inboxActiveOrder,
  isThreadWorking,
} from "@t3tools/client-runtime/state/thread-inbox";
import {
  deriveThreadListShelves,
  partitionThreadList,
  PROJECT_FOLDER_PREVIEW_COUNT,
  resolveOlderSettledScopes,
  searchThreadList,
  THREAD_LIST_SETTLED_INITIAL_COUNT,
  THREAD_LIST_SETTLED_PAGE_COUNT,
} from "@t3tools/client-runtime/state/thread-list";
import { activeSortKeys, sortSettledThreads } from "@t3tools/client-runtime/state/thread-sort";
import { threadGroups } from "@t3tools/client-runtime/state/thread-groups";
import {
  filterSearchableThreads,
  groupProjectIdsByEnvironment,
  nextShownOrder,
  threadSearchMatchKey,
  threadSearchSubject,
  type ShownOrder,
} from "@t3tools/client-runtime/state/thread-search";
import { foldSearchQuery, rankMessageMatches } from "@t3tools/shared/paletteSearch";
import { findForMessageMatch, openThreadFindOnQuery } from "./chat/threadFindStore";
import {
  presentThreadShell,
  threadRuntimeCanArchive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import {
  parseScopedThreadKey,
  scopeProjectRef,
  scopeThreadRef,
  scopedThreadKey,
} from "@t3tools/client-runtime/environment";
import {
  AuthOrchestrationOperateScope,
  type ContextMenuSource,
  type ScopedThreadRef,
  type ThreadGroup,
  ThreadId,
} from "@t3tools/contracts";
import { resolveListedAncestorThreadRef } from "@t3tools/client-runtime/state/threads";

import {
  ArrowUpLeftIcon,
  Clock3Icon,
  ChevronDownIcon,
  LocateFixedIcon,
  ServerIcon,
  FolderIcon,
  PlusIcon,
} from "lucide-react";
import { markDirectSidebarClick } from "../lib/goToReturnStore";
import { observeResize } from "../lib/observeResize";
import { revealThreadSection } from "../revealThreadSection";
import {
  Fragment,
  memo,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type ReactNode,
} from "react";
import { flushSync } from "react-dom";
import { type AnyRouter, type HistoryState, useMatches, useRouter } from "@tanstack/react-router";

import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import { isElectron } from "../env";
import { groupIconColor } from "../projectIconColors";
import {
  resolveShortcutCommand,
  shortcutLabelForCommand,
  threadJumpCommandForIndex,
  threadJumpIndexFromCommand,
  threadTraversalDirectionFromCommand,
} from "../keybindings";
import { isModelPickerOpen } from "../modelPickerVisibility";
import { isMacPlatform } from "~/lib/utils";
import { readLocalApi } from "../localApi";
import { configuredHostedAppUrl } from "../hostedPairing";
import { useSidebarPendingFileDropStore } from "../sidebarPendingFileDropStore";
import { SidebarFolderDrop } from "./sidebar/SidebarFolderDrop";
import {
  isSubfolderOfRepositoryGroup,
  pickableProjectGroups,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import {
  buildSidebarProjectPickerEntries,
  projectGroupsSpanEnvironments,
  resolveSidebarProjectScope,
  getSidebarProjectSettingsKey,
  type SidebarProjectSnapshot,
} from "../sidebarProjectGrouping";
import { resolveProjectExpanded, useUiStateStore } from "../uiStateStore";
import {
  getThreadKeysToDeselectAfterDelete,
  useThreadSelectionStore,
} from "../threadSelectionStore";
import {
  canTurnThreadIntoProject,
  useMarkThreadVisited,
  useThreadActions,
} from "../hooks/useThreadActions";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useEnvironmentSwitch } from "../hooks/useEnvironmentSwitch";
import { useSidebarEnvironmentScope } from "../hooks/useSidebarEnvironmentScope";
import { useProjectPin } from "../hooks/useProjectGroupUpdate";
import { useSidebarProjectGroups } from "../hooks/useSidebarProjectGroups";
import { isCommandPaletteOpen, openCommandPalette } from "../commandPaletteBus";
import { registerAdvanceToNextThread } from "../advanceToNextThread";
import { registerSettleAndAdvance, registerSnoozeAndAdvance } from "../settleAndAdvance";
import { resolveThreadActionProjectRef, startNewThreadFromContext } from "../lib/chatThreadActions";
import { useClientSettings } from "../hooks/useSettings";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { useLocalStorage } from "../hooks/useLocalStorage";
import {
  recordLocalActivityNavigation,
  useLocalActivityNavigation,
} from "../hooks/useLocalActivityNavigation";
import {
  useEnvironmentIdentities,
  useConnectedEnvironmentIds,
  useEnvironmentMachines,
  usePrimaryEnvironmentId,
} from "../state/environments";
import {
  readArchivedRemoval,
  readProjects,
  readThreadShell,
  useAllEnvironmentProjectSnapshotsReady,
  useDelegatedUnderParent,
  useProjects,
  useServerConfigs,
  useQuietThreadShells,
  useSectionThreadShells,
  readEnvironmentThreadGroupsEnabled,
} from "../state/entities";
import { environmentPresentations } from "../state/presentation";
import { liveShellEnvironmentIdsAtom } from "../state/shell";
import { primaryServerKeybindingsAtom, serverEnvironment } from "../state/server";
import { environmentAtomList, environmentIdsKey } from "../state/environmentAtomList";
import {
  environmentProjects,
  projectEnvironment,
  projectIconFallbacksByKeyAtom,
} from "../state/projects";
import { threadEnvironment } from "../state/threads";
import { useOlderSettledShelf, useOlderSettledShelfGrowth } from "../state/olderSettledShelf";
import { useThreadSearch } from "../state/queries";
import { threadTriagePermitted, useOrchestrationCommand } from "../state/use-orchestration-command";
import {
  readEnvironmentScope,
  useEnvironmentScope,
  useEnvironmentsWithScope,
} from "../state/session";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { canShareWithGuestAtom } from "./chat/guestShareAvailability";
import { openGuestShareDialog } from "./chat/guestShareDialogState";
import { threadCanStartHandoff } from "@t3tools/client-runtime/state/peerLinks";
import { canMoveThreadWorkspace, openThreadWorkspaceDialog } from "../state/threadWorkspace";
import { openThreadHandoffDialog, readCanMoveThreads } from "../state/threadHandoff";
import {
  buildThreadRouteParams,
  isThreadRoutePathname,
  resolveActiveThreadRouteRef,
  resolveThreadRouteTarget,
} from "../threadRoutes";
import type { WaitingOnYouEntry } from "./sidebar/waitingOnYou.logic";
import type { SidebarThreadSummary } from "../types";
import { resolveSidebarRowLayout } from "./sidebar/sidebarRowLayout";
import { cn } from "~/lib/utils";
import {
  buildDraftActionMenuItems,
  buildGroupMenuItems,
  buildSidebarThreadMenuItems,
  canMarkLatestRunUnread,
  joinMenuGroups,
  isThreadTriageAction,
  threadActionRequiresOperate,
} from "./threadActionMenu.logic";
import {
  closeThreadPopout,
  isThreadPoppedOut,
  threadPopoutsSupported,
  useWorkingThreadPopout,
} from "../threadPopoutStore";
import { popOutThread } from "../threadPopoutActions";
import {
  applySidebarThreadDrop,
  filterSidebarV2VisibleThreads,
  buildSidebarThreadTree,
  flattenSidebarThreadTree,
  groupSidebarThreadsByProject,
  sidebarFolderExpansionKeys,
  buildBulkTitleRegenerationContextMenuItem,
  buildBulkUnpinContextMenuItem,
  deleteSelectedThreadEntries,
  isSidebarNestedLinkClick,
  isTrailingDoubleClick,
  orderItemsByPreferredIds,
  planSidebarGroupMove,
  threadGroupDestinations,
  planSidebarThreadDrop,
  resolveAdjacentThreadId,
  resolveSidebarSweepKeys,
  resolveSidebarDropTarget,
  resolveSidebarDropVerb,
  resolveSidebarReorderableThreadKeys,
  shouldCreateNewThreadInCurrentProject,
  resolveScopedNewThreadProjectRef,
  shouldNavigateAfterThreadPark,
  sidebarListItemId,
  sidebarThreadKeyAtY,
  useSnoozeWakeClock,
  threadShortcutContext,
  useThreadJumpHintsVisible,
  type SidebarListItem,
  type SidebarSection,
  resolveSidebarRevealPath,
  resolveSidebarRowThreadId,
} from "./Sidebar.logic";
import {
  createSidebarCollisionDetection,
  createSidebarSortingStrategy,
  restrictBelowSidebarLabel,
  restrictCarriedRowsToScrollContent,
} from "./Sidebar.drag";
import { SidebarPointerSensor } from "./Sidebar.pointer";
import { createSidebarListMotion } from "./Sidebar.motion";
import { createSidebarShiftGuard } from "./Sidebar.shiftGuard";
import { pickSnoozePreset, resolveSnoozePresets, type SnoozePreset } from "./Sidebar.snooze";
import { deriveProviderEntriesByEnvironment } from "../providerInstances";
import { useStableCallback } from "../hooks/useStableCallback";
import {
  resolveSidebarRouteReveal,
  type SidebarRevealTarget,
  type SidebarRouteReveal,
  useActiveRowReveal,
  useNavigationReveal,
} from "./sidebar/routeReveal";
import { stackedThreadToast, toastManager } from "./ui/toast";
import { titleRegenerationToast } from "./threadTitleRegenerationToast";
import { copyThreadReference } from "../lib/copyThreadReference";
import { threadChipCopyTarget } from "@t3tools/client-runtime/thread-reference";
import { Button } from "./ui/button";
import { ComputerBadge } from "./ComputerBadge";
import { blockConfirmationShortcut, isInsideKeybindingCapture } from "../shortcuts/dispatcher";
import { SidebarContent, SidebarGroup, SidebarMenuButton, useSidebar } from "./ui/sidebar";
import { textDirection } from "../textDirection";
import {
  joinableGroups,
  openThreadGroupDialog,
  ungrouped,
  useSetThreadGroups,
} from "./ThreadGroupDialog";
import {
  outlineGroupId,
  outlineSection,
  SidebarThreadGroup,
  useSidebarOutlines,
} from "./sidebar/SidebarThreadGroup";
import { SidebarChromeFooter, SidebarChromeHeader } from "./sidebar/SidebarChrome";
import {
  SidebarChatTrailList,
  SidebarJustOpenedList,
  SidebarRecentFilters,
  SidebarRecentGroup,
  SidebarRecentToggle,
  type JustOpenedRow,
  type RecentViewTab,
} from "./sidebar/SidebarRecent";
import { SidebarChatMovedNotice } from "./sidebar/SidebarChatMovedNotice";
import {
  detectSidebarChatChanges,
  markUserChatAction,
  useChatTrailStore,
  type ChatTrailEntry,
  type ObservedThreadSnapshot,
  type RecentOpenedChat,
} from "./sidebar/chatTrailStore";
import { selectTidyUpCandidates } from "./sidebar/tidyUp.logic";
import { subscribeDocumentReturn } from "../lib/documentActivity";
import {
  canFollowUp,
  groupRecentThreads,
  isRecentDateScope,
  isRecentFinished,
  recentFollowUpCount,
} from "./sidebar/recentActivity.logic";
import { isSidebarUtilityPage } from "./sidebar/mainAppLocation";
import { onNavigationBlocked } from "../lib/navigationBlockers";
import { restoreFocusOnThreadReenter } from "../lib/terminalFocus";
import { SidebarThreadHeader } from "./sidebar/SidebarThreadHeader";
import { SidebarProjectScopeMenu } from "./sidebar/SidebarProjectScopeMenu";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "./ui/menu";
import { TooltipProvider } from "./ui/tooltip";
import {
  composerDraftHasUserContent,
  DraftId,
  useComposerDraftStore,
  usePromotingDraftThreadKeys,
} from "../composerDraftStore";
import { useComposerHandleContext } from "../composerHandleContext";
import { selectThreadTerminalUiState, useTerminalUiStateStore } from "../terminalUiStateStore";
import { useShownThreadRouteTarget } from "../hooks/useShownThreadRouteTarget";
import {
  SidebarSearchResultRow,
  SortableThreadRow,
  type SidebarProviderEntry,
  type SidebarSweepAction,
} from "./sidebar/SidebarThreadRow";
import {
  draftTerminalLabel,
  SidebarDraftBlock,
  SidebarSectionDraftRow,
  useDraftTerminalLabels,
  useSidebarDrafts,
} from "./sidebar/SidebarDraftBlock";
import {
  SidebarProjectFolderHeader,
  sidebarFolderRowId,
} from "./sidebar/SidebarProjectFolderHeader";
import {
  SidebarDragBoundary,
  SidebarSectionHeader,
  SidebarSectionPlaceholder,
} from "./sidebar/SidebarListMarkers";
import { useSpokenAvailable } from "../state/spoken";
import { SidebarWaitingGroup } from "./sidebar/SidebarWaitingGroup";
import { SidebarAnswerPopover } from "./sidebar/SidebarAnswerPopover";
import { SidebarProjectSections, type SectionDraft } from "./sidebar/SidebarProjectSections";
import { SectionPanel } from "./sections/SectionPanel";
import { revealSection, useSectionLinkStore } from "../sectionLinkStore";
import { Sheet, SheetPopup, SheetHeader, SheetTitle } from "./ui/sheet";
import { useRightPanelStore } from "../rightPanelStore";
import {
  buildMoveToSectionMenuItem,
  groupThreadsIntoSections,
  sortProjectSections,
  pinProjectSection,
  projectSectionDropId,
  isOtisWorkThread,
  isSectionHelperThread,
  resolveProjectSectionDrop,
  type ProjectSection,
} from "./sidebar/projectSections.logic";
import { reportProjectFailure } from "../hooks/useProjectGroupUpdate";

const sidebarSchedulePermissionsAtom = environmentAtomList(
  "web-sidebar-schedule-permissions",
  serverEnvironment.upsertScheduledTask.permissionAtom,
);

declare module "@tanstack/react-router" {
  interface HistoryState {
    sidebarFileDropId?: string;
  }
}

let nextFileDropNavigationId = 0;

function claimFileDropNavigationId() {
  nextFileDropNavigationId += 1;
  return `sidebar-file-drop-${nextFileDropNavigationId}`;
}

function sameSidebarProviderEntries(
  left: ReadonlyMap<string, SidebarProviderEntry>,
  right: ReadonlyMap<string, SidebarProviderEntry>,
): boolean {
  if (left.size !== right.size) return false;
  for (const [instanceId, entry] of right) {
    const other = left.get(instanceId);
    if (
      other === undefined ||
      other.driverKind !== entry.driverKind ||
      other.enabled !== entry.enabled ||
      other.displayName !== entry.displayName ||
      other.accentColor !== entry.accentColor ||
      other.acpRegistryAgentId !== entry.acpRegistryAgentId ||
      other.acpRegistryIconUrl !== entry.acpRegistryIconUrl ||
      other.models !== entry.models
    ) {
      return false;
    }
  }
  return true;
}

// Resolve providers per environment because default instance ids collide across environments.
export const sidebarProviderEntriesAtom = Atom.make((get) => {
  const providersByEnvironment = get(environmentPresentations.providersByEnvironmentAtom);
  const derived = deriveProviderEntriesByEnvironment(
    [...get(environmentPresentations.serverConfigsAtom)].map(
      ([environmentId, config]) =>
        [environmentId, providersByEnvironment.get(environmentId) ?? [], config.settings] as const,
    ),
  );
  const previous = Option.getOrNull(
    get.self<ReadonlyMap<string, ReadonlyMap<string, SidebarProviderEntry>>>(),
  );
  const next = new Map<string, ReadonlyMap<string, SidebarProviderEntry>>();
  let changed = previous === null || previous.size !== derived.size;
  for (const [environmentId, entries] of derived) {
    const prior = previous?.get(environmentId);
    if (prior !== undefined && sameSidebarProviderEntries(prior, entries)) {
      next.set(environmentId, prior);
    } else {
      next.set(environmentId, entries);
      changed = true;
    }
  }
  return !changed && previous !== null ? previous : next;
}).pipe(Atom.withLabel("sidebar-provider-entries"));

// Most sidebar renders, such as each environment's reconnect, leave a row's props unchanged.
const MemoSortableThreadRow = memo(SortableThreadRow);

// Rows call the strategy only while dragging, so between drags one fixed strategy keeps them still.
const IDLE_SORTING_STRATEGY = () => null;

// A new strategy changes SortableContext's value, which re-renders every row. React Compiler can't
// memoize one built in the sidebar body from the derived drag order, but it memoizes one built here.
const NULL_SORTING_STRATEGY = () => null;

function SidebarSortableContext({
  children,
  items,
  dragging,
  enabled,
  settledOrder,
  settledExpanded,
  settledVisibleCount,
  routeThreadKey,
  snoozedThreadCount,
  sectionLayoutEnabled,
  sortableIds,
}: Required<
  Omit<Parameters<typeof createSidebarSortingStrategy>[0], "cardHeight" | "slimHeight">
> & {
  dragging: boolean;
  children: ReactNode;
  sectionLayoutEnabled?: boolean;
  sortableIds?: string[] | undefined;
}) {
  const strategy = dragging
    ? createSidebarSortingStrategy({
        items,
        enabled,
        settledOrder,
        settledExpanded,
        settledVisibleCount,
        routeThreadKey,
        snoozedThreadCount,
      })
    : IDLE_SORTING_STRATEGY;
  const defaultIds = items.map(sidebarListItemId);
  return (
    <SortableContext
      items={sortableIds ?? defaultIds}
      strategy={sectionLayoutEnabled ? NULL_SORTING_STRATEGY : strategy}
    >
      {children}
    </SortableContext>
  );
}

const NO_THREAD_KEYS: readonly string[] = [];

// The listed threads with the given parents shown open, as a click on each would show them.
function withRevealedParents<T extends EnvironmentThreadShell>(
  list: readonly T[],
  expandKeys: readonly string[],
): readonly T[] {
  if (expandKeys.length === 0) return list;
  return list.map((thread) =>
    expandKeys.includes(threadShellKey(thread)) ? { ...thread, childrenExpanded: true } : thread,
  );
}

const EMPTY_PROVIDER_ENTRIES: ReadonlyMap<string, SidebarProviderEntry> = new Map();
const EMPTY_THREADS: readonly EnvironmentThreadShell[] = [];
const EMPTY_DRAFT_IDS: readonly DraftId[] = [];

const REVEAL_ROW_CLASS_NAME =
  "flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 text-left text-sm text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground aria-disabled:cursor-default";
const SETTLED_SHELF_EXPANDED_KEY = "t3code:sidebar:settled-expanded";
const SNOOZED_SHELF_EXPANDED_KEY = "t3code:sidebar:snoozed-expanded";
const WORKING_SHELF_EXPANDED_KEY = "t3code:sidebar:working-expanded";

const inboxReturns = createInboxReturnTracker();

type SidebarOptimisticDrop = {
  readonly key: string;
  readonly sourceSection: SidebarSection;
  readonly section: "pinned" | "active" | "settled";
  readonly occurredAt: string;
  readonly clearsSnooze: boolean;
  readonly order: readonly string[] | null;
  readonly keysAtDrop: ReadonlyMap<string, string | null>;
  readonly assignedKeys: ReadonlyMap<string, string>;
  /** Set when the drop moves the thread to another group (`to`), or out of its group. */
  readonly group?: { readonly from: string | null; readonly to: ThreadGroup | null };
};

interface SidebarThreadPartitionInput {
  readonly threads: readonly EnvironmentThreadShell[];
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  /** Tasks linked environments run for a listed thread; they show under it. */
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly serverConfigs: ReadonlyMap<EnvironmentId, EnvironmentServerConfig>;
  readonly connectedEnvironmentIds: readonly EnvironmentId[];
  readonly optimisticDrop: SidebarOptimisticDrop | null;
  readonly workingShelfEnabled: boolean;
  /** Boring mode: folders list active threads by the user's latest message. */
  readonly sortActiveBySend: boolean;
  // Snooze wakes and the Working shelf's exit grace depend on the clock, so the
  // precise snooze-wake tick and the inbox tracker's expiry version are inputs:
  // a new key repartitions without waking the root on every wall-clock minute.
  readonly clockKey: string;
}

const EMPTY_ORDER_KEYS: ReadonlyMap<string, string | null> = new Map();
const EMPTY_REORDERABLE_KEYS: ReadonlySet<string> = new Set();

function deriveSidebarReorderKeys(input: {
  readonly enabled: boolean;
  readonly threads: readonly EnvironmentThreadShell[];
  readonly activeThreads: readonly EnvironmentThreadShell[];
  readonly visibleThreads: readonly EnvironmentThreadShell[];
  readonly workingShelfEnabled: boolean;
  readonly inboxReturnAt: (thread: EnvironmentThreadShell) => number | undefined;
  readonly draggableThreadKeys: ReadonlySet<string>;
  readonly threadByKey: ReadonlyMap<string, EnvironmentThreadShell>;
  readonly operableEnvironments: ReadonlySet<EnvironmentId>;
}) {
  if (!input.enabled) {
    return {
      pinnedKeysById: EMPTY_ORDER_KEYS,
      activeKeysById: EMPTY_ORDER_KEYS,
      reorderableKeys: EMPTY_REORDERABLE_KEYS,
    };
  }
  const pinnedKeysById = new Map(
    input.threads.map((thread) => [threadShellKey(thread), thread.pinOrderKey ?? null] as const),
  );
  const activeKeysById = new Map<string, string | null>(
    input.threads.map((thread) => [threadShellKey(thread), thread.activeOrderKey ?? null] as const),
  );
  for (const [thread, key] of activeSortKeys(
    input.activeThreads,
    input.workingShelfEnabled ? inboxActiveOrder(input.inboxReturnAt) : undefined,
    input.visibleThreads,
  )) {
    activeKeysById.set(threadShellKey(thread), key);
  }
  const reorderableKeys = new Set<string>();
  for (const key of input.draggableThreadKeys) {
    const thread = input.threadByKey.get(key);
    if (thread && input.operableEnvironments.has(thread.environmentId)) {
      reorderableKeys.add(key);
    }
  }
  return { pinnedKeysById, activeKeysById, reorderableKeys };
}

function scrollSidebarToTop(content: HTMLElement | null) {
  content?.closest("[data-slot=scroll-area-viewport]")?.scrollTo({ top: 0 });
}

function threadShellKey(thread: Pick<SidebarThreadSummary, "environmentId" | "id">): string {
  return scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
}

const NO_DRAGGED_ORDER: readonly string[] = [];
function resolveDraggedSettledOrder(
  drag: { readonly activeKey: string; readonly occurredAt: string },
  threadByKey: ReadonlyMap<string, EnvironmentThreadShell>,
  settledThreads: readonly EnvironmentThreadShell[],
) {
  const thread = threadByKey.get(drag.activeKey);
  if (thread === undefined) return NO_DRAGGED_ORDER;
  return sortSettledThreads([
    ...settledThreads.filter((candidate) => threadShellKey(candidate) !== drag.activeKey),
    applySidebarThreadDrop(thread, "settled", drag.occurredAt),
  ]).map(threadShellKey);
}

function routeThreadOnly(
  threads: readonly EnvironmentThreadShell[],
  routeThreadKey: string | null,
): readonly EnvironmentThreadShell[] {
  if (routeThreadKey === null) return EMPTY_THREADS;
  const routeThread = threads.find((thread) => threadShellKey(thread) === routeThreadKey);
  return routeThread === undefined ? EMPTY_THREADS : [routeThread];
}

// Separate hooks cache maps independently of later Sidebar hooks and preserve dnd-kit inputs.
function useSidebarThreads(input: {
  readonly sectionLayoutEnabled: boolean;
  readonly projectScopeKey: string | null;
  readonly scopedProjectKeys: ReadonlySet<string> | null;
  readonly serverConfigs: ReadonlyMap<EnvironmentId, EnvironmentServerConfig>;
  readonly connectedEnvironmentIds: readonly EnvironmentId[];
  readonly optimisticDrop: SidebarOptimisticDrop | null;
  readonly threads: readonly EnvironmentThreadShell[];
  readonly delegatedUnderParent: ReadonlySet<string>;
  readonly routeRowThreadKey: string | null;
  readonly departingThreadKey: string | null;
  // Set in boring mode: the project groups to fold active threads into, in order.
  readonly folderGroups: readonly SidebarProjectSnapshot[] | null;
  // Keeps folders with no active threads, so a project the user filtered to or pinned can start one.
  readonly keepEmptyFolders: (group: SidebarProjectSnapshot) => boolean;
}) {
  const {
    projectScopeKey,
    scopedProjectKeys,
    serverConfigs,
    connectedEnvironmentIds,
    optimisticDrop,
    threads,
    delegatedUnderParent,
    routeRowThreadKey,
    departingThreadKey,
    folderGroups,
    keepEmptyFolders: keepEmpty,
  } = input;
  const shelfRouteThreadKey = routeRowThreadKey === departingThreadKey ? null : routeRowThreadKey;
  // Sections and folders keep every chat in place, so neither uses a Working shelf.
  const workingShelfEnabled =
    useClientSettings((s) => s.sidebarWorkingShelfEnabled) &&
    folderGroups === null &&
    !input.sectionLayoutEnabled;
  const inboxReturnsVersion = useSyncExternalStore(
    inboxReturns.subscribe,
    inboxReturns.getSnapshot,
  );
  // Minute-quantized clocks would delay second-precise snooze wakes by up to a minute.
  const snoozeWakeClock = useSnoozeWakeClock(threads);
  const [settledShelfExpanded, setSettledShelfExpanded] = useLocalStorage(
    SETTLED_SHELF_EXPANDED_KEY,
    false,
    Schema.Boolean,
  );
  const [snoozedShelfExpanded, setSnoozedShelfExpanded] = useLocalStorage(
    SNOOZED_SHELF_EXPANDED_KEY,
    false,
    Schema.Boolean,
  );
  const [workingShelfExpanded, setWorkingShelfExpanded] = useLocalStorage(
    WORKING_SHELF_EXPANDED_KEY,
    false,
    Schema.Boolean,
  );
  // Shared with the old per-project sidebar, so folders keep their open state.
  const projectExpandedById = useUiStateStore((store) => store.projectExpandedById);
  const setProjectExpanded = useUiStateStore((store) => store.setProjectExpanded);
  const [showAllFolderKeys, setShowAllFolderKeys] = useState<ReadonlySet<string>>(() => new Set());
  const [settledTail, setSettledTail] = useState({
    scopeKey: projectScopeKey,
    count: THREAD_LIST_SETTLED_INITIAL_COUNT,
  });
  if (settledTail.scopeKey !== projectScopeKey) {
    setSettledTail({ scopeKey: projectScopeKey, count: THREAD_LIST_SETTLED_INITIAL_COUNT });
  }
  const settledVisibleCount =
    settledTail.scopeKey === projectScopeKey
      ? settledTail.count
      : THREAD_LIST_SETTLED_INITIAL_COUNT;

  const partition = partitionSidebarThreads({
    threads,
    scopedProjectKeys,
    delegatedUnderParent,
    serverConfigs,
    connectedEnvironmentIds,
    optimisticDrop,
    workingShelfEnabled,
    sortActiveBySend: folderGroups !== null,
    clockKey: `${snoozeWakeClock}:${inboxReturnsVersion}`,
  });

  const { pinnedThreads, activeThreads, workingThreads, snoozedThreads, settledThreads } =
    partition;
  // Older settled threads load in pages; the shelf lists them only as far as they are loaded.
  const olderSettledShelf = useOlderSettledShelf({
    scopes: resolveOlderSettledScopes({
      environmentIds: [...serverConfigs.keys()],
      scopedProjectKeys,
    }),
    expanded: input.sectionLayoutEnabled || settledShelfExpanded,
    visibleCount: settledVisibleCount,
  });
  const shelves = deriveThreadListShelves({
    workingThreads,
    snoozedThreads,
    settledThreads,
    workingShelfExpanded,
    snoozedShelfExpanded,
    settledShelfExpanded,
    workingRouteThreadKey: routeRowThreadKey,
    parkedRouteThreadKey: shelfRouteThreadKey,
    settledLimit: settledVisibleCount,
    isListedSettled: olderSettledShelf.isListed,
    unloadedSettledCount: olderSettledShelf.unloadedCount(partition.visibleThreads),
  });
  const olderSettledFailed = useOlderSettledShelfGrowth(
    olderSettledShelf,
    shelves.listedSettledThreads,
  );
  const {
    settledCount,
    hiddenSettledCount,
    renderedSettledThreads,
    visibleSnoozedThreads,
    visibleWorkingThreads,
  } = shelves;
  const projectFolders =
    folderGroups === null
      ? null
      : groupSidebarThreadsByProject(folderGroups, activeThreads, keepEmpty).map((folder) => {
          const collapsed = !resolveProjectExpanded(
            projectExpandedById,
            sidebarFolderExpansionKeys(folder.group),
          );
          const showAll = !collapsed && showAllFolderKeys.has(folder.group.projectKey);
          // A closed folder previews nothing; either way the open thread stays listed.
          const previewCount = collapsed ? 0 : PROJECT_FOLDER_PREVIEW_COUNT;
          const tail = folder.threads.slice(previewCount);
          const hidden = tail.filter((thread) => threadShellKey(thread) !== routeRowThreadKey);
          const listsAll = showAll || hidden.length === 0;
          return {
            group: folder.group,
            collapsed,
            threads: listsAll
              ? folder.threads
              : [
                  ...folder.threads.slice(0, previewCount),
                  ...routeThreadOnly(tail, routeRowThreadKey),
                ],
            hiddenThreads: listsAll ? EMPTY_THREADS : hidden,
            canShowLess: showAll && hidden.length > 0,
          };
        });
  const orderedThreads = flattenSidebarThreadTree(
    [
      ...pinnedThreads,
      ...(projectFolders === null
        ? activeThreads
        : projectFolders.flatMap((folder) => folder.threads)),
      ...visibleWorkingThreads,
      ...visibleSnoozedThreads,
      ...renderedSettledThreads,
    ],
    partition.childrenByParentKey,
  );
  const sectionByThreadKey = new Map<string, SidebarSection>();
  for (const [list, section] of [
    [pinnedThreads, "pinned"],
    [activeThreads, "active"],
    [workingThreads, "working"],
    [snoozedThreads, "snoozed"],
    [settledThreads, "settled"],
  ] as const) {
    for (const thread of list) sectionByThreadKey.set(threadShellKey(thread), section);
  }
  return {
    ...partition,
    workingShelfEnabled,
    threads,
    searchableThreads:
      optimisticDrop === null
        ? partition.searchableThreads
        : [
            ...pinnedThreads,
            ...activeThreads,
            ...workingThreads,
            ...snoozedThreads,
            ...settledThreads,
          ],
    settledVisibleCount,
    settledCount,
    olderSettledShelf,
    olderSettledFailed,
    hiddenSettledCount,
    showMoreSettled: () =>
      setSettledTail((current) => ({
        scopeKey: current.scopeKey,
        count:
          (input.sectionLayoutEnabled
            ? Math.max(current.count, shelves.listedSettledThreads.length)
            : current.count) + THREAD_LIST_SETTLED_PAGE_COUNT,
      })),
    settledShelfExpanded,
    toggleSettledShelf: () => setSettledShelfExpanded((value) => !value),
    snoozedShelfExpanded,
    toggleSnoozedShelf: () => setSnoozedShelfExpanded((value) => !value),
    workingShelfExpanded,
    toggleWorkingShelf: () => setWorkingShelfExpanded((value) => !value),
    projectFolders,
    toggleProjectFolder: (group: SidebarProjectSnapshot) => {
      const keys = sidebarFolderExpansionKeys(group);
      setProjectExpanded(keys, !resolveProjectExpanded(projectExpandedById, keys));
    },
    toggleProjectFolderShowAll: (projectKey: string) =>
      setShowAllFolderKeys((current) => {
        const next = new Set(current);
        if (!next.delete(projectKey)) next.add(projectKey);
        return next;
      }),
    renderedSettledThreads,
    visibleSnoozedThreads,
    visibleWorkingThreads,
    orderedThreadKeys: orderedThreads.map(threadShellKey),
    threadByKey: new Map(orderedThreads.map((thread) => [threadShellKey(thread), thread] as const)),
    settledThreadKeys: new Set(settledThreads.map(threadShellKey)),
    snoozedThreadKeys: new Set(snoozedThreads.map(threadShellKey)),
    sectionByThreadKey,
    pinnedKeys: pinnedThreads.map(threadShellKey),
    activeKeys: activeThreads.map(threadShellKey),
  };
}

function partitionSidebarThreads(input: SidebarThreadPartitionInput) {
  const {
    threads,
    scopedProjectKeys,
    delegatedUnderParent,
    serverConfigs,
    optimisticDrop,
    workingShelfEnabled,
    sortActiveBySend,
  } = input;
  const preciseNow = new Date().toISOString();
  const { childrenByParentKey } = buildSidebarThreadTree(threads);
  const visible = filterSidebarV2VisibleThreads(threads, scopedProjectKeys, delegatedUnderParent);
  const inboxObservation = inboxReturns.observe(workingShelfEnabled ? threads : null);
  // Availability gates dragging only; sorting stays consistent across clients.
  const partition = partitionThreadList({
    threads: visible,
    now: preciseNow,
    scopedProjectKeys,
    delegatedUnderParent,
    workingShelfEnabled,
    sortActiveBySend,
    isWorking: inboxObservation.isWorking,
    inboxReturnAt: inboxObservation.returnedAt,
    overrideThread:
      optimisticDrop === null
        ? undefined
        : (thread, threadKey) => {
            if (optimisticDrop.key !== threadKey) {
              // A drop can pin a member of the thread's group. Hold it in Pinned until that lands.
              const orderKey = optimisticDrop.assignedKeys.get(threadKey);
              return optimisticDrop.section === "pinned" &&
                orderKey !== undefined &&
                thread.pinnedAt == null
                ? {
                    section: "pinned",
                    thread: {
                      ...thread,
                      pinnedAt: optimisticDrop.occurredAt,
                      pinOrderKey: orderKey,
                    },
                  }
                : null;
            }
            const projected = applySidebarThreadDrop(
              thread,
              optimisticDrop.section,
              optimisticDrop.occurredAt,
              optimisticDrop.assignedKeys.get(threadKey),
            );
            const grouped = optimisticDrop.group
              ? { ...projected, group: optimisticDrop.group.to }
              : projected;
            const section: SidebarSection =
              optimisticDrop.section === "pinned"
                ? "pinned"
                : optimisticDrop.section === "settled"
                  ? "settled"
                  : workingShelfEnabled && !grouped.group && isThreadWorking(projected)
                    ? "working"
                    : "active";
            return {
              section,
              thread: optimisticDrop.clearsSnooze
                ? grouped
                : { ...grouped, snoozedAt: thread.snoozedAt, snoozedUntil: thread.snoozedUntil },
            };
          },
  });
  const draggableThreadKeys = resolveSidebarReorderableThreadKeys({
    threads: partition.visibleThreads,
    serverConfigs,
    connectedEnvironmentIds: input.connectedEnvironmentIds,
  });
  return {
    childrenByParentKey,
    pinnedThreads:
      optimisticDrop?.section !== "pinned" || optimisticDrop.order === null
        ? partition.pinnedThreads
        : orderItemsByPreferredIds({
            items: partition.pinnedThreads,
            preferredIds: optimisticDrop.order,
            getId: threadShellKey,
          }),
    draggableThreadKeys,
    activeThreads:
      optimisticDrop?.section !== "active" || optimisticDrop.order === null
        ? partition.activeThreads
        : orderItemsByPreferredIds({
            items: partition.activeThreads,
            preferredIds: optimisticDrop.order,
            getId: threadShellKey,
          }),
    workingThreads: partition.workingThreads,
    snoozedThreads: partition.snoozedThreads,
    settledThreads: partition.settledThreads,
    visibleThreads: partition.visibleThreads,
    searchableThreads: partition.searchableThreads,
    snoozeNow: preciseNow,
    inboxReturnAt: inboxObservation.returnedAt,
  };
}

function isOptimisticDropReleased(input: {
  readonly optimisticDrop: SidebarOptimisticDrop;
  readonly threads: readonly EnvironmentThreadShell[];
  readonly pinnedKeys: readonly string[];
  readonly activeKeys: readonly string[];
  readonly now: string;
}): boolean {
  const { optimisticDrop, threads, pinnedKeys, activeKeys, now } = input;
  const canonicalByKey = new Map(
    threads.map((thread) => [
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
      thread,
    ]),
  );
  const thread = canonicalByKey.get(optimisticDrop.key);
  if (thread === undefined || thread.archivedAt !== null) {
    return true;
  }
  const canonicalSection = effectiveSnoozed(thread, { now })
    ? "snoozed"
    : thread.settledOverride === "settled"
      ? "settled"
      : thread.pinnedAt != null
        ? "pinned"
        : "active";
  if (
    canonicalSection !== optimisticDrop.sourceSection &&
    canonicalSection !== optimisticDrop.section
  ) {
    return true;
  }
  // The group write goes last, so the drop holds its place until that write lands.
  // With thread groups off the shells list no group, so the write could never show here.
  if (
    optimisticDrop.group &&
    (thread.group?.id ?? null) === optimisticDrop.group.from &&
    readEnvironmentThreadGroupsEnabled(thread.environmentId)
  )
    return false;
  if (optimisticDrop.order === null) {
    // Settle emits unpin/unsnooze too; hold projected fields and sort times until the whole move completes.
    if (
      canonicalSection === optimisticDrop.section &&
      thread.pinnedAt == null &&
      (!optimisticDrop.clearsSnooze || thread.snoozedUntil == null)
    ) {
      return true;
    }
    return false;
  }
  if (canonicalSection !== optimisticDrop.section) return false;
  if (optimisticDrop.clearsSnooze && thread.snoozedUntil != null) return false;
  const destinationKeys = optimisticDrop.section === "pinned" ? pinnedKeys : activeKeys;
  const canonicalDestination = destinationKeys.flatMap((key) => {
    const canonical = canonicalByKey.get(key);
    return canonical === undefined ? [] : [canonical];
  });
  const keyByThread = new Map(
    canonicalDestination.map((thread) => [
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
      (optimisticDrop.section === "pinned" ? thread.pinOrderKey : thread.activeOrderKey) ?? null,
    ]),
  );
  const heldOrder = optimisticDrop.order;
  const heldKeys = new Set(heldOrder);
  const membershipChanged =
    destinationKeys.length !== heldOrder.length ||
    destinationKeys.some((key) => !heldKeys.has(key));
  const foreignKeyLanded = destinationKeys.some((threadKey) => {
    const currentKey = keyByThread.get(threadKey) ?? null;
    if (currentKey === (optimisticDrop.keysAtDrop.get(threadKey) ?? null)) return false;
    return currentKey !== optimisticDrop.assignedKeys.get(threadKey);
  });
  const allAssignmentsLanded = [...optimisticDrop.assignedKeys].every(
    ([threadKey, orderKey]) => keyByThread.get(threadKey) === orderKey,
  );
  return membershipChanged || foreignKeyLanded || allAssignmentsLanded;
}

// Build maps in a hook so the compiler can prove they are frozen and cache them.
function useSidebarLookups() {
  const projects = useProjects();
  const environments = useEnvironmentIdentities();
  const serverConfigs = useServerConfigs();
  const providerEntriesByEnvironment = useAtomValue(sidebarProviderEntriesAtom);
  const { selectedEnvironmentId } = useSidebarEnvironmentScope();
  const projectGroups = useSidebarProjectGroups(selectedEnvironmentId);
  const groupingSettings = useClientSettings(selectProjectGroupingSettings);
  const projectIconFallbacksByKey = useAtomValue(projectIconFallbacksByKeyAtom(groupingSettings));
  const environmentLabelById = new Map(
    environments.map((environment) => [environment.environmentId, environment.label] as const),
  );
  const projectByKey = new Map(
    projects.map((project) => [`${project.environmentId}:${project.id}`, project] as const),
  );
  const projectDisplayNameByKey = new Map(
    projectGroups.flatMap((group) =>
      group.memberProjectRefs.map((ref) => {
        const key = `${ref.environmentId}:${ref.projectId}` as const;
        const project = projectByKey.get(key);
        return [
          key,
          project && isSubfolderOfRepositoryGroup(group.projectKey, project)
            ? project.title
            : group.displayName,
        ] as const;
      }),
    ),
  );
  return {
    projects,
    serverConfigs,
    projectGroups,
    environmentLabelById,
    providerEntriesByEnvironment,
    projectByKey,
    projectDisplayNameByKey,
    projectIconFallbacksByKey,
  };
}

function canOperateThreads(
  threads: ReadonlyArray<Pick<SidebarThreadSummary, "environmentId">>,
  triage = false,
): boolean {
  return threads.every((thread) =>
    triage
      ? threadTriagePermitted(thread.environmentId)
      : readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope),
  );
}

function checkThreadOperations(
  threads: ReadonlyArray<Pick<SidebarThreadSummary, "environmentId">>,
  triage = false,
  m: M,
): boolean {
  if (canOperateThreads(threads, triage)) return true;
  toastManager.add({
    type: "error",
    title: m(msg("Thread action unavailable")),
    description: m(msg("This connection cannot change one or more selected threads.")),
  });
  return false;
}

const SIDEBAR_DRAG_DISTANCE = 6;

// dnd-kit's 20% edge zone at full speed runs the list away while the pointer rests near the bottom.
const SIDEBAR_AUTO_SCROLL: AutoScrollOptions = { threshold: { x: 0, y: 0.05 }, acceleration: 3 };

const SIDEBAR_DRAG_LABEL_HEIGHT = 24;

function SidebarEnvironmentScopePicker(props: {
  readonly environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
  }>;
  readonly selectedEnvironmentId: EnvironmentId | null;
  readonly onSelect: (environmentId: string) => void;
}) {
  const gt = useGT();
  const selectedLabel =
    props.selectedEnvironmentId === null
      ? "All environments"
      : (props.environments.find(
          (environment) => environment.environmentId === props.selectedEnvironmentId,
        )?.label ?? "Environment");
  return (
    <Menu>
      <MenuTrigger render={<SidebarMenuButton aria-label={gt`Browse environment`} />}>
        <ServerIcon />
        <span className="min-w-0 flex-1">
          {props.selectedEnvironmentId === null ? (
            selectedLabel
          ) : (
            <ComputerBadge environmentId={props.selectedEnvironmentId} />
          )}
        </span>
        <ChevronDownIcon />
      </MenuTrigger>
      <MenuPopup align="start" className="w-(--anchor-width)">
        <MenuRadioGroup
          value={props.selectedEnvironmentId ?? "all"}
          onValueChange={(value) => props.onSelect(value as string)}
        >
          {props.environments.map((environment) => (
            <MenuRadioItem
              key={environment.environmentId}
              value={environment.environmentId}
              closeOnClick
            >
              <ComputerBadge environmentId={environment.environmentId} />
            </MenuRadioItem>
          ))}
          <MenuRadioItem value="all" closeOnClick>
            <T>All environments</T>
          </MenuRadioItem>
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

const scrollRecentSearchIntoView = (node: HTMLElement | null) => {
  node?.scrollIntoView({ block: "nearest" });
};

const threadSearchResultId = (index: number) => `sidebar-thread-search-result-${index}`;

function scrollHighlightedSectionIntoView(element: HTMLButtonElement | null) {
  element?.scrollIntoView({ block: "nearest" });
}

// Continuations that outlive a render read the open thread from the router.
function readRouteThreadKey(router: AnyRouter): string | null {
  const target = resolveThreadRouteTarget(router.state.matches.at(-1)?.params ?? {});
  const draft =
    target?.kind === "draft"
      ? useComposerDraftStore.getState().getDraftSession(target.draftId)
      : null;
  const ref = resolveActiveThreadRouteRef(target, draft);
  return ref === null ? null : scopedThreadKey(ref);
}

export default function Sidebar({ routeReveal }: { routeReveal: SidebarRouteReveal }) {
  const messages = useMessages();
  const gt = useGT();
  const {
    projects,
    serverConfigs,
    projectGroups,
    environmentLabelById,
    providerEntriesByEnvironment,
    projectByKey,
    projectDisplayNameByKey,
    projectIconFallbacksByKey,
  } = useSidebarLookups();
  const delegatedUnderParent = useDelegatedUnderParent();
  const router = useRouter();
  const { isMobile, setOpenMobile, setOpen } = useSidebar();
  const composerRef = useComposerHandleContext();
  const spokenAvailable = useSpokenAvailable();
  const openSpoken = () => {
    trackLocalActivity({ ev: "sidebar_button", target: "spoken" });
    if (isMobile) setOpenMobile(false);
    void router.navigate({ to: "/spoken" });
  };
  const linkedSection = useSectionLinkStore((state) => state.target);
  const keybindings = useAtomValue(primaryServerKeybindingsAtom);
  const confirmThreadDelete = useClientSettings((s) => s.confirmThreadDelete);
  const confirmThreadArchive = useClientSettings((s) => s.confirmThreadArchive);
  const timestampFormat = useClientSettings((s) => s.timestampFormat);
  const threadPopoutWindowsEnabled = useClientSettings((s) => s.threadPopoutWindowsEnabled);
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  const {
    settleThread,
    unsettleThread,
    snoozeThread,
    unsnoozeThread,
    pinThread,
    unpinThread,
    confirmAndUnpinThread,
    requestThreadGroupUnpinConfirmation,
    turnThreadIntoProject,
    reorderPinnedThread,
    reorderActiveThread,
    markThreadUnread,
    archiveThread,
    unarchiveThread,
    deleteThread,
  } = useThreadActions();
  const updateThreadMetadata = useOrchestrationCommand(threadEnvironment.updateMetadata, {
    reportFailure: false,
  });
  const setFollowUp = useOrchestrationCommand(threadEnvironment.setFollowUp, {
    reportFailure: false,
  });
  const updateProject = useOrchestrationCommand(projectEnvironment.update, {
    reportFailure: false,
  });
  const sectionOperateEnvironments = useEnvironmentsWithScope(
    projects,
    AuthOrchestrationOperateScope,
  );
  const canUpdateSections = (project: ScopedProjectRef) =>
    sectionOperateEnvironments.has(project.environmentId) &&
    serverConfigs.has(project.environmentId) &&
    projects.some(
      (candidate) =>
        candidate.environmentId === project.environmentId &&
        candidate.id === project.projectId &&
        serverConfigs.get(candidate.environmentId)?.environment.capabilities.projectSections ===
          true,
    );
  const updateProjectSections = async (
    project: ScopedProjectRef,
    sections: readonly ProjectSection[],
    unsortedSectionCollapsed?: boolean,
    sectionSortOrder?: import("@t3tools/contracts").ProjectSectionSortOrder,
  ) => {
    const current = projects.find(
      (candidate) =>
        candidate.environmentId === project.environmentId && candidate.id === project.projectId,
    );
    const result = await updateProject({
      environmentId: project.environmentId,
      input: {
        projectId: project.projectId,
        sections,
        expectedSections: current?.sections ?? [],
        ...(sectionSortOrder === undefined ? {} : { sectionSortOrder }),
        ...(unsortedSectionCollapsed === undefined ? {} : { unsortedSectionCollapsed }),
      },
    });
    reportProjectFailure(gt`Failed to update sections`, result, messages);
    return result._tag === "Success";
  };
  const moveThreadToSection = async (thread: ScopedThreadRef, sectionId: string | null) => {
    markUserChatAction(scopedThreadKey(thread), "moved_section");
    const result = await updateThreadMetadata({
      environmentId: thread.environmentId,
      input: { threadId: thread.threadId, sectionId, sectionAssignment: "manual" },
    });
    reportProjectFailure(gt`Failed to move chat`, result, messages);
    return result._tag === "Success";
  };
  const regenerateThreadTitle = useOrchestrationCommand(threadEnvironment.regenerateTitle, {
    reportFailure: false,
  });
  const setThreadGroup = useOrchestrationCommand(threadEnvironment.setGroup, {
    reportFailure: false,
  });
  const { copyToClipboard: copyPathToClipboard } = useCopyToClipboard<{ path: string }>({
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Failed to copy path`,
          description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
        }),
      );
    },
  });
  const { copyToClipboard: copyBranchToClipboard } = useCopyToClipboard<{ branch: string }>({
    target: {
      target: "branch name",
      unavailableMessage: msg("Clipboard API is unavailable while copying branch name."),
      failureMessage: msg("Failed to copy branch name to the clipboard."),
    },
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Failed to copy branch`,
          description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
        }),
      );
    },
  });
  const { copyToClipboard: copyThreadIdToClipboard } = useCopyToClipboard<{ threadId: ThreadId }>({
    onError: (error) => {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Failed to copy thread ID`,
          description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
        }),
      );
    },
  });
  const boringSidebarEnabled = useClientSettings((settings) => settings.boringSidebarEnabled);
  const manualProjectOrder = useClientSettings(
    (settings) => settings.sidebarProjectSortOrder === "manual",
  );
  const folderRowsMultiline = useClientSettings((settings) => settings.boringSidebarMultilineRows);
  const groupTintEnabled = useClientSettings((settings) => settings.sidebarThreadGroupTint);
  const storedRowLayout = useClientSettings((settings) => settings.sidebarRowLayout);
  const newThreadContext = useHandleNewThread();
  const { environments: scopeEnvironments, selectedEnvironmentId } = useSidebarEnvironmentScope();
  const switchEnvironment = useEnvironmentSwitch();
  // Row callbacks capture only the handler; the rest of the context changes with the route.
  const { handleNewThread } = newThreadContext;
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const clearSelection = useThreadSelectionStore((s) => s.clearSelection);
  const toggleThreadSelection = useThreadSelectionStore((s) => s.toggleThread);
  const rangeSelectTo = useThreadSelectionStore((s) => s.rangeSelectTo);
  const acknowledgeWoke = useMarkThreadVisited();
  // A Settings or Usage modal keeps the thread behind it current.
  const mainTarget = useShownThreadRouteTarget().shownTarget;
  const workingPopout = useWorkingThreadPopout();
  // Following a focused window in the list must not replace a chat in the main grid.
  const routeTarget = workingPopout
    ? { kind: "server" as const, threadRef: workingPopout.threadRef }
    : mainTarget;
  // Read matches, not location, so this agrees with the params routeTarget reads.
  const routeUtilityPathname = useMatches({
    select: (matches) =>
      matches.find((match) => isSidebarUtilityPage(match.pathname))?.pathname ?? null,
  });
  const routeDraftThread = useComposerDraftStore((store) =>
    routeTarget?.kind === "draft" ? store.getDraftSession(routeTarget.draftId) : null,
  );
  const routeDraftRedirect = useComposerDraftStore((store) =>
    routeTarget?.kind === "draft" ? store.getPromotedDraftRedirect(routeTarget.draftId) : null,
  );
  const environmentMachineById = useEnvironmentMachines();
  const projectGroupsRef = useRef(projectGroups);
  const persistedProjectScopeKeys = useUiStateStore((store) => store.sidebarProjectScopeKeys);
  const setPersistedProjectScopeKeys = useUiStateStore((store) => store.setSidebarProjectScopeKeys);
  const allProjectSnapshotsReady = useAllEnvironmentProjectSnapshotsReady();
  const allProjectConfigsReady = useAtomValue(environmentProjects.projectConfigsReadyAtom);
  // Hold dropped rows until server placement is confirmed; block another pickup from replacing the hold.
  const [optimisticDrop, setOptimisticDrop] = useState<SidebarOptimisticDrop | null>(null);
  const threadSearchInputRef = useRef<HTMLInputElement>(null);
  const [storedThreadSearchQuery, setThreadSearchQuery] = useState("");
  const threadSearchQuery = linkedSection ? "" : storedThreadSearchQuery;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reveals the sidebar in response to an OS section-link request
  useEffect(() => {
    if (!linkedSection) return;
    setOpen(true);
    setOpenMobile(linkedSection.showInDrawer === true);
    return router.subscribe("onResolved", () => {
      const { target } = useSectionLinkStore.getState();
      const { pathname } = router.state.location;
      if (
        !target ||
        (target.sectionId !== null &&
          pathname === `/section/${encodeURIComponent(target.sectionId)}`)
      ) {
        return;
      }
      if (
        target.threadId &&
        isThreadRoutePathname(pathname, {
          environmentId: target.environmentId,
          threadId: target.threadId,
        })
      )
        return;
      useSectionLinkStore.setState({ target: null });
    });
  }, [linkedSection, router, setOpen, setOpenMobile]);
  const [nativeSourceOnly, setNativeSourceOnly] = useState(false);
  const [recentOpen, setRecentOpen] = useState(false);
  const [recentScope, setRecentScope] = useState<RecentViewTab>("today_yesterday");
  const [showRecentSettled, setShowRecentSettled] = useState(false);
  const [otisWorkExpanded, setOtisWorkExpanded] = useState(false);
  const chatTrailRecentOpened = useChatTrailStore((state) => state.recentOpened);
  const chatTrailChanges = useChatTrailStore((state) => state.changes);
  const chatMovedNotice = useChatTrailStore((state) => state.pendingNotice);
  const observedChatSnapshotsRef = useRef<ReadonlyMap<string, ObservedThreadSnapshot> | null>(null);
  const windowBlurredRef = useRef(false);
  const [sectionPanel, setSectionPanel] = useState<{
    project: ScopedProjectRef;
    sectionId: string;
    name: string;
  } | null>(null);
  const clearSearchHistoryRef = useRef<HTMLButtonElement>(null);
  const [searchFocused, setSearchFocused] = useState(false);
  const recentSearches = useSearchQueryHistoryStore((state) => state.queries);
  const [searchHighlightKey, setSearchHighlightKey] = useState<string | null>(null);
  const [scrollActiveSearchResult, setScrollActiveSearchResult] = useState(true);
  const [isKeyboardSearchHighlight, setIsKeyboardSearchHighlight] = useState(false);
  const connectedEnvironmentIds = useConnectedEnvironmentIds().filter(
    (environmentId) => selectedEnvironmentId === null || environmentId === selectedEnvironmentId,
  );
  const queuePendingFileDrop = useSidebarPendingFileDropStore((s) => s.queuePendingFileDrop);
  const clearPendingFileDrop = useSidebarPendingFileDropStore((s) => s.clearPendingFileDrop);
  const [renamingThreadRef, setRenamingThreadRef] = useState<ScopedThreadRef | null>(null);
  const canOperateRenamingThread = useEnvironmentScope(
    renamingThreadRef?.environmentId ?? null,
    AuthOrchestrationOperateScope,
  );
  // Losing operate access cancels the rename without committing the title, so
  // the editor does not return and take focus when access comes back.
  if (renamingThreadRef !== null && !canOperateRenamingThread) setRenamingThreadRef(null);
  const renamingThreadKey =
    renamingThreadRef !== null && canOperateRenamingThread
      ? scopedThreadKey(renamingThreadRef)
      : null;
  const [renamingTitle, setRenamingTitle] = useState("");
  const renamingOriginalTitleRef = useRef("");
  const settlingThreadKeysRef = useRef(new Set<string>());
  const threadListRef = useRef<HTMLUListElement | null>(null);
  const searchResultsListRef = useRef<HTMLUListElement | null>(null);
  const sidebarContentRef = useRef<HTMLDivElement | null>(null);
  const dragLabelOffsetRef = useRef(0);
  const dragCarriedRef = useRef<{ height: number; contentHeight: number } | null>(null);
  const listMotionRef = useRef<ReturnType<typeof createSidebarListMotion> | null>(null);
  const shiftGuardRef = useRef<ReturnType<typeof createSidebarShiftGuard> | null>(null);
  const [dragState, setDragState] = useState<{
    readonly activeKey: string;
    readonly activeSection: SidebarSection;
    readonly occurredAt: string;
    readonly activationY: number | null;
    readonly targetSection: SidebarSection | null;
    /** The group the dragged thread would join or stay in. */
    readonly targetGroup: string | null;
    readonly contextDrag: boolean;
    /** How far drop hints and a row turning into a card can reach past the list end. */
    readonly reach: number;
  } | null>(null);
  const dragSensorRef = useRef<SidebarPointerSensor | null>(null);
  const contextDragKeyRef = useRef<string | null>(null);
  const folderMoveRowRef = useRef<HTMLElement | null>(null);
  const dragScrollRef = useRef<{
    readonly viewport: Element;
    readonly top: number;
    readonly labelHeight: number;
    outside: boolean;
  } | null>(null);
  const [actionSweep, setActionSweep] = useState<{
    action: SidebarSweepAction;
    keys: ReadonlySet<string>;
  } | null>(null);
  const snoozingThreadKeysRef = useRef(new Set<string>());
  const removeFromSelection = useThreadSelectionStore((s) => s.removeFromSelection);
  const openAddProjectCommandPalette = useStableCallback(() => {
    if (isMobile) setOpenMobile(false);
    openCommandPalette({ open: "add-project" });
  });
  const routeThreadRef = resolveActiveThreadRouteRef(
    routeTarget,
    routeDraftThread,
    routeDraftRedirect,
  );
  const routeThreadKey = routeThreadRef ? scopedThreadKey(routeThreadRef) : null;
  useLocalActivityNavigation(routeThreadRef);

  // A selection made under one scope can hold threads the next scope hides.
  // The viewport outlives the scope and does not anchor, so a new list starts at the top.
  const setProjectScopeKeys = useStableCallback((keys: readonly string[]) => {
    clearSelection();
    setPersistedProjectScopeKeys(keys);
    scrollSidebarToTop(sidebarContentRef.current);
  });
  // A scope whose project is gone reads as all projects once every snapshot has
  // loaded. The stored keys are left alone, so the scope returns with its project.
  // An archived project's scope reads as all projects, matching the menu.
  const scopeGroups = pickableProjectGroups(projectGroups);
  const {
    projectScopeKeys: chosenProjectScopeKeys,
    projectGroups: chosenProjectGroups,
    scopedProjectKeys: chosenScopeProjectKeys,
  } = resolveSidebarProjectScope({
    groups: projectGroups,
    keys: persistedProjectScopeKeys,
    settings: projectGroupingSettings,
    canClearMissingScope: allProjectSnapshotsReady && allProjectConfigsReady,
  });
  const isSearchingThreads = threadSearchQuery.trim().length > 0;
  const showRecentSearches =
    searchFocused && !linkedSection && !isSearchingThreads && recentSearches.length > 0;
  const showThreadList = !isSearchingThreads && !showRecentSearches;
  const recentViewRequested = recentOpen && showThreadList && !linkedSection;
  const sectionShells = useSectionThreadShells();
  const visibleShells = useQuietThreadShells(isSearchingThreads || recentViewRequested);
  // Matches, not location: leaving Settings commits the location first, and the chat behind it
  // must not look like a new navigation.
  const routeLeafPathname = useMatches({ select: (matches) => matches.at(-1)?.pathname ?? null });
  const navigationKey =
    routeTarget?.kind === "draft"
      ? `draft:${routeTarget.draftId}`
      : (routeThreadKey ?? (routeLeafPathname === null ? null : `page:${routeLeafPathname}`));
  const {
    active: navigationRevealTarget,
    dismissSection: dismissRevealedSection,
    collapseParent: collapseRevealedParent,
    showAgain: showActiveRowAgain,
  } = useNavigationReveal({
    reveal: routeReveal,
    navKey: navigationKey,
    routeThreadKey,
    resolveTarget: (): SidebarRevealTarget | null => {
      if (routeThreadRef === null) return null;
      // Saved expansion, not an earlier reveal's, decides which parents need opening.
      const path = resolveSidebarRevealPath(routeThreadRef, [...visibleShells, ...sectionShells]);
      if (path === null) return null;
      const { row, root, expandKeys } = path;
      const sectionId = root.sectionId ?? null;
      const parentSectionId =
        sectionId === null
          ? undefined
          : projects
              .find(
                (project) =>
                  project.environmentId === root.environmentId && project.id === root.projectId,
              )
              ?.sections?.find((section) => section.id === sectionId)?.parentSectionId;
      return {
        environmentId: root.environmentId,
        projectId: root.projectId,
        sectionId,
        ...(parentSectionId ? { parentSectionId } : {}),
        threadId: routeThreadRef.threadId,
        rowThreadKey: threadShellKey(row),
        rootThreadId: root.id,
        expandThreadKeys: expandKeys,
        sectionOpen: true,
      };
    },
  });
  const [workRevealTarget, setWorkRevealTarget] = useState<SidebarRevealTarget | null>(null);
  const shellByKey = new Map(sectionShells.map((thread) => [threadShellKey(thread), thread]));
  const workCandidates = sectionShells.filter((thread) => {
    if (
      thread.archivedAt ||
      thread.deletedAt ||
      (selectedEnvironmentId !== null && thread.environmentId !== selectedEnvironmentId)
    )
      return false;
    const root = shellByKey.get(
      threadShellKey({ environmentId: thread.environmentId, id: thread.lineage.rootThreadId }),
    );
    return (
      isOtisWorkThread(thread, projects) ||
      (thread.lineage.relationshipToParent !== "fork" &&
        root !== undefined &&
        isOtisWorkThread(root, projects))
    );
  });
  const workKeys = new Set(workCandidates.map(threadShellKey));
  // Going to a chat opens the parent chats above it while its route stands; nothing is saved.
  const revealExpandKeys = navigationRevealTarget?.expandThreadKeys ?? NO_THREAD_KEYS;
  const workRoots = buildSidebarThreadTree(
    withRevealedParents(workCandidates, revealExpandKeys),
  ).roots;
  // Going to an Otis work chat opens that group, as a click on it would.
  if (
    navigationRevealTarget !== null &&
    navigationRevealTarget !== workRevealTarget &&
    workKeys.has(navigationRevealTarget.rowThreadKey)
  ) {
    setWorkRevealTarget(navigationRevealTarget);
    if (!otisWorkExpanded) setOtisWorkExpanded(true);
  }
  const threads = [
    ...new Map(
      withRevealedParents([...visibleShells, ...workCandidates], revealExpandKeys).map((thread) => [
        threadShellKey(thread),
        thread,
      ]),
    ).values(),
  ].filter(
    (thread) =>
      thread.id !== OTIS_THREAD_ID &&
      (selectedEnvironmentId === null ||
        thread.environmentId === selectedEnvironmentId ||
        threadShellKey(thread) === routeThreadKey),
  );
  const promotingDraftThreadKeys = usePromotingDraftThreadKeys();
  const listedThreads =
    promotingDraftThreadKeys.length === 0
      ? threads
      : threads.map((thread) =>
          promotingDraftThreadKeys.includes(threadShellKey(thread))
            ? asLaunchingThread(thread)
            : thread,
        );
  const routeRowThreadKey =
    routeThreadRef === null
      ? null
      : (() => {
          const listed = resolveListedAncestorThreadRef(routeThreadRef, threads);
          // A collapsed parent row also stands for its nested child chats.
          return scopedThreadKey(
            scopeThreadRef(
              listed.environmentId,
              resolveSidebarRowThreadId(listed.threadId, listed.environmentId, threads),
            ),
          );
        })();
  const sectionLayoutEnabled = projects.some(
    (project) =>
      serverConfigs.get(project.environmentId)?.environment.capabilities.projectSections === true,
  );
  // The open draft's first send names its thread in place; in section layout we still
  // reveal the newly promoted row so it never scrolls out of sight.
  const routeKeyInPlace = routeDraftThread?.promotedTo != null && !sectionLayoutEnabled;
  // An unsent draft or a utility page such as Pull Requests lists no row but is
  // still a route, so returning to the previous thread counts as a new route;
  // null is left for Settings' gap.
  const routeRevealKey =
    routeRowThreadKey ??
    (routeTarget?.kind === "draft"
      ? `draft:${routeTarget.draftId}`
      : routeUtilityPathname === null
        ? null
        : `page:${routeUtilityPathname}`);

  // History, the palette and links can open a thread the scope hides or the list
  // scrolled away; a remount starts at the top, so each mount scrolls to the open
  // thread once. Render decides the widening, so the first frame of the new route
  // already lists the row; the active row's ref callback scrolls to it.
  const { widensScope: revealWidensScope } = resolveSidebarRouteReveal({
    reveal: routeReveal,
    routeKey: routeRevealKey,
    routeKeyInPlace,
    isSearching: !showThreadList,
    scopedProjectKeys: chosenScopeProjectKeys,
    delegatedUnderParent,
    // An unsent draft's key names no thread, so it never scans the list.
    findThread: (key) =>
      key === routeRowThreadKey
        ? threads.find((candidate) => threadShellKey(candidate) === key)
        : undefined,
  });
  const projectScopeKeys = revealWidensScope ? [] : chosenProjectScopeKeys;
  const projectScopeKey = projectScopeKeys.length === 0 ? null : projectScopeKeys.join("\n");
  const toggleProjectScopeKey = useStableCallback((key: string) =>
    setProjectScopeKeys(
      projectScopeKeys.includes(key)
        ? projectScopeKeys.filter((candidate) => candidate !== key)
        : [...projectScopeKeys, key],
    ),
  );
  // The widened scope outlives the reveal, so it is written back to the persisted
  // scope. Route changes arrive from history, links and the palette, and only this
  // component holds the project groups that decide a widening, so no single
  // navigation handler can make the write.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- writes a route reveal's widened project scope back to the persisted sidebar scope and clears selection
  useEffect(() => {
    if (!revealWidensScope) return;
    clearSelection();
    setPersistedProjectScopeKeys([]);
  }, [clearSelection, revealWidensScope, setPersistedProjectScopeKeys]);
  const revealActiveRow = useActiveRowReveal(routeReveal, routeRowThreadKey);
  const [departingThreadKey, setDepartingThreadKey] = useState<string | null>(null);
  if (departingThreadKey !== null && departingThreadKey !== routeThreadKey) {
    setDepartingThreadKey(null);
  }
  const departRouteThread = (threadKey: string) => setDepartingThreadKey(threadKey);
  const stayOnRouteThread = (threadKey: string) =>
    setDepartingThreadKey((current) => (current === threadKey ? null : current));
  const showProjectEnvironments = projectGroupsSpanEnvironments(projectGroups);
  const rowLayout = resolveSidebarRowLayout(storedRowLayout);
  const scopedProjectGroups = revealWidensScope ? [] : chosenProjectGroups;
  const scopedProjectRefs = scopedProjectGroups.flatMap((project) => project.memberProjectRefs);
  const projectScopedKeys = revealWidensScope ? null : chosenScopeProjectKeys;
  const scopedProjectKeys =
    selectedEnvironmentId === null
      ? projectScopedKeys
      : new Set(
          projectGroups
            .flatMap((group) => group.memberProjectRefs)
            .filter((ref) => ref.environmentId === selectedEnvironmentId)
            .map((ref) => `${ref.environmentId}:${ref.projectId}`)
            .filter((key) => projectScopedKeys === null || projectScopedKeys.has(key)),
        );
  const openRouteThread =
    routeThreadKey === null
      ? undefined
      : threads.find((candidate) => threadShellKey(candidate) === routeThreadKey);
  const openRouteProjectKey =
    openRouteThread === undefined
      ? null
      : `${openRouteThread.environmentId}:${openRouteThread.projectId}`;
  const sectionProjects = projects.filter(
    (project) =>
      scopedProjectKeys === null ||
      scopedProjectKeys.has(`${project.environmentId}:${project.id}`) ||
      `${project.environmentId}:${project.id}` === openRouteProjectKey,
  );
  const recentVisible = recentViewRequested;
  const archivedRecent = useArchivedThreadSnapshots(
    recentVisible &&
      showRecentSettled &&
      recentScope !== "changes" &&
      isRecentDateScope(recentScope)
      ? connectedEnvironmentIds
      : [],
  );
  const recentProjects = new Set(
    sectionProjects.map((project) => `${project.environmentId}:${project.id}`),
  );
  const recentThreads = visibleShells.filter(
    (thread) =>
      recentProjects.has(`${thread.environmentId}:${thread.projectId}`) &&
      thread.id !== OTIS_THREAD_ID &&
      !workKeys.has(threadShellKey(thread)),
  );
  const recentCount = sectionLayoutEnabled ? recentFollowUpCount(recentThreads) : 0;
  const draftSessions = useComposerDraftStore((store) => store.draftThreadsByThreadKey);
  const sectionDraftIds = new Set<DraftId>();
  const sectionDrafts = new Map<string, SectionDraft[]>();
  if (
    sectionLayoutEnabled &&
    Object.values(draftSessions).some((draft) => draft.sectionId != null)
  ) {
    const listedThreadKeys = new Set(threads.map(threadShellKey));
    for (const [id, draft] of Object.entries(draftSessions)) {
      if (draft.sectionId == null) continue;
      const projectKey = `${draft.environmentId}:${draft.projectId}` as const;
      if (scopedProjectKeys !== null && !scopedProjectKeys.has(projectKey)) continue;
      const project = projectByKey.get(projectKey);
      if (!project?.sections?.some((section) => section.id === draft.sectionId)) continue;
      const draftId = DraftId.make(id);
      sectionDraftIds.add(draftId);
      const ref = draft.promotedTo ?? scopeThreadRef(draft.environmentId, draft.threadId);
      if (listedThreadKeys.has(scopedThreadKey(ref))) continue;
      const key = projectSectionDropId(
        scopeProjectRef(draft.environmentId, draft.projectId),
        draft.sectionId,
      );
      const rows = sectionDrafts.get(key) ?? [];
      rows.push({
        id: draft.threadId,
        draftId,
        createdAt: draft.createdAt,
        promoting: draft.promotedTo != null,
      });
      sectionDrafts.set(key, rows);
    }
  }
  const searchEnvironmentLabels =
    environmentLabelById.size > 1
      ? Object.fromEntries(
          connectedEnvironmentIds.flatMap((environmentId) => {
            const label = environmentLabelById.get(environmentId);
            return label === undefined ? [] : [[environmentId, label]];
          }),
        )
      : undefined;
  const threadSearch = useThreadSearch(connectedEnvironmentIds, threadSearchQuery, {
    ...(scopedProjectGroups.length === 0
      ? {}
      : { projectIdsByEnvironment: groupProjectIdsByEnvironment(scopedProjectRefs) }),
    ...(searchEnvironmentLabels === undefined
      ? {}
      : { environmentLabels: searchEnvironmentLabels }),
  });
  const routeDraftIdForRows = routeTarget?.kind === "draft" ? routeTarget.draftId : null;
  const draftTerminalLabels = useDraftTerminalLabels();

  const openProjectSettings = useStableCallback(
    (projectGroup: SidebarProjectSnapshot, projectRef?: ScopedProjectRef) => {
      if (isMobile) {
        setOpenMobile(false);
      }
      void router.navigate({
        to: "/projects/$projectKey",
        params: {
          projectKey: getSidebarProjectSettingsKey(
            projectGroup,
            projectGroupingSettings,
            projects,
            projectRef,
          ),
        },
      });
    },
  );
  const scheduleEnvironmentIds = [...new Set(projects.map((project) => project.environmentId))];
  const schedulePermissions = useAtomValue(
    sidebarSchedulePermissionsAtom(environmentIdsKey(scheduleEnvironmentIds)),
  );
  const canMakeSchedule = (environmentId: EnvironmentId) =>
    schedulePermissions[scheduleEnvironmentIds.indexOf(environmentId)] === true;
  const canMakeProjectSchedule = (group: SidebarProjectSnapshot) =>
    group.memberProjects.some(
      (project) =>
        (selectedEnvironmentId === null || project.environmentId === selectedEnvironmentId) &&
        canMakeSchedule(project.environmentId),
    );
  const openScheduledTasks = useStableCallback(
    (
      group?: SidebarProjectSnapshot,
      create: boolean = false,
      projectRef?: ScopedProjectRef,
      sectionId?: string | null,
    ) => {
      if (isMobile) setOpenMobile(false);
      const creationProject =
        projectRef ??
        group?.memberProjectRefs.find(
          (member) =>
            (selectedEnvironmentId === null || member.environmentId === selectedEnvironmentId) &&
            canMakeSchedule(member.environmentId),
        );
      void router.navigate({
        to: "/settings/scheduled-tasks",
        search: {
          project: group?.projectKey,
          machine: group
            ? (projectRef?.environmentId ?? selectedEnvironmentId ?? undefined)
            : undefined,
          checkout: projectRef
            ? group?.memberProjects.find(
                (member) =>
                  member.environmentId === projectRef.environmentId &&
                  member.id === projectRef.projectId,
              )?.physicalProjectKey
            : undefined,
          ...(create
            ? {
                create: true as const,
                ...(creationProject
                  ? {
                      projectId: creationProject.projectId,
                      environmentId: creationProject.environmentId,
                    }
                  : {}),
              }
            : {}),
          ...(sectionId === undefined
            ? {}
            : {
                section:
                  sectionId === null
                    ? "none"
                    : JSON.stringify([projectRef?.environmentId, projectRef?.projectId, sectionId]),
              }),
        },
      });
    },
  );
  const openProjectSectionSchedules = (
    project: ScopedProjectRef,
    create = false,
    sectionId?: string | null,
  ) => {
    const group = projectGroups.find((candidate) =>
      candidate.memberProjectRefs.some(
        (member) =>
          member.environmentId === project.environmentId && member.projectId === project.projectId,
      ),
    );
    if (group) openScheduledTasks(group, create, project, sectionId);
  };
  const { canPinProjectGroup: canPinProject, setProjectGroupPinned } = useProjectPin();
  const [draggedProjectKey, setDraggedProjectKey] = useState<string | null>(null);
  const draggedProject =
    draggedProjectKey === null
      ? undefined
      : projectGroups.find((group) => group.projectKey === draggedProjectKey);
  const dropProject = useStableCallback((target: SidebarProjectSnapshot) => {
    if (!draggedProject) return;
    useUiStateStore
      .getState()
      .reorderProjects(
        projectGroups,
        projectGroups.indexOf(draggedProject),
        projectGroups.indexOf(target),
      );
    setDraggedProjectKey(null);
  });
  const startThreadInProjectFolder = useStableCallback((group: SidebarProjectSnapshot) => {
    if (isMobile) setOpenMobile(false);
    const [entry] = buildSidebarProjectPickerEntries({
      groups: [group],
      preferredProjectRef: resolveThreadActionProjectRef({
        ...newThreadContext,
        activeThread: newThreadContext.activeThread ?? undefined,
      }),
    });
    const target = entry?.targetProject ?? group;
    void handleNewThread(scopeProjectRef(target.environmentId, target.id));
  });
  const handleProjectFolderContextMenu = useStableCallback(
    (
      group: SidebarProjectSnapshot,
      position: { x: number; y: number },
      source: ContextMenuSource,
    ) => {
      const api = readLocalApi();
      if (!api) return;
      void (async () => {
        const clicked = await settlePromise(() =>
          api.contextMenu.show(
            [
              { id: "new-thread", label: gt`New thread` },
              { id: "scheduled-tasks", label: gt`Scheduled tasks` },
              {
                id: "make-schedule",
                label: gt`Make schedule`,
                disabled: !canMakeProjectSchedule(group),
              },
              { id: "copy-path", label: gt`Copy path` },
              ...(canPinProject(group)
                ? [
                    group.pinned
                      ? { id: "unpin", label: gt`Unpin project`, icon: "pin-off" }
                      : { id: "pin", label: gt`Pin project`, icon: "pin" },
                  ]
                : []),
              { id: "project-settings", label: gt`Project settings`, icon: "settings" },
            ],
            position,
            source,
          ),
        );
        if (clicked._tag === "Failure") return;
        switch (clicked.value) {
          case "new-thread":
            startThreadInProjectFolder(group);
            return;
          case "scheduled-tasks":
            openScheduledTasks(group);
            return;
          case "make-schedule":
            if (canMakeProjectSchedule(group)) openScheduledTasks(group, true);
            return;
          case "copy-path":
            copyPathToClipboard(group.workspaceRoot, { path: group.workspaceRoot });
            return;
          case "pin":
          case "unpin":
            setProjectGroupPinned(group, clicked.value === "pin");
            return;
          case "project-settings":
            openProjectSettings(group);
            return;
        }
      })();
    },
  );

  const {
    pinnedThreads,
    draggableThreadKeys,
    activeThreads,
    workingThreads,
    snoozedThreads,
    settledThreads,
    visibleThreads,
    inboxReturnAt,
    workingShelfEnabled,
    snoozeNow,
    searchableThreads,
    settledVisibleCount,
    settledCount,
    olderSettledShelf,
    olderSettledFailed,
    hiddenSettledCount,
    showMoreSettled,
    settledShelfExpanded,
    toggleSettledShelf,
    snoozedShelfExpanded,
    toggleSnoozedShelf,
    workingShelfExpanded,
    toggleWorkingShelf,
    projectFolders,
    toggleProjectFolder,
    toggleProjectFolderShowAll,
    renderedSettledThreads,
    visibleSnoozedThreads,
    visibleWorkingThreads,
    orderedThreadKeys: shelfOrderedThreadKeys,
    threadByKey: shelfThreadByKey,
    settledThreadKeys,
    snoozedThreadKeys,
    sectionByThreadKey,
    pinnedKeys,
    activeKeys,
    childrenByParentKey,
  } = useSidebarThreads({
    sectionLayoutEnabled,
    projectScopeKey,
    scopedProjectKeys,
    serverConfigs,
    connectedEnvironmentIds,
    optimisticDrop,
    threads: listedThreads,
    delegatedUnderParent,
    routeRowThreadKey,
    departingThreadKey,
    folderGroups: boringSidebarEnabled
      ? scopedProjectGroups.length === 0
        ? // An archived project keeps a folder for its active threads, below the rest.
          [...scopeGroups, ...projectGroups.filter((project) => project.archived)]
        : scopedProjectGroups
      : null,
    keepEmptyFolders: (group) =>
      scopedProjectGroups.length > 0 || (group.pinned && !group.archived),
  });
  const recentGroups =
    recentVisible && recentScope !== "changes"
      ? groupRecentThreads(
          [
            ...recentThreads,
            ...archivedRecent.snapshots.flatMap(({ environmentId, snapshot }) =>
              snapshot.threads
                .filter((thread) => recentProjects.has(`${environmentId}:${thread.projectId}`))
                .map((thread) => presentThreadShell(environmentId, thread)),
            ),
          ],
          recentScope,
          showRecentSettled,
          Date.parse(snoozeNow),
        )
      : [];
  const recentRows = recentGroups.flatMap((group) => group.threads);
  const threadByKey = recentVisible
    ? new Map(recentRows.map((thread) => [threadShellKey(thread), thread]))
    : sectionLayoutEnabled
      ? new Map(
          [
            ...flattenSidebarThreadTree(searchableThreads, childrenByParentKey),
            ...workCandidates,
          ].map((thread) => [threadShellKey(thread), thread]),
        )
      : shelfThreadByKey;
  const allOrderedThreadKeys = recentVisible
    ? recentRows.map(threadShellKey)
    : sectionLayoutEnabled
      ? [
          ...(otisWorkExpanded
            ? flattenSidebarThreadTree(workRoots, childrenByParentKey).map(threadShellKey)
            : []),
          ...sectionProjects.flatMap((project) =>
            groupThreadsIntoSections(
              sortProjectSections(
                project.sections ?? [],
                searchableThreads.filter(
                  (thread) =>
                    thread.environmentId === project.environmentId &&
                    thread.projectId === project.id,
                ),
                project.sectionSortOrder,
              ),
              searchableThreads.filter(
                (thread) =>
                  thread.environmentId === project.environmentId &&
                  thread.projectId === project.id &&
                  !workKeys.has(threadShellKey(thread)),
              ),
              project.unsortedSectionCollapsed ?? false,
              nativeSourceOnly,
            ).flatMap((group) =>
              group.collapsed ||
              ("parentSectionId" in group &&
                project.sections?.some(
                  (section) => section.id === group.parentSectionId && section.collapsed,
                ))
                ? []
                : flattenSidebarThreadTree(group.threads, childrenByParentKey).map(threadShellKey),
            ),
          ),
        ]
      : shelfOrderedThreadKeys;

  const setThreadGroups = useSetThreadGroups();
  const {
    outlines,
    groupOutlines,
    groupOutlinesByGroup,
    toggleGroup,
    orderedThreadKeys: outlineOrderedThreadKeys,
  } = useSidebarOutlines({
    loadedThreads: threads,
    sections: [
      ["pinned", pinnedThreads],
      ["active", projectFolders === null ? activeThreads : []],
      ["working", workingShelfExpanded ? visibleWorkingThreads : []],
      ["snoozed", snoozedShelfExpanded ? visibleSnoozedThreads : []],
      ["settled", settledShelfExpanded ? renderedSettledThreads : []],
    ],
    routeKey: routeRowThreadKey,
    threadKeys: allOrderedThreadKeys,
    settledThreads,
  });
  const orderedThreadKeys =
    recentVisible || sectionLayoutEnabled ? allOrderedThreadKeys : outlineOrderedThreadKeys;
  // Unpin group also covers pinned members the outline hides (other projects, snoozed, settled),
  // since any of them would bring the group back to Pinned.
  const pinnedThreadsByGroup = threadGroups(
    threads.filter((thread) => thread.archivedAt === null && thread.pinnedAt != null),
  );
  const groupPinTargets = (outline: Parameters<typeof SidebarThreadGroup>[0]["outline"]) =>
    outline.section === "pinned"
      ? (pinnedThreadsByGroup.get(outline.group.id) ?? EMPTY_THREADS)
      : outline.members;
  // Ranked across environments as the palette ranks them, so one
  // environment's list does not sit above another's better matches; rows
  // lock in place once multi-environment responses settle or the user navigates.
  const searchCandidates = isSearchingThreads
    ? filterSearchableThreads(searchableThreads)
    : searchableThreads;
  const searchProjectTitleOf = (thread: EnvironmentThreadShell) => {
    const project = projectByKey.get(`${thread.environmentId}:${thread.projectId}`);
    return project && !project.isScratch ? project.title : null;
  };
  const searchEnvironmentLabelOf =
    environmentLabelById.size > 1
      ? (thread: EnvironmentThreadShell) => environmentLabelById.get(thread.environmentId) ?? null
      : undefined;
  const threadByMatchKey =
    threadSearch.matches.length === 0
      ? null
      : new Map(
          searchCandidates.map((thread) => [
            threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id }),
            thread,
          ]),
        );
  const rankedServerMatches =
    threadByMatchKey === null
      ? []
      : rankMessageMatches(
          threadSearch.matches,
          (match) => {
            const thread = threadByMatchKey.get(threadSearchMatchKey(match));
            return thread
              ? threadSearchSubject(
                  thread,
                  searchProjectTitleOf(thread),
                  searchEnvironmentLabelOf?.(thread),
                )
              : undefined;
          },
          foldSearchQuery(threadSearchQuery),
          // oxlint-disable-next-line react/purity -- Recency ranking samples the clock when the search matches change; the compiler recomputes it only then.
          Date.now(),
          // A list filter, as on mobile: a pick would move rows unexplained.
          { picks: false },
        );
  const serverMatchByKey = new Map(
    rankedServerMatches.map((match) => [threadSearchMatchKey(match), match] as const),
  );
  const [shownMessageOrder, setShownMessageOrder] = useState<ShownOrder | null>(null);
  const messageOrder = nextShownOrder(
    shownMessageOrder,
    threadSearch.query,
    [...serverMatchByKey.keys()],
    Number.POSITIVE_INFINITY,
    { locked: searchHighlightKey !== null || threadSearch.isSettled },
  );
  if (messageOrder !== shownMessageOrder) setShownMessageOrder(messageOrder);
  const { titleMatches: threadTitleResults, contentMatches: threadContentResults } =
    searchThreadList(searchCandidates, threadSearchQuery, new Set(messageOrder.keys), undefined, {
      projectTitleOf: searchProjectTitleOf,
      ...(searchEnvironmentLabelOf === undefined
        ? {}
        : { environmentLabelOf: searchEnvironmentLabelOf }),
      titleLimit: 50,
    });
  const sectionSearchQuery = foldSearchQuery(threadSearchQuery);
  const sectionSearchResults =
    sectionLayoutEnabled && sectionSearchQuery
      ? sectionProjects.flatMap((project) =>
          (project.sections ?? [])
            .filter(
              (section) =>
                section.name !== "Otis work" &&
                foldSearchQuery(section.name).includes(sectionSearchQuery),
            )
            .map((section) => ({
              kind: "section" as const,
              key: projectSectionDropId(
                scopeProjectRef(project.environmentId, project.id),
                section.id,
              ),
              project,
              section,
            })),
        )
      : [];
  const sidebarSearchResults = [
    ...sectionSearchResults,
    ...[...threadTitleResults, ...threadContentResults]
      .filter((thread) => !sectionLayoutEnabled || !isSectionHelperThread(thread))
      .map((thread) => ({ kind: "thread" as const, key: threadShellKey(thread), thread })),
  ];
  // Only rows listed for their messages show one, and open find on it.
  const threadSearchMatchByKey = new Map(
    threadContentResults.flatMap((thread) => {
      const key = threadSearchMatchKey({
        environmentId: thread.environmentId,
        threadId: thread.id,
      });
      const match = serverMatchByKey.get(key);
      return match ? [[key, match] as const] : [];
    }),
  );
  const searchResultKeys = showRecentSearches
    ? recentSearches
    : sidebarSearchResults.map((result) => result.key);

  // The highlight follows its result, so rows that arrive late do not move
  // it under Enter; a new query starts at the top.
  const searchHighlightIndex =
    searchHighlightKey === null ? -1 : searchResultKeys.indexOf(searchHighlightKey);
  const activeSearchResultIndex = showRecentSearches
    ? searchHighlightIndex
    : Math.max(0, searchHighlightIndex);
  if (searchHighlightIndex < 0 && !scrollActiveSearchResult) {
    setScrollActiveSearchResult(true);
  }
  const highlightSearchResult = (index: number, keyboard: boolean) => {
    setScrollActiveSearchResult(keyboard);
    setIsKeyboardSearchHighlight(keyboard);
    setSearchHighlightKey(searchResultKeys[index] ?? null);
  };

  const orderedThreadKeysRef = useRef(orderedThreadKeys);
  // Read changing maps/sets through refs so streamed events preserve row callbacks.
  const threadByKeyRef = useRef(threadByKey);
  const settledThreadKeysRef = useRef(settledThreadKeys);
  const snoozedThreadKeysRef = useRef(snoozedThreadKeys);

  const { draftIds, routeDraftComposer } = useSidebarDrafts(
    scopedProjectKeys,
    routeDraftIdForRows,
    draftTerminalLabels,
    sectionDraftIds,
  );
  // Draft rows sit above the threads, so jumps and traversal reach them first.
  // Search hides them, so they drop out while it is open.
  const listedDraftIds = showThreadList ? draftIds : EMPTY_DRAFT_IDS;
  const draftIdByRowKey = new Map<string, DraftId>(listedDraftIds.map((id) => [`draft:${id}`, id]));
  const orderedRowKeys = [...draftIdByRowKey.keys(), ...orderedThreadKeys];
  const routeDraftRowKey = `draft:${routeDraftIdForRows}`;
  const routeRowKey = draftIdByRowKey.has(routeDraftRowKey) ? routeDraftRowKey : routeRowThreadKey;

  const jumpLabelByKey = (() => {
    const mapping = new Map<string, string>();
    for (const [index, rowKey] of orderedRowKeys.entries()) {
      const jumpCommand = threadJumpCommandForIndex(index);
      if (!jumpCommand) break;
      const label = shortcutLabelForCommand(keybindings, jumpCommand);
      if (label) mapping.set(rowKey, label);
    }
    return mapping;
  })();

  const navigateToThread = (
    threadRef: ScopedThreadRef,
    state?: HistoryState,
    activitySource?: ActivitySource,
  ) => {
    recordLocalActivityNavigation(
      threadRef,
      activitySource ? readRouteThreadKey(router) : null,
      activitySource,
    );
    if (useThreadSelectionStore.getState().selectedThreadKeys.size > 0) {
      clearSelection();
    }
    if (isMobile) {
      setOpenMobile(false);
    }
    return router.navigate({
      to: "/$environmentId/$threadId",
      params: buildThreadRouteParams(threadRef),
      ...(state ? { state } : {}),
    });
  };

  const activateSectionThread = useStableCallback((ref: ScopedThreadRef) =>
    navigateToThread(ref, undefined, "section_list"),
  );
  const activateRecentThread = useStableCallback((ref: ScopedThreadRef) =>
    navigateToThread(ref, undefined, "recent_view"),
  );

  const navigateToDraft = (draftId: DraftId, state?: HistoryState) => {
    clearSelection();
    if (isMobile) {
      setOpenMobile(false);
    }
    return router.navigate({
      to: "/draft/$draftId",
      params: { draftId },
      ...(state ? { state } : {}),
    });
  };

  const handleFileDrop = async (target: ScopedThreadRef | DraftId, files: File[]) => {
    const location =
      typeof target === "string"
        ? ({ to: "/draft/$draftId", params: { draftId: target } } as const)
        : ({ to: "/$environmentId/$threadId", params: buildThreadRouteParams(target) } as const);
    const landedBefore = router.buildLocation(location).pathname === router.state.location.pathname;
    if (landedBefore) {
      queuePendingFileDrop({ target, files });
      return;
    }

    // Hand files to the composer only once this drop's own history entry commits. Wait on that
    // entry, not navigate: TanStack leaves navigate pending when a blocker declines the push,
    // and settles it early when a later navigation starts.
    const navigationId = claimFileDropNavigationId();
    const settled = Promise.withResolvers<void>();
    let queuedId: string | null = null;
    const unsubscribeCommit = router.history.subscribe(({ location }) => {
      if (location.state.sidebarFileDropId !== navigationId) return;
      if (queuedId === null) queuedId = queuePendingFileDrop({ target, files });
      settled.resolve();
    });
    const unsubscribeBlocked = onNavigationBlocked(router.history, (state) => {
      if (state.sidebarFileDropId === navigationId) settled.resolve();
    });
    const state = { sidebarFileDropId: navigationId };
    const navigation =
      typeof target === "string" ? navigateToDraft(target, state) : navigateToThread(target, state);
    navigation.catch(() => {
      if (queuedId !== null) clearPendingFileDrop(queuedId);
      settled.resolve();
    });
    await settled.promise;
    unsubscribeCommit();
    unsubscribeBlocked();
  };

  const savedSearchScrollTopRef = useRef<number | null>(null);
  const rememberThreadListScroll = () => {
    if (!showThreadList || savedSearchScrollTopRef.current !== null) return;
    const viewport = sidebarContentRef.current?.closest<HTMLElement>(
      "[data-slot='scroll-area-viewport']",
    );
    savedSearchScrollTopRef.current = viewport ? viewport.scrollTop : null;
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- restore sidebar scroll once history closes and the thread rows mount again
  useLayoutEffect(() => {
    if (!showThreadList || savedSearchScrollTopRef.current === null) return;
    const viewport = sidebarContentRef.current?.closest<HTMLElement>(
      "[data-slot='scroll-area-viewport']",
    );
    if (viewport) viewport.scrollTop = savedSearchScrollTopRef.current;
    savedSearchScrollTopRef.current = null;
  }, [showThreadList, savedSearchScrollTopRef]);
  const changeThreadSearch = (query: string) => {
    if (linkedSection) useSectionLinkStore.setState({ target: null, shouldScroll: false });
    if (query.trim().length > 0) rememberThreadListScroll();
    setThreadSearchQuery(query);
    setScrollActiveSearchResult(true);
    setIsKeyboardSearchHighlight(false);
    setSearchHighlightKey(null);
  };
  const clearThreadSearch = () => {
    useSearchQueryHistoryStore.getState().remember(threadSearchQuery);
    changeThreadSearch("");
  };
  const selectThreadSearchResult = (thread: EnvironmentThreadShell) => {
    const ref = scopeThreadRef(thread.environmentId, thread.id);
    // A row listed for a message match opens find on it, as the palette does.
    const match = threadSearchMatchByKey.get(
      threadSearchMatchKey({ environmentId: thread.environmentId, threadId: thread.id }),
    );
    const query = threadSearch.query;
    trackLocalActivity({ ev: "search", queryLen: threadSearchQuery.length });
    if (sectionLayoutEnabled) {
      // Going to the chat centers it, so the list does not return to where the search began.
      savedSearchScrollTopRef.current = null;
      threadSearchInputRef.current?.blur();
      clearThreadSearch();
    } else useSearchQueryHistoryStore.getState().remember(threadSearchQuery);
    void navigateToThread(ref, undefined, "search");
    if (match) openThreadFindOnQuery(scopedThreadKey(ref), findForMessageMatch(match, query));
  };
  const selectSectionSearchResult = async ({
    project,
    section,
  }: (typeof sectionSearchResults)[number]) => {
    trackLocalActivity({ ev: "search", queryLen: threadSearchQuery.length });
    savedSearchScrollTopRef.current = null;
    threadSearchInputRef.current?.blur();
    clearThreadSearch();
    // The user asked for this section: open it and scroll to it once (its saved collapse is kept).
    // When the section opens its newest chat, going there centers that chat.
    revealSection(
      {
        environmentId: project.environmentId,
        projectId: project.id,
        sectionId: section.id,
        parentSectionId: section.parentSectionId,
      },
      { scroll: true },
    );
    await router.navigate({
      to: "/section/$sectionId",
      params: { sectionId: section.id },
    });
  };
  const handleThreadSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape" && !showThreadList) {
      event.preventDefault();
      event.stopPropagation();
      if (isSearchingThreads) clearThreadSearch();
      else event.currentTarget.blur();
      return;
    }
    const count = searchResultKeys.length;
    if (count === 0) {
      if (event.key === "Enter" && isSearchingThreads)
        useSearchQueryHistoryStore.getState().remember(threadSearchQuery);
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      const from = activeSearchResultIndex < 0 && step < 0 ? 0 : activeSearchResultIndex;
      highlightSearchResult((from + step + count) % count, true);
      return;
    }
    if (event.key === "Enter" && activeSearchResultIndex >= 0) {
      event.preventDefault();
      if (showRecentSearches) {
        changeThreadSearch(recentSearches[activeSearchResultIndex]!);
        return;
      }
      const result = sidebarSearchResults[activeSearchResultIndex];
      if (result?.kind === "section") void selectSectionSearchResult(result);
      else if (result) selectThreadSearchResult(result.thread);
    }
  };

  // The ref write stops the compiler memoizing this, and every row receives it.
  const startThreadRename = useStableCallback((threadRef: ScopedThreadRef, title: string) => {
    if (!readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope)) return;
    setRenamingThreadRef(threadRef);
    setRenamingTitle(title);
    renamingOriginalTitleRef.current = title;
  });
  const cancelThreadRename = () => setRenamingThreadRef(null);
  const commitThreadRename = (threadRef: ScopedThreadRef, title: string) => {
    const originalTitle = renamingOriginalTitleRef.current;
    void (async () => {
      if (!readEnvironmentScope(threadRef.environmentId, AuthOrchestrationOperateScope)) return;
      const trimmed = title.trim();
      setRenamingThreadRef(null);
      if (trimmed.length === 0) {
        toastManager.add({ type: "warning", title: gt`Thread title cannot be empty` });
        return;
      }
      if (trimmed === originalTitle) return;
      markUserChatAction(scopedThreadKey(threadRef), "retitled");
      const result = await updateThreadMetadata({
        environmentId: threadRef.environmentId,
        input: { threadId: threadRef.threadId, title: trimmed, renameTitle: true },
      });
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to rename thread`,
            description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  };

  const readOpensPullRequestsInRightPanel = useStableCallback(() => routeThreadRef !== null);
  const handleThreadClick = (
    event: ReactMouseEvent,
    threadRef: ScopedThreadRef,
    waiting?: WaitingOnYouEntry,
    activitySource: ActivitySource = "section_list",
  ) => {
    if (isSidebarNestedLinkClick(event.target)) return;
    const isMac = isMacPlatform(navigator.platform);
    const isModClick = isMac ? event.metaKey : event.ctrlKey;
    const threadKey = scopedThreadKey(threadRef);
    const openThreadKey =
      routeRowThreadKey !== null && orderedThreadKeysRef.current.includes(routeRowThreadKey)
        ? routeRowThreadKey
        : null;
    if (isModClick) {
      event.preventDefault();
      toggleThreadSelection(threadKey, openThreadKey);
      return;
    }
    if (event.shiftKey) {
      event.preventDefault();
      rangeSelectTo(threadKey, orderedThreadKeysRef.current, openThreadKey);
      return;
    }
    // macOS keeps counting quick clicks across rows, so only the open row's trailing click is a double-click.
    if (routeThreadKey === threadKey) {
      if (isTrailingDoubleClick(event.detail)) return;
      // Staying on the same route skips the usual thread-entry focus effect.
      if (event.detail === 1 && !isMobile && !window.matchMedia("(pointer: coarse)").matches) {
        const { terminalOpen } = selectThreadTerminalUiState(
          useTerminalUiStateStore.getState().terminalUiStateByThreadKey,
          threadRef,
        );
        if (!terminalOpen) composerRef?.current?.focusAtEnd();
      }
    }
    // Direct sidebar browsing clears any prior go-to return banner instead of pushing a jump.
    if (!waiting && activitySource === "section_list") {
      markDirectSidebarClick();
    }
    navigateToThread(
      waiting ? resolveThreadOpenRoute(threadRef, waiting.thread.source, false) : threadRef,
      undefined,
      waiting ? "waiting_group" : activitySource,
    );
    if (routeThreadKey !== threadKey) return;
    const doc = event.currentTarget.ownerDocument;
    restoreFocusOnThreadReenter(threadRef, doc);
    if (renamingThreadKey === threadKey) return;
    // Focus left the row, so its own F2 rename cannot see the key; honour F2 as the next key.
    const disarm = () => {
      doc.removeEventListener("keydown", onNextKey, true);
      doc.removeEventListener("pointerdown", disarm, true);
    };
    const onNextKey = (keyEvent: KeyboardEvent) => {
      disarm();
      const thread = threadByKeyRef.current.get(threadKey);
      if (keyEvent.key !== "F2" || keyEvent.defaultPrevented || !thread) return;
      // Focus may be back in a terminal, which must not also send F2 to its program.
      keyEvent.preventDefault();
      keyEvent.stopPropagation();
      startThreadRename(threadRef, thread.title);
    };
    doc.addEventListener("keydown", onNextKey, true);
    doc.addEventListener("pointerdown", disarm, true);
  };
  const toggleThreadChildren = useStableCallback(
    (ref: ScopedThreadRef, childrenExpanded: boolean) => {
      // A parent that going to a chat opened folds back on the user's click; it was never saved open.
      if (!childrenExpanded && collapseRevealedParent(scopedThreadKey(ref))) return;
      void updateThreadMetadata({
        environmentId: ref.environmentId,
        input: { threadId: ref.threadId, childrenExpanded },
      }).then((result) => reportProjectFailure(gt`Failed to update child chats`, result, messages));
    },
  );
  const handleThreadClickStable = useStableCallback(handleThreadClick);
  const handleRecentThreadClick = useStableCallback(
    (event: ReactMouseEvent, ref: ScopedThreadRef) =>
      handleThreadClick(event, ref, undefined, "recent_view"),
  );
  const changeThreadFollowUp = useStableCallback(
    async (threadRef: ScopedThreadRef, followUp: boolean) => {
      const result = await setFollowUp({
        environmentId: threadRef.environmentId,
        input: { threadId: threadRef.threadId, followUp },
      });
      reportProjectFailure(gt`Could not update follow-up`, result, messages);
    },
  );

  // Snapshot navigation before partition mutation; background parks use a null plan.
  const planForwardNavigation = (
    threadKey: string,
    coParkingKeys?: ReadonlySet<string>,
    wrap = true,
  ): (() => void) | null => {
    if (readRouteThreadKey(router) !== threadKey) return null;
    const shell = threadByKeyRef.current.get(threadKey);
    const orderedKeys = orderedThreadKeysRef.current;
    const settledKeys = settledThreadKeysRef.current;
    const snoozedKeys = snoozedThreadKeysRef.current;
    const anchorKey = routeThreadKey === threadKey ? routeRowThreadKey : null;
    const currentIndex = orderedKeys.indexOf(anchorKey ?? threadKey);
    const nextCardRefs =
      currentIndex === -1
        ? []
        : [
            ...orderedKeys.slice(currentIndex + 1),
            ...(wrap ? orderedKeys.slice(0, currentIndex) : []),
          ].flatMap((key) => {
            const thread = threadByKeyRef.current.get(key);
            return thread &&
              !settledKeys.has(key) &&
              !snoozedKeys.has(key) &&
              !coParkingKeys?.has(key)
              ? [scopeThreadRef(thread.environmentId, thread.id)]
              : [];
          });
    return () => {
      // Another client can delete, settle or snooze a candidate while the park is pending.
      const now = new Date().toISOString();
      const nextRef = nextCardRefs.find((ref) => {
        const thread = readThreadShell(ref);
        return (
          thread !== null &&
          thread.settledOverride !== "settled" &&
          !effectiveSnoozed(thread, { now })
        );
      });
      if (nextRef) navigateToThread(nextRef);
      else if (shell) void handleNewThread(scopeProjectRef(shell.environmentId, shell.projectId));
      else void router.navigate({ to: "/" });
    };
  };

  const attemptSettle = (
    threadRef: ScopedThreadRef,
    opts: { coSettlingKeys?: ReadonlySet<string> } = {},
  ) => {
    void (async () => {
      const threadKey = scopedThreadKey(threadRef);
      if (settlingThreadKeysRef.current.has(threadKey)) return;
      markUserChatAction(threadKey, "settled");
      settlingThreadKeysRef.current.add(threadKey);
      const navigateAfterSettle = planForwardNavigation(threadKey, opts.coSettlingKeys);
      if (navigateAfterSettle) departRouteThread(threadKey);
      const result = await settleThread(threadRef);
      settlingThreadKeysRef.current.delete(threadKey);
      if (result._tag === "Failure") {
        stayOnRouteThread(threadKey);
        if (!isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt`Failed to settle thread`,
              description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
            }),
          );
        }
        return;
      }
      if (
        shouldNavigateAfterThreadPark({
          threadKey,
          currentThreadKey: readRouteThreadKey(router),
          action: "settle",
          now: new Date().toISOString(),
          thread: readThreadShell(threadRef),
        })
      ) {
        navigateAfterSettle?.();
      } else {
        stayOnRouteThread(threadKey);
      }
    })();
  };
  const attemptSettleStable = useStableCallback(attemptSettle);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this sidebar's settle handler in the module-level settleAndAdvance registry
  useEffect(() => registerSettleAndAdvance(attemptSettleStable), [attemptSettleStable]);
  // Send-and-next stops at the end of the list (new thread) instead of wrapping to the top.
  const planNextThreadStable = useStableCallback(
    (threadRef: ScopedThreadRef) =>
      planForwardNavigation(scopedThreadKey(threadRef), undefined, false) ?? (() => {}),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this sidebar's list order in the module-level advanceToNextThread registry
  useEffect(() => registerAdvanceToNextThread(planNextThreadStable), [planNextThreadStable]);
  const settleThreads = (threadKeys: readonly string[]) => {
    const coSettlingKeys = new Set(threadKeys);
    for (const threadKey of threadKeys) {
      const thread = threadByKeyRef.current.get(threadKey);
      if (!thread || thread.settledOverride === "settled") continue;
      attemptSettle(scopeThreadRef(thread.environmentId, thread.id), { coSettlingKeys });
    }
  };
  const attemptUnsettle = (threadRef: ScopedThreadRef) => {
    markUserChatAction(scopedThreadKey(threadRef), "unsettled");
    void (async () => {
      const result = await unsettleThread(threadRef);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to un-settle thread`,
            description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  };
  const attemptUnsnooze = (threadRef: ScopedThreadRef) => {
    markUserChatAction(scopedThreadKey(threadRef), "unsnoozed");
    void (async () => {
      const result = await unsnoozeThread(threadRef);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to wake thread`,
            description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  };
  const restrictBelowPins: Modifier = (args) =>
    restrictBelowSidebarLabel(args, dragLabelOffsetRef.current);
  const restrictCarriedRows: Modifier = (args) =>
    restrictCarriedRowsToScrollContent(args, dragCarriedRef.current);
  const dndModifiers = [
    restrictToVerticalAxis,
    restrictBelowPins,
    restrictToFirstScrollableAncestor,
    // Last: keeping the heading on screen must not push its members past the content end.
    restrictCarriedRows,
  ];
  const attachListMotionRef = (node: HTMLUListElement) => {
    threadListRef.current = node;
    const motion = createSidebarListMotion(node);
    listMotionRef.current = motion;
    motion.update(false);
    const shiftGuard = createSidebarShiftGuard(node);
    shiftGuardRef.current = shiftGuard;
    return () => {
      // Search replaces this list while the Sidebar stays mounted, and a drag
      // whose rows are gone can never drop. The compiler memoizes this callback
      // with no deps (it reads only refs), so the cleanup runs only on unmount.
      dragSensorRef.current?.cancel();
      motion.dispose();
      shiftGuard.dispose();
      if (listMotionRef.current === motion) listMotionRef.current = null;
      if (shiftGuardRef.current === shiftGuard) shiftGuardRef.current = null;
      if (threadListRef.current === node) threadListRef.current = null;
    };
  };

  const attachTreeRef = (node: HTMLUListElement) => {
    const detachMotion = attachListMotionRef(node);
    const detachTree = attachSidebarTree(node);
    return () => {
      detachTree?.();
      detachMotion();
    };
  };

  // Folder rows drag out to the composer or onto another project's folder. Folders own their
  // order, so nothing sorts in the list.
  const isContextDrag =
    dragState?.contextDrag === true ||
    (!sectionLayoutEnabled && dragState?.activeSection === "working");
  const dragTargetSection = isContextDrag ? null : (dragState?.targetSection ?? null);
  const finishThreadDrag = (started: boolean) => {
    dragSensorRef.current = null;
    contextDragKeyRef.current = null;
    const scroll = dragScrollRef.current;
    dragScrollRef.current = null;
    endPaneDrag();
    endThreadContextDrag();
    showFolderMoveTarget(null);
    if (started) {
      listMotionRef.current?.release(scroll && !scroll.outside ? scroll.labelHeight : 0);
      setDragState(null);
    }
  };
  const attachDragSensor = (sensor: SidebarPointerSensor) => {
    dragSensorRef.current = sensor;
  };
  const cancelThreadDrag = () => {
    dragSensorRef.current?.cancel();
  };
  // A dragged heading carries the listed threads of its group. The callbacks below read refs
  // only: a render value here would stop the compiler from caching them.
  const groupDragThreads = (key: string) => {
    const groupId = outlineGroupId(key);
    const section = outlineSection(key);
    // A group can list in two sections. The heading carries the rows under it only.
    return groupId === undefined
      ? []
      : [...threadByKeyRef.current.values()].filter(
          (thread) =>
            thread.group?.id === groupId &&
            sectionByThreadKeyRef.current.get(threadShellKey(thread)) === section,
        );
  };
  const contextDragThreads = (): ReadonlyArray<ScopedThreadRef> => {
    const key = contextDragKeyRef.current;
    if (key === null) return [];
    const members = groupDragThreads(key);
    if (members.length > 0)
      return members.map((member) => scopeThreadRef(member.environmentId, member.id));
    const selected = useThreadSelectionStore.getState().selectedThreadKeys;
    const keys = selected.has(key) ? [...selected] : [key];
    return keys.flatMap((candidate) => {
      const ref = parseScopedThreadKey(candidate);
      return ref ? [ref] : [];
    });
  };
  // The folder a lone thread would move to, opened in the menu's "Move to project" dialog.
  const resolveFolderMove = (point: { x: number; y: number }) => {
    const key = contextDragKeyRef.current;
    const thread = key === null ? undefined : threadByKeyRef.current.get(key);
    if (
      !thread ||
      contextDragThreads().length !== 1 ||
      !canMoveThreadWorkspace(thread) ||
      !threadRuntimeCanArchive(thread.runtime)
    ) {
      return null;
    }
    const row = document
      .elementFromPoint(point.x, point.y)
      ?.closest<HTMLElement>("[data-project-folder]");
    const group = row
      ? projectGroupsRef.current.find((group) => group.projectKey === row.dataset.projectFolder)
      : undefined;
    const members = group?.memberProjects.filter(
      (member) => member.environmentId === thread.environmentId,
    );
    if (!row || !members || members.some((member) => member.id === thread.projectId)) return null;
    const project = members.find((member) => !member.archivedAt && !member.isScratch);
    return project ? { row, thread, projectId: project.id } : null;
  };
  const showFolderMoveTarget = (row: HTMLElement | null) => {
    if (folderMoveRowRef.current === row) return;
    folderMoveRowRef.current?.removeAttribute("data-thread-move-over");
    row?.setAttribute("data-thread-move-over", "");
    folderMoveRowRef.current = row;
  };
  const pointerOutsideThreadList = (point: { x: number; y: number }) => {
    // Search results replace the thread list, so only one of them is mounted.
    const bounds = (threadListRef.current ?? searchResultsListRef.current)?.getBoundingClientRect();
    return bounds !== undefined && (point.x < bounds.left || point.x > bounds.right);
  };
  // The path out of the list often crosses dnd-kit's edge zone, which autoscrolls the sidebar.
  const restoreDragScroll = () => {
    const scroll = dragScrollRef.current;
    if (!scroll) return;
    scroll.outside = true;
    if (scroll.viewport.scrollTop !== scroll.top) scroll.viewport.scrollTop = scroll.top;
  };
  const moveThreadContextDrag = (point: { x: number; y: number }) => {
    if (contextDragKeyRef.current?.startsWith("project-section:")) return false;
    // Search results cannot reorder, so their context preview starts inside the list.
    const contextDrag = searchResultsListRef.current !== null || pointerOutsideThreadList(point);
    const scroll = dragScrollRef.current;
    const updateDragState = () =>
      setDragState((current) =>
        current === null || current.contextDrag === contextDrag
          ? current
          : { ...current, contextDrag },
      );
    // The list regains the labels' room before the scroll back, or a short list clamps it.
    if (!contextDrag && scroll?.outside) flushSync(updateDragState);
    else updateDragState();
    const folderMove = contextDrag ? null : resolveFolderMove(point);
    showFolderMoveTarget(folderMove?.row ?? null);
    if (!contextDrag) {
      endPaneDrag();
      if (scroll?.outside) {
        scroll.outside = false;
        scroll.viewport.scrollTop = scroll.top + scroll.labelHeight;
      }
      if (folderMove === null) {
        endThreadContextDrag();
        return false;
      }
      moveThreadContextDragGhost(point, {
        title: folderMove.thread.title.trim() || gt`Thread`,
        count: 1,
      });
      return true;
    }
    restoreDragScroll();
    const threads = contextDragThreads();
    const dragKey = contextDragKeyRef.current ?? "";
    const threadRef = parseScopedThreadKey(dragKey);
    const title =
      groupDragThreads(dragKey)[0]?.group?.name ||
      (threadRef && readThreadShell(threadRef)?.title.trim()) ||
      gt`Thread`;
    if (threads.length === 1 && threadRef && scopedThreadKey(threads[0]!) === dragKey)
      movePaneDrag(point, threadRef);
    else endPaneDrag();
    moveThreadContextDragGhost(point, { title, count: threads.length });
    return true;
  };
  const dropThreadContextDrag = (point: { x: number; y: number }) => {
    if (contextDragKeyRef.current?.startsWith("project-section:")) return false;
    const folderMove = resolveFolderMove(point);
    if (folderMove) {
      const { thread, projectId } = folderMove;
      openThreadWorkspaceDialog(
        scopeThreadRef(thread.environmentId, thread.id),
        "project",
        projectId,
      );
      return true;
    }
    if (!pointerOutsideThreadList(point)) return false;
    restoreDragScroll();
    const threads = contextDragThreads();
    if (
      threads.length === 1 &&
      scopedThreadKey(threads[0]!) === contextDragKeyRef.current &&
      dropPaneDrag(point, threads[0]!)
    )
      return true;
    dropThreadContext(point, threads);
    return true;
  };
  // useSensor memoizes options identity; fresh options rebuild DndContext and every sortable row.
  const pointerSensorOptions = {
    distance: SIDEBAR_DRAG_DISTANCE,
    onAttach: attachDragSensor,
    onFinish: finishThreadDrag,
    onMove: moveThreadContextDrag,
    onDrop: dropThreadContextDrag,
    commitReleasePosition: true,
  };
  const dndSensors = useSensors(useSensor(SidebarPointerSensor, pointerSensorOptions));
  const sectionByThreadKeyRef = useRef(sectionByThreadKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- publishes committed list data to refs read by stable drag and sweep callbacks
  useLayoutEffect(() => {
    projectGroupsRef.current = projectGroups;
    orderedThreadKeysRef.current = orderedThreadKeys;
    threadByKeyRef.current = threadByKey;
    settledThreadKeysRef.current = settledThreadKeys;
    snoozedThreadKeysRef.current = snoozedThreadKeys;
    sectionByThreadKeyRef.current = sectionByThreadKey;
  });
  const startActionSweep = useStableCallback(
    (threadRef: ScopedThreadRef, action: SidebarSweepAction, event: PointerEvent) => {
      const originKey = scopedThreadKey(threadRef);
      const originSection = sectionByThreadKeyRef.current.get(originKey);
      const canApply = (key: string) => {
        const thread = threadByKeyRef.current.get(key);
        return (
          thread !== undefined &&
          sectionByThreadKeyRef.current.get(key) === originSection &&
          serverConfigs.has(thread.environmentId)
        );
      };
      let targetKey: string | null = null;
      let sweptKeys: string[] = [];
      const sweepTo = (key: string | null) => {
        if (key === null || key === targetKey) return;
        targetKey = key;
        sweptKeys = resolveSidebarSweepKeys(orderedThreadKeysRef.current, originKey, key, canApply);
        setActionSweep({ action, keys: new Set(sweptKeys) });
      };
      dragSensorRef.current = new SidebarPointerSensor({
        active: originKey,
        event,
        options: {
          distance: SIDEBAR_DRAG_DISTANCE,
          onAttach: () => {},
          onFinish: () => {
            dragSensorRef.current = null;
            setActionSweep(null);
          },
          // Leaving the list backs out of the press: show no sweep, and a release there applies nothing.
          onMove: (point) => {
            if (!pointerOutsideThreadList(point)) return false;
            targetKey = null;
            sweptKeys = [];
            setActionSweep(null);
            return true;
          },
          onDrop: pointerOutsideThreadList,
        },
        onPending: () => {},
        onStart: () => sweepTo(originKey),
        onMove: ({ y }) =>
          sweepTo(threadListRef.current && sidebarThreadKeyAtY(threadListRef.current, y)),
        onEnd: () => {
          const keys = sweptKeys.filter(canApply);
          if (action === "settle") {
            settleThreads(keys);
            return;
          }
          for (const key of keys) {
            const ref = parseScopedThreadKey(key);
            if (ref === null) continue;
            if (action === "unsettle") attemptUnsettle(ref);
            else attemptUnsnooze(ref);
          }
        },
        onCancel: () => {},
        onAbort: () => {},
      });
    },
  );
  // Release during render when server state catches up so canonical order appears in the same frame.
  if (
    optimisticDrop !== null &&
    isOptimisticDropReleased({
      optimisticDrop,
      threads,
      pinnedKeys,
      activeKeys,
      now: snoozeNow,
    })
  ) {
    setOptimisticDrop(null);
  }
  const attemptPin = (threadRef: ScopedThreadRef) => {
    void (async () => {
      const result = await pinThread(threadRef);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to pin thread`,
            description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  };
  const attemptUnpin = (
    threadRef: ScopedThreadRef,
    confirmation?: ReturnType<typeof requestThreadGroupUnpinConfirmation>,
  ) => {
    void (async () => {
      const result = await confirmAndUnpinThread(threadRef, confirmation);
      if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to unpin thread`,
            description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
          }),
        );
      }
    })();
  };
  const pinThreadGroup = useStableCallback((outlineId: string) => {
    const outline = groupOutlines.get(outlineId);
    if (!outline) return;
    const targets = groupPinTargets(outline);
    if (!checkThreadOperations(targets, undefined, messages)) return;
    const refs = targets.map((member) => scopeThreadRef(member.environmentId, member.id));
    if (outline.section === "pinned") {
      const confirmation = requestThreadGroupUnpinConfirmation(outline.group.name);
      for (const ref of refs) attemptUnpin(ref, confirmation);
    } else {
      // Each pin goes to the top of Pinned, so pin the last thread first.
      for (const ref of refs.toReversed()) attemptPin(ref);
    }
  });

  const handleThreadDragStart = (event: DragStartEvent) => {
    const activeKey = String(event.active.id);
    contextDragKeyRef.current = activeKey;
    // A group moves within its section only, so its drag shows no section labels.
    const draggedGroup = groupOutlines.has(activeKey);
    const activeSection =
      sectionByThreadKey.get(activeKey) ?? groupOutlines.get(activeKey)?.section;
    if (activeSection === undefined) return;
    listMotionRef.current?.suspend();
    const list = threadListRef.current;
    const viewport = list?.closest('[data-slot="scroll-area-viewport"]');
    // The labels are sized in rem, and the interface font size setting changes the root size.
    const labelHeight =
      (SIDEBAR_DRAG_LABEL_HEIGHT *
        Number.parseFloat(getComputedStyle(document.documentElement).fontSize)) /
      16;
    // dnd-kit compensates for the headers above the lifted row once, on pickup.
    dragScrollRef.current =
      viewport && projectFolders === null && activeSection !== "working" && !draggedGroup
        ? {
            viewport,
            top: viewport.scrollTop,
            labelHeight: labelHeight * (activeSection === "pinned" ? 1 : 2),
            outside: false,
          }
        : null;
    // The lifted row stops under the label of the first section it can drop in.
    const header = list?.querySelector<HTMLElement>(
      draggedGroup && activeSection === "active"
        ? '[data-testid="sidebar-pinned-divider"]'
        : '[data-testid="sidebar-pinned-header"]',
    );
    if (list && header) {
      const listRect = list.getBoundingClientRect();
      const scale = list.offsetWidth > 0 ? listRect.width / list.offsetWidth : 1;
      dragLabelOffsetRef.current =
        header.getBoundingClientRect().top -
        listRect.top +
        (draggedGroup ? 0 : labelHeight * scale);
    } else {
      dragLabelOffsetRef.current = 0;
    }
    const heading = draggedGroup
      ? list?.querySelector(`[data-sidebar-row="${CSS.escape(activeKey)}"]`)?.closest("li")
      : null;
    let carried = null;
    if (heading && viewport) {
      const members = new Set(groupOutlines.get(activeKey)!.members.map(threadShellKey));
      let last: Element = heading;
      for (
        let row = heading.nextElementSibling;
        row instanceof HTMLElement && members.has(row.dataset.threadItem ?? "");
        row = row.nextElementSibling
      ) {
        last = row;
      }
      carried = {
        height: last.getBoundingClientRect().bottom - heading.getBoundingClientRect().bottom,
        contentHeight: viewport.scrollHeight,
      };
    }
    dragCarriedRef.current = carried;
    const firstShelf = list?.querySelector(
      '[data-testid="sidebar-working-header"], [data-testid="sidebar-snoozed-header"], [data-testid="sidebar-settled-header"]',
    );
    const scale = labelHeight / SIDEBAR_DRAG_LABEL_HEIGHT;
    // Match the sorting strategy's measured card height and fallback when the list has only slim rows.
    const cardGrowth =
      activeSection === "settled" || activeSection === "snoozed"
        ? (list
            ?.querySelector('[data-testid="sidebar-row-card"]')
            ?.closest("li")
            ?.getBoundingClientRect().height ?? 82 * scale) -
          36 * scale
        : 0;
    const hints =
      Number(
        activeThreads.length === 0 || (activeSection === "active" && activeThreads.length === 1),
      ) +
      Number(
        renderedSettledThreads.length === 0 ||
          (activeSection === "settled" && renderedSettledThreads.length === 1),
      );
    setDragState({
      activeKey,
      activeSection,
      targetSection: activeSection,
      targetGroup: outlines.get(activeKey)?.group.id ?? null,
      contextDrag: false,
      // Two labels, the hints, and a slim row turning into a card, less the space above the shelves
      // and the room the list gains for the labels.
      reach:
        2 * labelHeight +
        hints * (36 * scale + 1) +
        cardGrowth -
        (firstShelf ? Number.parseFloat(getComputedStyle(firstShelf).marginTop) : 0) -
        (viewport && dragScrollRef.current
          ? Math.max(
              0,
              viewport.clientHeight + dragScrollRef.current.labelHeight - viewport.scrollHeight,
            )
          : 0),
      occurredAt: new Date().toISOString(),
      activationY:
        event.activatorEvent instanceof PointerEvent ? event.activatorEvent.clientY : null,
    });
  };
  const hasProjectFolders = projectFolders !== null && projectFolders.length > 0;
  // Subscribe to draft content only when an otherwise empty sidebar could toggle its empty state.
  const canShowEmptyState =
    showThreadList &&
    draftIds.length === 0 &&
    !hasProjectFolders &&
    pinnedThreads.length + activeThreads.length + workingThreads.length + snoozedThreads.length ===
      0 &&
    (settledCount === 0 || scopedProjectGroups.length > 0);
  const showEmptyState = useComposerDraftStore(
    (store) =>
      canShowEmptyState &&
      !Object.entries(store.draftThreadsByThreadKey).some(
        ([draftKey, session]) =>
          session.promotedTo == null &&
          (scopedProjectKeys === null ||
            scopedProjectKeys.has(`${session.environmentId}:${session.projectId}`)) &&
          (draftTerminalLabel(session, draftTerminalLabels) !== null ||
            composerDraftHasUserContent(store.draftsByThreadKey[draftKey])),
      ),
  );
  const sidebarListItemsFresh = ((): readonly SidebarListItem[] => {
    const rowsOf = (
      list: readonly EnvironmentThreadShell[],
      section: SidebarSection,
    ): SidebarListItem[] =>
      list.flatMap((thread): SidebarListItem[] => {
        const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
        const outline = outlines.get(key);
        if (!outline) return [{ kind: "thread", key, section }];
        const group = outline.group.id;
        return [
          ...(outline.members[0] === thread
            ? [
                {
                  kind: "group" as const,
                  key: outline.id,
                  section,
                  group,
                  ...(outline.collapsed ? { collapsed: true as const } : {}),
                },
              ]
            : []),
          {
            kind: "thread",
            key,
            section,
            group,
            // A collapsed group keeps the open thread's row, so the user can see where they are.
            ...(outline.collapsed && key !== routeRowThreadKey ? { hidden: true } : {}),
          },
        ];
      });
    // Boring mode keeps a pinned open project or one the user filtered to, so it can start a thread.
    if (
      !hasProjectFolders &&
      pinnedThreads.length +
        activeThreads.length +
        workingThreads.length +
        snoozedThreads.length +
        settledCount ===
        0
    ) {
      return [];
    }
    const items: SidebarListItem[] = [{ kind: "marker", marker: "pinned-header" }];
    const pinnedRows = rowsOf(pinnedThreads, "pinned");
    items.push(...pinnedRows);
    items.push({ kind: "marker", marker: "pinned-divider" });
    const activeRows = rowsOf(activeThreads, "active");
    items.push({ kind: "marker", marker: "active-placeholder" });
    items.push(...activeRows);
    if (workingThreads.length > 0) {
      items.push({ kind: "marker", marker: "working-header" });
      items.push(...rowsOf(visibleWorkingThreads, "working"));
    }
    if (snoozedThreads.length > 0) {
      items.push({ kind: "marker", marker: "snoozed-header" });
      items.push(...rowsOf(visibleSnoozedThreads, "snoozed"));
    }
    items.push({ kind: "marker", marker: "settled-header" });
    const settledRows = rowsOf(renderedSettledThreads, "settled");
    items.push({ kind: "marker", marker: "settled-placeholder" });
    items.push(...settledRows);
    return items;
  })();
  // Preserve the list while streamed updates leave order unchanged to retain row memoization.
  const sidebarListItemsKey = sidebarListItemsFresh
    .map((item) =>
      item.kind === "marker"
        ? item.marker
        : item.section +
          ":" +
          item.key +
          (item.kind === "thread" && item.group
            ? ":" + item.group + (item.hidden ? ":hidden" : "")
            : item.kind === "group" && item.collapsed
              ? ":collapsed"
              : ""),
    )
    .join("\n");
  const [sidebarListItemsState, setSidebarListItems] = useState(sidebarListItemsFresh);
  const [sidebarListItemsKeyState, setSidebarListItemsKeyState] = useState(sidebarListItemsKey);
  let sidebarListItems = sidebarListItemsState;
  if (sidebarListItemsKeyState !== sidebarListItemsKey) {
    setSidebarListItemsKeyState(sidebarListItemsKey);
    setSidebarListItems(sidebarListItemsFresh);
    // Update the local list too; threadByKey already omits rows moved into collapsed shelves.
    sidebarListItems = sidebarListItemsFresh;
  }
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- cancels the dnd-kit drag sensor when the dragged row leaves the list
  useEffect(() => {
    if (
      dragState !== null &&
      !sectionLayoutEnabled &&
      !sidebarListItems.some((item) => item.kind !== "marker" && item.key === dragState.activeKey)
    ) {
      cancelThreadDrag();
    }
  }, [cancelThreadDrag, dragState, sectionLayoutEnabled, sidebarListItems]);
  // Only order, section, or draft changes need layout reads and motion.
  const listMotionLayoutKey = [
    sidebarListItemsKey,
    projectFolders
      ?.map(
        (folder) =>
          `${folder.group.projectKey}:${folder.canShowLess}:${folder.threads.map(threadShellKey).join(",")}`,
      )
      .join("\n") ?? "",
    draftIds.join("\n"),
  ].join("\0");
  const listMotionAnimate = dragState === null && sidebarListItems.length + draftIds.length > 0;
  // Cache on both fields so layout-key changes trigger the effect even when animate is unchanged.
  const listMotionPass = { layoutKey: listMotionLayoutKey, animate: listMotionAnimate };
  const shelfLayoutKey = [
    workingShelfExpanded,
    snoozedShelfExpanded,
    settledShelfExpanded,
    showEmptyState,
  ].join(":");
  const previousShelfLayoutKeyRef = useRef(shelfLayoutKey);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records moved rows and updates list motion after each layout-affecting commit
  useLayoutEffect(() => {
    shiftGuardRef.current?.update();
    // Expanding a shelf or hiding the empty state shifts offsets even for stationary rows.
    const shelvesUnchanged = previousShelfLayoutKeyRef.current === shelfLayoutKey;
    previousShelfLayoutKeyRef.current = shelfLayoutKey;
    listMotionRef.current?.update(listMotionPass.animate && shelvesUnchanged);
  }, [listMotionPass, shelfLayoutKey]);
  const handleThreadDragOver = (event: DragOverEvent) => {
    if (sectionLayoutEnabled) return;
    const target = event.over
      ? resolveSidebarDropTarget(sidebarListItems, String(event.active.id), String(event.over.id))
      : null;
    const targetSection = target?.section ?? null;
    const targetGroup = target?.group ?? null;
    setDragState((current) =>
      current === null ||
      current.activeKey !== String(event.active.id) ||
      (current.targetSection === targetSection && current.targetGroup === targetGroup)
        ? current
        : { ...current, targetSection, targetGroup },
    );
  };
  const sortableIds = sectionLayoutEnabled ? [...threadByKey.keys()] : undefined;
  // Keep non-drag orders constant to preserve sorting strategy and row identity during streaming.
  const draggedSettledOrder =
    dragState === null
      ? NO_DRAGGED_ORDER
      : resolveDraggedSettledOrder(dragState, threadByKey, settledThreads);
  const operableEnvironments = useEnvironmentsWithScope(
    connectedEnvironmentIds.map((environmentId) => ({ environmentId })),
    AuthOrchestrationOperateScope,
  );
  const { pinnedKeysById, activeKeysById, reorderableKeys } = deriveSidebarReorderKeys({
    enabled: dragState !== null,
    threads: listedThreads,
    activeThreads,
    visibleThreads,
    workingShelfEnabled,
    inboxReturnAt,
    draggableThreadKeys,
    threadByKey,
    operableEnvironments,
  });
  const draggedKey = dragState?.activeKey;
  const dragActivationY = dragState?.activationY;
  // What dropping the dragged row on `overId` does. Null when the drop changes nothing.
  const planDrop = (activeKey: string, overId: string) => {
    const target = resolveSidebarDropTarget(sidebarListItems, activeKey, overId);
    if (target === null) return null;
    const outline = groupOutlines.get(activeKey);
    if (outline) {
      const pinned = target.section === "pinned";
      const order = pinned ? target.pinnedOrder : target.activeOrder;
      const current = pinned ? pinnedKeys : activeKeys;
      if (order.every((key, index) => key === current[index])) return null;
      // Unpinned members of a pinned group follow its pinned members and hold no place of their own.
      const members = outline.members.filter((member) => !pinned || member.pinnedAt != null);
      const assignments = planSidebarGroupMove({
        members: members.map(threadShellKey),
        target,
        keysById: pinned ? pinnedKeysById : activeKeysById,
        reorderableKeys,
      });
      const thread = members[0];
      if (!assignments || !thread) return null;
      return {
        target,
        thread,
        source: outline.section,
        group: undefined,
        plan: pinned
          ? ({ kind: "reorder-pinned", order, assignments } as const)
          : ({
              kind: "move-active",
              order,
              assignments,
              unpin: false,
              unsettle: false,
              unsnooze: false,
            } as const),
      };
    }
    const thread = threadByKey.get(activeKey);
    const listed = sectionByThreadKey.get(activeKey);
    if (thread === undefined || listed === undefined) return null;
    // An unpinned member of a pinned group lists under Pinned. A drop there pins it.
    const source = listed === "pinned" && thread.pinnedAt == null ? "active" : listed;
    const plan = planSidebarThreadDrop({
      activeKey,
      activeSection: source,
      activePinned: thread.pinnedAt != null,
      activeSettled: thread.settledOverride === "settled",
      supportsSettlement: serverConfigs.has(thread.environmentId),
      target,
      pinnedOrder: pinnedKeys,
      pinnedKeysById,
      reorderableKeys,
      activeOrder: activeKeys,
      activeKeysById,
    });
    // A pin with no key goes to the top of Pinned, and the thread's group would go with it.
    if (
      (listed === "pinned" || target.group !== null) &&
      plan.kind === "pin" &&
      plan.orderKey === undefined
    )
      return null;
    const from = thread.group?.id ?? null;
    const to = target.group === null ? null : groupOutlinesByGroup.get(target.group)?.group;
    // A thread that comes back from Snoozed or Settled keeps its group wherever it lands.
    const group =
      to === undefined ||
      target.group === from ||
      (listed !== "pinned" && listed !== "active") ||
      !reorderableKeys.has(activeKey) ||
      !readEnvironmentThreadGroupsEnabled(thread.environmentId)
        ? undefined
        : { from, to };
    if (plan.kind === "none") {
      // No plan also means the order could not be written. Only a drop that keeps the order and
      // leaves the group's first place alone can change the group with no key write.
      const order = target.section === "pinned" ? target.pinnedOrder : target.activeOrder;
      const current = target.section === "pinned" ? pinnedKeys : activeKeys;
      if (
        group === undefined ||
        target.section !== source ||
        target.heir !== undefined ||
        order.length !== current.length ||
        order.some((key, index) => key !== current[index])
      )
        return null;
    }
    return { target, thread, source, group, plan };
  };
  const dndCollisionDetection = (() => {
    if (sectionLayoutEnabled) {
      return (args: Parameters<typeof pointerWithin>[0]) => {
        const sectionDrag = args.active.data.current?.sectionDrag as
          | { project: ScopedProjectRef; sectionId: string }
          | undefined;
        if (sectionDrag) {
          const sections =
            projectByKey.get(
              `${sectionDrag.project.environmentId}:${sectionDrag.project.projectId}`,
            )?.sections ?? [];
          const active = sections.find((s) => s.id === sectionDrag.sectionId);
          return pointerWithin({
            ...args,
            droppableContainers: args.droppableContainers.filter((container) => {
              const target = resolveProjectSectionDrop(String(container.id), sectionDrag.project);
              return (
                target !== null &&
                target.sectionId !== sectionDrag.sectionId &&
                (target.sectionId === null ||
                  sections.some(
                    (s) =>
                      s.id === target.sectionId && s.parentSectionId === active?.parentSectionId,
                  ))
              );
            }),
          });
        }
        const source = threadByKey.get(String(args.active.id));
        if (!source) return [];
        const collisions = pointerWithin({
          ...args,
          droppableContainers: args.droppableContainers.filter(
            (container) => resolveProjectSectionDrop(String(container.id), source) !== null,
          ),
        });
        const sections =
          projectByKey.get(`${source.environmentId}:${source.projectId}`)?.sections ?? [];
        const isChild = (id: string | number) => {
          const target = resolveProjectSectionDrop(String(id), source);
          return sections.some(
            (section) => section.id === target?.sectionId && section.parentSectionId,
          );
        };
        return collisions.sort(
          (left, right) => Number(isChild(right.id)) - Number(isChild(left.id)),
        );
      };
    }
    return draggedKey === undefined
      ? createSidebarCollisionDetection(() => true)
      : createSidebarCollisionDetection((id) => planDrop(draggedKey, id) !== null, {
          items: sidebarListItems,
          activationY: dragActivationY ?? null,
        });
  })();
  const handleThreadDragEnd = (event: DragEndEvent) => {
    const sectionDrag = event.active.data.current?.sectionDrag as
      | { project: ScopedProjectRef; sectionId: string }
      | undefined;
    if (sectionLayoutEnabled && sectionDrag) {
      const project = projectByKey.get(
        `${sectionDrag.project.environmentId}:${sectionDrag.project.projectId}`,
      );
      const target = event.over
        ? resolveProjectSectionDrop(String(event.over.id), sectionDrag.project)
        : null;
      if (project && target && canUpdateSections(sectionDrag.project)) {
        const threads = searchableThreads.filter(
          (t) => t.environmentId === project.environmentId && t.projectId === project.id,
        );
        const sections = sortProjectSections(
          project.sections ?? [],
          threads,
          project.sectionSortOrder,
        );
        const next = pinProjectSection(sections, sectionDrag.sectionId, target.sectionId);
        if (next !== sections)
          void updateProjectSections(sectionDrag.project, next, undefined, "manual");
      }
      return;
    }
    if (projectFolders !== null) return;
    if (sectionLayoutEnabled) {
      const activeKey = String(event.active.id);
      const thread = threadByKey.get(activeKey);
      const target =
        thread && event.over ? resolveProjectSectionDrop(String(event.over.id), thread) : null;
      if (
        thread &&
        target &&
        canUpdateSections(scopeProjectRef(thread.environmentId, thread.projectId))
      ) {
        void moveThreadToSection(scopeThreadRef(thread.environmentId, thread.id), target.sectionId);
      }
      return;
    }
    // dnd-kit publishes `over` in an effect, one commit behind the measured collisions.
    const overId = event.collisions?.[0]?.id ?? event.over?.id;
    const planned = overId === undefined ? null : planDrop(String(event.active.id), String(overId));
    if (planned === null) return;
    const { plan, target, thread: activeThread, group } = planned;
    const activeKey = threadShellKey(activeThread);
    const threadRef = scopeThreadRef(activeThread.environmentId, activeThread.id);
    if (plan.kind === "settle" && settlingThreadKeysRef.current.has(activeKey)) return;
    const assignments =
      plan.kind === "pin"
        ? [
            ...(plan.orderKey === undefined ? [] : [{ id: activeKey, orderKey: plan.orderKey }]),
            ...plan.extraAssignments,
          ]
        : plan.kind === "reorder-pinned" || plan.kind === "move-active"
          ? plan.assignments
          : [];
    if (
      !checkThreadOperations(
        [activeKey, ...assignments.map(({ id }) => id)].flatMap((key) => {
          const thread = threadByKey.get(key);
          return thread ? [thread] : [];
        }),
        undefined,
        messages,
      )
    )
      return;
    const drop = {
      key: activeKey,
      sourceSection: planned.source,
      section: target.section,
      occurredAt: new Date().toISOString(),
      clearsSnooze:
        plan.kind === "pin" ||
        plan.kind === "settle" ||
        (plan.kind === "move-active" && plan.unsnooze),
      order:
        plan.kind === "settle"
          ? null
          : plan.kind !== "none"
            ? plan.order
            : target.section === "pinned"
              ? target.pinnedOrder
              : target.activeOrder,
      // Stored keys, not sort keys: an unpinned row gaining its implied key is not a foreign write.
      keysAtDrop:
        target.section === "active"
          ? new Map([...threadByKey].map(([key, thread]) => [key, thread.activeOrderKey ?? null]))
          : pinnedKeysById,
      assignedKeys: new Map(assignments.map(({ id, orderKey }) => [id, orderKey])),
      ...(group ? { group } : {}),
    };
    setOptimisticDrop(drop);
    void (async () => {
      const run = async (
        operation: Promise<AtomCommandResult<unknown, unknown>>,
        title: string,
      ) => {
        const result = await operation;
        if (result._tag === "Success") return true;
        setOptimisticDrop((current) => (current === drop ? null : current));
        if (!isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title,
              description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
            }),
          );
        }
        return false;
      };
      switch (plan.kind) {
        case "settle": {
          settlingThreadKeysRef.current.add(activeKey);
          const navigateAfterSettle = planForwardNavigation(activeKey);
          if (navigateAfterSettle) departRouteThread(activeKey);
          const settled = await run(settleThread(threadRef), gt`Failed to settle thread`).finally(
            () => settlingThreadKeysRef.current.delete(activeKey),
          );
          if (
            settled &&
            shouldNavigateAfterThreadPark({
              threadKey: activeKey,
              currentThreadKey: readRouteThreadKey(router),
              action: "settle",
              now: new Date().toISOString(),
              thread: readThreadShell(threadRef),
            })
          )
            navigateAfterSettle?.();
          else stayOnRouteThread(activeKey);
          return;
        }
        case "move-active":
          if (plan.unpin && !(await run(unpinThread(threadRef), gt`Failed to unpin thread`)))
            return;
          if (
            plan.unsettle &&
            !(await run(unsettleThread(threadRef), gt`Failed to un-settle thread`))
          )
            return;
          if (plan.unsnooze && !(await run(unsnoozeThread(threadRef), gt`Failed to wake thread`)))
            return;
          break;
        case "pin":
          if (
            !(await run(
              pinThread(threadRef, plan.orderKey === undefined ? {} : { orderKey: plan.orderKey }),
              gt`Failed to pin thread`,
            ))
          )
            return;
          break;
        case "reorder-pinned":
        case "none":
          break;
      }
      const keyWrites =
        plan.kind === "pin" ? plan.extraAssignments : plan.kind === "none" ? [] : plan.assignments;
      for (const assignment of keyWrites) {
        const thread = threadByKey.get(assignment.id);
        if (thread === undefined) continue;
        const ref = scopeThreadRef(thread.environmentId, thread.id);
        if (
          !(await run(
            plan.kind === "move-active"
              ? reorderActiveThread(ref, assignment.orderKey)
              : // An unpinned member of a pinned group has no key to reorder. The key pins it.
                thread.pinnedAt == null
                ? pinThread(ref, { orderKey: assignment.orderKey })
                : reorderPinnedThread(ref, assignment.orderKey),
            plan.kind === "move-active"
              ? gt`Failed to reorder active threads`
              : gt`Failed to reorder pinned threads`,
          ))
        )
          return;
      }
      if (group) {
        await run(
          setThreadGroup({
            environmentId: activeThread.environmentId,
            input: {
              threadId: activeThread.id,
              group: group.to,
              expectedGroup: activeThread.group ?? null,
            },
          }),
          gt`Failed to update the thread group`,
        );
      }
    })();
  };
  const performSnooze = async (
    threadRef: ScopedThreadRef,
    preset: Pick<SnoozePreset, "snoozedUntil">,
    opts: { coSnoozingKeys?: ReadonlySet<string> } = {},
  ) => {
    const threadKey = scopedThreadKey(threadRef);
    if (snoozingThreadKeysRef.current.has(threadKey)) {
      return { status: "skipped" } as const;
    }
    snoozingThreadKeysRef.current.add(threadKey);
    const navigateAfterSnooze = planForwardNavigation(threadKey, opts.coSnoozingKeys);
    if (navigateAfterSnooze) departRouteThread(threadKey);
    const result = await snoozeThread(threadRef, preset.snoozedUntil);
    snoozingThreadKeysRef.current.delete(threadKey);
    if (result._tag === "Failure") {
      stayOnRouteThread(threadKey);
      return isAtomCommandInterrupted(result)
        ? ({ status: "interrupted" } as const)
        : ({ status: "failure", error: squashAtomCommandFailure(result) } as const);
    }
    if (
      shouldNavigateAfterThreadPark({
        threadKey,
        currentThreadKey: readRouteThreadKey(router),
        action: "snooze",
        now: new Date().toISOString(),
        thread: readThreadShell(threadRef),
      })
    ) {
      navigateAfterSnooze?.();
    } else {
      stayOnRouteThread(threadKey);
    }
    return { status: "success" } as const;
  };
  const attemptSnooze = useStableCallback(
    (
      threadRef: ScopedThreadRef,
      preset: Pick<SnoozePreset, "snoozedUntil">,
      opts: { coSnoozingKeys?: ReadonlySet<string> } = {},
    ) => {
      void (async () => {
        markUserChatAction(scopedThreadKey(threadRef), "snoozed");
        const outcome = await performSnooze(threadRef, preset, opts);
        if (outcome.status === "failure") {
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt`Failed to snooze thread`,
              description: thrownErrorMessage(outcome.error, messages) ?? gt`An error occurred.`,
            }),
          );
          return;
        }
      })();
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers this sidebar's snooze handler in the module-level snoozeAndAdvance registry
  useEffect(() => registerSnoozeAndAdvance(attemptSnooze), [attemptSnooze]);

  const settleTidyUpThreads = useStableCallback(
    async (
      targetThreads: readonly EnvironmentThreadShell[],
    ): Promise<readonly EnvironmentThreadShell[]> => {
      const settled: EnvironmentThreadShell[] = [];
      for (const thread of targetThreads) {
        const expectedRunId = thread.latestRun?.runId;
        if (
          !expectedRunId ||
          !appAtomRegistry.get(liveShellEnvironmentIdsAtom).has(thread.environmentId)
        ) {
          continue;
        }
        const ref = scopeThreadRef(thread.environmentId, thread.id);
        const key = scopedThreadKey(ref);
        const live = readThreadShell(ref);
        if (!live || live.latestRun?.runId !== expectedRunId) continue;
        const revalidated = selectTidyUpCandidates({
          projects: readProjects(),
          threads: [live],
          localLastVisitedAtById: useUiStateStore.getState().threadLastVisitedAtById,
          routeThreadKey: readRouteThreadKey(router),
          isSettled: (candidate) => candidate.settledOverride === "settled",
          nowMs: Date.now(),
        });
        if (revalidated.length === 0) continue;
        markUserChatAction(key, "settled");
        const result = await settleThread(ref, {
          expectedLatestRunId: expectedRunId,
          allowOfflineQueue: false,
        });
        if (result._tag === "Success") {
          settled.push(live);
        } else if (!isAtomCommandInterrupted(result)) {
          const error = squashAtomCommandFailure(result);
          toastManager.add(
            stackedThreadToast({
              type: "error",
              title: gt`Failed to settle thread`,
              description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
            }),
          );
        }
      }
      return settled;
    },
  );
  const undoTidyUpThreads = useStableCallback(
    async (
      targetThreads: readonly EnvironmentThreadShell[],
    ): Promise<readonly EnvironmentThreadShell[]> => {
      const stillSettled: EnvironmentThreadShell[] = [];
      for (const thread of targetThreads) {
        const ref = scopeThreadRef(thread.environmentId, thread.id);
        markUserChatAction(scopedThreadKey(ref), "unsettled");
        const result = await unsettleThread(ref);
        if (result._tag === "Failure") {
          stillSettled.push(thread);
          if (!isAtomCommandInterrupted(result)) {
            const error = squashAtomCommandFailure(result);
            toastManager.add(
              stackedThreadToast({
                type: "error",
                title: gt`Failed to un-settle thread`,
                description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
              }),
            );
          }
        }
      }
      return stillSettled;
    },
  );
  const openChatFromTrail = useStableCallback(
    (
      target: {
        readonly environmentId: string;
        readonly threadId: string;
      },
      source: ActivitySource,
    ) => {
      const ref = scopeThreadRef(
        EnvironmentId.make(target.environmentId),
        ThreadId.make(target.threadId),
      );
      if (recentOpen) setRecentOpen(false);
      if (isSearchingThreads) clearThreadSearch();
      navigateToThread(ref, undefined, source);
    },
  );
  const handleWayBackGo = useStableCallback((entry: ChatTrailEntry) => {
    trackLocalActivity({ ev: "sidebar_button", target: "way_back_go" });
    useChatTrailStore.getState().clearNoticeForThread(entry.threadKey);
    openChatFromTrail(entry, "recent_view");
  });
  const handleWayBackPutBack = useStableCallback(
    async (entry: ChatTrailEntry): Promise<boolean> => {
      trackLocalActivity({ ev: "sidebar_button", target: "way_back_restore" });
      const ref = scopeThreadRef(
        EnvironmentId.make(entry.environmentId),
        ThreadId.make(entry.threadId),
      );
      let ok = false;
      if (entry.kind === "settled") {
        markUserChatAction(entry.threadKey, "unsettled");
        const result = await unsettleThread(ref);
        ok = result._tag === "Success";
      } else if (entry.kind === "snoozed") {
        markUserChatAction(entry.threadKey, "unsnoozed");
        const result = await unsnoozeThread(ref);
        ok = result._tag === "Success";
      } else if (entry.kind === "moved_section") {
        ok = await moveThreadToSection(ref, entry.fromSectionId ?? null);
      } else if (entry.kind === "archived") {
        markUserChatAction(entry.threadKey, "unarchived");
        const result = await unarchiveThread(ref);
        ok = result._tag === "Success";
      } else if (entry.kind === "retitled" && entry.fromTitle) {
        markUserChatAction(entry.threadKey, "retitled");
        const result = await updateThreadMetadata({
          environmentId: ref.environmentId,
          input: { threadId: ref.threadId, title: entry.fromTitle, renameTitle: true },
        });
        ok = result._tag === "Success";
      }
      if (ok) {
        openChatFromTrail(entry, "recent_view");
      }
      return ok;
    },
  );
  const handleOpenJustOpened = useStableCallback((chat: RecentOpenedChat) => {
    openChatFromTrail(chat, "recent_view");
  });

  // Track the chat the user is currently in so Recent chats and Way back always know where she was.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records the active route chat in the persisted chat trail store
  useEffect(() => {
    if (!openRouteThread) return;
    if (isSectionHelperThread(openRouteThread) || isOtisWorkThread(openRouteThread, projects)) {
      return;
    }
    const project = projectByKey.get(
      `${openRouteThread.environmentId}:${openRouteThread.projectId}`,
    );
    const sectionName =
      openRouteThread.sectionId == null
        ? null
        : (project?.sections?.find((section) => section.id === openRouteThread.sectionId)?.name ??
          null);
    useChatTrailStore.getState().recordOpenedChat({
      threadKey: threadShellKey(openRouteThread),
      environmentId: openRouteThread.environmentId,
      threadId: openRouteThread.id,
      title: openRouteThread.title,
      sectionId: openRouteThread.sectionId ?? null,
      sectionName,
      openedAt: new Date().toISOString(),
    });
  }, [openRouteThread, projectByKey, projects]);

  // Watch for sidebar placement, status, archive, and title changes across all user chats.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes unfiltered shells (including archived) to record sidebar trail entries and notify if the open or previous chat moved
  useEffect(() => {
    const observedShells = [
      ...new Map(
        [...sectionShells, ...visibleShells].map((thread) => [threadShellKey(thread), thread]),
      ).values(),
    ];
    const previous = observedChatSnapshotsRef.current;
    const { next, changes } = detectSidebarChatChanges({
      previous: previous ?? new Map(),
      threads: observedShells,
      projects,
      lookupThread: readThreadShell,
      lookupArchivedRemoval: readArchivedRemoval,
    });
    observedChatSnapshotsRef.current = next;
    if (previous === null || changes.length === 0) return;
    const notifyThreadKeys = new Set<string>();
    if (routeThreadKey) notifyThreadKeys.add(routeThreadKey);
    const recentOpened = useChatTrailStore.getState().recentOpened;
    const lastOpened = recentOpened[0]?.threadKey;
    if (lastOpened) notifyThreadKeys.add(lastOpened);
    const previousOpened = recentOpened.find(
      (item) => item.threadKey !== routeThreadKey,
    )?.threadKey;
    if (previousOpened) notifyThreadKeys.add(previousOpened);
    useChatTrailStore.getState().recordChanges(changes, {
      notifyThreadKeys,
      windowBlurred: windowBlurredRef.current,
    });
  }, [projects, routeThreadKey, sectionShells, visibleShells]);

  // Track window blur/return strictly for the activity trail — NEVER scroll or snap the sidebar on alt-tab.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks document blur/focus transitions for the chat trail notice without moving the sidebar
  useEffect(() => {
    const markBlurred = () => {
      windowBlurredRef.current = true;
    };
    const handleVisibility = () => {
      if (document.visibilityState === "hidden") windowBlurredRef.current = true;
    };
    const handleReturn = () => {
      windowBlurredRef.current = false;
    };
    window.addEventListener("blur", markBlurred);
    document.addEventListener("visibilitychange", handleVisibility);
    const stopReturn = subscribeDocumentReturn(handleReturn);
    return () => {
      window.removeEventListener("blur", markBlurred);
      document.removeEventListener("visibilitychange", handleVisibility);
      stopReturn();
    };
  }, []);

  const savedSidebarScrollTopRef = useRef<number | null>(null);
  const activeRouteThread =
    routeRowThreadKey &&
    routeThreadRef?.threadId !== OTIS_THREAD_ID &&
    routeThreadRef?.threadId !== ORLA_THREAD_ID &&
    !workKeys.has(routeRowThreadKey)
      ? (() => {
          const candidate =
            threads.find((entry) => threadShellKey(entry) === routeRowThreadKey) ??
            (routeThreadRef ? readThreadShell(routeThreadRef) : null);
          return candidate && candidate.archivedAt == null ? candidate : null;
        })()
      : null;
  const [offscreenThreadKey, setOffscreenThreadKey] = useState<string | null>(null);
  const canShowActiveInSidebar = Boolean(
    routeRowThreadKey && activeRouteThread && !recentVisible && showThreadList,
  );
  const activeChatOffscreen = canShowActiveInSidebar && offscreenThreadKey === routeRowThreadKey;

  // Strictly read-only observer: checks whether the currently open chat row is outside the sidebar
  // viewport or inside a collapsed section so we can offer "Show in sidebar" without ever scrolling.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- observes sidebar scroll and DOM mutations read-only to toggle the "Show in sidebar" control
  useEffect(() => {
    if (!canShowActiveInSidebar || !routeRowThreadKey) return;
    let rafId: number | null = null;
    const measure = () => {
      rafId = null;
      const list = threadListRef.current;
      const viewport = sidebarContentRef.current?.closest<HTMLElement>(
        "[data-slot='scroll-area-viewport']",
      );
      if (!list) {
        setOffscreenThreadKey(null);
        return;
      }
      const row = list.querySelector<HTMLElement>(
        `[data-thread-item="${CSS.escape(routeRowThreadKey)}"]`,
      );
      if (!viewport) {
        setOffscreenThreadKey(row === null ? routeRowThreadKey : null);
        return;
      }
      const vpRect = viewport.getBoundingClientRect();
      if (vpRect.height <= 0) {
        // Sidebar sheet is closed; wait until it opens and ResizeObserver fires again.
        return;
      }
      if (!row) {
        setOffscreenThreadKey(routeRowThreadKey);
        return;
      }
      const rowRect = row.getBoundingClientRect();
      const outOfView =
        rowRect.height <= 0 || rowRect.bottom <= vpRect.top + 4 || rowRect.top >= vpRect.bottom - 4;
      setOffscreenThreadKey(outOfView ? routeRowThreadKey : null);
    };
    const scheduleMeasure = () => {
      if (rafId !== null) return;
      rafId = requestAnimationFrame(measure);
    };
    scheduleMeasure();
    const viewport = sidebarContentRef.current?.closest<HTMLElement>(
      "[data-slot='scroll-area-viewport']",
    );
    const list = threadListRef.current;
    viewport?.addEventListener("scroll", scheduleMeasure, { passive: true });
    const observed: Element[] = [];
    if (viewport) observed.push(viewport);
    if (list) observed.push(list);
    const stopResize = observed.length > 0 ? observeResize(observed, scheduleMeasure) : null;
    const mutationObserver = list ? new MutationObserver(scheduleMeasure) : null;
    if (list && mutationObserver) {
      mutationObserver.observe(list, { childList: true, subtree: true });
    }
    return () => {
      if (rafId !== null) cancelAnimationFrame(rafId);
      viewport?.removeEventListener("scroll", scheduleMeasure);
      stopResize?.();
      mutationObserver?.disconnect();
    };
  }, [canShowActiveInSidebar, routeRowThreadKey]);

  const handleShowActiveInSidebar = useStableCallback(() => {
    if (!activeRouteThread || !routeRowThreadKey) return;
    trackLocalActivity({ ev: "sidebar_button", target: "show_in_sidebar" });
    savedSearchScrollTopRef.current = null;
    savedSidebarScrollTopRef.current = null;
    if (recentOpen) setRecentOpen(false);
    if (isSearchingThreads) clearThreadSearch();
    if (sectionLayoutEnabled) {
      revealThreadSection(
        activeRouteThread,
        projectByKey.get(`${activeRouteThread.environmentId}:${activeRouteThread.projectId}`),
      );
      showActiveRowAgain();
      return;
    }
    const ui = useUiStateStore.getState();
    ui.setSidebarEnvironmentScopeId(activeRouteThread.environmentId);
    ui.setSidebarProjectScopeKeys([]);
    let remainingFrames = 10;
    const scrollWhenMounted = () => {
      const row = threadListRef.current?.querySelector<HTMLElement>(
        `[data-thread-item="${CSS.escape(routeRowThreadKey)}"]`,
      );
      if (row) {
        row.scrollIntoView({ block: "center" });
        return;
      }
      remainingFrames -= 1;
      if (remainingFrames > 0) {
        requestAnimationFrame(scrollWhenMounted);
      }
    };
    requestAnimationFrame(scrollWhenMounted);
  });

  const snoozeThreads = async (
    selectedThreads: readonly EnvironmentThreadShell[],
    preset: Pick<SnoozePreset, "snoozedUntil">,
  ) => {
    if (!checkThreadOperations(selectedThreads, true, messages)) return;
    const coSnoozingKeys = new Set(selectedThreads.map(threadShellKey));
    clearSelection();
    const outcomes = await Promise.all(
      selectedThreads.map(async (thread) => {
        const threadRef = scopeThreadRef(thread.environmentId, thread.id);
        const outcome = await performSnooze(threadRef, preset, { coSnoozingKeys });
        return { outcome, threadRef };
      }),
    );
    const snoozedThreadRefs = outcomes.flatMap(({ outcome, threadRef }) =>
      outcome.status === "success" ? [threadRef] : [],
    );
    const failures = outcomes.flatMap(({ outcome }) =>
      outcome.status === "failure" ? [outcome.error] : [],
    );

    if (failures.length > 0) {
      const firstError = failures[0];
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title:
            snoozedThreadRefs.length > 0
              ? gt`${plural(
                  { count: failures.length },
                  {
                    one: part`Failed to snooze ${{ count: failures.length }} thread`,
                    other: part`Failed to snooze ${{ count: failures.length }} threads`,
                  },
                )}`
              : gt`Failed to snooze threads`,
          description: thrownErrorMessage(firstError, messages) ?? gt`An error occurred.`,
        }),
      );
    }
  };

  const handleMultiSelectContextMenu = useStableCallback(
    async (position: { x: number; y: number }, source: ContextMenuSource) => {
      const api = readLocalApi();
      if (!api) return;
      const selectedThreadKeys = [...useThreadSelectionStore.getState().selectedThreadKeys];
      const threadKeys = selectedThreadKeys.filter((threadKey) =>
        threadByKeyRef.current.has(threadKey),
      );
      if (threadKeys.length === 0) return;
      const count = threadKeys.length;
      const selectionNow = new Date();
      const selectedThreads = threadKeys.flatMap((threadKey) => {
        const thread = threadByKeyRef.current.get(threadKey);
        return thread ? [thread] : [];
      });
      const settlingThreads = selectedThreads.filter(
        (thread) => thread.settledOverride !== "settled",
      );
      const canSnoozeSelection = selectedThreads.every(
        (thread) =>
          serverConfigs.has(thread.environmentId) &&
          canSnooze(thread, { now: selectionNow.toISOString() }),
      );
      const titleRegenerationThreads = selectedThreads.filter((thread) =>
        serverConfigs.has(thread.environmentId),
      );
      const regeneratableTitleThreads = titleRegenerationThreads.filter(
        (thread) => thread.titleRegeneration == null,
      );
      const titleRegenerationMenuItem = buildBulkTitleRegenerationContextMenuItem(
        {
          supportedCount: titleRegenerationThreads.length,
          actionableCount: regeneratableTitleThreads.length,
        },
        messages,
      );
      const pinnedSelectedThreads = selectedThreads.filter(
        (thread) => serverConfigs.has(thread.environmentId) && thread.pinnedAt != null,
      );
      const unpinMenuItem = buildBulkUnpinContextMenuItem(
        {
          pinnedCount: pinnedSelectedThreads.length,
        },
        messages,
      );
      // Same rule as the single-thread menu: only a settled, completed run can be marked unread.
      const markUnreadThreads = selectedThreads.filter(
        (thread) =>
          canMarkLatestRunUnread(thread.latestRun, thread.source) &&
          threadRuntimeCanArchive(thread.runtime),
      );
      // Presets sync across environments, so the first selected thread's stand for all.
      const menuOpenedAt = new Date();
      const snoozePresets = resolveSnoozePresets(
        menuOpenedAt,
        timestampFormat,
        selectedThreads[0]!.environmentId,
        messages,
      );
      const groups = joinableGroups(selectedThreads);
      const clicked = await settlePromise(() =>
        api.contextMenu.show(
          // Same groups as the single-thread menu: status, edit and organize, remove.
          joinMenuGroups([
            [
              ...(unpinMenuItem
                ? [{ ...unpinMenuItem, disabled: !canOperateThreads(pinnedSelectedThreads) }]
                : []),
              ...(canSnoozeSelection
                ? [
                    {
                      id: "snooze",
                      label: gt`Snooze (${{ count }})`,
                      disabled: !canOperateThreads(selectedThreads, true),
                      children: [
                        ...snoozePresets.map((preset) => ({
                          id: `snooze:${preset.id}`,
                          label: preset.label,
                          detail: preset.whenLabel,
                          disabled: !canOperateThreads(selectedThreads, true),
                        })),
                        {
                          id: "snooze:custom",
                          label: gt`Custom…`,
                          separatorBefore: snoozePresets.length > 0,
                          disabled: !canOperateThreads(selectedThreads, true),
                        },
                      ],
                    },
                  ]
                : []),
              {
                id: "settle",
                label: gt`Settle (${{ count: settlingThreads.length }})`,
                disabled: settlingThreads.length === 0 || !canOperateThreads(settlingThreads, true),
              },
              ...(markUnreadThreads.length > 0
                ? [
                    {
                      id: "mark-unread",
                      label: gt`Mark unread (${{ count: markUnreadThreads.length }})`,
                    },
                  ]
                : []),
            ],
            [
              ...(titleRegenerationMenuItem
                ? [
                    {
                      ...titleRegenerationMenuItem,
                      disabled:
                        titleRegenerationMenuItem.disabled ||
                        !canOperateThreads(regeneratableTitleThreads),
                    },
                  ]
                : []),
              ...(groups
                ? buildGroupMenuItems(
                    {
                      grouped: selectedThreads.some((thread) => thread.group),
                      groups,
                      disabled: !canOperateThreads(selectedThreads),
                    },
                    messages,
                  )
                : []),
            ],
            [
              {
                id: "delete",
                label: gt`Delete (${{ count }})`,
                destructive: true,
                disabled: !canOperateThreads(selectedThreads),
              },
            ],
          ]),
          position,
          source,
        ),
      );
      if (clicked._tag === "Failure" || clicked.value === null) return;
      const actionTargets =
        clicked.value === "unpin"
          ? pinnedSelectedThreads
          : clicked.value === "regenerate-title"
            ? regeneratableTitleThreads
            : clicked.value === "settle"
              ? settlingThreads.flatMap((thread) => {
                  const current = threadByKeyRef.current.get(
                    scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
                  );
                  return current && current.settledOverride !== "settled" ? [current] : [];
                })
              : selectedThreads;
      if (clicked.value === "settle" && actionTargets.length === 0) return;
      if (
        clicked.value !== "mark-unread" &&
        !checkThreadOperations(actionTargets, isThreadTriageAction(clicked.value), messages)
      )
        return;
      // Read again: a group can be renamed or removed while the menu is open.
      const joined = joinableGroups(selectedThreads)?.find(
        (g) => clicked.value === `group:${g.id}`,
      );
      if (joined || clicked.value === "group" || clicked.value === "ungroup") {
        clearSelection();
        if (joined)
          void setThreadGroups(selectedThreads.map((thread) => ({ thread, group: joined })));
        else if (clicked.value === "group")
          openThreadGroupDialog({ kind: "add", threads: selectedThreads });
        else void setThreadGroups(ungrouped(selectedThreads));
        return;
      }
      if (clicked.value?.startsWith("snooze:")) {
        const preset =
          clicked.value === "snooze:custom"
            ? await requestCustomSnooze()
            : pickSnoozePreset(
                snoozePresets,
                clicked.value.slice("snooze:".length),
                timestampFormat,
                selectedThreads[0]!.environmentId,
                messages,
              );
        if (preset) {
          await snoozeThreads(selectedThreads, preset);
        }
        return;
      }
      if (clicked.value === "unpin") {
        for (const thread of pinnedSelectedThreads) {
          attemptUnpin(scopeThreadRef(thread.environmentId, thread.id));
        }
        clearSelection();
        return;
      }
      if (clicked.value === "regenerate-title") {
        clearSelection();
        const toast = titleRegenerationToast(
          await Promise.all(
            regeneratableTitleThreads.map((thread) =>
              regenerateThreadTitle({
                environmentId: thread.environmentId,
                input: { threadId: thread.id },
              }),
            ),
          ),
          messages,
        );
        if (toast) toastManager.add(toast);
        return;
      }
      if (clicked.value === "settle") {
        settleThreads(
          actionTargets.map((thread) =>
            scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
          ),
        );
        clearSelection();
        return;
      }
      if (clicked.value === "mark-unread") {
        for (const thread of markUnreadThreads) {
          markThreadUnread(scopeThreadRef(thread.environmentId, thread.id));
        }
        clearSelection();
        return;
      }
      if (clicked.value !== "delete") return;
      if (confirmThreadDelete) {
        const confirmed = await settlePromise(() =>
          api.dialogs.confirm(
            [
              gt`${plural(
                { count },
                {
                  one: part`Delete ${{ count }} thread?`,
                  other: part`Delete ${{ count }} threads?`,
                },
              )}`,
              gt`This permanently clears conversation history for these threads.`,
            ].join("\n"),
            { variant: "destructive" },
          ),
        );
        if (confirmed._tag === "Failure" || !confirmed.value) return;
      }
      if (
        !checkThreadOperations(
          threadKeys.flatMap((threadKey) => {
            const thread = threadByKeyRef.current.get(threadKey);
            return thread ? [thread] : [];
          }),
          undefined,
          messages,
        )
      )
        return;
      const { deletedThreadKeys, firstFailure } = await deleteSelectedThreadEntries({
        entries: threadKeys.map((threadKey) => ({ threadKey })),
        delete: async ({ threadKey }, deletedThreadKeys) => {
          const thread = threadByKeyRef.current.get(threadKey);
          if (!thread) return null;
          return deleteThread(scopeThreadRef(thread.environmentId, thread.id), {
            deletedThreadKeys,
          });
        },
      });
      if (firstFailure !== null) {
        const firstError = squashAtomCommandFailure(firstFailure);
        toastManager.add(
          stackedThreadToast({
            type: "error",
            title: gt`Failed to delete threads`,
            description: thrownErrorMessage(firstError, messages) ?? gt`An error occurred.`,
          }),
        );
      }
      removeFromSelection(
        getThreadKeysToDeselectAfterDelete(selectedThreadKeys, deletedThreadKeys, (threadKey) => {
          const threadRef = parseScopedThreadKey(threadKey);
          return threadRef !== null && readThreadShell(threadRef) !== null;
        }),
      );
    },
  );

  const handleDraftContextMenu = useStableCallback(
    (draftId: DraftId, position: { x: number; y: number }, source: ContextMenuSource) => {
      void (async () => {
        const api = readLocalApi();
        const session = useComposerDraftStore.getState().getDraftSession(draftId);
        if (!api || !session || session.promotedTo) return;
        const projectGroup = projectGroupsRef.current.find((group) =>
          group.memberProjectRefs.some(
            (ref) =>
              ref.environmentId === session.environmentId && ref.projectId === session.projectId,
          ),
        );
        const workspacePath =
          session.worktreePath ??
          projectByKey.get(`${session.environmentId}:${session.projectId}`)?.workspaceRoot;
        const clicked = await settlePromise(() =>
          api.contextMenu.show(
            buildDraftActionMenuItems(
              {
                hasPath: Boolean(workspacePath),
                hasBranch: Boolean(session.branch),
                hasProject: projectGroup != null,
              },
              messages,
            ),
            position,
            source,
          ),
        );
        if (clicked._tag === "Failure") return;
        switch (clicked.value) {
          case "project-settings":
            if (projectGroup)
              openProjectSettings(projectGroup, {
                environmentId: session.environmentId,
                projectId: session.projectId,
              });
            return;
          case "copy-path":
            if (workspacePath) copyPathToClipboard(workspacePath, { path: workspacePath });
            return;
          case "copy-branch":
            if (session.branch) copyBranchToClipboard(session.branch, { branch: session.branch });
            return;
          case "discard": {
            // The menu may outlive draft promotion; discarding then would strand the send.
            const current = useComposerDraftStore.getState().getDraftSession(draftId);
            if (current && !current.promotedTo) discardComposerDraft(draftId);
            return;
          }
        }
      })();
    },
  );

  const handleThreadContextMenu = useStableCallback(
    (
      threadRef: ScopedThreadRef,
      position: { x: number; y: number },
      source: ContextMenuSource,
      fromSearch = false,
    ) => {
      void (async () => {
        const api = readLocalApi();
        if (!api) return;
        const threadKey = scopedThreadKey(threadRef);
        const selectionState = useThreadSelectionStore.getState();
        // Search results are not selectable rows, so they always act on their own thread.
        if (
          !fromSearch &&
          selectionState.hasSelection() &&
          selectionState.selectedThreadKeys.has(threadKey)
        ) {
          await handleMultiSelectContextMenu(position, source);
          return;
        }
        // Search results also reach threads in collapsed shelves, which are not rendered rows.
        const thread =
          threadByKeyRef.current.get(threadKey) ??
          searchableThreads.find((candidate) => threadShellKey(candidate) === threadKey);
        if (!thread) return;
        const threadWorkspacePath =
          thread.worktreePath ??
          projectByKey.get(`${thread.environmentId}:${thread.projectId}`)?.workspaceRoot ??
          null;
        const configLoaded = serverConfigs.has(thread.environmentId);
        const isRegeneratingTitle = thread.titleRegeneration != null;
        const isSettled = settledThreadKeysRef.current.has(threadKey);
        const isSnoozed = snoozedThreadKeysRef.current.has(threadKey);
        const isPinned = thread.pinnedAt != null;
        const snoozePresets = resolveSnoozePresets(
          new Date(),
          timestampFormat,
          thread.environmentId,
          messages,
        );
        // The menu item the user reads decides the action, also when the pop-out closes meanwhile.
        const wasPoppedOut = isThreadPoppedOut(threadRef);
        const clicked = await settlePromise(() =>
          api.contextMenu.show(
            buildSidebarThreadMenuItems(
              {
                confirmsDelete: confirmThreadDelete,
                snoozePresets,
                ...(serverConfigs.get(thread.environmentId)?.environment.capabilities
                  .projectSections !== true
                  ? {}
                  : {
                      moveToSection: buildMoveToSectionMenuItem(
                        projectByKey.get(`${thread.environmentId}:${thread.projectId}`)?.sections ??
                          [],
                        thread.sectionId ?? null,
                      ),
                    }),
                canOperate: readEnvironmentScope(
                  threadRef.environmentId,
                  AuthOrchestrationOperateScope,
                ),
                canTriage: threadTriagePermitted(threadRef.environmentId),
                ...(readEnvironmentThreadGroupsEnabled(thread.environmentId)
                  ? { grouped: !!thread.group }
                  : {}),
                branch: thread.branch ?? null,
                isPinned,
                isSettled,
                ...(sectionLayoutEnabled && thread.followUpAt !== undefined && canFollowUp(thread)
                  ? { followUpMarked: thread.followUpAt !== null }
                  : {}),
                isSnoozed,
                canSnoozeNow: canSnooze(thread, { now: new Date().toISOString() }),
                isRegeneratingTitle,
                isRunning: !threadRuntimeCanArchive(thread.runtime),
                hasCompletedRun: canMarkLatestRunUnread(thread.latestRun, thread.source),
                canShareWithGuest: appAtomRegistry.get(
                  canShareWithGuestAtom(threadRef.environmentId),
                ),
                canMoveWorkspace: canMoveThreadWorkspace(thread),
                canContinueElsewhere:
                  threadCanStartHandoff(thread.handoff) &&
                  readCanMoveThreads(threadRef.environmentId),
                canTurnIntoProject: canTurnThreadIntoProject(threadRef),
                canRename: !fromSearch,
                // With Labs off, an open window still offers its way back.
                canPopout: threadPopoutsSupported && (threadPopoutWindowsEnabled || wasPoppedOut),
                isPoppedOut: wasPoppedOut,
                ...(threadKey === routeThreadKey
                  ? { shortcutLabel: (command) => shortcutLabelForCommand(keybindings, command) }
                  : {}),
                supports: {
                  settlement: configLoaded,
                  snooze: configLoaded,
                  pinning: configLoaded,
                  titleRegeneration: configLoaded,
                },
              },
              messages,
            ),
            position,
            source,
            { minWidth: 176 },
          ),
        );
        if (clicked._tag === "Failure" || clicked.value === null) return;
        if (
          threadActionRequiresOperate(clicked.value) &&
          !checkThreadOperations([thread], isThreadTriageAction(clicked.value), messages)
        )
          return;
        if (clicked.value === "move-to-unsorted" || clicked.value.startsWith("move-to-section:")) {
          await moveThreadToSection(
            threadRef,
            clicked.value === "move-to-unsorted"
              ? null
              : clicked.value.slice("move-to-section:".length),
          );
          return;
        }
        if (clicked.value?.startsWith("snooze:")) {
          const preset =
            clicked.value === "snooze:custom"
              ? await requestCustomSnooze()
              : pickSnoozePreset(
                  snoozePresets,
                  clicked.value.slice("snooze:".length),
                  timestampFormat,
                  thread.environmentId,
                  messages,
                );
          if (preset) attemptSnooze(threadRef, preset);
          return;
        }
        switch (clicked.value) {
          case "follow-up": {
            const followUp = thread.followUpAt == null;
            trackLocalActivity({
              ev: "followup_toggle",
              threadId: thread.id,
              followup: followUp,
              ...(thread.sectionId ? { sectionId: thread.sectionId } : {}),
            });
            await changeThreadFollowUp(threadRef, followUp);
            return;
          }
          case "group":
            openThreadGroupDialog({ kind: "add", threads: [thread] });
            return;
          case "ungroup":
            void setThreadGroups(ungrouped([thread]));
            return;
          case "popout":
            if (wasPoppedOut) closeThreadPopout(threadRef);
            else popOutThread(threadRef, messages);
            return;
          case "settle":
            attemptSettle(threadRef);
            return;
          case "unsettle":
            attemptUnsettle(threadRef);
            return;
          case "unsnooze":
            attemptUnsnooze(threadRef);
            return;
          case "pin":
            attemptPin(threadRef);
            return;
          case "unpin":
            attemptUnpin(threadRef);
            return;
          case "turn-into-project": {
            const result = await turnThreadIntoProject(threadRef);
            if (result._tag === "Success") {
              toastManager.add({
                type: "success",
                title: gt`Project created`,
                description: thread.title,
              });
            } else if (!isAtomCommandInterrupted(result)) {
              const error = squashAtomCommandFailure(result);
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: gt`Could not turn thread into a project`,
                  description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
                }),
              );
            }
            return;
          }
          case "rename":
            startThreadRename(threadRef, thread.title);
            return;
          case "share-guest":
            openGuestShareDialog(threadRef);
            return;
          case "move-workspace":
            openThreadWorkspaceDialog(threadRef, "project");
            return;
          case "continue-elsewhere":
            openThreadHandoffDialog(threadRef);
            return;
          case "regenerate-title": {
            if (isRegeneratingTitle) return;
            const toast = titleRegenerationToast(
              [
                await regenerateThreadTitle({
                  environmentId: threadRef.environmentId,
                  input: { threadId: threadRef.threadId },
                }),
              ],
              messages,
            );
            if (toast) toastManager.add(toast);
            return;
          }
          case "mark-unread":
            markThreadUnread(threadRef);
            return;
          case "copy-path":
            if (!threadWorkspacePath) {
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: gt`Path unavailable`,
                  description: gt`This thread does not have a workspace path to copy.`,
                }),
              );
              return;
            }
            copyPathToClipboard(threadWorkspacePath, { path: threadWorkspacePath });
            return;
          case "copy-branch":
            if (thread.branch) {
              copyBranchToClipboard(thread.branch, { branch: thread.branch });
            }
            return;
          case "copy-thread":
            void copyThreadReference(
              threadChipCopyTarget(threadRef, thread.title, configuredHostedAppUrl(), messages),
            );
            return;
          case "copy-thread-id":
            copyThreadIdToClipboard(thread.id, { threadId: thread.id });
            return;
          case "archive": {
            if (confirmThreadArchive) {
              const confirmed = await settlePromise(() =>
                api.dialogs.confirm(gt`Archive thread "${{ title: thread.title }}"?`),
              );
              if (confirmed._tag === "Failure" || !confirmed.value) return;
            }
            let didArchive = false;
            markUserChatAction(scopedThreadKey(threadRef), "archived");
            const result = await archiveThread(threadRef, {
              onArchived: () => {
                didArchive = true;
              },
            });
            if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
              const error = squashAtomCommandFailure(result);
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: didArchive
                    ? gt`Thread archived, but navigation failed`
                    : gt`Failed to archive thread`,
                  description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
                }),
              );
              return;
            }
            return;
          }
          case "delete": {
            if (confirmThreadDelete) {
              const confirmed = await settlePromise(() =>
                api.dialogs.confirm(
                  [
                    gt`Delete thread "${{ title: thread.title }}"?`,
                    gt`This permanently clears conversation history for this thread.`,
                  ].join("\n"),
                  { variant: "destructive" },
                ),
              );
              if (confirmed._tag === "Failure" || !confirmed.value) return;
            }
            const result = await deleteThread(threadRef);
            if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
              const error = squashAtomCommandFailure(result);
              toastManager.add(
                stackedThreadToast({
                  type: "error",
                  title: gt`Failed to delete thread`,
                  description: thrownErrorMessage(error, messages) ?? gt`An error occurred.`,
                }),
              );
              return;
            }
            return;
          }
          default:
            return;
        }
      })();
    },
  );
  const handleSearchResultContextMenu = useStableCallback(
    (threadRef: ScopedThreadRef, position: { x: number; y: number }, source: ContextMenuSource) =>
      handleThreadContextMenu(threadRef, position, source, true),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to window keydown for thread navigation shortcuts using the current thread list
  useEffect(() => {
    const onWindowKeyDown = (event: KeyboardEvent, capture: boolean) => {
      if (event.defaultPrevented || event.repeat || isCommandPaletteOpen() || isModelPickerOpen()) {
        return;
      }
      if (isInsideKeybindingCapture(event.target)) return;
      const command = resolveShortcutCommand(event, keybindings, {
        platform: navigator.platform,
        matchCommand: (candidate) =>
          capture
            ? threadTraversalDirectionFromCommand(candidate) !== null
            : threadJumpIndexFromCommand(candidate) !== null,
        readContext: () => threadShortcutContext(routeThreadRef),
      });
      const navigateToRowKey = (targetRowKey: string | null) => {
        if (!targetRowKey) return false;
        const targetDraftId = draftIdByRowKey.get(targetRowKey);
        const targetThread = threadByKey.get(targetRowKey);
        if (targetDraftId === undefined && !targetThread) return false;
        event.preventDefault();
        event.stopPropagation();
        if (targetDraftId !== undefined) navigateToDraft(targetDraftId);
        else if (targetThread)
          navigateToThread(scopeThreadRef(targetThread.environmentId, targetThread.id));
        return true;
      };
      // Traversal runs before a focused editor can consume the key. Jumps wait for the
      // bubble phase, because focused widgets (the SSH host suggestions) claim them.
      const traversalDirection = capture ? threadTraversalDirectionFromCommand(command) : null;
      const jumpIndex = capture ? null : threadJumpIndexFromCommand(command ?? "");
      if (traversalDirection === null && jumpIndex === null) return;
      if (blockConfirmationShortcut(event)) return;
      if (traversalDirection !== null) {
        navigateToRowKey(
          resolveAdjacentThreadId({
            threadIds: orderedRowKeys,
            currentThreadId: routeRowKey,
            direction: traversalDirection,
          }),
        );
        return;
      }
      if (jumpIndex === null) return;
      navigateToRowKey(orderedRowKeys[jumpIndex] ?? null);
    };
    const onCaptureKeyDown = (event: KeyboardEvent) => onWindowKeyDown(event, true);
    const onBubbleKeyDown = (event: KeyboardEvent) => onWindowKeyDown(event, false);
    window.addEventListener("keydown", onCaptureKeyDown, true);
    window.addEventListener("keydown", onBubbleKeyDown);
    return () => {
      window.removeEventListener("keydown", onCaptureKeyDown, true);
      window.removeEventListener("keydown", onBubbleKeyDown);
    };
  }, [
    draftIdByRowKey,
    keybindings,
    navigateToDraft,
    navigateToThread,
    orderedRowKeys,
    routeRowKey,
    routeThreadRef,
    threadByKey,
  ]);

  const showJumpHints = useThreadJumpHintsVisible(keybindings, routeThreadRef);
  const draftJumpLabelById = showJumpHints
    ? new Map(
        listedDraftIds.flatMap((id) => {
          const label = jumpLabelByKey.get(`draft:${id}`);
          return label ? [[id, label] as const] : [];
        }),
      )
    : null;

  const handleNewThreadClick = (event?: ReactMouseEvent) => {
    const scopedProjectRef = resolveScopedNewThreadProjectRef({
      shiftKey: event?.shiftKey ?? false,
      // The folder sidebar's header button always opens the picker.
      scopedProjectGroups: boringSidebarEnabled ? [] : scopedProjectGroups,
      viewed: newThreadContext.activeThread ?? newThreadContext.activeDraftThread,
    });
    if (scopedProjectRef) {
      if (isMobile) setOpenMobile(false);
      void handleNewThread(scopedProjectRef);
      return;
    }
    const workroom = projects.find(
      (project) =>
        project.environmentId === primaryEnvironmentId &&
        project.workspaceRoot.endsWith("/Codex_Workroom") &&
        project.archivedAt == null,
    );
    if (workroom && !event?.shiftKey) {
      if (isMobile) setOpenMobile(false);
      void handleNewThread(scopeProjectRef(workroom.environmentId, workroom.id), {
        envMode: "local",
        worktreePath: null,
        branch: null,
      });
      return;
    }
    if (
      shouldCreateNewThreadInCurrentProject(
        event?.shiftKey ?? false,
        scopeGroups.length,
        projectGroups.length,
      )
    ) {
      if (isMobile) setOpenMobile(false);
      // With no current or open project, such as when every project is archived, pick one.
      void startNewThreadFromContext({
        activeDraftThread: newThreadContext.activeDraftThread,
        activeThread: newThreadContext.activeThread ?? undefined,
        defaultProjectRef: newThreadContext.defaultProjectRef,
        handleNewThread,
        selectedEnvironmentId: newThreadContext.selectedEnvironmentId,
      }).then((started) => {
        if (!started) openCommandPalette({ open: "new-thread-in" });
      });
      return;
    }
    if (isMobile) setOpenMobile(false);
    openCommandPalette({ open: "new-thread-in" });
  };

  const newThreadShortcutLabel =
    shortcutLabelForCommand(keybindings, "chat.new") ??
    (shouldCreateNewThreadInCurrentProject(false, scopeGroups.length, projectGroups.length)
      ? shortcutLabelForCommand(keybindings, "chat.newLocal")
      : undefined);
  const newThreadInProjectShortcutLabel = shortcutLabelForCommand(keybindings, "chat.newLocal");
  const renderSearchResult = (thread: EnvironmentThreadShell, index: number) => {
    const threadKey = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    return (
      <SidebarSearchResultRow
        isSettled={settledThreadKeys.has(threadKey)}
        key={threadKey}
        thread={thread}
        project={projectByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null}
        projectIconFallbacks={projectIconFallbacksByKey.get(
          `${thread.environmentId}:${thread.projectId}`,
        )}
        projectDisplayName={
          projectDisplayNameByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null
        }
        environmentLabel={environmentLabelById.get(thread.environmentId) ?? null}
        environmentMachine={environmentMachineById.get(thread.environmentId) ?? "server"}
        providerEntryByInstanceId={
          providerEntriesByEnvironment.get(thread.environmentId) ?? EMPTY_PROVIDER_ENTRIES
        }
        isHighlighted={activeSearchResultIndex === index}
        isKeyboardHighlighted={activeSearchResultIndex === index && isKeyboardSearchHighlight}
        scrollIntoView={activeSearchResultIndex === index && scrollActiveSearchResult}
        isRouteActive={routeRowThreadKey === threadKey}
        resultId={threadSearchResultId(index)}
        searchMatch={
          threadSearchMatchByKey.get(
            threadSearchMatchKey({
              environmentId: thread.environmentId,
              threadId: thread.id,
            }),
          ) ?? null
        }
        searchQuery={threadSearchQuery}
        searchMatchQuery={threadSearch.query}
        onHighlight={() => {
          if (activeSearchResultIndex === index) return;
          highlightSearchResult(index, false);
        }}
        onContextMenu={handleSearchResultContextMenu}
        onSelect={() => selectThreadSearchResult(thread)}
        onFileDropThreads={handleFileDrop}
      />
    );
  };
  return (
    <SidebarFolderDrop>
      <SidebarChromeHeader isElectron={isElectron} />
      <SidebarAnswerPopover containerRef={sidebarContentRef} />
      <SidebarContent
        ref={sidebarContentRef}
        className={cn(
          "min-h-full",
          // dnd-kit scrolls by the labels that open above the lifted row; a short list must have that room.
          dragState !== null &&
            !isContextDrag &&
            !groupOutlines.has(dragState.activeKey) &&
            (dragState.activeSection === "pinned"
              ? "min-h-[calc(100%+1.5rem)]"
              : "min-h-[calc(100%+3rem)]"),
        )}
        fixedHeader={
          <SidebarGroup className="z-[1]">
            <SidebarMenuButton
              onClick={() => {
                markDirectSidebarClick();
                if (isMobile) setOpenMobile(false);
                void router.navigate({ to: "/" });
              }}
            >
              <Clock3Icon aria-hidden />
              <span>
                <T>Today</T>
              </span>
            </SidebarMenuButton>
            <OtisButton environmentId={primaryEnvironmentId} onOpen={navigateToThread} />
            <SidebarRecentToggle
              active={recentVisible}
              followUpCount={recentCount}
              onToggle={() => {
                trackLocalActivity({ ev: "sidebar_button", target: "recent_toggle" });
                clearSelection();
                if (linkedSection) useSectionLinkStore.setState({ target: null });
                if (isSearchingThreads) clearThreadSearch();
                const viewport = sidebarContentRef.current?.closest<HTMLElement>(
                  "[data-slot='scroll-area-viewport']",
                );
                if (!recentVisible) {
                  savedSidebarScrollTopRef.current = viewport ? viewport.scrollTop : null;
                  setRecentOpen(true);
                  scrollSidebarToTop(sidebarContentRef.current);
                } else {
                  const restoreTop = savedSidebarScrollTopRef.current;
                  savedSidebarScrollTopRef.current = null;
                  setRecentOpen(false);
                  if (restoreTop !== null && viewport) {
                    requestAnimationFrame(() => {
                      viewport.scrollTop = restoreTop;
                    });
                  }
                }
              }}
            />
            {scopeEnvironments.length > 1 ? (
              <SidebarEnvironmentScopePicker
                environments={scopeEnvironments}
                selectedEnvironmentId={selectedEnvironmentId}
                onSelect={(environmentId) => {
                  clearSelection();
                  switchEnvironment(environmentId);
                }}
              />
            ) : null}
            <SidebarThreadHeader
              hasProjects={projectGroups.length > 0}
              projectScope={
                <SidebarProjectScopeMenu
                  scopeGroups={scopeGroups}
                  scopedProjectGroups={scopedProjectGroups}
                  projectScopeKeys={projectScopeKeys}
                  showProjectEnvironments={showProjectEnvironments}
                  primaryEnvironmentId={primaryEnvironmentId}
                  environmentMachineById={environmentMachineById}
                  keybindings={keybindings}
                  onSetProjectScopeKeys={setProjectScopeKeys}
                  onToggleProjectScopeKey={toggleProjectScopeKey}
                  onOpenProjectSettings={openProjectSettings}
                  onOpenAddProject={openAddProjectCommandPalette}
                />
              }
              onNewThread={handleNewThreadClick}
              newThreadDisabled={projects.length === 0}
              newThreadShortcutLabel={newThreadShortcutLabel}
              newThreadInProjectShortcutLabel={newThreadInProjectShortcutLabel}
              showNewThreadInProjectHint={
                !shouldCreateNewThreadInCurrentProject(
                  false,
                  scopeGroups.length,
                  projectGroups.length,
                )
              }
              searchInputRef={threadSearchInputRef}
              searchQuery={threadSearchQuery}
              onSearchQueryChange={changeThreadSearch}
              onSearchFocus={() => {
                if (recentSearches.length && !linkedSection) rememberThreadListScroll();
                setSearchFocused(true);
              }}
              onSearchBlur={(event) => {
                const next = event.relatedTarget;
                if (
                  next &&
                  (event.currentTarget.contains(next) || next === clearSearchHistoryRef.current)
                )
                  return;
                setSearchFocused(false);
                if (showRecentSearches) setSearchHighlightKey(null);
              }}
              onSearchKeyDown={handleThreadSearchKeyDown}
              isSearching={isSearchingThreads}
              searchResultCount={searchResultKeys.length}
              searchSections={sectionLayoutEnabled}
              activeSearchResultIndex={activeSearchResultIndex}
              onClearSearch={clearThreadSearch}
            />
            <SidebarMenuButton onClick={() => openScheduledTasks()}>
              <Clock3Icon aria-hidden />
              <span>
                <T>Scheduled tasks</T>
              </span>
            </SidebarMenuButton>
            {activeChatOffscreen && activeRouteThread ? (
              <div
                data-show-in-sidebar-bar=""
                className="mt-1 flex min-w-0 items-center justify-between gap-2 rounded-md border border-sidebar-border/80 bg-accent/40 px-2 py-1 text-xs"
              >
                <span className="flex min-w-0 items-center gap-1.5 text-sidebar-muted-foreground">
                  <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-primary" />
                  <span className="truncate">{activeRouteThread.title}</span>
                </span>
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={handleShowActiveInSidebar}
                  className="shrink-0"
                >
                  <LocateFixedIcon aria-hidden className="size-3" />
                  <T>Show in sidebar</T>
                </Button>
              </div>
            ) : null}
          </SidebarGroup>
        }
      >
        <SidebarGroup className="flex-1" role="presentation">
          {recentVisible ? (
            <SidebarRecentFilters
              scope={recentScope}
              showSettled={showRecentSettled}
              followUpCount={recentCount}
              changeCount={chatTrailChanges.length}
              onScopeChange={(scope) => {
                trackLocalActivity({ ev: "sidebar_button", target: `recent_chip_${scope}` });
                setRecentScope(scope);
              }}
              onToggleSettled={() => {
                trackLocalActivity({ ev: "sidebar_button", target: "recent_show_settled" });
                setShowRecentSettled(!showRecentSettled);
              }}
            />
          ) : null}
          {showRecentSearches ? (
            <>
              <ul
                id="sidebar-thread-search-results"
                role="listbox"
                aria-label={gt`Recent searches`}
                className="flex flex-col gap-px"
              >
                {recentSearches.map((query, index) => (
                  <li
                    key={query}
                    role="presentation"
                    className="group/recent-search"
                    ref={index === 0 ? scrollRecentSearchIntoView : undefined}
                  >
                    <SidebarMenuButton
                      type="button"
                      role="option"
                      tabIndex={-1}
                      id={threadSearchResultId(index)}
                      aria-selected={activeSearchResultIndex === index}
                      isActive={activeSearchResultIndex === index}
                      ref={
                        activeSearchResultIndex === index && isKeyboardSearchHighlight
                          ? scrollRecentSearchIntoView
                          : undefined
                      }
                      onMouseMove={() => {
                        if (activeSearchResultIndex !== index) highlightSearchResult(index, false);
                      }}
                      onPointerDown={(event) => event.preventDefault()}
                      onClick={() => {
                        changeThreadSearch(query);
                        threadSearchInputRef.current?.focus();
                      }}
                    >
                      <span
                        className="min-w-0 flex-1 truncate"
                        dir={textDirection(query) ?? "auto"}
                      >
                        {query}
                      </span>
                      <ArrowUpLeftIcon
                        aria-hidden
                        className={cn(
                          "size-3.5 rtl:-scale-x-100",
                          activeSearchResultIndex !== index &&
                            "opacity-60 group-hover/recent-search:opacity-100",
                        )}
                      />
                    </SidebarMenuButton>
                  </li>
                ))}
              </ul>
              <div className="mt-2 pl-0.5">
                <Button
                  ref={clearSearchHistoryRef}
                  size="xs-multiline"
                  variant="ghost-muted"
                  onPointerDown={(event) => event.preventDefault()}
                  onBlur={() => {
                    setSearchFocused(false);
                    setSearchHighlightKey(null);
                  }}
                  onClick={() => {
                    changeThreadSearch("");
                    useSearchQueryHistoryStore.getState().clear();
                    threadSearchInputRef.current?.focus();
                  }}
                >
                  <span className="text-xs font-normal opacity-75">{gt`Clear search history`}</span>
                </Button>
              </div>
            </>
          ) : null}
          {isSearchingThreads ? (
            sidebarSearchResults.length > 0 ? (
              <TooltipProvider
                key="sidebar-thread-search-tooltips-150"
                delay={150}
                closeDelay={0}
                timeout={400}
              >
                <DndContext
                  sensors={dndSensors}
                  autoScroll={false}
                  onDragStart={(event) => {
                    contextDragKeyRef.current = String(event.active.id);
                  }}
                  onDragEnd={handleThreadDragEnd}
                >
                  <ul
                    ref={searchResultsListRef}
                    id="sidebar-thread-search-results"
                    role="listbox"
                    aria-label={
                      sectionLayoutEnabled
                        ? gt`Section and thread search results`
                        : gt`Thread search results`
                    }
                    className="flex flex-col gap-px"
                  >
                    {sidebarSearchResults.map((result, index) => {
                      if (result.kind === "thread") return renderSearchResult(result.thread, index);
                      const highlighted = activeSearchResultIndex === index;
                      return (
                        <li key={result.key} role="presentation">
                          <button
                            ref={
                              highlighted && scrollActiveSearchResult
                                ? scrollHighlightedSectionIntoView
                                : undefined
                            }
                            id={threadSearchResultId(index)}
                            type="button"
                            role="option"
                            tabIndex={-1}
                            aria-selected={highlighted}
                            aria-label={gt`Go to section ${{ section: result.section.name }} in ${{ project: result.project.title }}`}
                            onMouseMove={() => {
                              if (activeSearchResultIndex === index) return;
                              highlightSearchResult(index, false);
                            }}
                            onClick={() => void selectSectionSearchResult(result)}
                            className={cn(
                              "flex min-h-9 w-full cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-1 text-left text-sm outline-none",
                              highlighted
                                ? "bg-sidebar-row-active text-sidebar-foreground"
                                : "text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground",
                            )}
                          >
                            <FolderIcon aria-hidden className="size-4 shrink-0" />
                            <span className="flex min-w-0 flex-1 flex-col">
                              <span className="truncate font-medium text-foreground">
                                {result.section.name}
                              </span>
                              <span className="truncate text-xs">
                                <T>Section ·</T> {result.project.title}
                              </span>
                            </span>
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </DndContext>
              </TooltipProvider>
            ) : (
              <p
                role="status"
                className="px-2 py-6 text-center text-xs text-sidebar-muted-foreground"
              >
                {threadSearch.isPending
                  ? gt`Searching thread messages…`
                  : threadSearch.failed
                    ? gt`Couldn't search thread messages`
                    : sectionLayoutEnabled
                      ? gt`No sections or threads found`
                      : gt`No threads found`}
              </p>
            )
          ) : null}
          {/* A scope can hide every active thread; say so even when its project still has settled ones. */}
          {!recentVisible && showEmptyState && sectionDrafts.size === 0 ? (
            <div className="flex flex-col items-center gap-2 px-2 py-6 text-center text-xs text-muted-foreground/60">
              {projects.length === 0 ? (
                <>
                  <span>
                    <T>No projects yet</T>
                  </span>
                  <button
                    type="button"
                    onClick={openAddProjectCommandPalette}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-sidebar-border px-2.5 py-1 text-2xs font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                  >
                    <PlusIcon className="-mx-0.5 size-3" />
                    <T>Add project</T>
                  </button>
                </>
              ) : scopedProjectGroups.length > 0 ? (
                <>
                  <span>
                    {settledCount > 0
                      ? scopedProjectGroups.length > 1
                        ? gt`No active threads in these projects`
                        : gt`No active threads in ${{ project: scopedProjectGroups[0]!.displayName }}`
                      : scopedProjectGroups.length > 1
                        ? gt`No threads in these projects yet`
                        : gt`No threads in ${{ project: scopedProjectGroups[0]!.displayName }} yet`}
                  </span>
                  <button
                    type="button"
                    onClick={() => setProjectScopeKeys([])}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-sidebar-border px-2.5 py-1 text-2xs font-medium text-sidebar-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
                  >
                    <T>Show all projects</T>
                  </button>
                </>
              ) : (
                <T>No threads yet</T>
              )}
            </div>
          ) : null}
          {showThreadList ? (
            <DndContext
              sensors={dndSensors}
              autoScroll={isContextDrag ? false : SIDEBAR_AUTO_SCROLL}
              collisionDetection={dndCollisionDetection}
              modifiers={dndModifiers}
              onDragStart={handleThreadDragStart}
              onDragOver={handleThreadDragOver}
              onDragEnd={handleThreadDragEnd}
            >
              <SidebarSortableContext
                items={sidebarListItems}
                dragging={dragState !== null}
                enabled={!isContextDrag}
                settledOrder={draggedSettledOrder}
                settledExpanded={settledShelfExpanded}
                settledVisibleCount={settledVisibleCount}
                routeThreadKey={routeRowThreadKey}
                snoozedThreadCount={snoozedThreads.length}
                sectionLayoutEnabled={sectionLayoutEnabled}
                sortableIds={sortableIds}
              >
                <ul
                  ref={attachTreeRef}
                  // Presentation flattens VoiceOver's list interaction boundary while preserving descendant
                  // controls.
                  role="presentation"
                  className={cn(
                    "relative flex flex-col gap-px",
                    sidebarListItems.length > 0 && "flex-1",
                    actionSweep !== null && "**:pointer-events-none",
                    // Projected rows (two boundary labels, two hints) extend the scroll range; a range that
                    // shrinks as the target changes clamps scrollTop and flips the target under a still pointer.
                    // A group drag projects none.
                    dragState !== null &&
                      !isContextDrag &&
                      !groupOutlines.has(dragState.activeKey) &&
                      "after:pointer-events-none after:absolute after:inset-x-0 after:-bottom-(--sidebar-drag-reach) after:h-px after:content-['']",
                  )}
                  style={
                    dragState === null
                      ? undefined
                      : ({ "--sidebar-drag-reach": `${dragState.reach}px` } as CSSProperties)
                  }
                >
                  {(() => {
                    const draggedOutline =
                      dragState === null || isContextDrag
                        ? undefined
                        : groupOutlines.get(dragState.activeKey);
                    const renderThreadRow = (
                      thread: EnvironmentThreadShell,
                      section: SidebarSection,
                      // The tree row of the project folder this row sits in.
                      folderRow?: string,
                      nested = false,
                      waiting?: WaitingOnYouEntry,
                    ): ReactNode => {
                      const threadKey = scopedThreadKey(
                        scopeThreadRef(thread.environmentId, thread.id),
                      );
                      const isCard =
                        section === "active" || section === "pinned" || section === "working";
                      const children = (
                        recentVisible ? [] : (childrenByParentKey.get(threadKey) ?? [])
                      ).filter(
                        (child) =>
                          (!sectionLayoutEnabled ||
                            workKeys.has(threadKey) ||
                            !isSectionHelperThread(child)) &&
                          (!sectionLayoutEnabled ||
                            section === "settled" ||
                            sectionByThreadKey.get(threadShellKey(child)) !== "settled"),
                      );
                      const outline = outlines.get(threadKey);
                      const rowVariant = nested
                        ? "slim"
                        : outline
                          ? "outline"
                          : folderRow
                            ? folderRowsMultiline
                              ? "folder-multiline"
                              : "folder"
                            : isCard
                              ? "card"
                              : "slim";
                      const row = (
                        <MemoSortableThreadRow
                          key={threadKey}
                          sortableId={threadKey}
                          contextDrag={isContextDrag}
                          sortableDisabled={
                            recentVisible ||
                            nested ||
                            (sectionLayoutEnabled
                              ? !canUpdateSections(
                                  scopeProjectRef(thread.environmentId, thread.projectId),
                                ) || renamingThreadKey === threadKey
                              : projectFolders !== null ||
                                renamingThreadKey === threadKey ||
                                !draggableThreadKeys.has(threadKey) ||
                                optimisticDrop !== null)
                          }
                          thread={thread}
                          childThread={nested}
                          childCount={children.length}
                          onToggleChildren={toggleThreadChildren}
                          variant={rowVariant}
                          lastInGroup={
                            outline?.collapsed === true || outline?.members.at(-1) === thread
                          }
                          followsGroupDrag={outline !== undefined && outline === draggedOutline}
                          dragInGroup={
                            dragState?.activeKey === threadKey && !isContextDrag
                              ? dragState.targetSection !== "settled" &&
                                dragState.targetGroup !== null
                              : null
                          }
                          activeGroup={outline?.active}
                          groupTint={
                            groupTintEnabled ? groupIconColor(outline?.group.icon) : undefined
                          }
                          layout={rowLayout}
                          section={section}
                          waiting={waiting}
                          navigationParent={
                            outline?.id ??
                            folderRow ??
                            (section === "working" || section === "snoozed" || section === "settled"
                              ? `shelf:${section}`
                              : undefined)
                          }
                          variantAction={
                            section === "snoozed"
                              ? "unsnooze"
                              : section === "settled"
                                ? "unsettle"
                                : "settle"
                          }
                          settlementSupported={
                            thread.archivedAt === null && serverConfigs.has(thread.environmentId)
                          }
                          snoozeSupported={
                            thread.archivedAt === null && serverConfigs.has(thread.environmentId)
                          }
                          multiplePullRequestsSupported={serverConfigs.has(thread.environmentId)}
                          pinningSupported={serverConfigs.has(thread.environmentId)}
                          isPinned={thread.pinnedAt != null}
                          dropVerb={
                            dragState?.activeKey === threadKey
                              ? resolveSidebarDropVerb(dragState.activeSection, dragTargetSection)
                              : null
                          }
                          dragOverPinned={
                            dragState?.activeKey === threadKey && dragTargetSection === "pinned"
                          }
                          sweepAction={actionSweep?.keys.has(threadKey) ? actionSweep.action : null}
                          snoozedUntil={
                            section === "snoozed" && !outline?.sharedWakeAt
                              ? (thread.snoozedUntil ?? null)
                              : null
                          }
                          wokeAt={threadWokeAt(thread, { now: snoozeNow })}
                          isActive={routeRowThreadKey === threadKey}
                          revealRef={routeRowThreadKey === threadKey ? revealActiveRow : undefined}
                          isRouteThread={routeThreadKey === threadKey}
                          readOpensPullRequestsInRightPanel={readOpensPullRequestsInRightPanel}
                          jumpLabel={showJumpHints ? (jumpLabelByKey.get(threadKey) ?? null) : null}
                          environmentLabel={environmentLabelById.get(thread.environmentId) ?? null}
                          environmentMachine={
                            environmentMachineById.get(thread.environmentId) ?? "server"
                          }
                          project={
                            projectByKey.get(`${thread.environmentId}:${thread.projectId}`) ?? null
                          }
                          projectIconFallbacks={projectIconFallbacksByKey.get(
                            `${thread.environmentId}:${thread.projectId}`,
                          )}
                          projectDisplayName={
                            projectDisplayNameByKey.get(
                              `${thread.environmentId}:${thread.projectId}`,
                            ) ?? null
                          }
                          providerEntryByInstanceId={
                            providerEntriesByEnvironment.get(thread.environmentId) ??
                            EMPTY_PROVIDER_ENTRIES
                          }
                          timestampFormat={timestampFormat}
                          onThreadClick={
                            recentVisible ? handleRecentThreadClick : handleThreadClickStable
                          }
                          onThreadActivate={
                            waiting
                              ? (ref) =>
                                  navigateToThread(
                                    resolveThreadOpenRoute(ref, waiting.thread.source, false),
                                    undefined,
                                    "waiting_group",
                                  )
                              : recentVisible
                                ? activateRecentThread
                                : activateSectionThread
                          }
                          onFollowUp={
                            sectionLayoutEnabled &&
                            thread.followUpAt !== undefined &&
                            canFollowUp(thread)
                              ? changeThreadFollowUp
                              : undefined
                          }
                          onStartRename={startThreadRename}
                          onRenameTitleChange={setRenamingTitle}
                          onCommitRename={commitThreadRename}
                          onCancelRename={cancelThreadRename}
                          isRenaming={renamingThreadKey === threadKey}
                          renamingTitle={renamingThreadKey === threadKey ? renamingTitle : ""}
                          onContextMenu={handleThreadContextMenu}
                          onSettle={attemptSettleStable}
                          onActionSweepStart={startActionSweep}
                          onUnsettle={attemptUnsettle}
                          onSnooze={attemptSnooze}
                          onUnsnooze={attemptUnsnooze}
                          onUnpin={attemptUnpin}
                          onAcknowledgeWoke={acknowledgeWoke}
                          onFileDropThreads={handleFileDrop}
                        />
                      );
                      return children.length > 0 && thread.childrenExpanded ? (
                        <Fragment key={threadKey}>
                          {row}
                          <li role="presentation" className="min-w-0 list-none ps-3">
                            <ul
                              aria-label={gt`Children of ${{ title: thread.title }}`}
                              className="min-w-0 border-s border-border/60 ps-1"
                            >
                              {children.map((child) =>
                                renderThreadRow(child, section, threadKey, true),
                              )}
                            </ul>
                          </li>
                        </Fragment>
                      ) : (
                        row
                      );
                    };
                    if (recentVisible) {
                      if (recentScope === "changes") {
                        return (
                          <SidebarChatTrailList
                            entries={chatTrailChanges}
                            onGoBack={handleWayBackGo}
                            onPutBack={handleWayBackPutBack}
                          />
                        );
                      }
                      const justOpenedRows: JustOpenedRow[] = chatTrailRecentOpened
                        .slice(0, 6)
                        .map((chat) => {
                          const live = threads.find(
                            (candidate) => threadShellKey(candidate) === chat.threadKey,
                          );
                          const liveProject = live
                            ? projectByKey.get(`${live.environmentId}:${live.projectId}`)
                            : undefined;
                          const liveSectionName =
                            live?.sectionId != null
                              ? (liveProject?.sections?.find(
                                  (section) => section.id === live.sectionId,
                                )?.name ?? chat.sectionName)
                              : chat.sectionName;
                          const statusNote =
                            live?.archivedAt != null
                              ? "Archived"
                              : live?.settledOverride === "settled"
                                ? "Settled"
                                : live && effectiveSnoozed(live, { now: snoozeNow })
                                  ? "Snoozed"
                                  : null;
                          const place = liveSectionName ?? "Unsorted";
                          const locationLabel = statusNote ? `${statusNote} · ${place}` : place;
                          return {
                            chat: live ? { ...chat, title: live.title } : chat,
                            locationLabel,
                            isCurrent: chat.threadKey === routeThreadKey,
                          };
                        });
                      const justOpenedNode =
                        justOpenedRows.length > 0 ? (
                          <SidebarJustOpenedList
                            key="just-opened"
                            items={justOpenedRows}
                            onOpen={handleOpenJustOpened}
                          />
                        ) : null;
                      if (recentGroups.length === 0) {
                        return (
                          <>
                            {justOpenedNode}
                            <li className="list-none px-2 py-6 text-center text-xs text-sidebar-muted-foreground">
                              {archivedRecent.isLoading ? (
                                <T>Loading archived threads</T>
                              ) : recentScope === "followup" ? (
                                <T>No chats marked for follow-up</T>
                              ) : recentScope === "all_unsettled" ? (
                                <T>No unsettled chats</T>
                              ) : (
                                <T>No recent chats</T>
                              )}
                            </li>
                          </>
                        );
                      }
                      return [
                        justOpenedNode,
                        ...recentGroups.map(({ key, sectionId, threads }) => {
                          const first = threads[0]!;
                          const project = projectByKey.get(
                            `${first.environmentId}:${first.projectId}`,
                          );
                          const name = project?.sections?.find(
                            (section) => section.id === sectionId,
                          )?.name;
                          return (
                            <SidebarRecentGroup key={key} name={name ?? gt`Unsorted`}>
                              {threads.map((thread) =>
                                renderThreadRow(
                                  thread,
                                  isRecentFinished(thread) ? "settled" : "active",
                                  key,
                                ),
                              )}
                            </SidebarRecentGroup>
                          );
                        }),
                      ];
                    }
                    const from =
                      isContextDrag || draggedOutline ? null : (dragState?.activeSection ?? null);
                    const items: ReactNode[] = [
                      ...(chatMovedNotice
                        ? [
                            <SidebarChatMovedNotice
                              key="chat-moved-notice"
                              notice={chatMovedNotice}
                              onGoBack={handleWayBackGo}
                              onPutBack={handleWayBackPutBack}
                              onDismiss={() => useChatTrailStore.getState().dismissNotice()}
                            />,
                          ]
                        : []),
                      <SidebarDraftBlock
                        key="draft-sessions"
                        draftIds={draftIds}
                        routeDraftComposer={routeDraftComposer}
                        terminalLabels={draftTerminalLabels}
                        jumpLabelByDraftId={draftJumpLabelById}
                        projectByKey={projectByKey}
                        projectIconFallbacksByKey={projectIconFallbacksByKey}
                        projectDisplayNameByKey={projectDisplayNameByKey}
                        routeDraftId={routeDraftIdForRows}
                        layout={rowLayout}
                        onNavigateToDraft={navigateToDraft}
                        onDraftContextMenu={handleDraftContextMenu}
                        onFileDropDraft={handleFileDrop}
                      />,
                    ];
                    if (sectionLayoutEnabled) {
                      items.push(
                        <SidebarProjectSections
                          key="project-sections"
                          onOpenSpoken={spokenAvailable ? openSpoken : undefined}
                          linkedSection={
                            linkedSection ??
                            (navigationRevealTarget?.sectionOpen ? navigationRevealTarget : null)
                          }
                          onLinkedSectionFolded={dismissRevealedSection}
                          projects={sectionProjects}
                          drafts={sectionDrafts}
                          renderDraft={(draft) => (
                            <SidebarSectionDraftRow
                              key={draft.draftId}
                              draftId={draft.draftId}
                              layout={rowLayout}
                              isActive={draft.draftId === routeDraftIdForRows}
                              promoting={draft.promoting}
                              onNavigate={navigateToDraft}
                              onContextMenu={handleDraftContextMenu}
                              onFileDrop={handleFileDrop}
                            />
                          )}
                          threads={searchableThreads.filter(
                            (thread) => !workKeys.has(threadShellKey(thread)),
                          )}
                          workThreads={workRoots}
                          workExpanded={otisWorkExpanded}
                          onWorkExpandedChange={setOtisWorkExpanded}
                          nativeSourceOnly={nativeSourceOnly}
                          onNativeSourceOnlyChange={setNativeSourceOnly}
                          isSettled={(thread) => thread.settledOverride === "settled"}
                          routeThreadKey={routeThreadKey}
                          hasActiveWork={searchableThreads.some(
                            (thread) =>
                              !workKeys.has(threadShellKey(thread)) && isThreadWorking(thread),
                          )}
                          tidyUpSuppressed={
                            isSearchingThreads ||
                            dragState !== null ||
                            sectionDrafts.size > 0 ||
                            connectedEnvironmentIds.length === 0
                          }
                          onSettleTidyUp={settleTidyUpThreads}
                          onUndoTidyUp={undoTidyUpThreads}
                          onNewThread={(project, sectionId) => {
                            if (isMobile) setOpenMobile(false);
                            void handleNewThread(project, {
                              sectionId,
                              envMode: "local",
                              worktreePath: null,
                              branch: null,
                            });
                          }}
                          canUpdate={canUpdateSections}
                          onUpdate={updateProjectSections}
                          canMakeSchedule={(project) => canMakeSchedule(project.environmentId)}
                          onScheduledTasks={(project, sectionId) =>
                            openProjectSectionSchedules(project, false, sectionId)
                          }
                          onMakeSchedule={(project, sectionId) =>
                            openProjectSectionSchedules(project, true, sectionId)
                          }
                          canNest={(project) =>
                            serverConfigs.get(project.environmentId)?.environment.capabilities
                              .projectSectionRules === true
                          }
                          onOpenSection={(project, section) => {
                            if (routeThreadRef) {
                              useRightPanelStore
                                .getState()
                                .openSection(routeThreadRef, project, section.id, section.name);
                              if (isMobile) setOpenMobile(false);
                            } else
                              setSectionPanel({
                                project,
                                sectionId: section.id,
                                name: section.name,
                              });
                          }}
                          renderThread={(thread, parent, waiting) =>
                            renderThreadRow(
                              thread,
                              sectionByThreadKey.get(threadShellKey(thread)) ?? "active",
                              parent,
                              false,
                              waiting,
                            )
                          }
                        />,
                      );
                      if (
                        olderSettledShelf.unloadedCount(searchableThreads) > 0 ||
                        olderSettledShelf.failed
                      ) {
                        items.push(
                          <li key="section-older-chats" className="px-2 py-1">
                            <Button
                              variant="ghost"
                              size="sm"
                              disabled={olderSettledShelf.loading}
                              onClick={() => {
                                olderSettledShelf.retry();
                                showMoreSettled();
                              }}
                            >
                              {olderSettledShelf.loading
                                ? gt`Loading older chats…`
                                : olderSettledShelf.failed
                                  ? gt`Retry older chats`
                                  : gt`Show older chats`}
                            </Button>
                          </li>,
                        );
                      }
                      return items;
                    }
                    if (spokenAvailable) {
                      items.push(
                        <SidebarWaitingGroup
                          key="spoken"
                          entries={[]}
                          onReveal={openSpoken}
                          onOpenSpoken={openSpoken}
                        />,
                      );
                    }
                    for (const item of sidebarListItems) {
                      if (item.kind === "group") {
                        const outline = groupOutlines.get(item.key);
                        if (!outline) continue;
                        const pinTargets = groupPinTargets(outline);
                        items.push(
                          <SidebarThreadGroup
                            key={outline.id}
                            outline={outline}
                            tint={groupTintEnabled ? groupIconColor(outline.group.icon) : undefined}
                            canEdit={canOperateThreads(outline.members)}
                            canSettle={canOperateThreads(outline.members, true)}
                            canPin={
                              pinTargets.length > 0 &&
                              pinTargets.every((member) =>
                                serverConfigs.has(member.environmentId),
                              ) &&
                              canOperateThreads(pinTargets)
                            }
                            onPin={pinThreadGroup}
                            contextDrag={isContextDrag}
                            draggable={
                              (item.section === "pinned" || item.section === "active") &&
                              optimisticDrop === null
                            }
                            timestampFormat={timestampFormat}
                            onSnooze={(choice) => void snoozeThreads(outline.members, choice)}
                            onWake={() => {
                              if (!checkThreadOperations(outline.members, true, messages)) return;
                              for (const member of outline.members)
                                attemptUnsnooze(scopeThreadRef(member.environmentId, member.id));
                            }}
                            onToggle={() => toggleGroup(outline.section, outline.group.id)}
                            onSettle={() => {
                              if (!checkThreadOperations(outline.members, true, messages)) return;
                              if (outline.section === "settled") {
                                for (const member of outline.members)
                                  attemptUnsettle(scopeThreadRef(member.environmentId, member.id));
                              } else {
                                settleThreads(outline.members.map(threadShellKey));
                              }
                            }}
                            newThreadDestinations={() =>
                              threadGroupDestinations({
                                members: threads.filter(
                                  (t) => t.group?.id === outline.group.id && t.archivedAt === null,
                                ),
                                projectLabel: (projectRef) => {
                                  const key =
                                    `${projectRef.environmentId}:${projectRef.projectId}` as const;
                                  const project = projectByKey.get(key);
                                  return project &&
                                    project.archivedAt == null &&
                                    connectedEnvironmentIds.includes(projectRef.environmentId) &&
                                    readEnvironmentThreadGroupsEnabled(projectRef.environmentId) &&
                                    readEnvironmentScope(
                                      projectRef.environmentId,
                                      AuthOrchestrationOperateScope,
                                    )
                                    ? (projectDisplayNameByKey.get(key) ?? project.title)
                                    : null;
                                },
                                environmentLabel: (environmentId) =>
                                  environmentLabelById.get(environmentId) ?? null,
                              })
                            }
                            onNewThread={(projectRef) => {
                              if (isMobile) setOpenMobile(false);
                              void handleNewThread(projectRef, { group: outline.group });
                            }}
                            onEdit={(kind) => {
                              const members = threads.filter(
                                (t) => t.group?.id === outline.group.id && t.archivedAt === null,
                              );
                              if (checkThreadOperations(members, undefined, messages))
                                openThreadGroupDialog({
                                  kind,
                                  group: outline.group,
                                  threads: members,
                                });
                            }}
                          />,
                        );
                        continue;
                      }
                      if (item.kind === "thread") {
                        // Folders draw active rows in their own place below.
                        if (projectFolders !== null && item.section === "active") continue;
                        if (!item.hidden)
                          items.push(renderThreadRow(threadByKey.get(item.key)!, item.section));
                        continue;
                      }
                      if (projectFolders !== null && item.marker === "active-placeholder") {
                        for (const folder of projectFolders) {
                          const folderRow = sidebarFolderRowId(folder.group.projectKey);
                          const showMore = !folder.collapsed && folder.hiddenThreads.length > 0;
                          items.push(
                            <SidebarProjectFolderHeader
                              key={`project-folder:${folder.group.projectKey}`}
                              group={folder.group}
                              collapsed={folder.collapsed}
                              hiddenThreads={folder.hiddenThreads}
                              onDragProject={manualProjectOrder ? setDraggedProjectKey : undefined}
                              draggedProject={draggedProject}
                              onDropProject={dropProject}
                              onToggle={toggleProjectFolder}
                              onNewThread={startThreadInProjectFolder}
                              onContextMenu={handleProjectFolderContextMenu}
                            />,
                          );
                          for (const thread of folder.threads) {
                            items.push(renderThreadRow(thread, "active", folderRow));
                          }
                          if (showMore || folder.canShowLess) {
                            items.push(
                              <li
                                key={`project-folder-more:${folder.group.projectKey}`}
                                className="list-none"
                              >
                                <button
                                  type="button"
                                  data-sidebar-row={`${folderRow}:more`}
                                  data-sidebar-parent={folderRow}
                                  onClick={() =>
                                    toggleProjectFolderShowAll(folder.group.projectKey)
                                  }
                                  className={REVEAL_ROW_CLASS_NAME}
                                >
                                  <ChevronDownIcon
                                    aria-hidden
                                    className={cn("size-4 shrink-0", !showMore && "rotate-180")}
                                  />
                                  {showMore
                                    ? gt`${plural(
                                        { count: folder.hiddenThreads.length },
                                        {
                                          one: part`Show ${{ count: folder.hiddenThreads.length }} more`,
                                          other: part`Show ${{ count: folder.hiddenThreads.length }} more`,
                                        },
                                      )}`
                                    : gt`Show less`}
                                </button>
                              </li>,
                            );
                          }
                        }
                        continue;
                      }
                      switch (item.marker) {
                        case "pinned-header":
                          items.push(
                            <SidebarDragBoundary
                              key="pinned-header"
                              marker="pinned-header"
                              label={gt({ context: "sidebar section" })`Pinned`}
                              visible={from !== null}
                              isDropTarget={dragTargetSection === "pinned"}
                            />,
                          );
                          break;
                        case "pinned-divider":
                          items.push(
                            <SidebarDragBoundary
                              key="pinned-divider"
                              marker="pinned-divider"
                              label={gt({ context: "sidebar section" })`Active`}
                              visible={from !== null}
                              isDropTarget={dragTargetSection === "active"}
                            />,
                          );
                          break;
                        case "active-placeholder":
                          items.push(
                            <SidebarSectionPlaceholder
                              key="active-placeholder"
                              marker="active-placeholder"
                              label={gt({ context: "sidebar section" })`Active`}
                              showHint={
                                from !== null &&
                                (activeThreads.length === 0 ||
                                  (from === "active" &&
                                    activeThreads.length === 1 &&
                                    dragTargetSection !== null &&
                                    dragTargetSection !== "active"))
                              }
                              isDropTarget={dragTargetSection === "active"}
                            />,
                          );
                          break;
                        case "working-header":
                          items.push(
                            <SidebarSectionHeader
                              key="working-shelf-header"
                              marker="working-header"
                              className="mt-auto"
                              label={gt({ context: "sidebar section" })`Working`}
                              count={workingThreads.length}
                              toggle={{
                                expanded: workingShelfExpanded,
                                onToggle: toggleWorkingShelf,
                              }}
                            />,
                          );
                          break;
                        case "snoozed-header":
                          items.push(
                            <SidebarSectionHeader
                              key="snoozed-shelf-header"
                              marker="snoozed-header"
                              className={cn(workingThreads.length === 0 && "mt-auto")}
                              label={gt({ context: "sidebar section" })`Snoozed`}
                              count={snoozedThreads.length}
                              toggle={{
                                expanded: snoozedShelfExpanded,
                                onToggle: toggleSnoozedShelf,
                              }}
                            />,
                          );
                          break;
                        case "settled-header":
                          items.push(
                            <SidebarSectionHeader
                              key="settled-shelf-header"
                              marker="settled-header"
                              className={cn(
                                workingThreads.length + snoozedThreads.length === 0 && "mt-auto",
                              )}
                              label={gt({ context: "sidebar section" })`Settled`}
                              count={settledCount}
                              dragging={from !== null}
                              isDropTarget={dragTargetSection === "settled"}
                              toggle={{
                                expanded: settledShelfExpanded,
                                onToggle: toggleSettledShelf,
                              }}
                            />,
                          );
                          break;
                        case "settled-placeholder":
                          items.push(
                            <SidebarSectionPlaceholder
                              key="settled-placeholder"
                              marker="settled-placeholder"
                              label={gt({ context: "sidebar section" })`Settled`}
                              showHint={
                                from !== null &&
                                (renderedSettledThreads.length === 0 ||
                                  (from === "settled" &&
                                    renderedSettledThreads.length === 1 &&
                                    dragTargetSection !== null &&
                                    dragTargetSection !== "settled"))
                              }
                              isDropTarget={dragTargetSection === "settled"}
                            />,
                          );
                          break;
                      }
                    }
                    return items;
                  })()}
                  {!recentVisible && settledShelfExpanded && hiddenSettledCount > 0 ? (
                    <li className="list-none">
                      <button
                        type="button"
                        data-sidebar-row="settled:more"
                        data-sidebar-parent="shelf:settled"
                        aria-disabled={olderSettledShelf.loading}
                        onClick={() => {
                          if (olderSettledShelf.loading) return;
                          olderSettledShelf.retry();
                          // A failed page was already counted when it was first asked for.
                          if (!olderSettledFailed) showMoreSettled();
                        }}
                        className={REVEAL_ROW_CLASS_NAME}
                      >
                        {/* Plus means "add", so revealing more uses a chevron. */}
                        <ChevronDownIcon aria-hidden className="size-4 shrink-0" />
                        {olderSettledShelf.loading
                          ? gt`Loading`
                          : olderSettledFailed
                            ? gt`Could not load older threads. Retry`
                            : gt`${plural(
                                {
                                  count: Math.min(
                                    hiddenSettledCount,
                                    THREAD_LIST_SETTLED_PAGE_COUNT,
                                  ),
                                },
                                {
                                  one: part`Show ${{ count: Math.min(hiddenSettledCount, THREAD_LIST_SETTLED_PAGE_COUNT) }} more`,
                                  other: part`Show ${{ count: Math.min(hiddenSettledCount, THREAD_LIST_SETTLED_PAGE_COUNT) }} more`,
                                },
                              )}`}
                      </button>
                    </li>
                  ) : null}
                </ul>
              </SidebarSortableContext>
            </DndContext>
          ) : null}
        </SidebarGroup>
      </SidebarContent>
      <SidebarChromeFooter isElectron={isElectron} />
      <Sheet
        open={sectionPanel !== null}
        onOpenChange={(open) => {
          if (!open) setSectionPanel(null);
        }}
      >
        <SheetPopup side="right">
          <SheetHeader>
            <SheetTitle>{gt`Section: ${{ name: sectionPanel?.name ?? "" }}`}</SheetTitle>
          </SheetHeader>
          {sectionPanel ? (
            <SectionPanel
              key={`${sectionPanel.project.environmentId}:${sectionPanel.project.projectId}:${sectionPanel.sectionId}`}
              projectRef={sectionPanel.project}
              sectionId={sectionPanel.sectionId}
            />
          ) : null}
        </SheetPopup>
      </Sheet>
    </SidebarFolderDrop>
  );
}
