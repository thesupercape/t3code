// oxlint-disable effecttsgo/node-builtin-import -- Private logs need no-follow file opens and Node's native zstd.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import * as NodeZlib from "node:zlib";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

const compress = NodeUtil.promisify(NodeZlib.zstdCompress);
const decompress = NodeUtil.promisify(NodeZlib.zstdDecompress);
const zstdOptions = { params: { [NodeZlib.constants.ZSTD_c_compressionLevel]: 1 } };

const eventNames = [
  "sidebar_button",
  "section_toggle",
  "section_new_chat",
  "section_panel_open",
  "section_sort",
  "chat_open",
  "chat_switch",
  "followup_toggle",
  "window_focus",
  "window_blur",
  "search",
  "chat_change",
] as const;
const changeKinds: ReadonlySet<string> = new Set([
  "moved_section",
  "settled",
  "unsettled",
  "snoozed",
  "unsnoozed",
  "archived",
  "unarchived",
  "retitled",
]);
const actorKinds: ReadonlySet<string> = new Set(["user", "agent", "app"]);
const buttonNames: ReadonlySet<string> = new Set([
  "recent_toggle",
  "recent_chip_today_yesterday",
  "recent_chip_last_3_days",
  "recent_chip_all_unsettled",
  "recent_chip_followup",
  "recent_show_settled",
  "waiting_group",
  "spoken",
  "search_focus",
  "otis_work",
  "settings",
  "usage",
  "connect_link",
  "history_back",
  "history_forward",
  "way_back_go",
  "way_back_restore",
  "recent_chip_changes",
  "show_in_sidebar",
]);
const sortOrders: ReadonlySet<string> = new Set(["recent", "alphabetical", "manual"]);
const sources = Schema.Literals([
  "section_list",
  "recent_view",
  "waiting_group",
  "search",
  "history_nav",
  "other",
]);
const centralZone = DateTime.zoneMakeNamedUnsafe("America/Chicago");

const timestamp = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?(?:Z|[+-]\d\d:\d\d)$/u),
);
const uuid = "[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}";
const sectionIdPattern = new RegExp(`^(?:tsx:)?${uuid}$`, "iu");
const threadIdPattern = new RegExp(
  `^(?:(?:thread:|mcp:|voice:)?${uuid}(?::fork)?|thread:project:${uuid}:${uuid}|thread:import:[a-f0-9]{32}|mcp:launch:[a-f0-9]{64}|orla-main|otis-main)$`,
  "iu",
);
const dayFilePattern = /^(\d{4}-\d\d-\d\d)\.jsonl(\.zst)?$/u;

const ActivityEvent = Schema.Struct({
  ev: Schema.Literals(eventNames),
  ts: Schema.optionalKey(timestamp),
  target: Schema.optionalKey(Schema.String),
  threadId: Schema.optionalKey(Schema.String),
  toThreadId: Schema.optionalKey(Schema.String),
  fromThreadId: Schema.optionalKey(Schema.String),
  sectionId: Schema.optionalKey(Schema.String),
  sectionName: Schema.optionalKey(Schema.String),
  source: Schema.optionalKey(sources),
  collapsed: Schema.optionalKey(Schema.Boolean),
  followup: Schema.optionalKey(Schema.Boolean),
  queryLen: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 16_384 }))),
  changeKind: Schema.optionalKey(Schema.String),
  actorKind: Schema.optionalKey(Schema.String),
  actorLabel: Schema.optionalKey(Schema.String),
  fromSectionName: Schema.optionalKey(Schema.String),
  fromTitle: Schema.optionalKey(Schema.String),
  toTitle: Schema.optionalKey(Schema.String),
});
const decodeEvent = Schema.decodeUnknownOption(ActivityEvent);
const decodeStoredEvent = Schema.decodeUnknownOption(Schema.fromJsonString(ActivityEvent));
const decodeBatch = Schema.decodeUnknownOption(
  Schema.Struct({ events: Schema.Array(Schema.Unknown).check(Schema.isMaxLength(100)) }),
);

function centralTime(epochMillis: number) {
  const ts = DateTime.formatIsoOffset(
    DateTime.setZone(DateTime.makeUnsafe(epochMillis), centralZone),
  );
  return { dayCt: ts.slice(0, 10), ts };
}

function sanitizeEvent(event: typeof ActivityEvent.Type, time: ReturnType<typeof centralTime>) {
  const { ev } = event;
  const target = event.target;
  const isButton = ev === "sidebar_button";
  const isSort = ev === "section_sort";
  if (
    (isButton || isSort) &&
    (target === undefined || !(isButton ? buttonNames : sortOrders).has(target))
  ) {
    return undefined;
  }

  const sanitizeLabel = (value: string | undefined, maxLen = 120) => {
    const trimmed = value?.trim();
    return trimmed && trimmed.length <= maxLen && !/[\p{Cc}\p{Cf}]/u.test(trimmed)
      ? trimmed
      : undefined;
  };
  const isChange = ev === "chat_change";
  if (
    isChange &&
    (!event.changeKind ||
      !changeKinds.has(event.changeKind) ||
      !event.actorKind ||
      !actorKinds.has(event.actorKind))
  ) {
    return undefined;
  }

  const threadId = event.threadId ?? event.toThreadId;
  const fromThreadId = ev === "chat_switch" ? event.fromThreadId : undefined;
  const sectionId = event.sectionId;
  const validSection = sectionId !== undefined && sectionIdPattern.test(sectionId);
  const sectionName = validSection
    ? sanitizeLabel(event.sectionName)
    : isChange
      ? sanitizeLabel(event.sectionName)
      : undefined;
  const actorLabel = isChange ? sanitizeLabel(event.actorLabel, 80) : undefined;
  const fromSectionName = isChange ? sanitizeLabel(event.fromSectionName) : undefined;
  const fromTitle = isChange ? sanitizeLabel(event.fromTitle, 200) : undefined;
  const toTitle = isChange ? sanitizeLabel(event.toTitle, 200) : undefined;
  return {
    ...time,
    ev,
    ...(isButton || isSort ? { target } : {}),
    ...(threadId && threadIdPattern.test(threadId) ? { threadId } : {}),
    ...(fromThreadId && threadIdPattern.test(fromThreadId) ? { fromThreadId } : {}),
    ...(validSection ? { sectionId } : {}),
    ...(sectionName ? { sectionName } : {}),
    ...(event.source !== undefined ? { source: event.source } : {}),
    ...(ev === "section_toggle" && event.collapsed !== undefined
      ? { collapsed: event.collapsed }
      : {}),
    ...(ev === "followup_toggle" && event.followup !== undefined
      ? { followup: event.followup }
      : {}),
    ...(ev === "search" && event.queryLen !== undefined ? { queryLen: event.queryLen } : {}),
    ...(isChange
      ? {
          changeKind: event.changeKind,
          actorKind: event.actorKind,
          ...(actorLabel ? { actorLabel } : {}),
          ...(fromSectionName ? { fromSectionName } : {}),
          ...(fromTitle ? { fromTitle } : {}),
          ...(toTitle ? { toTitle } : {}),
        }
      : {}),
  };
}

function validateEvent(input: unknown, now: number) {
  const event = Option.getOrUndefined(decodeEvent(input));
  if (!event) return undefined;
  const time = event.ts === undefined ? now : Date.parse(event.ts);
  if (!Number.isFinite(time) || time < now - 24 * 60 * 60 * 1_000 || time > now + 60_000) {
    return undefined;
  }
  if (event.ts !== undefined && event.ts !== DateTime.formatIso(DateTime.makeUnsafe(time))) {
    return undefined;
  }
  return sanitizeEvent(event, centralTime(Math.min(now, time)));
}

type StoredEvent = NonNullable<ReturnType<typeof sanitizeEvent>>;

function increment(counts: Map<string, number>, key: string | undefined) {
  if (key !== undefined) counts.set(key, (counts.get(key) ?? 0) + 1);
}

function makeDaySummary(file: string, bytes: number, rawBytes: number) {
  const threads = new Set<string>();
  const sections = new Set<string>();
  const hours = new Set<number>();
  const countsByEvent = new Map<string, number>();
  const countsByButton = new Map<string, number>();
  const countsBySource = new Map<string, number>();
  let firstAtCt: string | null = null;
  let lastAtCt: string | null = null;
  let eventCount = 0;
  const compressed = file.endsWith(".zst");

  function record(events: readonly StoredEvent[]) {
    for (const event of events) {
      eventCount += 1;
      if (event.threadId) threads.add(event.threadId);
      if (event.fromThreadId) threads.add(event.fromThreadId);
      if (event.sectionId) sections.add(event.sectionId);
      hours.add(Number(event.ts.slice(11, 13)));
      increment(countsByEvent, event.ev);
      if (event.ev === "sidebar_button") increment(countsByButton, event.target);
      increment(countsBySource, event.source);
      const time = Date.parse(event.ts);
      if (firstAtCt === null || time < Date.parse(firstAtCt)) firstAtCt = event.ts;
      if (lastAtCt === null || time > Date.parse(lastAtCt)) lastAtCt = event.ts;
    }
  }

  return {
    compressed,
    record,
    append(events: readonly StoredEvent[], appendedBytes: number) {
      bytes += appendedBytes;
      rawBytes += appendedBytes;
      record(events);
    },
    value: () => ({
      file: `days/${NodePath.basename(file)}`,
      compressed,
      bytes,
      rawBytes,
      eventCount,
      firstAtCt,
      lastAtCt,
      countsByEvent: Object.fromEntries(countsByEvent),
      countsByButton: Object.fromEntries(countsByButton),
      countsBySource: Object.fromEntries(countsBySource),
      distinctThreads: threads.size,
      distinctSections: sections.size,
      sectionIds: [...sections].sort(),
      activeHoursCt: [...hours].sort((left, right) => left - right),
    }),
  };
}

function summarizeFile(file: string, bytes: number, raw: Buffer, day: string) {
  const summary = makeDaySummary(file, bytes, raw.byteLength);
  const events = raw
    .toString("utf8")
    .split("\n")
    .flatMap((line) => {
      const event = Option.getOrUndefined(decodeStoredEvent(line));
      if (!event?.ts) return [];
      const ts = Date.parse(event.ts);
      if (!Number.isFinite(ts)) return [];
      const time = centralTime(ts);
      if (time.dayCt !== day) return [];
      const safe = sanitizeEvent(event, time);
      return safe ? [safe] : [];
    });
  summary.record(events);
  return summary;
}

async function ensurePrivateDirectory(directory: string) {
  await NodeFSP.mkdir(directory, { recursive: true, mode: 0o700 });
  const stat = await NodeFSP.lstat(directory);
  if (!stat.isDirectory() || (stat.mode & 0o777) !== 0o700) {
    throw new Error("Local activity requires a private directory.");
  }
}

async function readPrivateFile(file: string) {
  const descriptor = await NodeFSP.open(
    file,
    NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW | NodeFS.constants.O_NONBLOCK,
  );
  try {
    const stat = await descriptor.stat();
    if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o777) !== 0o600) {
      throw new Error("Local activity requires private files.");
    }
    return await descriptor.readFile();
  } finally {
    await descriptor.close();
  }
}

async function readOptionalFile(file: string) {
  try {
    return await readPrivateFile(file);
  } catch (cause) {
    if (!(cause instanceof Error) || !("code" in cause) || cause.code !== "ENOENT") throw cause;
    return undefined;
  }
}

async function atomicWrite(file: string, data: Buffer | string) {
  const temporary = `${file}.${NodeCrypto.randomUUID()}.tmp`;
  try {
    await NodeFSP.writeFile(temporary, data, { flag: "wx", mode: 0o600 });
    await NodeFSP.rename(temporary, file);
  } finally {
    await NodeFSP.rm(temporary, { force: true });
  }
}

async function appendPrivateFile(file: string, data: Buffer) {
  const descriptor = await NodeFSP.open(
    file,
    NodeFS.constants.O_CREAT |
      NodeFS.constants.O_RDWR |
      NodeFS.constants.O_APPEND |
      NodeFS.constants.O_NOFOLLOW |
      NodeFS.constants.O_NONBLOCK,
    0o600,
  );
  try {
    const stat = await descriptor.stat();
    if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o777) !== 0o600) {
      throw new Error("Local activity requires private files.");
    }
    // A process stop during append can leave a partial final record.
    const tail = Buffer.alloc(1, 10);
    if (stat.size > 0) await descriptor.read(tail, 0, 1, stat.size - 1);
    const completeLines = tail[0] === 10 ? data : Buffer.concat([Buffer.from("\n"), data]);
    await descriptor.writeFile(completeLines);
    return completeLines.byteLength;
  } finally {
    await descriptor.close();
  }
}

function makeWriter(directory: string) {
  const daysDirectory = NodePath.join(directory, "days");
  const indexFile = NodePath.join(directory, "index.json");
  const index = new Map<string, ReturnType<typeof makeDaySummary>>();
  let currentDay: string | undefined;

  const writeIndex = () =>
    atomicWrite(
      indexFile,
      `${JSON.stringify(Object.fromEntries([...index].sort().map(([day, summary]) => [day, summary.value()])))}\n`,
    );

  async function rollover(today: string) {
    if (currentDay === today) return;
    await ensurePrivateDirectory(directory);
    await ensurePrivateDirectory(daysDirectory);

    // Rebuild the index from the log. This repairs an interrupted index write.
    for (const name of await NodeFSP.readdir(daysDirectory)) {
      const day = dayFilePattern.exec(name)?.[1];
      if (day === undefined || name.endsWith(".zst")) continue;
      const file = NodePath.join(daysDirectory, name);
      const raw = await readPrivateFile(file);
      if (day >= today) {
        index.set(day, summarizeFile(file, raw.byteLength, raw, day));
        continue;
      }
      const archive = `${file}.zst`;
      const existing = await readOptionalFile(archive);
      if (existing) {
        // A stop after rename can leave both copies of the same closed day.
        if (!(await decompress(existing)).equals(raw))
          throw new Error("Conflicting local activity files.");
      } else {
        await atomicWrite(archive, await compress(raw, zstdOptions));
      }
      await NodeFSP.unlink(file);
    }

    for (const name of await NodeFSP.readdir(daysDirectory)) {
      const day = dayFilePattern.exec(name)?.[1];
      if (day === undefined || !name.endsWith(".zst")) continue;
      // Closed days already indexed by this process are immutable outside late writes below.
      if (index.get(day)?.compressed) continue;
      const archive = NodePath.join(daysDirectory, name);
      const compressed = await readPrivateFile(archive);
      index.set(
        day,
        summarizeFile(archive, compressed.byteLength, await decompress(compressed), day),
      );
    }
    currentDay = today;
  }

  async function append(today: string, batches: ReadonlyMap<string, readonly StoredEvent[]>) {
    await rollover(today);

    for (const [day, events] of batches) {
      const file = NodePath.join(daysDirectory, `${day}.jsonl`);
      const lines = Buffer.from(`${events.map((event) => JSON.stringify(event)).join("\n")}\n`);
      if (day < today) {
        // A batch queued across midnight falls into the closed day's archive.
        const archive = `${file}.zst`;
        const existing = await readOptionalFile(archive);
        const raw = existing ? Buffer.concat([await decompress(existing), lines]) : lines;
        const compressed = await compress(raw, zstdOptions);
        await atomicWrite(archive, compressed);
        index.set(day, summarizeFile(archive, compressed.byteLength, raw, day));
      } else {
        const previous = index.get(day);
        index.delete(day);
        const raw = previous ? undefined : await readOptionalFile(file);
        const summary =
          previous ??
          (raw ? summarizeFile(file, raw.byteLength, raw, day) : makeDaySummary(file, 0, 0));
        const appendedBytes = await appendPrivateFile(file, lines);
        summary.append(events, appendedBytes);
        index.set(day, summary);
      }
    }
  }

  return { rollover, append, writeIndex };
}

class LocalActivityWriteError extends Schema.TaggedError<
  LocalActivityWriteError,
  { readonly brand: unique symbol }
>()("LocalActivityWriteError", { cause: Schema.Defect() }) {}

const runStorage = <A>(operation: () => Promise<A>) =>
  Effect.tryPromise({
    try: operation,
    catch: (cause) => new LocalActivityWriteError({ cause }),
  });

export class LocalActivityLog extends Context.Service<
  LocalActivityLog,
  {
    readonly enabled: boolean;
    readonly append: (input: unknown) => Effect.Effect<boolean, LocalActivityWriteError>;
  }
>()("t3/telemetry/LocalActivityLog") {}

const make = Effect.gen(function* () {
  const directory = yield* Config.option(Config.String("T3_LOCAL_ACTIVITY_DIR")).pipe(
    Effect.orElseSucceed(() => Option.none()),
    Effect.map((value) => Option.getOrUndefined(value)?.trim()),
  );
  if (!directory) {
    return LocalActivityLog.of({
      enabled: false,
      append: Effect.fn("LocalActivityLog.appendDisabled")(() => Effect.succeed(false)),
    });
  }

  const writer = makeWriter(directory);
  const lock = yield* Semaphore.make(1);
  const now = yield* Clock.currentTimeMillis;
  yield* runStorage(async () => {
    await writer.rollover(centralTime(now).dayCt);
    await writer.writeIndex();
  }).pipe(Effect.catch(() => Effect.logWarning("Could not prepare local activity storage.")));

  const append = Effect.fn("LocalActivityLog.append")(function* (input: unknown) {
    const batch = Option.getOrUndefined(decodeBatch(input));
    if (!batch) return false;
    const now = yield* Clock.currentTimeMillis;
    const batches = new Map<string, StoredEvent[]>();
    for (const candidate of batch.events) {
      const event = validateEvent(candidate, now);
      if (!event) continue;
      const events = batches.get(event.dayCt);
      if (events) events.push(event);
      else batches.set(event.dayCt, [event]);
    }
    if (batches.size === 0) return false;

    yield* lock.withPermit(
      Effect.gen(function* () {
        const writeTime = yield* Clock.currentTimeMillis;
        yield* runStorage(() => writer.append(centralTime(writeTime).dayCt, batches));
        // The log is already saved. Retry the index on the next write or on startup.
        yield* runStorage(writer.writeIndex).pipe(
          Effect.catch(() => Effect.logWarning("Could not update the local activity index.")),
        );
      }).pipe(Effect.uninterruptible),
    );
    return true;
  });

  return LocalActivityLog.of({ enabled: true, append });
});

export const layer = Layer.effect(LocalActivityLog, make);
