import { useMemo, useState } from "react";
import { Pressable, View } from "react-native";
import type {
  UsageRepeatedInputCatalogItem,
  UsageRepeatedInputConfidence,
  UsageRepeatedInputItem,
  UsageRepeatedInputPriceStatus,
  UsageRepeatedInputSourceKind,
  UsageRepeatedInputSummary,
  UsageRepeatedInputTokenAttribution,
  UsageRepeatedInputBreakdown,
} from "@t3tools/contracts";

import { AppText as Text, AppTextInput as TextInput } from "../../components/ui/AppText";
import { formatCount, formatTokens, formatUsd } from "@t3tools/shared/usageFormat";
import { SettingsSection } from "../settings/components/SettingsSection";

export type RepeatedInputSectionData = UsageRepeatedInputSummary;
export type Tokens = UsageRepeatedInputTokenAttribution;
export type RepeatedInputRow = {
  readonly id: string;
  readonly name: string;
  readonly kind: string;
  readonly sourceKind: UsageRepeatedInputSourceKind;
  readonly contentHash: string;
  readonly revisionHash: string | null;
  readonly byteLength: number | null;
  readonly tokenCount: number | null;
  readonly observed: boolean;
  readonly first: string | null;
  readonly last: string | null;
  readonly occurrences: number;
  readonly sessions: number;
  readonly turns: number;
  readonly confidenceLevel: string | null;
  readonly confidence: ReadonlyArray<{ readonly label: string; readonly count: number }>;
  readonly confidenceCounts: UsageRepeatedInputItem["confidenceCounts"];
  readonly direct: Tokens;
  readonly fullSessionTokens: Tokens;
  readonly models: ReadonlyArray<{
    readonly model: string;
    readonly directTokens: Tokens;
    readonly valueUsd: number | null;
    readonly priceStatus: UsageRepeatedInputPriceStatus;
    readonly occurrences: number;
  }>;
  readonly projectLabels: ReadonlyArray<string>;
  readonly estimatedApiCostUsd: number | null;
  readonly priceStatus: UsageRepeatedInputItem["modelCosts"][number]["priceStatus"];
};
type Group = {
  readonly label: string;
  readonly count: number;
  readonly tokens: number;
  readonly valueUsd: number | null;
  readonly priced: boolean;
};

export type RepeatedInputView = {
  readonly catalog: ReadonlyArray<RepeatedInputRow>;
  readonly catalogAvailable: boolean;
  readonly items: ReadonlyArray<RepeatedInputRow>;
  readonly itemCount: number;
  readonly catalogCount: number;
  readonly occurrences: number;
  readonly direct: Tokens;
  readonly valueUsd: number | null;
  readonly valuePriced: boolean;
  readonly sourceKinds: ReadonlyArray<Group>;
  readonly models: ReadonlyArray<Group>;
  readonly projects: ReadonlyArray<Group>;
  readonly dates: ReadonlyArray<Group>;
  readonly coverage: {
    readonly status: string | null;
    readonly gaps: ReadonlyArray<string>;
    readonly unknown: number | null;
  };
};

const SOURCE_LABELS: Record<UsageRepeatedInputSourceKind, string> = {
  skill: "Skills",
  instruction: "Instructions",
  developerBlock: "Developer blocks",
  toolOperation: "Tool operations",
};
const CONFIDENCE_LABELS: Record<UsageRepeatedInputConfidence, string> = {
  reference: "Reference only",
  likelyRead: "Likely read",
  confirmedPayload: "Confirmed payload",
};
const SOURCE_OPTIONS: readonly (UsageRepeatedInputSourceKind | "all")[] = [
  "all",
  "skill",
  "instruction",
  "developerBlock",
  "toolOperation",
];
const PAGE_SIZE = 12;

type RowSort = "name" | "recent" | "tokens" | "occurrences" | "value" | "size";
type RowStatus = "all" | "observed" | "never";

function emptyTokens(): Tokens {
  return { exact: 0, estimated: 0, cached: 0, cacheWrite: 0, unknown: 0 };
}

export function totalTokens(tokens: Tokens): number {
  return tokens.exact + tokens.estimated + tokens.cached + tokens.cacheWrite + tokens.unknown;
}

function addTokens(left: Tokens, right: Tokens): Tokens {
  return {
    exact: left.exact + right.exact,
    estimated: left.estimated + right.estimated,
    cached: left.cached + right.cached,
    cacheWrite: left.cacheWrite + right.cacheWrite,
    unknown: left.unknown + right.unknown,
  };
}

function projectLabel(row: UsageRepeatedInputBreakdown): string {
  return `${row.project ?? "Unknown project"} / ${row.environment ?? "Unknown environment"}`;
}

function sourceLabel(sourceKind: UsageRepeatedInputSourceKind): string {
  return SOURCE_LABELS[sourceKind];
}

function confidenceLabel(confidence: UsageRepeatedInputConfidence | null): string | null {
  return confidence === null ? null : CONFIDENCE_LABELS[confidence];
}

function rowKey(
  sourceKind: UsageRepeatedInputSourceKind,
  contentHash: string,
  revisionHash: string | null,
): string {
  return `${sourceKind}:${contentHash}:${revisionHash ?? ""}`;
}

function confidenceEntries(
  counts: UsageRepeatedInputItem["confidenceCounts"],
): ReadonlyArray<{ readonly label: string; readonly count: number }> {
  return (Object.keys(CONFIDENCE_LABELS) as UsageRepeatedInputConfidence[]).map((key) => ({
    label: CONFIDENCE_LABELS[key],
    count: counts[key],
  }));
}

function rowFromCatalog(item: UsageRepeatedInputCatalogItem): RepeatedInputRow {
  return {
    id: rowKey(item.sourceKind, item.contentHash, item.fileRevisionHash),
    name: item.displayName,
    kind: sourceLabel(item.sourceKind),
    sourceKind: item.sourceKind,
    contentHash: item.contentHash,
    revisionHash: item.fileRevisionHash,
    byteLength: item.byteLength,
    tokenCount: item.tokenCount,
    observed: item.observed,
    first: item.firstObservedAt,
    last: item.lastObservedAt,
    occurrences: item.occurrences,
    sessions: item.affectedSessions,
    turns: item.affectedTurns,
    confidenceLevel: confidenceLabel(item.confidence),
    confidence: confidenceEntries(item.confidenceCounts),
    confidenceCounts: item.confidenceCounts,
    direct: item.directTokens,
    fullSessionTokens: item.fullSessionInputTokens,
    models: item.modelCosts.map((model) => ({
      model: model.model,
      directTokens: model.directTokens,
      valueUsd: model.estimatedApiCostUsd,
      priceStatus: model.priceStatus,
      occurrences: model.occurrences,
    })),
    projectLabels: [...new Set(item.breakdowns.map(projectLabel))],
    estimatedApiCostUsd: item.estimatedApiCostUsd,
    priceStatus: item.priceStatus,
  };
}

function rowFromItem(item: UsageRepeatedInputItem): RepeatedInputRow {
  const estimatedApiCostUsd = item.modelCosts.reduce<number | null>(
    (sum, model) =>
      model.estimatedApiCostUsd === null ? sum : (sum ?? 0) + model.estimatedApiCostUsd,
    null,
  );
  const priceStatus = item.modelCosts.some((model) => model.priceStatus === "unpriced")
    ? "unpriced"
    : item.modelCosts.some((model) => model.priceStatus === "providerReported")
      ? "providerReported"
      : "estimated";
  return {
    id: rowKey(item.sourceKind, item.contentHash, item.fileRevisionHash),
    name: item.displayName,
    kind: sourceLabel(item.sourceKind),
    sourceKind: item.sourceKind,
    contentHash: item.contentHash,
    revisionHash: item.fileRevisionHash,
    byteLength: null,
    tokenCount: null,
    observed: true,
    first: item.firstObservedAt,
    last: item.lastObservedAt,
    occurrences: item.occurrences,
    sessions: item.affectedSessions,
    turns: item.affectedTurns,
    confidenceLevel: confidenceLabel(item.confidence),
    confidence: confidenceEntries(item.confidenceCounts),
    confidenceCounts: item.confidenceCounts,
    direct: item.directTokens,
    fullSessionTokens: item.fullSessionInputTokens,
    models: item.modelCosts.map((model) => ({
      model: model.model,
      directTokens: model.directTokens,
      valueUsd: model.estimatedApiCostUsd,
      priceStatus: model.priceStatus,
      occurrences: model.occurrences,
    })),
    projectLabels: [...new Set(item.breakdowns.map(projectLabel))],
    estimatedApiCostUsd,
    priceStatus,
  };
}

function grouped(
  rows: readonly UsageRepeatedInputBreakdown[],
  dimension: "source" | "model" | "project" | "date",
): Group[] {
  const result = new Map<string, Group>();
  for (const row of rows) {
    const key =
      dimension === "project"
        ? JSON.stringify([row.project, row.environment])
        : dimension === "model"
          ? JSON.stringify(row.model)
          : dimension === "source"
            ? row.sourceKind
            : JSON.stringify([row.sinceDay, row.untilDay]);
    const label =
      dimension === "source"
        ? sourceLabel(row.sourceKind)
        : dimension === "model"
          ? (row.model ?? "Unknown model")
          : dimension === "project"
            ? projectLabel(row)
            : row.sinceDay === row.untilDay
              ? row.sinceDay
              : `${row.sinceDay} to ${row.untilDay}`;
    const previous = result.get(key);
    const valueUsd = row.estimatedApiCostUsd;
    result.set(key, {
      label,
      count: (previous?.count ?? 0) + row.occurrences,
      tokens: (previous?.tokens ?? 0) + totalTokens(row.directTokens),
      valueUsd:
        valueUsd === null && (previous?.valueUsd ?? null) === null
          ? null
          : (previous?.valueUsd ?? 0) + (valueUsd ?? 0),
      priced: previous?.priced !== false && row.priceStatus !== "unpriced" && valueUsd !== null,
    });
  }
  return [...result.values()].sort((left, right) => right.tokens - left.tokens);
}

export function normalizeRepeatedInput(
  data?: UsageRepeatedInputSummary | null,
): RepeatedInputView | null {
  if (data == null) return null;
  const items = data.items.map(rowFromItem);
  const catalog = (data.catalog ?? []).map(rowFromCatalog);
  let direct = emptyTokens();
  let occurrences = 0;
  for (const item of items) {
    occurrences += item.occurrences;
    direct = addTokens(direct, item.direct);
  }
  return {
    catalog,
    catalogAvailable: data.catalog !== undefined,
    items,
    itemCount: items.length,
    catalogCount: catalog.length,
    occurrences,
    direct,
    valueUsd: data.estimatedApiCostUsd,
    valuePriced: data.priceStatus !== "unpriced" && data.estimatedApiCostUsd !== null,
    sourceKinds: grouped(data.totals, "source"),
    models: grouped(data.totals, "model"),
    projects: grouped(data.totals, "project"),
    dates: grouped(data.totals, "date"),
    coverage: {
      status: null,
      gaps: data.coverageGaps.map((gap) => `${gap.message} ${formatCount(gap.count)}`),
      unknown:
        data.coverageGaps
          .filter((gap) => gap.reason === "unattributed")
          .reduce((sum, gap) => sum + gap.count, 0) || null,
    },
  };
}

export function priceText(
  valueUsd: number | null,
  priceStatus: RepeatedInputRow["priceStatus"],
): string {
  if (valueUsd === null) return "Unpriced (price unavailable)";
  if (priceStatus === "unpriced") return `${formatUsd(valueUsd)} priced subtotal`;
  if (priceStatus === "providerReported") return `${formatUsd(valueUsd)} provider-reported`;
  return `${formatUsd(valueUsd)} estimated`;
}

export type RepeatedInputRowFilter = {
  readonly query?: string;
  readonly sourceKind?: UsageRepeatedInputSourceKind | "all";
  readonly status?: RowStatus;
  readonly confidence?: UsageRepeatedInputConfidence | "all";
  readonly sort?: RowSort;
};

export function filterRepeatedInputRows(
  rows: readonly RepeatedInputRow[],
  filter: RepeatedInputRowFilter = {},
): RepeatedInputRow[] {
  const query = filter.query?.trim().toLowerCase() ?? "";
  const sourceKind = filter.sourceKind ?? "all";
  const status = filter.status ?? "all";
  const confidence = filter.confidence ?? "all";
  const sort = filter.sort ?? "recent";
  return rows
    .filter((row) => {
      const searchText = [
        row.name,
        row.kind,
        row.contentHash,
        row.revisionHash ?? "",
        ...row.models.map((model) => model.model),
        ...row.projectLabels,
      ]
        .join("\n")
        .toLowerCase();
      return (
        (query === "" || searchText.includes(query)) &&
        (sourceKind === "all" || row.sourceKind === sourceKind) &&
        (status === "all" || (status === "observed" ? row.observed : !row.observed)) &&
        (confidence === "all" || row.confidenceCounts[confidence] > 0)
      );
    })
    .sort((left, right) => {
      if (sort === "name") {
        return (
          left.name.localeCompare(right.name) || left.contentHash.localeCompare(right.contentHash)
        );
      }
      if (sort === "size") {
        return (
          (right.byteLength ?? -1) - (left.byteLength ?? -1) || left.name.localeCompare(right.name)
        );
      }
      if (sort === "tokens") {
        return (
          totalTokens(right.direct) - totalTokens(left.direct) ||
          left.name.localeCompare(right.name)
        );
      }
      if (sort === "occurrences") {
        return right.occurrences - left.occurrences || left.name.localeCompare(right.name);
      }
      if (sort === "value") {
        return (
          (right.estimatedApiCostUsd ?? -1) - (left.estimatedApiCostUsd ?? -1) ||
          left.name.localeCompare(right.name)
        );
      }
      return (
        (right.last ?? "").localeCompare(left.last ?? "") || left.name.localeCompare(right.name)
      );
    });
}

export function paginateRepeatedInputRows<T>(
  rows: readonly T[],
  page: number,
  pageSize = PAGE_SIZE,
): { readonly page: number; readonly pageCount: number; readonly items: readonly T[] } {
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize));
  const currentPage = Math.min(Math.max(0, page), pageCount - 1);
  return {
    page: currentPage,
    pageCount,
    items: rows.slice(currentPage * pageSize, (currentPage + 1) * pageSize),
  };
}

const SPECIAL_MOBILE_SKILL_NAMES: Record<string, string> = {
  codexdeck: "CodexDeck",
  "agents.md": "Workroom Rules (AGENTS.md)",
  "claude.md": "Assistant Rules (CLAUDE.md)",
  "mouse-free-computer-use": "Mouse-Free Computer Use",
  "collect-with-christine": "Collect with Christine",
};

const MOBILE_ACRONYMS = new Set([
  "ai",
  "ap",
  "api",
  "ar",
  "be",
  "cli",
  "css",
  "csv",
  "dd",
  "eom",
  "fci",
  "gl",
  "ht",
  "hta",
  "html",
  "ita",
  "mcp",
  "mfa",
  "pdf",
  "pr",
  "qbo",
  "rsq",
  "ssh",
  "ui",
  "url",
]);

const MOBILE_MINOR_WORDS = new Set([
  "a",
  "an",
  "and",
  "by",
  "for",
  "in",
  "of",
  "on",
  "or",
  "the",
  "to",
  "with",
]);

function formatMobileSkillTitle(name: string): string {
  const cleaned = name.trim().replace(/^\.system\//i, "");
  const special = SPECIAL_MOBILE_SKILL_NAMES[cleaned.toLowerCase()];
  if (special !== undefined) return special;
  if (cleaned.includes(" ") && /[A-Z]/.test(cleaned) && !cleaned.includes("_")) return cleaned;
  return cleaned
    .split(/[-_\s]+/)
    .filter((part) => part.length > 0)
    .map((part, index) => {
      const lower = part.toLowerCase();
      if (MOBILE_ACRONYMS.has(lower)) return lower.toUpperCase();
      if (index > 0 && MOBILE_MINOR_WORDS.has(lower)) return lower;
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join(" ");
}

function formatMobileBytes(bytes: number | null): string | null {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return null;
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  return kb < 1024
    ? `${kb.toFixed(kb >= 100 ? 0 : 1).replace(/\.0$/, "")} KB`
    : `${(kb / 1024).toFixed(1).replace(/\.0$/, "")} MB`;
}

function displayDate(value: string | null): string {
  if (value === null) return "Not used in this period";
  const date = new Date(value);
  return Number.isNaN(date.valueOf())
    ? value
    : new Intl.DateTimeFormat("en-US", {
        month: "short",
        day: "numeric",
        year: "numeric",
      }).format(date);
}

function TokenRow({ tokens }: { readonly tokens: Tokens }) {
  return (
    <View className="flex-row flex-wrap gap-y-2">
      {(
        [
          ["Exact", tokens.exact],
          ["Estimated", tokens.estimated],
          ["Cached", tokens.cached],
          ["Cache-write", tokens.cacheWrite],
          ["Unknown", tokens.unknown],
        ] as const
      ).map(([label, count]) => (
        <View key={label} className="w-1/2">
          <Text className="text-xs text-foreground-tertiary">{label}</Text>
          <Text className="text-sm tabular-nums text-foreground">{formatTokens(count)}</Text>
        </View>
      ))}
    </View>
  );
}

function FilterChip(props: {
  readonly label: string;
  readonly selected: boolean;
  readonly onPress: () => void;
  readonly accessibilityLabel?: string;
}) {
  return (
    <Pressable
      accessibilityLabel={props.accessibilityLabel ?? props.label}
      accessibilityRole="button"
      accessibilityState={{ selected: props.selected }}
      onPress={props.onPress}
      className={
        props.selected
          ? "min-h-10 justify-center rounded-full bg-subtle-strong px-3"
          : "min-h-10 justify-center rounded-full border border-subtle px-3"
      }
    >
      <Text
        className={
          props.selected
            ? "text-xs font-t3-medium text-foreground"
            : "text-xs text-foreground-muted"
        }
      >
        {props.label}
      </Text>
    </Pressable>
  );
}

function RowCard({ row }: { readonly row: RepeatedInputRow }) {
  const [expanded, setExpanded] = useState(false);
  const [showTechnical, setShowTechnical] = useState(false);
  const title = formatMobileSkillTitle(row.name);
  const guideSize = formatMobileBytes(row.byteLength);
  const meta = [
    row.observed ? `Last used ${displayDate(row.last)}` : "Not used in this period",
    row.sessions > 0
      ? `${formatCount(row.sessions)} ${row.sessions === 1 ? "chat" : "chats"}`
      : null,
    guideSize,
  ]
    .filter((part): part is string => part !== null)
    .join(" · ");

  return (
    <View className="border-t border-border-subtle px-4 py-3">
      <Pressable
        accessibilityLabel={`Details for ${title}`}
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        onPress={() => setExpanded((current) => !current)}
      >
        <View className="flex-row items-start gap-3">
          <View className="min-w-0 flex-1 gap-0.5">
            <Text className="text-base text-foreground" numberOfLines={1}>
              {title}
            </Text>
            <Text className="text-xs text-foreground-muted" numberOfLines={1}>
              {meta}
            </Text>
          </View>
          <View className="items-end gap-0.5">
            <Text className="text-xs tabular-nums text-foreground">
              {row.observed ? `${formatCount(row.occurrences)}×` : "-"}
            </Text>
            <Text className="text-xs text-foreground-tertiary">
              {expanded ? "Hide" : "Details"}
            </Text>
          </View>
        </View>
      </Pressable>
      {expanded ? (
        <View className="mt-3 gap-3 rounded-2xl bg-subtle p-3">
          <View className="flex-row flex-wrap gap-y-2">
            <View className="w-1/2">
              <Text className="text-xs text-foreground-muted">Times used</Text>
              <Text className="text-sm tabular-nums text-foreground">
                {formatCount(row.occurrences)}
              </Text>
            </View>
            <View className="w-1/2">
              <Text className="text-xs text-foreground-muted">Chats</Text>
              <Text className="text-sm tabular-nums text-foreground">
                {formatCount(row.sessions)}
              </Text>
            </View>
            <View className="w-1/2">
              <Text className="text-xs text-foreground-muted">Last used</Text>
              <Text className="text-sm text-foreground">{displayDate(row.last)}</Text>
            </View>
            <View className="w-1/2">
              <Text className="text-xs text-foreground-muted">Guide size</Text>
              <Text className="text-sm tabular-nums text-foreground">{guideSize ?? "-"}</Text>
            </View>
          </View>
          {row.projectLabels.length > 0 ? (
            <View className="gap-1">
              <Text className="text-xs font-t3-medium text-foreground">Used in</Text>
              {row.projectLabels.map((label) => (
                <Text key={label} className="text-xs text-foreground-muted" numberOfLines={2}>
                  {label}
                </Text>
              ))}
            </View>
          ) : null}
          <Pressable
            accessibilityRole="button"
            onPress={() => setShowTechnical((current) => !current)}
            className="min-h-10 justify-center self-start"
          >
            <Text className="text-xs text-foreground-muted">
              {showTechnical ? "Hide technical details" : "Show technical details"}
            </Text>
          </Pressable>
          {showTechnical ? (
            <View className="gap-3 border-t border-border-subtle pt-3">
              <View className="gap-1">
                <Text className="text-xs text-foreground-muted">Content hash</Text>
                <Text className="font-mono text-xs text-foreground" selectable>
                  {row.contentHash}
                </Text>
                <Text className="text-xs text-foreground-muted">File revision</Text>
                <Text className="font-mono text-xs text-foreground" selectable>
                  {row.revisionHash ?? "Unavailable"}
                </Text>
              </View>
              <View className="gap-1">
                <Text className="text-xs font-t3-medium text-foreground">Direct input tokens</Text>
                <TokenRow tokens={row.direct} />
              </View>
              {row.models.length > 0 ? (
                <View className="gap-1">
                  <Text className="text-xs font-t3-medium text-foreground">By model</Text>
                  {row.models.map((model) => (
                    <View key={model.model} className="flex-row items-start justify-between gap-2">
                      <Text
                        className="min-w-0 flex-1 text-xs text-foreground-muted"
                        numberOfLines={1}
                      >
                        {model.model}
                      </Text>
                      <Text className="text-xs tabular-nums text-foreground">
                        {priceText(model.valueUsd, model.priceStatus)}
                      </Text>
                    </View>
                  ))}
                </View>
              ) : null}
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function GroupList({
  title,
  groups,
}: {
  readonly title: string;
  readonly groups: readonly Group[];
}) {
  if (groups.length === 0) return null;
  return (
    <View className="gap-2 border-t border-border-subtle pt-3">
      <Text className="text-xs font-t3-medium text-foreground-muted">{title}</Text>
      {groups.slice(0, 20).map((entry) => (
        <View key={`${title}:${entry.label}`} className="flex-row items-center gap-2">
          <Text className="min-w-0 flex-1 text-sm text-foreground" numberOfLines={1}>
            {entry.label}
          </Text>
          <Text className="text-xs tabular-nums text-foreground-muted">
            {formatCount(entry.count)}
          </Text>
          <Text className="text-xs tabular-nums text-foreground-muted">
            {formatTokens(entry.tokens)}
          </Text>
          <Text className="text-xs tabular-nums text-foreground">
            {priceText(entry.valueUsd, entry.priced ? "estimated" : "unpriced")}
          </Text>
        </View>
      ))}
      {groups.length > 20 ? (
        <Text className="text-xs text-foreground-tertiary">
          Showing the first 20 groups. Totals include all groups.
        </Text>
      ) : null}
    </View>
  );
}

function RepeatedInputList({
  title,
  description,
  rows,
  catalog,
}: {
  readonly title: string;
  readonly description: string;
  readonly rows: readonly RepeatedInputRow[];
  readonly catalog: boolean;
}) {
  const [query, setQuery] = useState("");
  const [sourceKind, setSourceKind] = useState<UsageRepeatedInputSourceKind | "all">("all");
  const [status, setStatus] = useState<RowStatus>("all");
  const [confidence, setConfidence] = useState<UsageRepeatedInputConfidence | "all">("all");
  const [sort, setSort] = useState<RowSort>("occurrences");
  const [page, setPage] = useState(0);
  const filtered = useMemo(
    () =>
      filterRepeatedInputRows(rows, {
        query,
        sourceKind: catalog ? "skill" : sourceKind,
        status: catalog ? status : "all",
        confidence,
        sort,
      }),
    [catalog, confidence, query, rows, sort, sourceKind, status],
  );
  const paged = paginateRepeatedInputRows(filtered, page);
  const first = filtered.length === 0 ? 0 : paged.page * PAGE_SIZE + 1;
  const last = Math.min((paged.page + 1) * PAGE_SIZE, filtered.length);
  const sourceOptions = catalog ? (["all"] as const) : SOURCE_OPTIONS;
  const hasFilters =
    query.length > 0 ||
    sourceKind !== "all" ||
    status !== "all" ||
    confidence !== "all" ||
    sort !== "occurrences";
  const clearFilters = () => {
    setQuery("");
    setSourceKind("all");
    setStatus("all");
    setConfidence("all");
    setSort("occurrences");
    setPage(0);
  };
  return (
    <View className="gap-3 border-t border-border-subtle pt-4">
      <View className="gap-1">
        <View className="flex-row items-center justify-between gap-2">
          <Text className="text-base font-t3-medium text-foreground">
            {title} ({formatCount(rows.length)})
          </Text>
          <Text className="text-xs text-foreground-muted">{catalog ? "Installed" : "History"}</Text>
        </View>
        <Text className="text-xs leading-5 text-foreground-muted">{description}</Text>
      </View>
      <TextInput
        accessibilityLabel={catalog ? "Search your skills" : "Search other guides"}
        autoCapitalize="none"
        autoCorrect={false}
        onChangeText={(value) => {
          setQuery(value);
          setPage(0);
        }}
        placeholder={catalog ? "Find a skill..." : "Find a guide..."}
        value={query}
      />
      <View className="gap-2">
        <Text className="text-xs text-foreground-muted">{catalog ? "Status" : "Category"}</Text>
        <View className="flex-row flex-wrap gap-2">
          {sourceOptions.map((option) => (
            <FilterChip
              key={option}
              label={option === "all" ? (catalog ? "All" : "All categories") : sourceLabel(option)}
              selected={catalog ? status === "all" && option === "all" : sourceKind === option}
              onPress={() => {
                if (catalog) {
                  setStatus("all");
                  setPage(0);
                  return;
                }
                setSourceKind(option);
                setPage(0);
              }}
            />
          ))}
          {catalog
            ? (
                [
                  ["observed", "Used"],
                  ["never", "Not used"],
                ] as const
              ).map(([value, label]) => (
                <FilterChip
                  key={value}
                  label={label}
                  selected={status === value}
                  onPress={() => {
                    setStatus(value);
                    setPage(0);
                  }}
                />
              ))
            : null}
        </View>
      </View>
      <View className="gap-2">
        <Text className="text-xs text-foreground-muted">Sort</Text>
        <View className="flex-row flex-wrap gap-2">
          {(catalog
            ? ([
                ["occurrences", "Most used"],
                ["recent", "Recently used"],
                ["name", "Name"],
                ["size", "Guide size"],
              ] as const)
            : ([
                ["occurrences", "Most used"],
                ["recent", "Recently used"],
                ["name", "Name"],
                ["value", "Estimated value"],
              ] as const)
          ).map(([value, label]) => (
            <FilterChip
              key={value}
              label={label}
              selected={sort === value}
              onPress={() => {
                setSort(value);
                setPage(0);
              }}
            />
          ))}
        </View>
      </View>
      {hasFilters ? (
        <Pressable
          accessibilityRole="button"
          onPress={clearFilters}
          className="min-h-10 justify-center self-start"
        >
          <Text className="text-xs text-foreground-muted">Clear filters</Text>
        </Pressable>
      ) : null}
      <Text className="text-[11px] leading-4 text-foreground-tertiary">
        Evidence filters match any observation. Totals remain for the complete selected period.
      </Text>
      {filtered.length === 0 ? (
        <Text className="py-4 text-sm text-foreground-muted">
          {rows.length === 0
            ? catalog
              ? "No current skill revisions were reported."
              : "No observed repeated input was confirmed in this period."
            : catalog
              ? "No current skills match these filters."
              : "No historical observations match these filters."}
        </Text>
      ) : (
        <View className="overflow-hidden rounded-2xl border border-border-subtle">
          {paged.items.map((row) => (
            <RowCard key={row.id} row={row} />
          ))}
        </View>
      )}
      {filtered.length > 0 ? (
        <View className="flex-row items-center justify-between gap-2">
          <Pressable
            accessibilityLabel={`Previous ${catalog ? "skills" : "history"}`}
            accessibilityRole="button"
            accessibilityState={{ disabled: paged.page === 0 }}
            disabled={paged.page === 0}
            onPress={() => setPage((current) => Math.max(0, current - 1))}
            className="min-h-10 justify-center px-2"
          >
            <Text className="text-xs text-foreground-muted">Previous</Text>
          </Pressable>
          <Text className="text-xs tabular-nums text-foreground-muted">
            {first}–{last} of {formatCount(filtered.length)}
          </Text>
          <Pressable
            accessibilityLabel={`Next ${catalog ? "skills" : "history"}`}
            accessibilityRole="button"
            accessibilityState={{ disabled: paged.page >= paged.pageCount - 1 }}
            disabled={paged.page >= paged.pageCount - 1}
            onPress={() => setPage((current) => Math.min(paged.pageCount - 1, current + 1))}
            className="min-h-10 justify-center px-2"
          >
            <Text className="text-xs text-foreground-muted">Next</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

export function RepeatedInputSection({
  data,
}: {
  readonly data?: RepeatedInputSectionData | null;
}) {
  const [showDiagnostics, setShowDiagnostics] = useState(false);
  const view = useMemo(() => normalizeRepeatedInput(data), [data]);
  if (!view) return null;
  const directTotal = totalTokens(view.direct);
  const catalogIds = new Set(view.catalog.map((row) => row.id));
  const extraItems = view.catalogAvailable
    ? view.items.filter((row) => !catalogIds.has(row.id))
    : view.items;
  const activeSkills = view.catalogAvailable
    ? view.catalog.filter((row) => row.observed).length
    : view.itemCount;

  return (
    <View className="gap-5">
      <SettingsSection title="Overview">
        <View className="gap-4 p-4">
          <View className="flex-row flex-wrap gap-y-3">
            <View className="w-1/2">
              <Text className="text-xs text-foreground-muted">
                {view.catalogAvailable ? "Active skills" : "Active guides"}
              </Text>
              <Text className="text-xl tabular-nums text-foreground">
                {view.catalogAvailable
                  ? `${formatCount(activeSkills)} of ${formatCount(view.catalogCount)}`
                  : formatCount(activeSkills)}
              </Text>
            </View>
            <View className="w-1/2">
              <Text className="text-xs text-foreground-muted">Times used</Text>
              <Text className="text-xl tabular-nums text-foreground">
                {formatCount(view.occurrences)}
              </Text>
            </View>
            {directTotal > 0 ? (
              <View className="w-1/2">
                <Text className="text-xs text-foreground-muted">Guide input read</Text>
                <Text className="text-xl tabular-nums text-foreground">
                  {formatTokens(directTotal)}
                </Text>
              </View>
            ) : null}
            <View className="w-1/2">
              <Text className="text-xs text-foreground-muted">Estimated value</Text>
              <Text className="text-xl tabular-nums text-foreground">
                {view.valueUsd === null ? "-" : formatUsd(view.valueUsd)}
              </Text>
            </View>
          </View>
          {view.valueUsd !== null ? (
            <Text className="text-xs text-foreground-tertiary">
              Estimated value is for comparison only, not a separate charge on your plan.
              {!view.valuePriced
                ? " Some models aren't priced yet, so this is a partial total."
                : ""}
            </Text>
          ) : null}
        </View>
      </SettingsSection>

      {view.catalogAvailable ? (
        <SettingsSection title="Your skills">
          <View className="px-4">
            <RepeatedInputList
              catalog
              description="Tap any skill to see when and where your assistants used it."
              rows={view.catalog}
              title="Installed skills"
            />
          </View>
        </SettingsSection>
      ) : null}

      {view.sourceKinds.length > 0 ||
      view.projects.length > 0 ||
      view.models.length > 0 ||
      view.dates.length > 0 ? (
        <SettingsSection title="Usage breakdown">
          <View className="gap-4 px-4 pb-4 pt-2">
            <GroupList title="By category" groups={view.sourceKinds} />
            <GroupList title="By workspace" groups={view.projects} />
            <GroupList title="By model" groups={view.models} />
            <GroupList title="By date" groups={view.dates} />
          </View>
        </SettingsSection>
      ) : null}

      {extraItems.length > 0 ? (
        <SettingsSection
          title={view.catalogAvailable ? "Other guides & earlier versions" : "Skills & guides"}
        >
          <View className="px-4">
            <RepeatedInputList
              catalog={false}
              description="Workroom rules, repeated instructions, and earlier versions used in this period."
              rows={extraItems}
              title={view.catalogAvailable ? "Other guides" : "Observed guides"}
            />
          </View>
        </SettingsSection>
      ) : null}

      <View className="px-1">
        <Pressable
          accessibilityRole="button"
          onPress={() => setShowDiagnostics((current) => !current)}
          className="min-h-10 justify-center self-start"
        >
          <Text className="text-xs text-foreground-muted">
            {showDiagnostics ? "Hide technical details" : "Show technical details"}
          </Text>
        </Pressable>
        {showDiagnostics ? (
          <View className="mt-2 gap-3 rounded-2xl bg-card p-4">
            <View className="gap-1">
              <Text className="text-xs font-t3-medium text-foreground">
                Direct token attribution
              </Text>
              <TokenRow tokens={view.direct} />
            </View>
            {view.coverage.gaps.length > 0 ? (
              <View className="gap-1 border-t border-border-subtle pt-3">
                <Text className="text-xs font-t3-medium text-foreground">Coverage notes</Text>
                {view.coverage.unknown !== null ? (
                  <Text className="text-xs text-foreground-muted">
                    {formatCount(view.coverage.unknown)} unresolved attribution units.
                  </Text>
                ) : null}
                {view.coverage.gaps.map((gap) => (
                  <Text key={gap} className="text-xs text-foreground-muted">
                    {gap}
                  </Text>
                ))}
              </View>
            ) : null}
          </View>
        ) : null}
      </View>
    </View>
  );
}
