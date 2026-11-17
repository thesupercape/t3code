import { RegistryContext } from "@effect/atom-react";
import { Atom, AtomRegistry } from "effect/reactivity";
import {
  DEFAULT_UNIFIED_SETTINGS,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ProviderDriverKind,
  ScheduledTaskId,
  ThreadId,
  type ScheduledTask,
  type ServerProvider,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { act, render } from "../../../test/render";
import {
  ScheduledTaskCreateDialog,
  ScheduledTasksSettings,
  scheduleLabel,
} from "./ScheduledTasksSettings";
import { serverEnvironment } from "../../state/server";
import {
  scheduledTaskSectionKey,
  NO_TASK_SECTION,
} from "@t3tools/client-runtime/scheduled-task-sections";
import { ConfirmDialogHost } from "../ConfirmDialogHost";

const environmentId = EnvironmentId.make("laptop");
const projectId = ProjectId.make("project");
const task: ScheduledTask = {
  id: ScheduledTaskId.make("nightly"),
  title: "Review issues",
  prompt: "Review open issues",
  enabled: true,
  schedule: { type: "interval", everyMs: 60_000 },
  projectId,
  threadId: ThreadId.make("older-thread"),
  workspaceStrategy: { type: "root" },
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
  runtimeMode: "full-access",
  interactionMode: "default",
  createdBy: "user",
  creationSource: "web",
  createdAt: "2026-09-17T00:00:00.000Z",
  updatedAt: "2026-09-17T00:00:00.000Z",
  nextRunAt: null,
  lastRunAt: null,
  lastRunStatus: "never",
  lastRunError: null,
  runCount: 0,
};

// Stands in for the thread family read the editor makes when the shell lacks the bound thread.
const threadFamilyRead = {
  snapshotSequence: 1,
  threads: [
    {
      id: task.threadId,
      title: "Fix login bug",
      modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.5" },
    },
  ],
};

const state = vi.hoisted(() => ({
  connected: true,
  tasksLoaded: true,
  secondary: false,
  sectioned: false,
  remove: vi.fn(),
}));
const commands = vi.hoisted(() => ({
  upsert: vi.fn(async () => ({ _tag: "Success" as const, value: {} })),
  setEnabled: vi.fn(async () => ({ _tag: "Success" as const, value: {} })),
}));
const secondaryId = EnvironmentId.make("secondary");
const otherProjectId = ProjectId.make("other-project");
const permissions = new Map<string, Atom.Writable<boolean>>();
const providers = Atom.make<ReadonlyArray<ServerProvider>>([
  {
    instanceId: ProviderInstanceId.make("codex"),
    driver: ProviderDriverKind.make("codex"),
    installed: true,
    enabled: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-11-11T00:00:00.000Z",
    models: [
      { slug: "gpt-5.4", name: "GPT-5.4", isCustom: false, capabilities: null, isDefault: true },
      // The thread fixture's model, named as its slug like an unlisted model.
      { slug: "gpt-5.5", name: "gpt-5.5", isCustom: false, capabilities: null },
    ],
    skills: [],
    slashCommands: [],
  },
]);

function setup() {
  state.connected = true;
  state.tasksLoaded = true;
  state.remove.mockReset().mockResolvedValue({ _tag: "Success", value: { id: task.id } });
  state.secondary = false;
  state.sectioned = false;
  commands.upsert.mockClear();
  commands.setEnabled.mockClear();
  permissions.clear();
  permissions.set(environmentId, Atom.make(true));
  permissions.set(secondaryId, Atom.make(true));
  permissions.set("", Atom.make(false));
}

function secondaryEnvironment() {
  return { ...environment(), environmentId: secondaryId, label: "Secondary" };
}

vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: () => true,
}));

function environment() {
  return {
    environmentId,
    label: "Laptop",
    connection: { phase: state.connected ? "connected" : "disconnected" },
    serverConfig: state.connected
      ? {
          environment: {
            platform: "linux",
            capabilities: { oneTimeSchedules: true, scheduledTaskSections: true },
          },
        }
      : null,
  };
}

vi.mock(import("./SettingsScopeContext"), async (original) => {
  const scope = () => {
    const entry = environment();
    return {
      scope: { kind: "all", label: "All", members: [], environmentIds: [environmentId] },
      environments: state.secondary ? [entry, secondaryEnvironment()] : [entry],
      connectedEnvironments: state.connected
        ? state.secondary
          ? [entry, secondaryEnvironment()]
          : [entry]
        : [],
      environment: entry,
      target: null,
      targets: [],
    };
  };
  return {
    ...(await original()),
    useSettingsScope: scope as never,
  };
});
vi.mock(import("../../state/server"), async (original) => {
  const actual = await original();

  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      deleteScheduledTask: {
        ...actual.serverEnvironment.deleteScheduledTask,
        run: state.remove,
      },
      upsertScheduledTask: {
        ...actual.serverEnvironment.upsertScheduledTask,
        permissionAtom: (id: string | null) => permissions.get(id ?? "")!,
      },
      providersValueAtom: () => providers,
    },
  };
});
vi.mock(import("../../state/threads"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    threadFamilies: { ...actual.threadFamilies, familyAtom: (() => threadFamilyRead) as never },
  };
});
// Mirrors the real query: a null request (disconnected environment) has no data.
vi.mock(import("../../state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: ((request: unknown) => ({
    data:
      request === null || request === threadFamilyRead
        ? request
        : {
            tasks: state.tasksLoaded
              ? [
                  task,
                  ...(state.sectioned
                    ? [
                        {
                          ...task,
                          id: ScheduledTaskId.make("sectioned"),
                          title: "Client task",
                          sectionId: "client",
                        },
                      ]
                    : []),
                ]
              : [],
          },
    error: null,
    isPending: false,
    refresh: vi.fn(),
  })) as never,
}));
vi.mock(import("../../state/use-atom-command"), () => ({
  useAtomCommand: ((command: unknown) =>
    command === serverEnvironment.upsertScheduledTask
      ? commands.upsert
      : command === serverEnvironment.deleteScheduledTask
        ? (input: unknown) => state.remove({}, input)
        : commands.setEnabled) as never,
}));
vi.mock(import("../../state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: (() => true) as never,
}));
vi.mock(import("./useSettingsProjectGroups"), () => ({
  useSettingsProjectGroups: () => [],
}));
vi.mock(import("../../state/environments"), async (original) => ({
  ...(await original()),
  useEnvironment: ((id: EnvironmentId) =>
    id === secondaryId ? secondaryEnvironment() : environment()) as never,
}));
vi.mock(import("../../state/entities"), async (original) => ({
  ...(await original()),
  useProjects: (() => [
    {
      id: projectId,
      environmentId,
      title: "Project",
      sections: [{ id: "client", name: "Client", collapsed: false }],
    },
    {
      id: otherProjectId,
      environmentId,
      title: "Other project",
      sections: [{ id: "other", name: "Other", collapsed: false }],
    },
  ]) as never,
}));
vi.mock(import("../../hooks/useSettings"), async (original) => ({
  ...(await original()),
  useEnvironmentSettings: (() => DEFAULT_UNIFIED_SETTINGS) as never,
}));

describe("ScheduledTasksSettings", () => {
  it("shows all sections, one section and no section, and opens a section's new task", async () => {
    setup();
    state.sectioned = true;
    const section = scheduledTaskSectionKey(environmentId, projectId, "client");
    await using screen = await render(<ScheduledTasksSettings />);
    await expect.element(screen.getByLabelText("Section filter")).toHaveTextContent("All sections");
    await expect.element(screen.getByText("Client task", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("Review issues", { exact: true })).toBeVisible();
    await userEvent.click(screen.getByLabelText("Section filter"));
    await expect.element(page.getByRole("option").first()).toHaveTextContent("All sections");
    await expect.element(page.getByRole("option").last()).toHaveTextContent("No section");
    await userEvent.keyboard("{Escape}");
    await screen.rerender(<ScheduledTasksSettings section={section} />);
    await expect.element(screen.getByText("Client task", { exact: true })).toBeVisible();
    await expect
      .element(screen.getByText("Review issues", { exact: true }))
      .not.toBeInTheDocument();
    await screen.rerender(<ScheduledTasksSettings section={NO_TASK_SECTION} />);
    await expect.element(screen.getByText("Review issues", { exact: true })).toBeVisible();
    await expect.element(screen.getByText("Client task", { exact: true })).not.toBeInTheDocument();
    await screen.rerender(<ScheduledTasksSettings section={section} create />);
    await expect
      .element(page.getByRole("dialog").getByLabelText("Section", { exact: true }))
      .toHaveTextContent("Client");
  });

  it("saves an edited section and can clear it", async () => {
    setup();
    await using screen = await render(<ScheduledTasksSettings taskId={task.id} />);
    const dialog = page.getByRole("dialog");
    await userEvent.click(dialog.getByLabelText("Section", { exact: true }));
    await userEvent.click(page.getByRole("option", { name: "Client", exact: true }));
    await userEvent.click(dialog.getByRole("button", { name: "Save task", exact: true }));
    expect(commands.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        input: expect.objectContaining({ id: task.id, sectionId: "client" }),
      }),
    );
    await screen.rerender(<ScheduledTasksSettings />);
    await screen.rerender(<ScheduledTasksSettings taskId={task.id} />);
    await expect
      .element(page.getByRole("dialog").getByLabelText("Section", { exact: true }))
      .toHaveTextContent("No section");
    await userEvent.click(
      page.getByRole("dialog").getByRole("button", { name: "Save task", exact: true }),
    );
    expect(commands.upsert).toHaveBeenLastCalledWith(
      expect.objectContaining({ input: expect.objectContaining({ sectionId: null }) }),
    );
  });

  it("only deletes a scheduled task after confirmation, including after cancelling", async () => {
    setup();
    await using screen = await render(
      <>
        <ScheduledTasksSettings />
        <ConfirmDialogHost />
      </>,
    );
    await userEvent.click(screen.getByRole("button", { name: "Actions for Review issues" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Delete", exact: true }));
    await expect.element(page.getByRole("alertdialog")).toBeVisible();
    expect(state.remove).not.toHaveBeenCalled();
    await userEvent.click(page.getByRole("button", { name: "Cancel", exact: true }));
    expect(state.remove).not.toHaveBeenCalled();
    await expect
      .element(screen.getByRole("button", { name: "Actions for Review issues" }))
      .toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Actions for Review issues" }));
    await userEvent.click(page.getByRole("menuitem", { name: "Delete", exact: true }));
    await userEvent.click(page.getByRole("button", { name: "Confirm", exact: true }));
    await vi.waitFor(() =>
      expect(state.remove).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
        environmentId,
        input: { id: task.id },
      }),
    );
  });

  it("creates on a permitted secondary and reacts to permission changes", async () => {
    setup();
    state.secondary = true;
    const registry = AtomRegistry.make();
    using _registry = { [Symbol.dispose]: () => registry.dispose() };
    registry.set(permissions.get(environmentId)!, false);
    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <ScheduledTasksSettings />
      </RegistryContext.Provider>,
    );
    const create = screen.getByRole("button", { name: "New task" });
    await expect.element(create).toBeEnabled();
    await act(() => registry.set(permissions.get(secondaryId)!, false));
    await expect.element(create).toBeDisabled();
    await act(() => registry.set(permissions.get(secondaryId)!, true));
    await expect.element(create).toBeEnabled();
    await screen.rerender(
      <RegistryContext.Provider value={registry}>
        <ScheduledTasksSettings create />
      </RegistryContext.Provider>,
    );
    await expect.element(page.getByLabelText("Runs on")).toHaveTextContent("Secondary");
  });

  it("keeps the permitted representative as the creation target", async () => {
    setup();
    state.secondary = true;
    await using screen = await render(<ScheduledTasksSettings />);
    await screen.getByRole("button", { name: "New task" }).click();
    await expect.element(page.getByLabelText("Runs on")).toHaveTextContent("Laptop");
  });

  it("only opens a create link after its selected environment is permitted", async () => {
    setup();
    state.secondary = true;
    const registry = AtomRegistry.make();
    using _registry = { [Symbol.dispose]: () => registry.dispose() };
    registry.set(permissions.get(environmentId)!, false);
    await using _screen = await render(
      <RegistryContext.Provider value={registry}>
        <ScheduledTasksSettings environmentId={environmentId} create />
      </RegistryContext.Provider>,
    );
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    await act(() => registry.set(permissions.get(environmentId)!, true));
    await expect.element(page.getByLabelText("Runs on")).toHaveTextContent("Laptop");
  });

  it("prefills the actual project and prompt, then saves through the existing task command", async () => {
    setup();
    const onClose = vi.fn();
    await using screen = await render(
      <ScheduledTaskCreateDialog
        environmentId={environmentId}
        projectId={otherProjectId}
        sectionId="other"
        prompt="Review the checkout before tomorrow"
        onClose={onClose}
      />,
    );
    const dialog = page.getByRole("dialog");
    await expect
      .element(dialog.getByLabelText("Prompt"))
      .toHaveValue("Review the checkout before tomorrow");
    await expect.element(dialog.getByLabelText("Project")).toHaveTextContent("Other project");
    await userEvent.fill(dialog.getByRole("textbox", { name: "Name" }), "Morning review");
    await dialog.getByRole("button", { name: "Create task" }).click();
    expect(commands.upsert).toHaveBeenCalledWith({
      environmentId,
      input: expect.objectContaining({
        title: "Morning review",
        projectId: otherProjectId,
        sectionId: "other",
        prompt: "Review the checkout before tomorrow",
        schedule: { type: "fixed_time", timeOfDay: "09:00", weekdays: [1, 2, 3, 4, 5] },
      }),
    });
    expect(onClose).toHaveBeenCalledOnce();
    expect(screen.router?.state.location.search).not.toHaveProperty("prompt");
  });

  it("shows a twelve-hour fixed schedule without mistaking the browser zone for the environment", () => {
    expect(
      scheduleLabel({ type: "fixed_time", timeOfDay: "13:05", weekdays: [1, 2, 3, 4, 5] }),
    ).toBe("Weekdays at 1:05 PM · task computer's time");
    expect(scheduleLabel({ type: "fixed_time", timeOfDay: "00:00" })).toBe(
      "Every day at 12:00 AM · task computer's time",
    );
  });

  it("pauses an existing task through the enabled command", async () => {
    setup();
    await using screen = await render(<ScheduledTasksSettings />);
    await expect.element(screen.getByText("Last run: Not run yet")).toBeVisible();
    await screen.getByRole("switch", { name: "Enable Review issues" }).click();
    expect(commands.setEnabled).toHaveBeenCalledWith({
      environmentId,
      input: { id: task.id, enabled: false },
    });
  });

  it("disables creation without a connected target", async () => {
    setup();
    state.connected = false;
    await using screen = await render(<ScheduledTasksSettings />);
    await expect.element(screen.getByRole("button", { name: "New task" })).toBeDisabled();
  });

  it("keeps a linked task's unsaved edits across a disconnect and reconnect", async () => {
    setup();
    await using screen = await render(<ScheduledTasksSettings taskId={task.id} />);
    await expect.element(page.getByRole("dialog").getByText("Fix login bug")).toBeVisible();
    const name = page.getByRole("dialog").getByRole("textbox", { name: "Name" });
    await expect.element(name).toHaveValue("Review issues");
    await userEvent.fill(name, "Review stale issues");

    state.connected = false;
    await screen.rerender(<ScheduledTasksSettings taskId={task.id} />);

    await expect.element(name).toHaveValue("Review stale issues");

    state.connected = true;
    await screen.rerender(<ScheduledTasksSettings taskId={task.id} />);
    await expect.element(name).toHaveValue("Review stale issues");
  });

  it("offers no model choice for a task bound to a thread, whose runs use the thread's model", async () => {
    setup();
    await using _screen = await render(<ScheduledTasksSettings taskId={task.id} />);
    await expect.element(page.getByRole("dialog").getByText("Fix login bug")).toBeVisible();
    const enabledPicker = document.querySelector(
      '[role="dialog"] [data-chat-provider-model-picker]:not(:disabled)',
    );
    expect(enabledPicker).toBeNull();
    await expect
      .element(page.getByRole("dialog").getByRole("button", { name: "gpt-5.5", exact: true }))
      .toBeDisabled();
  });

  it("keeps an editor the user opened when the linked task loads later", async () => {
    setup();
    state.tasksLoaded = false;
    await using screen = await render(<ScheduledTasksSettings taskId={task.id} />);
    await userEvent.click(page.getByRole("button", { name: "New task" }));
    const dialog = page.getByRole("dialog");
    const name = dialog.getByRole("textbox", { name: "Name" });
    await userEvent.fill(name, "My draft");

    state.tasksLoaded = true;
    await screen.rerender(<ScheduledTasksSettings taskId={task.id} />);

    await expect.element(dialog.getByRole("heading", { name: "New task" })).toBeInTheDocument();
    await expect.element(name).toHaveValue("My draft");
  });
});
