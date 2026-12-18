// oxlint-disable effecttsgo/node-builtin-import -- Builds a disposable T3 database to prove linking never changes chats.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";
import { expect, it } from "@effect/vitest";
import type { ConnectClientDirectory, ProjectSection } from "@t3tools/contracts";
import {
  CHAT_WORK_KIND,
  chatWorkId,
  linkChatsToTriage,
  planChatTriageLinks,
  type ChatLinkInput,
  type ChatLinkLoop,
  type ChatLinkThread,
  writeChatLinks,
} from "./TodayChatLinks.ts";
import { execute } from "./TodayT3.ts";

const at = "2026-12-17T18:00:00+00:00";
const sections = [
  { id: "s-ita", name: "HT ITA IT Ally", collapsed: false },
  { id: "s-rh", name: "Right Hand", collapsed: false },
] as unknown as ProjectSection[];
const directory: ConnectClientDirectory = [
  { code: "ITA", name: "IT Ally, LLC" },
  { code: "GCM", name: "Gottcha Covered MFG LLC" },
] as unknown as ConnectClientDirectory;

function chat(over: Partial<ChatLinkThread> = {}): ChatLinkThread {
  return {
    id: "t-1",
    projectId: "p-1",
    sectionId: "s-ita",
    title: "ITA inbox follow-up",
    createdBy: "user",
    creationSource: "web",
    lineage: null,
    delegated: false,
    tags: [],
    firstUserText: "Can you check the ITA inbox?",
    latestUserAt: "2026-12-17T17:00:00.000Z",
    ...over,
  };
}

function input(threads: ChatLinkThread[], loops: ChatLinkLoop[] = []): ChatLinkInput {
  return { at, threads, loops, directory, scheduled: [], projects: [{ id: "p-1", sections }] };
}

it("links a new work chat to its client as active work", () => {
  const ops = planChatTriageLinks(input([chat()]));
  expect(ops).toHaveLength(1);
  expect(ops[0]).toMatchObject({
    op: "create",
    id: chatWorkId("t-1", "ITA"),
    threadId: "t-1",
    clientCode: "ITA",
  });
});

it("finds the client a chat names and files unnamed firm-section work under the firm", () => {
  const named = chat({
    id: "t-2",
    sectionId: "s-rh",
    title: "Payment matching call",
    firstUserText: "Set up the call with Gottcha Covered MFG about payments",
  });
  const vague = chat({
    id: "t-3",
    sectionId: "s-rh",
    title: "Timesheet catch-up",
    firstUserText: "hi",
  });
  const ops = planChatTriageLinks(input([named, vague]));
  expect(ops.find((op) => op.threadId === "t-2")).toMatchObject({
    op: "create",
    clientCode: "GCM",
  });
  expect(ops.find((op) => op.threadId === "t-3")).toMatchObject({
    op: "create",
    clientCode: "",
    clientName: "Right Hand",
  });
});

it("files chats by Connect's client names, else by topic section, and leaves app work out", () => {
  const book = {
    clients: [
      { id: 161, codes: ["CSTD"], names: ["CST Development LLC"] },
      { id: 137, codes: ["HT NT MG"], names: ["Macklyn Group"] },
      { id: 82, codes: ["HT"], names: ["Hartlaub"] },
      { id: 162, codes: ["RSQ INTERNAL"], names: [null] },
    ],
    aliases: [
      { code: "MG", id: 137 },
      { code: "HTA", id: 82 },
      { code: "RSQ", id: 162 },
    ],
    loopClients: [{ code: "TADAH", name: "Ta-Dah! Cleaning Services, LLC" }],
  };
  const named = (title: string, sectionId = "s-rh") =>
    chat({ id: title, sectionId, title: "12/16 " + title, firstUserText: "Where are we?" });
  const chats = [
    named("Ta Dah Cleaning sales tax status"),
    named("MG QBO Migration Review"),
    named("December HTA T&M invoices"),
    named("Timesheet catch-up"),
    named("Suspicious bookkeeping referral"),
    named("T3 bookmark overlaps text"),
    named("Quote for a new prospect", "s-prospects"),
  ];
  const ops = planChatTriageLinks({
    ...input(chats),
    frontdeskClients: book,
    projects: [
      { id: "p-1", sections: [...sections, { id: "s-prospects", name: "HTA Prospects" }] },
    ] as unknown as ChatLinkInput["projects"],
  });
  const codeOf = (title: string) => {
    const op = ops.find((o) => o.threadId === title);
    return op?.op === "create" ? op.clientCode || "@" + op.clientName : undefined;
  };
  expect(chats.map((c) => codeOf(c.id))).toEqual([
    "TADAH",
    "MG",
    "HTA",
    "@Right Hand",
    "@HTA Prospects",
    undefined,
    "@HTA Prospects",
  ]);
});

it("links a chat started from a triage item to that item instead of adding one", () => {
  const started = chat({
    firstUserText:
      "Please help me work through this triage item.\nClient: IT Ally, LLC\n- Guardian vendor form and W-9",
  });
  const item: ChatLinkLoop = {
    id: "loop-9",
    status: "watching",
    clientCode: "ITA",
    clientName: "IT Ally, LLC",
    ownerThreadId: "",
    workKind: "reply",
    title: "Guardian vendor form and W-9",
    updatedAt: "2026-12-16T12:00:00+00:00",
  };
  expect(planChatTriageLinks(input([started], [item]))).toEqual([
    expect.objectContaining({ op: "link", loopId: "loop-9", threadId: "t-1" }),
  ]);
});

it("closes its own item when the chat is settled and never reopens a manual close", () => {
  const own = (over: Partial<ChatLinkLoop>): ChatLinkLoop => ({
    id: chatWorkId("t-1", "ITA"),
    status: "watching",
    clientCode: "ITA",
    clientName: "IT Ally, LLC",
    ownerThreadId: "t-1",
    workKind: CHAT_WORK_KIND,
    title: "ITA inbox follow-up",
    updatedAt: "2026-12-17T17:00:00+00:00",
    ...over,
  });
  // Settled chats are not in the open list.
  expect(planChatTriageLinks(input([], [own({})]))).toEqual([
    expect.objectContaining({ op: "park", threadId: "t-1" }),
  ]);
  expect(
    planChatTriageLinks(input([chat()], [own({ status: "parked", autoParked: false })])),
  ).toEqual([]);
});

it("reads T3 without changing any chat, section, order or settle state", async () => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "chat-links-"));
  try {
    const t3Db = NodePath.join(dir, "state.sqlite");
    const db = new NodeSqlite.DatabaseSync(t3Db);
    db.exec(`
      CREATE TABLE projection_projects (project_id TEXT, sections_json TEXT, deleted_at TEXT, archived_at TEXT);
      CREATE TABLE scheduled_tasks (thread_id TEXT);
      CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT, project_id TEXT, title TEXT,
        payload_json TEXT, deleted_at TEXT, archived_at TEXT);
      CREATE TABLE orchestration_v2_projection_messages (message_id TEXT, thread_id TEXT, role TEXT,
        payload_json TEXT, created_at TEXT);`);
    db.prepare("INSERT INTO projection_projects VALUES ('p-1', ?, NULL, NULL)").run(
      JSON.stringify(sections),
    );
    db.prepare(
      "INSERT INTO orchestration_v2_projection_threads VALUES ('t-1', 'p-1', 'ITA inbox follow-up', ?, NULL, NULL)",
    ).run(JSON.stringify({ sectionId: "s-ita", createdBy: "user", creationSource: "web" }));
    db.prepare(
      "INSERT INTO orchestration_v2_projection_messages VALUES ('m-1', 't-1', 'user', ?, '2026-12-17T17:00:00.000Z')",
    ).run(JSON.stringify({ text: "Check the ITA inbox" }));
    db.close();
    const fd = NodePath.join(dir, "frontdesk.sqlite");
    const fdb = new NodeSqlite.DatabaseSync(fd);
    fdb.exec(`CREATE TABLE orla_loops (id TEXT, status TEXT, client_code TEXT, client_name TEXT,
      owner_thread_id TEXT, work_kind TEXT, title TEXT, updated_at TEXT, decision TEXT, summary TEXT);`);
    fdb.close();
    const hash = () =>
      NodeCrypto.createHash("sha256").update(NodeFS.readFileSync(t3Db)).digest("hex");
    const before = hash();
    const calls: string[][] = [];
    const run: typeof execute = (command, args, ...rest) => {
      calls.push([command, ...args.slice(0, 2)]);
      if (command === "/usr/bin/python3") return Promise.resolve('{"applied":["x"],"skipped":[]}');
      return execute(command, args, ...rest);
    };
    const { ops } = await linkChatsToTriage(
      { t3Db, frontdeskDb: fd },
      () => Promise.resolve(directory),
      Date.parse(at),
      run,
    );
    expect(ops).toEqual([
      expect.objectContaining({ op: "create", threadId: "t-1", clientCode: "ITA" }),
    ]);
    expect(hash()).toBe(before);
    // T3 is only ever opened read-only; the one write goes to Connect.
    expect(calls.filter((c) => c.includes(t3Db))).toEqual([
      ["/usr/bin/sqlite3", "-readonly", t3Db],
    ]);
    expect(calls.filter((c) => c[0] === "/usr/bin/python3")).toHaveLength(1);
  } finally {
    NodeFS.rmSync(dir, { recursive: true, force: true });
  }
});

const frontDesk = "Codex_Workroom/Projects/FrontDesk";
const source = NodePath.join(NodeOS.homedir(), frontDesk);

it.runIf(NodeFS.existsSync(NodePath.join(source, "orla_loops.py")))(
  "writes chat items through Connect and skips any item changed since it was read",
  async ({ onTestFinished }) => {
    const home = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "chat-links-"));
    onTestFinished(() => NodeFS.rmSync(home, { recursive: true, force: true }));
    const root = NodePath.join(home, frontDesk);
    NodeFS.mkdirSync(NodePath.join(root, "var"), { recursive: true });
    for (const file of ["orla_loops.py", "orla_definitions.py"]) {
      NodeFS.copyFileSync(NodePath.join(source, file), NodePath.join(root, file));
    }
    const run: typeof execute = (file, args, input) =>
      execute("/usr/bin/env", ["-i", `HOME=${home}`, file, ...args], input, 30000);
    await run("/usr/bin/python3", [
      "-I",
      "-B",
      "-c",
      `import sqlite3, sys
from pathlib import Path
root = Path.home() / "${frontDesk}"
sys.path.insert(0, str(root))
import orla_loops
orla_loops.initialize(sqlite3.connect(root / "var/frontdesk.db"))`,
    ]);
    const [create] = planChatTriageLinks(input([chat()]));
    if (create?.op !== "create") throw new Error("expected a new item");
    expect(await writeChatLinks([create], at, run)).toEqual({
      applied: [create.id],
      skipped: [],
    });
    const db = new NodeSqlite.DatabaseSync(NodePath.join(root, "var/frontdesk.db"));
    onTestFinished(() => db.close());
    const row = () =>
      db.prepare("select * from orla_loops where id=?").get(create.id) as Record<string, string>;
    expect(row()).toMatchObject({
      status: "watching",
      owner: "Orla",
      owner_thread_id: "t-1",
      client_code: "ITA",
      work_kind: CHAT_WORK_KIND,
      updated_at: at,
    });
    const park = {
      op: "park",
      loopId: create.id,
      threadId: "t-1",
      reason: "chat settled",
    } as const;
    expect(
      await writeChatLinks([{ ...park, expectedUpdatedAt: "2026-01-01T00:00:00+00:00" }], at, run),
    ).toMatchObject({ applied: [] });
    expect(row().status).toBe("watching");
    await writeChatLinks([{ ...park, expectedUpdatedAt: at }], at, run);
    expect(row()).toMatchObject({ status: "parked", updated_at: at });
  },
);

it("does not recreate a merged review for an open chat until the next request", () => {
  const folded = {
    id: "chat-1",
    status: "parked",
    workKind: "review",
    clientCode: "ITA",
    clientName: "IT Ally",
    ownerThreadId: "t-1",
    title: "Invoice",
    updatedAt: at,
    foldedReview: true,
  };
  expect(planChatTriageLinks(input([chat()], [folded]))).toEqual([]);
  expect(
    planChatTriageLinks(input([chat({ latestUserAt: "2026-12-17T19:00:00Z" })], [folded]))[0]?.op,
  ).toBe("create");
});
