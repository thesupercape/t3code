import { EnvironmentId, ORLA_THREAD_ID, ProjectId, ThreadId } from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { selectActiveRightPanelSurface, useRightPanelStore } from "../../rightPanelStore";
import { CONNECT_REVIEW_OPEN_ITEMS_URL } from "../../connectLinks";
import "../../index.css";

const persisted = vi.hoisted(() => ({ title: "" }));
const openMenu = vi.hoisted(() => vi.fn());
vi.mock(import("../../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: () => true,
  readEnvironmentScope: () => true,
}));
vi.mock(import("../../state/use-orchestration-command"), async (importOriginal) => ({
  ...(await importOriginal()),
  useOrchestrationCommand: (() =>
    async ({ input }: { input: { title: string } }) => {
      persisted.title = input.title;
      return { _tag: "Success" };
    }) as never,
}));
vi.mock(import("~/hooks/useThreadActionMenu"), () => ({
  useThreadActionMenu: () => ({
    openMenu,
    closeMenu: () => {},
    archive: async () => {},
    readMenu: () => null,
  }),
}));

// Off unless a test turns it on, so the other headers here lay out as they did before side quests.
const sideQuests = vi.hoisted(() => ({ offered: false, quests: [] as unknown[] }));
vi.mock(import("../orla/useOrlaSideQuests"), async (importOriginal) => ({
  ...(await importOriginal()),
  useOrlaSideQuestsOffered: () => sideQuests.offered,
  useOrlaSideQuests: (() => sideQuests.quests) as never,
}));

import { render } from "../../../test/render";
import { readOrlaSideQuestView, resetOrlaSideQuestViewsForTests } from "../orla/orlaSideQuestStore";
import { ChatHeader } from "./ChatHeader";

it("opens the chat's nested section as a right-panel tab from its chip at phone width", async () => {
  using stack = new DisposableStack();
  const previous = useRightPanelStore.getState();
  stack.defer(() => useRightPanelStore.setState(previous));
  const environmentId = EnvironmentId.make("section-environment");
  const threadId = ThreadId.make("section-thread");
  await page.viewport(390, 844);
  await using screen = await render(
    <ChatHeader
      activeThreadEnvironmentId={environmentId}
      activeThreadId={threadId}
      activeThreadTitle="Invoice review"
      activeThreadSectionId="payables"
      isServerThread
      activeProject={{
        id: ProjectId.make("section-project"),
        environmentId,
        title: "Client work",
        workspaceRoot: "/workroom",
        repositoryIdentity: null,
        defaultModelSelection: null,
        scripts: [],
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        sections: [
          { id: "client", name: "Client A", collapsed: false },
          {
            id: "payables",
            name: "Payables and invoice review",
            parentSectionId: "client",
            collapsed: false,
          },
        ],
      }}
      parentThreadLink={null}
      onOpenThread={() => {}}
      rightPanelOpen={false}
      onNewThreadInProject={() => {}}
    />,
  );
  await userEvent.click(
    screen.getByRole("button", { name: "Open Payables and invoice review section" }),
  );
  expect(
    selectActiveRightPanelSurface(
      useRightPanelStore.getState().byThreadKey,
      scopeThreadRef(environmentId, threadId),
    ),
  ).toMatchObject({
    kind: "section",
    sectionId: "payables",
    project: { environmentId, projectId: "section-project" },
  });
  expect(screen.container.scrollWidth).toBeLessThanOrEqual(390);
});

function header(title: string) {
  return (
    <>
      <ChatHeader
        activeThreadEnvironmentId={EnvironmentId.make("environment")}
        activeThreadId={ThreadId.make("thread")}
        activeThreadTitle={title}
        isServerThread
        activeProject={null}
        parentThreadLink={null}
        onOpenThread={() => {}}
        rightPanelOpen={false}
        onNewThreadInProject={() => {}}
      />
      <div tabIndex={0}>Outside rename</div>
    </>
  );
}

it.each(["blur", "Enter"] as const)(
  "preserves a concurrent title update when an untouched rename ends with %s",
  async (finish) => {
    persisted.title = "New thread";
    await using screen = await render(header(persisted.title));
    await screen.getByRole("button", { name: "Thread actions for New thread" }).dblClick();
    const input = screen.getByRole("textbox", { name: "Thread title" });
    await expect.element(input).toHaveValue("New thread");

    persisted.title = "Fix login redirect";
    await screen.rerender(header(persisted.title));
    openMenu.mockClear();
    const outside = screen.getByText("Outside rename");
    if (finish === "Enter") await userEvent.keyboard("{Enter}");
    else await outside.click();

    await expect.element(input).not.toBeInTheDocument();
    await expect
      .element(
        finish === "Enter"
          ? screen.getByRole("button", { name: "Thread actions for Fix login redirect" })
          : outside,
      )
      .toHaveFocus();
    expect(openMenu).not.toHaveBeenCalled();
    expect(persisted.title).toBe("Fix login redirect");

    await screen.rerender(header(persisted.title));
    await screen.getByRole("button", { name: "Thread actions for Fix login redirect" }).dblClick();
    await screen.getByRole("textbox", { name: "Thread title" }).fill("My edited title");
    persisted.title = "Another concurrent title";
    await screen.rerender(header(persisted.title));
    await userEvent.keyboard("{Enter}");
    await expect
      .element(screen.getByRole("textbox", { name: "Thread title" }))
      .not.toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Thread actions for Another concurrent title" }))
      .toHaveFocus();
    expect(persisted.title).toBe("My edited title");
  },
);

it("fades Orla's full name with the space left by the breadcrumb and header controls", async () => {
  await page.viewport(1100, 844);
  const environmentId = EnvironmentId.make("environment");
  const container = document.createElement("div");
  container.style.width = "1000px";
  const header = (rightPanelOpen: boolean) => (
    <ChatHeader
      activeThreadEnvironmentId={environmentId}
      activeThreadId={ThreadId.make(ORLA_THREAD_ID)}
      activeThreadTitle="Orla"
      isServerThread
      activeProject={{
        id: ProjectId.make("orla-project"),
        environmentId,
        title: "Codex Workroom",
        workspaceRoot: "/workroom",
        repositoryIdentity: null,
        defaultModelSelection: null,
        scripts: [],
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      }}
      parentThreadLink={null}
      onOpenThread={() => {}}
      rightPanelOpen={rightPanelOpen}
      onNewThreadInProject={() => {}}
    />
  );
  await using screen = await render(header(false), { container });
  const tagline = screen.container.querySelector<HTMLElement>("[data-orla-tagline]")!;
  const fullName = screen.getByText("Operational Rhythm and Life Anchor", { exact: true });
  const title = screen.getByRole("button", { name: "Thread actions for Orla" });
  const project = screen.getByRole("button", { name: "New thread in Codex Workroom" });
  const review = screen.getByRole("link", { name: "Review Open Items in Connect" });
  const pause = screen.getByRole("button", { name: "Pause thread" });

  await expect.element(fullName).toBeInTheDocument();
  await expect.element(fullName).toBeVisible();
  await vi.waitFor(() => expect(getComputedStyle(tagline).opacity).toBe("1"));
  expect(getComputedStyle(tagline).maskImage).toBe("none");
  const fullWidth = tagline.getBoundingClientRect().width;
  const titleWidth = title.element().getBoundingClientRect().width;
  const projectWidth = project.element().getBoundingClientRect().width;

  container.style.width = "730px";
  await vi.waitFor(() => {
    const opacity = Number(getComputedStyle(tagline).opacity);
    expect(opacity).toBeGreaterThan(0);
    expect(opacity).toBeLessThan(1);
    expect(getComputedStyle(tagline).maskImage).toContain("linear-gradient");
    expect(tagline.getBoundingClientRect().width).toBeLessThan(fullWidth);
  });
  expect(title.element().getBoundingClientRect().width).toBe(titleWidth);
  expect(project.element().getBoundingClientRect().width).toBe(projectWidth);
  expect(tagline.getBoundingClientRect().right).toBeLessThan(
    review.element().getBoundingClientRect().left,
  );
  expect(review.element().getBoundingClientRect().right).toBeLessThan(
    pause.element().getBoundingClientRect().left,
  );

  const midWidth = tagline.getBoundingClientRect().width;
  await screen.rerender(header(true));
  await vi.waitFor(() => expect(tagline.getBoundingClientRect().width).toBeGreaterThan(midWidth));
  await screen.rerender(header(false));

  container.style.width = "620px";
  await vi.waitFor(() => {
    expect(getComputedStyle(tagline).opacity).toBe("0");
    expect(tagline.getBoundingClientRect().width).toBe(0);
    expect(tagline).toHaveAttribute("aria-hidden", "true");
  });
  expect(title.element().getBoundingClientRect().width).toBe(titleWidth);
  expect(container.scrollWidth).toBe(container.clientWidth);
  await title.hover();
  await expect
    .element(page.getByText("Orla (Operational Rhythm and Life Anchor)", { exact: true }))
    .toBeVisible();

  container.style.width = "1000px";
  await vi.waitFor(() => {
    expect(getComputedStyle(tagline).opacity).toBe("1");
    expect(tagline.getBoundingClientRect().width).toBe(fullWidth);
    expect(tagline).toHaveAttribute("aria-hidden", "false");
  });
  await title.dblClick();
  await expect.element(screen.getByRole("textbox", { name: "Thread title" })).toBeVisible();
  await expect.element(fullName).not.toBeInTheDocument();
});

it("hides Add task in Connect on Orla's chat and shows Review Open Items link only on Orla", async () => {
  const environmentId = EnvironmentId.make("environment");
  await using screen = await render(
    <ChatHeader
      activeThreadEnvironmentId={environmentId}
      activeThreadId={ThreadId.make(ORLA_THREAD_ID)}
      activeThreadTitle="Orla"
      isServerThread
      activeProject={null}
      parentThreadLink={null}
      onOpenThread={() => {}}
      rightPanelOpen={false}
      onNewThreadInProject={() => {}}
    />,
  );
  await expect
    .element(screen.getByRole("button", { name: /Add task in Connect/i }))
    .not.toBeInTheDocument();
  const reviewLink = screen.getByRole("link", { name: "Review Open Items in Connect" });
  await expect.element(reviewLink).toBeInTheDocument();
  await expect.element(reviewLink).toHaveAttribute("href", CONNECT_REVIEW_OPEN_ITEMS_URL);

  await screen.rerender(
    <ChatHeader
      activeThreadEnvironmentId={environmentId}
      activeThreadId={ThreadId.make("client-thread")}
      activeThreadTitle="IT Ally monthly review"
      isServerThread
      activeProject={null}
      parentThreadLink={null}
      onOpenThread={() => {}}
      rightPanelOpen={false}
      onNewThreadInProject={() => {}}
    />,
  );
  await expect
    .element(screen.getByRole("button", { name: "Add task in Connect" }))
    .toBeInTheDocument();
  await expect
    .element(screen.getByText("Operational Rhythm and Life Anchor", { exact: true }))
    .not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("link", { name: "Review Open Items in Connect" }))
    .not.toBeInTheDocument();
});

function sideQuestHeader(threadId: string, key: string) {
  return (
    <ChatHeader
      key={key}
      activeThreadEnvironmentId={EnvironmentId.make("environment")}
      activeThreadId={ThreadId.make(threadId)}
      activeThreadTitle={threadId === ORLA_THREAD_ID ? "Orla" : "IT Ally monthly review"}
      isServerThread
      activeProject={null}
      parentThreadLink={null}
      onOpenThread={() => {}}
      rightPanelOpen={false}
      onNewThreadInProject={() => {}}
    />
  );
}

function offerSideQuests(quests: ReadonlyArray<unknown> = []): Disposable {
  sideQuests.offered = true;
  sideQuests.quests = [...quests];
  return {
    [Symbol.dispose]: () => {
      sideQuests.offered = false;
      sideQuests.quests = [];
      resetOrlaSideQuestViewsForTests();
    },
  };
}

it("shows Side Quest beside Review Open Items only on Orla, and it opens and closes the drawer", async () => {
  using _sideQuests = offerSideQuests();
  const environmentId = EnvironmentId.make("environment");
  const container = document.createElement("div");
  container.style.width = "1000px";
  await using screen = await render(sideQuestHeader(ORLA_THREAD_ID, "orla"), { container });
  const button = screen.getByRole("button", { name: "Side Quest", exact: true });
  await expect.element(button).toBeVisible();
  await expect.element(button).toHaveAttribute("aria-pressed", "false");
  const review = screen.getByRole("link", { name: "Review Open Items in Connect" });
  const gap =
    button.element().getBoundingClientRect().left - review.element().getBoundingClientRect().right;
  expect(gap).toBeGreaterThanOrEqual(0);
  expect(gap).toBeLessThanOrEqual(8);
  expect(container.querySelector("[data-orla-side-quest-count]")).toBeNull();
  expect(container.querySelector("[data-orla-side-quest-dot]")).toBeNull();

  await button.click();
  expect(readOrlaSideQuestView(environmentId).open).toBe(true);
  await expect.element(button).toHaveAttribute("aria-pressed", "true");
  await button.click();
  expect(readOrlaSideQuestView(environmentId).open).toBe(false);
  await expect.element(button).toHaveAttribute("aria-pressed", "false");

  // The header never grows wider than a narrow Orla window.
  container.style.width = "620px";
  await vi.waitFor(() => expect(container.scrollWidth).toBe(container.clientWidth));
  await expect.element(button).toBeVisible();

  await screen.rerender(sideQuestHeader("client-thread", "client"));
  await expect
    .element(screen.getByRole("button", { name: "Add task in Connect" }))
    .toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: /Side Quest/ })).not.toBeInTheDocument();

  // A server without side chats offers no side quests, on Orla either.
  sideQuests.offered = false;
  await screen.rerender(sideQuestHeader(ORLA_THREAD_ID, "orla-without-side-chats"));
  await expect
    .element(screen.getByRole("link", { name: "Review Open Items in Connect" }))
    .toBeInTheDocument();
  await expect.element(screen.getByRole("button", { name: /Side Quest/ })).not.toBeInTheDocument();
});

it("counts open side quests on the Side Quest button and marks one answering or waiting on her", async () => {
  const quest = (id: string, overrides: Record<string, unknown> = {}) => ({
    environmentId: EnvironmentId.make("environment"),
    id: ThreadId.make(id),
    title: id,
    createdAt: "2026-12-14T09:00:00.000Z",
    archivedAt: null,
    latestUserMessageAt: "2026-12-14T09:05:00.000Z",
    latestRun: { status: "completed" },
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    runtime: { status: "idle" },
    lineage: { parentThreadId: ORLA_THREAD_ID, sideChat: true },
    ...overrides,
  });
  const ready = quest("ready", { latestUserMessageAt: null, latestRun: null });
  using _sideQuests = offerSideQuests([
    quest("answering", { runtime: { status: "running" } }),
    quest("quiet"),
    ready,
  ]);
  await using screen = await render(sideQuestHeader(ORLA_THREAD_ID, "working"));
  const count = () => screen.container.querySelector("[data-orla-side-quest-count]");
  const dot = () => screen.container.querySelector<HTMLElement>("[data-orla-side-quest-dot]");
  // A composer that is only ready is not an open side quest.
  await expect
    .element(screen.getByRole("button", { name: "Side Quest, 2 open", exact: true }))
    .toBeVisible();
  expect(count()?.textContent).toBe("2");
  expect(dot()?.dataset.orlaSideQuestDot).toBe("working");

  sideQuests.quests = [quest("asks", { hasPendingUserInput: true }), ready];
  await screen.rerender(sideQuestHeader(ORLA_THREAD_ID, "needs-you"));
  await expect
    .element(screen.getByRole("button", { name: "Side Quest, 1 open", exact: true }))
    .toBeVisible();
  expect(count()?.textContent).toBe("1");
  expect(dot()?.dataset.orlaSideQuestDot).toBe("needs-you");

  sideQuests.quests = [quest("quiet")];
  await screen.rerender(sideQuestHeader(ORLA_THREAD_ID, "quiet"));
  await expect
    .element(screen.getByRole("button", { name: "Side Quest, 1 open", exact: true }))
    .toBeVisible();
  expect(dot()).toBeNull();

  sideQuests.quests = [ready];
  await screen.rerender(sideQuestHeader(ORLA_THREAD_ID, "ready-only"));
  await expect
    .element(screen.getByRole("button", { name: "Side Quest", exact: true }))
    .toBeVisible();
  expect(count()).toBeNull();
});
