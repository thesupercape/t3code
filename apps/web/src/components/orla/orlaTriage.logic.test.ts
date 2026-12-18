import {
  displayTitle,
  systemNote,
  comparePriority,
  partitionNeeds,
  type RankedPoint,
  pointRevision,
  rankPoint,
  reviewBoundary,
} from "./liveTriage";
import { shapeDecisionPoint } from "./triageFormat";
import type { Point } from "./orlaTriage.logic";
import { describe, expect, it } from "vite-plus/test";
import { clientMatcher } from "./clientMessages";
import {
  matchTriageSection,
  parseOrlaTriageBoard,
  triagePrompt,
  triageTarget,
} from "./orlaTriage.logic";

const sections = [
  "HT DRL DeepRed",
  "HT AIL Abraham Insurance",
  "HT AYWC All Year",
  "BE NH New Hope",
  "RSQ ALP American Legion",
  "HT ITA IT Ally",
].map((name, index) => ({ id: String(index), name, collapsed: false }));
const group = {
  id: "replies",
  title: "DeepRed, AYWC & Abraham",
  badges: ["Today", { label: "Pending", tone: "amber" }, null],
  points: [
    {
      id: "steve",
      label: "Steve (DeepRed)",
      text: "Verify reply",
      clientCode: "DRL",
      prompt: "Check December 14.",
    },
    { id: "aywc", label: "AYWC", text: "Confirm status", clientCode: "AYWC" },
    { id: "abraham", label: "Abraham", text: "Check in", clientCode: "AIL" },
  ],
};
const code = JSON.stringify({ tiers: { red: { items: [group] } } });
const box = parseOrlaTriageBoard(code)!.tiers[0]!.boxes[0]!;

describe("triage boards", () => {
  it.each(["{", "null", "{}", '{"tiers":{"red":{"items":[{},null]}}}'])(
    "rejects unusable input %s",
    (value) => {
      expect(parseOrlaTriageBoard(value)).toBeNull();
    },
  );
  it("uses a stable content key or an explicit id and keeps useful entries", () => {
    const board = parseOrlaTriageBoard(code)!;
    expect(board.id).toBe(parseOrlaTriageBoard(code + "\n")?.id);
    expect(board.id).not.toBe(parseOrlaTriageBoard(code.replace("Check in", "Complete"))?.id);
    expect(box.badges).toEqual([
      { label: "Today", tone: "neutral" },
      { label: "Pending", tone: "amber" },
    ]);
    const custom = parseOrlaTriageBoard(
      JSON.stringify({
        id: " board ",
        tiers: {
          amber: {
            label: "Soon",
            items: [null, { title: "One", points: [null, " ", "Reply", "Reply"] }],
          },
          blue: {
            groups: [
              {
                title: "Projects",
                badge: "Later",
                chips: ["A", { text: "B", section: "Section B" }],
              },
              { title: "Watch", body: "Check again" },
            ],
          },
        },
      }),
    )!;
    expect(custom.id).toBe("board");
    expect(custom.tiers[1]?.label).toBe("Soon");
    const points = custom.tiers[1]!.boxes[0]!.points;
    expect(new Set(points.map((point) => point.id)).size).toBe(2);
    expect(custom.tiers[2]?.boxes[0]?.points[1]).toMatchObject({ text: "B", section: "Section B" });
    expect(custom.tiers[2]?.boxes[1]?.points[0]?.text).toBe("Check again");
  });
  it.each(["orla-triage", "orla-triage-board"])("keeps %s out of client summaries", (language) => {
    const match = clientMatcher([], sections);
    const result = match({
      role: "assistant",
      createdAt: "2026-12-16",
      runId: null,
      text: "\x60\x60\x60" + language + "\n" + code + "\n\x60\x60\x60\nGeneral update",
    });
    expect(result.summary).toBe("General update");
    expect(result.clients).toEqual([]);
  });
});

describe("sidebar matching", () => {
  it.each([
    [{ section: " ht  ita it ally ", clientCode: "NH" }, 5],
    [{ clientCode: "nh" }, 3],
    [{ clientCode: "ALP153" }, 4],
    [{ clientCode: "ALP" }, 4],
    [{ label: "Steve (DeepRed)" }, 0],
    [{ label: "Abraham" }, 1],
    [{ title: "New-Hope" }, 3],
    [{ section: "Deep Red" }, 0],
    [{ clientCode: "NH", section: "DeepRed" }, 3],
  ] as const)("matches %o", (target, index) => {
    expect(matchTriageSection(sections, target)).toBe(sections[index]);
  });
  it("respects code boundaries, exact numeric codes and ambiguity", () => {
    expect(matchTriageSection(sections, { clientCode: "IT" })).toBe(sections[5]);
    expect(matchTriageSection(sections, { clientCode: "TA" })).toBeNull();
    expect(matchTriageSection(sections, { title: "Unknown" })).toBeNull();
    expect(matchTriageSection(sections, { title: group.title })).toBeNull();
    const exact = { name: "RSQ ALP153 Legion" };
    expect(matchTriageSection([...sections, exact], { clientCode: "ALP153" })).toBe(exact);
    expect(
      matchTriageSection([...sections, { name: "HT DRL Another" }], { clientCode: "DRL" }),
    ).toBeNull();
  });
  it("keeps grouped clients separate even when a parent has a conflicting section", () => {
    const parent = { ...box, section: sections[3]!.name, clientCode: "NH" };
    expect(
      box.points.map((point) => matchTriageSection(sections, triageTarget(parent, point))?.name),
    ).toEqual([sections[0]!.name, sections[2]!.name, sections[1]!.name]);
    expect(
      matchTriageSection(
        sections,
        triageTarget(parent, { ...box.points[0]!, section: sections[1]!.name }),
      ),
    ).toBe(sections[1]);
    expect(matchTriageSection(sections, triageTarget(parent))).toBe(sections[3]);
  });
});

it("sends only selected steps, includes the handoff and preserves a multiline note", () => {
  const prompt = triagePrompt(box, box.points.slice(0, 1), "  Check first\nThen report.  ");
  expect(prompt).toContain(group.title);
  expect(prompt).toContain("Steve (DeepRed): Verify reply");
  expect(prompt).toContain("Check December 14.");
  expect(prompt).toContain("Check first\nThen report.");
  expect(prompt).not.toContain("Confirm status");
  const remaining = triagePrompt(box, box.points.slice(1), " ");
  expect(remaining).toContain("Confirm status");
  expect(remaining).toContain("Check in");
  expect(remaining).not.toContain("Verify reply");
  expect(remaining).toContain("Check where this stands");
});

describe("bookkeeping priority", () => {
  const now = Date.parse("2026-12-16T15:00:00Z");
  const basic = { id: "one", text: "Check the charge", revision: "a" };
  const rank = (fields: Partial<Point>, bump = 0) =>
    rankPoint({ ...basic, ...fields }, "blue", undefined, bump, now);
  it("puts direct requests ahead of deadlines, sign-off and routine monthly work, even when a turn ended", () => {
    const ordered = [
      rank({ status: "Done" }, now),
      rank({ status: "Running" }, now - 1),
      rank({ text: "Payroll cutoff", due: "2026-12-16T18:00:00Z" }),
      rank({ due: "2026-12-18T14:59:00Z" }),
      rank({ status: "Client answered", needs: true }),
      rank({ needs: true }),
      rank({ cadence: "Monthly" }),
      rank({ cadence: "Quarterly" }),
    ];
    expect([...ordered].reverse().sort(comparePriority)).toEqual(ordered);
    expect(rank({ text: "Sales tax due", due: "2026-12-23T13:00:00Z" }).tone).toBe("red");
    expect(rank({ due: "2026-12-20T15:00:00Z" }).tone).toBe("amber");
    expect(rank({ due: "2026-12-10T15:00:00Z" }).tone).toBe("red");
  });
  it("wakes Waiting when a deadline approaches, a new message goes out, or the source changes", () => {
    const point = { ...basic, due: "2026-12-20T12:00:00Z" };
    const mark = { state: "waiting" as const, revision: pointRevision(point), at: now };
    expect(rankPoint(point, "red", mark, 0, now).waiting).toBe(true);
    for (const value of [
      rankPoint(point, "blue", mark, 0, Date.parse("2026-12-19T12:00:00Z")),
      rankPoint(point, "blue", mark, now + 1, now + 1),
      rankPoint({ ...point, revision: "b" }, "blue", mark, 0, now),
    ])
      expect(value).toMatchObject({ waiting: false, settled: false, tone: "red" });
    expect(rankPoint({ ...point, done: true }, "blue", mark, 0, now).settled).toBe(true);
  });
  it("reopens a local check in Red at the deadline or on an update, preserving verified proof", () => {
    const point = { ...basic, due: "2026-12-16T16:00:00Z" };
    const mark = { state: "settled" as const, revision: pointRevision(point), at: now };
    const due = Date.parse(point.due);
    expect(rankPoint(point, "blue", mark, 0, due - 1).settled).toBe(true);
    expect(rankPoint(point, "blue", mark, 0, due)).toMatchObject({
      settled: false,
      waiting: false,
      tone: "red",
    });
    const update = { ...basic, revision: "new reply" };
    expect(
      rankPoint(update, "blue", { ...mark, revision: pointRevision(basic) }, 0, now + 1),
    ).toMatchObject({ settled: false, tone: "red" });
    expect(
      rankPoint({ ...point, done: true, outcome: "proved_done" }, "blue", mark, due, due).settled,
    ).toBe(true);
  });
  it("distinguishes sign-off, app review and actual proof", () => {
    expect(reviewBoundary({ ...basic, status: "Ready for signoff" })).toBe("Ready for your OK");
    expect(reviewBoundary({ ...basic, detail: "Waiting in Outlook Drafts" })).toBe(
      "Waiting in Outlook Drafts / QBO",
    );
    expect(reviewBoundary({ ...basic, detail: "Review in QuickBooks" })).toBe(
      "Waiting in Outlook Drafts / QBO",
    );
    expect(reviewBoundary({ ...basic, done: true })).toBe("Settled / FYI");
    expect(reviewBoundary({ ...basic, done: true, outcome: "proved_done" })).toBe("Proved / FYI");
    expect(reviewBoundary({ ...basic, done: true, outcome: "not_needed" })).toBe(
      "Closed / Not needed",
    );
    expect(reviewBoundary({ ...basic, done: true, outcome: "answered" })).toBe(
      "Answered · Pending verify",
    );
    expect(reviewBoundary({ ...basic, done: true, id: "review:saved" })).toBe(
      "Answered · Pending verify",
    );
  });
  it("recognizes internal billing and ops without borrowing another client's section", () => {
    const targets = [...sections, { name: "RSQ Client Invoicing" }, { name: "RSQ Ops" }];
    expect(
      matchTriageSection(
        targets,
        triageTarget(box, { id: "s", label: "Steve", text: "Follow up" }),
      ),
    ).toBe(targets[0]);
    expect(matchTriageSection(targets, { label: "HTA billing" })).toBe(targets[6]);
    expect(matchTriageSection(targets, { label: "General / RSQ Ops" })).toBe(targets[7]);
    expect(matchTriageSection(targets, { clientCode: "HT ITA" })).toBe(targets[5]);
  });
});

it("keeps decisions conditional and refuses dictated and system titles", () => {
  const title = (text: string) => displayTitle({ id: "test", text });
  expect(title("Do we need to file?")).toBe("Decide whether to file");
  expect(title("Can you approve payroll?")).toContain("Decide whether");
  expect(title("Should we send the draft?")).toContain("Decide whether");
  expect(title("Verify $29,870 payment")).toBe("Verify $29,870 payment");
  expect(title("Check this item in Connect")).not.toContain("Connect");
  expect(title("when would an agent be on that to process those?")).not.toContain("agent");
  expect(systemNote("Mavis · Check T3 nightly update")).toBe(true);
});
it("wakes a waiting item at Central midnight or on a new reply", () => {
  const item = {
    id: "task",
    text: "Request bank statement",
    owner: "Client contact",
    remind: "2026-12-16",
    assignedElsewhere: true,
  };
  const start = Date.parse("2026-12-16T06:00:00Z");
  expect(rankPoint(item, "blue", undefined, 0, start - 1).waiting).toBe(true);
  expect(rankPoint(item, "blue", undefined, 0, start)).toMatchObject({
    waiting: false,
    followUp: true,
    tone: "red",
  });
  expect(
    rankPoint({ ...item, status: "Client replied" }, "blue", undefined, 0, start - 1).waiting,
  ).toBe(false);
});

it("ranks decisions globally within each tier and keeps question order on ties", () => {
  const now = Date.parse("2026-12-16T18:00:00Z");
  let questionOrder = 0;
  const point = (id: string, fields: Partial<Point> = {}, bump = 0): RankedPoint => {
    const source = {
      id,
      questionOrder: questionOrder++,
      text: "Should we use blue?",
      answerKey: id,
      ...fields,
    };
    const rank = rankPoint(source, "red", undefined, bump, now);
    return {
      ...source,
      rank,
      shaped: shapeDecisionPoint(source, "Sample", rank.due, true, now, rank.followUp),
      worked: 0,
      search: "",
      snoozed: false,
      bucket: "Open",
    };
  };
  const client = (id: string, open: RankedPoint[]) => ({
    id,
    open,
    title: id,
    badges: [],
    points: open,
    waiting: [],
    settled: [],
    snoozed: [],
    tone: "red" as const,
  });
  const a = client("a", [
    point("z"),
    point("expired", {}, now - 86_400_001),
    point("bump", {}, now - 1),
    point("today", { priority: "today" }),
    point("urgent", { priority: "urgent" }),
    point("fast", { decisionClass: "fast_answer" }),
    point("return", { waitingReturned: true }),
    point("stale", { decisionClass: "draft_review", mayBeStale: true }),
    point("reminder", { due: "2026-12-15", reminderOnly: true }),
    point("security", { workKind: "access_alert" }),
    point("within", { due: "2026-12-18T18:00:00Z" }),
    point("outside", { due: "2026-12-18T18:00:01Z" }),
    point("dueDraft", { due: "2026-12-18T18:00:00Z", decisionClass: "draft_review" }),
    point("overdue", { due: "2026-12-10" }),
  ]);
  const b = client("b", [
    point("draft", { decisionClass: "draft_review" }),
    point("a", { due: "2026-12-18T18:00:00.500Z" }),
  ]);
  const order = () =>
    partitionNeeds([a, b]).map((group) => group.clients.flatMap((c) => c.open.map((p) => p.id)));
  const expected = [
    ["urgent", "overdue", "dueDraft", "within", "security"],
    ["bump"],
    ["draft"],
    ["fast"],
    ["today", "return"],
    ["a", "outside", "z", "expired", "stale", "reminder"],
  ];
  expect(order()).toEqual(expected);
  a.open.reverse();
  expect(order()).toEqual(expected);

  const canonical = (id: string, minutes: number, bump = 0) =>
    point(id, { priorityTier: "protected", sortKey: [0, 1, "9999", 1, minutes, 2, id] }, bump);
  const ranked = partitionNeeds([
    client("a", [
      canonical("a", 10, now),
      canonical("z", 2),
      point("routine", { priorityTier: "ordinary" }, now),
    ]),
    client("b", [canonical("b", 1)]),
  ]);
  expect(ranked.map((g) => [g.label, g.clients.flatMap((c) => c.open.map((p) => p.id))])).toEqual([
    ["Do first", ["b", "z", "a"]],
    ["Other decisions", ["routine"]],
  ]);

  const deadline = (id: string, day: number) =>
    point(id, { priorityTier: "protected", sortKey: [0, 1, "2026-12-" + day, 1, 5, 2, "loop"] });
  const first = deadline("z-first", 14);
  const second = deadline("a-second", 14);
  const boxes = [
    client("a", [deadline("12", 12), second, first]),
    client("b", [deadline("13", 13)]),
  ];
  expect(partitionNeeds(boxes)[0]?.clients.map((c) => c.open.map((p) => p.id))).toEqual([
    ["12"],
    ["13"],
    ["z-first", "a-second"],
  ]);
  expect(partitionNeeds(boxes, 2)[0]).toMatchObject({
    count: 4,
    clients: [{ open: [{ id: "12" }] }, { open: [{ id: "13" }] }],
  });
});
