import type { ProviderInstanceConfig, ServerSettings, UsageProviderKind } from "@t3tools/contracts";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  providerInstanceConfigEnabledFlag,
  resolveProviderInstanceEnabled,
} from "@t3tools/contracts";
import type { ProviderDriver } from "@t3tools/provider-core/server/driver";
import { expandHomePath } from "@t3tools/provider-core/server/pathExpansion";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import type { ProviderUsageInstance, ProviderUsageScan } from "@t3tools/provider-core/server/usage";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";

import * as ServerConfig from "../config.ts";
import { BUILT_IN_USAGE_DRIVERS, type BuiltInUsageReadersEnv } from "../provider/builtInDrivers.ts";
import { grokUsageFormat } from "./grokTranscriptUsage.ts";
import {
  listTranscriptFiles,
  readTranscriptRecords as readProviderTranscriptRecords,
  readDirectoryVolumeId,
} from "./usageProviderTranscriptReader.ts";
import {
  decodeScanCache,
  dedupeWithinFile,
  LEGACY_SCAN_CACHE_FILE_NAMES,
  makeScanCacheWriter,
  pruneScanCache,
  SCAN_CACHE_FILE_NAME,
  type CachedFile,
} from "./usageProviderScanCache.ts";

export const hasUsageAccess = (instance: ProviderInstanceConfig): boolean =>
  instance.usageAccess === "allowed" && resolveProviderInstanceEnabled(instance);

// Codex and Claude retain the fork's bounded, resumable scanner and native attribution.
const readers = BUILT_IN_USAGE_DRIVERS.filter(
  (driver) => driver.usage !== undefined && !["codex", "claude"].includes(driver.usage.provider),
);

export const makeProviderUsageReader = Effect.gen(function* () {
  const hostEnvironment = yield* HostProcess.Environment;
  const home = yield* HostProcess.HomeDirectory;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const context = yield* Effect.context<BuiltInUsageReadersEnv>();
  const formats = new Map(
    BUILT_IN_USAGE_DRIVERS.flatMap((driver) =>
      driver.usage?.kind === "transcripts"
        ? [[driver.usage.provider, driver.usage.format] as const]
        : [],
    ),
  );
  formats.set("grok", grokUsageFormat);
  const cachePath = path.join(config.stateDir, "usage-provider-scan-cache.json");
  const readCache = (filePath: string) =>
    fileSystem.readFileString(filePath).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))),
      Effect.orElseSucceed(() => null),
    );
  let document = yield* readCache(cachePath);
  for (const name of [SCAN_CACHE_FILE_NAME, ...LEGACY_SCAN_CACHE_FILE_NAMES]) {
    if (document !== null) break;
    document = yield* readCache(path.join(config.stateDir, name));
  }
  const transcripts = decodeScanCache(document, formats);
  const decodeSources = Schema.decodeUnknownOption(
    Schema.Struct({
      sources: Schema.Record(
        Schema.String,
        Schema.Struct({ dir: Schema.String, volumeId: Schema.String }),
      ),
    }),
  );
  const previousSources = decodeSources(document);
  const sourceCache = new Map(
    Option.isSome(previousSources) ? Object.entries(previousSources.value.sources) : [],
  );
  const encodeCache = makeScanCacheWriter();
  let dirty = false;
  const persistLock = yield* Semaphore.make(1);
  const persist = persistLock.withPermits(1)(
    Effect.gen(function* () {
      if (!dirty) return;
      dirty = false;
      yield* writeFileStringAtomically({
        filePath: cachePath,
        contents: encodeCache(transcripts, { sources: Object.fromEntries(sourceCache) }),
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.provideService(Path.Path, path),
        Effect.onExit((exit) =>
          Effect.sync(() => {
            if (exit._tag === "Failure") dirty = true;
          }),
        ),
        Effect.ignore,
      );
    }),
  );
  const instancesFor = Effect.fnUntraced(function* <Config>(
    driver: ProviderDriver<Config, unknown, unknown>,
    settings: ServerSettings,
  ) {
    const entries = Object.entries(settings.providerInstances).filter(
      ([, instance]) => instance.driver === driver.driverKind && hasUsageAccess(instance),
    );
    const decode = Schema.decodeUnknownOption(driver.configSchema);
    return yield* Effect.forEach(
      entries,
      Effect.fnUntraced(function* ([instanceId, instance]) {
        return {
          instanceId: ProviderInstanceId.make(instanceId),
          config: Option.getOrUndefined(decode(instance.config ?? {})),
          environment: yield* mergeProviderInstanceEnvironment(
            instance.environment,
            hostEnvironment,
          ),
          configured: true,
        } satisfies ProviderUsageInstance<Config>;
      }),
    );
  });

  const retiredGrokReader = {
    kind: "transcripts",
    provider: "grok",
    format: grokUsageFormat,
  } as const;
  const grokDirectories = (settings: ServerSettings) =>
    Effect.forEach(
      Object.values(settings.providerInstances).filter((instance) => {
        const configEnabled = providerInstanceConfigEnabledFlag(instance.config);
        return (
          instance.driver === ProviderDriverKind.make("grok") &&
          instance.usageAccess === "allowed" &&
          instance.enabled !== false &&
          configEnabled !== false &&
          (instance.enabled === true || configEnabled === true)
        );
      }),
      Effect.fnUntraced(function* (instance) {
        const environment = yield* mergeProviderInstanceEnvironment(
          instance.environment?.filter(({ name }) => name.toUpperCase() === "GROK_HOME"),
          hostEnvironment,
        );
        return {
          dir: path.resolve(
            expandHomePath(environment.GROK_HOME?.trim() || path.join(home, ".grok"), home),
            "sessions",
          ),
          fileName: "updates.jsonl",
        };
      }),
    );

  return Effect.fn("UsageService.readProviderUsage")(function* (input: {
    readonly settings: ServerSettings;
    readonly windowStartMs: number;
    readonly window: { readonly sinceTimeMs: number; readonly untilTimeMs: number };
    readonly retentionCutoffMs: number;
    readonly awaitRefresh: boolean;
    readonly maxStaleMs?: number;
    readonly providers?: readonly UsageProviderKind[];
  }) {
    const result = yield* Effect.forEach(
      [...readers, null],
      Effect.fnUntraced(function* (driver) {
        const reader = driver === null ? retiredGrokReader : driver.usage;
        if (
          reader === undefined ||
          (input.providers !== undefined && !input.providers.includes(reader.provider))
        )
          return [];
        const instances = driver === null ? [] : yield* instancesFor(driver, input.settings);
        if (driver !== null && instances.length === 0) return [];
        let sources: readonly (ProviderUsageScan & { readonly malformedRecords?: number })[];
        if (reader.kind === "scan") {
          sources = yield* reader.scan({ ...input, instances, stateDir: config.stateDir });
        } else {
          const listed: ReadonlyArray<{
            readonly dir: string;
            readonly fileName?: string;
            readonly refreshing?: true;
          }> =
            "directories" in reader
              ? (yield* Effect.forEach(instances, (instance) =>
                  reader.directories(instance, { awaitRefresh: input.awaitRefresh }),
                )).flat()
              : yield* grokDirectories(input.settings);
          const directories = yield* Effect.forEach(
            listed.filter((directory) => !directory.refreshing),
            (directory) =>
              fileSystem.realPath(directory.dir).pipe(
                Effect.orElseSucceed(
                  () =>
                    sourceCache.get(`${reader.provider}\0${directory.dir}`)?.dir ?? directory.dir,
                ),
                Effect.map((dir) => {
                  const sourceKey = `${reader.provider}\0${directory.dir}`;
                  const previous = sourceCache.get(sourceKey);
                  if (dir !== directory.dir && previous?.dir !== dir) {
                    sourceCache.set(sourceKey, { dir, volumeId: previous?.volumeId ?? "" });
                    dirty = true;
                  }
                  return { ...directory, dir };
                }),
              ),
          );
          const seen = new Set<string>();
          sources = yield* Effect.forEach(
            directories.filter(({ dir }) => {
              if (seen.has(dir)) return false;
              seen.add(dir);
              return true;
            }),
            Effect.fnUntraced(function* ({ dir, fileName }) {
              const exists = yield* fileSystem.exists(dir).pipe(Effect.orElseSucceed(() => false));
              const sourceKey = `${reader.provider}\0${dir}`;
              const previousSource = sourceCache.get(sourceKey);
              const currentVolumeId = yield* Effect.promise(() => readDirectoryVolumeId(dir));
              const volumeId = previousSource?.volumeId || currentVolumeId;
              if (previousSource?.dir !== dir || previousSource.volumeId !== volumeId) {
                sourceCache.set(sourceKey, { dir, volumeId });
                dirty = true;
              }
              const retained = [...transcripts].filter(([filePath, file]) => {
                const relative = path.relative(dir, filePath);
                return (
                  file.provider === reader.provider &&
                  file.mtimeMs >= input.windowStartMs &&
                  relative !== ".." &&
                  !relative.startsWith(".." + path.sep) &&
                  !path.isAbsolute(relative)
                );
              });
              if (!exists && retained.length === 0) return { dir, volumeId, files: null };
              const listing = exists
                ? yield* Effect.promise(() =>
                    listTranscriptFiles(
                      [dir],
                      input.windowStartMs,
                      fileName === undefined ? undefined : { fileName },
                    ),
                  )
                : { files: [], failedPaths: 0 };
              const files = [
                ...new Map([
                  ...retained.map(
                    ([filePath, entry]) =>
                      [
                        filePath,
                        { path: filePath, size: entry.size, mtimeMs: entry.mtimeMs },
                      ] as const,
                  ),
                  ...listing.files.map((file) => [file.path, file] as const),
                ]).values(),
              ];
              const parsed = yield* Effect.forEach(
                files,
                (file) =>
                  Effect.promise(async () => ({
                    path: file.path,
                    parsed: await (async () => {
                      const cached = transcripts.get(file.path);
                      if (
                        cached?.provider === reader.provider &&
                        cached.size === file.size &&
                        cached.mtimeMs === file.mtimeMs
                      )
                        return cached;
                      const parsed = await readProviderTranscriptRecords(
                        file.path,
                        reader.format,
                        cached?.provider === reader.provider && file.size > cached.size
                          ? cached.position
                          : undefined,
                      );
                      if (parsed === null)
                        return cached?.provider !== reader.provider
                          ? null
                          : { ...cached, failed: true };
                      const records =
                        parsed.resumed && cached !== undefined
                          ? [...cached.records, ...parsed.records]
                          : parsed.records;
                      const entry: CachedFile = {
                        size: file.size,
                        mtimeMs: file.mtimeMs,
                        provider: reader.provider,
                        records: dedupeWithinFile(records),
                        tailRecords: parsed.tailRecords,
                        malformedRecords: parsed.malformedRecords,
                        position: parsed.position,
                      };
                      transcripts.set(file.path, entry);
                      dirty = true;
                      return entry;
                    })(),
                  })),
                { concurrency: 4 },
              );
              const failed =
                listing.failedPaths +
                parsed.filter((file) => file.parsed === null || "failed" in file.parsed).length;
              const malformedRecords = parsed.reduce(
                (sum, file) =>
                  sum +
                  (file.parsed?.malformedRecords.filter(
                    (time) => time >= input.window.sinceTimeMs && time < input.window.untilTimeMs,
                  ).length ?? 0),
                0,
              );
              return {
                dir,
                volumeId,
                malformedRecords,
                files: parsed.flatMap((file) =>
                  file.parsed === null
                    ? []
                    : [
                        {
                          path: file.path,
                          records: dedupeWithinFile([
                            ...file.parsed.records,
                            ...file.parsed.tailRecords,
                          ]),
                        },
                      ],
                ),
                ...(!exists || failed > 0 || malformedRecords > 0
                  ? {
                      status: "partial" as const,
                      message: !exists
                        ? "Transcript directory is unavailable; retained cached usage is included."
                        : `${failed} unreadable transcript paths; ${malformedRecords} malformed or inconsistent usage records.`,
                    }
                  : {}),
              } satisfies ProviderUsageScan & { readonly malformedRecords: number };
            }),
          );
          sources = [
            ...sources,
            ...listed
              .filter((directory) => directory.refreshing)
              .map(({ dir }) => ({
                dir,
                files: [],
                refreshing: true as const,
              })),
          ];
        }
        return sources.map((source) => ({
          ...source,
          provider: reader.provider,
          localDirectory: reader.kind === "transcripts",
          malformedRecords:
            "malformedRecords" in source && typeof source.malformedRecords === "number"
              ? source.malformedRecords
              : 0,
        }));
      }),
      { concurrency: "unbounded" },
    ).pipe(
      Effect.map((sources) => sources.flat()),
      Effect.provideContext(context),
    );
    if (pruneScanCache(transcripts, input.retentionCutoffMs) > 0) dirty = true;
    yield* persist;
    return result;
  });
});
