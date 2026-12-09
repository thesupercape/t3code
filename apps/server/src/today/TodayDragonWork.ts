// @effect-diagnostics globalFetch:off nodeBuiltinImport:off -- The private Desk sources are local to Elora.
import * as NodeCrypto from "node:crypto";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as DateTime from "effect/DateTime";
import { execute } from "./TodayT3.ts";

export type DragonReceipt = readonly [id: string, at: string];

type DeskRow = Record<string, unknown>;
type DeskWork = {
  answers?: readonly DragonReceipt[];
  finished?: readonly DragonReceipt[];
};

const unavailable = () => new Error("Desk work unavailable");

function deskRow(value: unknown): DeskRow {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw unavailable();
  return value as DeskRow;
}

function deskRows(value: unknown): DeskRow[] {
  if (!Array.isArray(value)) throw unavailable();
  return value.map(deskRow);
}

function deskResult(output: string): unknown {
  const result = deskRow(JSON.parse(output));
  if (result.ok !== true) throw unavailable();
  return result.result;
}

function stamp(value: unknown, now: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const at = Date.parse(value);
  if (!Number.isFinite(at) || at > now) return undefined;
  return DateTime.formatIso(DateTime.makeUnsafe(at));
}

function hasChoice(row: DeskRow): boolean {
  return typeof row.choice === "string" && row.choice.trim() !== "" && row.choice !== "withdrawn";
}

export function dragonAnswerReceipts(source: unknown, now: number): readonly DragonReceipt[] {
  const data = deskRow(source);
  const answers = new Map<string, string>();
  for (const row of [
    ...deskRows(data.history),
    ...Object.values(deskRow(data.cards)).map(deskRow),
  ]) {
    if (typeof row.card !== "string" || !row.card || !hasChoice(row)) continue;
    const at = stamp(row.saved, now);
    if (!at) continue;
    const id = `desk-answer:${row.card}`;
    const previous = answers.get(id);
    if (!previous || previous > at) answers.set(id, at);
  }
  return [...answers];
}

export function dragonFinishedReceipts(
  answers: unknown,
  actedTimes: unknown,
  daily: unknown,
  now: number,
): readonly DragonReceipt[] {
  const acted = deskRow(actedTimes);
  const finished = new Map<string, string>();
  for (const row of deskRows(answers)) {
    if (
      typeof row.card !== "string" ||
      !row.card ||
      typeof row.saved !== "string" ||
      !hasChoice(row) ||
      !row.acted
    ) {
      continue;
    }
    // Imported result notes include approvals, questions and blockers. Only "already done"
    // represents verified completed work in those structured receipts.
    if (row.receipt && deskRow(row.receipt).disposition !== "already done") continue;
    const note = deskRow(row.acted);
    if (
      typeof note.who !== "string" ||
      !note.who.trim() ||
      typeof note.what !== "string" ||
      !note.what.trim()
    ) {
      continue;
    }
    const timestamp = acted[row.card + "@" + row.saved];
    if (typeof timestamp !== "string" || !Number.isFinite(Date.parse(timestamp)))
      throw unavailable();
    const at = stamp(timestamp, now);
    if (!at) continue;
    const id = `desk-acted:${row.card}`;
    const previous = finished.get(id);
    if (!previous || previous > at) finished.set(id, at);
  }
  for (const [key, value] of Object.entries(deskRow(deskRow(daily).checked))) {
    const at = stamp(deskRow(value).at, now);
    if (!at) continue;
    // The daily item's stable key contains its wording. Store only its digest in the collection.
    const id = NodeCrypto.createHash("sha256").update(key).digest("hex");
    finished.set(`desk-daily:${id}`, at);
  }
  return [...finished];
}

async function readAnswerReceipts(now: number) {
  // Dragon Review and Connect share this feed, including its saved answer history.
  const response = await fetch("http://127.0.0.1:3499/v2/answers", {
    signal: AbortSignal.timeout(6_000),
  });
  if (!response.ok) throw unavailable();
  return dragonAnswerReceipts(await response.json(), now);
}

async function readFinishedReceipts(now: number) {
  const directory = NodePath.join(
    NodeOS.homedir(),
    "Codex_Workroom",
    "Automation_Harnesses",
    "fix_review",
  );
  const desk = NodePath.join(directory, "desk");
  // `desk answers` confirms the current revision and acted note. The same Desk projection
  // can expose the timestamp of that note, which the command output omits.
  const [answers, acted, daily] = await Promise.all([
    execute("/usr/bin/python3", ["-B", desk, "answers"]),
    execute("/usr/bin/python3", [
      "-B",
      "-c",
      `
import json
from pathlib import Path
import sys
sys.path.insert(0, sys.argv[1])
from desk_store import projection
acted = projection(Path.home(), acted_times=True).get("acted", {})
print(json.dumps({key: value["at"] for key, value in acted.items()}))
`,
      directory,
    ]),
    execute("/usr/bin/python3", ["-B", desk, "daily"]),
  ]);
  return dragonFinishedReceipts(deskResult(answers), JSON.parse(acted), deskResult(daily), now);
}

export async function readDragonDesk(now: number): Promise<DeskWork> {
  const [answers, finished] = await Promise.allSettled([
    readAnswerReceipts(now),
    readFinishedReceipts(now),
  ]);
  if (answers.status === "rejected" && finished.status === "rejected") throw unavailable();
  return {
    ...(answers.status === "fulfilled" && { answers: answers.value }),
    ...(finished.status === "fulfilled" && { finished: finished.value }),
  };
}
