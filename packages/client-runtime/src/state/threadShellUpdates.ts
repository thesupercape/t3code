import * as DateTime from "effect/DateTime";

import type {
  PinThreadInput,
  ReorderActiveThreadInput,
  ReorderPinnedThreadInput,
  SetThreadAutoSettleInput,
  SnoozeThreadInput,
  UnsettleThreadInput,
  UpdateThreadMetadataInput,
} from "../operations/commands.ts";
import type { ThreadShellUpdate } from "./threadCommandQueue.ts";

/** What each thread command does to the thread's shell row, shown before the server answers. */

// oxlint-disable-next-line t3code/no-untranslated-copy -- structured trail actor token; localized in formatChatTrailActor
const OPTIMISTIC_USER_ACTOR = { kind: "user", label: "You" } as const;

// Until accepted, a thread with work or a question in progress stays: the server may refuse it.
export const settle: ThreadShellUpdate = (thread, now, accepted) =>
  !accepted &&
  (thread.pendingRuntimeRequest !== null ||
    ["preparing", "queued", "starting", "running", "waiting"].includes(thread.status))
    ? thread
    : {
        ...thread,
        pendingRuntimeRequest: null,
        settledOverride: "settled",
        settledAt: thread.settledOverride === "settled" ? (thread.settledAt ?? now) : now,
        unsettledAt: thread.activeOrderKey == null ? thread.unsettledAt : null,
        activeOrderKey: null,
        activeOrderAt: null,
        pinnedAt: null,
        pinOrderKey: null,
        snoozedAt: null,
        snoozedUntil: null,
        ...(thread.followUpAt != null ? { followUpAt: null } : {}),
        lastSidebarChangeActor: OPTIMISTIC_USER_ACTOR,
      };

export const unsettle =
  (input: Pick<UnsettleThreadInput, "reason" | "restoreUnsettledAt">): ThreadShellUpdate =>
  (thread, now) => ({
    ...thread,
    settledOverride: input.reason === "user" ? "active" : null,
    settledAt: null,
    unsettledAt:
      thread.settledOverride === "active"
        ? (thread.unsettledAt ?? null)
        : input.restoreUnsettledAt === undefined
          ? now
          : input.restoreUnsettledAt === null
            ? null
            : DateTime.makeUnsafe(input.restoreUnsettledAt),
    lastSidebarChangeActor: OPTIMISTIC_USER_ACTOR,
  });

export const snooze =
  (input: Pick<SnoozeThreadInput, "snoozedUntil">): ThreadShellUpdate =>
  (thread, now, accepted) =>
    (!accepted &&
      ((thread.pendingRuntimeRequest !== null &&
        thread.pendingRuntimeRequest.kind !== "user_input") ||
        ["preparing", "queued", "starting"].includes(thread.status))) ||
    !(Date.parse(input.snoozedUntil) > DateTime.toEpochMillis(now))
      ? thread
      : {
          ...thread,
          snoozedUntil: DateTime.makeUnsafe(input.snoozedUntil),
          snoozedAt: now,
          lastSidebarChangeActor: OPTIMISTIC_USER_ACTOR,
        };

export const unsnooze: ThreadShellUpdate = (thread) => ({
  ...thread,
  snoozedUntil: null,
  snoozedAt: null,
  lastSidebarChangeActor: OPTIMISTIC_USER_ACTOR,
});

export const setAutoSettle =
  (input: Pick<SetThreadAutoSettleInput, "enabled">): ThreadShellUpdate =>
  (thread, now) => ({
    ...thread,
    autoSettleDisabledAt: input.enabled ? null : (thread.autoSettleDisabledAt ?? now),
  });

export const pin =
  (input: Pick<PinThreadInput, "orderKey">): ThreadShellUpdate =>
  (thread, now) => ({
    ...thread,
    pinnedAt: thread.pinnedAt ?? now,
    pinOrderKey: thread.pinnedAt == null ? (input.orderKey ?? null) : thread.pinOrderKey,
    ...(thread.settledOverride === "settled"
      ? { settledOverride: "active" as const, settledAt: null, unsettledAt: now }
      : {}),
    snoozedUntil: null,
    snoozedAt: null,
    ...(thread.settledOverride === "settled" || thread.snoozedUntil != null
      ? { lastSidebarChangeActor: OPTIMISTIC_USER_ACTOR }
      : {}),
  });

export const unpin: ThreadShellUpdate = (thread) => ({
  ...thread,
  pinnedAt: null,
  pinOrderKey: null,
});

export const reorderPin =
  (input: Pick<ReorderPinnedThreadInput, "orderKey">): ThreadShellUpdate =>
  (thread) => ({ ...thread, pinOrderKey: input.orderKey });

export const reorderActive =
  (input: Pick<ReorderActiveThreadInput, "orderKey">): ThreadShellUpdate =>
  (thread, now) => ({ ...thread, activeOrderKey: input.orderKey, activeOrderAt: now });

// Shown at once, so a composer that releases its accepted pick keeps showing it.
export const setModelSelection =
  (input: Required<Pick<UpdateThreadMetadataInput, "modelSelection">>): ThreadShellUpdate =>
  (thread) => ({ ...thread, modelSelection: input.modelSelection });
