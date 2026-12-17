/* oxlint-disable t3code/no-mock-soup-in-tests -- pre-existing browser test harness spies */
import {
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentId,
  ProjectId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts";
import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { AsyncResult } from "effect/reactivity";
import { MicIcon } from "lucide-react";
import * as DateTime from "effect/DateTime";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import {
  readThreadShell,
  useProjects,
  useQuietThreadShells,
  useServerConfigs,
  useThreadProjection,
  useThreadShell,
} from "../../state/entities";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { useUiStateStore } from "../../uiStateStore";
import { makeThreadFixture } from "../../test-fixtures";
import Sidebar from "../Sidebar";
import { SidebarProvider } from "../ui/sidebar";
import "../../index.css";

vi.mock("../../state/entities", { spy: true });
vi.mock("../../state/use-orchestration-command", { spy: true });
vi.mock("../../state/session", async (original) => ({
  ...(await original<typeof import("../../state/session")>()),
  readEnvironmentScope: () => true,
  useEnvironmentScope: () => true,
  useEnvironmentsWithScope: (environments: readonly { environmentId: EnvironmentId }[]) =>
    new Set(environments.map((environment) => environment.environmentId)),
}));
// Dictation needs a connected environment; the answer box only has to offer it.
vi.mock("../../speech/useTextFieldSpeech", () => ({
  useTextFieldSpeech: () => ({}),
  TextFieldSpeechControls: () => (
    <button
      type="button"
      aria-label="Dictate"
      className="flex size-7 items-center justify-center rounded-md border border-input"
    >
      <MicIcon aria-hidden className="size-4" />
    </button>
  ),
}));
vi.mock("./SidebarChrome", () => ({
  SidebarChromeHeader: () => null,
  SidebarChromeFooter: () => null,
}));

const environmentId = EnvironmentId.make("environment-test");
const projectId = ProjectId.make("project-test");
const project: EnvironmentProject = {
  id: projectId,
  environmentId,
  title: "Workroom",
  workspaceRoot: "/workroom",
  repositoryIdentity: null,
  defaultModelSelection: null,
  scripts: [],
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  sectionSortOrder: "manual",
  sections: [
    { id: "ita", name: "HT ITA IT Ally", collapsed: false, sidebarOrder: 0 },
    { id: "ita-payroll", name: "HT ITA Payroll", parentSectionId: "ita", collapsed: false },
    { id: "bsl", name: "RSQ BSL Blue Siteworks", collapsed: true, sidebarOrder: 1 },
    { id: "crm", name: "HT CRM Cormorant Dental", collapsed: false, sidebarOrder: 2 },
  ],
};

function chat(id: string, sectionId: string | null, extra: Partial<EnvironmentThreadShell> = {}) {
  return {
    ...makeThreadFixture({ environmentId, projectId, id: ThreadId.make(id), title: id, sectionId }),
    ...extra,
  };
}

function asking(thread: EnvironmentThreadShell, kind: "approval" | "input", minutesAgo: number) {
  const createdAt = new Date(Date.UTC(2026, 10, 22, 12) - minutesAgo * 60_000).toISOString();
  return {
    ...thread,
    hasPendingApprovals: kind === "approval",
    hasPendingUserInput: kind === "input",
    source: {
      ...thread.source,
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make(`ask-${thread.id}`),
        kind: kind === "input" ? ("user_input" as const) : ("command" as const),
        ...(thread.id === "AP batch 3"
          ? {
              text: "which amount to pay on the two vendor bills that arrived after the books closed last month?",
            }
          : thread.id === "QuickBooks check"
            ? { text: "to reconnect two bank feeds" }
            : thread.id === "September statements"
              ? { text: "to run a command: ls statements" }
              : {}),
        createdAt: DateTime.makeUnsafe(createdAt),
      },
    },
  };
}

function chats(withAsks: boolean) {
  const ask = withAsks ? asking : (thread: EnvironmentThreadShell) => thread;
  return [
    ask(chat("QuickBooks check", "ita"), "approval", 12),
    chat("ita-quiet", "ita"),
    ask(chat("AP batch 3", "ita"), "input", 130),
    ask(chat("September statements", "bsl"), "approval", 4 * 24 * 60),
    ask(chat("loose", null), "input", 35),
    ask(chat("crm-settled", "crm", { settledOverride: "settled" }), "approval", 5),
    ask(chat("crm-archived", "crm", { archivedAt: "2026-01-02T00:00:00.000Z" }), "approval", 6),
    chat("crm-quiet", "crm"),
  ];
}

async function renderSidebar(threads: readonly EnvironmentThreadShell[], width = 256) {
  const previousSettings = getClientSettings();
  const previousScope = useUiStateStore.getState().sidebarEnvironmentScopeId;
  vi.mocked(useProjects).mockImplementation(() => [project]);
  vi.mocked(useQuietThreadShells).mockReturnValue(threads);
  vi.mocked(useServerConfigs).mockReturnValue(
    new Map([
      [
        environmentId,
        { environment: { capabilities: { projectSections: true } } } as EnvironmentServerConfig,
      ],
    ]),
  );
  vi.mocked(useOrchestrationCommand).mockReturnValue(
    vi.fn(async () => AsyncResult.success(undefined)),
  );
  useUiStateStore.setState({ sidebarEnvironmentScopeId: "all" });
  __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, boringSidebarEnabled: false });
  await page.viewport(width + 40, 800);
  const screen = await render(
    <SidebarProvider>
      <aside className="flex h-screen flex-col" style={{ width }}>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </aside>
    </SidebarProvider>,
  );
  await expect
    .element(screen.getByRole("button", { name: "HT ITA IT Ally section", exact: true }))
    .toBeVisible();
  return {
    screen,
    async [Symbol.asyncDispose]() {
      await screen[Symbol.asyncDispose]();
      __setClientSettingsForTests(previousSettings);
      useUiStateStore.setState({ sidebarEnvironmentScopeId: previousScope });
    },
  };
}

function marks(container: HTMLElement) {
  return Object.fromEntries(
    [...container.querySelectorAll("[data-project-section]")].flatMap((section) => {
      const mark = section.querySelector(":scope > div [data-waiting-mark]");
      return mark ? [[section.getAttribute("data-project-section"), Number(mark.textContent)]] : [];
    }),
  );
}

function rows(container: HTMLElement) {
  return [...container.querySelectorAll<HTMLElement>("[data-waiting-row]")];
}

describe("waiting on you", () => {
  it("groups by section, oldest ask first, and matches the header counts", async () => {
    await using sidebar = await renderSidebar(chats(true));
    const { container } = sidebar.screen;
    expect(rows(container).map((row) => row.textContent)).toEqual([
      "RSQ BSL Blue Siteworks1",
      "HT ITA IT Ally2",
      "Unsorted1",
    ]);
    expect(marks(container)).toEqual({ ita: 2, bsl: 1, unsorted: 1 });
    const active = container.querySelector('[data-project-section="ita"] > ul')!;
    const chatsInSection = active.querySelectorAll(":scope > [data-thread-item]");
    // Chats stay in place inside their section when an agent asks a question (no re-ordering on agent activity);
    // the "Waiting on you" group above orders sections oldest ask first.
    expect([...chatsInSection].map((row) => !!row.querySelector("[data-waiting-chat]"))).toEqual([
      true,
      false,
      true,
    ]);
    expect(active.textContent).toContain("Asks which amount");
    expect(active.textContent).toContain("Wants your OK to reconnect");
    expect(container.textContent).toContain("Asks you a question");
    await userEvent.hover(
      sidebar.screen.getByRole("button", { name: "HT ITA IT Ally section", exact: true }),
    );
    await expect
      .element(sidebar.screen.getByRole("button", { name: "About HT ITA IT Ally section" }))
      .toBeInTheDocument();
  });

  it("rolls a child section up to its parent and shows a bare approval on an older server", async () => {
    await using sidebar = await renderSidebar([
      asking(chat("Child payroll", "ita-payroll"), "approval", 4),
    ]);
    const { container } = sidebar.screen;
    expect(rows(container).map((row) => row.textContent)).toEqual(["HT ITA Payroll1"]);
    expect(marks(container)).toEqual({ ita: 1, "ita-payroll": 1 });
    expect(container.querySelector("[data-waiting-chat] span.font-medium")?.textContent).toBe(
      "Wants your OK",
    );
  });

  it("never counts settled or archived chats", async () => {
    await using sidebar = await renderSidebar(chats(true));
    const { container } = sidebar.screen;
    const labels = rows(container).map((row) => row.textContent);
    expect(labels.some((label) => label?.includes("Cormorant"))).toBe(false);
    expect(marks(container).crm).toBeUndefined();
  });

  it("renders nothing new when no chat is waiting", async () => {
    await using sidebar = await renderSidebar(chats(false));
    const { container } = sidebar.screen;
    expect(container.querySelector("[data-waiting-on-you]")).toBeNull();
    expect(container.querySelector("[data-waiting-mark]")).toBeNull();
    for (const name of ["HT ITA IT Ally", "RSQ BSL Blue Siteworks", "HT CRM Cormorant Dental"]) {
      await userEvent.hover(
        sidebar.screen.getByRole("button", { name: `${name} section`, exact: true }),
      );
      await expect
        .element(sidebar.screen.getByRole("button", { name: `About ${name} section` }))
        .toBeInTheDocument();
    }
  });

  it("reveals the collapsed section without navigating, then opens the waiting chat", async () => {
    await using sidebar = await renderSidebar(chats(true));
    const { screen } = sidebar;
    const path = screen.router!.state.location.pathname;
    using scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView");
    await userEvent.click(screen.getByRole("button", { name: "RSQ BSL Blue Siteworks 1" }));
    expect(screen.router!.state.location.pathname).toBe(path);
    expect(scroll.mock.instances).toContain(
      screen.container.querySelector('[data-project-section="bsl"] > div'),
    );
    const chat = screen.getByRole("button", { name: /September statements/i }).first();
    await expect.element(chat).toBeVisible();
    await userEvent.click(chat);
    await vi.waitFor(() =>
      expect(decodeURIComponent(screen.router!.state.location.pathname)).toBe(
        "/environment-test/September statements",
      ),
    );
  });

  it("answers a structured question from the hover box and keeps the open chat", async () => {
    const threads = chats(true);
    const waiting = threads.find((thread) => thread.id === "AP batch 3")!;
    const requestId = waiting.source.pendingRuntimeRequest!.id;
    const byRef = (ref: { threadId: string } | null) =>
      threads.find((thread) => thread.id === ref?.threadId) ?? null;
    vi.mocked(readThreadShell).mockImplementation(byRef);
    vi.mocked(useThreadShell).mockImplementation(byRef);
    vi.mocked(useThreadProjection).mockReturnValue({
      environmentId,
      projection: {
        messages: [],
        runtimeRequests: [
          {
            id: requestId,
            kind: "user_input",
            status: "pending",
            createdAt: DateTime.makeUnsafe("2026-11-22T10:00:00.000Z"),
            responseCapability: { type: "live" },
          },
        ],
        turnItems: [
          {
            type: "user_input_request",
            requestId,
            questions: [
              {
                id: "amount",
                header: "Amount",
                question: "Which amount should I pay on the two late vendor bills?",
                options: [
                  { label: "Full balance", description: "Pay both bills in full" },
                  { label: "Minimum due", description: "Pay only what is due now" },
                ],
              },
            ],
          },
        ],
      },
    } as never);
    await using sidebar = await renderSidebar(threads, 288);
    await page.viewport(760, 800);
    const command = vi.fn(async () => AsyncResult.success(undefined));
    vi.mocked(useOrchestrationCommand).mockReturnValue(command);
    const { screen } = sidebar;
    const path = screen.router!.state.location.pathname;
    const row = screen.container.querySelector<HTMLElement>(
      `[data-sidebar-row="${environmentId}:AP batch 3"]`,
    )!;
    expect(row.querySelector("[data-asks-question]")).not.toBeNull();
    // An approval is not a question she can type an answer to.
    expect(
      screen.container
        .querySelector(`[data-sidebar-row="${environmentId}:QuickBooks check"]`)!
        .querySelector("[data-asks-question]"),
    ).toBeNull();
    await userEvent.hover(row);
    await expect
      .element(page.getByText("Which amount should I pay on the two late vendor bills?"))
      .toBeVisible();
    await expect
      .element(page.getByRole("button", { name: "Read the question aloud" }))
      .toBeVisible();
    await expect.element(page.getByRole("button", { name: "Dictate" })).toBeVisible();
    // Picking a choice only marks it. Nothing goes until she presses Send or Enter.
    const choice = page.getByRole("button", { name: "Full balance" });
    await choice.click();
    await expect.element(choice).toHaveAttribute("aria-pressed", "true");
    await expect.element(page.getByRole("button", { name: "Send answer" })).toBeEnabled();
    expect(command).not.toHaveBeenCalled();
    await choice.click();
    await expect.element(page.getByRole("button", { name: "Send answer" })).toBeDisabled();
    const box = page.getByRole("textbox", { name: "Your answer" });
    await userEvent.type(
      box,
      "Pay the Staples bill in full{Shift>}{Enter}{/Shift}and hold the other",
    );
    expect(command).not.toHaveBeenCalled();
    await userEvent.type(box, "{Enter}");
    await vi.waitFor(() =>
      expect(command).toHaveBeenCalledWith({
        environmentId,
        input: {
          threadId: "AP batch 3",
          requestId,
          answers: { amount: "Pay the Staples bill in full\nand hold the other" },
        },
      }),
    );
    await expect.element(page.getByText("Sent")).toBeVisible();
    await vi.waitFor(() =>
      expect(document.querySelector("[data-sidebar-answer][data-open]")).toBeNull(),
    );
    expect(screen.router!.state.location.pathname).toBe(path);
  });

  it("never takes a password or sign-in answer in the hover box", async () => {
    const threads = chats(true).map((thread) =>
      thread.id === "AP batch 3"
        ? {
            ...thread,
            source: {
              ...thread.source,
              pendingRuntimeRequest: { ...thread.source.pendingRuntimeRequest!, userOnly: true },
            },
          }
        : thread,
    );
    const byRef = (ref: { threadId: string } | null) =>
      threads.find((thread) => thread.id === ref?.threadId) ?? null;
    vi.mocked(readThreadShell).mockImplementation(byRef);
    vi.mocked(useThreadShell).mockImplementation(byRef);
    vi.mocked(useThreadProjection).mockReturnValue(null);
    await using sidebar = await renderSidebar(threads, 288);
    await page.viewport(760, 800);
    const command = vi.fn(async () => AsyncResult.success(undefined));
    vi.mocked(useOrchestrationCommand).mockReturnValue(command);
    await userEvent.hover(
      sidebar.screen.container.querySelector<HTMLElement>(
        `[data-sidebar-row="${environmentId}:AP batch 3"]`,
      )!,
    );
    await expect.element(page.getByText(/asking for something private/)).toBeVisible();
    expect(document.querySelector("[data-sidebar-answer] textarea")).toBeNull();
    expect(document.querySelector('[data-sidebar-answer] [aria-label="Send answer"]')).toBeNull();
    await userEvent.keyboard("{Enter}");
    expect(command).not.toHaveBeenCalled();
  });

  it("wraps waiting titles and keeps counts within the narrow sidebar", async () => {
    const longTitle = "September statements for the outstanding client accounts";
    await using sidebar = await renderSidebar(
      [...chats(true), asking(chat(longTitle, "ita"), "input", 5)],
      208,
    );
    const { container } = sidebar.screen;
    const separate = (elements: readonly Element[]) => {
      const boxes = elements
        .map((element) => element.getBoundingClientRect())
        .filter((box) => box.width > 0);
      for (let index = 1; index < boxes.length; index++)
        if (boxes[index]!.top < boxes[index - 1]!.bottom)
          expect(boxes[index]!.left).toBeGreaterThanOrEqual(boxes[index - 1]!.right - 0.5);
    };
    for (const section of ["ita", "bsl", "unsorted"]) {
      const header = container.querySelector(`[data-project-section="${section}"] > div`)!;
      const count = header.querySelector("[data-waiting-mark]")!;
      const nameButton = count.closest("button")!;
      separate([...header.children]);
      separate([...nameButton.children]);
      const box = nameButton.getBoundingClientRect();
      const mark = count.getBoundingClientRect();
      expect(mark.width).toBeGreaterThan(0);
      expect(mark.right).toBeLessThanOrEqual(box.right);
    }
    for (const row of rows(container)) {
      separate([...row.children]);
      expect(getComputedStyle(row.firstElementChild!).textOverflow).not.toBe("ellipsis");
      expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
    }
    const title = sidebar.screen.getByText(longTitle, { exact: true }).element();
    expect(title.getBoundingClientRect().height).toBeGreaterThan(
      Number.parseFloat(getComputedStyle(title).lineHeight),
    );
    for (const row of container.querySelectorAll<HTMLElement>("[data-waiting-chat]")) {
      expect(getComputedStyle(row.firstElementChild!).textOverflow).not.toBe("ellipsis");
      expect(row.scrollWidth).toBeLessThanOrEqual(row.clientWidth);
    }
  });
});
