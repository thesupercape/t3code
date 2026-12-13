import {
  type ClientUsageInput,
  type ClientUsageReport,
  type ClientUsageRow,
  type ClientUsageSection,
  type ServerProviderAuth,
  TurnTokenUsage,
  UsageReadError,
} from "@t3tools/contracts";
import { clientUsageMonth, customClientUsageWindow } from "@t3tools/shared/clientUsage";
import { readOnly } from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { clientRates, ratesAsOf } from "./clientUsagePrices.ts";
import { priceUsage } from "./usagePricing.ts";
import { promptUsageTimeBounds } from "./usagePromptReport.ts";

export class ClientUsage extends Context.Service<
  ClientUsage,
  {
    readonly read: (input: ClientUsageInput) => Effect.Effect<ClientUsageReport, UsageReadError>;
    readonly month: (
      month: string,
      sectionId: string,
      projectId?: string,
    ) => Effect.Effect<ClientUsageReport | null, UsageReadError>;
  }
>()("t3/usage/ClientUsage") {}

function billingFor(auth: ServerProviderAuth): ClientUsageRow["billing"] {
  if (auth.status !== "authenticated") return "Unknown";
  const kind = auth.type?.toLowerCase().replace(/[ _-]/g, "") ?? "";
  if (["apikey", "geminiapikey", "openaiapikey"].includes(kind)) return "API key";
  if (
    /^(chatgpt|oauthpersonal|oauthbusiness|claudeai|(?:claude)?(?:max(?:5x|20x)?|pro|teams?|enterprise|free)(?:plan|subscription)?)$/.test(
      kind,
    )
  )
    return "Plan";
  return "Unknown";
}

function accumulator() {
  const chats = new Set<string>();
  let tokens = 0,
    cost = 0,
    incompleteTurns = 0,
    unpricedTokens = 0;
  return {
    add(thread: string, count: number, usd: number | null, incomplete: boolean) {
      chats.add(thread);
      tokens += count;
      if (usd === null) unpricedTokens += count;
      else cost += usd;
      if (incomplete) incompleteTurns++;
    },
    totals: () => ({
      tokens,
      chatCount: chats.size,
      incompleteTurns,
      unpricedTokens,
      estimatedCostUsd: tokens > 0 && tokens === unpricedTokens ? null : cost,
    }),
  };
}

function sectionRollup(projectId: string | null, sectionId: string | null, client: string) {
  const total = accumulator();
  const rows = new Map<
    string,
    ReturnType<typeof accumulator> & Pick<ClientUsageRow, "provider" | "model" | "billing">
  >();
  return {
    add(
      thread: string,
      provider: string,
      model: string,
      billing: ClientUsageRow["billing"],
      tokens: number,
      cost: number | null,
      incomplete: boolean,
    ) {
      const key = JSON.stringify([provider, model, billing]);
      let row = rows.get(key);
      if (!row) {
        row = { provider, model, billing, ...accumulator() };
        rows.set(key, row);
      }
      row.add(thread, tokens, cost, incomplete);
      total.add(thread, tokens, cost, incomplete);
    },
    result: (): ClientUsageSection => ({
      projectId,
      sectionId,
      clientName: client,
      ...total.totals(),
      rows: [...rows.values()]
        .map(({ provider, model, billing, totals }) => ({ provider, model, billing, ...totals() }))
        .sort((a, b) => a.billing.localeCompare(b.billing) || b.tokens - a.tokens),
    }),
  };
}

const decodeUsage = Schema.decodeUnknownOption(Schema.fromJsonString(TurnTokenUsage));
const keyForSection = (projectId: string, sectionId: string | null) =>
  JSON.stringify([projectId, sectionId]);

const invalidWindow = new UsageReadError({
  reason: "invalidWindow",
  detail: "Choose a valid Central date range.",
});
const readFailure = () =>
  new UsageReadError({ reason: "scanFailed", detail: "Client usage could not be read." });
const timeZone = "America/Chicago";

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const registry = yield* ProviderRegistry.ProviderRegistry;
  const read = Effect.fn("ClientUsage.read")(function* (input: ClientUsageInput) {
    if (!customClientUsageWindow(input.sinceDay, input.untilDay)) return yield* invalidWindow;
    const { sinceTime, untilTime } = promptUsageTimeBounds({ ...input, timeZone });
    const billing = new Map<string, ClientUsageRow["billing"]>();
    for (const provider of yield* registry.getProviders)
      billing.set(provider.instanceId, billingFor(provider.auth));
    const sections = new Map<string, ReturnType<typeof sectionRollup>>();
    const projects = yield* sql<{ projectId: string; sectionId: string; client: string }>`
      SELECT p.project_id AS projectId, json_extract(s.value,'$.id') AS sectionId,
        json_extract(s.value,'$.name') AS client
      FROM projection_projects p, json_each(p.sections_json) s
      WHERE p.project_id > '' AND p.deleted_at IS NULL
    `.pipe(readOnly, Effect.mapError(readFailure));
    for (const { projectId, sectionId, client } of projects) {
      sections.set(
        keyForSection(projectId, sectionId),
        sectionRollup(projectId, sectionId, client),
      );
    }
    const unassigned = sectionRollup(null, null, "No client");
    sections.set("", unassigned);
    const turns = yield* sql<{
      thread: string;
      projectId: string;
      sectionId: string | null;
      driver: string;
      instance: string;
      model: string | null;
      usage: string | null;
    }>`
      SELECT v.thread_id AS thread, p.driver, p.provider_instance_id AS instance,
        coalesce(root.project_id, t.project_id) AS projectId,
        coalesce(json_extract(root.payload_json,'$.sectionId'),
          json_extract(t.payload_json,'$.sectionId')) AS sectionId,
        coalesce(json_extract(v.payload_json,'$.model'),
          json_extract(r.payload_json,'$.modelSelection.model'),
          json_extract(t.payload_json,'$.modelSelection.model')) AS model,
        json_extract(v.payload_json,'$.turnTokenUsage') AS usage
      FROM orchestration_v2_projection_provider_turns v INDEXED BY orchestration_v2_provider_turns_usage_idx
      JOIN orchestration_v2_projection_provider_threads p ON p.provider_thread_id = v.provider_thread_id
      JOIN orchestration_v2_projection_threads t ON t.thread_id = v.thread_id
      LEFT JOIN orchestration_v2_projection_threads root ON root.thread_id =
        coalesce(json_extract(t.payload_json,'$.lineage.rootThreadId'),json_extract(t.payload_json,'$.lineage.parentThreadId'))
      LEFT JOIN orchestration_v2_projection_run_attempts a ON a.attempt_id = v.run_attempt_id
      LEFT JOIN orchestration_v2_projection_runs r ON r.run_id = a.run_id
      WHERE v.started_at >= ${sinceTime} AND v.started_at < ${untilTime}
    `.pipe(readOnly, Effect.mapError(readFailure));

    for (const turn of turns) {
      const client = sections.get(keyForSection(turn.projectId, turn.sectionId)) ?? unassigned;
      const provider =
        turn.driver === "claudeAgent"
          ? "Claude"
          : turn.driver === "codex"
            ? "Codex"
            : turn.driver === "antigravity"
              ? "Antigravity"
              : turn.driver;
      const method = billing.get(turn.instance) ?? "Unknown";
      const usage = Option.getOrUndefined(decodeUsage(turn.usage));
      const model = usage?.models?.length === 1 ? usage.models[0]! : (turn.model ?? "Unknown");
      const inputTokens = usage?.inputTokens ?? 0;
      const outputTokens = usage?.outputTokens ?? 0;
      const cachedInputTokens = Math.min(inputTokens, usage?.cachedInputTokens ?? 0);
      const cacheCreationTokens = Math.min(
        inputTokens - cachedInputTokens,
        usage?.cacheCreationTokens ?? 0,
      );
      const price = priceUsage(
        clientRates,
        model.replace(/-(?:low|medium|high)$/, ""),
        {
          uncachedInputTokens: inputTokens - cachedInputTokens - cacheCreationTokens,
          cachedInputTokens,
          cacheCreationTokens,
          outputTokens,
          reasoningTokens: usage?.reasoningTokens ?? 0,
        },
        null,
      );
      client.add(
        turn.thread,
        provider,
        model,
        method,
        inputTokens + outputTokens,
        price.costSource === "unpriced" ? null : price.costUsd,
        usage?.usageStatus !== "complete",
      );
      // Claude reports additional internal helper/compaction tokens without a model or cache split.
      const extra = usage?.otherUsage;
      if (extra && extra.inputTokens + extra.outputTokens > 0) {
        client.add(
          turn.thread,
          provider,
          "Helper / compaction",
          method,
          extra.inputTokens + extra.outputTokens,
          null,
          false,
        );
      }
    }
    return {
      ...input,
      timeZone,
      ratesAsOf,
      billingSource: "current-provider-login",
      sections: [...sections.values()]
        .map((section) => section.result())
        .sort((a, b) => b.tokens - a.tokens || a.clientName.localeCompare(b.clientName)),
    } satisfies ClientUsageReport;
  });
  const month = Effect.fn("ClientUsage.month")(function* (
    value: string,
    sectionId: string,
    projectId?: string,
  ) {
    const input = clientUsageMonth(value);
    if (!input || !sectionId) return yield* invalidWindow;
    const report = yield* read(input);
    const sections = report.sections.filter(
      (s) =>
        (s.sectionId ?? "no-client") === sectionId && (!projectId || s.projectId === projectId),
    );
    return sections.length === 1 ? { ...report, sections } : null;
  });
  return ClientUsage.of({ read, month });
});

export const layer = Layer.effect(ClientUsage, make);
