import { minuteTick } from "@t3tools/client-runtime/clock";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { StartThreadTurnInput } from "@t3tools/client-runtime/operations";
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
  await expect.element(screen.getByText("All done!")).toBeVisible();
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
  await expect.element(screen.getByRole("combobox")).toHaveValue("deep");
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
  await expect.element(screen.getByRole("combobox")).toHaveValue("abraham");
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

it("sends only remaining steps, allows section changes and retains the note on failure", async () => {
  using toast = vi.spyOn(toastManager, "add").mockReturnValue("test");
  using stack = new DisposableStack();
  const { view, send: failed } = fixture(stack, true);
  await using screen = await render(view);
  await screen.getByRole("checkbox", { name: /Steve/ }).click();
  await screen.getByRole("button", { name: "Start chat for " + group }).click();
  await expect.element(screen.getByRole("combobox")).toHaveValue("");
  await screen.getByRole("combobox").selectOptions("HT AIL Abraham Insurance");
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
    async (_change: import("@t3tools/contracts").TriageChange) => "receipt",
  );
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
  const view = (update: Partial<TodayEntry> = {}, answers: TriageAnswer[] = []) => {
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
          triage: { ...row.triage!, threadId: "", priority: "urgent", clientCode: "DRL" },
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
          activeModel: shell.modelSelection,
          settings: DEFAULT_SERVER_SETTINGS,
          available: true,
          startTurn: send,
        }}
      />
    );
  };
  return { view, send, row, key, threads, project, changeTriage };
}

it("keeps the exact live chat, queues the reply and promotes it above urgent items across remounts", async () => {
  using _toast = vi.spyOn(toastManager, "add").mockReturnValue("test");
  using stack = new DisposableStack();
  const { view, send, key } = liveFixture(stack);
  await using screen = await render(view());
  const first = screen.getByRole("article").first();
  await expect.element(first).toHaveAccessibleName("HT DRL DeepRed");
  const ally = screen.getByRole("article", { name: "HT ITA IT Ally" });
  await ally.getByRole("button", { name: "Check missing pay?" }).click();
  await expect.element(ally.getByText("Missing hours")).toBeVisible();
  await expect.element(ally.getByText("Not checked yet")).not.toBeInTheDocument();
  await expect
    .element(ally.getByRole("button", { name: /Working now · Open in chat/ }))
    .toBeVisible();
  await ally.getByRole("button", { name: "Start chat for Check missing pay?" }).click();
  await expect.element(ally.getByRole("button", { name: "Start a new chat" })).toBeVisible();
  await ally.getByRole("button", { name: "Message existing chat" }).click();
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
  await expect.element(first).toHaveAccessibleName("HT ITA IT Ally");
  await screen.rerender(<div />);
  await screen.rerender(view());
  await expect.element(first).toHaveAccessibleName("HT ITA IT Ally");
  await screen.getByRole("searchbox").fill("AP");
  await screen.getByRole("button", { name: "Message agent about AP" }).click();
  await screen.getByRole("textbox").fill("AP update");
  await userEvent.keyboard("{Enter}");
  expect(send.mock.calls[1]![0].input).toMatchObject({ threadId: "ap", dispatchMode: "auto" });
});

it("keeps the Connect owner and proof independent of a linked chat approval", async () => {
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
  await ally.getByRole("button", { name: "Check missing pay?" }).click();
  await ally.getByRole("button", { name: "Waiting · Check missing pay?" }).click();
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
  await expect.element(ally.getByRole("checkbox", { name: "Check missing pay?" })).toBeVisible();
  await expect.element(screen.getByText("Waiting on client or vendor · 1")).not.toBeInTheDocument();
  await screen.rerender(
    view({ area: "done", status: "Completed", triage: { ...row.triage!, outcome: "proved_done" } }),
  );
  await screen.getByRole("search").getByRole("button", { name: "Done" }).click();
  await expect.element(ally.getByRole("checkbox", { name: "Check missing pay" })).toBeDisabled();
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
  using _toast = vi.spyOn(toastManager, "add").mockReturnValue("test");
  using stack = new DisposableStack();
  const { view, send, row } = liveFixture(stack);
  await using screen = await render(
    view({ title: "Missing payroll", triage: { ...row.triage!, threadId: "" } }),
  );
  const ally = screen.getByRole("article", { name: "HT ITA IT Ally" });
  await ally.getByRole("button", { name: "Missing payroll?" }).click();
  const buttons = ally.getByRole("button", { name: "Start chat for Missing payroll?" });
  expect(buttons.all()).toHaveLength(1);
  using navigate = vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined);
  await ally.getByRole("button", { name: /Working now · Open in chat/ }).click();
  expect(navigate).toHaveBeenCalledWith(
    expect.objectContaining({ params: { environmentId, threadId: "pay" } }),
  );
  await buttons.first().click();
  await ally.getByRole("button", { name: "Message existing chat" }).click();
  expect(send).not.toHaveBeenCalled();
  await ally.getByRole("textbox").fill("Check this one");
  await userEvent.keyboard("{Enter}");
  expect(send.mock.calls[0]![0].input.threadId).toBe("pay");
  await expect
    .element(ally.getByRole("button", { name: "Message agent about Missing payroll?" }))
    .toBeVisible();
  expect(buttons.all()).toHaveLength(1);
});

it("keeps Message agent on the original thread after launching a chat in another section", async () => {
  using _toast = vi.spyOn(toastManager, "add").mockReturnValue("test");
  using stack = new DisposableStack();
  const { view, send, key, threads, row } = liveFixture(stack);
  await using screen = await render(view());
  const ally = screen.getByRole("article", { name: "HT ITA IT Ally" });
  await ally.getByRole("button", { name: "Check missing pay?" }).click();
  await ally.getByRole("button", { name: "Start chat for Check missing pay?" }).click();
  await ally.getByRole("combobox").selectOptions("HT DRL DeepRed");
  await ally.getByRole("button", { name: "Start a new chat" }).click();
  const launch = send.mock.calls[0]![0].input;
  expect(launch.bootstrap?.createThread?.sectionId).toBe("deep");
  expect(launch.threadId).not.toBe("pay");
  threads.push(makeThreadFixture({ id: launch.threadId, sectionId: "deep", title: "Other chat" }));
  const stored = JSON.parse(localStorage.getItem(key)!);
  expect(stored.chats[row.id]).toBeUndefined();
  // A link persisted by an older version must also lose to the live binding.
  await screen.rerender(<div />);
  stored.chats[row.id] = {
    environmentId,
    threadId: launch.threadId,
    sectionName: "HT DRL DeepRed",
  };
  localStorage.setItem(key, JSON.stringify(stored));
  await screen.rerender(view());
  const message = ally.getByRole("button", { name: "Message agent about Check missing pay?" });
  await message.click();
  await ally.getByRole("textbox").fill("Please check payroll");
  await ally.getByRole("button", { name: "Send message" }).click();
  expect(send.mock.calls[1]![0].input).toMatchObject({ threadId: "pay", dispatchMode: "queue" });
  await screen.rerender(view({ triage: { ...row.triage!, threadId: "missing-owner" } }));
  await expect.element(message).not.toBeInTheDocument();
  await screen.rerender(view({ triage: { ...row.triage!, threadId: "" } }));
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
  using stack = new DisposableStack();
  using _toast = vi.spyOn(toastManager, "add").mockReturnValue("test");
  const { view, threads } = liveFixture(stack);
  threads[1] = {
    ...threads[1]!,
    title: "12/15 Missing payroll",
    createdAt: "2026-12-16T05:55:00Z",
    updatedAt: "2026-12-16T15:00:00Z",
  };
  await using screen = await render(view());
  const ally = screen.getByRole("article", { name: "HT ITA IT Ally" });
  await ally.getByRole("button", { name: "Check missing pay?" }).click();
  const message = ally.getByRole("button", { name: "Message agent about Check missing pay?" });
  await expect.element(message).toBeVisible();
  threads[1] = { ...threads[1]!, archivedAt: "2026-12-16T15:10:00Z" };
  await screen.rerender(view());
  await expect.element(message).not.toBeInTheDocument();
});

it("confirms a client check, saves Waiting and undoes both on Connect", async () => {
  using stack = new DisposableStack();
  const { view, changeTriage } = liveFixture(stack);
  // Overdue item surfaces in Do first without a Needs-you bulk close box.
  await using screen = await render(view({ nextAt: "2026-12-15" }));
  const ally = screen.getByRole("article", { name: "HT ITA IT Ally" });
  await expect.element(ally.getByText("Due Tue Dec 15", { exact: true })).toBeVisible();
  await expect
    .element(ally.getByRole("checkbox", { name: /Close Connect/ }))
    .not.toBeInTheDocument();
  await ally.getByRole("button", { name: "Check missing pay?" }).click();
  await ally.getByRole("checkbox", { name: /Check missing pay/ }).click();
  expect(changeTriage).toHaveBeenCalledWith({ action: "settle", keys: ["payroll"] });
  await userEvent.keyboard("{Meta>}z{/Meta}");
  expect(changeTriage).toHaveBeenLastCalledWith({ action: "undo", token: "receipt" });
  await ally.getByRole("button", { name: "Waiting · Check missing pay?" }).click();
  await ally.getByRole("combobox").selectOptions("Vendor");
  await ally.getByLabelText("Remind me").fill("2099-01-08");
  await ally.getByRole("button", { name: "Save waiting" }).click();
  expect(changeTriage).toHaveBeenLastCalledWith({
    action: "wait",
    keys: ["payroll"],
    who: "Vendor",
    date: "2099-01-08",
  });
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
  const open = screen.getByRole("button", { name: /Working now · Open in chat/ });
  open.element().scrollIntoView({ block: "center" });
  const top = screen.container.firstElementChild!.scrollTop;
  expect(top).toBeGreaterThan(0);
  await open.click();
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
  using stack = new DisposableStack();
  const original = fixture(stack);
  const live = liveFixture(stack);
  await using screen = await render(original.view);
  await screen.getByRole("checkbox", { name: /Steve/ }).click();
  await screen.rerender(live.view());
  await screen.getByRole("button", { name: "Check missing pay?" }).click();
  await screen.getByRole("checkbox", { name: "Check missing pay?" }).click();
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
    view({ title: "Missing payroll", triage: { ...row.triage!, threadId: "" } }),
  );
  using navigate = vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined);
  await screen.getByRole("button", { name: "Missing payroll?" }).click();
  await screen
    .getByRole("button", { name: "Message agent about Missing payroll?" })
    .first()
    .click();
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
  await expect.element(screen.getByRole("article").getByRole("checkbox")).not.toBeChecked();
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

it("keeps the first task in reach with large text on a phone", async () => {
  using stack = new DisposableStack();
  const { view } = liveFixture(stack);
  await page.viewport(390, 844);
  const root = document.documentElement;
  const size = root.style.fontSize;
  try {
    root.style.fontSize = "21px";
    await using screen = await render(view());
    const first = screen.getByRole("button", { name: "Invoice 413?" });
    expect(first.element().getBoundingClientRect().bottom).toBeLessThan(innerHeight);
    await screen.getByRole("button", { name: "Filters" }).click();
    await expect.element(screen.getByRole("button", { name: "Due date" })).toBeVisible();
    await screen.getByRole("button", { name: "Collapse all" }).click();
    await expect.element(first).not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Expand all" }).click();
    await expect.element(first).toBeVisible();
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
  expect(changeTriage).toHaveBeenCalledWith({
    action: "answer",
    keys: ["k-signin"],
    reply: "No",
    note: "Not mine, lock card",
    routeTo: "Millie",
  });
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
  expect(changeTriage).toHaveBeenLastCalledWith({
    action: "answer",
    keys: ["k-twopart"],
    reply: "Yes, payment date Tue Dec 22",
    routeTo: "Millie",
  });

  // Ask a question keeps item on Needs you and shows "You asked ... waiting for a reply"
  await ally.getByRole("button", { name: "Ask a question" }).first().click();
  await ally
    .getByRole("textbox", { name: "Ask a question for Millie" })
    .fill("Is the dispute still open?");
  await ally.getByRole("button", { name: "Send question" }).click();
  expect(changeTriage).toHaveBeenLastCalledWith({
    action: "ask",
    keys: ["k-ar"],
    note: "Is the dispute still open?",
    routeTo: "Millie",
  });
  await expect.element(ally.getByText(/You asked Millie at .*waiting for a reply/)).toBeVisible();

  // Snoozed drawer shows return time and Bring back now button
  await screen.getByRole("button", { name: "Snoozed · 1" }).click();
  await expect.element(screen.getByText(/Back on your list Fri 8 AM/)).toBeVisible();
  await screen.getByRole("button", { name: "Bring back now" }).click();
  expect(changeTriage).toHaveBeenLastCalledWith({
    action: "unsnooze",
    keys: ["k-snooze"],
  });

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
