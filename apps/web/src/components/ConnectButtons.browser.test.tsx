/* oxlint-disable t3code/no-mock-soup-in-tests -- Existing browser harness stubs localApi/session/menu hooks for Connect link assertions. */
import { EnvironmentId, ProjectId, ThreadId, type ProjectSection } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import "../index.css";

const opened = vi.hoisted(() => [] as string[]);
const openState = vi.hoisted(() => ({
  useLocalApi: true,
  failOpenExternal: false,
}));
vi.mock(import("~/localApi"), async (importOriginal) => ({
  ...(await importOriginal()),
  readLocalApi: (() =>
    openState.useLocalApi
      ? {
          shell: {
            openExternal: async (url: string) => {
              if (openState.failOpenExternal) throw new Error("blocked");
              opened.push(url);
            },
          },
        }
      : null) as never,
}));
vi.mock(import("../state/session"), async (importOriginal) => ({
  ...(await importOriginal()),
  useEnvironmentScope: () => true,
  readEnvironmentScope: () => true,
}));
vi.mock(import("~/hooks/useThreadActionMenu"), () => ({
  useThreadActionMenu: () => ({
    openMenu: () => {},
    closeMenu: () => {},
    readMenu: () => null,
    archive: async () => {},
  }),
}));

import { render } from "../../test/render";
import { CONNECT_LIST_PICKS_KEY } from "../connectLinks";
import { ChatHeader } from "./chat/ChatHeader";
import { toastManager } from "./ui/toast";

const environmentId = EnvironmentId.make("connect-environment");

function header(sectionName: string, isServerThread = true) {
  const sections: ProjectSection[] = [{ id: "client", name: sectionName, collapsed: false }];
  return (
    <ChatHeader
      activeThreadEnvironmentId={environmentId}
      activeThreadId={ThreadId.make("connect-thread")}
      activeThreadTitle="Reconcile October"
      activeThreadSectionId="client"
      isServerThread={isServerThread}
      activeProject={{
        id: ProjectId.make("connect-project"),
        environmentId,
        title: "Client work",
        workspaceRoot: "/workroom",
        repositoryIdentity: null,
        defaultModelSelection: null,
        scripts: [],
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
        sections,
      }}
      parentThreadLink={null}
      onOpenThread={() => {}}
      rightPanelOpen={false}
      onNewThreadInProject={() => {}}
    />
  );
}

const params = (url: string) => Object.fromEntries(new URLSearchParams(url.split("#from-t3?")[1]));

function reset() {
  opened.length = 0;
  openState.useLocalApi = true;
  openState.failOpenExternal = false;
  localStorage.removeItem(CONNECT_LIST_PICKS_KEY);
}

it("opens clients in mapped chats and lets other chats choose the client", async () => {
  reset();
  const toastSpy = vi.spyOn(toastManager, "add");
  await page.viewport(1280, 800);
  await using screen = await render(header("Otis systems"));
  await expect
    .element(screen.getByRole("button", { name: "Open Otis systems section" }))
    .toBeVisible();
  expect(document.querySelector("[data-connect-see]")).toBeNull();
  const unfiledButton = screen.getByRole("button", { name: "Add task in Connect", exact: true });
  await expect.element(unfiledButton).toHaveTextContent("Add task in Connect");
  await unfiledButton.click();
  expect(params(opened[0]!)).toMatchObject({ choose: "1", add: "1", title: "Reconcile October" });
  expect(toastSpy).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "info",
      title: "Opened Add task in RSQ Connect",
      description: expect.stringContaining("Nothing is saved until you click Add task"),
    }),
  );

  await screen.rerender(header("HT FICT Fictional Roofing"));
  await expect
    .element(screen.getByRole("button", { name: "See HT FICT Fictional Roofing in Connect" }))
    .toBeVisible();
  await expect
    .element(
      screen.getByRole("button", {
        name: "Add task in Connect for HT FICT Fictional Roofing",
      }),
    )
    .toBeVisible();
  // A draft has no chat to link back to yet.
  await screen.rerender(header("HT FICT Fictional Roofing", false));
  expect(document.querySelector("[data-connect-send]")).toBeNull();
  toastSpy.mockRestore();
});

it("opens the client's tasks in Connect, then the list she picks, and remembers it", async () => {
  reset();
  await page.viewport(1280, 800);
  await using screen = await render(header("HT FICT Fictional Roofing"));
  await screen.getByRole("button", { name: "See HT FICT Fictional Roofing in Connect" }).click();
  expect(opened).toHaveLength(1);
  expect(opened[0]).toMatch(/^https:\/\/mavis\.taila26515\.ts\.net:3463\/#from-t3\?/);
  expect(params(opened[0]!)).toEqual({
    label: "HT FICT Fictional Roofing",
    code: "HT FICT",
    name: "Fictional Roofing",
    list: "tasks",
  });

  await screen
    .getByRole("button", { name: "Choose the Connect list for HT FICT Fictional Roofing" })
    .click();
  await page.getByRole("menuitemradio", { name: "Bank accounts" }).click();
  expect(params(opened[1]!).list).toBe("accounts");
  expect(JSON.parse(localStorage.getItem(CONNECT_LIST_PICKS_KEY) ?? "{}")).toEqual({
    "code:HT FICT": "accounts",
  });

  await screen.getByRole("button", { name: "See HT FICT Fictional Roofing in Connect" }).click();
  expect(params(opened[2]!).list).toBe("accounts");
});

it("opens the prefilled Add task form with a link back and shows a reassuring notice", async () => {
  reset();
  const toastSpy = vi.spyOn(toastManager, "add");
  await page.viewport(1280, 800);
  await using screen = await render(header("HT FICT Fictional Roofing"));
  const addButton = screen.getByRole("button", {
    name: "Add task in Connect for HT FICT Fictional Roofing",
  });
  await addButton.hover();
  await expect
    .element(
      page.getByText(
        "Opens RSQ Connect's Add task form for HT FICT Fictional Roofing (One-off tasks), prefilled with this chat's title and a link back here. Nothing is saved until you click Add task, so you can review or cancel. Nothing is ever sent to the client, and this chat stays as it is.",
      ),
    )
    .toBeVisible();

  await addButton.click();
  expect(opened).toHaveLength(1);
  const sent = params(opened[0]!);
  expect(sent).toMatchObject({
    code: "HT FICT",
    list: "tasks",
    add: "1",
    title: "Reconcile October",
    chat: "https://mavis.taila26515.ts.net:3774/connect-environment/connect-thread",
  });
  expect(sent.request).toMatch(/^t3-connect-thread-[a-z0-9]+$/);
  expect(toastSpy).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "info",
      title: "Opened Add task in RSQ Connect",
      description:
        "Prefilled for HT FICT Fictional Roofing (One-off tasks). Nothing is saved until you click Add task, and nothing is sent to the client.",
    }),
  );
  toastSpy.mockRestore();
});

it("uses the client's remembered close list when adding a task", async () => {
  reset();
  localStorage.setItem(CONNECT_LIST_PICKS_KEY, JSON.stringify({ "code:HT FICT": "close" }));
  await page.viewport(1280, 800);
  await using screen = await render(header("HT FICT Fictional Roofing"));
  await screen
    .getByRole("button", {
      name: "Add task in Connect for HT FICT Fictional Roofing (Monthly close)",
    })
    .click();
  expect(params(opened[0]!).list).toBe("close");
});

it("lets multi-client sections pick the client in Connect instead of matching one code", async () => {
  reset();
  await page.viewport(1280, 800);
  await using screen = await render(header("HT CMR BYD CMR Outdoor and Backyard Dream"));
  const addButton = screen.getByRole("button", {
    name: "Add task in Connect for HT CMR BYD CMR Outdoor and Backyard Dream",
  });
  await addButton.hover();
  await expect
    .element(
      page.getByText(
        "Opens RSQ Connect so you can pick which client in HT CMR BYD CMR Outdoor and Backyard Dream, then opens the Add task form prefilled with this chat's title and a link back here. Nothing is saved until you click Add task, so you can review or cancel. Nothing is ever sent to the client, and this chat stays as it is.",
      ),
    )
    .toBeVisible();
  await addButton.click();
  expect(opened).toHaveLength(1);
  const sent = params(opened[0]!);
  expect(sent.code).toBeUndefined();
  expect(sent.name).toBe("CMR BYD CMR Outdoor and Backyard Dream");
  expect(sent.add).toBe("1");
});

it("reassures her when Connect cannot open or a browser blocks the new tab", async () => {
  reset();
  openState.useLocalApi = false;
  const openSpy = vi.spyOn(window, "open").mockReturnValue(null);
  const toastSpy = vi.spyOn(toastManager, "add");
  await page.viewport(1280, 800);
  await using screen = await render(header("HT FICT Fictional Roofing"));
  await screen
    .getByRole("button", { name: "Add task in Connect for HT FICT Fictional Roofing" })
    .click();
  expect(toastSpy).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "error",
      title: "RSQ Connect did not open",
      description: expect.stringContaining("Nothing was saved or sent"),
    }),
  );
  expect(toastSpy).not.toHaveBeenCalledWith(
    expect.objectContaining({ title: "Opened Add task in RSQ Connect" }),
  );
  openSpy.mockRestore();
  toastSpy.mockRestore();
});
