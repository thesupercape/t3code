// @effect-diagnostics nodeBuiltinImport:off -- This adapter identifies the private workstation and runs fixed read-only commands.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type { TodayReviewAnswer, TodayReviewResult, TodaySnapshot } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as EffectSchedule from "effect/Schedule";
import * as Stream from "effect/Stream";
import type { ServerConfig } from "../config.ts";
import type { AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import { readBackground, type TodaySource } from "./TodayBackground.ts";
import { answerReview, readReview } from "./TodayReview.ts";
import { execute, readT3, todayQuery as remoteQuery } from "./TodayT3.ts";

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
  const sources: [string, Promise<TodaySource>][] = [
    [
      mac,
      readT3(
        (sql) => execute("/usr/bin/sqlite3", ["-readonly", config.dbPath], sql),
        { name: mac, environmentId, webOrigin: mac === "Elora" ? ELORA : MILLIE },
        now,
      ).then((entries) => ({ entries, unavailable: [] })),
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
            remoteQuery,
          );
          const newline = response.indexOf("\n");
          const peer = response.slice(0, newline).trim();
          if (!/^[a-z0-9:_-]{1,128}$/i.test(peer)) throw new Error("Millie unavailable");
          const entries = await readT3(
            async () => response.slice(newline + 1),
            { name: "Millie", environmentId: peer, webOrigin: MILLIE },
            now,
            true,
          );
          return { entries, unavailable: [] };
        })(),
      ],
      ["background work", readBackground()],
      ["Dragon Review", readReview()],
    );
  }
  const settled = await Promise.allSettled(sources.map(([, source]) => source));
  const entries: TodaySnapshot["entries"][number][] = [];
  const unavailable: string[] = [];
  settled.forEach((result, i) => {
    if (result.status === "fulfilled") {
      entries.push(...result.value.entries);
      unavailable.push(...result.value.unavailable);
    } else {
      unavailable.push(sources[i]![0]);
    }
  });
  if (mac === "Millie" && liveHome) unavailable.push("Elora", "Dragon Review", "background work");
  return { entries, unavailable };
}

function todayUser(session: AuthenticatedSession) {
  return (
    session.subject === "desktop-bootstrap" ||
    session.subject === "one-time-token" ||
    session.subject === "cloud-connect" ||
    session.method === "browser-session-cookie"
  );
}

export function saveTodayReview(
  config: ServerConfig["Service"],
  session: AuthenticatedSession,
  input: TodayReviewAnswer,
) {
  return Effect.promise(async (): Promise<TodayReviewResult> => {
    if (
      !todayUser(session) ||
      todayMachine() !== "Elora" ||
      NodePath.resolve(config.baseDir) !== NodePath.join(NodeOS.homedir(), ".t3")
    )
      return "unavailable";
    const result = await answerReview(input);
    if (result === "saved" || result === "changed") todayByHome.delete(config.dbPath);
    return result;
  });
}

export function todayView(config: ServerConfig["Service"], session: AuthenticatedSession) {
  if (!todayUser(session))
    return Stream.succeed({ entries: [], unavailable: ["this view"] } satisfies TodaySnapshot);
  const snapshots = Stream.fromEffectRepeat(
    Effect.flatMap(Clock.currentTimeMillis, (now) =>
      Effect.promise(async (): Promise<TodaySnapshot> => {
        const mac = todayMachine();
        if (!mac) return { entries: [], unavailable: ["this Mac"] };
        let cached = todayByHome.get(config.dbPath);
        if (!cached || now - cached.at >= 30_000) {
          cached = {
            at: now,
            snapshot: gatherToday(config, mac, now).catch(() => ({
              entries: [],
              unavailable: [mac],
            })),
          };
          todayByHome.set(config.dbPath, cached);
        }
        return cached.snapshot;
      }),
    ),
  ).pipe(Stream.schedule(EffectSchedule.spaced("30 seconds")));
  return session.subject === "desktop-bootstrap"
    ? Stream.unwrap(Effect.logInfo("Desktop opened Today").pipe(Effect.as(snapshots)))
    : snapshots;
}
