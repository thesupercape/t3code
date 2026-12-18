/* oxlint-disable effecttsgo/node-builtin-import -- This adapter identifies the private workstation and runs fixed read-only commands. */
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import {
  ConnectClientDirectory,
  isMavisLocalHostname,
  MAVIS_T3_ORIGIN,
  type TriageChange,
  TriageChangeOutcome,
  type TodayClient,
  type TodayCollection,
  type TodayPreferences,
  type TodayPreferencesChange,
  type TodayPreferencesResult,
  type TodaySnapshot,
  type TriageHeldBack,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as EffectSchedule from "effect/Schedule";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import { withClientAliases } from "./clientAliases.ts";
import * as Stream from "effect/Stream";
import type { ServerConfig } from "../config.ts";
import type { AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import { addReviewAliases, mergeTodayClients } from "./TodayClients.ts";
import { readTodayCache, writeTodayCache, type CachedSourceKey } from "./TodayCache.ts";
import { readTodayPreferences, saveTodayPreferences } from "./TodayPreferences.ts";
import { readBackground } from "./TodayBackground.ts";
import {
  claimDragonHatch,
  refreshDragonCollection,
  selectTodayDragon,
  type DragonWork,
} from "./TodayDragonCollection.ts";
import { readDragonDesk, type DragonReceipt } from "./TodayDragonWork.ts";
import {
  StaleTriageWriteError,
  TriageAlreadyHandledError,
  TriageWriteLimitError,
  syncHeldBackQueues,
  writeTriage,
  writeTriageWithMeta,
} from "./TodayTriageWrite.ts";
import { readConnectTriage } from "./TodayConnect.ts";
import { defaultFrontdeskDb, linkChatsToTriage } from "./TodayChatLinks.ts";
import { resolveStaleTriageConflict, triageChangeKey } from "./TodayTriageConflict.ts";
import {
  markTriageItemActed,
  recordTriageVisit,
  syncTriageSightings,
} from "./TodayTriageSightings.ts";
import { promoteDueWaitingLoops } from "./TodayWaitingReturn.ts";
import { readReview } from "./TodayReview.ts";
import { centralDay, execute, readT3, todayQuery } from "./TodayT3.ts";

const MILLIE = "https://millies-macbook-pro.taila26515.ts.net";
const MIN_SOURCE_REFRESH_AGE_MS = 15_000;
const isStaleTriageWriteError = Schema.is(StaleTriageWriteError);
const isTriageAlreadyHandledError = Schema.is(TriageAlreadyHandledError);
const isTriageWriteLimitError = Schema.is(TriageWriteLimitError);

function wallClockNow(): number {
  // oxlint-disable-next-line effecttsgo/global-date -- Plain async source completions record wall-clock freshness outside an Effect fiber.
  return Date.now();
}

type TodayMac = "Mavis" | "Millie";
type TodayConfig = Pick<ServerConfig["Service"], "baseDir" | "stateDir" | "dbPath">;

type EntrySource = TodaySnapshot & {
  clientByThread?: ReadonlyMap<string, string>;
  reviewChats?: readonly { client: string; thread: string }[];
  dragonChatReplies?: readonly DragonReceipt[];
};

type EntrySourceKey = CachedSourceKey;
type AllSourceKey = EntrySourceKey | "dragonDesk" | "preferences";

interface SourceSlot<T> {
  generation?: number;
  value: T | null;
  failed: boolean;
  at: number;
}

function serializeSourceSlice(source: EntrySource): TodaySnapshot {
  return {
    entries: source.entries,
    ...(source.triageAnswers ? { triageAnswers: source.triageAnswers } : {}),
    ...(source.heldBack ? { heldBack: source.heldBack } : {}),
    unavailable: source.unavailable,
    ...(source.clients ? { clients: source.clients } : {}),
    ...(source.reviewProgress ? { reviewProgress: source.reviewProgress } : {}),
    ...(source.reviewCompletions ? { reviewCompletions: source.reviewCompletions } : {}),
    ...(source.dayProgress ? { dayProgress: source.dayProgress } : {}),
  };
}

interface TodayHomeStore {
  day: string;
  diskLoaded: boolean;
  diskLoadPromise: Promise<void> | null;
  snapshot: TodaySnapshot | null;
  updatedAt: number | null;
  lastEmittedSignature: string | null;
  lastPersistedSignature: string | null;
  lastHeldBackSignature: string | null;
  desiredHeldBack: { sig: string; items: readonly TriageHeldBack[] } | null;
  heldBackSyncing: boolean;
  liveConnectLoaded: boolean;
  inFlight: Set<AllSourceKey>;
  listeners: Set<(snapshot: TodaySnapshot) => void>;
  sources: Record<EntrySourceKey, SourceSlot<EntrySource>>;
  dragonDesk: SourceSlot<DragonWork>;
  preferences: SourceSlot<TodayPreferences>;
  collection: TodayCollection | null;
  composeChain: Promise<void>;
}

const storesByDbPath = new Map<string, TodayHomeStore>();

function emptyEntrySources(): Record<EntrySourceKey, SourceSlot<EntrySource>> {
  return {
    local: { value: null, failed: false, at: 0 },
    millie: { value: null, failed: false, at: 0 },
    background: { value: null, failed: false, at: 0 },
    connect: { value: null, failed: false, at: 0 },
    review: { value: null, failed: false, at: 0 },
  };
}

function createStore(day: string): TodayHomeStore {
  return {
    day,
    diskLoaded: false,
    diskLoadPromise: null,
    snapshot: null,
    updatedAt: null,
    lastEmittedSignature: null,
    lastPersistedSignature: null,
    lastHeldBackSignature: null,
    desiredHeldBack: null,
    heldBackSyncing: false,
    liveConnectLoaded: false,
    inFlight: new Set(),
    listeners: new Set(),
    sources: emptyEntrySources(),
    dragonDesk: { value: null, failed: false, at: 0 },
    preferences: { value: null, failed: false, at: 0 },
    collection: null,
    composeChain: Promise.resolve(),
  };
}

function getStore(dbPath: string, now: number): TodayHomeStore {
  const day = centralDay(now);
  let store = storesByDbPath.get(dbPath);
  if (!store || store.day !== day) {
    const existingListeners = store?.listeners ?? new Set<(snapshot: TodaySnapshot) => void>();
    store = createStore(day);
    store.listeners = existingListeners;
    storesByDbPath.set(dbPath, store);
  }
  return store;
}

function todayMachine(): TodayMac | null {
  const host = NodeOS.hostname().toLowerCase();
  const user = NodeOS.userInfo().username;
  if (isMavisLocalHostname(host) && user === "christinesmith") return "Mavis";
  if ((host === "millie.local" || host === "millies-macbook-pro.local") && user === "millie")
    return "Millie";
  return null;
}

function isLiveHome(config: TodayConfig): boolean {
  return NodePath.resolve(config.baseDir) === NodePath.join(NodeOS.homedir(), ".t3");
}

function sourceLabel(key: EntrySourceKey, mac: TodayMac): string {
  switch (key) {
    case "local":
      return mac;
    case "millie":
      return "Millie";
    case "background":
      return "background work";
    case "connect":
      return "Connect";
    case "review":
      return "Dragon Review";
  }
}

async function ensureDiskCacheLoaded(store: TodayHomeStore, config: TodayConfig): Promise<void> {
  if (store.diskLoaded) return;
  if (!store.diskLoadPromise) {
    store.diskLoadPromise = (async () => {
      const cached = await readTodayCache(config.stateDir, store.day);
      store.diskLoaded = true;
      if (cached && store.snapshot === null) {
        store.snapshot = cached.snapshot;
        store.updatedAt = cached.updatedAt;
        for (const key of ["local", "millie", "background", "review", "connect"] as const) {
          const slice = cached.sourceSlices[key];
          if (slice && store.sources[key].value === null) {
            store.sources[key].value = slice;
          }
        }
        if (cached.snapshot.preferences && store.preferences.value === null) {
          store.preferences.value = cached.snapshot.preferences;
        }
        if (cached.snapshot.collection && store.collection === null) {
          store.collection = cached.snapshot.collection;
        }
        store.lastPersistedSignature = JSON.stringify({
          ...cached.snapshot,
          refreshing: undefined,
        });
      }
    })();
  }
  await store.diskLoadPromise;
}

async function readLocalT3(config: TodayConfig, mac: TodayMac, now: number): Promise<EntrySource> {
  const environmentId = (
    await NodeFSP.readFile(NodePath.join(config.stateDir, "environment-id"), "utf8")
  ).trim();
  return readT3(
    (sql) => execute("/usr/bin/sqlite3", ["-readonly", config.dbPath], sql),
    { name: mac, environmentId, webOrigin: mac === "Mavis" ? MAVIS_T3_ORIGIN : MILLIE },
    now,
  );
}

async function readMillieT3(now: number): Promise<EntrySource> {
  const response = await execute(
    "/usr/bin/ssh",
    [
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=4",
      "millie-codex",
      'cat "$HOME/.t3/userdata/environment-id" && printf "\\n" && /usr/bin/sqlite3 -readonly "$HOME/.t3/userdata/statev2.sqlite"',
    ],
    todayQuery(now),
  );
  const newline = response.indexOf("\n");
  const peer = response.slice(0, newline).trim();
  if (!/^[a-z0-9:_-]{1,128}$/i.test(peer)) throw new Error("Millie unavailable");
  return readT3(
    async () => response.slice(newline + 1),
    { name: "Millie", environmentId: peer, webOrigin: MILLIE },
    now,
    true,
  );
}

function emitToListeners(store: TodayHomeStore, snapshot: TodaySnapshot): void {
  const signature = JSON.stringify(snapshot);
  if (signature === store.lastEmittedSignature) return;
  store.lastEmittedSignature = signature;
  for (const listener of store.listeners) {
    try {
      listener(snapshot);
    } catch {
      // Ignore closed listener.
    }
  }
}

function buildComposedSnapshot(
  store: TodayHomeStore,
  config: TodayConfig,
  mac: TodayMac,
  now: number,
): Promise<TodaySnapshot | null> {
  const liveHome = isLiveHome(config);
  const activeEntryKeys: EntrySourceKey[] =
    mac === "Mavis" && liveHome
      ? ["local", "millie", "background", "review", "connect"]
      : ["local"];

  const hasAnyLiveSource = activeEntryKeys.some((key) => store.sources[key].value !== null);
  const hasAnyFailure = activeEntryKeys.some((key) => store.sources[key].failed);

  // If we still only have the disk-loaded snapshot and no live source has landed yet, keep serving it.
  if (!hasAnyLiveSource && !hasAnyFailure && store.snapshot !== null) {
    const next: TodaySnapshot = {
      ...store.snapshot,
      ...(store.preferences.value ? { preferences: store.preferences.value } : {}),
      ...(store.collection ? { collection: store.collection } : {}),
      ...(store.updatedAt !== null ? { updatedAt: store.updatedAt } : {}),
      refreshing: store.inFlight.size > 0,
    };
    return Promise.resolve(next);
  }

  return (async () => {
    const entries: TodaySnapshot["entries"][number][] = [];
    const unavailable: string[] = [];
    const clients: TodayClient[] = [];
    const threadMaps: ReadonlyMap<string, string>[] = [];
    const chatReplies: DragonReceipt[] = [];
    let chatSources = 0;
    let reviewChats: NonNullable<EntrySource["reviewChats"]> = [];
    let reviewProgress: TodaySnapshot["reviewProgress"];
    let reviewCompletions: TodaySnapshot["reviewCompletions"];
    let scheduledSources = 0;
    const dayProgress = { done: 0, total: 0 };

    for (const key of activeEntryKeys) {
      const slot = store.sources[key];
      if (slot.value !== null) {
        entries.push(...slot.value.entries);
        clients.push(...(slot.value.clients ?? []));
        if (slot.value.clientByThread) threadMaps.push(slot.value.clientByThread);
        if (slot.value.dragonChatReplies) {
          chatSources++;
          chatReplies.push(...slot.value.dragonChatReplies);
        }
        if (slot.value.reviewChats) reviewChats = slot.value.reviewChats;
        unavailable.push(...slot.value.unavailable);
        reviewProgress ??= slot.value.reviewProgress;
        reviewCompletions ??= slot.value.reviewCompletions;
        if (slot.value.dayProgress) {
          scheduledSources++;
          dayProgress.done += slot.value.dayProgress.done;
          dayProgress.total += slot.value.dayProgress.total;
        }
      }
      if (slot.failed) {
        unavailable.push(sourceLabel(key, mac));
      }
    }

    // While other sources are still in flight on a cold start with a disk cache, keep disk entries
    // for sources that haven't settled yet so nothing vanishes mid-refresh.
    const anyPendingEntrySource = activeEntryKeys.some(
      (key) => store.sources[key].value === null && !store.sources[key].failed,
    );
    if (anyPendingEntrySource && store.snapshot !== null && !hasAnyLiveSource) {
      return {
        ...store.snapshot,
        ...(store.preferences.value ? { preferences: store.preferences.value } : {}),
        ...(store.collection ? { collection: store.collection } : {}),
        ...(store.updatedAt !== null ? { updatedAt: store.updatedAt } : {}),
        refreshing: store.inFlight.size > 0,
      };
    }

    if (mac === "Millie" && liveHome) unavailable.push("Mavis", "Dragon Review");

    const preferences = store.preferences.value ?? store.snapshot?.preferences ?? null;
    if (!preferences && store.preferences.failed) {
      unavailable.push("My clients preferences");
    }

    let collection: TodayCollection | undefined =
      store.collection ?? store.snapshot?.collection ?? undefined;
    const deskWork = store.dragonDesk.value ?? {};
    const dragonWork: DragonWork = {
      ...deskWork,
      ...(chatSources > 0 ? { chats: chatReplies } : {}),
    };
    if (preferences && (chatSources > 0 || store.dragonDesk.value !== null || !collection)) {
      try {
        collection = await refreshDragonCollection(config.stateDir, preferences, dragonWork, now);
        store.collection = collection;
      } catch {
        unavailable.push("My dragons");
      }
    }

    const mergedClients =
      clients.length > 0 || !anyPendingEntrySource
        ? addReviewAliases(mergeTodayClients(clients), threadMaps, reviewChats)
        : (store.snapshot?.clients ?? []);

    const triageAnswers = store.sources.connect.value?.triageAnswers?.filter((answer) => {
      if (!answer.title) return true;
      const target = entries.find((entry) => entry.id === answer.item);
      if (!target) return false;
      const { client: name } = target;
      if (!name) return false;
      const groups = mergedClients.filter(
        (group) => group.name === name || group.aliases.includes(name),
      );
      return (
        groups.length === 1 &&
        groups[0]!.sections.some(
          (section) =>
            section.projectId === answer.projectId && section.sectionId === answer.sectionId,
        )
      );
    });
    const expectedScheduledSources = liveHome ? 2 : 1;
    const effectiveDayProgress =
      scheduledSources === expectedScheduledSources
        ? dayProgress
        : anyPendingEntrySource
          ? store.snapshot?.dayProgress
          : undefined;

    const updatedAt = hasAnyLiveSource ? now : (store.updatedAt ?? now);
    if (hasAnyLiveSource) store.updatedAt = updatedAt;

    const effectiveReviewProgress =
      reviewProgress ?? (anyPendingEntrySource ? store.snapshot?.reviewProgress : undefined);
    const effectiveReviewCompletions =
      reviewCompletions ?? (anyPendingEntrySource ? store.snapshot?.reviewCompletions : undefined);

    const heldBack = store.sources.connect.value?.heldBack;
    if (
      mac === "Mavis" &&
      liveHome &&
      store.liveConnectLoaded &&
      !store.sources.connect.failed &&
      store.sources.connect.value !== null
    ) {
      const items = heldBack ?? [];
      const sig = JSON.stringify(items);
      store.desiredHeldBack = { sig, items };
      if (!store.heldBackSyncing && sig !== store.lastHeldBackSignature) {
        store.heldBackSyncing = true;
        void (async () => {
          try {
            while (
              store.desiredHeldBack &&
              store.desiredHeldBack.sig !== store.lastHeldBackSignature
            ) {
              const target = store.desiredHeldBack;
              await syncHeldBackQueues(target.items);
              store.lastHeldBackSignature = target.sig;
            }
          } catch {
            // Leave lastHeldBackSignature untouched so the next refresh retries routing to owners.
          } finally {
            store.heldBackSyncing = false;
          }
        })();
      }
    }

    let triageSightings = store.snapshot?.triageSightings;
    if (mac === "Mavis" && liveHome && store.sources.connect.value !== null) {
      try {
        triageSightings = await syncTriageSightings(config.stateDir, entries, now);
      } catch {
        // Keep last good sightings on transient filesystem error.
      }
    }

    const snapshot: TodaySnapshot = {
      entries:
        anyPendingEntrySource && store.snapshot !== null && entries.length === 0
          ? store.snapshot.entries
          : entries,
      unavailable: [...new Set(unavailable)],
      ...(store.sources.connect.at && !store.sources.connect.failed
        ? { connectAt: store.sources.connect.at }
        : {}),
      clients: mergedClients,
      ...(triageAnswers ? { triageAnswers } : {}),
      ...(triageSightings ? { triageSightings } : {}),
      ...(heldBack?.length ? { heldBack } : {}),
      ...(preferences ? { preferences } : {}),
      ...(collection ? { collection } : {}),
      ...(effectiveReviewProgress ? { reviewProgress: effectiveReviewProgress } : {}),
      ...(effectiveReviewCompletions ? { reviewCompletions: effectiveReviewCompletions } : {}),
      ...(effectiveDayProgress ? { dayProgress: effectiveDayProgress } : {}),
      updatedAt,
      refreshing: store.inFlight.size > 0,
    };

    // Only replace the stored good snapshot when either all entry sources have settled or we didn't have one yet,
    // OR when all sources have contributed their slice (so partial cold boot updates grow smoothly without dropping disk rows).
    if (!anyPendingEntrySource || store.snapshot === null) {
      store.snapshot = snapshot;
    }

    if (hasAnyLiveSource) {
      const persistSig = JSON.stringify({ ...snapshot, refreshing: undefined });
      if (persistSig !== store.lastPersistedSignature) {
        store.lastPersistedSignature = persistSig;
        const slices: Partial<Record<CachedSourceKey, TodaySnapshot>> = {};
        for (const key of activeEntryKeys) {
          const val = store.sources[key].value;
          if (val) slices[key] = serializeSourceSlice(val);
        }
        void writeTodayCache(config.stateDir, store.day, updatedAt, snapshot, slices);
      }
    }

    return snapshot;
  })();
}

function scheduleCompose(store: TodayHomeStore, config: TodayConfig, mac: TodayMac): void {
  store.composeChain = store.composeChain
    .then(async () => {
      const snapshot = await buildComposedSnapshot(store, config, mac, wallClockNow());
      if (snapshot) emitToListeners(store, snapshot);
    })
    .catch(() => {});
}

function launchSource<T>(
  store: TodayHomeStore,
  config: TodayConfig,
  mac: TodayMac,
  key: AllSourceKey,
  slot: SourceSlot<T>,
  now: number,
  force: boolean,
  run: () => Promise<T>,
): boolean {
  if (store.inFlight.has(key)) return false;
  if (!force && slot.at > 0 && now - slot.at < MIN_SOURCE_REFRESH_AGE_MS) return false;
  const generation = slot.generation;
  store.inFlight.add(key);
  void run()
    .then(
      (value) => {
        if (generation !== slot.generation) return;
        slot.value = value;
        slot.failed = false;
        slot.at = wallClockNow();
        if (key === "connect") store.liveConnectLoaded = true;
      },
      () => {
        if (generation !== slot.generation) return;
        slot.failed = true;
        slot.at = wallClockNow();
      },
    )
    .finally(() => {
      store.inFlight.delete(key);
      if (generation !== slot.generation) {
        launchSource(store, config, mac, key, slot, wallClockNow(), true, run);
        return;
      }
      scheduleCompose(store, config, mac);
    });
  return true;
}

async function readConnectWithWaitingReturn() {
  try {
    const result = await promoteDueWaitingLoops();
    if (result.skipped.length > 0) {
      Effect.runSync(
        Effect.logWarning(
          `[Today] Waiting return skipped ${result.skipped.length} item(s): ${result.skipped.map((s) => `${s.id} (${s.reason})`).join(", ")}`,
        ),
      );
    }
  } catch (error) {
    Effect.runSync(
      Effect.logWarning("[Today] Waiting return check failed; continuing read", error),
    );
  }
  return readConnectTriage();
}

function triggerRefresh(
  store: TodayHomeStore,
  config: TodayConfig,
  mac: TodayMac,
  now: number,
  force = false,
  skipConnect = false,
): boolean {
  const liveHome = isLiveHome(config);
  let startedAny = false;

  startedAny =
    launchSource(store, config, mac, "preferences", store.preferences, now, force, () =>
      readTodayPreferences(config.stateDir),
    ) || startedAny;

  startedAny =
    launchSource(store, config, mac, "local", store.sources.local, now, force, () =>
      readLocalT3(config, mac, now),
    ) || startedAny;

  if (mac === "Mavis" && liveHome) {
    startedAny =
      launchSource(store, config, mac, "millie", store.sources.millie, now, force, () =>
        readMillieT3(now),
      ) || startedAny;
    startedAny =
      launchSource(store, config, mac, "background", store.sources.background, now, force, () =>
        readBackground(),
      ) || startedAny;
    if (!skipConnect)
      startedAny =
        launchSource(store, config, mac, "connect", store.sources.connect, now, force, () =>
          readConnectWithWaitingReturn(),
        ) || startedAny;
    startedAny =
      launchSource(store, config, mac, "review", store.sources.review, now, force, () =>
        readReview(now),
      ) || startedAny;
    startedAny =
      launchSource(store, config, mac, "dragonDesk", store.dragonDesk, now, force, () =>
        readDragonDesk(now),
      ) || startedAny;
  }

  return startedAny;
}

function todayUser(session: AuthenticatedSession) {
  return (
    session.subject === "desktop-bootstrap" ||
    session.subject === "one-time-token" ||
    session.subject === "cloud-connect" ||
    session.method === "browser-session-cookie"
  );
}

const connectNavigation = Schema.Struct({
  synthetic: Schema.Literal(false),
  preview: Schema.Literal(false),
  clients: ConnectClientDirectory,
});

export const todayClientDirectory = Effect.fn("Today.clientDirectory")(function* (
  config: TodayConfig,
  session: AuthenticatedSession,
) {
  if (!todayUser(session) || todayMachine() !== "Mavis" || !isLiveHome(config)) return [];
  return yield* readConnectDirectory;
});

const readConnectDirectory = Effect.gen(function* () {
  const http = yield* HttpClient.HttpClient;
  const request = HttpClientRequest.get(
    "http://127.0.0.1:3462/api/bootstrap?mode=real&view=navigation",
  ).pipe(HttpClientRequest.setHeader("X-FrontDesk-Read-Only", "1"));
  const clients = yield* http.execute(request).pipe(
    Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
    Effect.flatMap(HttpClientResponse.filterStatusOk),
    Effect.flatMap(HttpClientResponse.schemaBodyJson(connectNavigation)),
    Effect.map((body) => body.clients),
    Effect.timeout("12 seconds"),
    Effect.orElseSucceed(() => []),
  );
  return withClientAliases(clients);
});

class ChatLinkError extends Schema.TaggedError<ChatLinkError>()("ChatLinkError", {
  message: Schema.String,
}) {}

// The linker runs outside the request path, so it fetches the directory on its own client.
const fetchConnectDirectory = () =>
  Effect.runPromise(readConnectDirectory.pipe(Effect.provide(FetchHttpClient.layer)));

export const startTodayWarmup = Effect.fn("Today.startWarmup")(function* (config: TodayConfig) {
  const mac = todayMachine();
  if (!mac || !isLiveHome(config)) return;
  const warmOnce = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const store = getStore(config.dbPath, now);
    yield* Effect.promise(() => ensureDiskCacheLoaded(store, config));
    const refreshNow = yield* Clock.currentTimeMillis;
    triggerRefresh(store, config, mac, refreshNow);
  }).pipe(Effect.ignore);
  yield* Effect.forkScoped(warmOnce.pipe(Effect.repeat(EffectSchedule.spaced("45 seconds"))));
  // Tie each of her work chats to its client's triage box. Reads T3 read-only and writes only FrontDesk loops.
  const linkOnce = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    const { result } = yield* Effect.tryPromise({
      try: () =>
        linkChatsToTriage(
          { t3Db: config.dbPath, frontdeskDb: defaultFrontdeskDb() },
          fetchConnectDirectory,
          now,
        ),
      catch: (cause) => new ChatLinkError({ message: String(cause) }),
    });
    if (result.applied.length || result.skipped.length) {
      yield* Effect.logInfo("today chat links", {
        applied: result.applied.length,
        skipped: result.skipped.length,
      });
    }
  }).pipe(Effect.catchCause((cause) => Effect.logWarning("today chat links failed", cause)));
  yield* Effect.forkScoped(linkOnce.pipe(Effect.repeat(EffectSchedule.spaced("30 seconds"))));
});

export function markTodayTriageSeen(
  config: TodayConfig,
  session: AuthenticatedSession,
  itemIds: readonly string[],
) {
  return Effect.promise(async () => {
    if (!todayUser(session) || todayMachine() !== "Mavis" || !isLiveHome(config)) return false;
    if (!itemIds.length || itemIds.length > 500) return false;
    try {
      return await recordTriageVisit(config.stateDir, itemIds, wallClockNow());
    } catch {
      return false;
    }
  });
}

const decodeCheck = Schema.decodeSync(Schema.fromJsonString(TriageChangeOutcome));
const runningChecks = new Map<string, Promise<TriageChangeOutcome>>();

export function checkOneItem(
  itemId: string,
  run = execute,
  source?: { title: string; summary: string },
): Promise<TriageChangeOutcome> {
  const pending = runningChecks.get(itemId);
  if (pending) return pending;
  const task = run(
    "/usr/bin/python3",
    [
      "-I",
      "-B",
      NodePath.join(NodeOS.homedir(), "Codex_Workroom/Projects/FrontDesk/triage_refresh.py"),
    ],
    JSON.stringify({ itemId, source }),
    130_000,
  )
    .then(decodeCheck)
    .finally(() => runningChecks.delete(itemId));
  runningChecks.set(itemId, task);
  return task;
}

// A refresh can persist changes. A cached loop key is not proof that it is still writable.
export async function checkConnectItem(
  itemId: string,
  read = readConnectTriage,
  run = execute,
): Promise<TriageChangeOutcome> {
  const row = (await read()).entries.find((entry) => entry.id === itemId);
  if (!row || row.triage?.readOnly) {
    return {
      status: "unavailable",
      message: row ? "This item is read-only." : "This card has changed. Check the refreshed list.",
    };
  }
  if (row.triage?.refreshKey) return checkOneItem(row.triage.refreshKey, run);
  if (row.triage?.threadId) return checkOneItem("thread:" + row.triage.threadId, run);
  return checkOneItem(itemId, run, {
    title: row.title,
    summary: [row.status, row.detail, row.nextAction].join(" "),
  });
}

export function changeTodayTriage(
  config: TodayConfig,
  session: AuthenticatedSession,
  change: TriageChange,
) {
  return Effect.promise(async (): Promise<TriageChangeOutcome | null> => {
    if (!todayUser(session) || todayMachine() !== "Mavis" || !isLiveHome(config)) return null;
    const store = getStore(config.dbPath, wallClockNow());
    const slot = store.sources.connect;
    if (change.action === "reload" || change.action === "refresh") {
      let outcome: TriageChangeOutcome | undefined;
      try {
        if (change.action === "refresh") {
          const id = change.itemId;
          if (id.startsWith("connect:")) {
            outcome = await checkConnectItem(id);
            if (outcome.status === "unavailable") return outcome;
          } else if (/^thread:[\w:-]{1,160}$/.test(id)) {
            outcome = await checkOneItem(id);
          } else {
            // These cards have no writable Connect loop. Use only the host's fresh
            // source, never text supplied by the browser or an old local snapshot.
            if (id.startsWith("review:")) {
              const fresh = await readReview(wallClockNow());
              const card = fresh.entries.find((entry) => entry.id === id);
              const done = fresh.reviewCompletions.find((entry) => "review:" + entry.id === id);
              if (done) outcome = { status: "checked", message: "Your answer is saved." };
              if (card) {
                const sameClient = fresh.entries.filter(
                  (entry) => card.client && entry.client === card.client,
                );
                outcome = await checkOneItem(id, execute, {
                  title: card.client || card.title,
                  summary: (sameClient.length ? sameClient : [card])
                    .map((entry) => [entry.title, entry.detail].join(" "))
                    .join("\n")
                    .slice(0, 1800),
                });
              }
              store.sources.review.value = fresh;
              store.sources.review.at = wallClockNow();
              store.sources.review.failed = false;
            } else if (id.startsWith("remote-waiting:")) {
              const fresh = await readMillieT3(wallClockNow());
              const row = fresh.entries.find((entry) => entry.id === id);
              store.sources.millie.value = fresh;
              store.sources.millie.at = wallClockNow();
              store.sources.millie.failed = false;
              if (row)
                outcome = await checkOneItem(id, execute, {
                  title: row.title,
                  summary: [row.status, row.detail, row.nextAction].join(" "),
                });
            }
            outcome ??= {
              status: "unavailable",
              message: "This card has changed. Check the refreshed list.",
            };
          }
        } else {
          triggerRefresh(store, config, "Mavis", wallClockNow(), true, true);
        }
        const generation = (slot.generation ?? 0) + 1;
        slot.generation = generation;
        const fresh = await readConnectTriage();
        if (generation === slot.generation) {
          slot.value = fresh;
          slot.failed = false;
          slot.at = wallClockNow();
          store.liveConnectLoaded = true;
          scheduleCompose(store, config, "Mavis");
        }
        return outcome ?? { status: "checked", message: "List refreshed." };
      } catch {
        return (
          outcome ?? {
            status: "unavailable",
            message: "Couldn’t finish checking. Refresh the list and try again.",
          }
        );
      }
    }
    if (change.action === "undo") {
      try {
        const token = await writeTriage(change);
        return token
          ? { status: "ok", token }
          : {
              status: "unavailable",
              message: "That undo is no longer available. Your list has been refreshed.",
            };
      } catch {
        return {
          status: "unavailable",
          message: "Couldn't undo that change. Your list has been refreshed.",
        };
      } finally {
        slot.generation = (slot.generation ?? 0) + 1;
        launchSource(
          store,
          config,
          "Mavis",
          "connect",
          slot,
          wallClockNow(),
          true,
          readConnectWithWaitingReturn,
        );
      }
    }

    if (!change.keys.length || change.keys.length > 250) {
      return {
        status: "unavailable",
        message: "Nothing selected to update. Your list has been refreshed.",
      };
    }

    let activeKeys: readonly string[] = change.keys;
    let activeRouteTo: string | undefined =
      change.action === "answer" || change.action === "ask" || change.action === "nudge"
        ? change.routeTo
        : undefined;
    const canAutoRetry = change.keys.length === 1 && Boolean(change.itemId);

    try {
      for (let attempt = 0; attempt < 2; attempt++) {
        const fresh = await readConnectTriage();
        slot.value = fresh;
        slot.failed = false;
        slot.at = wallClockNow();
        const allowed = new Set(
          fresh.entries.map((row) => triageChangeKey(change.action, row)).filter(Boolean),
        );
        const keysStillCurrent = activeKeys.every((key) => allowed.has(key));

        if (!keysStillCurrent) {
          scheduleCompose(store, config, "Mavis");
          if (!canAutoRetry) {
            return {
              status: "unavailable",
              message:
                "One or more items changed while you were looking. Your list has been refreshed.",
            };
          }
          const freshEntry = fresh.entries.find((entry) => entry.id === change.itemId);
          const conflict = resolveStaleTriageConflict({
            action: change.action,
            expectedQuestion: change.expectedQuestion,
            expectedDue: change.expectedDue,
            expectedOwner: change.expectedOwner,
            freshEntry,
          });
          if (conflict.resolution === "question_changed") {
            return {
              status: "question_changed",
              itemId: change.itemId!,
              previousQuestion: conflict.previousQuestion,
              currentQuestion: conflict.currentQuestion,
              changedSummary: conflict.changedSummary,
              freshKey: conflict.freshKey,
            };
          }
          if (conflict.resolution === "already_handled") {
            return { status: "already_handled", message: conflict.message };
          }
          if (conflict.resolution === "unavailable") {
            return { status: "unavailable", message: conflict.message };
          }
          activeKeys = [conflict.freshKey];
          if (conflict.freshOwner) {
            activeRouteTo = conflict.freshOwner;
          }
        }

        const attemptChange: Exclude<TriageChange, { action: "undo" }> =
          change.action === "answer" || change.action === "ask" || change.action === "nudge"
            ? {
                ...change,
                keys: activeKeys,
                ...(activeRouteTo ? { routeTo: activeRouteTo } : {}),
              }
            : activeKeys === change.keys
              ? change
              : { ...change, keys: activeKeys };

        try {
          const written = await writeTriageWithMeta(attemptChange);
          if (written) {
            if (change.itemId) {
              void markTriageItemActed(config.stateDir, change.itemId, wallClockNow()).catch(
                () => {},
              );
            }
            return {
              status: "ok",
              token: written.token,
              ...(written.routedTo ? { routedTo: written.routedTo } : {}),
            };
          }
        } catch (error) {
          if (isTriageAlreadyHandledError(error)) {
            return { status: "already_handled", message: error.message };
          }
          if (isTriageWriteLimitError(error)) {
            return { status: "unavailable", message: error.message };
          }
          if (isStaleTriageWriteError(error) && canAutoRetry && attempt === 0) {
            continue;
          }
          return {
            status: "unavailable",
            message: "Couldn't save that change yet. Your list has been refreshed. Try again here.",
          };
        }
      }
      return {
        status: "unavailable",
        message:
          "This item changed while you were saving. Your list has been refreshed. Try again here.",
      };
    } catch {
      return {
        status: "unavailable",
        message: "Couldn't save that change yet. Your list has been refreshed. Try again here.",
      };
    } finally {
      // Invalidate an older projection even if the edit arrived during its read.
      slot.generation = (slot.generation ?? 0) + 1;
      launchSource(
        store,
        config,
        "Mavis",
        "connect",
        slot,
        wallClockNow(),
        true,
        readConnectWithWaitingReturn,
      );
    }
  });
}

export function setTodayPreferences(
  config: ServerConfig["Service"],
  session: AuthenticatedSession,
  change: TodayPreferencesChange,
) {
  return Effect.flatMap(Clock.currentTimeMillis, (now) =>
    Effect.promise(async (): Promise<TodayPreferencesResult | null> => {
      const mac = todayMachine();
      if (!mac || !todayUser(session)) return null;
      try {
        const { stateDir } = config;
        const store = getStore(config.dbPath, now);
        await ensureDiskCacheLoaded(store, config);
        let result: TodayPreferencesResult | null = null;
        if (change.action === "claimHatch") {
          const preferences = await readTodayPreferences(stateDir);
          const claimed = await claimDragonHatch(stateDir, preferences, change.dragon, now);
          result = claimed ? { ...preferences, claimedHatch: change.dragon } : null;
        } else if (change.action === "dragon") {
          const preferences = await readTodayPreferences(stateDir);
          const collection = await selectTodayDragon(stateDir, preferences, change.dragon, now);
          if (!collection) return null;
          result = { ...(await saveTodayPreferences(stateDir, change, [])), collection };
        } else {
          const clients = change.action === "pin" ? (store.snapshot?.clients ?? []) : [];
          const preferences = await saveTodayPreferences(stateDir, change, clients);
          if (
            change.action !== "color" ||
            change.color !== "green" ||
            !preferences.pins.some(({ key }) => key === change.key)
          ) {
            result = preferences;
          } else {
            const collection = await refreshDragonCollection(
              stateDir,
              preferences,
              {},
              now,
              change.key,
            );
            result = { ...preferences, collection };
          }
        }
        if (result) {
          store.preferences.value = {
            revision: result.revision,
            pins: result.pins,
            dragon: result.dragon,
          };
          store.preferences.failed = false;
          store.preferences.at = now;
          if (result.collection) store.collection = result.collection;
          if (store.snapshot) {
            const updated: TodaySnapshot = {
              ...store.snapshot,
              preferences: store.preferences.value,
              ...(result.collection ? { collection: result.collection } : {}),
              updatedAt: store.updatedAt ?? now,
              refreshing: store.inFlight.size > 0,
            };
            store.snapshot = updated;
            emitToListeners(store, updated);
            void writeTodayCache(config.stateDir, store.day, store.updatedAt ?? now, updated);
          }
        }
        return result;
      } catch {
        return null;
      }
    }),
  );
}

export function todayView(config: ServerConfig["Service"], session: AuthenticatedSession) {
  if (!todayUser(session))
    return Stream.succeed({ entries: [], unavailable: ["this view"] } satisfies TodaySnapshot);

  const snapshots = Stream.callback<TodaySnapshot>((queue) =>
    Effect.gen(function* () {
      const mac = todayMachine();
      if (!mac) {
        Queue.offerUnsafe(queue, { entries: [], unavailable: ["this Mac"] });
        Queue.endUnsafe(queue);
        return;
      }
      const now = yield* Clock.currentTimeMillis;
      const store = getStore(config.dbPath, now);
      const push = (snapshot: TodaySnapshot) => {
        Queue.offerUnsafe(queue, snapshot);
      };
      store.listeners.add(push);

      const refreshCycle = Effect.gen(function* () {
        const currentNow = yield* Clock.currentTimeMillis;
        const activeStore = getStore(config.dbPath, currentNow);
        activeStore.listeners.add(push);
        yield* Effect.promise(() => ensureDiskCacheLoaded(activeStore, config));
        const refreshNow = yield* Clock.currentTimeMillis;
        const started = triggerRefresh(activeStore, config, mac, refreshNow);
        if (activeStore.snapshot) {
          push({
            ...activeStore.snapshot,
            ...(activeStore.updatedAt !== null ? { updatedAt: activeStore.updatedAt } : {}),
            refreshing: started || activeStore.inFlight.size > 0,
          });
        } else if (!started) {
          scheduleCompose(activeStore, config, mac);
        }
      }).pipe(Effect.ignore);

      // If memory already has a snapshot, emit it synchronously before any async I/O.
      if (store.snapshot) {
        const started = triggerRefresh(store, config, mac, now);
        push({
          ...store.snapshot,
          ...(store.updatedAt !== null ? { updatedAt: store.updatedAt } : {}),
          refreshing: started || store.inFlight.size > 0,
        });
        yield* Effect.forkScoped(
          Effect.sleep("30 seconds").pipe(
            Effect.andThen(refreshCycle.pipe(Effect.repeat(EffectSchedule.spaced("30 seconds")))),
          ),
        );
      } else {
        yield* Effect.forkScoped(
          refreshCycle.pipe(Effect.repeat(EffectSchedule.spaced("30 seconds"))),
        );
      }

      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          for (const candidate of storesByDbPath.values()) {
            candidate.listeners.delete(push);
          }
        }),
      );
    }),
  );

  return session.subject === "desktop-bootstrap"
    ? Stream.unwrap(
        Effect.logInfo("Desktop opened Today").pipe(
          Effect.withSpan("Today.desktopOpened"),
          Effect.as(snapshots),
        ),
      )
    : snapshots;
}
