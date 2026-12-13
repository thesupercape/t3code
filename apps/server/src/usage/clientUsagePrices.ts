import { UsageDay } from "@t3tools/contracts";
import type { ModelRate } from "./usagePricing.ts";

// T3's cached LiteLLM standard USD rates per million tokens, excluding speed and long-context premiums.
export const ratesAsOf = UsageDay.make("2026-12-08");

function rate(input: number, output: number, read: number, write: number): ModelRate {
  return {
    inputCostPerToken: input / 1e6,
    outputCostPerToken: output / 1e6,
    cacheReadCostPerToken: read / 1e6,
    cacheCreationCostPerToken: write / 1e6,
  };
}

export const clientRates = new Map([
  ["gpt-6.2-astra", rate(8, 40, 0.4, 10)],
  ["gpt-6.2-sol", rate(2, 10, 0.1, 2.5)],
  ["gpt-6.1-sol", rate(2, 10, 0.1, 2.5)],
  ["gpt-5.6-luna", rate(0.2, 1.2, 0.02, 0.25)],
  ["claude-opus-5-5", rate(4, 20, 0.2, 5)],
  ["claude-opus-5", rate(5, 25, 0.5, 6.25)],
  ["claude-haiku-5-5", rate(0.1, 0.5, 0.01, 0.125)],
  ["claude-sonnet-5-5", rate(2, 10, 0.1, 2.5)],
  ["claude-sonnet-5", rate(2, 10, 0.2, 2.5)],
  ["gemini-4-neon", rate(3, 15, 0.15, 3)],
]);
