import { minuteTick } from "@t3tools/client-runtime/clock";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { CreateThreadInput, StartThreadTurnInput } from "@t3tools/client-runtime/operations";
import {
  DEFAULT_SERVER_SETTINGS,
  MessageId,
  ORLA_THREAD_ID,
  RunId,
  RuntimeRequestId,
  ThreadId,
  type TodayEntry,
  type TriageAnswer,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "../../index.css";
import { flushSync } from "react-dom";
import { fakeTimers, render } from "../../../test/render";
import { OrlaTriageCard } from "./OrlaTriageCard";
import { liveTriageBoard, reviewBoundary, triageProgress } from "./liveTriage";
import { parseOrlaTriageBoard } from "./orlaTriage.logic";
import { makeThreadFixture } from "../../test-fixtures";
import ChatMarkdown from "../ChatMarkdown";
import { bottomToastManager, toastManager, ToastProvider } from "../ui/toast";

const shell = makeThreadFixture({ id: ThreadId.make(ORLA_THREAD_ID) });
const { environmentId, projectId } = shell;
const modelSelection = { ...shell.modelSelection, model: "project-default" };
const group = "DeepRed, AYWC & Abraham";
const code = JSON.stringify({
  id: "triage-test",
  title: "Wednesday triage",
  alreadyDone: "Receipts filed",
  tiers: {
    red: {
      items: [
        {
          id: "replies",
          title: group,
          points: [
            { id: "1", label: "Steve (DeepRed)", text: "Verify reply", clientCode: "DRL" },
            { id: "2", label: "Abraham", text: "Check in", clientCode: "AIL" },
          ],
        },
      ],
    },
    amber: {
      items: [{ title: "IT Ally", clientCode: "ITA", points: [{ id: "1", text: "Review fees" }] }],
    },
    blue: { groups: [{ title: "Agents", chips: ["Check later"] }] },
  },
});
function markdown(id = shell.id, language = "orla-triage") {
  const fence = "\x60\x60\x60";
  return (
    <ChatMarkdown
      text={fence + language + "\n" + code + "\n" + fence}
      cwd={undefined}
      threadRef={scopeThreadRef(environmentId, id)}
    />
  );
}

function fixture(stack: DisposableStack, fail = false) {
  stack.defer(() => {
    window.localStorage.removeItem(
      "t3code:orla-triage:v2:" + JSON.stringify([environmentId, projectId, "triage-test"]),
    );
    window.localStorage.removeItem("t3code:orla-triage:jump-to-chat:v1");
  });
  const send = vi.fn(
    async (_: { environmentId: typeof environmentId; input: StartThreadTurnInput }) =>
      fail ? AsyncResult.failure(Cause.fail("offline")) : AsyncResult.success(undefined),
  );
  const project = {
    id: projectId,
    environmentId,
    title: "Workroom",
    workspaceRoot: "/workroom",
    repositoryIdentity: null,
    defaultModelSelection: modelSelection,
    scripts: [],
    createdAt: shell.createdAt,
    updatedAt: shell.updatedAt,
    sections: [
      { id: "deep", name: "HT DRL DeepRed", collapsed: false },
      { id: "abraham", name: "HT AIL Abraham Insurance", collapsed: false },
      { id: "ally", name: "HT ITA IT Ally", collapsed: false },
    ],
    sectionHistory: [],
  };
  const view = (
    <OrlaTriageCard
      board={parseOrlaTriageBoard(code)!}
      host={{
        environmentId,
        project,
        activeModel: shell.modelSelection,
        settings: DEFAULT_SERVER_SETTINGS,
        available: true,
        startTurn: send,
      }}
    />
  );
  return { view, send, project };
}

it("shows three tiers and persists settled steps and tray state in the original card", async () => {
  using stack = new DisposableStack();
  const { view } = fixture(stack);
  await using first = await render(view);
  for (const label of ["Red · Do Today", "Amber · This Week", "Blue · Later / Agents"]) {
    expect(first.getByText(label).all()).toHaveLength(2);
  }
  expect(first.getByText("1 left").all()).toHaveLength(3);
  await first.getByRole("checkbox", { name: /Steve/ }).click();
  const card = first.getByRole("article", { name: group });
  await expect.element(card.getByText("1/2 settled")).toBeVisible();
  await expect.element(card.getByRole("checkbox", { name: /Steve/ })).not.toBeInTheDocument();
  await card.getByRole("button", { name: "Settled (1)" }).click();
  await first.unmount();
  await using screen = await render(view);
  const red = screen.getByRole("article", { name: group });
  await expect
    .element(red.getByRole("button", { name: "Settled (1)" }))
    .toHaveAttribute("aria-expanded", "true");
  await expect.element(red.getByRole("checkbox", { name: /Steve/ })).toBeChecked();
  await red.getByRole("checkbox", { name: /Steve/ }).click();
  await expect.element(red.getByRole("checkbox").nth(1)).toHaveAccessibleName(/Steve/);
  await red.getByRole("checkbox", { name: /Steve/ }).click();
  await red.getByRole("checkbox", { name: /Abraham.*Check/ }).click();
  await expect.element(red.getByRole("checkbox", { name: group })).toBeChecked();
  await expect.element(screen.getByText("2 of 4 steps settled")).toBeVisible();
  expect(screen.getByText("1 left").all()).toHaveLength(2);
  await expect.element(screen.getByText("0 left")).toBeVisible();
  await red.getByRole("checkbox", { name: group }).click();
  await expect.element(red.getByText(/Settled \(/)).not.toBeInTheDocument();
  await red.getByRole("checkbox", { name: group }).click();
  await expect.element(red.getByText("Settled (2)")).toBeVisible();
  await screen.getByRole("button", { name: "Reset" }).click();
  await expect.element(screen.getByText("0 of 4 steps settled")).toBeVisible();
});

it("launches a single step in its own section with Enter, stays put and saves the chat link", async () => {
  using toast = vi.spyOn(toastManager, "add").mockReturnValue("test");
  using stack = new DisposableStack();
  const { view, send } = fixture(stack);
  await using screen = await render(view);
  using navigate = vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined);
  await screen.getByRole("button", { name: /Start chat for Steve/ }).click();
  await expect.element(screen.getByRole("combobox")).not.toBeInTheDocument();
  const note = screen.getByRole("textbox", { name: "Optional note" });
  await expect.element(note).toHaveFocus();
  await note.fill("Check December");
  await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
  expect(send).not.toHaveBeenCalled();
  await userEvent.keyboard("first{Enter}");
  expect(send).toHaveBeenCalledTimes(1);
  const command = send.mock.calls[0]![0];
  expect(command).toMatchObject({
    environmentId,
    input: {
      modelSelection,
      bootstrap: { createThread: { projectId, sectionId: "deep", modelSelection } },
      message: { role: "user", text: expect.stringContaining("Check December\nfirst") },
    },
  });
  expect(command.input.message.text).toContain("Verify reply");
  expect(command.input.message.text).not.toContain("Check in");
  expect(navigate).not.toHaveBeenCalled();
  expect(toast).toHaveBeenCalledWith(
    expect.objectContaining({ title: "Started in HT DRL DeepRed" }),
  );
  await expect.element(note).not.toBeInTheDocument();
  await screen.rerender(<div />);
  await screen.rerender(view);
  await screen.getByRole("button", { name: /Open in chat/ }).click();
  expect(navigate).toHaveBeenCalledWith(
    expect.objectContaining({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId: command.input.threadId },
    }),
  );
});

it("remembers jump across remounts, supports Escape and jumps only after success", async () => {
  using stack = new DisposableStack();
  const { view, send } = fixture(stack);
  await using screen = await render(view);
  using navigate = vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined);
  await screen.getByRole("button", { name: /Start chat for Abraham/ }).click();
  await expect.element(screen.getByRole("combobox")).not.toBeInTheDocument();
  const jump = screen.getByRole("checkbox", { name: "Jump to chat when started" });
  await jump.click();
  expect(window.localStorage.getItem("t3code:orla-triage:jump-to-chat:v1")).toBe("true");
  await userEvent.keyboard("{Escape}");
  await expect.element(jump).not.toBeInTheDocument();
  await screen.rerender(<div />);
  await screen.rerender(view);
  await screen.getByRole("button", { name: /Start chat for Abraham/ }).click();
  await expect.element(jump).toBeChecked();
  await screen.getByRole("button", { name: "Launch chat" }).click();
  expect(send.mock.calls[0]![0].input).toMatchObject({
    bootstrap: { createThread: { sectionId: "abraham" } },
  });
  expect(navigate).toHaveBeenCalledWith(
    expect.objectContaining({
      params: { environmentId, threadId: send.mock.calls[0]![0].input.threadId },
    }),
  );
});

it("sends only remaining steps, infers the remaining section and retains the note on failure", async () => {
  using toast = vi.spyOn(toastManager, "add").mockReturnValue("test");
  using stack = new DisposableStack();
  const { view, send: failed } = fixture(stack, true);
  await using screen = await render(view);
  await screen.getByRole("checkbox", { name: /Steve/ }).click();
  await screen.getByRole("button", { name: "Start chat for " + group }).click();
  await expect.element(screen.getByRole("combobox")).not.toBeInTheDocument();
  const note = screen.getByRole("textbox");
  await note.fill("Please verify");
  await screen.getByRole("button", { name: "Launch chat" }).click();
  expect(toast).toHaveBeenCalledWith(expect.objectContaining({ type: "error" }));
  await expect.element(note).toHaveValue("Please verify");
  await expect
    .element(screen.getByRole("button", { name: /Open in chat/ }))
    .not.toBeInTheDocument();
  expect(failed).toHaveBeenCalledWith(
    expect.objectContaining({
      input: expect.objectContaining({
        bootstrap: { createThread: expect.objectContaining({ sectionId: "abraham" }) },
        message: expect.objectContaining({ text: expect.not.stringContaining("Verify reply") }),
      }),
    }),
  );
  await screen.getByRole("button", { name: "Cancel" }).click();
  await expect.element(note).not.toBeInTheDocument();
});

it("renders both fences in Orla, keeps ordinary threads and read-only hosts safe", async () => {
  await using screen = await render(markdown(shell.id, "orla-triage-board"));
  await expect.element(screen.getByRole("region", { name: "Wednesday triage" })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: /Start chat for Steve/ })).toBeDisabled();
  const other = ThreadId.make("other");
  await screen.rerender(markdown(other));
  await expect
    .element(screen.getByRole("region", { name: "Wednesday triage" }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByText(/"triage-test"/)).toBeInTheDocument();
  await screen.rerender(markdown());
  await expect.element(screen.getByRole("region", { name: "Wednesday triage" })).toBeVisible();
});

function liveFixture(stack: DisposableStack) {
  const { send, project } = fixture(stack);
  const runId = RunId.make("run-payroll");
  const pay = makeThreadFixture({
    id: ThreadId.make("pay"),
    title: "12/16 Missing payroll",
    createdAt: "2026-12-16T16:00:00Z",
    sectionId: "ally",
    remoteWorking: true,
  });
  const active = {
    ...pay,
    runtime: { ...pay.runtime!, activeRunId: runId, status: "running" as const },
  };
  const threads = [
    makeThreadFixture({ id: ThreadId.make("ap"), title: "AP", sectionId: "ally" }),
    active,
  ];
  const changeTriage = vi.fn(
    async (
      _change: import("@t3tools/contracts").TriageChange,
    ): Promise<import("@t3tools/contracts").TriageChangeOutcome | string | null> => "receipt",
  );
  const markTriageSeen = vi.fn(async (_ids: readonly string[]) => true);
  const row: TodayEntry = {
    id: "connect:loop:1",
    client: "IT Ally",
    title: "Check missing pay",
    status: "Watching",
    detail: "Missing hours",
    area: "working",
    triage: {
      actionKey: "payroll",
      owner: "Christine",
      clientCode: "ITA",
      priority: "normal",
      threadId: "pay",
      revision: "1",
      fix: "Correct hours",
      changes: "Adds two hours",
      unchecked: "Verify the total",
      facts: [],
    },
    nextAction: "",
    machine: "Mavis",
    nextAt: null,
    lastAt: null,
    chat: null,
    url: null,
    destination: "Connect",
    projectId: null,
    sectionId: null,
  };
  const key =
    "t3code:orla-triage:v2:" + JSON.stringify([environmentId, "live", "live:" + environmentId]);
  stack.defer(() => localStorage.removeItem(key));
  const view = (
    update: Partial<TodayEntry> = {},
    answers: TriageAnswer[] = [],
    secondUpdate: Partial<TodayEntry> = {},
  ) => {
    const board = liveTriageBoard({
      primary: environmentId,
      projects: [project],
      threads,
      rows: [
        { ...row, ...update },
        {
          ...row,
          id: "connect:loop:2",
          title: "Invoice 413",
          client: "DeepRed",
          ...secondUpdate,
          triage: {
            ...row.triage!,
            threadId: "",
            priority: "urgent",
            clientCode: "DRL",
            ...secondUpdate.triage,
          },
        },
      ],
      visits: {},
      now: Date.parse("2026-12-16T16:00:00Z"),
    });
    return (
      <OrlaTriageCard
        live
        board={board}
        host={{
          environmentId,
          project,
          threads,
          answers,
          changeTriage,
          markTriageSeen,
          activeModel: shell.modelSelection,
          settings: DEFAULT_SERVER_SETTINGS,
          available: true,
          startTurn: send,
        }}
      />
    );
  };
  return { view, send, row, key, threads, project, changeTriage, markTriageSeen };
}

it("checks one unkeyed card once and brings back the result after navigation", async () => {
  await page.viewport(1000, 900);
  using _toast = vi.spyOn(toastManager, "add").mockReturnValue("test");
  using stack = new DisposableStack();
  const { view, send, changeTriage, row } = liveFixture(stack);
  const result = Promise.withResolvers<{ status: "checked"; message: string }>();
  changeTriage.mockReturnValueOnce(result.promise);
  const stale = () =>
    view({
      area: "needs",
      triage: {
        owner: "Christine",
        mayBeStale: true,
        priority: "normal",
        clientCode: "ITA",
        threadId: "",
        revision: "1",
        fix: "",
        changes: "",
        unchecked: "",
        facts: [],
      },
    });
  await using screen = await render(stale());
  const card = screen.getByRole("article", { name: "HT ITA IT Ally", exact: true });
  await expect.element(card.getByText("May be out of date")).toBeVisible();
  await card.getByRole("button", { name: "Check this" }).click();
  await screen.rerender(<div />);
  await screen.rerender(stale());
  await expect.element(card.getByRole("button", { name: "Checking…" })).toBeDisabled();
  await screen.rerender(<div />);
  result.resolve({ status: "checked", message: "Reply found in Sent." });
  await screen.rerender(view({ area: "done", triage: { ...row.triage!, outcome: "proved_done" } }));
  await expect.element(screen.getByText("Reply found in Sent.")).toBeVisible();
  expect(changeTriage).toHaveBeenCalledExactlyOnceWith({
    action: "refresh",
    itemId: row.id,
    keys: [],
  });
  expect(send).not.toHaveBeenCalled();
  await screen.getByRole("button", { name: "Dismiss", exact: true }).click();
});

it("keeps the exact live chat, queues the reply and promotes it above urgent items across remounts", async () => {
  await page.viewport(1000, 900);
  using _toast = vi.spyOn(toastManager, "add").mockReturnValue("test");
  using stack = new DisposableStack();
  const { view, send, key, row } = liveFixture(stack);
  const agentsView = () =>
    view({ triage: { ...row.triage!, assignedElsewhere: true } }, [], {
      triage: {
        ...row.triage!,
        threadId: "",
        priority: "urgent",
        clientCode: "DRL",
        assignedElsewhere: true,
      },
    });
  await using screen = await render(agentsView());
  await screen.getByRole("button", { name: "Expand all" }).click();
  const first = screen.getByRole("article").first();
  await expect.element(first).toHaveAccessibleName("HT DRL DeepRed · Agents handling");
  const ally = screen.getByRole("article", { name: "HT ITA IT Ally · Agents handling" });
  await ally.getByRole("button", { name: "Check missing pay" }).click();
  await expect.element(ally.getByText("Missing hours")).toBeVisible();
  await expect.element(ally.getByText("Not checked yet")).not.toBeInTheDocument();
  await expect
    .element(ally.getByRole("button", { name: /Working now · Open in chat/ }))
    .toBeVisible();
  await ally.getByRole("button", { name: "Message agent about Check missing pay" }).click();
  await ally.getByRole("textbox", { name: "Message agent" }).fill("Have you confirmed the hours?");
  await userEvent.keyboard("{Enter}");
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0]![0].input).toMatchObject({
    threadId: "pay",
    dispatchMode: "queue",
    message: { text: "Have you confirmed the hours?" },
  });
  expect(send.mock.calls[0]![0].input.bootstrap).toBeUndefined();
  expect(JSON.parse(localStorage.getItem(key)!).bumps["connect:loop:1"]).toBeGreaterThan(0);
  await expect.element(first).toHaveAccessibleName("HT ITA IT Ally · Agents handling");
  await screen.rerender(<div />);
  await screen.rerender(agentsView());
  await expect.element(first).toHaveAccessibleName("HT ITA IT Ally · Agents handling");
  await screen.getByRole("searchbox").fill("AP");
  await screen.getByRole("button", { name: "Message agent about AP" }).click();
  await screen.getByRole("textbox").fill("AP update");
  await userEvent.keyboard("{Enter}");
  expect(send.mock.calls[1]![0].input).toMatchObject({ threadId: "ap", dispatchMode: "auto" });
});

it("keeps the Connect owner and proof independent of a linked chat approval", async () => {
  await page.viewport(1000, 900);
  using stack = new DisposableStack();
  const { row, project, threads, view } = liveFixture(stack);
  const pending = {
    ...threads[1]!,
    hasPendingApprovals: true,
    source: {
      ...threads[1]!.source,
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make("other-request"),
        kind: "command" as const,
        text: "Approve an unrelated action",
        createdAt: DateTime.makeUnsafe("2026-12-16T16:00:00Z"),
      },
    },
  };
  threads[1] = pending;
  const board = liveTriageBoard({
    primary: environmentId,
    projects: [project],
    threads: [pending],
    rows: [
      { ...row, status: "Client replied", triage: { ...row.triage!, assignedElsewhere: true } },
      {
        ...row,
        id: "connect:proved",
        area: "done",
        triage: { ...row.triage!, outcome: "proved_done" },
      },
    ],
    visits: {},
    now: Date.parse("2026-12-16T16:00:00Z"),
  });
  const points = board.tiers.flatMap((tier) => tier.boxes.flatMap((box) => box.points));
  const assigned = points.find((point) => point.id === row.id)!;
  expect(assigned.thread?.hasPendingApprovals).toBe(true);
  expect(triageProgress(assigned)).toBe("Assigned");
  expect(reviewBoundary(assigned)).toBe("For your information");
  expect(triageProgress(points.find((point) => point.id === "connect:proved")!)).toBe("Done");
  expect(points.some((point) => point.chatOnly && point.needs)).toBe(true);
  await using screen = await render(
    view({
      triage: { ...row.triage!, assignedElsewhere: true, unchecked: "" },
    }),
  );
  await screen.getByRole("button", { name: "Expand all" }).click();
  const ally = screen.getByRole("article", { name: "HT ITA IT Ally · Agents handling" });
  await ally.getByRole("button", { name: "Check missing pay" }).click();
  await expect.element(screen.getByText("For your information")).toBeVisible();
  await expect.element(ally.getByText("Not checked yet")).not.toBeInTheDocument();
});

it("separates Waiting, wakes on a revised Connect item, surfaces the next point and respects proof", async () => {
  await page.viewport(1000, 900);
  using stack = new DisposableStack();
  const { view, row } = liveFixture(stack);
  await using screen = await render(view());
  const ally = screen.getByRole("article", { name: "HT ITA IT Ally" });
  await ally.getByRole("button", { name: "More actions for Check missing pay?" }).click();
  await ally.getByRole("menuitem", { name: "Waiting on client" }).click();
  await ally.getByLabelText("Remind me").fill("2099-12-15");
  await ally.getByRole("button", { name: "Save waiting" }).click();
  await screen.rerender(
    view({
      triage: {
        ...row.triage!,
        owner: "Client contact",
        waitingOn: "Client",
        remind: "2099-12-15",
      },
    }),
  );
  await expect.element(screen.getByText("Waiting on client or vendor · 1")).toBeVisible();
  await expect.element(screen.getByRole("checkbox", { name: "AP" })).not.toBeInTheDocument();
  await expect.element(screen.getByText(/Settled \(/)).not.toBeInTheDocument();
  await screen.rerender(
    view({ status: "Client replied", triage: { ...row.triage!, revision: "2" } }),
  );
  await expect.element(ally.getByRole("button", { name: "Check missing pay?" })).toBeVisible();
  await expect.element(screen.getByText("Waiting on client or vendor · 1")).not.toBeInTheDocument();
  await screen.rerender(
    view({ area: "done", status: "Completed", triage: { ...row.triage!, outcome: "proved_done" } }),
  );
  await screen.getByRole("search").getByRole("button", { name: "Done" }).click();
  await expect.element(ally.getByRole("checkbox", { name: "Check missing pay" })).toBeDisabled();
  await ally.getByRole("button", { name: "Done", exact: true }).click();
  await expect.element(ally.getByText("Proved / FYI")).toBeVisible();
  for (const [outcome, label] of [
    ["not_needed", "Closed / Not needed"],
    ["answered", "Answered · Pending verify"],
  ] as const) {
    await screen.rerender(view({ area: "done", triage: { ...row.triage!, outcome } }));
    await expect.element(ally.getByText(label)).toBeVisible();
    await expect.element(ally.getByText("Proved / FYI")).not.toBeInTheDocument();
  }
});

it("links a unique same-day title in the right section before starting a chat", async () => {
  await page.viewport(1000, 900);
  using _toast = vi.spyOn(toastManager, "add").mockReturnValue("test");
  using stack = new DisposableStack();
  const { view, send, row } = liveFixture(stack);
  await using screen = await render(
    view({
      title: "Missing payroll",
      triage: { ...row.triage!, threadId: "", assignedElsewhere: true },
    }),
  );
  await screen.getByRole("button", { name: "Expand all" }).click();
  const ally = screen.getByRole("article", { name: "HT ITA IT Ally · Agents handling" });
  await ally.getByRole("button", { name: "Missing payroll" }).click();
  const buttons = ally.getByRole("button", { name: "Start chat for Missing payroll" });
  expect(buttons.all()).toHaveLength(1);
  using navigate = vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined);
  await ally.getByRole("button", { name: /Working now · Open in chat/ }).click();
  expect(navigate).toHaveBeenCalledWith(
    expect.objectContaining({ params: { environmentId, threadId: "pay" } }),
  );
  await buttons.first().click();
  expect(navigate).toHaveBeenCalledTimes(2);
  await ally.getByRole("button", { name: "Message agent about Missing payroll" }).click();
  expect(send).not.toHaveBeenCalled();
  await ally.getByRole("textbox").fill("Check this one");
  await userEvent.keyboard("{Enter}");
  expect(send.mock.calls[0]![0].input.threadId).toBe("pay");
  await expect
    .element(ally.getByRole("button", { name: "Message agent about Missing payroll" }))
    .toBeVisible();
  expect(buttons.all()).toHaveLength(1);
});

it("keeps Message agent on the original thread despite an old link in another section", async () => {
  await page.viewport(1000, 900);
  using _toast = vi.spyOn(toastManager, "add").mockReturnValue("test");
  using stack = new DisposableStack();
  const { view, send, key, threads, row } = liveFixture(stack);
  const agents = (extra: Partial<NonNullable<TodayEntry["triage"]>> = {}) =>
    view({ triage: { ...row.triage!, assignedElsewhere: true, ...extra } });
  await using screen = await render(agents());
  await screen.getByRole("button", { name: "Expand all" }).click();
  const ally = screen.getByRole("article", { name: "HT ITA IT Ally · Agents handling" });
  await ally.getByRole("button", { name: "Check missing pay" }).click();
  const other = makeThreadFixture({
    id: ThreadId.make("other"),
    sectionId: "deep",
    title: "Other chat",
  });
  threads.push(other);
  await screen.rerender(<div />);
  const stored = JSON.parse(
    localStorage.getItem(key) ?? '{"marks":{},"bumps":{},"expanded":[],"chats":{}}',
  );
  stored.chats[row.id] = {
    environmentId,
    threadId: other.id,
    sectionName: "HT DRL DeepRed",
  };
  localStorage.setItem(key, JSON.stringify(stored));
  await screen.rerender(agents());
  const message = ally.getByRole("button", { name: "Message agent about Check missing pay" });
  await message.click();
  await ally.getByRole("textbox").fill("Please check payroll");
  await ally.getByRole("button", { name: "Send message" }).click();
  expect(send.mock.calls[0]![0].input).toMatchObject({ threadId: "pay", dispatchMode: "queue" });
  await screen.rerender(agents({ threadId: "missing-owner" }));
  await expect.element(message).not.toBeInTheDocument();
  await screen.rerender(agents({ threadId: "" }));
  await expect.element(message).not.toBeInTheDocument();
});

it("undoes a card and individual checks newest first while keeping Waiting and text editing intact", async () => {
  using stack = new DisposableStack();
  const { view } = fixture(stack);
  await using screen = await render(<ToastProvider>{view}</ToastProvider>);
  const card = screen.getByRole("article", { name: group });
  await card.getByRole("button", { name: /Waiting · Abraham/ }).click();
  await card.getByRole("checkbox", { name: /Steve/ }).click();
  const undo = page.getByRole("button", { name: "Undo" });
  await expect.element(undo).toBeVisible();
  expect(undo.element().closest("[data-position]")?.getAttribute("data-position")).toBe(
    "bottom-right",
  );
  await undo.click();
  await expect.element(card.getByRole("checkbox", { name: /Steve/ })).not.toBeChecked();
  await card.getByRole("checkbox", { name: /Steve/ }).click();
  await card.getByRole("checkbox", { name: group }).click();
  await expect.element(card.getByText("2/2 settled")).toBeVisible();
  await screen.getByRole("button", { name: "Start chat for " + group }).click();
  await userEvent.keyboard("draft{Meta>}z{/Meta}");
  await expect.element(card.getByText("2/2 settled")).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await userEvent.keyboard("{Meta>}z{/Meta}");
  await expect.element(card.getByText("1/2 settled")).toBeVisible();
  await expect.element(card.getByText("Waiting (1)")).toBeVisible();
  await userEvent.keyboard("{Control>}z{/Control}");
  await expect.element(card.getByRole("checkbox", { name: /Steve/ })).not.toBeChecked();
  await expect.element(card.getByText("Waiting (1)")).toBeVisible();
});

it("removes the undo button after ten seconds without reopening the item", async () => {
  using stack = new DisposableStack();
  const { view } = fixture(stack);
  await using screen = await render(<ToastProvider>{view}</ToastProvider>);
  const check = screen.getByRole("checkbox", { name: /Steve/ }).element() as HTMLInputElement;
  const undo = page.getByRole("button", { name: "Undo" });
  {
    using _timers = fakeTimers();
    using close = vi.spyOn(bottomToastManager, "close");
    flushSync(() => check.click());
    vi.advanceTimersByTime(9_999);
    expect(undo.element()).toBeTruthy();
    expect(close).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(close).toHaveBeenCalledTimes(1);
  }
  await expect.element(screen.getByText("1/2 settled")).toBeVisible();
});

it("keeps the verified owner after Central midnight and drops an archived chat", async () => {
  await page.viewport(1000, 900);
  using stack = new DisposableStack();
  using _toast = vi.spyOn(toastManager, "add").mockReturnValue("test");
  const { view, threads, row } = liveFixture(stack);
  threads[1] = {
    ...threads[1]!,
    title: "12/15 Missing payroll",
    createdAt: "2026-12-16T05:55:00Z",
    updatedAt: "2026-12-16T15:00:00Z",
  };
  const agentsView = () => view({ triage: { ...row.triage!, assignedElsewhere: true } });
  await using screen = await render(agentsView());
  await screen.getByRole("button", { name: "Expand all" }).click();
  const ally = screen.getByRole("article", { name: "HT ITA IT Ally · Agents handling" });
  await ally.getByRole("button", { name: "Check missing pay" }).click();
  const message = ally.getByRole("button", { name: "Message agent about Check missing pay" });
  await expect.element(message).toBeVisible();
  threads[1] = { ...threads[1]!, archivedAt: "2026-12-16T15:10:00Z" };
  await screen.rerender(agentsView());
  await expect.element(message).not.toBeInTheDocument();
});

it("confirms a client check, saves Waiting and undoes both on Connect", async () => {
  await page.viewport(1000, 900);
  using stack = new DisposableStack();
  const { view, changeTriage } = liveFixture(stack);
  // Overdue item surfaces in Do first without a Needs-you bulk close box.
  await using screen = await render(view({ nextAt: "2026-12-15" }));
  const ally = screen.getByRole("article", { name: "HT ITA IT Ally" });
  await expect.element(ally.getByText("Due Tue Dec 15", { exact: true })).toBeVisible();
  await expect
    .element(ally.getByRole("checkbox", { name: /Close Connect/ }))
    .not.toBeInTheDocument();
  await ally.getByRole("button", { name: "More actions for Check missing pay?" }).click();
  await ally.getByRole("menuitem", { name: "Not needed" }).click();
  expect(changeTriage).toHaveBeenCalledWith(
    expect.objectContaining({ action: "settle", keys: ["payroll"], itemId: "connect:loop:1" }),
  );
  await userEvent.keyboard("{Meta>}z{/Meta}");
  expect(changeTriage).toHaveBeenLastCalledWith({ action: "undo", token: "receipt" });
  await ally.getByRole("button", { name: "More actions for Check missing pay?" }).click();
  await ally.getByRole("menuitem", { name: "Waiting on client" }).click();
  await ally.getByRole("combobox").selectOptions("Vendor");
  await ally.getByLabelText("Remind me").fill("2099-01-08");
  await ally.getByRole("button", { name: "Save waiting" }).click();
  expect(changeTriage).toHaveBeenLastCalledWith(
    expect.objectContaining({
      action: "wait",
      keys: ["payroll"],
      who: "Vendor",
      date: "2099-01-08",
    }),
  );
  await userEvent.keyboard("{Meta>}z{/Meta}");
  expect(changeTriage).toHaveBeenLastCalledWith({ action: "undo", token: "receipt" });
});

it("summarizes bulk review once and excludes routines", () => {
  using stack = new DisposableStack();
  const { row, project } = liveFixture(stack);
  const { triage: _triage, ...plain } = row;
  const board = liveTriageBoard({
    primary: environmentId,
    projects: [project],
    threads: [],
    visits: {},
    now: Date.parse("2026-12-16"),
    rows: [
      { ...plain, id: "schedule:job" },
      ...Array.from({ length: 192 }, (_, i) => ({
        ...plain,
        id: "review:" + i,
        review: { id: String(i), version: "v", facts: [], choices: [] },
      })),
      { ...row, title: "Sales tax due Dec 23" },
    ],
  });
  const points = board.tiers.flatMap((t) => t.boxes.flatMap((b) => b.points));
  expect(points).toHaveLength(2);
  expect(points[0]?.due).toBe("2026-12-23");
  expect(points[1]?.text).toBe("192 transactions to review in Dragon Review");
});

it("returns from a linked chat to the same scroll position and open details", async () => {
  await page.viewport(1000, 900);
  using stack = new DisposableStack();
  const { view } = liveFixture(stack);
  let inserted = 0;
  const board = () => (
    <div className="h-64 overflow-y-auto">
      <div style={{ height: inserted }} />
      <div className="h-96" />
      {view()}
      <div className="h-96" />
    </div>
  );
  await using screen = await render(board());
  using navigate = vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined);
  await screen.getByRole("button", { name: "Check missing pay?" }).click();
  const more = screen.getByRole("button", { name: "More actions for Check missing pay?" });
  more.element().scrollIntoView({ block: "center" });
  const top = screen.container.firstElementChild!.scrollTop;
  expect(top).toBeGreaterThan(0);
  await more.click();
  await screen.getByRole("menuitem", { name: "Open chat" }).click();
  expect(navigate).toHaveBeenCalledWith(
    expect.objectContaining({ params: { environmentId, threadId: "pay" } }),
  );
  await screen.rerender(<div>Chat</div>);
  inserted = 105;
  await screen.rerender(board());
  await expect.element(screen.getByText("Missing hours")).toBeVisible();
  expect(screen.container.firstElementChild!.scrollTop).toBe(top + inserted);
});

it("undoes a newer check on an unmounted board before the visible board", async () => {
  await page.viewport(1000, 900);
  using stack = new DisposableStack();
  const original = fixture(stack);
  const live = liveFixture(stack);
  await using screen = await render(original.view);
  await screen.getByRole("checkbox", { name: /Steve/ }).click();
  await screen.rerender(live.view());
  await screen.getByRole("button", { name: "More actions for Check missing pay?" }).click();
  await screen.getByRole("menuitem", { name: "Not needed" }).click();
  await screen.rerender(original.view);
  await userEvent.keyboard("{Meta>}z{/Meta}");
  await expect.element(screen.getByText("1/2 settled")).toBeVisible();
  expect(live.changeTriage).toHaveBeenLastCalledWith({ action: "undo", token: "receipt" });
});

it("refuses two loops sharing a title and recovers a verified source with missing client metadata", () => {
  using stack = new DisposableStack();
  const { threads, project, row } = liveFixture(stack);
  threads.push(
    makeThreadFixture({
      id: ThreadId.make("hidden"),
      sectionId: "ally",
      title: "[private] do not show",
    }),
  );
  const item = { ...row, title: "Missing payroll", triage: { ...row.triage!, threadId: "" } };
  const board = liveTriageBoard({
    primary: environmentId,
    projects: [project],
    threads,
    now: Date.parse("2026-12-16T16:00:00Z"),
    visits: {},
    rows: [
      item,
      { ...item, id: "another" },
      { ...item, id: "stale", sectionId: "missing", client: "Ally" },
      { ...row, id: "source", client: "", triage: { ...row.triage!, clientCode: "" } },
    ],
  });
  expect(
    board.tiers
      .flatMap((t) => t.boxes.flatMap((b) => b.points))
      .some((p) => p.thread?.id === "hidden"),
  ).toBe(false);
  const items = board.tiers
    .flatMap((t) => t.boxes.flatMap((b) => b.points))
    .filter((p) => !p.chatOnly);
  expect(items.map((p) => p.link?.threadId ?? p.titleMatch?.thread.id)).toEqual([
    undefined,
    undefined,
    "pay",
    undefined,
  ]);
});

it("keeps the chat launched for a loop after a rename even if a different chat takes its title", async () => {
  await page.viewport(1000, 900);
  using stack = new DisposableStack();
  const { view, row, threads, key } = liveFixture(stack);
  using _minute = vi.spyOn(minuteTick, "getSnapshot").mockReturnValue("2026-12-16T16:00");
  const saved = makeThreadFixture({
    id: ThreadId.make("saved"),
    title: "Updated title",
    sectionId: "ally",
    createdAt: "2026-12-16T15:25:00Z",
  });
  threads.push(saved);
  localStorage.setItem(
    key,
    JSON.stringify({
      marks: {},
      bumps: {},
      expanded: [],
      chats: { [row.id]: { environmentId, sectionName: "HT ITA IT Ally", threadId: saved.id } },
    }),
  );
  await using screen = await render(
    view({
      title: "Missing payroll",
      triage: { ...row.triage!, threadId: "", assignedElsewhere: true },
    }),
  );
  await screen.getByRole("button", { name: "Expand all" }).click();
  using navigate = vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined);
  await screen.getByRole("button", { name: "Missing payroll" }).click();
  await screen.getByRole("button", { name: "Message agent about Missing payroll" }).first().click();
  await expect.element(screen.getByText("Message agent · Updated title")).toBeVisible();
  expect(navigate).not.toHaveBeenCalled();
});

const handoff = {
  revision: "1",
  savedAt: "2026-12-16T19:05:00Z",
  threadId: "pay",
  projectId,
  sectionId: "ally",
  item: "connect:loop:1",
  title: "",
  think: "Two hours were missing from the time sheet.",
  fix: "Use the approved time sheet for Friday.",
  changed: "The total went from 36 hours to 38.",
  unchecked: "Check the next pay stub.",
};

it("expands Done, restores the search and sends only to the same chat", async () => {
  await page.viewport(1000, 900);
  using stack = new DisposableStack();
  using toast = vi.spyOn(toastManager, "add").mockReturnValue("test");
  const { view, send, row } = liveFixture(stack);
  const board = () =>
    view({ area: "done", triage: { ...row.triage!, outcome: "proved_done" } }, [
      handoff,
      { ...handoff, savedAt: "2026-12-16T18:00:00Z", changed: "Earlier update." },
    ]);
  await using screen = await render(board());
  using navigate = vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined);
  const search = screen.getByRole("searchbox");
  await search.fill("payroll missing ally");
  await screen.getByRole("combobox", { name: "Filter by client" }).selectOptions("HT ITA IT Ally");
  const filter = screen.getByRole("search").getByRole("button", { name: "Done" });
  await filter.click();
  const article = screen.getByRole("article", { name: "HT ITA IT Ally" });
  await article.getByRole("button", { name: "Done", exact: true }).click();
  expect(navigate).not.toHaveBeenCalled();
  for (const value of [handoff.think, handoff.fix, handoff.changed, handoff.unchecked])
    await expect.element(article.getByText(value)).toBeVisible();
  await article.getByRole("button", { name: "Open chat" }).click();
  expect(navigate).toHaveBeenCalledWith(
    expect.objectContaining({ params: { environmentId, threadId: "pay" } }),
  );
  await screen.rerender(<div>Chat</div>);
  await screen.rerender(board());
  await expect.element(search).toHaveValue("payroll missing ally");
  await expect.element(filter).toHaveAttribute("aria-pressed", "true");
  await expect.element(screen.getByRole("combobox")).toHaveValue("HT ITA IT Ally");
  await article.getByRole("textbox", { name: "Ask a question" }).fill("Was Friday included?");
  await article.getByRole("button", { name: "Send question" }).click();
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0]![0]).toMatchObject({
    environmentId,
    input: { threadId: "pay", dispatchMode: "queue", message: { text: "Was Friday included?" } },
  });
  expect(send.mock.calls[0]![0].input.bootstrap).toBeUndefined();
  expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Question sent" }));
});

it("displays partial item-bound answers on unlinked items without bypassing a linked local chat", async () => {
  using stack = new DisposableStack();
  const { view, row } = liveFixture(stack);
  const itemBound = {
    revision: "1",
    savedAt: "2026-12-16T19:10:00Z",
    threadId: "",
    projectId: "",
    sectionId: "",
    item: row.id,
    title: "",
    think: "Millie confirmed the $2,858.00 Ohio sales tax filing matched QuickBooks.",
    fix: "",
    changed: "Recorded the $2,858.00 confirmation on Connect.",
    unchecked: "",
  };
  await using screen = await render(
    view(
      {
        area: "done",
        triage: { ...row.triage!, outcome: "proved_done", threadId: "" },
      },
      [itemBound],
    ),
  );
  await screen.getByRole("searchbox").fill("Check missing pay");
  const article = screen.getByRole("article", { name: "HT ITA IT Ally" });
  await article.getByRole("button", { name: "Done", exact: true }).click();
  await expect.element(article.getByText("What we think")).toBeVisible();
  await expect.element(article.getByText(itemBound.think)).toBeVisible();
  await expect.element(article.getByText("What changed")).toBeVisible();
  await expect.element(article.getByText(itemBound.changed)).toBeVisible();
  await expect.element(article.getByText("The fix", { exact: true })).not.toBeInTheDocument();
  await expect
    .element(article.getByText("Not checked yet", { exact: true }))
    .not.toBeInTheDocument();
  // When the item IS linked to a local T3 chat (visible OR invisible/excluded), an item-bound record must not bypass thread binding
  await screen.rerender(
    view(
      {
        area: "done",
        triage: { ...row.triage!, outcome: "proved_done", threadId: "pay" },
      },
      [itemBound],
    ),
  );
  await expect.element(article.getByText(itemBound.changed)).not.toBeInTheDocument();
  await screen.rerender(
    view(
      {
        area: "done",
        triage: { ...row.triage!, outcome: "proved_done", threadId: "hidden-private-owner" },
      },
      [itemBound],
    ),
  );
  await expect.element(article.getByText(itemBound.changed)).not.toBeInTheDocument();
});

it("keeps an open task out of Done when an agent finishes", async () => {
  await page.viewport(1000, 900);
  using stack = new DisposableStack();
  const { view, threads } = liveFixture(stack);
  threads[1] = makeThreadFixture({
    id: ThreadId.make("pay"),
    sectionId: "ally",
    settledOverride: "settled",
  });
  await using screen = await render(view({}, [handoff]));
  await screen.getByRole("searchbox").fill("Check missing pay");
  await screen.getByRole("search").getByRole("button", { name: "Done" }).click();
  await expect.element(screen.getByText("No matching items.")).toBeVisible();
  await screen.getByRole("search").getByRole("button", { name: "Open" }).click();
  await screen.getByRole("article").getByRole("button", { name: "Background" }).click();
  await expect
    .element(screen.getByRole("article").getByRole("button", { name: /More actions/ }))
    .toBeVisible();
});

it("retains a verified launch over an older owner after completion and hides superseded answers", async () => {
  using stack = new DisposableStack();
  using toast = vi.spyOn(toastManager, "add").mockReturnValue("test");
  using _minute = vi.spyOn(minuteTick, "getSnapshot").mockReturnValue("2026-12-16T20:00");
  const { threads, row, view, key, send } = liveFixture(stack);
  threads[1] = { ...threads[1]!, createdAt: "2026-12-15T16:00:00Z", title: "12/15 Old payroll" };
  const fresh = makeThreadFixture({
    id: ThreadId.make("fresh"),
    sectionId: "ally",
    title: "New hours",
    createdAt: "2026-12-16T16:00:00Z",
    latestUserMessageAt: "2026-12-16T19:30:00Z",
  });
  threads.push(fresh);
  localStorage.setItem(
    key,
    JSON.stringify({
      marks: {},
      bumps: {},
      expanded: [],
      chats: {
        [row.id]: {
          environmentId,
          projectId,
          sectionId: "ally",
          sectionName: "HT ITA IT Ally",
          threadId: fresh.id,
        },
      },
    }),
  );
  await using screen = await render(view({ area: "done" }, [{ ...handoff, threadId: "fresh" }]));
  await screen.getByRole("searchbox").fill("check missing pay");
  const item = screen.getByRole("article");
  await item.getByRole("button", { name: "Done", exact: true }).click();
  await expect.element(item.getByText(handoff.changed)).not.toBeInTheDocument();
  await expect.element(item.getByText("Adds two hours")).not.toBeInTheDocument();
  await expect.element(item.getByText("New hours")).toBeVisible();
  threads[1] = {
    ...threads[1]!,
    createdAt: "2026-12-16T14:00:00Z",
    title: "12/16 Earlier payroll",
  };
  await screen.rerender(view({ area: "done" }, [{ ...handoff, threadId: "fresh" }]));
  await expect.element(item.getByText("New hours")).toBeVisible();
  await item.getByRole("textbox").fill("Is there an update?");
  await item.getByRole("button", { name: "Send question" }).click();
  expect(send.mock.calls[0]![0].input.threadId).toBe("fresh");
  expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Question sent" }));
});

it("hides empty sections and keeps the linked question usable without a report", async () => {
  using stack = new DisposableStack();
  using toast = vi.spyOn(toastManager, "add").mockReturnValue("test");
  const { view, row, send } = liveFixture(stack);
  const empty = {
    ...handoff,
    think: "No assessment recorded.",
    fix: "  N/A ",
    changed: "No change recorded.",
    unchecked: "Verify the result after your decision.",
  };
  const done = { area: "done" as const };
  await using screen = await render(
    view(done, [{ ...empty, changed: "No changes were made to Friday’s hours." }]),
  );
  await screen.getByRole("searchbox").fill("Check missing pay");
  const item = screen.getByRole("article");
  await item.getByRole("button", { name: "Done", exact: true }).click();
  await expect.element(item.getByText("What changed")).toBeVisible();
  await expect.element(item.getByText("No changes were made to Friday’s hours.")).toBeVisible();
  for (const label of [
    "What we think",
    "The fix",
    "Not checked yet",
    "Verify the result after your decision.",
  ])
    await expect.element(item.getByText(label, { exact: true })).not.toBeInTheDocument();
  await screen.rerender(view(done, [empty]));
  expect(item.element().querySelector("dl")).toBeNull();
  await expect.element(item.getByText("Missing hours")).toBeVisible();
  await expect.element(item.getByText("Review Open Items (Connect)")).not.toBeInTheDocument();
  const missing = {
    detail: "No update recorded yet.",
    triage: { ...row.triage!, fix: " ", changes: "", unchecked: "No further step recorded." },
  };
  const boilerplate = "Not checked yet: Verify the result after your decision.";
  await screen.rerender(
    view({
      ...done,
      detail: "Two hours missing.",
      triage: { ...missing.triage, facts: [boilerplate, "Friday was omitted."] },
    }),
  );
  await expect.element(item.getByText("Two hours missing.")).toBeVisible();
  await expect.element(item.getByText(boilerplate)).not.toBeInTheDocument();
  await screen.rerender(
    view({ ...done, ...missing, triage: { ...missing.triage, threadId: "unlinked" } }),
  );
  expect(item.element().querySelector("dl")).toBeNull();
  await expect.element(item.getByText("Review Open Items (Connect)")).toBeVisible();
  await screen.rerender(view({ ...done, ...missing }));
  expect(item.element().querySelector("dl")).toBeNull();
  await expect.element(item.getByRole("button", { name: "Open chat" })).toBeVisible();
  await item.getByRole("textbox", { name: "Ask a question" }).fill("Are the hours final?");
  await item.getByRole("button", { name: "Send question" }).click();
  expect(send.mock.calls[0]![0].input).toMatchObject({
    threadId: "pay",
    message: { text: "Are the hours final?" },
  });
  expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Question sent" }));
  await screen.rerender(view(missing));
  expect(item.element().querySelector("dl")).toBeNull();
  await expect.element(item.getByRole("textbox", { name: "Ask a question" })).toBeVisible();
});

it("shows a real chat update when the report is blank and ignores completion checklists", async () => {
  using stack = new DisposableStack();
  const { view, threads } = liveFixture(stack);
  const pay = threads[1]!;
  threads[1] = {
    ...pay,
    source: {
      ...pay.source,
      latestVisibleMessage: {
        id: MessageId.make("latest"),
        updatedAt: DateTime.makeUnsafe("2026-12-16T19:00:00Z"),
        text: "The corrected report is ready.",
        role: "assistant",
      },
    },
  };
  await using screen = await render(
    view({}, [
      { ...handoff, think: "", changed: "", fix: "", unchecked: "Report saved and verified" },
    ]),
  );
  await screen.getByRole("button", { name: "Check missing pay?" }).click();
  await expect.element(screen.getByText("Latest update")).toBeVisible();
  await expect.element(screen.getByText(/The corrected report is ready/)).toBeVisible();
  await expect.element(screen.getByText("Not checked yet")).not.toBeInTheDocument();
});

it("keeps the first task in reach with large text on a phone in one-at-a-time mode and hides bulk close", async () => {
  using stack = new DisposableStack();
  const { view, row } = liveFixture(stack);
  await page.viewport(390, 844);
  const root = document.documentElement;
  const size = root.style.fontSize;
  try {
    root.style.fontSize = "21px";
    await using screen = await render(view({}, [], { title: "Should we approve Invoice 413?" }));
    await expect.element(screen.getByText("Decision 1 of 2")).toBeVisible();
    const heading = screen.getByRole("heading", { name: "Should we approve Invoice 413?" });
    await expect.element(heading).toBeVisible();
    expect(heading.element().getBoundingClientRect().bottom).toBeLessThan(innerHeight);
    const yesBtn = screen.getByRole("button", { name: "Yes", exact: true });
    const noBtn = screen.getByRole("button", { name: "No", exact: true });
    await expect.element(yesBtn).toBeVisible();
    await expect.element(noBtn).toBeVisible();
    expect(yesBtn.element().getBoundingClientRect().bottom).toBeLessThan(innerHeight);
    await screen.getByRole("button", { name: "Next" }).click();
    await expect.element(screen.getByText("Decision 2 of 2")).toBeVisible();
    await expect.element(screen.getByRole("heading", { name: "Check missing pay?" })).toBeVisible();
    await screen.getByRole("button", { name: "Full list (2)" }).click();
    await screen.getByRole("button", { name: "Filters" }).click();
    await expect.element(screen.getByRole("button", { name: "Due date" })).toBeVisible();
    await screen.getByRole("button", { name: "Collapse all" }).click();
    await expect
      .element(screen.getByRole("button", { name: "Should we approve Invoice 413?" }))
      .not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Expand all" }).click();
    await expect
      .element(screen.getByRole("button", { name: "Should we approve Invoice 413?" }))
      .toBeVisible();
    await screen.rerender(view({ triage: { ...row.triage!, assignedElsewhere: true } }));
    await expect
      .element(screen.getByRole("checkbox", { name: /Close Connect/ }))
      .not.toBeInTheDocument();
  } finally {
    root.style.fontSize = size;
    await page.viewport(1000, 900);
  }
});

it("shows urgent Do first, question-matched buttons, live agent wake-up with Undo, Snoozed drawer, held-back strip, and proved-only digest", async () => {
  await page.viewport(1000, 900);
  using minute = vi.spyOn(minuteTick, "getSnapshot").mockReturnValue("2026-12-16T18:00");
  using stack = new DisposableStack();
  const { send, project, row, changeTriage } = liveFixture(stack);
  const orlaThread = makeThreadFixture({
    id: ThreadId.make(ORLA_THREAD_ID),
    projectId: project.id,
    title: "Orla",
  });
  const rows: TodayEntry[] = [
    {
      ...row,
      id: "connect:urgent-signin",
      client: "IT Ally, LLC",
      title: "Verify sign-in alert",
      detail: "Unusual sign-in reported.",
      area: "needs",
      triage: {
        ...row.triage!,
        actionKey: "k-signin",
        answerKey: "k-signin",
        question: "Was the Dec 14 sign-in from Eagan on a Mac at 1:46 PM Central yours?",
        priority: "urgent",
        workKind: "access_alert",
        owner: "Christine",
        actingOwner: "Millie",
        threadId: "",
      },
    },
    {
      ...row,
      id: "connect:approve-draft",
      client: "IT Ally, LLC",
      title: "May we send the AR draft about $34,772.76?",
      detail: "A Dec 16 draft covers three invoices.",
      area: "needs",
      nextAt: "2026-12-23",
      triage: {
        ...row.triage!,
        actionKey: "k-ar",
        answerKey: "k-ar",
        actionTitle: "Approve sending AR follow-up draft",
        question: "May we send the AR draft about $34,772.76?",
        owner: "Christine",
        actingOwner: "Millie",
        yesEffect: "Millie releases the AR draft.",
        noEffect: "Stays in Drafts on hold.",
        threadId: "",
        sourceLabel: "Outlook email",
        sourceAt: "2026-12-16T14:35:00Z",
      },
    },
    {
      ...row,
      id: "connect:self-task",
      client: "IT Ally, LLC",
      title: "Can you renew the QuickBooks connection for Nov sales tax due Dec 23?",
      detail: "Disconnected feed.",
      area: "needs",
      nextAt: "2026-12-23",
      triage: {
        ...row.triage!,
        actionKey: "k-qbo",
        answerKey: "k-qbo",
        question: "Can you renew the QuickBooks connection for Nov sales tax due Dec 23?",
        workKind: "tax_access",
        owner: "Christine",
        threadId: "",
      },
    },
    {
      ...row,
      id: "connect:two-part",
      client: "IT Ally, LLC",
      title:
        "Should we pay $660 on invoices 2021213 and 2021214, and what payment date can we send them?",
      detail: "Two open invoices.",
      area: "needs",
      triage: {
        ...row.triage!,
        actionKey: "k-twopart",
        answerKey: "k-twopart",
        question:
          "Should we pay $660 on invoices 2021213 and 2021214, and what payment date can we send them?",
        owner: "Christine",
        actingOwner: "Millie",
        threadId: "",
      },
    },
    {
      ...row,
      id: "connect:snoozed-item",
      client: "IT Ally, LLC",
      title: "Should we confirm the deferred vendor note?",
      detail: "Deferred until tomorrow morning.",
      area: "needs",
      triage: {
        ...row.triage!,
        actionKey: "k-snooze",
        answerKey: "k-snooze",
        question: "Should we confirm the deferred vendor note?",
        snoozedUntil: "2026-12-18T14:00:00Z",
        owner: "Christine",
        threadId: "",
      },
    },
    {
      ...row,
      id: "connect:done-today",
      client: "DeepRed",
      title: "Filed November Ohio sales tax return",
      area: "done",
      lastAt: "2026-12-16T15:00:00Z",
      triage: {
        ...row.triage!,
        clientCode: "DRL",
        outcome: "proved_done",
        threadId: "",
      },
    },
    {
      ...row,
      id: "connect:dismissed-today",
      client: "DeepRed",
      title: "Dismissed old follow-up",
      area: "done",
      lastAt: "2026-12-16T15:30:00Z",
      triage: {
        ...row.triage!,
        clientCode: "DRL",
        outcome: "not_needed",
        threadId: "",
      },
    },
  ];
  const board = liveTriageBoard({
    primary: environmentId,
    projects: [project],
    threads: [orlaThread],
    rows,
    visits: {},
    now: Date.parse("2026-12-16T18:00:00Z"),
  });
  await using screen = await render(
    <ToastProvider>
      <OrlaTriageCard
        live
        board={board}
        host={{
          environmentId,
          project,
          threads: [orlaThread],
          heldBack: [
            {
              id: "connect:held-1",
              client: "IT Ally, LLC",
              owner: "Orla",
              reason: "Needs plain wording",
              detail: "Rewrite without an email address.",
            },
          ],
          changeTriage,
          activeModel: shell.modelSelection,
          settings: DEFAULT_SERVER_SETTINGS,
          available: true,
          startTurn: send,
        }}
      />
    </ToastProvider>,
  );

  // Top summary shows Needs you, Snoozed, Waiting, Agents, and Held for cleanup
  await expect.element(screen.getByText(/4 need you/)).toBeVisible();
  await expect.element(screen.getByText(/1 snoozed/)).toBeVisible();
  await expect.element(screen.getByText(/1 held for cleanup/)).toBeVisible();

  // Evening digest counts ONLY proved_done (ignores not_needed dismissal)
  await expect.element(screen.getByText(/1 item across 1 client/)).toBeVisible();

  // Visible held-back cleanup strip
  await expect
    .element(screen.getByText(/1 item held for cleanup · Orla is fixing it/))
    .toBeVisible();

  // Do first puts the urgent sign-in check first with Yes + No and NO Not now button
  await expect.element(screen.getByText("Do first · 1")).toBeVisible();
  const doFirst = screen.getByRole("article", { name: "HT ITA IT Ally" }).first();
  await expect.element(doFirst.getByText("Urgent", { exact: true })).toBeVisible();
  await expect.element(doFirst.getByRole("button", { name: "Yes", exact: true })).toBeVisible();
  await expect.element(doFirst.getByRole("button", { name: "No", exact: true })).toBeVisible();
  await expect.element(doFirst.getByRole("button", { name: "Not now" })).not.toBeInTheDocument();

  // Click No with an optional reason -> saves to Connect AND wakes Orla thread AND shows Sent to your team
  await doFirst.getByRole("button", { name: "No", exact: true }).click();
  await doFirst
    .getByRole("textbox", { name: /Optional reason for saying No/ })
    .fill("Not mine, lock card");
  await doFirst.getByRole("button", { name: "Send No" }).click();
  expect(changeTriage).toHaveBeenCalledWith(
    expect.objectContaining({
      action: "answer",
      keys: ["k-signin"],
      reply: "No",
      note: "Not mine, lock card",
      routeTo: "Millie",
      itemId: "connect:urgent-signin",
      expectedQuestion: "Was the Dec 14 sign-in from Eagan on a Mac at 1:46 PM Central yours?",
      expectedOwner: "Millie",
    }),
  );
  expect(send).toHaveBeenCalled();
  await expect.element(screen.getByText(/Sent to your team · 1/)).toBeVisible();

  // Undo restores Connect AND sends stand-down to the woken thread
  await page.getByRole("button", { name: "Undo" }).click();
  expect(changeTriage).toHaveBeenLastCalledWith({ action: "undo", token: "receipt" });
  expect(send).toHaveBeenCalledTimes(2);

  // Regular client card has NO bulk close, shows self-task Done button and two-part Yes + payment date
  const ally = screen.getByRole("article", { name: "HT ITA IT Ally" }).nth(1);
  await expect
    .element(ally.getByRole("checkbox", { name: /Close Connect/ }))
    .not.toBeInTheDocument();
  await expect.element(ally.getByRole("button", { name: "Done, I did it" })).toBeVisible();
  await expect.element(ally.getByRole("button", { name: "Yes + payment date" })).toBeVisible();
  // Unclear owner defaults to Orla with honest default text
  await expect
    .element(ally.getByText(/Goes to Orla\. Nothing moves money or emails a client on its own\./))
    .toBeVisible();
  // Explicit yesEffect renders when stored on the item
  await expect.element(ally.getByText(/Millie releases the AR draft\./)).toBeVisible();

  // Expanding Background has NO "Stored task:" and NO "Open Dragon Review"
  await ally.getByRole("button", { name: "Background" }).first().click();
  await expect.element(ally.getByText(/Stored task:/)).not.toBeInTheDocument();
  await expect
    .element(ally.getByRole("button", { name: /Open Dragon Review/ }))
    .not.toBeInTheDocument();

  // Two-part question submits both Yes and payment date
  await ally.getByRole("button", { name: "Yes + payment date" }).click();
  await ally.getByLabelText("Payment date").fill("2026-12-22");
  await ally.getByRole("button", { name: "Send answer" }).click();
  expect(changeTriage).toHaveBeenLastCalledWith(
    expect.objectContaining({
      action: "answer",
      keys: ["k-twopart"],
      reply: "Yes, payment date Tue Dec 22",
      routeTo: "Millie",
    }),
  );

  // Ask a question keeps item on Needs you and shows "You asked ... waiting for a reply"
  await ally.getByRole("button", { name: "Ask a question" }).first().click();
  await ally
    .getByRole("textbox", { name: "Ask a question for Millie" })
    .fill("Is the dispute still open?");
  await ally.getByRole("button", { name: "Send question" }).click();
  expect(changeTriage).toHaveBeenLastCalledWith(
    expect.objectContaining({
      action: "ask",
      keys: ["k-ar"],
      note: "Is the dispute still open?",
      routeTo: "Millie",
    }),
  );
  await expect.element(ally.getByText(/You asked Millie at .*waiting for a reply/)).toBeVisible();

  // Snoozed drawer shows return time and Bring back now button
  await screen.getByRole("button", { name: "Snoozed · 1" }).click();
  await expect.element(screen.getByText(/Back on your list Fri 8 AM/)).toBeVisible();
  await screen.getByRole("button", { name: "Bring back now" }).click();
  expect(changeTriage).toHaveBeenLastCalledWith(
    expect.objectContaining({
      action: "unsnooze",
      keys: ["k-snooze"],
    }),
  );

  // After Central midnight (12:40 AM Dec 17), Dec 16 completed work does not show as "Done today"
  await screen.unmount();
  minute.mockReturnValue("2026-12-17T06:40");
  await using afterMidnight = await render(
    <ToastProvider>
      <OrlaTriageCard
        live
        board={board}
        host={{
          environmentId,
          project,
          threads: [orlaThread],
          heldBack: [],
          changeTriage,
          activeModel: shell.modelSelection,
          settings: DEFAULT_SERVER_SETTINGS,
          available: true,
          startTurn: send,
        }}
      />
    </ToastProvider>,
  );
  await expect.element(afterMidnight.getByText(/Done today:/)).not.toBeInTheDocument();
});

it("shows morning summary, New/Changed tags, caught-up summary, Nudge, More menu, inline conflict retry, keyboard flow, and topic grouping", async () => {
  await page.viewport(1000, 900);
  using _minute = vi.spyOn(minuteTick, "getSnapshot").mockReturnValue("2026-12-16T18:00");
  using stack = new DisposableStack();
  using toast = vi.spyOn(toastManager, "add").mockReturnValue("test");
  const { send, project, row, changeTriage, markTriageSeen } = liveFixture(stack);
  const orlaThread = makeThreadFixture({
    id: ThreadId.make(ORLA_THREAD_ID),
    projectId: project.id,
    title: "Orla",
  });
  const rows: TodayEntry[] = [
    {
      ...row,
      id: "connect:bw-needs",
      client: "IT Ally, LLC",
      title: "Should we pay $555 to BluWave?",
      detail: "Invoice ready.",
      area: "needs",
      nextAt: "2026-12-19",
      triage: {
        ...row.triage!,
        actionKey: "k-bw-needs",
        answerKey: "k-bw-needs",
        question: "Should we pay $555 to BluWave?",
        owner: "Christine",
        actingOwner: "Millie",
        threadId: "",
      },
    },
    {
      ...row,
      id: "connect:bw-wait-1",
      client: "IT Ally, LLC",
      title: "BluWave referral matches pending from partner",
      detail: "Waiting on partner email.",
      area: "working",
      triage: {
        ...row.triage!,
        actionKey: "k-bw-wait-1",
        owner: "Client contact",
        actingOwner: "Millie",
        waitingOn: "Vendor",
        remind: "2026-12-21",
        threadId: "",
      },
    },
    {
      ...row,
      id: "connect:bw-wait-2",
      client: "IT Ally, LLC",
      title: "BluWave match two payments to invoices",
      detail: "Waiting on breakdown.",
      area: "working",
      triage: {
        ...row.triage!,
        actionKey: "k-bw-wait-2",
        owner: "Client contact",
        actingOwner: "Millie",
        waitingOn: "Client",
        remind: "2026-12-22",
        threadId: "",
      },
    },
    {
      ...row,
      id: "connect:returned-wait",
      client: "DeepRed",
      title: "Imprimus $36,000 installment follow-up",
      detail: "Expected Dec 14.",
      area: "needs",
      triage: {
        ...row.triage!,
        clientCode: "DRL",
        actionKey: "k-ret",
        answerKey: "k-ret",
        question: "Should we follow up on the missed $36,000 installment?",
        owner: "Christine",
        actingOwner: "Tricia",
        waitingReturned: true,
        waitingReturnReason: "Follow-up due Dec 15",
        threadId: "",
      },
    },
  ];
  const sightings: import("@t3tools/contracts").TriageSightings = {
    digest: {
      sinceAt: Date.parse("2026-12-15T23:00:00Z"),
      sinceLabel: "5 PM yesterday",
      newCount: 1,
      changedCount: 1,
      answeredByAgents: 2,
      clientReplied: 1,
      summaryLine:
        "Since 5 PM yesterday: 1 new, 1 changed, 2 answered by agents, 1 client replied.",
    },
    items: {
      "connect:bw-needs": {
        firstSeenAt: Date.parse("2026-12-15T22:00:00Z"),
        meaningfulChangedAt: Date.parse("2026-12-16T15:00:00Z"),
        isNew: false,
        changedSummary: "due Dec 15 → Dec 19",
      },
      "connect:returned-wait": {
        firstSeenAt: null,
        meaningfulChangedAt: null,
        isNew: true,
        changedSummary: "",
      },
    },
  };
  const board = liveTriageBoard({
    primary: environmentId,
    projects: [project],
    threads: [orlaThread],
    rows,
    visits: {},
    now: Date.parse("2026-12-16T18:00:00Z"),
  });
  await using screen = await render(
    <ToastProvider>
      <OrlaTriageCard
        live
        board={board}
        host={{
          environmentId,
          project,
          threads: [orlaThread],
          triageSightings: sightings,
          createThread: async () => AsyncResult.success(undefined),
          changeTriage,
          markTriageSeen,
          activeModel: shell.modelSelection,
          settings: DEFAULT_SERVER_SETTINGS,
          available: true,
          startTurn: send,
        }}
      />
    </ToastProvider>,
  );

  // Finding 6: Morning summary + New + Changed tags
  await expect
    .element(
      screen.getByText(
        "Since 5 PM yesterday: 1 new, 1 changed, 2 answered by agents, 1 client replied.",
      ),
    )
    .toBeVisible();
  await expect.element(screen.getByText("New", { exact: true })).toBeVisible();
  await expect.element(screen.getByText("Changed: due Dec 15 → Dec 19")).toBeVisible();

  // Finding 6: debounced markTriageSeen records ONLY currently displayed Connect IDs (not collapsed Waiting items)
  await expect.poll(() => markTriageSeen.mock.calls.length, { timeout: 3000 }).toBeGreaterThan(0);
  expect(markTriageSeen.mock.calls[0]![0]).toEqual(
    expect.arrayContaining(["connect:bw-needs", "connect:returned-wait"]),
  );
  expect(markTriageSeen.mock.calls[0]![0]).not.toContain("connect:bw-wait-1");
  expect(markTriageSeen.mock.calls[0]![0]).not.toContain("connect:bw-wait-2");

  // Finding 13: One-line desktop keyboard hint
  await expect
    .element(
      screen.getByText(
        "Keys: ↑↓ move · Y Yes · N No · S Not now · A Ask · Enter Background · / Search",
      ),
    )
    .toBeVisible();

  // Finding 15: Cross-lane BluWave topic header with expandable related Waiting items
  await expect.element(screen.getByText("BluWave · 3 open, 1 needs you")).toBeVisible();
  await screen.getByRole("button", { name: /2 related/ }).click();
  await expect
    .element(screen.getByText("BluWave referral matches pending from partner"))
    .toBeVisible();

  // Finding 8: Overdue waiting return tag + one-tap Nudge
  await expect.element(screen.getByText("Follow-up due Dec 15")).toBeVisible();
  await screen.getByRole("button", { name: "Nudge Tricia" }).click();
  expect(changeTriage).toHaveBeenLastCalledWith(
    expect.objectContaining({ action: "nudge", keys: ["k-ret"], routeTo: "Tricia" }),
  );
  await expect
    .element(screen.getByText(/Nudged Tricia .*drafting follow-up for your approval/))
    .toBeVisible();

  // Finding 10: Needs-you More menu has exactly Not needed, Waiting on client, Open chat
  await screen
    .getByRole("button", { name: /More actions for Should we pay \$555 to BluWave/ })
    .click();
  const menuItems = screen.getByRole("menuitem").all();
  expect(menuItems.map((m) => m.element().textContent?.trim())).toEqual([
    "Not needed",
    "Waiting on client",
    "Open chat",
  ]);
  await userEvent.keyboard("{Escape}");

  // Finding 12: Stale edit with changed question asks again in place without mentioning Connect
  changeTriage.mockResolvedValueOnce({
    status: "question_changed",
    itemId: "connect:bw-needs",
    previousQuestion: "Should we pay $555 to BluWave?",
    currentQuestion: "Should we pay $610 to BluWave?",
    changedSummary: "An agent updated this question before your click.",
    freshKey: "k-bw-needs-v2",
  });
  await screen
    .getByRole("article", { name: "HT ITA IT Ally" })
    .getByRole("button", { name: "Yes", exact: true })
    .click();
  await expect
    .element(screen.getByText("An agent updated this question before your click."))
    .toBeVisible();
  await expect.element(screen.getByText("Now: Should we pay $610 to BluWave?")).toBeVisible();
  expect(screen.container.textContent).not.toContain("check Connect");

  // Confirming again retries using freshKey and updated expectedQuestion, and clears immediately
  changeTriage.mockResolvedValueOnce({ status: "ok", token: "fresh-receipt" });
  await screen
    .getByRole("article", { name: "HT ITA IT Ally" })
    .getByRole("button", { name: "Yes", exact: true })
    .click();
  expect(changeTriage).toHaveBeenLastCalledWith(
    expect.objectContaining({
      action: "answer",
      keys: ["k-bw-needs-v2"],
      reply: "Yes",
      expectedQuestion: "Should we pay $610 to BluWave?",
    }),
  );
  await expect
    .element(screen.getByRole("article", { name: "HT ITA IT Ally" }))
    .not.toBeInTheDocument();

  // Undo immediately restores connect:bw-needs to Needs you
  changeTriage.mockResolvedValueOnce({ status: "ok", token: "undo-ok" });
  await page.getByRole("button", { name: "Undo" }).last().click();
  await expect.element(screen.getByRole("article", { name: "HT ITA IT Ally" })).toBeVisible();

  // Finding 12: unavailable error never sends Christine to Connect
  changeTriage.mockResolvedValueOnce({
    status: "unavailable",
    message: "Couldn’t save that change yet. Your list has been refreshed. Try again here.",
  });
  await screen
    .getByRole("article", { name: "HT DRL DeepRed" })
    .getByRole("button", { name: "Yes", exact: true })
    .click();
  expect(toast).toHaveBeenLastCalledWith(
    expect.objectContaining({
      type: "error",
      title: "Couldn’t save that change yet. Your list has been refreshed. Try again here.",
    }),
  );

  // Finding 13: Keyboard flow (↓/↑ move, Enter background, Y/N/S/A actions, Esc closes, / focuses Search)
  // Clicking DeepRed Yes above selected connect:returned-wait; blur the button and verify ↓/↑ move cleanly.
  (document.activeElement as HTMLElement | null)?.blur?.();
  await userEvent.keyboard("{ArrowDown}");
  const secondSelected = screen.container.querySelector("[data-keyboard-selected='true']");
  expect(secondSelected?.getAttribute("data-triage-item")).toBe("connect:bw-needs");
  await userEvent.keyboard("{ArrowUp}");
  expect(
    screen.container
      .querySelector("[data-keyboard-selected='true']")
      ?.getAttribute("data-triage-item"),
  ).toBe("connect:returned-wait");
  using navigate = vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined);
  const sentBeforeOpening = send.mock.calls.length;
  await userEvent.keyboard("{Enter}");
  await vi.waitFor(() => expect(navigate).toHaveBeenCalledOnce());
  expect(send.mock.calls).toHaveLength(sentBeforeOpening);
  await userEvent.keyboard("a");
  await expect.element(screen.getByRole("button", { name: "Send question" })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect
    .element(screen.getByRole("button", { name: "Send question" }))
    .not.toBeInTheDocument();
  await userEvent.keyboard("n");
  await expect.element(screen.getByRole("button", { name: "Send No" })).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await userEvent.keyboard("{ArrowDown}");
  await userEvent.keyboard("s");
  expect(changeTriage).toHaveBeenLastCalledWith(
    expect.objectContaining({ action: "defer", keys: ["k-bw-needs"] }),
  );
  // connect:bw-needs leaves Needs you immediately on snooze; Y now answers the remaining visible item
  await userEvent.keyboard("y");
  expect(changeTriage).toHaveBeenLastCalledWith(
    expect.objectContaining({ action: "answer", keys: ["k-ret"], reply: "Yes" }),
  );
  await userEvent.keyboard("/");
  await expect.element(screen.getByRole("searchbox")).toHaveFocus();
  await userEvent.keyboard("{Escape}");

  // Finding 7: Caught-up state with next deadline and snoozed return time
  const clearBoard = liveTriageBoard({
    primary: environmentId,
    projects: [project],
    threads: [orlaThread],
    rows: [
      {
        ...row,
        id: "connect:upcoming-tax",
        client: "IT Ally, LLC",
        title: "Buckeye sales tax filing",
        area: "working",
        nextAt: "2026-12-23",
        triage: { ...row.triage!, assignedElsewhere: true, threadId: "" },
      },
      {
        ...row,
        id: "connect:snooze-1",
        client: "IT Ally, LLC",
        title: "Check vendor note 1",
        area: "needs",
        triage: { ...row.triage!, snoozedUntil: "2026-12-18T14:00:00Z", threadId: "" },
      },
      {
        ...row,
        id: "connect:snooze-2",
        client: "IT Ally, LLC",
        title: "Check vendor note 2",
        area: "needs",
        triage: { ...row.triage!, snoozedUntil: "2026-12-18T14:00:00Z", threadId: "" },
      },
    ],
    visits: {},
    now: Date.parse("2026-12-16T18:00:00Z"),
  });
  await screen.rerender(
    <ToastProvider>
      <OrlaTriageCard
        live
        board={clearBoard}
        host={{
          environmentId,
          project,
          threads: [orlaThread],
          changeTriage,
          activeModel: shell.modelSelection,
          settings: DEFAULT_SERVER_SETTINGS,
          available: true,
          startTurn: send,
        }}
      />
    </ToastProvider>,
  );
  await expect.element(screen.getByText("You're caught up.")).toBeVisible();
  await expect.element(screen.getByText(/Next:.*Wed Dec 23/)).toBeVisible();
  await expect.element(screen.getByText(/2 snoozed items come back Fri 8 AM/)).toBeVisible();
});

it("gives instant save feedback, one-tap suggested choices, one chat per card, Waiting-on-person routing, inline Today format on Waiting/Done, plain non-link status text, and steady Connect link without Dragon Review", async () => {
  await page.viewport(1000, 900);
  using _minute = vi.spyOn(minuteTick, "getSnapshot").mockReturnValue("2026-12-16T18:00");
  using stack = new DisposableStack();
  const { send, project, row } = liveFixture(stack);
  const createThread = vi.fn(
    async (_: { environmentId: typeof environmentId; input: CreateThreadInput }) =>
      AsyncResult.success(undefined),
  );
  let resolveSlowSave: ((value: { status: "ok"; token: string }) => void) | undefined;
  const changeTriage = vi.fn(
    () =>
      new Promise<{ status: "ok"; token: string }>((resolve) => {
        resolveSlowSave = resolve;
      }),
  );
  const orlaThread = makeThreadFixture({
    id: ThreadId.make(ORLA_THREAD_ID),
    projectId: project.id,
    title: "Orla",
  });
  const rows: TodayEntry[] = [
    {
      ...row,
      id: "connect:choice-item",
      client: "IT Ally, LLC",
      title: "Should we use Connect alone or Canopy for client files?",
      detail: "Team needs one portal picked.",
      area: "needs",
      triage: {
        ...row.triage!,
        actionKey: "k-choice",
        answerKey: "k-choice",
        question: "Should we use Connect alone or Canopy for client files?",
        owner: "Christine",
        actingOwner: "Millie",
        threadId: "",
        suggestedAnswers: ["Connect alone", "Canopy"],
        suggestedPrompts: [
          "Use Connect alone and update the setup checklist.",
          "Use Canopy and confirm folder permissions.",
          "Compare both options briefly before I decide.",
        ],
        whatWeThink: "Connect alone keeps everything in one place without another login.",
        recommendedAction: "Approve Connect alone so Millie can finish onboarding.",
        whatHappened: "Both portals were compared for client document sharing.",
        whatsNext: "Waiting on your portal choice.",
        expectedNextSteps: "Once picked, Millie configures the client workspace and notifies you.",
      },
    },
    {
      ...row,
      id: "connect:blocked-mary",
      client: "DeepRed",
      title: "Review duplicate opening entry with Mary before changing it",
      detail: "Blocked on Mary reviewing the $150,112.52 entry.",
      area: "working",
      triage: {
        ...row.triage!,
        clientCode: "DRL",
        actionKey: "k-mary",
        owner: "Client contact",
        actingOwner: "Millie",
        waitingOn: "Mary",
        blockedBy: "Mary",
        threadId: "",
        whatHappened: "Duplicate Dec 4 opening entry was flagged in the register.",
        recommendedAction: "Hold adjustment until Mary confirms the original entry.",
        whatsNext: "Waiting on Mary to review before changing anything.",
        expectedNextSteps:
          "When Mary confirms, Millie updates the entry and re-checks the balance.",
      },
    },
    {
      ...row,
      id: "connect:done-inline",
      client: "DeepRed",
      title: "Monthly reconciliation email status",
      detail: "Reconciliation completed and summary prepared.",
      area: "done",
      lastAt: "2026-12-16T15:00:00Z",
      triage: {
        ...row.triage!,
        clientCode: "DRL",
        outcome: "proved_done",
        threadId: "",
        whatHappened: "Bank register matched the statement to $0.00 difference.",
        recommendedAction: "No action needed — ready for your quick glance.",
        whatsNext: "Next month-end reconciliation starts on the 1st.",
        expectedNextSteps: "Keep the statement PDF filed with monthly close workpapers.",
      },
    },
    {
      ...row,
      id: "connect:agent-unlinked",
      client: "DeepRed",
      title: "Draft vendor follow-up in progress",
      detail: "Agent gathering invoice backup.",
      area: "working",
      triage: {
        ...row.triage!,
        clientCode: "DRL",
        actionKey: "k-agent",
        owner: "Millie",
        assignedElsewhere: true,
        threadId: "",
      },
    },
  ];
  const board = liveTriageBoard({
    primary: environmentId,
    projects: [project],
    threads: [orlaThread],
    rows,
    visits: {},
    now: Date.parse("2026-12-16T18:00:00Z"),
  });
  await using screen = await render(
    <ToastProvider>
      <OrlaTriageCard
        live
        board={board}
        host={{
          environmentId,
          project,
          threads: [orlaThread],
          changeTriage,
          openReview: vi.fn(async () => true),
          activeModel: shell.modelSelection,
          settings: DEFAULT_SERVER_SETTINGS,
          available: true,
          createThread,
          startTurn: send,
        }}
      />
    </ToastProvider>,
  );
  using navigate = vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined);

  // Blocked on Mary is NOT in Needs you (only 1 item needs Christine)
  await expect.element(screen.getByText(/1 need you/)).toBeVisible();

  // Needs-you card shows inline What we think + one-tap suggested choices + Other…
  const ally = screen.getByRole("article", { name: "HT ITA IT Ally" });
  await expect.element(ally.getByText(/Connect alone keeps everything in one place/)).toBeVisible();
  await expect.element(ally.getByRole("button", { name: "Connect alone" })).toBeVisible();
  await expect.element(ally.getByRole("button", { name: "Canopy" })).toBeVisible();
  await expect.element(ally.getByRole("button", { name: "Other…" })).toBeVisible();

  // Clicking the title still expands the complete card.
  await ally.getByRole("button", { name: rows[0]!.title, exact: true }).click();
  await expect.element(ally.getByText("Expected next steps")).toBeVisible();
  await expect.element(ally.getByRole("button", { name: /Open in Connect/ })).toBeVisible();
  await expect
    .element(screen.getByRole("button", { name: /Open Dragon Review/ }))
    .not.toBeInTheDocument();

  // Waiting item labeled Waiting on Mary shows inline Today format without opening chat
  await screen.getByRole("button", { name: /Waiting on client or vendor · 1/ }).click();
  await screen.getByRole("button", { name: /DeepRed · 1/ }).click();
  await expect.element(screen.getByText("Waiting on Mary · No reminder set")).toBeVisible();
  await expect.element(screen.getByText(/Duplicate Dec 4 opening entry was flagged/)).toBeVisible();
  await expect.element(screen.getByText(/Hold adjustment until Mary confirms/)).toBeVisible();

  // Finished item in Done today shows inline Today format without opening chat
  await screen.getByRole("button", { name: /Done today:/ }).click();
  await expect
    .element(screen.getByText(/Bank register matched the statement to \$0\.00 difference/))
    .toBeVisible();
  await expect.element(screen.getByText(/Keep the statement PDF filed/)).toBeVisible();

  // Unlinked non-Needs-you status text is plain text (not a pill button)
  await screen.getByRole("button", { name: /Agents handling · 1/ }).click();
  const agentToggle = screen.getByRole("button", { name: /DeepRed · 1/ }).last();
  await agentToggle.click();
  const statusEl = screen.container.querySelector("[data-triage-status-text]");
  if (statusEl) {
    expect(statusEl.className).not.toContain("rounded-full");
  }

  // Slow click on a one-tap suggested answer registers immediately with a saving indicator, then removes item on commit
  await ally.getByRole("button", { name: "Connect alone" }).click();
  await expect.element(ally.getByText("Sending to Millie…")).toBeVisible();
  resolveSlowSave?.({ status: "ok", token: "tok-choice" });
  await expect
    .element(screen.getByRole("article", { name: "HT ITA IT Ally" }))
    .not.toBeInTheDocument();
  await expect.element(screen.getByText(/Sent to Millie/)).toBeVisible();
  expect(navigate).not.toHaveBeenCalled();

  // Undo restores the item. Opening it twice before the first shell update reuses the same chat.
  changeTriage.mockResolvedValueOnce({ status: "ok", token: "tok-undo" });
  await page.getByRole("button", { name: "Undo" }).click();
  const before = changeTriage.mock.calls.length;
  const sent = send.mock.calls.length;
  await ally.getByRole("button", { name: "Background" }).click();
  await vi.waitFor(() => expect(navigate).toHaveBeenCalledOnce());
  const input = createThread.mock.calls[0]![0].input;
  expect(input).toMatchObject({
    sectionId: "ally",
    projectId,
    title: rows[0]!.title,
    modelSelection: { instanceId: "antigravity", model: "gemini-4-neon" },
  });
  await ally.getByRole("button", { name: /More actions for/ }).click();
  await screen.getByRole("menuitem", { name: "Open chat" }).click();
  expect(createThread).toHaveBeenCalledOnce();
  expect(navigate).toHaveBeenCalledTimes(2);
  for (const [options] of navigate.mock.calls)
    expect(options).toMatchObject({
      params: { environmentId, threadId: input.threadId },
      state: { triageVisit: expect.any(String) },
    });
  expect(changeTriage.mock.calls).toHaveLength(before);
  expect(send.mock.calls).toHaveLength(sent);
  await expect.element(ally.getByRole("combobox")).not.toBeInTheDocument();
});

it("keeps the same ranked panels across preview, client rail, full list, keyboard and phone", async () => {
  await page.viewport(1000, 900);
  using _minute = vi.spyOn(minuteTick, "getSnapshot").mockReturnValue("2026-12-17T03:00");
  using stack = new DisposableStack();
  const { send, project, row, changeTriage } = liveFixture(stack);
  const item = (
    id: string,
    question: string,
    changes: Partial<NonNullable<TodayEntry["triage"]>> = {},
  ): TodayEntry => ({
    ...row,
    id,
    title: question,
    area: "needs",
    client: changes.clientCode === "DRL" ? "DeepRed" : "IT Ally",
    triage: { ...row.triage!, threadId: "", actionKey: id, question, ...changes },
  });
  const rows = [
    ...Array.from({ length: 10 }, (_, i) =>
      item("today-" + i, "Review batch " + i, { priority: "today" }),
    ),
    item("ordinary", "Review options"),
    item("fast", "Use PDF or CSV?", { priorityKind: "fast_answer", priorityTier: "fast_answer" }),
    item("draft", "May we send the saved email?", {
      clientCode: "DRL",
      readOnly: true,
      priorityKind: "draft_review",
      priorityTier: "draft_review",
    }),
    item("urgent", "Review the alert", { priorityTier: "protected" }),
    item("held", "Review held batch", { eligible: false, owner: "Christine", priority: "urgent" }),
    item("agent", "Review draft", {
      owner: "Orla",
      waitingReturned: true,
      decisionClass: "draft_review",
    }),
    item("wait", "Review statement", {
      owner: "Client contact",
      remind: "2027-01-02",
      waitingReturned: true,
      decisionClass: "draft_review",
    }),
    item("snooze", "Review letter", {
      snoozedUntil: "2026-12-17",
      decisionClass: "draft_review",
    }),
  ];
  const view = (mode: "preview" | "full" | "rail", entries = rows) => (
    <OrlaTriageCard
      live
      {...(mode === "preview" ? { compact: true, limit: 3 } : {})}
      viewId={mode === "rail" ? "ally" : undefined}
      board={liveTriageBoard({
        primary: environmentId,
        projects: [project],
        threads: [],
        rows: entries,
        visits: {},
        now: Date.parse("2026-12-17T03:00:00Z"),
        section:
          mode === "rail" ? { environmentId, projectId: project.id, sectionId: "ally" } : undefined,
      })}
      host={{
        environmentId,
        project,
        threads: [],
        changeTriage,
        activeModel: shell.modelSelection,
        settings: DEFAULT_SERVER_SETTINGS,
        available: true,
        startTurn: send,
      }}
    />
  );
  await using screen = await render(view("full"));
  const ids = () =>
    [
      ...screen.container.querySelectorAll(
        "[data-needs-group] [data-triage-item], [data-triage-phone-deck] [data-triage-item]",
      ),
    ].map((el) => el.getAttribute("data-triage-item"));
  const first = ["urgent", "draft", "fast"];
  await screen.getByRole("button", { name: "Show 5 more" }).click();
  const expected = [...first, ...rows.slice(0, 10).map((r) => r.id), "ordinary"];
  expect(ids()).toEqual(expected);
  await expect.element(screen.getByText("Draft reviews · 1")).toBeVisible();
  await expect.element(screen.getByText("Fast answers · 1")).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "PDF", exact: true })).toBeVisible();
  await expect.element(screen.getByRole("button", { name: "CSV", exact: true })).toBeVisible();
  const readOnly = screen.container.querySelector('[data-triage-item="draft"]')!;
  const enabled = [...readOnly.querySelectorAll("button:not(:disabled)")].map((b) => b.textContent);
  for (const label of ["Yes", "No", "Answer", "Not now", "Ask a question", "Check this"])
    expect(enabled).not.toContain(label);
  expect(readOnly.textContent).toContain("Check this item before deciding");
  (document.activeElement as HTMLElement | null)?.blur();
  for (const id of first) {
    await userEvent.keyboard("{ArrowDown}");
    expect(
      screen.container
        .querySelector("[data-keyboard-selected=true]")
        ?.getAttribute("data-triage-item"),
    ).toBe(id);
    if (id === "draft") await userEvent.keyboard("y");
  }
  await screen.getByRole("button", { name: "Collapse all" }).click();
  expect(ids()).toEqual([]);
  await screen.getByRole("button", { name: /DeepRed · 1/ }).click();
  expect(ids()).toEqual(["draft"]);
  await screen.getByRole("button", { name: "Expand all" }).click();
  expect(ids()).toEqual(expected);
  await screen.rerender(view("preview"));
  expect(ids()).toEqual(first);
  await screen.rerender(view("rail"));
  expect(ids().slice(0, 3)).toEqual(["urgent", "fast", "today-0"]);
  expect(ids()).not.toContain("draft");
  await screen.rerender(view("full"));
  try {
    await page.viewport(390, 844);
    await expect.element(screen.getByText("Decision 1 of 14")).toBeVisible();
    for (const [index, id] of expected.entries()) {
      if (index) await screen.getByRole("button", { name: "Next", exact: true }).click();
      expect(ids()).toEqual([id]);
    }
  } finally {
    await page.viewport(1000, 900);
  }
  const deadline = (id: string, day: number) =>
    item(id, "Review deadline " + id, {
      clientCode: day === 13 ? "DRL" : "ITA",
      priorityTier: "protected",
      sortKey: [0, 1, "2026-12-" + day, 1, 5, 2, "loop"],
    });
  await screen.rerender(
    view("full", [
      deadline("z-first", 14),
      deadline("a-second", 14),
      deadline("12", 12),
      deadline("13", 13),
    ]),
  );
  await vi.waitFor(() => expect(ids()).toEqual(["12", "13", "z-first", "a-second"]));
  await screen.getByRole("button", { name: /IT Ally · 1/ }).click();
  expect(ids()).toEqual(["13", "z-first", "a-second"]);
  expect(changeTriage).not.toHaveBeenCalled();
});
