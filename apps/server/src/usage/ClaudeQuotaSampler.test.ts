import { DEFAULT_SERVER_SETTINGS, type HostPowerSnapshot } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { describe, expect, it } from "vite-plus/test";

import { allowsClaudeQuotaSampling } from "./ClaudeQuotaSampler.ts";

const host: HostPowerSnapshot = {
  source: "unknown",
  idle: "true",
  idleSeconds: 600,
  locked: "true",
  suspended: false,
  onBattery: "false",
  lowPowerMode: "false",
  thermalState: "nominal",
  stale: false,
  updatedAt: DateTime.makeUnsafe("2026-12-07T07:00:00.000Z"),
};
const settings = {
  ...DEFAULT_SERVER_SETTINGS,
  backgroundActivity: {
    ...DEFAULT_SERVER_SETTINGS.backgroundActivity,
    profile: "custom" as const,
    overrides: {
      pauseWhenHostLocked: true,
      pauseWhenHostLowPower: true,
      pauseWhenOnBattery: true,
    },
  },
};

describe("Claude quota sampling", () => {
  it("keeps collecting quota history with the screen locked", () => {
    expect(allowsClaudeQuotaSampling(host, settings)).toBe(true);
  });

  it.each([
    { suspended: true },
    { thermalState: "serious" },
    { thermalState: "critical" },
    { onBattery: "true" },
    { lowPowerMode: "true" },
  ] as const)("still pauses while locked with %j", (constraint) => {
    expect(allowsClaudeQuotaSampling({ ...host, ...constraint }, settings)).toBe(false);
  });
});
