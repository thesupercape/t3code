// @effect-diagnostics nodeBuiltinImport:off -- This adapter identifies the private workstation and runs fixed read-only commands.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type { TodayClient, TodayPreferencesChange, TodaySnapshot } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as EffectSchedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import type { ServerConfig } from "../config.ts";
import type { AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import { addReviewAliases, mergeTodayClients } from "./TodayClients.ts";
import { readTodayPreferences, saveTodayPreferences } from "./TodayPreferences.ts";
import { readBackground } from "./TodayBackground.ts";
import { readReview } from "./TodayReview.ts";
import { easternDay, execute, readT3, todayQuery } from "./TodayT3.ts";

const ELORA = "https://elora-1.taila26515.ts.net:3774";
const MILLIE = "https://millies-macbook-pro.taila26515.ts.net";
const todayByHome = new Map<string, { at: number; snapshot: Promise<TodaySnapshot> }>();

export function todayMachine() {
  const host = NodeOS.hostname().toLowerCase();
  const user = NodeOS.userInfo().username;
  if (host === "elora.local" && user === "christinesmith") return "Elora";
  if ((host === "millie.local" || host === "millies-macbook-pro.local") && user === "millie")
    return "Millie";
  return null;
}

export async function gatherToday(
  config: Pick<ServerConfig["Service"], "baseDir" | "stateDir" | "dbPath">,
  mac: "Elora" | "Millie",
  now: number,
): Promise<TodaySnapshot> {
  const home = NodeOS.homedir();
  const environmentId = (
    await NodeFSP.readFile(NodePath.join(config.stateDir, "environment-id"), "utf8")
  ).trim();
  const liveHome = NodePath.resolve(config.baseDir) === NodePath.join(home, ".t3");
  type Source = TodaySnapshot & {
    clientByThread?: ReadonlyMap<string, string>;
    reviewChats?: readonly { client: string; thread: string }[];
  };
  const sources: [string, Promise<Source>][] = [
    [
      mac,
      readT3(
        (sql) => execute("/usr/bin/sqlite3", ["-readonly", config.dbPath], sql),
        { name: mac, environmentId, webOrigin: mac === "Elora" ? ELORA : MILLIE },
        now,
      ),
    ],
  ];
  if (mac === "Elora" && liveHome) {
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
  const settled = await Promise.allSettled(sources.map(([, source]) => source));
  const entries: TodaySnapshot["entries"][number][] = [];
  const unavailable: string[] = [];
  const clients: TodayClient[] = [];
  const threadMaps: ReadonlyMap<string, string>[] = [];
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
  if (mac === "Millie" && liveHome) unavailable.push("Elora", "Dragon Review");
  return {
    entries,
    unavailable,
    clients: addReviewAliases(mergeTodayClients(clients), threadMaps, reviewChats),
    ...(reviewProgress ? { reviewProgress } : {}),
    ...(reviewCompletions ? { reviewCompletions } : {}),
    ...(scheduledSources === (liveHome ? 2 : 1) ? { dayProgress } : {}),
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

function cachedToday(config: ServerConfig["Service"], mac: "Elora" | "Millie", now: number) {
  let cached = todayByHome.get(config.dbPath);
  if (!cached || now - cached.at >= 30_000 || easternDay(cached.at) !== easternDay(now)) {
    cached = {
      at: now,
      snapshot: gatherToday(config, mac, now).catch(() => ({ entries: [], unavailable: [mac] })),
    };
    todayByHome.set(config.dbPath, cached);
  }
  return cached.snapshot;
}

export function setTodayPreferences(
  config: ServerConfig["Service"],
  session: AuthenticatedSession,
  change: TodayPreferencesChange,
) {
  return Effect.flatMap(Clock.currentTimeMillis, (now) =>
    Effect.promise(async () => {
      const mac = todayMachine();
      if (!mac || !todayUser(session)) return null;
      try {
        const clients =
          change.action === "pin" ? (await cachedToday(config, mac, now)).clients : [];
        return await saveTodayPreferences(config.stateDir, change, clients ?? []);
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
        const [snapshot, preferences] = await Promise.all([
          cachedToday(config, mac, now),
          readTodayPreferences(config.stateDir).catch(() => null),
        ]);
        return preferences
          ? { ...snapshot, preferences }
          : { ...snapshot, unavailable: [...snapshot.unavailable, "My clients preferences"] };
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
