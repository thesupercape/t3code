import {
  ORLA_THREAD_ID,
  EnvironmentId,
  ProjectId,
  ThreadId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "../../index.css";

import { render } from "../../../test/render";
import { CONNECT_REVIEW_OPEN_ITEMS_URL } from "../../connectLinks";
import { OrlaClientRail } from "./OrlaClientRail";
import type { OrlaRailProjectInput, OrlaRailThreadInput } from "./orlaClientRail.logic";

const ENV = EnvironmentId.make("elora");
const PROJ = ProjectId.make("codex-workroom");

const PROJECTS: OrlaRailProjectInput[] = [
  {
    environmentId: ENV,
    id: PROJ,
    title: "Codex Workroom",
    sections: [
      { id: "sec-ita", name: "HT ITA IT Ally", collapsed: false },
      { id: "sec-falr", name: "HT FALR Faler Roofing", collapsed: false },
      { id: "sec-ahs", name: "HTA AHS", collapsed: false },
    ],
  },
];

const THREADS: OrlaRailThreadInput[] = [
  {
    environmentId: ENV,
    id: ThreadId.make("mcp:launch:ita"),
    projectId: PROJ,
    sectionId: "sec-ita",
    title: "IT Ally November bank feed review",
    source: { createdBy: "agent" },
    lineage: { parentThreadId: ORLA_THREAD_ID, relationshipToParent: "child" },
    createdAt: "2026-12-13T14:00:00.000Z",
    updatedAt: "2026-12-13T15:50:00.000Z",
    archivedAt: null,
    settledOverride: null,
    latestUserMessageAt: "2026-12-13T15:40:00.000Z",
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    runtime: { status: "running" },
    latestRun: { status: "running", startedAt: "2026-12-13T15:45:00.000Z" },
  },
  {
    environmentId: ENV,
    id: ThreadId.make("thread-ita-2"),
    projectId: PROJ,
    sectionId: "sec-ita",
    title: "IT Ally October reconciliation",
    createdAt: "2026-12-11T14:00:00.000Z",
    updatedAt: "2026-12-12T22:15:00.000Z",
    archivedAt: null,
    settledOverride: "settled",
    latestUserMessageAt: "2026-12-12T22:00:00.000Z",
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    runtime: { status: "idle" },
    latestRun: { status: "completed", completedAt: "2026-12-12T22:15:00.000Z" },
  },
  {
    environmentId: ENV,
    id: ThreadId.make("thread-falr-1"),
    projectId: PROJ,
    sectionId: "sec-falr",
    title: "Faler Roofing deposit check",
    createdAt: "2026-12-13T13:00:00.000Z",
    updatedAt: "2026-12-13T15:00:00.000Z",
    archivedAt: null,
    settledOverride: null,
    latestUserMessageAt: "2026-12-13T14:55:00.000Z",
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    runtime: { status: "idle" },
    latestRun: { status: "completed", completedAt: "2026-12-13T15:00:00.000Z" },
  },
];

it("renders the desktop right-hand rail, filters, expands a client drawer, jumps to chats, and seeds Orla's composer", async () => {
  await page.viewport(1280, 820);
  const askedPrompts: string[] = [];
  const openedThreads: ScopedThreadRef[] = [];

  const view = () => (
    <div className="relative flex h-[760px] w-[1200px]">
      <div className="flex-1 bg-background" />
      <OrlaClientRail
        environmentId={ENV}
        projectsOverride={PROJECTS}
        threadsOverride={THREADS}
        nowMs={Date.parse("2026-12-13T16:00:00.000Z")}
        onAskOrla={(prompt) => askedPrompts.push(prompt)}
        onOpenThread={(ref) => openedThreads.push(ref)}
      />
    </div>
  );
  await using screen = await render(view());

  const rail = screen.container.querySelector('[data-orla-client-rail="docked"]');
  expect(rail).not.toBeNull();
  using navigate = vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined);
  await screen.getByRole("button", { name: "Open Full Triage" }).click();
  expect(navigate).toHaveBeenCalledWith({ to: "/" });

  // Direct Review Open Items link is present at the top of the rail.
  const railReviewLink = screen.container.querySelector<HTMLAnchorElement>(
    '[data-connect-review-open-items="rail"]',
  );
  expect(railReviewLink?.getAttribute("href")).toBe(CONNECT_REVIEW_OPEN_ITEMS_URL);

  // Triage order: HT ITA (running) before HT FALR (open) before HTA AHS (quiet).
  const rowIds = Array.from(screen.container.querySelectorAll("[data-orla-client-row]")).map((el) =>
    el.getAttribute("data-orla-client-row"),
  );
  expect(rowIds).toEqual(["sec-ita", "sec-falr", "sec-ahs"]);

  // Quick filter narrows the list cleanly.
  const filterInput = screen.getByRole("textbox", { name: "Filter clients or topics" });
  await filterInput.fill("ally");
  expect(
    Array.from(screen.container.querySelectorAll("[data-orla-client-row]")).map((el) =>
      el.getAttribute("data-orla-client-row"),
    ),
  ).toEqual(["sec-ita"]);

  // Click HT ITA to expand the pop-out drawer beside Orla's chat.
  await userEvent.click(screen.getByText("HT ITA"));
  const drawer = screen.container.querySelector('[data-orla-client-drawer="sec-ita"]');
  expect(drawer).not.toBeNull();

  await expect.element(screen.getByText("IT Ally November bank feed review")).toBeInTheDocument();
  await expect.element(screen.getByText("IT Ally October reconciliation")).toBeInTheDocument();
  await expect.element(screen.getByText("Running")).toBeInTheDocument();
  await expect.element(screen.getByText("Settled")).toBeInTheDocument();

  // Direct Connect review link inside the drawer points to the exact URL.
  const drawerReviewLink = screen.container.querySelector<HTMLAnchorElement>(
    '[data-connect-review-open-items="drawer"]',
  );
  expect(drawerReviewLink?.getAttribute("href")).toBe(CONNECT_REVIEW_OPEN_ITEMS_URL);

  // Clicking "Ask Orla about HT ITA" drops the starter prompt into Orla's composer.
  await userEvent.click(screen.getByRole("button", { name: "Ask Orla about HT ITA" }));
  expect(askedPrompts).toEqual(["What's the latest on HT ITA (IT Ally)?"]);

  // Clicking a chat row jumps directly to that thread.
  await userEvent.click(screen.getByText("IT Ally November bank feed review"));
  expect(openedThreads).toEqual([
    { environmentId: ENV, threadId: ThreadId.make("mcp:launch:ita") },
  ]);
  await screen.rerender(<div>Chat</div>);
  await screen.rerender(view());
  await expect.element(filterInput).toHaveValue("ally");
  await expect.element(screen.getByText("IT Ally November bank feed review")).toBeVisible();
});

it("collapses behind a clean purple toggle pill at phone width (Pixel 11 Pro) and opens on tap", async () => {
  await page.viewport(390, 844);
  const askedPrompts: string[] = [];

  const view = () => (
    <div className="relative flex h-[780px] w-[390px] overflow-hidden">
      <div className="flex-1 bg-background" />
      <OrlaClientRail
        environmentId={ENV}
        projectsOverride={PROJECTS}
        threadsOverride={THREADS}
        nowMs={Date.parse("2026-12-13T16:00:00.000Z")}
        onAskOrla={(prompt) => askedPrompts.push(prompt)}
        onOpenThread={() => {}}
      />
    </div>
  );
  await using screen = await render(view());

  // Docked rail is hidden on narrow/mobile screens; clean toggle pill is visible.
  expect(screen.container.querySelector('[data-orla-client-rail="docked"]')).toBeNull();
  const toggle = screen.getByRole("button", { name: "Open Orla clients rail" });
  await expect.element(toggle).toBeInTheDocument();
  expect(screen.container.scrollWidth).toBeLessThanOrEqual(390);

  // Tap pill -> overlay opens -> tap HT FALR -> Ask Orla auto-closes overlay cleanly.
  await userEvent.click(toggle);
  expect(screen.container.querySelector('[data-orla-client-rail="overlay"]')).not.toBeNull();

  await userEvent.click(screen.getByText("HT FALR"));
  await userEvent.click(screen.getByText("Faler Roofing deposit check"));
  await screen.rerender(<div>Chat</div>);
  await screen.rerender(view());
  await expect.element(screen.getByText("Faler Roofing deposit check")).toBeVisible();

  await userEvent.click(screen.getByRole("button", { name: "Ask Orla about HT FALR" }));
  expect(askedPrompts).toEqual(["What's the latest on HT FALR (Faler Roofing)?"]);
  expect(screen.container.querySelector('[data-orla-client-rail="overlay"]')).toBeNull();
});
