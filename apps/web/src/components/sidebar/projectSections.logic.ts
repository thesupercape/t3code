/* oxlint-disable t3code/no-untranslated-copy -- pre-existing English context-menu labels preserved for existing callers and tests */
import { ORLA_THREAD_ID } from "@t3tools/contracts";
import type {
  ContextMenuItem,
  EnvironmentId,
  ProjectId,
  ScopedProjectRef,
  ProjectSection,
  ProjectSectionSortOrder,
} from "@t3tools/contracts";
import type { ThreadActionMenuId } from "../threadActionMenu.logic";

export type { ProjectSection } from "@t3tools/contracts";

type SectionActivity = {
  readonly sectionId?: string | null;
  readonly latestUserMessageAt?: string | null;
  readonly latestRun?: {
    readonly requestedAt?: string | null;
    readonly startedAt?: string | null;
    readonly completedAt?: string | null;
  } | null;
};

export function sortProjectSections(
  sections: readonly ProjectSection[],
  _threads: readonly SectionActivity[],
  mode: ProjectSectionSortOrder = "manual",
  _now = Date.now(),
): readonly ProjectSection[] {
  // Never re-sort sections on agent activity; keep the user's saved order unless Alphabetical is chosen.
  if (mode === "alphabetical") {
    const sorted = [...sections].sort(
      (a, b) =>
        a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true }) ||
        a.id.localeCompare(b.id),
    );
    return orderedProjectSections(sorted);
  }
  const indexById = new Map(sections.map((section, index) => [section.id, index]));
  const sorted = [...sections].sort((a, b) => {
    if (a.sidebarOrder !== undefined || b.sidebarOrder !== undefined) {
      const pinned = (a.sidebarOrder ?? Infinity) - (b.sidebarOrder ?? Infinity);
      if (pinned) return pinned;
    }
    return (indexById.get(a.id) ?? 0) - (indexById.get(b.id) ?? 0);
  });
  return orderedProjectSections(sorted);
}

export function pinProjectSection(
  displayed: readonly ProjectSection[],
  activeId: string,
  overId: string | null,
): readonly ProjectSection[] {
  const active = displayed.find((s) => s.id === activeId);
  if (!active) return displayed;
  const siblings = displayed.filter((s) => s.parentSectionId === active.parentSectionId);
  const from = siblings.indexOf(active);
  const to = overId === null ? 0 : siblings.findIndex((s) => s.id === overId);
  if (to < 0 || from === to) return displayed;
  siblings.splice(from, 1);
  siblings.splice(to, 0, active);
  // Save the exact sibling positions so moving a section up or down always sticks.
  const order = siblings.map((s, i) => ({ ...s, sidebarOrder: i }));
  let index = 0;
  return displayed.map((s) => (s.parentSectionId === active.parentSectionId ? order[index++]! : s));
}

export function withSidebarDisplayTitle<T extends { readonly title: string }>(
  thread: T,
  displayTitle: string | undefined,
): T {
  return displayTitle === undefined || displayTitle === thread.title
    ? thread
    : { ...thread, title: displayTitle };
}

const INTERNAL_AGENT_TITLE_RE = /(?:\(Neon\)|\(Otis\)|\(from Otis\))\s*$/i;

export function isOtisWorkThread(
  thread: {
    readonly id?: string | undefined;
    readonly title?: string | undefined;
    readonly createdBy?: string | undefined;
    readonly creationSource?: string | undefined;
    readonly environmentId: string;
    readonly projectId: string;
    readonly sectionId?: string | null;
    readonly source?: {
      readonly tags?: readonly string[] | undefined;
      readonly title?: string | undefined;
      readonly createdBy?: string | undefined;
      readonly creationSource?: string | undefined;
    };
  },
  projects: readonly {
    readonly environmentId: string;
    readonly id: string;
    readonly sections?: readonly ProjectSection[] | undefined;
  }[],
) {
  if (thread.source?.tags?.includes("otis-infrastructure") === true) return true;
  if (thread.id?.startsWith("connect-job:")) return true;
  if (
    projects.some(
      (project) =>
        project.environmentId === thread.environmentId &&
        project.id === thread.projectId &&
        project.sections?.some(
          (section) => section.id === thread.sectionId && section.name === "Otis work",
        ),
    )
  ) {
    return true;
  }
  // Keep server/agent-created Neon/Otis jobs out of client sections and Unsorted,
  // without ever misclassifying a chat created by the user in the UI.
  const createdBy = thread.createdBy ?? thread.source?.createdBy;
  const creationSource = thread.creationSource ?? thread.source?.creationSource;
  const serverOrAgentCreated =
    createdBy === "agent" ||
    createdBy === "system" ||
    creationSource === "server" ||
    creationSource === "mcp";
  if (serverOrAgentCreated) {
    const title = thread.source?.title ?? thread.title ?? "";
    if (INTERNAL_AGENT_TITLE_RE.test(title)) return true;
  }
  return false;
}

type SectionLineage = {
  readonly parentThreadId: string | null;
  readonly relationshipToParent: string | null;
  readonly sideChat?: boolean | undefined;
  readonly workflowStep?: boolean | undefined;
};

type SectionThread = {
  readonly id?: string;
  readonly title?: string;
  readonly createdBy?: string;
  readonly lineage?: SectionLineage;
  readonly delegatedFrom?: unknown;
  readonly source?: {
    readonly createdBy?: string;
    readonly title?: string;
    readonly lineage?: SectionLineage;
    readonly delegatedFrom?: unknown;
  };
};

export function sectionThreadKind(thread: SectionThread) {
  const lineage = thread.lineage ?? thread.source?.lineage;
  const agentCreated = (thread.createdBy ?? thread.source?.createdBy) === "agent";
  if (
    lineage?.relationshipToParent === "subagent" ||
    lineage?.sideChat ||
    lineage?.workflowStep ||
    thread.delegatedFrom != null ||
    thread.source?.delegatedFrom != null ||
    thread.id?.startsWith("thread:delegated-task:") ||
    (agentCreated &&
      /^(?:\/root(?:\/|$)|Otis repair\b)/i.test(thread.source?.title ?? thread.title ?? ""))
  )
    return "helper";

  // Orla records launch provenance in the parent link. Each launch owns its sidebar row.
  if (agentCreated && lineage?.parentThreadId && lineage.relationshipToParent === "child") {
    return lineage.parentThreadId === ORLA_THREAD_ID ? "orla-launch" : "helper";
  }
  return "regular";
}

export function isSectionHelperThread(thread: SectionThread) {
  return sectionThreadKind(thread) === "helper";
}

function orderedProjectSections(sections: readonly ProjectSection[]) {
  const roots = sections.filter((section) => !section.parentSectionId);
  const ordered = roots.flatMap((section) => [
    section,
    ...sections.filter((child) => child.parentSectionId === section.id),
  ]);
  return [
    ...ordered,
    ...sections.filter((section) => !ordered.some((entry) => entry.id === section.id)),
  ];
}

export function sortSectionThreads<T extends { readonly id?: string; readonly createdAt?: string }>(
  section: ProjectSection,
  threads: readonly T[],
): T[] {
  const order =
    section.threadOrder ?? section.nativeSource?.threads.map((source) => source.threadId) ?? [];
  const positions = new Map<string, number>(order.map((id, index) => [id, index]));
  return threads.toSorted((a, b) => {
    const aPosition = positions.get(a.id ?? "");
    const bPosition = positions.get(b.id ?? "");
    if (aPosition !== undefined && bPosition !== undefined) {
      return aPosition - bPosition;
    }
    if (aPosition !== undefined || bPosition !== undefined) {
      // New chats appear at the top of their section ahead of previously ordered rows.
      return aPosition === undefined ? -1 : 1;
    }
    // Order by creation time (newest at top) so agent updates never reshuffle a section.
    return (
      (b.createdAt ?? "").localeCompare(a.createdAt ?? "") || (a.id ?? "").localeCompare(b.id ?? "")
    );
  });
}

export function groupThreadsIntoSections<
  T extends SectionThread & {
    readonly sectionId?: string | null;
    readonly createdAt?: string;
  },
>(
  sections: readonly ProjectSection[],
  threads: readonly T[],
  unsortedCollapsed = false,
  _nativeSourceOnly = false,
) {
  const bySection = new Map(sections.map((section) => [section.id, [] as T[]]));
  const unsorted: T[] = [];
  for (const thread of threads) {
    if (isSectionHelperThread(thread)) continue;
    (bySection.get(thread.sectionId ?? "") ?? unsorted).push(thread);
  }
  return [
    { id: null, name: "Unsorted", collapsed: unsortedCollapsed, threads: unsorted },
    ...orderedProjectSections(sections).map((section) => ({
      ...section,
      threads: sortSectionThreads(section, bySection.get(section.id)!),
    })),
  ] as const;
}

export function reorderProjectSection(
  sections: readonly ProjectSection[],
  id: string,
  direction: -1 | 1,
): readonly ProjectSection[] {
  const section = sections.find((entry) => entry.id === id);
  if (!section) return sections;
  const siblings = sections.filter((entry) => entry.parentSectionId === section.parentSectionId);
  const siblingIndex = siblings.findIndex((entry) => entry.id === id);
  const neighbor = siblings[siblingIndex + direction];
  if (!neighbor) return sections;
  const index = sections.indexOf(section);
  const nextIndex = sections.indexOf(neighbor);
  const next = [...sections];
  [next[index], next[nextIndex]] = [next[nextIndex]!, next[index]!];
  return next;
}

export function projectSectionDropId(project: ScopedProjectRef, sectionId: string | null) {
  return `project-section:${JSON.stringify([project.environmentId, project.projectId, sectionId])}`;
}

export function resolveProjectSectionDrop(
  id: string,
  source: { readonly environmentId: EnvironmentId; readonly projectId: ProjectId },
): { readonly sectionId: string | null } | null {
  if (!id.startsWith("project-section:")) return null;
  let value: unknown;
  try {
    value = JSON.parse(id.slice("project-section:".length));
  } catch {
    return null;
  }
  if (
    !Array.isArray(value) ||
    value.length !== 3 ||
    value[0] !== source.environmentId ||
    value[1] !== source.projectId ||
    (value[2] !== null && typeof value[2] !== "string")
  )
    return null;
  return { sectionId: value[2] };
}

export function buildMoveToSectionMenuItem(
  sections: readonly ProjectSection[],
  sectionId: string | null,
): ContextMenuItem<ThreadActionMenuId> {
  const selected = sections.some((section) => section.id === sectionId) ? sectionId : null;
  return {
    id: "move-to-section",
    label: "Move to section",
    icon: "folder",
    children: [
      ...orderedProjectSections(sections).map((section) => ({
        id: `move-to-section:${section.id}` as const,
        label: section.parentSectionId
          ? `${sections.find((entry) => entry.id === section.parentSectionId)?.name ?? "Section"} › ${section.name}`
          : section.name,
        checked: section.id === selected,
      })),
      { id: "move-to-unsorted", label: "Unsorted", checked: selected === null },
    ],
  };
}
