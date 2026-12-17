/* oxlint-disable t3code/no-mock-soup-in-tests -- pre-existing browser test harness spies */
import {
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentId,
  ORLA_THREAD_ID,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type ServerConfig,
  type ProjectUpdatePayload,
} from "@t3tools/contracts";
import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  Outlet,
} from "@tanstack/react-router";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { useState } from "react";
import { create } from "zustand";
import { act, render } from "../../test/render";
import { __setClientSettingsForTests, getClientSettings } from "../hooks/useSettings";
import {
  readEnvironmentServerConfigLoaded,
  readProject,
  readProjects,
  useProjects,
  useQuietThreadShells,
  useVisibleThreadShells,
  useServerConfigs,
} from "../state/entities";
import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import { useOrchestrationCommand } from "../state/use-orchestration-command";
import { useUiStateStore } from "../uiStateStore";
import { useSectionLinkStore } from "../sectionLinkStore";
import { makeThreadFixture } from "../test-fixtures";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { Route as sectionRoute } from "../routes/_chat.section.$sectionId";
import Sidebar from "./Sidebar";
import { SidebarProvider } from "./ui/sidebar";
import { SidebarProjectSections } from "./sidebar/SidebarProjectSections";
import { useChatTrailStore } from "./sidebar/chatTrailStore";
import type { SidebarRouteReveal } from "./sidebar/routeReveal";
import "../index.css";

vi.mock("../state/entities", { spy: true });
vi.mock("../state/use-orchestration-command", { spy: true });
vi.mock("../state/server", async (original) => {
  const actual = await original<typeof import("../state/server")>();
  const { Atom } = await import("effect/reactivity");
  const { compileResolvedKeybindingsConfig } = await import("@t3tools/shared/keybindings");
  const keybindings = compileResolvedKeybindingsConfig([
    { key: "mod+1", command: "thread.jump.1" },
  ]);
  vi.spyOn(actual.serverEnvironment.upsertScheduledTask, "permissionAtom").mockImplementation(() =>
    Atom.make(true),
  );
  return { ...actual, primaryServerKeybindingsAtom: Atom.make(keybindings) };
});
vi.mock("../state/session", async (original) => ({
  ...(await original<typeof import("../state/session")>()),
  readEnvironmentScope: () => true,
  useEnvironmentScope: () => true,
  useEnvironmentsWithScope: (environments: readonly { environmentId: EnvironmentId }[]) =>
    new Set(environments.map((environment) => environment.environmentId)),
}));
vi.mock("./sidebar/SidebarChrome", () => ({
  SidebarChromeHeader: () => null,
  SidebarChromeFooter: () => null,
}));

describe("sidebar project sections", () => {
  async function setupSectionSearch(stack: DisposableStack) {
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    const previousScope = useUiStateStore.getState().sidebarEnvironmentScopeId;
    const previousProjectScope = useUiStateStore.getState().sidebarProjectScopeKeys;
    stack.defer(() =>
      useUiStateStore.setState({
        sidebarEnvironmentScopeId: previousScope,
        sidebarProjectScopeKeys: previousProjectScope,
      }),
    );
    const previousSectionTarget = useSectionLinkStore.getState().target;
    stack.defer(() => useSectionLinkStore.setState({ target: previousSectionTarget }));
    useSectionLinkStore.setState({ target: null });
    useChatTrailStore.getState().resetForTests();
    stack.defer(() => useChatTrailStore.getState().resetForTests());
    useUiStateStore.setState({ sidebarEnvironmentScopeId: "all" });
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, boringSidebarEnabled: false });
    const environmentId = EnvironmentId.make("environment-test");
    const projectId = ProjectId.make("project-test");
    const data: { project: EnvironmentProject } = {
      project: {
        id: projectId,
        environmentId,
        title: "Workroom",
        workspaceRoot: "/workroom",
        repositoryIdentity: null,
        defaultModelSelection: null,
        scripts: [],
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        sections: [
          { id: "zulu", name: "Zulu", collapsed: true },
          { id: "alpha", name: "Alpha", collapsed: false },
        ],
      },
    };
    const threads = [
      makeThreadFixture({
        environmentId,
        projectId,
        id: ThreadId.make("payroll"),
        title: "Zulu Payroll review",
        sectionId: "zulu",
      }),
      makeThreadFixture({
        environmentId,
        projectId,
        id: ThreadId.make("receipts"),
        title: "Receipt filing",
        sectionId: "zulu",
      }),
      makeThreadFixture({
        environmentId,
        projectId,
        id: ThreadId.make("other"),
        title: "Different work",
        sectionId: "alpha",
      }),
      makeThreadFixture({
        environmentId,
        projectId,
        id: ThreadId.make("unsorted"),
        title: "Unsorted work",
        sectionId: null,
      }),
    ];
    vi.mocked(useProjects).mockImplementation(() => [data.project]);
    vi.mocked(useQuietThreadShells).mockReturnValue(threads);
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([
        [
          environmentId,
          {
            environment: { capabilities: { projectSections: true } },
          } as EnvironmentServerConfig,
        ],
      ]),
    );
    const update = vi.fn(
      async (value: { environmentId: EnvironmentId; input?: ProjectUpdatePayload }) => {
        data.project = { ...data.project, ...JSON.parse(JSON.stringify(value.input)) };
        return AsyncResult.success(undefined);
      },
    );
    vi.mocked(useOrchestrationCommand).mockReturnValue(update);
    // AppSidebarLayout keeps one reveal record across Sidebar renders.
    const routeReveal: SidebarRouteReveal = { observedKey: null, pendingKey: null };
    const sidebar = () => (
      <aside className="flex h-screen w-72 flex-col">
        <Sidebar routeReveal={routeReveal} />
      </aside>
    );
    const ui = () => <SidebarProvider>{sidebar()}</SidebarProvider>;
    await page.viewport(1024, 900);
    const sectionRouter = (initialPath = "/") => {
      const root = createRootRoute({
        component: () => (
          <SidebarProvider>
            {sidebar()}
            <Outlet />
          </SidebarProvider>
        ),
      });
      const layout = createRoute({ getParentRoute: () => root, id: "_chat" });
      return createRouter({
        routeTree: root.addChildren([
          layout.addChildren([
            createRoute({ getParentRoute: () => layout, path: "/" }),
            createRoute({ getParentRoute: () => layout, path: "/draft/$draftId" }),
            createRoute({ getParentRoute: () => layout, path: "/$environmentId/$threadId" }),
            createRoute({
              getParentRoute: () => layout,
              path: "/section/$sectionId",
              component: sectionRoute.options.component!,
              validateSearch: sectionRoute.options.validateSearch!,
            }),
          ]),
        ]),
        history: createMemoryHistory({ initialEntries: [initialPath] }),
      });
    };
    return { ui, update, data, environmentId, projectId, threads, sectionRouter, routeReveal };
  }

  it("opens Recent in the same sidebar and keeps old follow-ups easy to reach", async () => {
    using stack = new DisposableStack();
    const { ui, environmentId, projectId } = await setupSectionSearch(stack);
    vi.setSystemTime(new Date("2026-12-09T20:00:00Z"));
    stack.defer(() => vi.useRealTimers());
    const fixture = (id: string, title: string, createdAt: string) =>
      makeThreadFixture({
        environmentId,
        projectId,
        id: ThreadId.make(id),
        title,
        sectionId: "alpha",
        createdAt,
        followUpAt: null,
      });
    const today = fixture("today", "Today's chat", "2026-12-09T18:00:00Z");
    const older = fixture("older", "Earlier chat", "2026-12-07T18:00:00Z");
    const done = {
      ...fixture("done", "Settled chat", "2026-12-08T18:00:00Z"),
      settledOverride: "settled" as const,
    };
    const delegated = {
      ...fixture("child", "Delegated chat", "2026-12-09T19:00:00Z"),
      lineage: {
        rootThreadId: today.id,
        parentThreadId: today.id,
        relationshipToParent: "subagent" as const,
      },
    };
    const old = {
      ...fixture("follow-up", "Waiting for a reply", "2026-11-01T18:00:00Z"),
      followUpAt: "2026-12-07T18:00:00Z",
    };
    const fortnight = fixture("fortnight", "Client review", "2026-11-25T18:00:00Z");
    let shells = [today, older, done, delegated, old, fortnight];
    vi.mocked(useQuietThreadShells).mockImplementation(() => shells);
    const updateFollowUp = vi.fn(
      async ({
        input,
      }: {
        environmentId: EnvironmentId;
        input?: { threadId: ThreadId; followUp: boolean };
      }) => {
        if (!input) return AsyncResult.success(undefined);
        shells = shells.map((thread) =>
          thread.id === input.threadId
            ? { ...thread, followUpAt: input.followUp ? "2026-12-09T20:00:00Z" : null }
            : thread,
        );
        return AsyncResult.success(undefined);
      },
    );
    vi.mocked(useOrchestrationCommand).mockReturnValue(updateFollowUp);

    await using screen = await render(ui());
    const button = screen.getByRole("button", { name: /^Recent chats 1$/ });
    await button.click();
    await expect
      .element(screen.getByRole("button", { name: "Today & Yesterday" }))
      .toHaveAttribute("aria-pressed", "true");
    const group = screen.getByRole("list", { name: "Alpha" });
    await expect.element(group.getByRole("button", { name: /Today's chat/ })).toBeVisible();
    await expect.element(group.getByRole("button", { name: /Waiting for a reply/ })).toBeVisible();
    expect(screen.container.querySelector('[data-thread-item$=":older"]')).toBeNull();
    expect(screen.container.querySelector('[data-thread-item$=":child"]')).toBeNull();
    expect(screen.container.querySelector('[data-thread-item$=":done"]')).toBeNull();
    const settled = screen.getByRole("checkbox", { name: "Show settled" });
    const client = group.getByRole("button", { name: /Client review/ });
    const finished = group.getByRole("button", { name: /Settled chat/ });
    await screen.getByRole("button", { name: "Last 3 days" }).click();
    await expect.element(group.getByRole("button", { name: /Earlier chat/ })).toBeVisible();
    await expect.element(client).not.toBeInTheDocument();
    await settled.click();
    await expect.element(finished).toBeVisible();

    const all = screen.getByRole("button", { name: "All unsettled" });
    await all.click();
    await expect.element(all).toHaveAttribute("aria-pressed", "true");
    await expect.element(client).toBeVisible();
    await expect.element(finished).not.toBeInTheDocument();
    await expect.element(settled).not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Today & Yesterday" }).click();
    await expect.element(settled).toBeChecked();
    await expect.element(finished).toBeVisible();
    await expect.element(client).not.toBeInTheDocument();
    await screen.getByRole("button", { name: "Follow-up (1)" }).click();
    await expect.element(settled).not.toBeInTheDocument();
    await expect.element(finished).not.toBeInTheDocument();
    await expect.element(group.getByRole("button", { name: /Waiting for a reply/ })).toBeVisible();
    await screen.getByRole("button", { name: "Clear follow-up" }).click();
    expect(updateFollowUp).toHaveBeenCalledWith({
      environmentId,
      input: { threadId: old.id, followUp: false },
    });
    await screen.rerender(ui());
    await expect.element(screen.getByRole("button", { name: "Follow-up (0)" })).toBeVisible();
    await screen.getByRole("button", { name: "Recent chats", exact: true }).click();
    await expect
      .element(screen.getByRole("button", { name: "Collapse Alpha section" }))
      .toBeVisible();
  });

  it("opens and highlights Orla launches in their own section and lists them in Recent", async () => {
    using stack = new DisposableStack();
    const { ui, data, environmentId, projectId, update } = await setupSectionSearch(stack);
    const now = "2026-12-15T20:45:00Z";
    vi.setSystemTime(new Date(now));
    stack.defer(() => vi.useRealTimers());
    data.project = {
      ...data.project,
      sections: [{ id: "ht-ita", name: "HT ITA IT Ally", collapsed: false }],
    };
    const orla = makeThreadFixture({
      environmentId,
      projectId,
      id: ThreadId.make(ORLA_THREAD_ID),
      title: "Orla",
      sectionId: null,
      childrenExpanded: false,
    });
    const launch = (id: string, title: string) => {
      const thread = makeThreadFixture({
        environmentId,
        projectId,
        id: ThreadId.make(`mcp:launch:${id}`),
        title,
        sectionId: "ht-ita",
        sectionManualOverride: true,
        followUpAt: null,
        createdAt: now,
        lineage: { rootThreadId: orla.id, parentThreadId: orla.id, relationshipToParent: "child" },
      });
      return {
        ...thread,
        source: { ...thread.source, createdBy: "agent" as const, creationSource: "mcp" as const },
      };
    };
    const visited = {
      ...launch("close", "IT Ally November close"),
      pinnedAt: now,
      lastVisitedAt: now,
      hasPendingApprovals: true,
    };
    const fresh = { ...launch("update", "IT Ally update"), hasPendingUserInput: true };
    const helper = launch("helper", "/root/hidden");
    vi.mocked(useQuietThreadShells).mockReturnValue([orla, visited, fresh, helper]);

    const root = createRootRoute({ component: ui });
    const router = createRouter({
      routeTree: root.addChildren([
        createRoute({ getParentRoute: () => root, path: "/$environmentId/$threadId" }),
      ]),
      history: createMemoryHistory({ initialEntries: [`/${environmentId}/${orla.id}`] }),
    });
    // The active row follows the real route params on navigation.
    await using screen = await render(<RouterProvider router={router} />, { router: false });
    const section = screen.container.querySelector('[data-project-section="ht-ita"]')!;
    expect(section.querySelector("[data-waiting-mark]")?.textContent).toBe("2");
    const row = (id: ThreadId) =>
      page.elementLocator(section.querySelector(`[data-sidebar-row="${environmentId}:${id}"]`)!);
    await expect.element(row(fresh.id)).toBeVisible();
    await row(visited.id).click();
    await expect.element(row(visited.id)).toHaveAttribute("aria-current", "page");
    expect(screen.container.textContent).not.toContain(helper.title);
    await screen.getByRole("button", { name: "Recent chats", exact: true }).click();
    const recent = screen.getByRole("list", { name: "HT ITA IT Ally" });
    await expect.element(recent.getByText(visited.title)).toBeVisible();
    await expect.element(recent.getByText(fresh.title)).toBeVisible();
    await userEvent.hover(recent.getByText(fresh.title));
    const freshItem = screen.container.querySelector(
      `[data-thread-item="${environmentId}:${fresh.id}"]`,
    )!;
    await page
      .elementLocator(freshItem)
      .getByRole("button", { name: "Mark for follow-up" })
      .click();
    expect(update).toHaveBeenCalledWith({
      environmentId,
      input: { threadId: fresh.id, followUp: true },
    });
    expect(screen.container.textContent).not.toContain(helper.title);
  });

  it("searches section names and chat titles and restores collapsed sections", async () => {
    using stack = new DisposableStack();
    const { ui, update } = await setupSectionSearch(stack);
    await using screen = await render(ui());
    const search = screen.getByRole("combobox", { name: /search.*threads/i });
    await userEvent.fill(search, "zulu");
    const options = screen.getByRole("listbox").getByRole("option");
    await expect
      .element(options.nth(0))
      .toHaveAttribute("aria-label", "Go to section Zulu in Workroom");
    await expect
      .element(options.nth(1))
      .toHaveAttribute("aria-label", "Zulu Payroll review, Workroom");
    await expect
      .element(screen.getByRole("option", { name: /Receipt filing/ }))
      .not.toBeInTheDocument();
    await userEvent.keyboard("{ArrowDown}");
    await expect.element(options.nth(1)).toHaveAttribute("aria-selected", "true");
    await userEvent.fill(search, "payroll");
    await expect.element(screen.getByRole("option", { name: /Payroll review/ })).toBeVisible();
    await expect
      .element(screen.getByRole("option", { name: /Receipt filing/ }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("option", { name: /Go to section Zulu/ }))
      .not.toBeInTheDocument();
    await userEvent.fill(search, "");
    await expect.element(screen.getByRole("button", { name: "Expand Zulu section" })).toBeVisible();
    expect(update).not.toHaveBeenCalled();
  });

  it("saves dragged section order until reset", async () => {
    using stack = new DisposableStack();
    using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
    const { ui, update, data } = await setupSectionSearch(stack);
    await using screen = await render(ui());
    const order = () =>
      [...screen.container.querySelectorAll("[data-project-section]")].map((node) =>
        node.getAttribute("data-project-section"),
      );
    expect(order()).toEqual(["unsorted", "zulu", "alpha"]);
    await userEvent.keyboard("{Control>}1{/Control}");
    await vi.waitFor(() =>
      expect(screen.router!.state.location.pathname).toBe("/environment-test/unsorted"),
    );
    const source = screen.getByRole("button", { name: "Alpha section", exact: true }).element();
    const target = screen.getByRole("button", { name: "Collapse Unsorted section" }).element();
    const a = source.getBoundingClientRect(),
      b = target.getBoundingClientRect();
    const pointer = (type: string, x: number, y: number) =>
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: 8,
        pointerType: "mouse",
        isPrimary: true,
        button: 0,
        buttons: type === "pointerup" ? 0 : 1,
        clientX: x,
        clientY: y,
      });
    await act(() => source.dispatchEvent(pointer("pointerdown", a.left + 5, a.top + 5)));
    await act(() => document.dispatchEvent(pointer("pointermove", a.left + 5, a.top + 20)));
    await act(() => document.dispatchEvent(pointer("pointermove", b.left + 10, b.top + 10)));
    await act(() => {
      document.dispatchEvent(pointer("pointerup", b.left + 10, b.top + 10));
      source.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    await vi.waitFor(() =>
      expect(update).toHaveBeenCalledWith(
        expect.objectContaining({
          input: expect.objectContaining({
            sectionSortOrder: "manual",
            sections: expect.arrayContaining([
              expect.objectContaining({ id: "alpha", sidebarOrder: 0 }),
            ]),
          }),
        }),
      ),
    );
    await screen.rerender(ui());
    expect(order()).toEqual(["unsorted", "alpha", "zulu"]);
    await userEvent.click(screen.getByRole("button", { name: "Manage Workroom project" }));
    await userEvent.click(page.getByRole("menuitemradio", { name: "Alphabetical", exact: true }));
    await screen.rerender(ui());
    expect(data.project.sectionSortOrder).toBe("alphabetical");
    expect(order()).toEqual(["unsorted", "alpha", "zulu"]);
    await userEvent.click(screen.getByRole("button", { name: "Manage Workroom project" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Reset section order" }));
    await screen.rerender(ui());
    expect(data.project.sectionSortOrder).toBe("manual");
    expect(data.project.sections?.every((section) => section.sidebarOrder === undefined)).toBe(
      true,
    );
    expect(order()).toEqual(["unsorted", "alpha", "zulu"]);
  });

  it("replaces a section search with its newest open Orla launch and preserves saved collapse", async () => {
    using stack = new DisposableStack();
    const { sectionRouter, threads, environmentId, projectId, data } =
      await setupSectionSearch(stack);
    const orla = ThreadId.make(ORLA_THREAD_ID);
    const launch = makeThreadFixture({
      sectionId: "zulu",
      id: ThreadId.make("mcp:launch:review"),
      title: "Review",
      updatedAt: "2026-12-15T21:00:00Z",
      lineage: { rootThreadId: orla, parentThreadId: orla, relationshipToParent: "child" },
    });
    const newer = { sectionId: "zulu", updatedAt: "2026-12-15T22:00:00Z" };
    const chats = [
      ...threads,
      { ...launch, source: { ...launch.source, createdBy: "agent" as const } },
      makeThreadFixture({ ...newer, id: ThreadId.make("settled"), settledOverride: "settled" }),
      makeThreadFixture({
        ...newer,
        id: ThreadId.make("subagent"),
        lineage: { ...launch.lineage, relationshipToParent: "subagent" },
      }),
      makeThreadFixture({
        ...newer,
        id: ThreadId.make("side"),
        lineage: { ...launch.lineage, sideChat: true },
      }),
      makeThreadFixture({
        ...newer,
        id: ThreadId.make("delegated"),
        delegatedFrom: { environmentId, threadId: orla, title: "Orla" },
      }),
    ];
    vi.mocked(useQuietThreadShells).mockReturnValue(chats);
    vi.mocked(useVisibleThreadShells).mockReturnValue(chats);
    const router = sectionRouter();
    // Mount the actual section route beside the sidebar to exercise the redirect and history.
    await using screen = await render(<RouterProvider router={router} />, { router: false });
    const search = screen.getByRole("combobox", { name: /search.*threads/i });
    using scroll = vi.spyOn(Element.prototype, "scrollIntoView");
    await userEvent.fill(search, "zulu");
    const header = screen.getByRole("option", {
      name: "Go to section Zulu in Workroom",
      exact: true,
    });
    await expect.element(header).toBeVisible();
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => {
      expect(decodeURIComponent(router.state.location.pathname)).toBe(
        `/${environmentId}/${launch.id}`,
      );
      expect(useSectionLinkStore.getState().target).toEqual({
        environmentId,
        projectId,
        sectionId: "zulu",
        threadId: launch.id,
      });
    });
    await expect.element(search).toHaveValue("");
    await expect
      .element(screen.getByRole("button", { name: "Collapse Zulu section" }))
      .toBeVisible();
    // The user asked for this section, so the sidebar scrolls to it once.
    expect(scroll.mock.contexts).toContain(
      screen.container.querySelector('[data-project-section="zulu"]'),
    );
    expect(data.project.sections?.find((section) => section.id === "zulu")?.collapsed).toBe(true);
    await expect.element(screen.getByText("Review", { exact: true })).toBeVisible();
    expect(
      screen.container
        .querySelector(`[data-sidebar-row="${environmentId}:${launch.id}"]`)
        ?.getAttribute("aria-current"),
    ).toBe("page");
    expect(screen.container.textContent).not.toContain("Section opened in the sidebar.");
    await act(() => router.history.back());
    await vi.waitFor(() => {
      expect(router.state.location.pathname).toBe("/");
      expect(useSectionLinkStore.getState().target).toBeNull();
    });
  });

  it("opens the latest settled chat from a direct link and reveals its collapsed section", async () => {
    using stack = new DisposableStack();
    const { sectionRouter, threads, environmentId, data } = await setupSectionSearch(stack);
    const useSnapshot = create<{ projects: EnvironmentProject[] }>(() => ({ projects: [] }));
    vi.mocked(useProjects).mockImplementation(() => useSnapshot().projects);
    const chats = threads.slice(0, 2).map((thread, i) => ({
      ...thread,
      settledOverride: "settled" as const,
      updatedAt: `2026-12-1${i}T23:00:00Z`,
    }));
    vi.mocked(useQuietThreadShells).mockReturnValue(chats);
    vi.mocked(useVisibleThreadShells).mockReturnValue(chats);
    const router = sectionRouter("/section/zulu");
    // Direct links start on the section route without a prior search target.
    await using screen = await render(<RouterProvider router={router} />, { router: false });
    await expect.element(screen.getByRole("main").getByText("Loading…")).toBeVisible();
    await act(() => useSnapshot.setState({ projects: [data.project] }));
    await vi.waitFor(() => {
      expect(router.state.location.pathname).toBe(`/${environmentId}/receipts`);
      expect(useSectionLinkStore.getState().target?.threadId).toBe("receipts");
    });
    await expect.element(screen.getByText("Receipt filing", { exact: true })).toBeVisible();
    expect(router.history.length).toBe(1);
  });

  it("lists chats in activity order on request and opens the selected chat", async () => {
    using stack = new DisposableStack();
    const { sectionRouter, threads, environmentId } = await setupSectionSearch(stack);
    vi.mocked(useVisibleThreadShells).mockReturnValue([
      threads[0]!,
      { ...threads[1]!, settledOverride: "settled", updatedAt: "2026-12-15T22:00:00Z" },
    ]);
    const router = sectionRouter("/section/zulu?view=list");
    // Exercise the route's search validator and the list's real navigation.
    await using screen = await render(<RouterProvider router={router} />, { router: false });
    const main = screen.getByRole("main");
    await expect.element(main.getByRole("listitem")).toHaveLength(2);
    const latest = main.getByRole("listitem").first();
    await expect.element(latest.getByText("Receipt filing")).toBeVisible();
    await expect.element(latest.getByText("Settled")).toBeVisible();
    await latest.getByRole("button").click();
    await vi.waitFor(() =>
      expect(router.state.location.pathname).toBe(`/${environmentId}/receipts`),
    );
  });

  it("creates a draft in the linked empty child section from the center pane", async () => {
    using stack = new DisposableStack();
    const { sectionRouter, data, threads, projectId, environmentId } =
      await setupSectionSearch(stack);
    data.project = {
      ...data.project,
      sections: [
        ...data.project.sections!,
        { id: "empty", name: "New client", parentSectionId: "zulu", collapsed: true },
      ],
    };
    const store = useComposerDraftStore.getState();
    stack.defer(() => useComposerDraftStore.setState(store, true));
    vi.mocked(readProjects).mockReturnValue([data.project]);
    stack.defer(() => vi.mocked(readProjects).mockRestore());
    vi.mocked(useVisibleThreadShells).mockReturnValue(threads);
    const router = sectionRouter("/section/empty");
    // Follow the draft navigation through the same router as the section.
    await using screen = await render(<RouterProvider router={router} />, { router: false });
    const main = screen.getByRole("main");
    await expect.element(main.getByRole("heading", { name: "New client" })).toBeVisible();
    await expect.element(main.getByText("Zulu")).toBeVisible();
    await expect.element(main.getByText("No chats in this section yet")).toBeVisible();
    expect(main.element().textContent).not.toContain("Section opened in the sidebar.");
    await main.getByRole("button", { name: "New chat" }).click();
    await vi.waitFor(() => {
      expect(router.state.location.pathname).toMatch(/^\/draft\//);
      const draftId = DraftId.make(router.state.location.pathname.slice("/draft/".length));
      expect(store.getDraftSession(draftId)).toMatchObject({
        projectId,
        environmentId,
        sectionId: "empty",
        environmentSelection: "manual",
      });
    });
  });

  it("opens a section search result by pointer", async () => {
    using stack = new DisposableStack();
    const { ui } = await setupSectionSearch(stack);
    await using screen = await render(ui());
    const search = screen.getByRole("combobox", { name: /search.*threads/i });
    await userEvent.fill(search, "alpha");
    await userEvent.click(
      screen.getByRole("option", { name: "Go to section Alpha in Workroom", exact: true }),
    );
    await vi.waitFor(() => expect(useSectionLinkStore.getState().target?.sectionId).toBe("alpha"));
    await expect.element(search).toHaveValue("");
  });

  it("clears the search when opening a matching chat", async () => {
    using stack = new DisposableStack();
    const { ui, environmentId, projectId } = await setupSectionSearch(stack);
    await using screen = await render(ui());
    const search = screen.getByRole("combobox", { name: /search.*threads/i });
    useSectionLinkStore.setState({ target: { environmentId, projectId, sectionId: "alpha" } });
    await userEvent.fill(search, "unsorted");
    await expect
      .element(screen.getByRole("option", { name: /Go to section Unsorted/ }))
      .not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("option", { name: /Unsorted work/ }));
    await vi.waitFor(() =>
      expect(screen.router!.state.location.pathname).toBe("/environment-test/unsorted"),
    );
    await expect.element(search).toHaveValue("");
    expect(useSectionLinkStore.getState().target).toBeNull();
  });

  it("opens a nested section from search without changing its saved collapse state", async () => {
    using stack = new DisposableStack();
    const { ui, environmentId, projectId, data } = await setupSectionSearch(stack);
    await using screen = await render(ui());
    const search = screen.getByRole("combobox", { name: /search.*threads/i });
    using scroll = vi.spyOn(Element.prototype, "scrollIntoView");
    data.project = {
      ...data.project,
      sections: [
        ...data.project.sections!,
        { id: "empty", name: "Empty child", parentSectionId: "zulu", collapsed: true },
      ],
    };
    await screen.rerender(ui());
    await userEvent.fill(search, "empty child");
    await userEvent.click(
      screen.getByRole("option", { name: "Go to section Empty child in Workroom", exact: true }),
    );
    await vi.waitFor(() =>
      expect(useSectionLinkStore.getState().target).toEqual({
        environmentId,
        projectId,
        sectionId: "empty",
        parentSectionId: "zulu",
      }),
    );
    await expect.element(search).toHaveValue("");
    await expect
      .element(screen.getByRole("button", { name: "Collapse Zulu section" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Collapse Empty child section" }))
      .toBeVisible();
    // The user asked for this section, so the sidebar scrolls to it once and keeps All environments.
    expect(scroll.mock.contexts).toContain(
      screen.container.querySelector('[data-project-section="empty"]'),
    );
    expect(useUiStateStore.getState().sidebarEnvironmentScopeId).toBe("all");
    expect(data.project.sections?.find((section) => section.id === "empty")?.collapsed).toBe(true);
  });

  it("opens section details by pointer and keyboard", async () => {
    using stack = new DisposableStack();
    const { ui } = await setupSectionSearch(stack);
    await using screen = await render(ui());
    await userEvent.click(screen.getByRole("button", { name: "Alpha section", exact: true }));
    await expect.element(page.getByRole("dialog", { name: "Section: Alpha" })).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    const zulu = screen.getByRole("button", { name: "Zulu section", exact: true }).element();
    zulu.focus();
    expect(document.activeElement).toBe(zulu);
    await userEvent.keyboard("{Enter}");
    await expect.element(page.getByRole("dialog", { name: "Section: Zulu" })).toBeVisible();
  });

  it.each(["folder", "project", "section"] as const)("opens %s schedules", async (menu) => {
    const sections = menu !== "folder";
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    const previousEnvironmentScope = useUiStateStore.getState().sidebarEnvironmentScopeId;
    stack.defer(() =>
      useUiStateStore.setState({ sidebarEnvironmentScopeId: previousEnvironmentScope }),
    );
    useUiStateStore.setState({ sidebarEnvironmentScopeId: "all" });
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      boringSidebarEnabled: true,
    });
    const environmentId = EnvironmentId.make("schedule-environment");
    const project: EnvironmentProject = {
      id: ProjectId.make("schedule-project"),
      environmentId,
      title: "Schedule project",
      workspaceRoot: "/schedule-project",
      repositoryIdentity: null,
      defaultModelSelection: null,
      scripts: [],
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
      sections: [{ id: "client", name: "Client", collapsed: false }],
    };
    vi.mocked(useProjects).mockReturnValue([project]);
    vi.mocked(useQuietThreadShells).mockReturnValue([
      makeThreadFixture({
        environmentId,
        projectId: project.id,
        id: ThreadId.make("scheduled-project-chat"),
        sectionId: "client",
      }),
    ]);
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([
        [
          environmentId,
          {
            environment: { capabilities: { projectSections: sections } },
          } as EnvironmentServerConfig,
        ],
      ]),
    );
    await using screen = await render(
      <SidebarProvider>
        <aside className="flex h-screen w-72 flex-col">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </aside>
      </SidebarProvider>,
    );
    using navigate = vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined);
    const openMenu = async () => {
      if (sections) {
        if (menu === "section") {
          await userEvent.hover(
            screen.getByRole("button", { name: "Client section", exact: true }),
          );
        }
        await userEvent.click(
          screen.getByRole("button", {
            name: menu === "project" ? "Manage Schedule project project" : "Manage Client section",
          }),
        );
      } else {
        await userEvent.click(
          screen.getByTestId("sidebar-project-folder").getByRole("button").first(),
          { button: "right" },
        );
      }
    };
    for (const [label, create] of [
      ["Scheduled tasks", undefined],
      ["Make schedule", true],
    ] as const) {
      await openMenu();
      await userEvent.click(page.getByRole("menuitem", { name: label, exact: true }));
      await vi.waitFor(() =>
        expect(navigate).toHaveBeenLastCalledWith({
          to: "/settings/scheduled-tasks",
          search: {
            project: "schedule-environment:/schedule-project",
            machine: sections ? environmentId : undefined,
            checkout: sections ? "schedule-environment:/schedule-project" : undefined,
            taskId: undefined,
            create,
            ...(create ? { projectId: project.id, environmentId } : {}),
            ...(menu === "section"
              ? { section: JSON.stringify([environmentId, "schedule-project", "client"]) }
              : {}),
          },
        }),
      );
    }
  });

  it("shows source peers and one collapsed cross-project work group without changing saved identities", async () => {
    const environmentId = EnvironmentId.make("source-environment");
    const projectId = ProjectId.make("source-project");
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
      sections: [
        {
          id: "client",
          name: "Client",
          collapsed: false,
          nativeSource: {
            providerInstanceId: ProviderInstanceId.make("codex-christine"),
            workspaceRoot: "/workroom",
            threads: [
              {
                nativeThreadId: "native",
                threadId: ThreadId.make("peer"),
                title: "Codex source title",
              },
            ],
          },
        },
      ],
    };
    const peer = makeThreadFixture({
      environmentId,
      projectId,
      id: ThreadId.make("peer"),
      title: "Existing handoff title",
      sectionId: "client",
    });
    const business = makeThreadFixture({
      environmentId,
      projectId,
      id: ThreadId.make("business"),
      title: "Protected business",
      sectionId: "client",
    });
    const lanes = [
      makeThreadFixture({
        environmentId,
        projectId,
        id: ThreadId.make("lane-a"),
        title: "Lane A",
        worktreePath: "/workroom",
      }),
      makeThreadFixture({
        environmentId,
        projectId: ProjectId.make("other-project"),
        id: ThreadId.make("lane-b"),
        title: "Lane B",
        worktreePath: "/infrastructure",
      }),
    ];
    const before = JSON.stringify([peer, business, ...lanes]);
    const update = vi.fn(async () => true);
    function Harness() {
      const [sourceOnly, setSourceOnly] = useState(true);
      return (
        <SidebarProjectSections
          projects={[project]}
          threads={[peer, business]}
          workThreads={lanes}
          nativeSourceOnly={sourceOnly}
          onNativeSourceOnlyChange={setSourceOnly}
          canUpdate={() => true}
          onUpdate={update}
          onOpenSection={() => {}}
          renderThread={(thread) => <li key={thread.id}>{thread.title}</li>}
        />
      );
    }
    // This isolated source/group control has no navigation.
    await using screen = await render(
      <ul>
        <Harness />
      </ul>,
      { router: false },
    );
    await expect.element(screen.getByText("Existing handoff title")).toBeVisible();
    await expect.element(screen.getByText("Protected business")).toBeVisible();
    expect(screen.container.textContent).not.toContain("Lane A");
    await userEvent.click(screen.getByRole("button", { name: "Otis work (2)" }));
    await expect.element(screen.getByText("Lane A")).toBeVisible();
    await expect.element(screen.getByText("Lane B")).toBeVisible();
    expect(screen.container.textContent).not.toContain("Show all T3 chats");
    expect(screen.container.textContent).not.toContain("Show Codex chats");
    expect(update).not.toHaveBeenCalled();
    expect(JSON.stringify([peer, business, ...lanes])).toBe(before);
  });
  it("preserves user child expansion but keeps agent subagents out of business sections", async () => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      boringSidebarEnabled: false,
    });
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
      sections: [
        { id: "client-a", name: "Client A", collapsed: false },
        { id: "client-b", name: "Client B", collapsed: false },
      ],
    };
    const parent = makeThreadFixture({
      id: ThreadId.make("parent"),
      title: "Parent work",
      sectionId: "client-a",
    });
    const child = makeThreadFixture({
      id: ThreadId.make("child"),
      title: "Child work",
      sectionId: "client-b",
      lineage: {
        rootThreadId: parent.id,
        parentThreadId: parent.id,
        relationshipToParent: "child",
      },
      runtime: {
        status: "running",
        activeRunId: null,
        providerInstanceId: ProviderInstanceId.make("codex"),
        providerName: null,
        lastError: null,
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    });
    const grandchild = makeThreadFixture({
      id: ThreadId.make("grandchild"),
      title: "Grandchild work",
      sectionId: "client-b",
      hasPendingUserInput: true,
      lineage: {
        rootThreadId: parent.id,
        parentThreadId: child.id,
        relationshipToParent: "subagent",
      },
    });
    const promoted = makeThreadFixture({
      id: ThreadId.make("client-orphan"),
      title: "Visible client work",
      sectionId: "client-b",
      lineage: {
        rootThreadId: ThreadId.make("hidden-infrastructure"),
        parentThreadId: ThreadId.make("hidden-infrastructure"),
        relationshipToParent: "child",
      },
    });
    let threads = [parent, child, grandchild, promoted];
    vi.mocked(useProjects).mockReturnValue([project]);
    vi.mocked(useQuietThreadShells).mockImplementation(() => threads);
    const config = { environment: { capabilities: { projectSections: true } } } as ServerConfig;
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([[environmentId, config as EnvironmentServerConfig]]),
    );
    const update = vi.fn(
      async (value: {
        environmentId: EnvironmentId;
        input?: { threadId?: ThreadId; childrenExpanded?: boolean };
      }) => {
        const childrenExpanded = value.input?.childrenExpanded;
        if (childrenExpanded !== undefined) {
          threads = threads.map((thread) =>
            thread.id === value.input?.threadId ? { ...thread, childrenExpanded } : thread,
          );
        }
        return AsyncResult.success(undefined);
      },
    );
    vi.mocked(useOrchestrationCommand).mockReturnValue(update);
    const ui = () => (
      <SidebarProvider>
        <aside className="flex h-screen w-72 flex-col">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </aside>
      </SidebarProvider>
    );
    await using screen = await render(ui());
    const row = (id: ThreadId) =>
      screen.container.querySelector(`[data-thread-item="${environmentId}:${id}"]`);
    expect(row(child.id)).toBeNull();
    expect(
      row(promoted.id)?.closest("[data-project-section]")?.getAttribute("data-project-section"),
    ).toBe("client-b");
    await screen.getByRole("button", { name: "Expand children of Parent work, 1 child" }).click();
    await vi.waitFor(() =>
      expect(update).toHaveBeenCalledWith(
        expect.objectContaining({ input: { threadId: parent.id, childrenExpanded: true } }),
      ),
    );
    await screen.rerender(ui());
    expect(
      row(child.id)?.closest("[data-project-section]")?.getAttribute("data-project-section"),
    ).toBe("client-a");
    expect(row(child.id)?.querySelector("[data-child-status]")?.textContent).toMatch(/Working\d/);
    expect(row(grandchild.id)).toBeNull();
    expect(screen.container.textContent).not.toContain("Grandchild work");
    expect(
      screen.container.querySelector('[aria-label="Expand children of Child work, 1 child"]'),
    ).toBeNull();
    await screen.getByRole("button", { name: "Collapse children of Parent work, 1 child" }).click();
    await screen.rerender(ui());
    expect(row(child.id)).toBeNull();
    expect(screen.container.textContent).not.toContain("hidden-infrastructure");
  });

  it("lists a new client chat immediately and keeps its row through the first send", async () => {
    using stack = new DisposableStack();
    const store = useComposerDraftStore.getState();
    stack.defer(() => useComposerDraftStore.setState(store, true));
    useComposerDraftStore.setState({
      draftsByThreadKey: {},
      draftThreadsByThreadKey: {},
      logicalProjectDraftThreadKeyByLogicalProjectKey: {},
    });
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, boringSidebarEnabled: false });
    const environmentId = EnvironmentId.make("environment-test");
    const projectId = ProjectId.make("project-test");
    const sectionId = "client";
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
      sections: [{ id: sectionId, name: "Client", collapsed: false, threadOrder: [] }],
    };
    const older = makeThreadFixture({
      id: ThreadId.make("older-client-chat"),
      title: "Earlier client chat",
      sectionId,
    });
    let shells = [older];
    vi.mocked(readProjects).mockReturnValue([project]);
    vi.mocked(readProject).mockReturnValue(project);
    stack.defer(() => vi.mocked(readProjects).mockRestore());
    stack.defer(() => vi.mocked(readProject).mockRestore());
    vi.mocked(useProjects).mockReturnValue([project]);
    vi.mocked(useQuietThreadShells).mockImplementation(() => shells);
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([
        [
          environmentId,
          { environment: { capabilities: { projectSections: true } } } as EnvironmentServerConfig,
        ],
      ]),
    );
    const ui = () => (
      <SidebarProvider>
        <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
      </SidebarProvider>
    );
    await using screen = await render(ui());
    const section = screen.container.querySelector('[data-project-section="client"]');
    expect(section).not.toBeNull();
    const draftsInSection = () => section!.querySelectorAll('[data-testid="sidebar-draft-row"]');
    const rowsInSection = () =>
      Array.from(section!.querySelectorAll("[data-thread-item]"), (row) =>
        row.getAttribute("data-thread-item"),
      );
    await screen.getByRole("button", { name: "New chat in Client" }).click();
    await vi.waitFor(() =>
      expect(Object.keys(useComposerDraftStore.getState().draftThreadsByThreadKey)).toHaveLength(1),
    );
    const [key, draft] = Object.entries(
      useComposerDraftStore.getState().draftThreadsByThreadKey,
    )[0]!;
    const draftId = DraftId.make(key);
    expect.soft(draft.sectionId).toBe(sectionId);
    expect.soft(draft.environmentSelection).toBe("manual");
    expect.soft(draftsInSection(), "before the first message").toHaveLength(1);

    await act(() => store.setPrompt(draftId, "First message"));
    expect.soft(draftsInSection(), "after writing the first message").toHaveLength(1);
    await act(() => {
      store.markDraftThreadPromoting(draftId);
      store.setPrompt(draftId, "");
    });
    expect.soft(draftsInSection(), "while the server is creating the chat").toHaveLength(1);

    const created = makeThreadFixture({
      id: draft.threadId,
      title: "New client chat",
      createdAt: draft.createdAt,
      sectionId,
    });
    const helper = makeThreadFixture({
      id: ThreadId.make("thread:subagent:client-helper"),
      title: "/root/helper",
      createdAt: draft.createdAt,
      sectionId,
      lineage: {
        rootThreadId: created.id,
        parentThreadId: created.id,
        relationshipToParent: "subagent",
      },
    });
    shells = [created, helper, older];
    await screen.rerender(ui());
    expect(draftsInSection()).toHaveLength(0);
    expect(rowsInSection()).toEqual([
      `${environmentId}:${created.id}`,
      `${environmentId}:${older.id}`,
    ]);

    await act(() => store.finalizePromotedDraftThread(draftId));
    shells = [{ ...created, hasPendingApprovals: true }, { ...older }];
    await screen.rerender(ui());
    expect(rowsInSection(), "after the next shell update").toEqual([
      `${environmentId}:${created.id}`,
      `${environmentId}:${older.id}`,
    ]);

    shells = [{ ...created, settledOverride: "settled" }, older];
    await screen.rerender(ui());
    expect(rowsInSection()).toEqual([`${environmentId}:${older.id}`]);
    await expect.element(screen.getByRole("button", { name: "Settled (1)" })).toBeVisible();
    shells = [{ ...created, archivedAt: draft.createdAt }, older];
    await screen.rerender(ui());
    expect(rowsInSection()).toEqual([`${environmentId}:${older.id}`]);
    await expect
      .element(screen.getByRole("button", { name: "Settled (1)" }))
      .not.toBeInTheDocument();
  });

  it("moves a chat by dragging and by its menu, then reads the assignments back from a fresh snapshot", async () => {
    using stack = new DisposableStack();
    const previousSettings = getClientSettings();
    stack.defer(() => __setClientSettingsForTests(previousSettings));
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      boringSidebarEnabled: false,
    });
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
      sections: [
        { id: "client-a", name: "Client A", collapsed: false },
        { id: "client-b", name: "Client B", collapsed: false },
        { id: "payables", name: "Payables", parentSectionId: "client-b", collapsed: false },
      ],
    };
    let thread = makeThreadFixture({
      environmentId,
      projectId,
      title: "Client work",
      sectionId: "client-a",
    });
    const otherThreads = [
      makeThreadFixture({
        id: ThreadId.make("pinned"),
        title: "Pinned work",
        pinnedAt: "2026-01-01T00:00:00.000Z",
      }),
      makeThreadFixture({
        id: ThreadId.make("settled"),
        title: "Settled work",
        settledOverride: "settled",
        settledAt: "2026-01-01T00:00:00.000Z",
      }),
      makeThreadFixture({
        id: ThreadId.make("snoozed"),
        title: "Snoozed work",
        snoozedUntil: "2099-01-01T00:00:00.000Z",
      }),
      makeThreadFixture({
        id: ThreadId.make("working"),
        title: "Running work",
        runtime: {
          status: "running",
          activeRunId: null,
          providerInstanceId: ProviderInstanceId.make("codex"),
          providerName: null,
          lastError: null,
          updatedAt: "2026-01-01T00:00:00.000Z",
        },
      }),
    ];
    vi.mocked(useProjects).mockReturnValue([project]);
    vi.mocked(useQuietThreadShells).mockReturnValue([thread, ...otherThreads]);
    const config = { environment: { capabilities: { projectSections: true } } } as ServerConfig;
    vi.mocked(useServerConfigs).mockReturnValue(
      new Map([[environmentId, config as EnvironmentServerConfig]]),
    );
    const move = vi.fn(
      async (value: {
        environmentId: EnvironmentId;
        input?: { sectionId?: string | null; sectionAssignment?: string };
      }) => {
        if (value.input?.sectionId !== undefined) {
          thread = { ...thread, sectionId: value.input.sectionId, sectionManualOverride: true };
        }
        return AsyncResult.success(undefined);
      },
    );
    vi.mocked(useOrchestrationCommand).mockReturnValue(move);
    const ui = () => (
      <SidebarProvider>
        <aside className="flex h-screen w-72 flex-col">
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </aside>
      </SidebarProvider>
    );
    await page.viewport(1024, 900);
    await using screen = await render(ui());
    expect(
      screen.getByRole("button", { name: "New chat in Client A", exact: true }).element(),
    ).not.toBeNull();
    for (const other of otherThreads) {
      const row = screen.container.querySelector(
        `[data-thread-item="${scopedThreadKey(scopeThreadRef(other.environmentId, other.id))}"]`,
      );
      if (other.settledOverride === "settled") expect(row).toBeNull();
      else expect(row).not.toBeNull();
    }
    await userEvent.click(screen.getByRole("button", { name: "Settled (1)", exact: true }));
    expect(
      screen.container.querySelector(
        `[data-thread-item="${scopedThreadKey(scopeThreadRef(otherThreads[1]!.environmentId, otherThreads[1]!.id))}"]`,
      ),
    ).not.toBeNull();
    const threadRow = (sectionId: string) =>
      screen.container.querySelector<HTMLElement>(
        `[data-project-section="${sectionId}"] [data-thread-item="${scopedThreadKey(scopeThreadRef(environmentId, thread.id))}"] [data-sidebar-row]`,
      )!;
    const drag = async (from: HTMLElement, to: Element) => {
      const source = from.getBoundingClientRect();
      const target = to.getBoundingClientRect();
      const pointer = (type: string, x: number, y: number) =>
        new PointerEvent(type, {
          bubbles: true,
          cancelable: true,
          pointerId: 7,
          pointerType: "mouse",
          isPrimary: true,
          button: 0,
          buttons: type === "pointerup" ? 0 : 1,
          clientX: x,
          clientY: y,
        });
      const x = target.left + target.width / 2;
      const y = target.top + target.height / 2;
      await act(() =>
        from.dispatchEvent(pointer("pointerdown", source.left + 30, source.top + 10)),
      );
      await act(() =>
        document.dispatchEvent(pointer("pointermove", source.left + 30, source.top + 20)),
      );
      await act(() => document.dispatchEvent(pointer("pointermove", x, y)));
      await act(() => document.dispatchEvent(pointer("pointerup", x, y)));
    };
    await drag(
      threadRow("client-a"),
      screen.getByRole("button", { name: "Payables section", exact: true }).element(),
    );
    await vi.waitFor(() =>
      expect(move).toHaveBeenCalledWith(
        expect.objectContaining({
          environmentId,
          input: expect.objectContaining({ sectionId: "payables", sectionAssignment: "manual" }),
        }),
      ),
    );
    vi.mocked(useQuietThreadShells).mockReturnValue([thread, ...otherThreads]);
    await screen.rerender(ui());
    expect(
      screen.container.querySelector('[data-project-section="payables"] [data-thread-item]'),
    ).not.toBeNull();

    await drag(
      threadRow("payables"),
      screen.container.querySelector('[data-project-section="unsorted"]')!,
    );
    await vi.waitFor(() => expect(thread.sectionId).toBeNull());
    vi.mocked(useQuietThreadShells).mockReturnValue([thread, ...otherThreads]);
    await screen.rerender(ui());
    expect(threadRow("unsorted")).not.toBeNull();

    thread = { ...thread, sectionId: "payables" };
    vi.mocked(useQuietThreadShells).mockReturnValue([thread, ...otherThreads]);
    await screen.rerender(ui());
    move.mockClear();
    await userEvent.click(threadRow("payables"), { button: "right" });
    await userEvent.hover(page.getByRole("menuitem", { name: "Move to section", exact: true }));
    await userEvent.click(page.getByRole("menuitemradio", { name: "Unsorted", exact: true }));
    await vi.waitFor(() =>
      expect(move).toHaveBeenCalledWith(
        expect.objectContaining({
          input: expect.objectContaining({ sectionId: null, sectionAssignment: "manual" }),
        }),
      ),
    );
    vi.mocked(useQuietThreadShells).mockReturnValue([thread, ...otherThreads]);
    await screen.rerender(ui());
    expect(
      screen.container.querySelector('[data-project-section="unsorted"] [data-thread-item]'),
    ).not.toBeNull();
    expect(thread.sectionManualOverride).toBe(true);
  });

  it("keeps the sidebar scroll and collapse state across alt-tab, offers Show in sidebar, tracks changes, and offers a way back", async () => {
    using stack = new DisposableStack();
    const { sectionRouter, data, environmentId, projectId } = await setupSectionSearch(stack);
    data.project = {
      ...data.project,
      sections: [
        { id: "billing", name: "Client Billing", collapsed: false },
        { id: "prospects", name: "Acme Prospects", collapsed: true },
      ],
    };
    const quoteId = ThreadId.make("northwind-chat");
    const initialShells = [
      makeThreadFixture({
        environmentId,
        projectId,
        id: ThreadId.make("billing-chat"),
        title: "12/16 Client invoicing check",
        sectionId: "billing",
      }),
      makeThreadFixture({
        environmentId,
        projectId,
        id: quoteId,
        title: "12/16 Northwind quarterly quote response",
        sectionId: "prospects",
        sectionManualOverride: true,
      }),
    ];
    const useTestShells = create(() => ({ shells: initialShells }));
    vi.mocked(useQuietThreadShells).mockImplementation(() => useTestShells((s) => s.shells));
    vi.mocked(useVisibleThreadShells).mockImplementation(() => useTestShells((s) => s.shells));
    vi.mocked(readEnvironmentServerConfigLoaded).mockReturnValue(true);
    stack.defer(() => vi.mocked(readEnvironmentServerConfigLoaded).mockRestore());
    const command = vi.fn(async (arg?: unknown) => {
      void arg;
      return AsyncResult.success(undefined);
    });
    vi.mocked(useOrchestrationCommand).mockReturnValue(command);

    using scrollSpy = vi.spyOn(Element.prototype, "scrollIntoView");
    const router = sectionRouter(`/${environmentId}/${quoteId}`);
    await using screen = await render(<RouterProvider router={router} />, { router: false });

    // Opening the app on a chat in a collapsed section opens that section for it, without saving,
    // and centers the chat once.
    await vi.waitFor(() =>
      expect(
        screen.container.querySelector(`[data-thread-item="${environmentId}:${quoteId}"]`),
      ).not.toBeNull(),
    );
    await vi.waitFor(() => expect(scrollSpy).toHaveBeenCalledWith({ block: "center" }));
    scrollSpy.mockClear();
    expect(data.project.sections?.find((section) => section.id === "prospects")?.collapsed).toBe(
      true,
    );
    const viewport = screen.container.querySelector<HTMLElement>(
      "[data-slot='scroll-area-viewport']",
    )!;
    const scrollTop = viewport.scrollTop;

    // Alt-tab away (blur), an external settle happens while away, then return (focus).
    // The sidebar must NEVER scroll for blur/focus or a background change.
    await act(() => {
      window.dispatchEvent(new Event("blur"));
      useTestShells.setState({
        shells: [initialShells[0]!, { ...initialShells[1]!, settledOverride: "settled" as const }],
      });
    });
    await act(() => {
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(scrollSpy).not.toHaveBeenCalled();
    expect(viewport.scrollTop).toBe(scrollTop);

    // Way Back note appears cleanly after the external settle while away.
    await vi.waitFor(() =>
      expect(screen.container.querySelector("[data-chat-moved-notice]")).not.toBeNull(),
    );
    const notice = screen.container.querySelector("[data-chat-moved-notice]");
    expect(notice?.textContent).toContain("12/16 Northwind quarterly");
    expect(notice?.textContent).toContain("moved to Settled");

    // The open chat stays listed in its section's Settled list.
    await expect
      .element(screen.getByRole("button", { name: /12\/16 Northwind quarterly/ }))
      .toBeVisible();

    // Recent chats shows Just opened (including the settled chat) and the Changes trail with actor.
    await screen.getByRole("button", { name: "Recent chats", exact: true }).click();
    const justOpened = screen.container.querySelector("[data-recent-just-opened]");
    expect(justOpened?.textContent).toContain("12/16 Northwind quarterly");
    expect(justOpened?.textContent).toContain("Settled");
    await screen.getByRole("button", { name: /^Changes/ }).click();
    const changesList = screen.container.querySelector("[data-recent-changes-list]");
    expect(changesList?.textContent).toContain("moved to Settled");
    expect(changesList?.textContent).toContain("By An agent");

    // Closing Recent chats and clicking Put it back invokes unsettle and clears the notice.
    await screen.getByRole("button", { name: "Recent chats", exact: true }).click();
    command.mockClear();
    await screen.getByRole("button", { name: "Put it back" }).click();
    await vi.waitFor(() => expect(command).toHaveBeenCalled());
    await vi.waitFor(() =>
      expect(screen.container.querySelector("[data-chat-moved-notice]")).toBeNull(),
    );
  });

  async function setupNavigationReveal(stack: DisposableStack) {
    const setup = await setupSectionSearch(stack);
    const { data, environmentId, projectId } = setup;
    data.project = {
      ...data.project,
      sections: [
        { id: "above", name: "Above", collapsed: false },
        { id: "zulu", name: "Zulu", collapsed: true },
        { id: "below", name: "Below", collapsed: false },
      ],
    };
    const filler = (sectionId: string, count: number) =>
      Array.from({ length: count }, (_, index) =>
        makeThreadFixture({
          environmentId,
          projectId,
          id: ThreadId.make(`${sectionId}-${index}`),
          title: `${sectionId} chat ${index}`,
          sectionId,
        }),
      );
    const parent = makeThreadFixture({
      environmentId,
      projectId,
      id: ThreadId.make("parent"),
      title: "Payroll parent",
      sectionId: "zulu",
    });
    const child = makeThreadFixture({
      environmentId,
      projectId,
      id: ThreadId.make("child"),
      title: "Payroll child",
      sectionId: "zulu",
      lineage: {
        rootThreadId: parent.id,
        parentThreadId: parent.id,
        relationshipToParent: "child",
      },
    });
    const useTestShells = create(() => ({
      shells: [...filler("above", 25), parent, child, ...filler("below", 25)],
    }));
    vi.mocked(useQuietThreadShells).mockImplementation(() => useTestShells((s) => s.shells));
    vi.mocked(useVisibleThreadShells).mockImplementation(() => useTestShells((s) => s.shells));
    const router = setup.sectionRouter("/");
    const screen = await render(<RouterProvider router={router} />, { router: false });
    const viewport = () =>
      screen.container.querySelector<HTMLElement>("[data-slot='scroll-area-viewport']")!;
    const row = (id: ThreadId) =>
      screen.container.querySelector<HTMLElement>(`[data-thread-item="${environmentId}:${id}"]`);
    const rowKeys = () =>
      [...screen.container.querySelectorAll("[data-thread-item]")].map((entry) =>
        entry.getAttribute("data-thread-item"),
      );
    const offCenter = (id: ThreadId) => {
      const box = row(id)!.getBoundingClientRect();
      const frame = viewport().getBoundingClientRect();
      return Math.abs(box.top + box.height / 2 - (frame.top + frame.height / 2));
    };
    const goTo = (id: ThreadId) =>
      act(() =>
        router.navigate({
          to: "/$environmentId/$threadId",
          params: { environmentId, threadId: id },
        }),
      );
    await expect.element(screen.getByText("below chat 24", { exact: true })).toBeInTheDocument();
    return {
      ...setup,
      screen,
      router,
      useTestShells,
      parent,
      child,
      viewport,
      row,
      rowKeys,
      offCenter,
      goTo,
    };
  }

  it("centers the chat the user goes to, opening only its section and parent, and moves nothing else", async () => {
    using stack = new DisposableStack();
    const { screen, update, data, child, parent, row, rowKeys, offCenter, goTo, environmentId } =
      await setupNavigationReveal(stack);
    await using _screen = screen;
    expect(row(child.id)).toBeNull();
    const before = rowKeys();
    await goTo(child.id);
    await vi.waitFor(() => {
      expect(row(child.id)).not.toBeNull();
      expect(offCenter(child.id)).toBeLessThan(2);
    });
    expect(
      screen.container
        .querySelector(`[data-sidebar-row="${environmentId}:${child.id}"]`)
        ?.getAttribute("aria-current"),
    ).toBe("page");
    // Nothing reorders: the rows listed before keep their order around the opened ones.
    const opened = new Set([`${environmentId}:${parent.id}`, `${environmentId}:${child.id}`]);
    expect(rowKeys().filter((key) => !opened.has(key!))).toEqual(
      before.filter((key) => !opened.has(key!)),
    );
    // Other sections stay open, and nothing is saved: no collapse, section or child change.
    await expect
      .element(screen.getByRole("button", { name: "Collapse Above section" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Collapse Below section" }))
      .toBeVisible();
    expect(update).not.toHaveBeenCalled();
    expect(data.project.sections?.map((section) => section.collapsed)).toEqual([
      false,
      true,
      false,
    ]);
  });

  it("never scrolls the sidebar for a background update, only when the user goes to a chat", async () => {
    using stack = new DisposableStack();
    const {
      screen,
      useTestShells,
      viewport,
      offCenter,
      goTo,
      environmentId,
      projectId,
      routeReveal,
    } = await setupNavigationReveal(stack);
    await using _screen = screen;
    const target = ThreadId.make("above-18");
    await goTo(target);
    await vi.waitFor(() => expect(offCenter(target)).toBeLessThan(2));
    // The user scrolls away; new messages, agent work and a new chat arrive.
    using scroll = vi.spyOn(Element.prototype, "scrollIntoView");
    await act(() => {
      viewport().scrollTop = 0;
    });
    await act(() =>
      useTestShells.setState(({ shells }) => ({
        shells: [
          ...shells.map((thread) =>
            thread.id === target ? { ...thread, updatedAt: "2026-12-17T21:00:00.000Z" } : thread,
          ),
          makeThreadFixture({
            environmentId,
            projectId,
            id: ThreadId.make("agent-new"),
            title: "Agent started this",
            sectionId: "below",
          }),
        ],
      })),
    );
    await expect.element(screen.getByText("Agent started this", { exact: true })).toBeVisible();
    // Only the user's navigation owes a centering, and nothing is owed, so nothing can scroll.
    expect(routeReveal.pendingKey).toBeNull();
    expect(scroll).not.toHaveBeenCalled();
    expect(viewport().scrollTop).toBe(0);
    // Going to a chat again centers it.
    const other = ThreadId.make("above-23");
    await goTo(other);
    await vi.waitFor(() => expect(offCenter(other)).toBeLessThan(2));
  });

  it("shows a plain return reason on a settled chat row when new work brings it back", async () => {
    using stack = new DisposableStack();
    const { sectionRouter, data, environmentId, projectId } = await setupSectionSearch(stack);
    data.project = {
      ...data.project,
      sections: [{ id: "nws", name: "NWS Northwind Supply", collapsed: false }],
    };
    const onboardingId = ThreadId.make("onboarding-chat");
    const useTestShells = create(() => ({
      shells: [
        makeThreadFixture({
          environmentId,
          projectId,
          id: onboardingId,
          title: "12/16 Pat Morgan onboarding",
          sectionId: "nws",
          settledOverride: "active",
          unsettledAt: "2026-12-17T04:55:00.000Z",
          unsettledReason: "new email from Acme Vendor",
        }),
      ],
    }));
    vi.mocked(useQuietThreadShells).mockImplementation(() => useTestShells((s) => s.shells));
    vi.mocked(useVisibleThreadShells).mockImplementation(() => useTestShells((s) => s.shells));

    const router = sectionRouter("/");
    await using screen = await render(<RouterProvider router={router} />, { router: false });

    const note = screen.container.querySelector("[data-return-note]");
    expect(note).not.toBeNull();
    expect(note?.textContent).toBe("Back: new email from Acme Vendor");

    // Re-settling clears the active return note from the settled row.
    await act(() => {
      useTestShells.setState({
        shells: [
          {
            ...useTestShells.getState().shells[0]!,
            settledOverride: "settled" as const,
            unsettledReason: null,
          },
        ],
      });
    });
    expect(screen.container.querySelector("[data-return-note]")).toBeNull();
  });
});
