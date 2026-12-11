import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import { act, render } from "../../../test/render";
import {
  UsageDay,
  type UsageRepeatedInputCatalogItem,
  type UsageRepeatedInputSummary,
} from "@t3tools/contracts";

import { RepeatedInputSection } from "./RepeatedInputSection";

const directTokens = { exact: 40, estimated: 5, cached: 10, cacheWrite: 2, unknown: 1 };
const fullSessionInputTokens = {
  exact: 700,
  estimated: 100,
  cached: 80,
  cacheWrite: 10,
  unknown: 10,
};
const breakdown = {
  sourceKind: "skill" as const,
  model: "gpt-5.6-luna",
  project: "Codex_Workroom",
  environment: "Elora",
  sinceDay: UsageDay.make("2026-09-01"),
  untilDay: UsageDay.make("2026-09-02"),
  occurrences: 3,
  sessions: 2,
  turns: 3,
  directTokens,
  fullSessionInputTokens,
  estimatedApiCostUsd: 0.12,
  priceStatus: "estimated" as const,
};
const repeatedInput: UsageRepeatedInputSummary = {
  items: [
    {
      displayName: "unslop",
      sourceKind: "skill",
      contentHash: "sha256-abcdefghijklmnopqrstuvwxyz",
      fileRevisionHash: "sha256-revision-123",
      firstObservedAt: "2026-09-01T12:00:00.000Z",
      lastObservedAt: "2026-09-02T12:00:00.000Z",
      occurrences: 3,
      affectedSessions: 2,
      affectedTurns: 3,
      confidence: "confirmedPayload",
      confidenceCounts: { reference: 0, likelyRead: 1, confirmedPayload: 2 },
      directTokens,
      fullSessionInputTokens,
      modelCosts: [
        {
          model: "gpt-5.6-luna",
          directTokens,
          estimatedApiCostUsd: 0.12,
          priceStatus: "estimated",
          occurrences: 3,
        },
      ],
      breakdowns: [breakdown],
    },
  ],
  totals: [breakdown],
  coverageGaps: [
    {
      reason: "malformed",
      count: 1,
      message: "One malformed transcript record was retained as unknown.",
    },
  ],
  estimatedApiCostUsd: 0.12,
  priceStatus: "estimated",
};

const unobservedSkill: UsageRepeatedInputCatalogItem = {
  displayName: "ita-dd-bill-review",
  sourceKind: "skill",
  contentHash: "sha256-installed-only",
  fileRevisionHash: "revision-installed-only",
  byteLength: null,
  tokenCount: null,
  observed: false,
  firstObservedAt: null,
  lastObservedAt: null,
  occurrences: 0,
  affectedSessions: 0,
  affectedTurns: 0,
  confidence: null,
  confidenceCounts: { reference: 0, likelyRead: 0, confirmedPayload: 0 },
  directTokens: { exact: 0, estimated: 0, cached: 0, cacheWrite: 0, unknown: 0 },
  fullSessionInputTokens: { exact: 0, estimated: 0, cached: 0, cacheWrite: 0, unknown: 0 },
  modelCosts: [],
  breakdowns: [],
  estimatedApiCostUsd: null,
  priceStatus: "unpriced",
};

const observedSkill: UsageRepeatedInputCatalogItem = {
  ...repeatedInput.items[0]!,
  contentHash: "sha256-current-unslop",
  observed: true,
  byteLength: 2048,
  tokenCount: 512,
  estimatedApiCostUsd: 0.12,
  priceStatus: "estimated",
};

const unusedBuiltInSkill: UsageRepeatedInputCatalogItem = {
  ...unobservedSkill,
  displayName: "skill-creator",
  contentHash: "sha256-skill-creator",
  fileRevisionHash: "rev-skill-creator",
};

describe("RepeatedInputSection", () => {
  it("shows friendly skill names, hides unused built-in developer skills by default, and keeps older versions separately", async () => {
    await using screen = await render(
      <RepeatedInputSection
        data={{
          ...repeatedInput,
          catalog: [unobservedSkill, observedSkill, unusedBuiltInSkill],
        }}
      />,
    );
    const container = screen.container;
    const catalog = container.querySelector('[aria-labelledby="repeated-input-catalog-heading"]')!;
    expect(catalog.textContent).toContain("Your skills");
    expect(catalog.textContent).toContain("Unslop");
    expect(catalog.textContent).toContain("ITA DD Bill Review");
    expect(catalog.textContent).toContain("2 KB");
    expect(catalog.textContent).not.toContain("Skill Creator");
    expect(catalog.textContent).toContain("Show 1 unused built-in developer skill");
    expect(catalog.textContent).not.toContain("sha256-current-unslop");

    // Older version of unslop (different contentHash) remains visible under Other guides & earlier versions.
    expect(
      container.querySelector(
        '[aria-labelledby="repeated-input-payloads-heading"] [aria-label="Details for Unslop"]',
      ),
    ).not.toBeNull();

    // Expanding an unused skill shows calm plain copy and keeps hashes inside Technical details.
    const unusedRow = catalog.querySelector<HTMLButtonElement>(
      '[aria-label="Skill details for ITA DD Bill Review"]',
    )!;
    await act(async () => unusedRow.click());
    const rowEl = unusedRow.parentElement!;
    expect(rowEl.textContent).toContain("Not used in this period");
    expect(rowEl.textContent).not.toContain("$0.00");
    expect(rowEl.textContent).not.toContain("1970");
    expect(rowEl.textContent).not.toContain("Invalid Date");
    expect(rowEl.textContent).toContain("Technical details");
    expect(rowEl.textContent).toContain("revision-installed-only");

    // Expanding an observed skill shows workspaces and keeps technical breakdown inside Technical details.
    await act(async () =>
      catalog.querySelector<HTMLButtonElement>('[aria-label="Skill details for Unslop"]')!.click(),
    );
    expect(catalog.textContent).toContain("Codex Workroom · Elora");
    expect(catalog.textContent).toContain("sha256-current-unslop");
    expect(catalog.querySelector("table")?.textContent).toContain("gpt-5.6-luna58$0.12");

    // Revealing built-in developer skills shows Skill Creator.
    await act(async () =>
      [...catalog.querySelectorAll("button")]
        .find((button) => button.textContent?.includes("Show 1 unused built-in developer skill"))!
        .click(),
    );
    expect(catalog.textContent).toContain("Skill Creator");
  });

  it("deduplicates current catalog skills from the secondary history section", async () => {
    const matchingCatalog: UsageRepeatedInputCatalogItem = {
      ...repeatedInput.items[0]!,
      observed: true,
      byteLength: 2048,
      tokenCount: 512,
      estimatedApiCostUsd: 0.12,
      priceStatus: "estimated",
    };
    await using screen = await render(
      <RepeatedInputSection data={{ ...repeatedInput, catalog: [matchingCatalog] }} />,
    );
    expect(
      screen.container.querySelector('[aria-labelledby="repeated-input-payloads-heading"]'),
    ).toBeNull();
  });

  it("paginates, searches, and filters skills with segmented usage pills", async () => {
    const catalog = [
      observedSkill,
      ...Array.from({ length: 36 }, (_, index) => ({
        ...unobservedSkill,
        displayName: `Skill ${String(index).padStart(2, "0")}`,
        contentHash: `catalog-hash-${index}`,
      })),
    ];
    await using screen = await render(
      <RepeatedInputSection data={{ ...repeatedInput, catalog }} />,
    );
    const container = screen.container;
    expect(container.querySelectorAll('[aria-label^="Skill details for"]')).toHaveLength(12);
    expect(container.textContent).toContain("1 to 12 of 37 skills");

    await act(async () =>
      container.querySelector<HTMLButtonElement>('[aria-label="Next skills"]')!.click(),
    );
    expect(container.textContent).toContain("13 to 24 of 37 skills");

    const input = container.querySelector<HTMLInputElement>('[aria-label="Search your skills"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        "catalog-hash-35",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(container.querySelectorAll('[aria-label^="Skill details for"]')).toHaveLength(1);
    expect(container.textContent).toContain("Skill 35");

    await act(async () =>
      [...container.querySelectorAll("button")]
        .find((button) => button.textContent === "Clear filters")!
        .click(),
    );

    const filterGroup = container.querySelector('[aria-label="Filter skills by usage"]')!;
    await act(async () =>
      [...filterGroup.querySelectorAll("button")]
        .find((button) => button.textContent === "Used")!
        .click(),
    );
    expect(container.querySelectorAll('[aria-label^="Skill details for"]')).toHaveLength(1);
    expect(container.querySelector('[aria-label="Skill details for Unslop"]')).not.toBeNull();

    await act(async () =>
      [...filterGroup.querySelectorAll("button")]
        .find((button) => button.textContent === "Not used")!
        .click(),
    );
    expect(container.textContent).toContain("1 to 12 of 36 skills");
    expect(container.querySelector('[aria-label="Skill details for Unslop"]')).toBeNull();
  });

  it("keeps separate file revisions with identical content independently expandable", async () => {
    await using screen = await render(
      <RepeatedInputSection
        data={{
          ...repeatedInput,
          catalog: [
            { ...unobservedSkill, fileRevisionHash: "revision-one" },
            { ...unobservedSkill, fileRevisionHash: "revision-two" },
          ],
        }}
      />,
    );
    const container = screen.container;
    const rows = container.querySelectorAll<HTMLButtonElement>(
      '[aria-label="Skill details for ITA DD Bill Review"]',
    );
    expect(rows).toHaveLength(2);
    await act(async () => rows[1]!.click());
    expect(rows[1]!.getAttribute("aria-expanded")).toBe("true");

    const input = container.querySelector<HTMLInputElement>('[aria-label="Search your skills"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        input,
        "revision-one",
      );
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    expect(
      container.querySelectorAll('[aria-label="Skill details for ITA DD Bill Review"]'),
    ).toHaveLength(1);
    expect(
      container
        .querySelector('[aria-label="Skill details for ITA DD Bill Review"]')
        ?.getAttribute("aria-expanded"),
    ).toBe("false");
  });

  it("renders calm summary cards and tucks technical token bars into a collapsed details drawer", () => {
    const markup = renderToStaticMarkup(<RepeatedInputSection data={repeatedInput} />);

    expect(markup).toContain("Active guides");
    expect(markup).toContain("Times used");
    expect(markup).toContain("$0.12");
    expect(markup).toContain("not a separate charge on your plan");
    expect(markup).toContain("Usage breakdown");
    expect(markup).toContain("By category");
    expect(markup).toContain("By workspace");
    expect(markup).toContain("Technical details &amp; diagnostics");
    expect(markup).not.toContain("Full affected session input");
  });

  it("labels partial pricing calmly when some input has no rate", () => {
    const markup = renderToStaticMarkup(
      <RepeatedInputSection data={{ ...repeatedInput, priceStatus: "unpriced" }} />,
    );
    expect(markup).toContain("Estimated value (partial)");
    expect(markup).toContain("$0.12");
    expect(markup).toContain("shows the priced portion");
  });

  it("switches breakdown views and measures including selectable time periods", async () => {
    await using screen = await render(<RepeatedInputSection data={repeatedInput} />);
    const container = screen.container;

    await act(async () =>
      [...container.querySelectorAll("button")]
        .find((button) => button.textContent === "By model")!
        .click(),
    );
    expect(container.querySelector('[aria-label="Usage breakdown chart"]')?.textContent).toContain(
      "gpt-5.6-luna",
    );

    const metric = container.querySelector<HTMLSelectElement>(
      '[aria-label="Usage breakdown measure"]',
    )!;
    await act(async () => {
      metric.value = "value";
      metric.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(container.querySelector('[aria-label="Usage breakdown chart"]')?.textContent).toContain(
      "$0.12",
    );

    await act(async () =>
      [...container.querySelectorAll("button")]
        .find((button) => button.textContent === "Over time")!
        .click(),
    );
    const bar = container.querySelector<HTMLButtonElement>(
      '[aria-label="Skills usage over time"] button',
    )!;
    expect(bar.getAttribute("aria-label")).toBe("2026-09-01 to 2026-09-02: $0.12");
    await act(async () => bar.click());
    expect(bar.getAttribute("aria-pressed")).toBe("true");
  });

  it("displays unpriced data cleanly without implying a $0.00 value", () => {
    const markup = renderToStaticMarkup(
      <RepeatedInputSection
        data={{
          totals: [],
          items: [
            {
              displayName: "AGENTS.md",
              sourceKind: "instruction",
              contentHash: "sha256-agents",
              fileRevisionHash: null,
              firstObservedAt: "2026-09-01T12:00:00.000Z",
              lastObservedAt: "2026-09-01T12:00:00.000Z",
              occurrences: 1,
              affectedSessions: 1,
              affectedTurns: 1,
              confidence: "reference",
              confidenceCounts: { reference: 1, likelyRead: 0, confirmedPayload: 0 },
              directTokens,
              fullSessionInputTokens,
              modelCosts: [
                {
                  model: "future-unknown-model",
                  directTokens,
                  estimatedApiCostUsd: null,
                  priceStatus: "unpriced",
                  occurrences: 1,
                },
              ],
              breakdowns: [],
            },
          ],
          coverageGaps: [],
          estimatedApiCostUsd: null,
          priceStatus: "unpriced",
        }}
      />,
    );

    expect(markup).toContain("Workroom Rules (AGENTS.md)");
    expect(markup).toContain("Mentioned");
    expect(markup).toContain("Not priced");
    expect(markup).not.toContain("$0.00");
  });

  it("retains coverage notes inside the collapsed diagnostics drawer", () => {
    const markup = renderToStaticMarkup(
      <RepeatedInputSection
        data={{
          items: [],
          totals: [],
          coverageGaps: [
            {
              reason: "unattributed",
              count: 4,
              message: "Four records could not be assigned to one payload.",
            },
            {
              reason: "oversized",
              count: 1,
              message: "Transcript too large to inspect safely.",
            },
          ],
          estimatedApiCostUsd: null,
          priceStatus: "unpriced",
        }}
      />,
    );

    expect(markup).toContain("Technical details &amp; diagnostics");
    expect(markup).toContain("2 notes");
    expect(markup).toContain("4 unresolved attribution units");
    expect(markup).toContain("Transcript too large to inspect safely.");
    expect(markup).toContain("No skills or guides were used during this period");
  });
});
