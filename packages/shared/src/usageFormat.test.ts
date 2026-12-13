// oxlint-disable effecttsgo/global-date -- A fixed instant keeps calendar-window assertions deterministic.
import { describe, expect, it } from "vite-plus/test";
import type { UsageSource } from "@t3tools/contracts";

import { clientUsageCsv, clientUsageWindow, customClientUsageWindow } from "./clientUsage.ts";
import { formatTokens, makeWindow, usageSourceMessages } from "./usageFormat.ts";

function malformedSource(count: number, overrides: Partial<UsageSource> = {}): UsageSource {
  return {
    fingerprint: {
      hostId: "demo-host",
      provider: "codex",
      resolvedHomePath: "/demo/codex",
      volumeId: "demo-volume",
    },
    status: "partial",
    scannedFiles: 1,
    skippedFiles: 0,
    malformedRecords: count,
    distinctSessions: 1,
    message: `${count} malformed or inconsistent usage record(s) were skipped; usage may be incomplete.`,
    ...overrides,
  };
}

describe("usage source messages", () => {
  it("combines different skipped-record counts into one warning", () => {
    const codex = malformedSource(1);
    const claude = malformedSource(11, {
      fingerprint: { ...codex.fingerprint, provider: "claude", resolvedHomePath: "/demo/claude" },
    });

    expect(usageSourceMessages([codex, claude])).toEqual([
      "12 malformed or inconsistent usage record(s) were skipped; usage may be incomplete.",
    ]);
  });
});

describe("token formatting", () => {
  it("uses the app language's decimal separator and keeps English unchanged", () => {
    expect([1_500, 1_250_000, 12_300, 999_999].map((n) => formatTokens(n))).toEqual([
      "1.50K",
      "1.25M",
      "12.3K",
      "1M",
    ]);
    expect([1_500, 1_250_000, 12_300, 999_999].map((n) => formatTokens(n, "de"))).toEqual([
      "1,50K",
      "1,25M",
      "12,3K",
      "1M",
    ]);
  });
});

describe("hourly usage formatting", () => {
  it("builds an exact minute-aligned 24-hour request", () => {
    const window = makeWindow(1, new Date("2026-08-11T12:37:42.123Z"), "hour");

    expect(window.resolution).toBe("hour");
    expect(window.sinceTime).toBe("2026-08-10T12:37:00.000Z");
    expect(window.untilTime).toBe("2026-08-11T12:37:00.000Z");
  });
});

it("uses Monday and inclusive Central calendar dates even across New Year", () => {
  const now = new Date("2027-01-01T05:59:59Z");
  expect(clientUsageWindow("This week", now)).toEqual({
    sinceDay: "2026-12-28",
    untilDay: "2026-12-31",
  });
  expect(clientUsageWindow("This month", now)).toEqual({
    sinceDay: "2026-12-01",
    untilDay: "2026-12-31",
  });
  expect(clientUsageWindow("Last month", new Date("2027-01-01T06:00:00Z"))).toEqual(
    clientUsageWindow("This month", now),
  );
  expect(customClientUsageWindow("2026-02-29", "2026-03-01")).toBeNull();
  expect(customClientUsageWindow("2026-03-02", "2026-03-01")).toBeNull();
});

it("exports just six billing columns and neutralizes formulas, commas and quotes", () => {
  const totals = {
    tokens: 200,
    chatCount: 1,
    estimatedCostUsd: null,
    incompleteTurns: 0,
    unpricedTokens: 200,
  };
  expect(
    clientUsageCsv({
      projectId: "p",
      sectionId: "s",
      clientName: '=A,"B"',
      ...totals,
      rows: [{ provider: "Codex", billing: "Plan", model: "new", ...totals }],
    }),
  ).toBe(
    'client,provider,model,tokens,estimated cost,chat count\r\n"\'=A,""B""","Codex (Plan)","new",200,,1\r\n',
  );
});
