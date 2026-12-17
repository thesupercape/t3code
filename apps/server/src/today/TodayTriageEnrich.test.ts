// oxlint-disable effecttsgo/node-builtin-import -- Temporary directory for isolated cache tests.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type { TodayEntry } from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import { detectExternalBlocker } from "./TodayConnect.ts";
import {
  applyTriageEnrichment,
  buildDeterministicEnrichment,
  computeEnrichmentVersionHash,
  extractOrChoicesFromQuestion,
  loadEnrichmentCache,
  runHaikuEnrichmentBatch,
  saveEnrichmentCache,
} from "./TodayTriageEnrich.ts";

function makeEntry(
  overrides: Omit<Partial<TodayEntry>, "triage"> & {
    triage?: Partial<NonNullable<TodayEntry["triage"]>>;
  },
): TodayEntry {
  const { triage, ...rest } = overrides;
  return {
    id: "connect:sample-1",
    area: "needs",
    machine: "Mavis",
    projectId: null,
    sectionId: null,
    client: "Sample Client LLC",
    title: "Should we use portal billing or direct ACH for invoice 2880?",
    detail: "The customer sent a billing portal invite for invoice 2880.",
    status: "ready for signoff",
    lastAt: "2026-12-16T18:00:00Z",
    nextAt: null,
    nextAction: "",
    destination: "Connect",
    chat: null,
    url: null,
    triage: {
      owner: "Christine",
      actingOwner: "Millie",
      clientCode: "SMP",
      priority: "normal",
      revision: "rev-1",
      threadId: "",
      fix: "Choose whether to accept portal billing or request direct ACH.",
      changes: "",
      unchecked: "Confirm payment rail before replying.",
      facts: [],
      question: "Should we use portal billing or direct ACH for invoice 2880?",
      ...triage,
    },
    ...rest,
  };
}

it("extracts one-tap choices from A-or-B decision questions without hardcoded names", () => {
  expect(
    extractOrChoicesFromQuestion("Should we use portal billing or direct ACH for invoice 2880?"),
  ).toEqual(["Use portal billing", "Use direct ACH"]);

  expect(
    extractOrChoicesFromQuestion(
      "Should the 2026 1099 list stay in Connect alone or also show status in the tax workspace?",
    ),
  ).toEqual(["Stay in Connect alone", "Also show status in the tax workspace"]);

  expect(extractOrChoicesFromQuestion("Should we send the cancellation notice by Jan 8?")).toEqual(
    [],
  );
});

it("detects external blockers so items blocked on someone else move to Waiting", () => {
  expect(
    detectExternalBlocker(
      "Should we review the $150,112.52 Dec 4 duplicate U.S. Bank opening entry with Mary before changing it?",
      "Review duplicate U.S. Bank opening entry with Mary",
    ),
  ).toBe("Mary");

  expect(
    detectExternalBlocker(
      "May Wanda recode Crosstown Roofers ($847.88) to Office repairs?",
      "Recode Crosstown Roofers",
    ),
  ).toBe("");

  expect(detectExternalBlocker("Waiting on Jordan to confirm the March estimate", "")).toBe(
    "Jordan",
  );

  expect(
    detectExternalBlocker("Review the duplicate opening entry with Mary Frost before any change."),
  ).toBe("Mary Frost");
});

it("produces Today-format summaries, one-tap answers, and 3 chat prompts deterministically", () => {
  const needsEntry = makeEntry({});
  const enriched = buildDeterministicEnrichment(needsEntry);
  expect(enriched.suggestedAnswers).toEqual(["Use portal billing", "Use direct ACH"]);
  expect(enriched.suggestedPrompts).toHaveLength(3);
  expect(enriched.whatWeThink).toContain("billing portal invite");
  expect(enriched.expectedNextSteps.length).toBeGreaterThan(20);

  const doneEntry = makeEntry({
    id: "connect:done-1",
    area: "done",
    title: "Monthly bank reconciliation email status",
    detail: "Four accounts reconciled through November.",
    triage: {
      owner: "Millie",
      outcome: "proved_done",
      changes: "Sent November reconciliation update.",
      unchecked: "",
      fix: "Watch for client reply on open items.",
      question: "",
    },
  });
  const doneEnriched = buildDeterministicEnrichment(doneEntry);
  expect(doneEnriched.whatHappened).toContain("Sent November reconciliation update");
  expect(doneEnriched.recommendedAction).toContain("Watch for client reply");
  expect(doneEnriched.whatsNext.length).toBeGreaterThan(5);
  expect(doneEnriched.expectedNextSteps).toContain("month-end close");
});

it("caches Haiku 5.5 enrichment per item version and reuses it without calling Haiku again", async () => {
  const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "triage-enrich-test-"));
  const cachePath = NodePath.join(tmpDir, "cache.json");
  try {
    const entry = makeEntry({ id: "connect:haiku-item" });
    const versionHash = computeEnrichmentVersionHash(entry);
    let calls = 0;

    const batchResults = await runHaikuEnrichmentBatch([{ entry, versionHash }], {
      run: async () => {
        calls += 1;
        return JSON.stringify({
          items: [
            {
              id: "connect:haiku-item",
              whatWeThink: "Customer invited us to a billing portal for invoice 2880.",
              whatHappened: "Received portal invitation.",
              recommendedAction: "Ask for direct ACH to keep fees at zero.",
              whatsNext: "Reply to customer with payment preference.",
              expectedNextSteps: "Once chosen, Millie replies and tracks invoice 2880 payment.",
              suggestedAnswers: ["Ask for direct ACH", "Accept portal billing", "Hold for now"],
              suggestedPrompts: [
                "Ask the customer for direct ACH details and update Connect.",
                "Check whether portal billing charges a fee before replying.",
                "Draft a short reply for my approval; do not send yet.",
              ],
            },
          ],
        });
      },
    });
    expect(calls).toBe(1);
    const saved = Object.fromEntries(batchResults);
    saveEnrichmentCache(saved, cachePath);

    // Reload and apply: exact same version hits Haiku cache cleanly.
    const reloaded = loadEnrichmentCache(cachePath);
    expect(reloaded["connect:haiku-item"]?.source).toBe("haiku");
    const applied = applyTriageEnrichment({ entries: [entry], triageAnswers: [] }, { cachePath });
    expect(applied.entries[0]?.triage?.suggestedAnswers).toEqual([
      "Ask for direct ACH",
      "Accept portal billing",
      "Hold for now",
    ]);
    expect(applied.entries[0]?.triage?.whatWeThink).toContain("billing portal");
    expect(applied.entries[0]?.triage?.suggestedPrompts).toHaveLength(3);

    // If item changes, versionHash changes so stale Haiku cache is NOT blindly reused.
    const changed = makeEntry({
      id: "connect:haiku-item",
      triage: { question: "Should we waive the late fee on invoice 2880?" },
    });
    expect(computeEnrichmentVersionHash(changed)).not.toBe(versionHash);
    const appliedChanged = applyTriageEnrichment(
      { entries: [changed], triageAnswers: [] },
      { cachePath },
    );
    expect(appliedChanged.entries[0]?.triage?.suggestedAnswers).toBeUndefined();
  } finally {
    NodeFS.rmSync(tmpDir, { recursive: true, force: true });
  }
});
