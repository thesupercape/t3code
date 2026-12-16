import { EnvironmentId, ORLA_THREAD_ID, ProjectId, RunId, ThreadId } from "@t3tools/contracts";
import { clientMatcher, groupClientMessages } from "./clientMessages";
import { describe, expect, it } from "vite-plus/test";
import {
  buildAskOrlaPrompt,
  buildOrlaClientRailItems,
  classifyOrlaRailThread,
  filterOrlaClientRailItems,
  formatOrlaRailTimestamp,
  parseOrlaClientLabel,
  resolveSectionChats,
  shouldInsertAskOrlaPrompt,
  type OrlaRailProjectInput,
  type OrlaRailThreadInput,
} from "./orlaClientRail.logic";

const ENV = EnvironmentId.make("elora");
const PROJ = ProjectId.make("codex-workroom");

function makeThread(
  id: string,
  sectionId: string | null,
  overrides: Partial<OrlaRailThreadInput> = {},
): OrlaRailThreadInput {
  return {
    environmentId: ENV,
    id: ThreadId.make(id),
    projectId: PROJ,
    sectionId,
    title: `Chat ${id}`,
    createdAt: "2026-12-13T14:00:00.000Z",
    updatedAt: "2026-12-13T15:00:00.000Z",
    archivedAt: null,
    settledOverride: null,
    latestUserMessageAt: "2026-12-13T14:30:00.000Z",
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    runtime: { status: "idle" },
    latestRun: { status: "completed", completedAt: "2026-12-13T15:00:00.000Z" },
    ...overrides,
  };
}

describe("parseOrlaClientLabel", () => {
  it("splits firm code and subtitle cleanly for client sections", () => {
    expect(
      parseOrlaClientLabel(
        { name: "HT ITA IT Ally" },
        { key: "code:HT ITA", label: "HT ITA IT Ally", code: "HT ITA", name: "IT Ally" },
      ),
    ).toEqual({
      code: "HT ITA",
      subtitle: "IT Ally",
      displayTitle: "HT ITA · IT Ally",
      askTarget: "HT ITA (IT Ally)",
    });

    expect(
      parseOrlaClientLabel(
        { name: "HTA AHS" },
        { key: "code:HTA AHS", label: "HTA AHS", code: "HTA AHS" },
      ),
    ).toEqual({
      code: "HTA AHS",
      subtitle: null,
      displayTitle: "HTA AHS",
      askTarget: "HTA AHS",
    });

    expect(parseOrlaClientLabel({ name: "VAL" }, null)).toEqual({
      code: "VAL",
      subtitle: null,
      displayTitle: "VAL",
      askTarget: "VAL",
    });
  });
});

describe("classifyOrlaRailThread", () => {
  it("prioritizes approvals/input, running, errors, open/done, and settled states", () => {
    expect(classifyOrlaRailThread(makeThread("t1", "s1", { hasPendingApprovals: true }))).toEqual({
      kind: "needs_you",
      label: "Pending approval",
      isOpen: true,
    });

    expect(classifyOrlaRailThread(makeThread("t2", "s1", { hasPendingUserInput: true }))).toEqual({
      kind: "needs_you",
      label: "Needs you",
      isOpen: true,
    });

    expect(
      classifyOrlaRailThread(makeThread("t3", "s1", { runtime: { status: "running" } })),
    ).toEqual({ kind: "running", label: "Running", isOpen: true });

    expect(
      classifyOrlaRailThread(
        makeThread("t4", "s1", { latestRun: { status: "completed" }, settledOverride: null }),
      ),
    ).toEqual({ kind: "open", label: "Done", isOpen: true });

    expect(classifyOrlaRailThread(makeThread("t5", "s1", { settledOverride: "settled" }))).toEqual({
      kind: "settled",
      label: "Settled",
      isOpen: false,
    });
  });
});

describe("buildOrlaClientRailItems", () => {
  const projects: OrlaRailProjectInput[] = [
    {
      environmentId: ENV,
      id: PROJ,
      title: "Codex Workroom",
      sections: [
        { id: "folder-ht", name: "Hartlaub", collapsed: false },
        { id: "sec-ita", name: "HT ITA IT Ally", parentSectionId: "folder-ht", collapsed: false },
        { id: "sec-ita-ap", name: "Payables", parentSectionId: "sec-ita", collapsed: false },
        { id: "sec-falr", name: "HT FALR Faler Roofing", collapsed: false },
        { id: "sec-ahs", name: "HTA AHS", collapsed: false },
        { id: "sec-cbts", name: "HT CBTS CB Tech", collapsed: false },
        { id: "sec-val", name: "VAL", collapsed: false },
        { id: "sec-otis", name: "Otis work", collapsed: false },
      ],
    },
  ];

  it("opens the most recently active open chat across a folder, then the newest settled chat", () => {
    const project = projects[0]!;
    const folder = project.sections![0]!;
    const settled = makeThread("settled", "sec-ita", {
      updatedAt: "2026-12-15T22:00:00Z",
      settledOverride: "settled",
    });
    const older = makeThread("approval", "sec-ita", { hasPendingApprovals: true });
    const launch = makeThread("launch", "sec-ita-ap", {
      source: { createdBy: "agent" },
      lineage: { parentThreadId: ORLA_THREAD_ID, relationshipToParent: "child" },
      latestUserMessageAt: "2026-12-15T21:00:00Z",
    });
    const hidden = [
      { archivedAt: settled.updatedAt },
      { deletedAt: settled.updatedAt },
      { delegatedFrom: { threadId: "parent" } },
      { lineage: { parentThreadId: "parent", relationshipToParent: "subagent" } },
      { lineage: { parentThreadId: "parent", relationshipToParent: "child", sideChat: true } },
      { source: { createdBy: "agent", title: "/root/helper" } },
      { source: { createdBy: "agent", title: "Otis repair 1" } },
      { source: { tags: ["otis-infrastructure"] } },
      { id: ThreadId.make("thread:delegated-task:1") },
      { projectId: ProjectId.make("other") },
      { environmentId: EnvironmentId.make("other") },
      { sectionId: "sec-falr" },
    ].map((overrides, i) =>
      makeThread(`hidden-${i}`, "sec-ita", {
        updatedAt: "2026-12-15T23:00:00Z",
        ...overrides,
      }),
    );
    const result = resolveSectionChats(project, folder, [older, settled, launch, ...hidden]);
    expect(result.chats.map((chat) => chat.ref.threadId)).toEqual([
      "settled",
      "launch",
      "approval",
    ]);
    expect(result.newest?.ref.threadId).toBe(launch.id);
    expect(
      resolveSectionChats(project, folder, [
        { ...older, hasPendingApprovals: false, settledOverride: "settled" },
        settled,
      ]).newest?.ref.threadId,
    ).toBe(settled.id);
    expect(resolveSectionChats(project, folder, hidden)).toEqual({ chats: [], newest: undefined });
  });

  it("triage-sorts clients, rolls up nested work sections, excludes helpers/Orla/Otis, and matches Connect counts", () => {
    const threads: OrlaRailThreadInput[] = [
      // Orla itself and archived/subagent helper threads must be excluded.
      makeThread(ORLA_THREAD_ID, "sec-ita"),
      makeThread("archived-1", "sec-val", { archivedAt: "2026-12-12T10:00:00.000Z" }),
      makeThread("helper-1", "sec-val", {
        lineage: { parentThreadId: "t-parent", relationshipToParent: "subagent" },
      }),

      // HT ITA: 1 running chat in main section + 1 settled chat in nested Payables child section
      makeThread("mcp:launch:ita-running", "sec-ita", {
        title: "IT Ally Nov close",
        source: { createdBy: "agent" },
        lineage: { parentThreadId: ORLA_THREAD_ID, relationshipToParent: "child" },
        runtime: { status: "running" },
        updatedAt: "2026-12-13T15:40:00.000Z",
      }),
      makeThread("ita-ap-settled", "sec-ita-ap", {
        title: "PNC wire fee bill",
        settledOverride: "settled",
        updatedAt: "2026-12-12T20:00:00.000Z",
      }),

      // HT FALR: 1 pending approval (highest urgency!)
      makeThread("falr-approval", "sec-falr", {
        title: "Faler QBO bank rules",
        hasPendingApprovals: true,
        updatedAt: "2026-12-13T15:10:00.000Z",
      }),

      // HTA AHS: 2 open/done chats
      makeThread("ahs-1", "sec-ahs", {
        title: "AHS credit card coding",
        updatedAt: "2026-12-13T14:00:00.000Z",
      }),
      makeThread("ahs-2", "sec-ahs", {
        title: "AHS payroll check",
        updatedAt: "2026-12-13T13:00:00.000Z",
      }),

      // HT CBTS: only settled chats
      makeThread("cbts-done", "sec-cbts", {
        title: "CB Tech reconciliation",
        settledOverride: "settled",
        updatedAt: "2026-12-13T11:00:00.000Z",
      }),
    ];

    const items = buildOrlaClientRailItems({
      projects,
      threads,
      environmentId: ENV,
      connectReviewCounts: {
        ITA: 3,
        "HTA AHS": 1,
      },
    });

    // Folder-only "Hartlaub" and "Otis work" should not clutter the rail;
    // child section "Payables" rolls up into HT ITA instead of its own top-level row.
    expect(items.map((item) => item.label.code)).toEqual([
      "HT FALR", // tier 0: needs_you
      "HT ITA", // tier 1: running (+ Connect count 3 + rolled-up Payables child)
      "HTA AHS", // tier 2: 2 open chats + 1 Connect review
      "HT CBTS", // tier 3: recent settled chat
      "VAL", // tier 4: quiet alphabetical
    ]);

    const ita = items.find((entry) => entry.sectionId === "sec-ita")!;
    expect(ita.openCount).toBe(1);
    expect(ita.runningCount).toBe(1);
    expect(ita.settledCount).toBe(1);
    expect(ita.connectReviewCount).toBe(3);
    expect(ita.childSectionNames).toEqual(["Payables"]);
    expect(ita.threads.map((t) => [t.threadId, t.childSectionName, t.status.kind])).toEqual([
      ["mcp:launch:ita-running", null, "running"],
      ["ita-ap-settled", "Payables", "settled"],
    ]);

    const ahs = items.find((entry) => entry.sectionId === "sec-ahs")!;
    expect(ahs.openCount).toBe(2);
    expect(ahs.connectReviewCount).toBe(1);
  });

  it("leaves side chats out of a client's chats, Orla's side quests among them", () => {
    const sideChat = (id: string, parentThreadId: string) =>
      makeThread(id, "sec-ita", {
        title: "Outlook keeps asking me to sign in",
        lineage: { parentThreadId, relationshipToParent: "fork", sideChat: true },
      });
    const items = buildOrlaClientRailItems({
      projects,
      threads: [
        makeThread("t-ita", "sec-ita"),
        sideChat("orla-side-quest", ORLA_THREAD_ID),
        sideChat("client-side-chat", "t-ita"),
      ],
    });
    const ita = items.find((item) => item.sectionId === "sec-ita")!;
    expect(ita.threads.map((thread) => thread.threadId)).toEqual(["t-ita"]);
    expect(
      items.flatMap((item) => item.threads).some((thread) => thread.title.includes("Outlook")),
    ).toBe(false);
  });

  it("filters by client code, subtitle, child section, or thread title", () => {
    const items = buildOrlaClientRailItems({
      projects,
      threads: [
        makeThread("ita-1", "sec-ita-ap", { title: "November PNC wire check" }),
        makeThread("falr-1", "sec-falr", { title: "Roofing deposit review" }),
      ],
      environmentId: ENV,
    });

    expect(filterOrlaClientRailItems(items, "faler").map((i) => i.sectionId)).toEqual(["sec-falr"]);
    expect(filterOrlaClientRailItems(items, "payables").map((i) => i.sectionId)).toEqual([
      "sec-ita",
    ]);
    expect(filterOrlaClientRailItems(items, "pnc wire").map((i) => i.sectionId)).toEqual([
      "sec-ita",
    ]);
    expect(filterOrlaClientRailItems(items, "   ").length).toBe(items.length);
  });
});

describe("formatOrlaRailTimestamp & prompt helpers", () => {
  it("formats relative times and Central Time cleanly", () => {
    const nowMs = Date.parse("2026-12-13T16:00:00.000Z"); // 10:00 AM CT
    expect(formatOrlaRailTimestamp(nowMs - 20_000, nowMs)).toBe("Just now");
    expect(formatOrlaRailTimestamp(nowMs - 15 * 60_000, nowMs)).toBe("15m ago");
    expect(formatOrlaRailTimestamp(nowMs - 3 * 60 * 60_000, nowMs)).toBe("3h ago");
    expect(formatOrlaRailTimestamp(Date.parse("2026-12-12T22:15:00.000Z"), nowMs)).toBe(
      "Dec 12, 4:15 PM CT",
    );
  });

  it("builds Ask Orla prompt starters and avoids duplicate insertion", () => {
    const starter = buildAskOrlaPrompt({
      label: {
        code: "HT ITA",
        subtitle: "IT Ally",
        displayTitle: "HT ITA · IT Ally",
        askTarget: "HT ITA (IT Ally)",
      },
    });
    expect(starter).toBe("What's the latest on HT ITA (IT Ally)?");
    expect(shouldInsertAskOrlaPrompt("", starter)).toBe(true);
    expect(shouldInsertAskOrlaPrompt("Also check payroll.", starter)).toBe(true);
    expect(shouldInsertAskOrlaPrompt("What's the latest on HT ITA (IT Ally)?", starter)).toBe(
      false,
    );
  });
});

it("keeps shared messages in both client histories and unlabelled replies with their own prompt", () => {
  const match = clientMatcher(
    [{ code: "RSQ FLK", name: "Firelake Bakery, LLC", aliases: ["Spark Bread"] }],
    [{ id: "cloud", name: "HT CLD Cloud Harbor", collapsed: false }],
  );
  const prompt = {
    role: "user",
    text: "CLD / flk and Firelake Bakery",
    runId: RunId.make("first"),
    createdAt: "2026-12-14T10:00:00Z",
  } as const;
  const answer = {
    ...prompt,
    role: "assistant",
    text: "**Cloud Harbor** is ready.\nFLK needs a date.",
    createdAt: "2026-12-14T10:01:00Z",
  } as const;
  const other = {
    ...prompt,
    runId: RunId.make("other"),
    text: "Capital letters, flky and sunshine",
    createdAt: "2026-12-14T10:02:00Z",
  };
  const followUp = {
    ...other,
    runId: RunId.make("last"),
    text: "Spark Bread?",
    createdAt: "2026-12-14T10:03:00Z",
  };
  const reply = {
    ...followUp,
    role: "assistant",
    text: "All done.",
    createdAt: "2026-12-14T10:04:00Z",
  } as const;
  expect(groupClientMessages([prompt, answer, other, followUp, reply], match)).toMatchObject([
    { name: "Firelake Bakery", status: "All done.", messages: [prompt, answer, followUp, reply] },
    { name: "General", status: "", messages: [other] },
    { name: "Cloud Harbor", status: "Cloud Harbor is ready.", messages: [prompt, answer] },
  ]);
});
