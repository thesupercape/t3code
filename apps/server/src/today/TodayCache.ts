/* oxlint-disable effecttsgo/node-builtin-import -- Persists Today's last good snapshot and per-source slices per workstation home/day for instant open. */
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type { TodaySnapshot } from "@t3tools/contracts";

const CACHE_VERSION = 2;
const CACHE_FILENAME = "today-snapshot-cache.json";

export type CachedSourceKey = "local" | "millie" | "background" | "review";

export interface StoredTodayCache {
  readonly version: number;
  readonly day: string;
  readonly updatedAt: number;
  readonly snapshot: TodaySnapshot;
  readonly sourceSlices?: Partial<Record<CachedSourceKey, TodaySnapshot>> | undefined;
}

export function todayCachePath(stateDir: string): string {
  return NodePath.join(stateDir, CACHE_FILENAME);
}

export async function readTodayCache(
  stateDir: string,
  day: string,
): Promise<{
  readonly snapshot: TodaySnapshot;
  readonly updatedAt: number;
  readonly sourceSlices: Partial<Record<CachedSourceKey, TodaySnapshot>>;
} | null> {
  try {
    const raw = await NodeFSP.readFile(todayCachePath(stateDir), "utf8");
    const parsed = JSON.parse(raw) as Partial<StoredTodayCache> | null;
    if (
      !parsed ||
      (parsed.version !== CACHE_VERSION && parsed.version !== 1) ||
      parsed.day !== day ||
      typeof parsed.updatedAt !== "number" ||
      !Number.isFinite(parsed.updatedAt) ||
      !parsed.snapshot ||
      typeof parsed.snapshot !== "object" ||
      !Array.isArray(parsed.snapshot.entries) ||
      !Array.isArray(parsed.snapshot.unavailable)
    ) {
      return null;
    }
    const sourceSlices: Partial<Record<CachedSourceKey, TodaySnapshot>> = {};
    if (parsed.sourceSlices && typeof parsed.sourceSlices === "object") {
      for (const key of ["local", "millie", "background", "review"] as const) {
        const slice = parsed.sourceSlices[key];
        if (slice && Array.isArray(slice.entries) && Array.isArray(slice.unavailable)) {
          sourceSlices[key] = slice;
        }
      }
    }
    return {
      updatedAt: parsed.updatedAt,
      snapshot: {
        ...parsed.snapshot,
        updatedAt: parsed.updatedAt,
        refreshing: false,
      },
      sourceSlices,
    };
  } catch {
    return null;
  }
}

export async function writeTodayCache(
  stateDir: string,
  day: string,
  updatedAt: number,
  snapshot: TodaySnapshot,
  sourceSlices?: Partial<Record<CachedSourceKey, TodaySnapshot>>,
): Promise<void> {
  const target = todayCachePath(stateDir);
  const temp = `${target}.${process.pid}.${NodeCrypto.randomBytes(6).toString("hex")}.tmp`;
  const payload: StoredTodayCache = {
    version: CACHE_VERSION,
    day,
    updatedAt,
    snapshot: {
      ...snapshot,
      updatedAt,
      refreshing: false,
    },
    ...(sourceSlices ? { sourceSlices } : {}),
  };
  try {
    await NodeFSP.mkdir(stateDir, { recursive: true, mode: 0o700 });
    await NodeFSP.writeFile(temp, JSON.stringify(payload), { encoding: "utf8", mode: 0o600 });
    await NodeFSP.rename(temp, target);
  } catch {
    await NodeFSP.unlink(temp).catch(() => {});
  }
}
