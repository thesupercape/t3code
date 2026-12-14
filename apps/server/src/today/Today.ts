/* oxlint-disable effecttsgo/node-builtin-import -- This adapter identifies the private workstation and runs fixed read-only commands. */
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import {
  isMavisLocalHostname,
  MAVIS_T3_ORIGIN,
  type TodayClient,
  type TodayPreferencesChange,
  type TodayPreferencesResult,
  type TodaySnapshot,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as EffectSchedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import type { ServerConfig } from "../config.ts";
import type { AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import { addReviewAliases, mergeTodayClients } from "./TodayClients.ts";
import { readTodayPreferences, saveTodayPreferences } from "./TodayPreferences.ts";
import { readBackground } from "./TodayBackground.ts";
import {
  claimDragonHatch,
  refreshDragonCollection,
  selectTodayDragon,
  type DragonWork,
} from "./TodayDragonCollection.ts";
import { readDragonDesk, type DragonReceipt } from "./TodayDragonWork.ts";
import { readReview } from "./TodayReview.ts";
import { easternDay, execute, readT3, todayQuery } from "./TodayT3.ts";

const MILLIE = "https://millies-macbook-pro.taila26515.ts.net";
type GatheredToday = { snapshot: TodaySnapshot; dragonWork: DragonWork };
const todayByHome = new Map<string, { at: number; gathered: Promise<GatheredToday> }>();

function todayMachine() {
  const host = NodeOS.hostname().toLowerCase();
  const user = NodeOS.userInfo().username;
  if (isMavisLocalHostname(host) && user === "christinesmith") return "Mavis";
  if ((host === "millie.local" || host === "millies-macbook-pro.local") && user === "millie")
    return "Millie";
  return null;
}

async function gatherToday(
  config: Pick<ServerConfig["Service"], "baseDir" | "stateDir" | "dbPath">,
  mac: "Mavis" | "Millie",
  now: number,
): Promise<GatheredToday> {
  const home = NodeOS.homedir();
  const environmentId = (
    await NodeFSP.readFile(NodePath.join(config.stateDir, "environment-id"), "utf8")
  ).trim();
  const liveHome = NodePath.resolve(config.baseDir) === NodePath.join(home, ".t3");
  type Source = TodaySnapshot & {
    clientByThread?: ReadonlyMap<string, string>;
    reviewChats?: readonly { client: string; thread: string }[];
    dragonChatReplies?: readonly DragonReceipt[];
  };
  const sources: [string, Promise<Source>][] = [
    [
      mac,
      readT3(
        (sql) => execute("/usr/bin/sqlite3", ["-readonly", config.dbPath], sql),
        { name: mac, environmentId, webOrigin: mac === "Mavis" ? MAVIS_T3_ORIGIN : MILLIE },
        now,
      ),
    ],
  ];
  if (mac === "Mavis" && liveHome) {
    sources.push(
      [
        "Millie",
        (async () => {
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
        })(),
      ],
      ["background work", readBackground()],
      ["Dragon Review", readReview(now)],
    );
  }
  const [settled, deskWork] = await Promise.all([
    Promise.allSettled(sources.map(([, source]) => source)),
    mac === "Mavis" && liveHome ? readDragonDesk(now).catch(() => ({})) : {},
  ]);
  const entries: TodaySnapshot["entries"][number][] = [];
  const unavailable: string[] = [];
  const clients: TodayClient[] = [];
  const threadMaps: ReadonlyMap<string, string>[] = [];
  const chatReplies: DragonReceipt[] = [];
  let chatSources = 0;
  let reviewChats: NonNullable<Source["reviewChats"]> = [];
  let reviewProgress: TodaySnapshot["reviewProgress"];
  let reviewCompletions: TodaySnapshot["reviewCompletions"];
  let scheduledSources = 0;
  const dayProgress = { done: 0, total: 0 };
  settled.forEach((result, i) => {
    if (result.status === "fulfilled") {
      entries.push(...result.value.entries);
      clients.push(...(result.value.clients ?? []));
      if (result.value.clientByThread) threadMaps.push(result.value.clientByThread);
      if (result.value.dragonChatReplies) {
        chatSources++;
        chatReplies.push(...result.value.dragonChatReplies);
      }
      if (result.value.reviewChats) reviewChats = result.value.reviewChats;
      unavailable.push(...result.value.unavailable);
      reviewProgress ??= result.value.reviewProgress;
      reviewCompletions ??= result.value.reviewCompletions;
      if (result.value.dayProgress) {
        scheduledSources++;
        dayProgress.done += result.value.dayProgress.done;
        dayProgress.total += result.value.dayProgress.total;
      }
    } else {
      unavailable.push(sources[i]![0]);
    }
  });
  if (mac === "Millie" && liveHome) unavailable.push("Mavis", "Dragon Review");
  return {
    snapshot: {
      entries,
      unavailable,
      clients: addReviewAliases(mergeTodayClients(clients), threadMaps, reviewChats),
      ...(reviewProgress ? { reviewProgress } : {}),
      ...(reviewCompletions ? { reviewCompletions } : {}),
      ...(scheduledSources === (liveHome ? 2 : 1) ? { dayProgress } : {}),
    },
    dragonWork: {
      ...deskWork,
      ...(chatSources > 0 ? { chats: chatReplies } : {}),
    },
  };
}

function todayUser(session: AuthenticatedSession) {
  return (
    session.subject === "desktop-bootstrap" ||
    session.subject === "one-time-token" ||
    session.subject === "cloud-connect" ||
    session.method === "browser-session-cookie"
  );
}

function cachedToday(config: ServerConfig["Service"], mac: "Mavis" | "Millie", now: number) {
  let cached = todayByHome.get(config.dbPath);
  if (!cached || now - cached.at >= 30_000 || easternDay(cached.at) !== easternDay(now)) {
    cached = {
      at: now,
      gathered: gatherToday(config, mac, now).catch(() => ({
        snapshot: { entries: [], unavailable: [mac] },
        dragonWork: {},
      })),
    };
    todayByHome.set(config.dbPath, cached);
  }
  return cached.gathered;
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
        if (change.action === "claimHatch") {
          const preferences = await readTodayPreferences(stateDir);
          const claimed = await claimDragonHatch(stateDir, preferences, change.dragon, now);
          return claimed ? { ...preferences, claimedHatch: change.dragon } : null;
        }
        if (change.action === "dragon") {
          const preferences = await readTodayPreferences(stateDir);
          const collection = await selectTodayDragon(stateDir, preferences, change.dragon, now);
          if (!collection) return null;
          return { ...(await saveTodayPreferences(stateDir, change, [])), collection };
        }
        const clients =
          change.action === "pin" ? (await cachedToday(config, mac, now)).snapshot.clients : [];
        const preferences = await saveTodayPreferences(stateDir, change, clients ?? []);
        if (
          change.action !== "color" ||
          change.color !== "green" ||
          !preferences.pins.some(({ key }) => key === change.key)
        )
          return preferences;
        const collection = await refreshDragonCollection(
          stateDir,
          preferences,
          {},
          now,
          change.key,
        );
        return { ...preferences, collection };
      } catch {
        return null;
      }
    }),
  );
}

export function todayView(config: ServerConfig["Service"], session: AuthenticatedSession) {
  if (!todayUser(session))
    return Stream.succeed({ entries: [], unavailable: ["this view"] } satisfies TodaySnapshot);
  const snapshots = Stream.fromEffectRepeat(
    Effect.flatMap(Clock.currentTimeMillis, (now) =>
      Effect.promise(async (): Promise<TodaySnapshot> => {
        const mac = todayMachine();
        if (!mac) return { entries: [], unavailable: ["this Mac"] };
        const [{ snapshot, dragonWork }, preferences] = await Promise.all([
          cachedToday(config, mac, now),
          readTodayPreferences(config.stateDir).catch(() => null),
        ]);
        if (!preferences) {
          return { ...snapshot, unavailable: [...snapshot.unavailable, "My clients preferences"] };
        }
        try {
          const collection = await refreshDragonCollection(
            config.stateDir,
            preferences,
            dragonWork,
            now,
          );
          return { ...snapshot, preferences, collection };
        } catch {
          return {
            ...snapshot,
            preferences,
            unavailable: [...snapshot.unavailable, "My dragons"],
          };
        }
      }),
    ),
  ).pipe(Stream.schedule(EffectSchedule.spaced("30 seconds")));
  return session.subject === "desktop-bootstrap"
    ? Stream.unwrap(
        Effect.logInfo("Desktop opened Today").pipe(
          Effect.withSpan("Today.desktopOpened"),
          Effect.as(snapshots),
        ),
      )
    : snapshots;
}
