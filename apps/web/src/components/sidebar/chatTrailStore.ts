import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  EnvironmentId,
  ThreadId,
  type ScopedThreadRef,
  type SidebarChangeActor,
} from "@t3tools/contracts";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { effectiveSnoozed } from "@t3tools/client-runtime/state/thread-settled";
import { type M, mSource, msg } from "gt-react";
import { create } from "zustand";
import { isOtisWorkThread, isSectionHelperThread } from "./projectSections.logic";

const CHAT_TRAIL_STORAGE_KEY = "t3code:sidebar:chat-trail:v1";
const MAX_RECENT_OPENED = 40;
const MAX_CHANGE_ENTRIES = 150;
const USER_ACTION_INTENT_TTL_MS = 15_000;

export type ChatTrailChangeKind =
  | "moved_section"
  | "settled"
  | "unsettled"
  | "snoozed"
  | "unsnoozed"
  | "archived"
  | "unarchived"
  | "retitled";

export type ChatTrailActor =
  | { readonly kind: "user"; readonly label: "You" }
  | { readonly kind: "agent"; readonly label: string; readonly agentId?: string }
  | { readonly kind: "app"; readonly label: "T3" };

export interface RecentOpenedChat {
  readonly threadKey: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly title: string;
  readonly sectionId: string | null;
  readonly sectionName: string | null;
  readonly openedAt: string;
}

export interface ChatTrailEntry {
  readonly id: string;
  readonly at: string;
  readonly threadKey: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly title: string;
  readonly kind: ChatTrailChangeKind;
  readonly actor: ChatTrailActor;
  readonly fromSectionId?: string | null;
  readonly fromSectionName?: string | null;
  readonly toSectionId?: string | null;
  readonly toSectionName?: string | null;
  readonly fromTitle?: string;
  readonly toTitle?: string;
  readonly snoozedUntil?: string | null;
  readonly returnNote?: string | null;
}

export interface ObservedThreadSnapshot {
  readonly threadKey: string;
  readonly environmentId: string;
  readonly threadId: string;
  readonly title: string;
  readonly sectionId: string | null;
  readonly sectionName: string | null;
  readonly settled: boolean;
  readonly snoozed: boolean;
  readonly snoozedUntil: string | null;
  readonly archived: boolean;
  readonly sectionManualOverride: boolean;
  readonly regeneratingTitle: boolean;
}

interface PersistedChatTrail {
  readonly recentOpened: readonly RecentOpenedChat[];
  readonly changes: readonly ChatTrailEntry[];
}

interface ChatTrailState {
  readonly recentOpened: readonly RecentOpenedChat[];
  readonly changes: readonly ChatTrailEntry[];
  readonly pendingNotice: ChatTrailEntry | null;
  recordOpenedChat: (chat: RecentOpenedChat) => void;
  recordChanges: (
    entries: readonly ChatTrailEntry[],
    options?: { readonly notifyThreadKeys?: ReadonlySet<string>; readonly windowBlurred?: boolean },
  ) => void;
  dismissNotice: () => void;
  clearNoticeForThread: (threadKey: string) => void;
  resetForTests: () => void;
}

const pendingUserActions = new Map<string, number>();

function intentKey(threadKey: string, kind: ChatTrailChangeKind): string {
  return `${threadKey}:${kind}`;
}

/** Records that the user just triggered a sidebar change in the UI so the trail attributes it to You. */
export function markUserChatAction(
  threadKey: string,
  kind: ChatTrailChangeKind,
  nowMs = Date.now(),
): void {
  pendingUserActions.set(intentKey(threadKey, kind), nowMs + USER_ACTION_INTENT_TTL_MS);
}

function consumeUserChatAction(
  threadKey: string,
  kind: ChatTrailChangeKind,
  nowMs = Date.now(),
): boolean {
  const key = intentKey(threadKey, kind);
  const expiresAt = pendingUserActions.get(key);
  if (expiresAt === undefined) return false;
  pendingUserActions.delete(key);
  return expiresAt >= nowMs;
}

export function clearPendingUserChatActionsForTests(): void {
  pendingUserActions.clear();
}

function readPersistedTrail(): PersistedChatTrail {
  if (typeof window === "undefined") return { recentOpened: [], changes: [] };
  try {
    const raw = window.localStorage.getItem(CHAT_TRAIL_STORAGE_KEY);
    if (!raw) return { recentOpened: [], changes: [] };
    const parsed = JSON.parse(raw) as Partial<PersistedChatTrail> | null;
    const recentOpened = Array.isArray(parsed?.recentOpened)
      ? parsed.recentOpened.filter(
          (item): item is RecentOpenedChat =>
            item != null &&
            typeof item === "object" &&
            typeof item.threadKey === "string" &&
            typeof item.environmentId === "string" &&
            typeof item.threadId === "string" &&
            typeof item.title === "string" &&
            typeof item.openedAt === "string",
        )
      : [];
    const changes = Array.isArray(parsed?.changes)
      ? parsed.changes.filter(
          (item): item is ChatTrailEntry =>
            item != null &&
            typeof item === "object" &&
            typeof item.id === "string" &&
            typeof item.at === "string" &&
            typeof item.threadKey === "string" &&
            typeof item.threadId === "string" &&
            typeof item.kind === "string" &&
            item.actor != null &&
            typeof item.actor === "object",
        )
      : [];
    return {
      recentOpened: recentOpened.slice(0, MAX_RECENT_OPENED),
      changes: changes.slice(0, MAX_CHANGE_ENTRIES),
    };
  } catch {
    return { recentOpened: [], changes: [] };
  }
}

function writePersistedTrail(trail: PersistedChatTrail): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(CHAT_TRAIL_STORAGE_KEY, JSON.stringify(trail));
  } catch {
    // Ignore storage quota or privacy restrictions.
  }
}

function resolveSectionName(
  thread: Pick<EnvironmentThreadShell, "environmentId" | "projectId" | "sectionId">,
  projects: readonly EnvironmentProject[],
): string | null {
  if (thread.sectionId == null) return null;
  const project = projects.find(
    (candidate) =>
      candidate.environmentId === thread.environmentId && candidate.id === thread.projectId,
  );
  return project?.sections?.find((section) => section.id === thread.sectionId)?.name ?? null;
}

function snapshotObservedThread(
  thread: EnvironmentThreadShell,
  projects: readonly EnvironmentProject[],
  nowIso: string,
): ObservedThreadSnapshot {
  const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
  return {
    threadKey: key,
    environmentId: thread.environmentId,
    threadId: thread.id,
    title: thread.title,
    sectionId: thread.sectionId ?? null,
    sectionName: resolveSectionName(thread, projects),
    settled: thread.settledOverride === "settled",
    snoozed: effectiveSnoozed(thread, { now: nowIso }),
    snoozedUntil: thread.snoozedUntil ?? null,
    archived: thread.archivedAt !== null,
    sectionManualOverride: thread.sectionManualOverride === true,
    regeneratingTitle: thread.source?.titleRegeneration != null,
  };
}

function normalizeServerActor(actor: SidebarChangeActor | null | undefined): ChatTrailActor | null {
  if (!actor) return null;
  if (actor.kind === "user") {
    // oxlint-disable-next-line t3code/no-untranslated-copy -- structured trail actor token; localized in formatChatTrailActor
    return { kind: "user", label: "You" };
  }
  if (actor.kind === "app") {
    return { kind: "app", label: "T3" };
  }
  return { kind: "agent", label: actor.label };
}

function inferActor(input: {
  readonly threadKey: string;
  readonly kind: ChatTrailChangeKind;
  readonly next: ObservedThreadSnapshot;
  readonly previous: ObservedThreadSnapshot;
  readonly thread: EnvironmentThreadShell;
  readonly nowMs: number;
}): ChatTrailActor {
  // Check local user intent first so optimistic UI updates never reuse a previous server actor.
  if (consumeUserChatAction(input.threadKey, input.kind, input.nowMs)) {
    // oxlint-disable-next-line t3code/no-untranslated-copy -- structured trail actor token; localized in formatChatTrailActor
    return { kind: "user", label: "You" };
  }
  // Timer-driven snooze wakes happen locally on the clock with no new server mutation, so never
  // reuse the prior snoozer's lastSidebarChangeActor.
  if (input.kind === "unsnoozed" && input.previous.snoozedUntil != null) {
    const wakeAtMs = Date.parse(input.previous.snoozedUntil);
    if (Number.isFinite(wakeAtMs) && wakeAtMs <= input.nowMs) {
      return { kind: "app", label: "T3" };
    }
  }
  const serverActor = normalizeServerActor(input.thread.lastSidebarChangeActor);
  if (serverActor) {
    return serverActor;
  }
  if (input.kind === "moved_section" && !input.next.sectionManualOverride) {
    return { kind: "app", label: "T3" };
  }
  if (input.kind === "retitled") {
    if (input.previous.regeneratingTitle || input.next.regeneratingTitle) {
      return { kind: "app", label: "T3" };
    }
  }
  if (input.kind === "settled" && input.thread.settledOverride !== "settled") {
    return { kind: "app", label: "T3" };
  }
  if (input.kind === "unsettled" && input.thread.unsettledReason != null) {
    const reason = input.thread.unsettledReason;
    if (reason === "you sent a message") {
      // oxlint-disable-next-line t3code/no-untranslated-copy -- structured trail actor token; localized in formatChatTrailActor
      return { kind: "user", label: "You" };
    }
    const agentPost = reason.match(/^([A-Z][A-Za-z]+)\s+posted an update$/);
    if (agentPost?.[1]) {
      return { kind: "agent", label: agentPost[1] };
    }
    return { kind: "app", label: "T3" };
  }
  // oxlint-disable-next-line t3code/no-untranslated-copy -- structured trail actor token; localized in formatChatTrailActor
  return { kind: "agent", label: "An agent" };
}

/** Detects sidebar placement, status, and title changes between snapshots for non-internal user chats. */
export function detectSidebarChatChanges(input: {
  readonly previous: ReadonlyMap<string, ObservedThreadSnapshot>;
  readonly threads: readonly EnvironmentThreadShell[];
  readonly projects: readonly EnvironmentProject[];
  readonly lookupThread?: (ref: ScopedThreadRef) => EnvironmentThreadShell | null;
  readonly lookupArchivedRemoval?: (
    ref: ScopedThreadRef,
  ) => { readonly archived: true; readonly actor: SidebarChangeActor | null } | null;
  readonly nowIso?: string;
}): {
  readonly next: ReadonlyMap<string, ObservedThreadSnapshot>;
  readonly changes: readonly ChatTrailEntry[];
} {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const nowMs = Date.parse(nowIso) || Date.now();
  const next = new Map<string, ObservedThreadSnapshot>();
  const changes: ChatTrailEntry[] = [];

  for (const thread of input.threads) {
    if (thread.deletedAt !== null) continue;
    if (isSectionHelperThread(thread) || isOtisWorkThread(thread, input.projects)) continue;
    const snap = snapshotObservedThread(thread, input.projects, nowIso);
    next.set(snap.threadKey, snap);
    const prev = input.previous.get(snap.threadKey);
    if (!prev) continue;

    const push = (
      kind: ChatTrailChangeKind,
      extra: Partial<
        Omit<
          ChatTrailEntry,
          "id" | "at" | "threadKey" | "environmentId" | "threadId" | "title" | "kind" | "actor"
        >
      > = {},
    ) => {
      const actor = inferActor({
        threadKey: snap.threadKey,
        kind,
        next: snap,
        previous: prev,
        thread,
        nowMs,
      });
      changes.push({
        id: `${nowIso}:${snap.threadKey}:${kind}`,
        at: nowIso,
        threadKey: snap.threadKey,
        environmentId: snap.environmentId,
        threadId: snap.threadId,
        title: snap.title,
        kind,
        actor,
        ...extra,
      });
    };

    if (prev.sectionId !== snap.sectionId) {
      push("moved_section", {
        fromSectionId: prev.sectionId,
        fromSectionName: prev.sectionName ?? "Unsorted",
        toSectionId: snap.sectionId,
        toSectionName: snap.sectionName ?? "Unsorted",
      });
    }
    if (prev.settled !== snap.settled) {
      push(snap.settled ? "settled" : "unsettled", {
        fromSectionId: prev.sectionId,
        fromSectionName: prev.sectionName ?? "Unsorted",
        toSectionId: snap.sectionId,
        toSectionName: snap.sectionName ?? "Unsorted",
        ...(!snap.settled && thread.unsettledReason ? { returnNote: thread.unsettledReason } : {}),
      });
    }
    if (prev.snoozed !== snap.snoozed) {
      push(snap.snoozed ? "snoozed" : "unsnoozed", {
        fromSectionId: prev.sectionId,
        fromSectionName: prev.sectionName ?? "Unsorted",
        snoozedUntil: snap.snoozedUntil,
      });
    }
    if (prev.archived !== snap.archived) {
      push(snap.archived ? "archived" : "unarchived", {
        fromSectionId: prev.sectionId,
        fromSectionName: prev.sectionName ?? "Unsorted",
      });
    }
    if (prev.title !== snap.title && prev.title.trim().length > 0 && snap.title.trim().length > 0) {
      push("retitled", {
        fromTitle: prev.title,
        toTitle: snap.title,
      });
    }
  }

  // Also catch archive transitions when the active shell stream removes an archived thread
  // (`thread.removed` with reason: "archived") and preserve its archived snapshot so unarchive fires cleanly.
  for (const [key, prev] of input.previous) {
    if (next.has(key)) continue;
    const ref = scopeThreadRef(
      EnvironmentId.make(prev.environmentId),
      ThreadId.make(prev.threadId),
    );
    const archivedRemoval = input.lookupArchivedRemoval?.(ref) ?? null;
    if (archivedRemoval) {
      next.set(key, { ...prev, archived: true });
      if (!prev.archived) {
        const userMarked = consumeUserChatAction(key, "archived", nowMs);
        const actor: ChatTrailActor =
          normalizeServerActor(archivedRemoval.actor) ??
          (userMarked
            ? // oxlint-disable-next-line t3code/no-untranslated-copy -- structured trail actor token; localized in formatChatTrailActor
              { kind: "user", label: "You" }
            : // oxlint-disable-next-line t3code/no-untranslated-copy -- structured trail actor token; localized in formatChatTrailActor
              { kind: "agent", label: "An agent" });
        changes.push({
          id: `${nowIso}:${key}:archived`,
          at: nowIso,
          threadKey: key,
          environmentId: prev.environmentId,
          threadId: prev.threadId,
          title: prev.title,
          kind: "archived",
          actor,
          fromSectionId: prev.sectionId,
          fromSectionName: prev.sectionName ?? "Unsorted",
        });
      }
      continue;
    }
    if (prev.archived) {
      // Keep previously archived snapshots until the thread returns (unarchive) or is deleted.
      next.set(key, prev);
      continue;
    }
    const live = input.lookupThread?.(ref) ?? null;
    if (!live || live.deletedAt !== null) continue;
    if (isSectionHelperThread(live) || isOtisWorkThread(live, input.projects)) continue;
    const snap = snapshotObservedThread(live, input.projects, nowIso);
    next.set(snap.threadKey, snap);
    if (prev.archived !== snap.archived) {
      const kind: ChatTrailChangeKind = snap.archived ? "archived" : "unarchived";
      const actor = inferActor({
        threadKey: snap.threadKey,
        kind,
        next: snap,
        previous: prev,
        thread: live,
        nowMs,
      });
      changes.push({
        id: `${nowIso}:${snap.threadKey}:${kind}`,
        at: nowIso,
        threadKey: snap.threadKey,
        environmentId: snap.environmentId,
        threadId: snap.threadId,
        title: snap.title,
        kind,
        actor,
        fromSectionId: prev.sectionId,
        fromSectionName: prev.sectionName ?? "Unsorted",
      });
    }
  }

  return { next, changes };
}

export function formatChatMovedHeadline(entry: ChatTrailEntry, m: M = mSource): string {
  const shortTitle =
    entry.title.length > 48 ? `${entry.title.slice(0, 47).trimEnd()}…` : entry.title;
  switch (entry.kind) {
    case "settled":
      return m(msg`Your “${{ title: shortTitle }}” chat moved to Settled.`);
    case "unsettled": {
      const section = entry.toSectionName ?? m(msg`your list`);
      if (entry.returnNote) {
        return m(
          msg`Your “${{ title: shortTitle }}” chat came back to ${{ section }} (${{ reason: entry.returnNote }}).`,
        );
      }
      return m(msg`Your “${{ title: shortTitle }}” chat returned to ${{ section }}.`);
    }
    case "snoozed":
      return m(msg`Your “${{ title: shortTitle }}” chat moved to Snoozed.`);
    case "unsnoozed":
      return m(msg`Your “${{ title: shortTitle }}” chat woke back up.`);
    case "archived":
      return m(msg`Your “${{ title: shortTitle }}” chat moved to Archived.`);
    case "unarchived":
      return m(msg`Your “${{ title: shortTitle }}” chat returned from Archived.`);
    case "moved_section": {
      const from = entry.fromSectionName ?? m(msg`Unsorted`);
      const to = entry.toSectionName ?? m(msg`Unsorted`);
      return m(msg`Your “${{ title: shortTitle }}” chat moved from ${{ from }} to ${{ to }}.`);
    }
    case "retitled": {
      const from = entry.fromTitle ?? shortTitle;
      const to = entry.toTitle ?? shortTitle;
      const shortFrom = from.length > 36 ? `${from.slice(0, 35).trimEnd()}…` : from;
      const shortTo = to.length > 36 ? `${to.slice(0, 35).trimEnd()}…` : to;
      return m(msg`Your chat “${{ from: shortFrom }}” was renamed to “${{ to: shortTo }}”.`);
    }
  }
}

export function formatChatTrailActor(actor: ChatTrailActor, m: M = mSource): string {
  if (actor.kind === "user") return m(msg`By you`);
  if (actor.kind === "app") return m(msg`By T3`);
  return m(msg`By ${{ actor: actor.label }}`);
}

export function canRestoreChatTrailEntry(entry: ChatTrailEntry): boolean {
  return (
    entry.kind === "settled" ||
    entry.kind === "snoozed" ||
    entry.kind === "moved_section" ||
    entry.kind === "archived" ||
    entry.kind === "retitled"
  );
}

const initial = readPersistedTrail();

export const useChatTrailStore = create<ChatTrailState>((set) => ({
  recentOpened: initial.recentOpened,
  changes: initial.changes,
  pendingNotice: null,

  recordOpenedChat(chat) {
    set((state) => {
      const existing = state.recentOpened[0];
      if (
        existing &&
        existing.threadKey === chat.threadKey &&
        existing.title === chat.title &&
        existing.sectionId === chat.sectionId &&
        existing.sectionName === chat.sectionName
      ) {
        return state;
      }
      const nextRecent = [
        chat,
        ...state.recentOpened.filter((item) => item.threadKey !== chat.threadKey),
      ].slice(0, MAX_RECENT_OPENED);
      writePersistedTrail({ recentOpened: nextRecent, changes: state.changes });
      return { recentOpened: nextRecent };
    });
  },

  recordChanges(entries, options) {
    if (entries.length === 0) return;
    set((state) => {
      const nextChanges = [...entries.toReversed(), ...state.changes].slice(0, MAX_CHANGE_ENTRIES);
      const recentByKey = new Map(state.recentOpened.map((item) => [item.threadKey, item]));
      let updatedRecent = false;
      for (const entry of entries) {
        const opened = recentByKey.get(entry.threadKey);
        if (!opened) continue;
        const nextTitle = entry.kind === "retitled" && entry.toTitle ? entry.toTitle : opened.title;
        const nextSectionId =
          entry.kind === "moved_section" ? (entry.toSectionId ?? null) : opened.sectionId;
        const nextSectionName =
          entry.kind === "moved_section" ? (entry.toSectionName ?? null) : opened.sectionName;
        if (
          nextTitle !== opened.title ||
          nextSectionId !== opened.sectionId ||
          nextSectionName !== opened.sectionName
        ) {
          recentByKey.set(entry.threadKey, {
            ...opened,
            title: nextTitle,
            sectionId: nextSectionId,
            sectionName: nextSectionName,
          });
          updatedRecent = true;
        }
      }
      const nextRecent = updatedRecent ? [...recentByKey.values()] : state.recentOpened;
      writePersistedTrail({ recentOpened: nextRecent, changes: nextChanges });

      const notifyKeys = options?.notifyThreadKeys;
      const noteworthy = entries.findLast(
        (entry) =>
          canRestoreChatTrailEntry(entry) &&
          notifyKeys?.has(entry.threadKey) === true &&
          (entry.actor.kind !== "user" || options?.windowBlurred === true) &&
          !(entry.kind === "retitled" && entry.fromTitle === "New thread"),
      );
      return {
        recentOpened: nextRecent,
        changes: nextChanges,
        ...(noteworthy ? { pendingNotice: noteworthy } : {}),
      };
    });
  },

  dismissNotice() {
    set({ pendingNotice: null });
  },

  clearNoticeForThread(threadKey) {
    set((state) =>
      state.pendingNotice?.threadKey === threadKey ? { pendingNotice: null } : state,
    );
  },

  resetForTests() {
    pendingUserActions.clear();
    writePersistedTrail({ recentOpened: [], changes: [] });
    set({ recentOpened: [], changes: [], pendingNotice: null });
  },
}));
