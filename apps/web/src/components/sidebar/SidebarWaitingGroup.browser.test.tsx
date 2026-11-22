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
import * as DateTime from "effect/DateTime";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { useProjects, useQuietThreadShells, useServerConfigs } from "../../state/entities";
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
    { id: "ita-payroll", name: "HT ITA Payroll", parentSectionId: "ita", collapsed: true },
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
  const createdAt = new Date(
    Date.parse("2026-11-21T12:00:00.000Z") - minutesAgo * 60_000,
  ).toISOString();
  return {
    ...thread,
    hasPendingApprovals: kind === "approval",
    hasPendingUserInput: kind === "input",
    source: {
      ...thread.source,
      pendingRuntimeRequest: {
        id: RuntimeRequestId.make(`ask-${thread.id}`),
        kind: kind === "input" ? ("user_input" as const) : ("command" as const),
        createdAt: DateTime.makeUnsafe(createdAt),
      },
    },
  };
}

function chats(withAsks: boolean) {
  const ask = withAsks ? asking : (thread: EnvironmentThreadShell) => thread;
  return [
    ask(chat("ita-bank", "ita"), "approval", 12),
    chat("ita-quiet", "ita"),
    ask(chat("ita-payroll-run", "ita-payroll"), "input", 130),
    ask(chat("bsl-receipts", "bsl"), "approval", 4 * 24 * 60),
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
  it("lists each waiting chat newest first, and its rows equal the header marks", async () => {
    await using sidebar = await renderSidebar(chats(true));
    const { container } = sidebar.screen;
    expect(rows(container).map((row) => row.getAttribute("aria-label"))).toEqual([
      "HT ITA IT Ally, Approval, ita-bank",
      "Unsorted, Input, loose",
      "HT ITA Payroll, Input, ita-payroll-run",
      "RSQ BSL Blue Siteworks, Approval, bsl-receipts",
    ]);
    // A child's ask also counts on its parent, so only top-level headers add up to the rows.
    const counted = marks(container);
    expect(counted).toEqual({ ita: 2, "ita-payroll": 1, bsl: 1, unsorted: 1 });
    expect(counted.ita + counted.bsl + counted.unsorted).toBe(rows(container).length);
    expect(container.querySelector("[data-waiting-on-you] [data-waiting-mark]")?.textContent).toBe(
      "4",
    );
  });

  it("never counts settled or archived chats", async () => {
    await using sidebar = await renderSidebar(chats(true));
    const { container } = sidebar.screen;
    const labels = rows(container).map((row) => row.getAttribute("aria-label"));
    expect(labels.some((label) => label?.includes("crm-"))).toBe(false);
    expect(marks(container).crm).toBeUndefined();
  });

  it("renders nothing new when no chat is waiting", async () => {
    await using sidebar = await renderSidebar(chats(false));
    const { container } = sidebar.screen;
    expect(container.querySelector("[data-waiting-on-you]")).toBeNull();
    expect(container.querySelector("[data-waiting-mark]")).toBeNull();
    for (const name of [
      "HT ITA IT Ally",
      "HT ITA Payroll",
      "RSQ BSL Blue Siteworks",
      "HT CRM Cormorant Dental",
    ])
      await expect
        .element(sidebar.screen.getByRole("button", { name: `About ${name} section` }))
        .toBeInTheDocument();
  });

  it("opens the chat a row is waiting in", async () => {
    await using sidebar = await renderSidebar(chats(true));
    const row = sidebar.screen.getByRole("button", { name: "Unsorted, Input, loose" });
    row.element().focus();
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() =>
      expect(sidebar.screen.router!.state.location.pathname).toBe("/environment-test/loose"),
    );
    await userEvent.click(
      sidebar.screen.getByRole("button", {
        name: "RSQ BSL Blue Siteworks, Approval, bsl-receipts",
      }),
    );
    await vi.waitFor(() =>
      expect(sidebar.screen.router!.state.location.pathname).toBe("/environment-test/bsl-receipts"),
    );
  });

  it("keeps marks, pills and times clear of their neighbours at the narrowest width", async () => {
    await using sidebar = await renderSidebar(
      [...chats(true), ...Array.from({ length: 140 }, (_, index) => chat(`ita-${index}`, "ita"))],
      208,
    );
    const { container } = sidebar.screen;
    const separate = (elements: readonly Element[]) => {
      const boxes = elements
        .map((element) => element.getBoundingClientRect())
        .filter((box) => box.width > 0);
      for (let index = 1; index < boxes.length; index++)
        expect(boxes[index]!.left).toBeGreaterThanOrEqual(boxes[index - 1]!.right - 0.5);
    };
    for (const section of ["ita", "bsl", "unsorted"]) {
      const header = container.querySelector(`[data-project-section="${section}"] > div`)!;
      const nameButton = header.querySelector("[data-sidebar-row]")!;
      separate([...header.children]);
      separate([...nameButton.children]);
      const box = nameButton.getBoundingClientRect();
      const mark = nameButton.querySelector("[data-waiting-mark]")!.getBoundingClientRect();
      expect(mark.width).toBeGreaterThan(0);
      expect(mark.right).toBeLessThanOrEqual(box.right);
    }
    for (const row of rows(container)) {
      separate([...row.children]);
      const pill = row.children[1]!.getBoundingClientRect();
      const time = row.children[2]!.getBoundingClientRect();
      expect(pill.width).toBeGreaterThan(0);
      expect(time.right).toBeLessThanOrEqual(row.getBoundingClientRect().right);
    }
  });
});
