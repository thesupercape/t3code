/* oxlint-disable t3code/no-untranslated-copy -- Orla's internal English client rail for Christine */
import {
  ORLA_THREAD_ID,
  OTIS_THREAD_ID,
  connectClientForSection,
  type ConnectClient,
  type EnvironmentId,
  type ProjectId,
  type ProjectSection,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { isSectionHelperThread } from "../sidebar/projectSections.logic";

export interface OrlaRailProjectInput {
  readonly environmentId: EnvironmentId;
  readonly id: ProjectId;
  readonly title: string;
  readonly isScratch?: boolean;
  readonly sections?: readonly ProjectSection[] | undefined;
}

export interface OrlaRailThreadInput {
  readonly environmentId: EnvironmentId;
  readonly id: ThreadId;
  readonly projectId: ProjectId;
  readonly sectionId?: string | null;
  readonly title: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly archivedAt: string | null;
  readonly deletedAt?: string | null;
  readonly settledOverride: "settled" | "active" | null;
  readonly latestUserMessageAt: string | null;
  readonly hasPendingApprovals: boolean;
  readonly hasPendingUserInput: boolean;
  readonly pendingSubagentRequest?: unknown;
  readonly pendingGuestMessageCount?: number;
  readonly remoteWorking?: boolean | undefined;
  readonly blockedOnThreadWait?: boolean;
  readonly runtime?: {
    readonly status: string;
  } | null;
  readonly latestRun?: {
    readonly status?: string;
    readonly requestedAt?: string | null;
    readonly startedAt?: string | null;
    readonly completedAt?: string | null;
  } | null;
  readonly lineage?: {
    readonly parentThreadId: string | null;
    readonly relationshipToParent: string | null;
    readonly sideChat?: boolean | undefined;
  };
  readonly delegatedFrom?: unknown;
  readonly source?: {
    readonly createdBy?: string;
    readonly title?: string;
    readonly tags?: readonly string[] | undefined;
    readonly lineage?: {
      readonly parentThreadId: string | null;
      readonly relationshipToParent: string | null;
    };
  };
}

export type OrlaRailThreadStatusKind = "needs_you" | "running" | "error" | "open" | "settled";

export interface OrlaRailThreadStatus {
  readonly kind: OrlaRailThreadStatusKind;
  readonly label: string;
  readonly isOpen: boolean;
}

export interface OrlaRailThreadItem {
  readonly key: string;
  readonly ref: ScopedThreadRef;
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly title: string;
  readonly childSectionName: string | null;
  readonly status: OrlaRailThreadStatus;
  readonly lastActivityMs: number;
}

export interface OrlaClientRailLabel {
  readonly code: string;
  readonly subtitle: string | null;
  readonly displayTitle: string;
  readonly askTarget: string;
}

export interface OrlaClientRailItem {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly sectionId: string;
  readonly sectionName: string;
  readonly label: OrlaClientRailLabel;
  readonly connectClient: ConnectClient | null;
  readonly childSectionNames: readonly string[];
  readonly threads: readonly OrlaRailThreadItem[];
  readonly openCount: number;
  readonly runningCount: number;
  readonly needsYouCount: number;
  readonly settledCount: number;
  readonly connectReviewCount: number;
  readonly lastActivityMs: number;
  readonly searchText: string;
}

const SHORT_CODE_WITH_SUBTITLE = /^([A-Z][A-Z0-9&]{1,6})\s+([A-Z][A-Z0-9&]{1,7})(?:\s+(.+))?$/;
const STANDALONE_CODE_WITH_SUBTITLE = /^([A-Z][A-Z0-9&]{1,7})\s+[-–—]\s+(.+)$/;

const CENTRAL_DATE_TIME = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

const CENTRAL_TIME_ONLY = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  hour: "numeric",
  minute: "2-digit",
});

const CENTRAL_DAY = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Chicago",
  year: "numeric",
  month: "short",
  day: "numeric",
});

function normalizeLookupKey(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s+/g, " ");
}

export function parseOrlaClientLabel(
  section: Pick<ProjectSection, "name" | "scope">,
  connectClient: ConnectClient | null,
): OrlaClientRailLabel {
  const trimmed = section.name.trim();
  const savedClientName = section.scope?.clientName?.trim() || null;

  if (connectClient?.code) {
    const subtitle =
      connectClient.name?.trim() ||
      (savedClientName && savedClientName.toLowerCase() !== connectClient.code.toLowerCase()
        ? savedClientName
        : null);
    return {
      code: connectClient.code,
      subtitle,
      displayTitle: subtitle ? `${connectClient.code} · ${subtitle}` : connectClient.code,
      askTarget: subtitle ? `${connectClient.code} (${subtitle})` : connectClient.code,
    };
  }

  const firmMatch = SHORT_CODE_WITH_SUBTITLE.exec(trimmed);
  if (firmMatch && !connectClient?.multipleClients) {
    const code = `${firmMatch[1]} ${firmMatch[2]}`;
    const rest = firmMatch[3]?.trim() || null;
    const subtitle = rest || savedClientName;
    return {
      code,
      subtitle,
      displayTitle: subtitle ? `${code} · ${subtitle}` : code,
      askTarget: subtitle ? `${code} (${subtitle})` : code,
    };
  }

  const dashMatch = STANDALONE_CODE_WITH_SUBTITLE.exec(trimmed);
  if (dashMatch) {
    const code = dashMatch[1]!;
    const subtitle = dashMatch[2]!.trim();
    return {
      code,
      subtitle,
      displayTitle: `${code} · ${subtitle}`,
      askTarget: `${code} (${subtitle})`,
    };
  }

  const subtitle =
    savedClientName && savedClientName.toLowerCase() !== trimmed.toLowerCase()
      ? savedClientName
      : null;
  return {
    code: trimmed,
    subtitle,
    displayTitle: subtitle ? `${trimmed} · ${subtitle}` : trimmed,
    askTarget: subtitle ? `${trimmed} (${subtitle})` : trimmed,
  };
}

export function classifyOrlaRailThread(thread: OrlaRailThreadInput): OrlaRailThreadStatus {
  if (thread.hasPendingApprovals || thread.pendingSubagentRequest === "approval") {
    return { kind: "needs_you", label: "Pending approval", isOpen: true };
  }
  if (
    thread.hasPendingUserInput ||
    thread.pendingSubagentRequest != null ||
    (thread.pendingGuestMessageCount ?? 0) > 0
  ) {
    return { kind: "needs_you", label: "Needs you", isOpen: true };
  }
  const runtimeStatus = thread.runtime?.status;
  if (
    thread.remoteWorking ||
    (runtimeStatus === "running" && thread.blockedOnThreadWait !== true) ||
    runtimeStatus === "waiting" ||
    runtimeStatus === "starting" ||
    runtimeStatus === "preparing" ||
    runtimeStatus === "queued"
  ) {
    return { kind: "running", label: "Running", isOpen: true };
  }
  if (
    runtimeStatus === "error" ||
    runtimeStatus === "failed" ||
    thread.latestRun?.status === "failed"
  ) {
    return {
      kind: "error",
      label: "Needs check",
      isOpen: thread.settledOverride !== "settled",
    };
  }
  if (thread.settledOverride === "settled") {
    return { kind: "settled", label: "Settled", isOpen: false };
  }
  if (thread.latestRun?.status === "completed") {
    return { kind: "open", label: "Done", isOpen: true };
  }
  return { kind: "open", label: "Open", isOpen: true };
}

export function threadActivityMs(thread: OrlaRailThreadInput): number {
  const candidates = [
    thread.updatedAt,
    thread.latestUserMessageAt,
    thread.latestRun?.completedAt,
    thread.latestRun?.startedAt,
    thread.latestRun?.requestedAt,
    thread.createdAt,
  ];
  let newest = 0;
  for (const value of candidates) {
    if (!value) continue;
    const parsed = Date.parse(value);
    if (!Number.isNaN(parsed) && parsed > newest) {
      newest = parsed;
    }
  }
  return newest;
}

export function formatOrlaRailTimestamp(timestampMs: number, nowMs: number): string {
  if (!Number.isFinite(timestampMs) || timestampMs <= 0) return "";
  const deltaMs = nowMs - timestampMs;
  if (deltaMs >= -60_000 && deltaMs < 60_000) return "Just now";
  if (deltaMs >= 60_000 && deltaMs < 60 * 60_000) {
    return `${Math.floor(deltaMs / 60_000)}m ago`;
  }
  if (deltaMs >= 60 * 60_000 && deltaMs < 12 * 60 * 60_000) {
    return `${Math.floor(deltaMs / (60 * 60_000))}h ago`;
  }
  if (CENTRAL_DAY.format(timestampMs) === CENTRAL_DAY.format(nowMs)) {
    return `${CENTRAL_TIME_ONLY.format(timestampMs)} CT`;
  }
  return `${CENTRAL_DATE_TIME.format(timestampMs)} CT`;
}

export function matchConnectReviewCount(
  item: {
    readonly sectionName: string;
    readonly label: OrlaClientRailLabel;
    readonly connectClient: ConnectClient | null;
  },
  connectReviewCounts: Readonly<Record<string, number>> | undefined,
): number {
  if (!connectReviewCounts) return 0;
  const normalizedCounts = new Map<string, number>();
  for (const [key, value] of Object.entries(connectReviewCounts)) {
    if (!Number.isFinite(value) || value <= 0) continue;
    const normalized = normalizeLookupKey(key);
    normalizedCounts.set(
      normalized,
      Math.max(normalizedCounts.get(normalized) ?? 0, Math.floor(value)),
    );
  }
  if (normalizedCounts.size === 0) return 0;

  const candidates = new Set<string>();
  const addCandidate = (value: string | null | undefined) => {
    if (!value) return;
    const normalized = normalizeLookupKey(value);
    if (normalized) candidates.add(normalized);
  };
  addCandidate(item.connectClient?.code);
  addCandidate(item.connectClient?.clientName);
  addCandidate(item.connectClient?.name);
  addCandidate(item.label.code);
  addCandidate(item.label.subtitle);
  addCandidate(item.sectionName);
  // Also match stripped short code (e.g. "ITA" when section code is "HT ITA").
  const codeParts = item.label.code.trim().split(/\s+/);
  if (codeParts.length === 2 && codeParts[1]) {
    addCandidate(codeParts[1]);
  }

  for (const candidate of candidates) {
    const matched = normalizedCounts.get(candidate);
    if (matched !== undefined) return matched;
  }
  return 0;
}

const THREAD_STATUS_PRIORITY: Record<OrlaRailThreadStatusKind, number> = {
  needs_you: 0,
  running: 1,
  error: 2,
  open: 3,
  settled: 4,
};

function isExcludedRailSection(section: ProjectSection): boolean {
  return section.name.trim().toLowerCase() === "otis work";
}

function isVisibleSectionChat(thread: OrlaRailThreadInput) {
  return (
    thread.id !== ORLA_THREAD_ID &&
    thread.id !== OTIS_THREAD_ID &&
    thread.archivedAt === null &&
    thread.deletedAt == null &&
    !!thread.sectionId &&
    !isSectionHelperThread(thread) &&
    !thread.source?.tags?.includes("otis-infrastructure")
  );
}

export function resolveSectionChats(
  project: OrlaRailProjectInput,
  section: ProjectSection,
  threads: readonly OrlaRailThreadInput[],
) {
  const children = new Map<string, ProjectSection[]>();
  for (const child of project.sections ?? []) {
    if (!child.parentSectionId || isExcludedRailSection(child)) continue;
    const siblings = children.get(child.parentSectionId);
    if (siblings) siblings.push(child);
    else children.set(child.parentSectionId, [child]);
  }
  const included = new Map([[section.id, section]]);
  // A folder link also covers clients that have their own rows in the rail.
  for (const parent of included.values()) {
    for (const child of children.get(parent.id) ?? []) {
      included.set(child.id, child);
    }
  }
  const chats = threads.flatMap((thread) => {
    if (thread.environmentId !== project.environmentId || thread.projectId !== project.id)
      return [];
    const owner = thread.sectionId && included.get(thread.sectionId);
    if (!owner || isExcludedRailSection(owner) || !isVisibleSectionChat(thread)) return [];
    return [
      {
        section: owner,
        ref: scopeThreadRef(thread.environmentId, thread.id),
        title: thread.title,
        status: classifyOrlaRailThread(thread),
        lastActivityMs: threadActivityMs(thread),
      },
    ];
  });
  chats.sort(
    (a, b) => b.lastActivityMs - a.lastActivityMs || a.ref.threadId.localeCompare(b.ref.threadId),
  );
  return { chats, newest: chats.find((chat) => chat.status.isOpen) ?? chats[0] };
}

function shouldOwnRailEntry(section: ProjectSection, sections: readonly ProjectSection[]): boolean {
  if (!section.parentSectionId) return true;
  const parent = sections.find((entry) => entry.id === section.parentSectionId);
  if (!parent) return true;
  const selfClient = connectClientForSection(sections, section.id);
  const parentClient = connectClientForSection(sections, parent.id);
  // Distinct client nested inside a folder (e.g. "Hartlaub" -> "HT ITA IT Ally") gets its own row.
  if (selfClient && (!parentClient || parentClient.key !== selfClient.key)) {
    return true;
  }
  return false;
}

export function buildOrlaClientRailItems(input: {
  readonly projects: readonly OrlaRailProjectInput[];
  readonly threads: readonly OrlaRailThreadInput[];
  readonly environmentId?: EnvironmentId | null;
  readonly connectReviewCounts?: Readonly<Record<string, number>> | undefined;
}): readonly OrlaClientRailItem[] {
  const { projects, threads, environmentId, connectReviewCounts } = input;

  const envProjects =
    environmentId != null
      ? projects.filter(
          (project) =>
            project.environmentId === environmentId &&
            !project.isScratch &&
            (project.sections?.length ?? 0) > 0,
        )
      : [];
  const candidateProjects =
    envProjects.length > 0
      ? envProjects
      : projects.filter((project) => !project.isScratch && (project.sections?.length ?? 0) > 0);

  interface SectionAccumulator {
    readonly key: string;
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
    readonly section: ProjectSection;
    readonly connectClient: ConnectClient | null;
    readonly label: OrlaClientRailLabel;
    readonly childSectionNames: string[];
    readonly threads: OrlaRailThreadItem[];
  }

  const ownerByProjectSection = new Map<
    string,
    { readonly ownerKey: string; readonly childSectionName: string | null }
  >();
  const accumulators = new Map<string, SectionAccumulator>();

  for (const project of candidateProjects) {
    const sections = project.sections ?? [];
    if (sections.length === 0) continue;

    // First pass: register every section that owns a rail entry.
    for (const section of sections) {
      if (isExcludedRailSection(section)) continue;
      if (!shouldOwnRailEntry(section, sections)) continue;
      const key = `${project.environmentId}:${project.id}:${section.id}`;
      const connectClient = connectClientForSection(sections, section.id);
      accumulators.set(key, {
        key,
        environmentId: project.environmentId,
        projectId: project.id,
        section,
        connectClient,
        label: parseOrlaClientLabel(section, connectClient),
        childSectionNames: [],
        threads: [],
      });
      ownerByProjectSection.set(key, { ownerKey: key, childSectionName: null });
    }

    // Second pass: map nested child sections up to their owning ancestor rail entry.
    for (const section of sections) {
      if (isExcludedRailSection(section)) continue;
      const sectionKey = `${project.environmentId}:${project.id}:${section.id}`;
      if (ownerByProjectSection.has(sectionKey)) continue;

      const visited = new Set<string>([section.id]);
      let parentId = section.parentSectionId;
      let resolvedOwnerKey: string | null = null;
      while (parentId && !visited.has(parentId)) {
        visited.add(parentId);
        const parentKey = `${project.environmentId}:${project.id}:${parentId}`;
        if (accumulators.has(parentKey)) {
          resolvedOwnerKey = parentKey;
          break;
        }
        parentId = sections.find((entry) => entry.id === parentId)?.parentSectionId;
      }

      if (resolvedOwnerKey) {
        const owner = accumulators.get(resolvedOwnerKey)!;
        owner.childSectionNames.push(section.name.trim());
        ownerByProjectSection.set(sectionKey, {
          ownerKey: resolvedOwnerKey,
          childSectionName: section.name.trim(),
        });
      }
    }
  }

  // Attach visible, non-archived, non-helper threads to their owning rail entries.
  for (const thread of threads) {
    if (!isVisibleSectionChat(thread)) continue;

    const sectionKey = `${thread.environmentId}:${thread.projectId}:${thread.sectionId}`;
    const target = ownerByProjectSection.get(sectionKey);
    if (!target) continue;
    const owner = accumulators.get(target.ownerKey);
    if (!owner) continue;

    owner.threads.push({
      key: `${thread.environmentId}:${thread.id}`,
      ref: scopeThreadRef(thread.environmentId, thread.id),
      environmentId: thread.environmentId,
      threadId: thread.id,
      title: thread.title,
      childSectionName: target.childSectionName,
      status: classifyOrlaRailThread(thread),
      lastActivityMs: threadActivityMs(thread),
    });
  }

  const items: OrlaClientRailItem[] = [];
  for (const acc of accumulators.values()) {
    // Skip empty organizational folders that have child clients promoted to their own rows
    // and carry zero direct threads of their own.
    const isFolderOnly =
      acc.threads.length === 0 &&
      acc.connectClient === null &&
      acc.childSectionNames.length === 0 &&
      candidateProjects.some(
        (project) =>
          project.environmentId === acc.environmentId &&
          project.id === acc.projectId &&
          (project.sections ?? []).some(
            (child) =>
              child.parentSectionId === acc.section.id &&
              accumulators.has(`${project.environmentId}:${project.id}:${child.id}`),
          ),
      );
    if (isFolderOnly) continue;

    const sortedThreads = [...acc.threads].sort(
      (a, b) =>
        THREAD_STATUS_PRIORITY[a.status.kind] - THREAD_STATUS_PRIORITY[b.status.kind] ||
        b.lastActivityMs - a.lastActivityMs ||
        a.title.localeCompare(b.title, undefined, { sensitivity: "base" }),
    );

    let openCount = 0;
    let runningCount = 0;
    let needsYouCount = 0;
    let settledCount = 0;
    let lastActivityMs = 0;

    for (const thread of sortedThreads) {
      if (thread.lastActivityMs > lastActivityMs) lastActivityMs = thread.lastActivityMs;
      if (thread.status.kind === "needs_you") {
        needsYouCount += 1;
        openCount += 1;
      } else if (thread.status.kind === "running") {
        runningCount += 1;
        openCount += 1;
      } else if (thread.status.kind === "settled") {
        settledCount += 1;
      } else if (thread.status.isOpen) {
        openCount += 1;
      } else {
        settledCount += 1;
      }
    }

    const connectReviewCount = matchConnectReviewCount(
      {
        sectionName: acc.section.name,
        label: acc.label,
        connectClient: acc.connectClient,
      },
      connectReviewCounts,
    );

    const searchParts = [
      acc.section.name,
      acc.label.code,
      acc.label.subtitle ?? "",
      acc.connectClient?.clientName ?? "",
      ...acc.childSectionNames,
      ...sortedThreads.map((t) => t.title),
    ];

    items.push({
      key: acc.key,
      environmentId: acc.environmentId,
      projectId: acc.projectId,
      sectionId: acc.section.id,
      sectionName: acc.section.name.trim(),
      label: acc.label,
      connectClient: acc.connectClient,
      childSectionNames: acc.childSectionNames,
      threads: sortedThreads,
      openCount,
      runningCount,
      needsYouCount,
      settledCount,
      connectReviewCount,
      lastActivityMs,
      searchText: searchParts.join(" ").toLowerCase(),
    });
  }

  // Triage order: needs you -> running -> open/Connect reviews -> settled -> alphabetical quiet.
  return items.sort((a, b) => {
    const tier = (entry: OrlaClientRailItem): number => {
      if (entry.needsYouCount > 0) return 0;
      if (entry.runningCount > 0) return 1;
      if (entry.openCount > 0 || entry.connectReviewCount > 0) return 2;
      if (entry.settledCount > 0) return 3;
      return 4;
    };
    const tierDiff = tier(a) - tier(b);
    if (tierDiff !== 0) return tierDiff;

    if (tier(a) <= 2) {
      const activeTotalDiff =
        b.openCount + b.connectReviewCount - (a.openCount + a.connectReviewCount);
      if (activeTotalDiff !== 0) return activeTotalDiff;
      const activityDiff = b.lastActivityMs - a.lastActivityMs;
      if (activityDiff !== 0) return activityDiff;
    } else if (tier(a) === 3) {
      const activityDiff = b.lastActivityMs - a.lastActivityMs;
      if (activityDiff !== 0) return activityDiff;
    }

    return a.label.code.localeCompare(b.label.code, undefined, {
      sensitivity: "base",
      numeric: true,
    });
  });
}

export function filterOrlaClientRailItems(
  items: readonly OrlaClientRailItem[],
  query: string,
): readonly OrlaClientRailItem[] {
  const tokens = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token.length > 0);
  if (tokens.length === 0) return items;
  return items.filter((item) => tokens.every((token) => item.searchText.includes(token)));
}

export function buildAskOrlaPrompt(item: Pick<OrlaClientRailItem, "label">): string {
  return `What's the latest on ${item.label.askTarget}?`;
}

export function shouldInsertAskOrlaPrompt(currentDraft: string, starter: string): boolean {
  const normalizedDraft = currentDraft.trim().toLowerCase();
  const normalizedStarter = starter.trim().toLowerCase();
  if (!normalizedStarter) return false;
  return !normalizedDraft.includes(normalizedStarter);
}
