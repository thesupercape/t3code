import { EnvironmentId, ProjectId, ThreadId, type SectionNeedsView } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { fakeTimers, render } from "../../../test/render";
import { useQuietThreadShells } from "../../state/entities";
import { useAtomCommand } from "../../state/use-atom-command";
import { makeThreadFixture } from "../../test-fixtures";
import { SectionNeedsPanel } from "./SectionNeedsPanel";
import { resetSectionNeedsForTests } from "./sectionNeedsStore";
import "../../index.css";

vi.mock("../../state/entities", { spy: true });
vi.mock("../../state/use-atom-command", { spy: true });

const environmentId = EnvironmentId.make("environment-test");
const projectId = ProjectId.make("project-test");
const names: Record<string, string> = { ita: "HT ITA IT Ally", bsl: "RSQ BSL Blue Siteworks" };
const lists: Record<string, SectionNeedsView["items"]> = {
  ita: [
    {
      threadId: ThreadId.make("payroll"),
      chatTitle: "12/10 Payroll review",
      kind: "question",
      text: "Should the $40 bank fee go to bank charges?",
      due: null,
    },
    {
      threadId: ThreadId.make("rec"),
      chatTitle: "November reconciliation",
      kind: "due",
      text: "Sales tax return needs filing.",
      due: "Dec 15",
    },
    {
      threadId: ThreadId.make("rec"),
      chatTitle: "November reconciliation",
      kind: "next",
      text: "Matching the last 6 deposits to invoices.",
      due: null,
    },
  ],
  bsl: [
    {
      threadId: ThreadId.make("w9"),
      chatTitle: "Vendor W-9s",
      kind: "blocked",
      text: "Waiting on a W-9 from the new landscaping vendor.",
      due: null,
    },
  ],
};

function setup(options: { fail?: () => boolean; neverChecked?: boolean } = {}) {
  resetSectionNeedsForTests();
  vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-12-11T09:00:00.000Z"));
  const calls: Array<{ sectionId: string; refresh: string }> = [];
  const run = vi.fn(async (value: { input: { sectionId: string; refresh: string } }) => {
    calls.push({ sectionId: value.input.sectionId, refresh: value.input.refresh });
    const { sectionId } = value.input;
    return AsyncResult.success({
      projectId,
      sectionId,
      sectionName: names[sectionId]!,
      items: lists[sectionId] ?? [],
      updatedAt: options.neverChecked ? null : "2026-12-11T08:41:00.000Z",
      error: options.fail?.() ? "Claude is unavailable." : null,
    } satisfies SectionNeedsView);
  });
  vi.mocked(useAtomCommand).mockReturnValue(run as never);
  vi.mocked(useQuietThreadShells).mockReturnValue([]);
  return calls;
}

const panel = (sectionId: string, chat: string) => (
  // The chat only names the card's owner; the panel itself takes the section.
  <div data-chat={chat} className="w-80 rounded-xl border border-border bg-popover">
    <SectionNeedsPanel
      environmentId={environmentId}
      projectId={projectId}
      sectionId={sectionId}
      sectionName={names[sectionId] ?? sectionId}
    />
  </div>
);

it("shows one list per section and keeps it when she moves between that section's chats", async () => {
  const calls = setup();
  document.documentElement.classList.add("dark");
  await page.viewport(400, 420);
  await using screen = await render(panel("ita", "payroll"));
  await expect.element(screen.getByText("What’s needed for HT ITA IT Ally")).toBeVisible();
  await expect
    .element(screen.getByText("Should the $40 bank fee go to bank charges?"))
    .toBeVisible();
  await expect.element(screen.getByText("Due Dec 15")).toBeVisible();
  await expect.element(screen.getByText("Updated 2:41 AM CT")).toBeVisible();
  const list = screen.container.querySelector("[data-section-needs]")!;
  const first = list.innerHTML;

  // Another chat in the same section: same list, and no new request.
  await screen.rerender(panel("ita", "rec"));
  expect(screen.container.querySelector("[data-section-needs]")!.innerHTML).toBe(first);
  expect(calls).toEqual([{ sectionId: "ita", refresh: "auto" }]);

  // A chat in another client's section: that client's list.
  await screen.rerender(panel("bsl", "w9"));
  await expect.element(screen.getByText("What’s needed for RSQ BSL Blue Siteworks")).toBeVisible();
  await expect.element(screen.getByText("Stuck")).toBeVisible();
  expect(calls.at(-1)).toEqual({ sectionId: "bsl", refresh: "auto" });

  await userEvent.click(screen.getByText("Waiting on a W-9 from the new landscaping vendor."));
  await vi.waitFor(() =>
    expect(screen.router!.state.location.pathname).toBe("/environment-test/w9"),
  );
});

it("refreshes on request, after a finished turn, and keeps the last list when a refresh fails", async () => {
  let failing = false;
  const calls = setup({ fail: () => failing });
  const shells = (completedAt: string) => [
    {
      ...makeThreadFixture({
        environmentId,
        projectId,
        id: ThreadId.make("rec"),
        sectionId: "ita",
      }),
      latestRun: { completedAt },
    },
  ];
  vi.mocked(useQuietThreadShells).mockReturnValue(shells("2026-12-11T08:00:00.000Z") as never);
  await using screen = await render(panel("ita", "rec"));
  await expect.element(screen.getByText("Due Dec 15")).toBeVisible();
  expect(calls).toEqual([{ sectionId: "ita", refresh: "auto" }]);

  vi.mocked(useQuietThreadShells).mockReturnValue(shells("2026-12-11T08:50:00.000Z") as never);
  // The finished turn settles for two seconds before the list is asked to refresh.
  {
    using _timers = fakeTimers();
    await screen.rerender(panel("ita", "rec"));
    expect(calls).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2_000);
  }
  await vi.waitFor(() => expect(calls.at(-1)).toEqual({ sectionId: "ita", refresh: "turn" }));

  failing = true;
  await userEvent.click(screen.getByRole("button", { name: "Refresh the list" }));
  await vi.waitFor(() => expect(calls.at(-1)).toEqual({ sectionId: "ita", refresh: "manual" }));
  await vi.waitFor(() => expect(screen.container.textContent).toContain("refresh just now"));
  await expect.element(screen.getByText("Due Dec 15")).toBeVisible();
});

it("says nothing is open only after a check that worked", async () => {
  setup();
  names.empty = "HT CRM Cormorant Dental";
  await using screen = await render(panel("empty", "any"));
  await expect.element(screen.getByText("Nothing open for HT CRM Cormorant Dental.")).toBeVisible();

  setup({ fail: () => true, neverChecked: true });
  await screen.rerender(panel("empty", "again"));
  await userEvent.click(screen.getByRole("button", { name: "Refresh the list" }));
  await expect.element(screen.getByText(/Couldn't check this client yet/)).toBeVisible();
  expect(screen.container.textContent).not.toContain("Nothing open");
});
