import { DndContext, PointerSensor, useSensor, useSensors } from "@dnd-kit/core";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import {
  EnvironmentId,
  ProjectId,
  RunId,
  ThreadId,
  type ScopedProjectRef,
} from "@t3tools/contracts";
import { useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { makeThreadFixture } from "../../test-fixtures";
import { SidebarProjectSections, type SidebarProjectSectionsProps } from "./SidebarProjectSections";
import type { ProjectSection } from "./projectSections.logic";

function Harness({
  record,
  open = () => {},
  initialSections = [],
  schedules,
  makeSchedule,
  canMakeSchedule = true,
  canUpdate = true,
  linkedSection,
  threads = [makeThreadFixture({ title: "Client work", sectionId: "deleted-section" })],
}: {
  readonly record: (
    sections: readonly ProjectSection[],
    unsortedSectionCollapsed?: boolean,
  ) => void;
  readonly open?: (project: ScopedProjectRef, section: ProjectSection) => void;
  readonly initialSections?: readonly ProjectSection[];
  readonly schedules?: (project: ScopedProjectRef) => void;
  readonly makeSchedule?: (project: ScopedProjectRef) => void;
  readonly canMakeSchedule?: boolean;
  readonly canUpdate?: boolean;
  readonly linkedSection?: SidebarProjectSectionsProps["linkedSection"];
  readonly threads?: SidebarProjectSectionsProps["threads"];
}) {
  const [project, setProject] = useState<EnvironmentProject>({
    id: ProjectId.make("project-test"),
    environmentId: EnvironmentId.make("environment-test"),
    title: "Workroom",
    workspaceRoot: "/workroom",
    repositoryIdentity: null,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    sections: initialSections,
    unsortedSectionCollapsed: false,
  });
  const update = async (
    _project: ScopedProjectRef,
    sections: readonly ProjectSection[],
    unsortedSectionCollapsed = project.unsortedSectionCollapsed,
  ) => {
    record(sections, unsortedSectionCollapsed);
    setProject({ ...project, sections, unsortedSectionCollapsed });
    return true;
  };
  return (
    <DndContext
      sensors={useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }))}
    >
      <ul>
        <SidebarProjectSections
          linkedSection={linkedSection}
          projects={[project]}
          threads={threads}
          canUpdate={() => canUpdate}
          onUpdate={update}
          onOpenSection={open}
          onScheduledTasks={schedules}
          onMakeSchedule={makeSchedule}
          canMakeSchedule={() => canMakeSchedule}
          canNest={() => true}
          renderThread={(thread) => <li key={thread.id}>{thread.title}</li>}
        />
      </ul>
    </DndContext>
  );
}

describe("project section management", () => {
  it("emphasizes collapsed section names with unread chats, including chats in child sections", async () => {
    const visitedAt = "2026-11-23T10:00:00Z";
    const completedAt = "2026-11-23T10:05:00Z";
    const completedThread = (sectionId: string, lastVisitedAt: string) =>
      makeThreadFixture({
        id: ThreadId.make(sectionId),
        title: `Chat in ${sectionId}`,
        sectionId,
        lastVisitedAt,
        runtime: null,
        latestRun: {
          runId: RunId.make(`run-${sectionId}`),
          status: "completed",
          assistantMessageId: null,
          requestedAt: visitedAt,
          startedAt: visitedAt,
          completedAt,
        },
      });
    await using screen = await render(
      <Harness
        record={vi.fn()}
        initialSections={[
          { id: "parent", name: "Parent", collapsed: true },
          { id: "child", name: "Child", parentSectionId: "parent", collapsed: true },
          { id: "read", name: "Read", collapsed: true },
        ]}
        threads={[completedThread("child", visitedAt), completedThread("read", completedAt)]}
      />,
    );
    const label = (name: string) =>
      screen.getByRole("button", { name: `${name} section`, exact: true }).getByText(name, {
        exact: true,
      });
    const expectEmphasized = async (name: string) => {
      await expect.element(label(name)).toHaveAttribute("data-section-unread", "true");
      await expect.element(label(name)).toHaveClass("font-semibold", "text-sidebar-foreground");
    };
    const expectMuted = async (name: string) => {
      await expect.element(label(name)).not.toHaveAttribute("data-section-unread");
      await expect.element(label(name)).not.toHaveClass("font-semibold");
      await expect.element(label(name)).not.toHaveClass("text-sidebar-foreground");
      expect(label(name).element().parentElement).toHaveClass(
        "font-medium",
        "text-sidebar-muted-foreground",
      );
    };
    await expect
      .element(screen.getByRole("button", { name: /^(Expand|Collapse) Unsorted section$/ }))
      .not.toBeInTheDocument();
    await expectEmphasized("Parent");
    await expectMuted("Read");
    await userEvent.click(screen.getByRole("button", { name: "Expand Parent section" }));
    await expectMuted("Parent");
    await expectEmphasized("Child");
  });

  it("expands a linked nested section and its parent without a project save", async () => {
    const record = vi.fn();
    await using screen = await render(
      <div style={{ height: 180, overflowY: "auto" }}>
        <Harness
          record={record}
          initialSections={[
            ...Array.from({ length: 20 }, (_, index) => ({
              id: `before-${index}`,
              name: `A ${index}`,
              collapsed: true,
            })),
            { id: "parent", name: "Parent", collapsed: true },
            { id: "child", name: "Child", parentSectionId: "parent", collapsed: true },
          ]}
          linkedSection={{
            environmentId: EnvironmentId.make("environment-test"),
            projectId: ProjectId.make("project-test"),
            sectionId: "child",
            parentSectionId: "parent",
          }}
        />
      </div>,
    );
    await expect
      .element(screen.getByRole("button", { name: "Collapse Parent section" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Collapse Child section" }))
      .toBeVisible();
    expect(record).not.toHaveBeenCalled();
    const scrollport = screen.container.firstElementChild!;
    expect(scrollport.scrollTop).toBeGreaterThan(0);
    const bounds = screen
      .getByRole("button", { name: "Child section", exact: true })
      .element()
      .getBoundingClientRect();
    const viewport = scrollport.getBoundingClientRect();
    expect(bounds.top).toBeGreaterThanOrEqual(viewport.top);
    expect(bounds.bottom).toBeLessThanOrEqual(viewport.bottom);
    await userEvent.click(screen.getByRole("button", { name: "Collapse Child section" }));
    await vi.waitFor(() => expect(record).toHaveBeenCalled());
  });
  it("keeps viewing schedules available when making schedules is not permitted", async () => {
    await using screen = await render(
      <Harness
        record={vi.fn()}
        schedules={vi.fn()}
        makeSchedule={vi.fn()}
        canMakeSchedule={false}
        canUpdate={false}
        initialSections={[{ id: "client", name: "Client", collapsed: false }]}
      />,
    );
    for (const menu of ["Manage Workroom project", "Manage Client section"]) {
      if (menu === "Manage Client section") {
        await userEvent.hover(screen.getByRole("button", { name: "Client section", exact: true }));
      }
      await userEvent.click(screen.getByRole("button", { name: menu }));
      await expect
        .element(page.getByRole("menuitem", { name: "Scheduled tasks", exact: true }))
        .toBeEnabled();
      await expect
        .element(page.getByRole("menuitem", { name: "Make schedule", exact: true }))
        .toBeDisabled();
      if (menu === "Manage Client section") {
        await expect
          .element(page.getByRole("menuitem", { name: "Rename section", exact: true }))
          .toBeDisabled();
      }
      await userEvent.keyboard("{Escape}");
    }
  });

  it("creates from an empty layout, renames, reorders, collapses and deletes without losing chats", async () => {
    const record = vi.fn();
    await using screen = await render(<Harness record={record} />);
    const create = async (name: string) => {
      await userEvent.click(screen.getByRole("button", { name: "Create section in Workroom" }));
      await userEvent.type(page.getByRole("textbox", { name: "Section name" }), name);
      await userEvent.keyboard("{Enter}");
      await expect
        .element(screen.getByRole("button", { name: `${name} section`, exact: true }))
        .toBeVisible();
    };
    await create("Client A");
    await create("Client B");
    await userEvent.hover(screen.getByRole("button", { name: "Client B section", exact: true }));
    await userEvent.click(screen.getByRole("button", { name: "Manage Client B section" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Move section up" }));
    expect(record.mock.lastCall?.[0].map((section: ProjectSection) => section.name)).toEqual([
      "Client B",
      "Client A",
    ]);
    await userEvent.hover(screen.getByRole("button", { name: "Client B section", exact: true }));
    await userEvent.click(screen.getByRole("button", { name: "Manage Client B section" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Rename section" }));
    await userEvent.fill(page.getByRole("textbox", { name: "Section name" }), "Client C");
    await userEvent.keyboard("{Enter}");
    await expect
      .element(screen.getByRole("button", { name: "Client C section", exact: true }))
      .toBeVisible();
    await userEvent.click(
      screen.getByRole("button", { name: "Collapse Client A section", exact: true }),
    );
    expect(
      record.mock.lastCall?.[0].find((section: ProjectSection) => section.name === "Client A")
        ?.collapsed,
    ).toBe(true);
    const unsortedToggle = screen.getByRole("button", { name: "Collapse Unsorted section" });
    const titleRow = screen
      .getByRole("button", { name: "Manage Workroom project" })
      .element().parentElement!;
    expect(titleRow).toContainElement(unsortedToggle.element());
    expect(unsortedToggle.element().textContent).toMatch(/Unsorted\s*1/);
    await userEvent.click(unsortedToggle);
    expect(record.mock.lastCall?.[1]).toBe(true);
    await expect.element(screen.getByText("Client work", { exact: true })).not.toBeInTheDocument();
    const expandUnsorted = screen.getByRole("button", { name: "Expand Unsorted section" });
    await expect.element(expandUnsorted).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(expandUnsorted);
    await expect.element(screen.getByText("Client work", { exact: true })).toBeVisible();
    await userEvent.hover(screen.getByRole("button", { name: "Client C section", exact: true }));
    await userEvent.click(screen.getByRole("button", { name: "Manage Client C section" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Delete section" }));
    await expect
      .element(
        page.getByText(
          "Chats in Client C will move to Unsorted. Child sections become top-level sections. No chats will be deleted.",
        ),
      )
      .toBeVisible();
    page.getByRole("button", { name: "Delete section", exact: true }).element().focus();
    await userEvent.keyboard("{Enter}");
    await expect
      .element(screen.getByRole("button", { name: "Client C section", exact: true }))
      .not.toBeInTheDocument();
    await expect.element(screen.getByText("Client work", { exact: true })).toBeVisible();
    expect(record.mock.lastCall?.[0].map((section: ProjectSection) => section.name)).toEqual([
      "Client A",
    ]);
  });

  it("opens section details without collapsing, creates one child level and keeps children inside parent collapse", async () => {
    const record = vi.fn();
    const open = vi.fn();
    await using screen = await render(
      <Harness
        record={record}
        open={open}
        initialSections={[{ id: "client", name: "Client", collapsed: false }]}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Client section", exact: true }));
    expect(open).toHaveBeenCalledWith(
      expect.objectContaining({ projectId: "project-test" }),
      expect.objectContaining({ id: "client" }),
    );
    expect(record).not.toHaveBeenCalled();
    await userEvent.hover(screen.getByRole("button", { name: "Client section", exact: true }));
    await userEvent.click(screen.getByRole("button", { name: "Manage Client section" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Create child section" }));
    await userEvent.type(page.getByRole("textbox", { name: "Section name" }), "Payables");
    await userEvent.keyboard("{Enter}");
    await expect
      .element(screen.getByRole("button", { name: "Payables section", exact: true }))
      .toBeVisible();
    expect(record.mock.lastCall?.[0]).toContainEqual(
      expect.objectContaining({ name: "Payables", parentSectionId: "client" }),
    );
    await userEvent.hover(screen.getByRole("button", { name: "Payables section", exact: true }));
    await userEvent.click(screen.getByRole("button", { name: "Manage Payables section" }));
    await expect
      .element(page.getByRole("menuitem", { name: "Create child section" }))
      .not.toBeInTheDocument();
    await userEvent.keyboard("{Escape}");
    await userEvent.click(screen.getByRole("button", { name: "Collapse Client section" }));
    await expect
      .element(screen.getByRole("button", { name: "Payables section", exact: true }))
      .not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Expand Client section" }));
    await expect
      .element(screen.getByRole("button", { name: "Payables section", exact: true }))
      .toBeVisible();
  });
  it("shows See in Connect only on client sections", async () => {
    await using screen = await render(
      <Harness
        record={vi.fn()}
        initialSections={[
          { id: "client", name: "HT FICT Fictional Roofing", collapsed: false },
          {
            id: "named",
            name: "RSQ Sample Owner",
            collapsed: false,
            scope: { clientName: "Sample Owner LLC" },
          },
          { id: "systems", name: "Otis systems", collapsed: false },
        ]}
      />,
    );
    await userEvent.hover(
      screen.getByRole("button", { name: "HT FICT Fictional Roofing section", exact: true }),
    );
    await expect
      .element(screen.getByRole("button", { name: "See HT FICT Fictional Roofing in Connect" }))
      .toBeVisible();
    await userEvent.hover(
      screen.getByRole("button", { name: "RSQ Sample Owner section", exact: true }),
    );
    await expect
      .element(screen.getByRole("button", { name: "See RSQ Sample Owner in Connect" }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Otis systems section", exact: true }))
      .toBeVisible();
    expect(screen.container.querySelectorAll("[data-connect-see]")).toHaveLength(2);
  });

  it("asks calmly before settling finished chats, hides while working, and supports one-click undo", async () => {
    window.localStorage.removeItem("t3code:sidebar:tidy-up-dismissed-at");
    const completedAt = "2026-01-10T15:00:00.000Z";
    const visitedAt = "2026-01-10T16:00:00.000Z";
    const makeFinished = (id: string, title: string, sectionId: string) =>
      makeThreadFixture({
        id: ThreadId.make(id),
        title,
        sectionId,
        runtime: null,
        lastVisitedAt: visitedAt,
        latestRun: {
          runId: RunId.make(`run-${id}`),
          status: "completed",
          assistantMessageId: null,
          requestedAt: completedAt,
          startedAt: completedAt,
          completedAt,
        },
      });
    const first = makeFinished("done-1", "12/14 Old bank check", "nws");
    const second = makeFinished("done-2", "12/14 Payroll follow-up", "prospects");

    function TidyHarness() {
      const [threads, setThreads] = useState([first, second]);
      const [working, setWorking] = useState(false);
      const project: EnvironmentProject = {
        id: ProjectId.make("project-test"),
        environmentId: EnvironmentId.make("environment-test"),
        title: "Workroom",
        workspaceRoot: "/workroom",
        repositoryIdentity: null,
        defaultModelSelection: null,
        scripts: [],
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        sections: [
          { id: "nws", name: "NWS Northwind Supply", collapsed: false },
          { id: "prospects", name: "Acme Prospects", collapsed: false },
        ],
        unsortedSectionCollapsed: false,
      };
      return (
        <div>
          <button type="button" onClick={() => setWorking((v) => !v)}>
            Toggle working
          </button>
          <DndContext
            sensors={useSensors(
              useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
            )}
          >
            <ul>
              <SidebarProjectSections
                projects={[project]}
                threads={threads}
                hasActiveWork={working}
                canUpdate={() => true}
                onUpdate={async () => true}
                onOpenSection={() => {}}
                onSettleTidyUp={async (chosen) => {
                  const ids = new Set(chosen.map((t) => t.id));
                  setThreads((cur) =>
                    cur.map((t) =>
                      ids.has(t.id) ? { ...t, settledOverride: "settled" as const } : t,
                    ),
                  );
                  return chosen;
                }}
                onUndoTidyUp={async (chosen) => {
                  const ids = new Set(chosen.map((t) => t.id));
                  setThreads((cur) =>
                    cur.map((t) => (ids.has(t.id) ? { ...t, settledOverride: null } : t)),
                  );
                  return [];
                }}
                renderThread={(thread) => <li key={thread.id}>{thread.title}</li>}
              />
            </ul>
          </DndContext>
        </div>
      );
    }

    await using screen = await render(<TidyHarness />);
    await expect.element(screen.getByText("These 2 chats look finished:")).toBeVisible();
    // Hides mid-work without settling anything.
    await userEvent.click(screen.getByRole("button", { name: "Toggle working" }));
    await expect.element(screen.getByText("These 2 chats look finished:")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Toggle working" }));
    await expect.element(screen.getByText("These 2 chats look finished:")).toBeVisible();
    // Can inspect the exact chats before confirming.
    await userEvent.click(screen.getByRole("button", { name: "See which ones" }));
    expect(screen.container.querySelector("[data-tidy-up-prompt]")?.textContent).toContain(
      "12/14 Old bank check",
    );
    // Settles only when confirmed, and Undo restores both chats cleanly.
    await userEvent.click(screen.getByRole("button", { name: "Settle them" }));
    await expect.element(screen.getByText("Settled 2 chats.")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Undo" }));
    await expect.element(screen.getByText("12/14 Old bank check")).toBeVisible();
    await expect.element(screen.getByText("12/14 Payroll follow-up")).toBeVisible();
    // Not now dismisses cleanly without settling anything.
    await userEvent.click(screen.getByRole("button", { name: "Not now" }));
    await expect.element(screen.getByText("These 2 chats look finished:")).not.toBeInTheDocument();
    await expect.element(screen.getByText("12/14 Old bank check")).toBeVisible();
    window.localStorage.removeItem("t3code:sidebar:tidy-up-dismissed-at");
  });
});
