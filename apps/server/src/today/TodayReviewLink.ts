/* oxlint-disable effecttsgo/node-builtin-import -- Open the workstation's existing private Review URL locally. */
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { isMavisLocalHostname } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type { AuthenticatedSession } from "../auth/EnvironmentAuth.ts";
import type { ServerConfig } from "../config.ts";
import { execute } from "./TodayT3.ts";

export function openTodayReview(config: ServerConfig["Service"], session: AuthenticatedSession) {
  return Effect.promise(async () => {
    const home = NodeOS.homedir();
    if (
      session.subject !== "desktop-bootstrap" ||
      session.method === "browser-session-cookie" ||
      !isMavisLocalHostname(NodeOS.hostname()) ||
      NodeOS.userInfo().username !== "christinesmith" ||
      NodePath.resolve(config.baseDir) !== NodePath.join(home, ".t3")
    )
      return false;
    try {
      const path = NodePath.join(home, "Library/Logs/otis-pair/review-access-key");
      const key = (await NodeFSP.readFile(path, "utf8")).trim();
      if (!/^[A-Za-z0-9_-]{32,256}$/.test(key)) return false;
      await execute("/usr/bin/open", ["-g", `http://127.0.0.1:3500/${key}/v2/`]);
      return true;
    } catch {
      return false;
    }
  });
}
