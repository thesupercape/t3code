import { describe, expect, it } from "vite-plus/test";
import {
  UsageDay,
  type UsageRepeatedInputBreakdown,
  type UsageRepeatedInputCatalogItem,
  type UsageRepeatedInputItem,
} from "@t3tools/contracts";
import {
  comparisonGroups,
  extraObservedItems,
  formatGuideSize,
  formatObservedDate,
  formatSkillTitle,
  formatUsageMoney,
  friendlyWorkspaceLabel,
  isBuiltInSystemSkill,
  totalTokens,
} from "./repeatedInputPresentation";

const row: UsageRepeatedInputBreakdown = {
  sourceKind: "skill",
  model: "known",
  project: "project",
  environment: "Desktop",
  sinceDay: UsageDay.make("2026-09-01"),
  untilDay: UsageDay.make("2026-09-01"),
  occurrences: 2,
  sessions: 1,
  turns: 1,
  directTokens: { exact: 10, estimated: 5, cached: 3, cacheWrite: 1, unknown: 1 },
  fullSessionInputTokens: { exact: 90000, estimated: 0, cached: 0, cacheWrite: 0, unknown: 0 },
  estimatedApiCostUsd: 0.2,
  priceStatus: "estimated",
};

describe("repeated input comparisons", () => {
  it("adds only direct tokens and retains partial pricing as an incomplete subtotal", () => {
    const [group] = comparisonGroups(
      [row, { ...row, model: null, estimatedApiCostUsd: null, priceStatus: "unpriced" }],
      "source",
    );
    expect(totalTokens(group!.tokens)).toBe(40);
    expect(group).toMatchObject({ occurrences: 4, value: 0.2, incomplete: true });
    const [unknown] = comparisonGroups(
      [{ ...row, estimatedApiCostUsd: null, priceStatus: "unpriced" }],
      "source",
    );
    expect(unknown!.value).toBeNull();
  });

  it("keeps project/environment identities distinct when display names collide", () => {
    const groups = comparisonGroups(
      [
        { ...row, project: "a / b", environment: "c" },
        { ...row, project: "a", environment: "b / c" },
      ],
      "project",
    );
    expect(groups).toHaveLength(2);
    expect(groups[0]!.key).not.toBe(groups[1]!.key);
  });

  it("bounds long time ranges while retaining every token, occurrence, and value", () => {
    const rows = Array.from({ length: 730 }, (_, index) => {
      const day = UsageDay.make(new Date(Date.UTC(2024, 0, index + 1)).toISOString().slice(0, 10));
      return { ...row, sinceDay: day, untilDay: day };
    });
    const groups = comparisonGroups(rows.toReversed(), "time");
    expect(groups.length).toBeLessThanOrEqual(48);
    expect(groups[0]!.sinceDay).toBe("2024-01-01");
    expect(groups.reduce((sum, group) => sum + totalTokens(group.tokens), 0)).toBe(14600);
    expect(groups.reduce((sum, group) => sum + group.occurrences, 0)).toBe(1460);
    expect(groups.reduce((sum, group) => sum + (group.value ?? 0), 0)).toBeCloseTo(146);
  });

  it("retains interval ranges without pretending they are daily values", () => {
    const [group] = comparisonGroups([{ ...row, untilDay: UsageDay.make("2026-09-30") }], "time");
    expect(group?.label).toBe("2026-09-01 to 2026-09-30");
    expect(group?.occurrences).toBe(2);
  });

  it("formats skill titles, guide sizes, money, dates, and workspace names cleanly", () => {
    expect(formatSkillTitle("ita-dd-bill-review")).toBe("ITA DD Bill Review");
    expect(formatSkillTitle("collect-with-christine")).toBe("Collect with Christine");
    expect(formatSkillTitle("codexdeck")).toBe("CodexDeck");
    expect(formatSkillTitle("client-voice")).toBe("Client Voice");
    expect(formatSkillTitle("pdf")).toBe("PDF");
    expect(formatSkillTitle("AGENTS.md")).toBe("Workroom Rules (AGENTS.md)");
    expect(formatSkillTitle("Skill 35")).toBe("Skill 35");

    expect(isBuiltInSystemSkill("skill-creator")).toBe(true);
    expect(isBuiltInSystemSkill(".system/review-agent")).toBe(true);
    expect(isBuiltInSystemSkill("ita-dd-bill-review")).toBe(false);

    expect(formatGuideSize(null)).toBeNull();
    expect(formatGuideSize(512)).toBe("512 B");
    expect(formatGuideSize(2048)).toBe("2 KB");
    expect(formatGuideSize(38_659)).toBe("37.8 KB");

    expect(formatUsageMoney(null)).toBeNull();
    expect(formatUsageMoney(0.002)).toBe("< $0.01");
    expect(formatUsageMoney(0.1234)).toBe("$0.12");

    expect(formatObservedDate(null)).toBeNull();
    expect(formatObservedDate("not-a-date")).toBeNull();
    expect(formatObservedDate("2026-09-02T12:00:00.000Z")).toContain("2026");

    expect(
      friendlyWorkspaceLabel({ ...row, project: "Codex_Workroom", environment: "Elora" }),
    ).toBe("Codex Workroom · Elora");
  });

  it("deduplicates current catalog items from extra observed history while keeping older versions", () => {
    const baseItem: UsageRepeatedInputItem = {
      displayName: "unslop",
      sourceKind: "skill",
      contentHash: "hash-current",
      fileRevisionHash: "rev-current",
      firstObservedAt: "2026-09-01T12:00:00.000Z",
      lastObservedAt: "2026-09-02T12:00:00.000Z",
      occurrences: 3,
      affectedSessions: 2,
      affectedTurns: 3,
      confidence: "confirmedPayload",
      confidenceCounts: { reference: 0, likelyRead: 0, confirmedPayload: 3 },
      directTokens: row.directTokens,
      fullSessionInputTokens: row.fullSessionInputTokens,
      modelCosts: [],
      breakdowns: [],
    };
    const oldItem: UsageRepeatedInputItem = {
      ...baseItem,
      contentHash: "hash-old",
      fileRevisionHash: "rev-old",
    };
    const instructionItem: UsageRepeatedInputItem = {
      ...baseItem,
      displayName: "AGENTS.md",
      sourceKind: "instruction",
      contentHash: "hash-agents",
      fileRevisionHash: null,
    };
    const catalogEntry: UsageRepeatedInputCatalogItem = {
      ...baseItem,
      byteLength: 2048,
      tokenCount: 512,
      observed: true,
      estimatedApiCostUsd: 0.12,
      priceStatus: "estimated",
    };

    const extra = extraObservedItems([baseItem, oldItem, instructionItem], [catalogEntry]);
    expect(extra).toHaveLength(2);
    expect(extra.map((item) => item.contentHash)).toEqual(["hash-old", "hash-agents"]);
    expect(extraObservedItems([baseItem], undefined)).toHaveLength(1);
  });
});
