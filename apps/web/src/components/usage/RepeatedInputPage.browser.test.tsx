import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";
import type { UsageRepeatedInputSummary } from "@t3tools/contracts";
import { act, render } from "../../../test/render";

const state = vi.hoisted(() => ({ useUsage: vi.fn(), refresh: vi.fn() }));
vi.mock("../../state/usage", () => ({ useUsage: state.useUsage }));
vi.mock("../../env", () => ({ isElectron: false }));
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  Link: "a",
}));
vi.mock("../ui/scroll-area", () => ({ ScrollArea: "div" }));
vi.mock("../ui/sidebar", () => ({ SidebarInset: "div" }));
vi.mock("../WorkspacePageHeader", () => ({ WorkspacePageHeader: "header" }));

import { RepeatedInputPage } from "./RepeatedInputPage";

const attribution: UsageRepeatedInputSummary = {
  items: [],
  totals: [],
  coverageGaps: [],
  estimatedApiCostUsd: 0.12,
  priceStatus: "estimated",
};
const desktop = {
  environmentId: "desktop",
  label: "Elora",
  isPending: false,
  error: null,
  summary: { sources: [], repeatedInput: attribution },
};

function setup() {
  vi.clearAllMocks();
  state.useUsage.mockReturnValue({ environments: [desktop], refresh: state.refresh });
}

describe("RepeatedInputPage", () => {
  it("opens Skills as a calm page with a Usage link and opt-in repeated-input query", () => {
    setup();
    const markup = renderToStaticMarkup(<RepeatedInputPage />);
    expect(markup).toContain("Skills");
    expect(markup).toContain('to="/usage"');
    expect(markup).toContain("playbooks and helper guides");
    expect(markup).not.toContain("Attribution overview");
    expect(markup).not.toContain("Codex usage &amp; resets");
    expect(state.useUsage.mock.calls[0]?.[0]).toMatchObject({ includeRepeatedInput: true });
  });

  it("distinguishes loading, unavailable, unsupported, and empty states in plain language", () => {
    setup();
    state.useUsage.mockReturnValue({
      environments: [{ ...desktop, isPending: true, summary: null }],
      refresh: state.refresh,
    });
    expect(renderToStaticMarkup(<RepeatedInputPage />)).toContain("Checking your skills");

    state.useUsage.mockReturnValue({
      environments: [{ ...desktop, error: "Offline", summary: null }],
      refresh: state.refresh,
    });
    expect(renderToStaticMarkup(<RepeatedInputPage />)).toContain(
      "Could not load skills right now",
    );

    state.useUsage.mockReturnValue({
      environments: [{ ...desktop, summary: { sources: [] } }],
      refresh: state.refresh,
    });
    expect(renderToStaticMarkup(<RepeatedInputPage />)).toContain("No skills to show yet");

    state.useUsage.mockReturnValue({ environments: [desktop], refresh: state.refresh });
    expect(renderToStaticMarkup(<RepeatedInputPage />)).toContain(
      "No skills or guides were used during this period",
    );
  });

  it("keeps returned skills visible while naming a missing computer", () => {
    setup();
    state.useUsage.mockReturnValue({
      environments: [
        desktop,
        { ...desktop, environmentId: "millie", label: "Millie", error: "Offline", summary: null },
      ],
      refresh: state.refresh,
    });
    const markup = renderToStaticMarkup(<RepeatedInputPage />);
    expect(markup).toContain("Showing what&#x27;s available so far");
    expect(markup).toContain("Millie: Offline");
    expect(markup).toContain("$0.12");
  });

  it("changes the time range and scopes summary to the selected computer", async () => {
    setup();
    state.useUsage.mockReturnValue({
      environments: [
        desktop,
        {
          ...desktop,
          environmentId: "millie",
          label: "Millie",
          summary: { sources: [], repeatedInput: { ...attribution, estimatedApiCostUsd: 0.2 } },
        },
      ],
      refresh: state.refresh,
    });
    await using screen = await render(<RepeatedInputPage />);
    const container = screen.container;
    expect(container.textContent).toContain("$0.32");

    const computer = container.querySelector<HTMLSelectElement>('[aria-label="Skills computer"]')!;
    await act(async () => {
      computer.value = "desktop";
      computer.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(container.textContent).toContain("$0.12");
    expect(container.textContent).not.toContain("$0.32");

    const prior = state.useUsage.mock.lastCall?.[0];
    const period = container.querySelector<HTMLSelectElement>('[aria-label="Skills period"]')!;
    await act(async () => {
      period.value = "7";
      period.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(state.useUsage.mock.lastCall?.[0].sinceDay).not.toEqual(prior.sinceDay);
    expect(state.useUsage.mock.lastCall?.[0].includeRepeatedInput).toBe(true);

    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Refresh skills"]')!.click(),
    );
    expect(state.refresh).toHaveBeenCalledOnce();
  });
});
