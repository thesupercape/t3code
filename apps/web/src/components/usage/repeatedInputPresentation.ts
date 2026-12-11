import type {
  UsageRepeatedInputBreakdown,
  UsageRepeatedInputCatalogItem,
  UsageRepeatedInputItem,
  UsageRepeatedInputSourceKind,
  UsageRepeatedInputTokenAttribution,
} from "@t3tools/contracts";

export const SOURCE_LABELS: Record<UsageRepeatedInputSourceKind, string> = {
  skill: "Skills",
  instruction: "Workroom guides",
  developerBlock: "System instructions",
  toolOperation: "Tool steps",
};

export const CONFIDENCE_LABELS = {
  confirmedPayload: "Confirmed read",
  likelyRead: "Likely read",
  reference: "Mentioned only",
} as const;

export const TOKEN_SEGMENTS = [
  { key: "exact", label: "Exact", color: "bg-orla" },
  { key: "estimated", label: "Estimated", color: "bg-orla-ink" },
  { key: "cached", label: "Cached", color: "bg-orla-glow" },
  { key: "cacheWrite", label: "Cache-write", color: "bg-primary" },
  { key: "unknown", label: "Unknown", color: "bg-muted-foreground" },
] as const;

const SPECIAL_SKILL_NAMES: Record<string, string> = {
  codexdeck: "CodexDeck",
  "agents.md": "Workroom Rules (AGENTS.md)",
  "claude.md": "Assistant Rules (CLAUDE.md)",
  "instructions.md": "Workspace Instructions",
  "instruction.md": "Workspace Instructions",
  "mouse-free-computer-use": "Mouse-Free Computer Use",
  "collect-with-christine": "Collect with Christine",
};

const ACRONYMS = new Set([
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
  "stt",
  "tts",
  "ui",
  "url",
]);

const MINOR_WORDS = new Set([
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

const BUILT_IN_DEVELOPER_SKILLS = new Set([
  "create-statusline",
  "frontend-design",
  "openai-docs",
  "review-agent",
  "skill-creator",
  "skill-installer",
]);

export type ComparisonDimension = "source" | "model" | "project" | "time";
export type ComparisonMetric = "tokens" | "value" | "occurrences";
export type ComparisonGroup = {
  key: string;
  label: string;
  tokens: UsageRepeatedInputTokenAttribution;
  occurrences: number;
  value: number | null;
  incomplete: boolean;
  sinceDay: string;
  untilDay: string;
};

export const emptyTokens = (): UsageRepeatedInputTokenAttribution => ({
  exact: 0,
  estimated: 0,
  cached: 0,
  cacheWrite: 0,
  unknown: 0,
});

export function totalTokens(tokens: UsageRepeatedInputTokenAttribution): number {
  return tokens.exact + tokens.estimated + tokens.cached + tokens.cacheWrite + tokens.unknown;
}

export function addTokens(
  left: UsageRepeatedInputTokenAttribution,
  right: UsageRepeatedInputTokenAttribution,
): UsageRepeatedInputTokenAttribution {
  return {
    exact: left.exact + right.exact,
    estimated: left.estimated + right.estimated,
    cached: left.cached + right.cached,
    cacheWrite: left.cacheWrite + right.cacheWrite,
    unknown: left.unknown + right.unknown,
  };
}

export function formatSkillTitle(displayName: string): string {
  const trimmed = displayName.trim();
  if (trimmed.length === 0) return displayName;
  const cleaned = trimmed.replace(/^\.system\//i, "");
  const lower = cleaned.toLowerCase();
  const special = SPECIAL_SKILL_NAMES[lower];
  if (special !== undefined) return special;

  // Preserve names that are already formatted with spaces and uppercase letters (e.g. "Skill 35").
  if (cleaned.includes(" ") && /[A-Z]/.test(cleaned) && !cleaned.includes("_")) {
    return cleaned;
  }

  const parts = cleaned.split(/[-_\s]+/).filter((part) => part.length > 0);
  if (parts.length === 0) return cleaned;
  return parts
    .map((part, index) => {
      const partLower = part.toLowerCase();
      if (ACRONYMS.has(partLower)) return partLower.toUpperCase();
      if (index > 0 && MINOR_WORDS.has(partLower)) return partLower;
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join(" ");
}

export function isBuiltInSystemSkill(displayName: string): boolean {
  const normalized = displayName.trim().toLowerCase();
  return (
    normalized.startsWith(".system/") ||
    normalized.startsWith("system/") ||
    BUILT_IN_DEVELOPER_SKILLS.has(normalized)
  );
}

export function formatGuideSize(bytes: number | null): string | null {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return null;
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb.toFixed(kb >= 100 ? 0 : 1).replace(/\.0$/, "")} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(1).replace(/\.0$/, "")} MB`;
}

export function formatUsageMoney(value: number | null): string | null {
  if (value === null || !Number.isFinite(value)) return null;
  if (value > 0 && value < 0.005) return "< $0.01";
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(value);
}

export function formatObservedDate(iso: string | null): string | null {
  if (iso === null) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.valueOf())) return null;
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(date);
}

export function payloadValue(item: UsageRepeatedInputItem): number | null {
  const priced = item.modelCosts.flatMap((model) =>
    model.estimatedApiCostUsd === null ? [] : [model.estimatedApiCostUsd],
  );
  return priced.length === 0 ? null : priced.reduce((sum, value) => sum + value, 0);
}

export function projectLabel(row: UsageRepeatedInputBreakdown): string {
  return `${row.project ?? "Unknown project"} / ${row.environment ?? "Unknown environment"}`;
}

export function friendlyWorkspaceLabel(row: UsageRepeatedInputBreakdown): string {
  const project = row.project ? row.project.replaceAll("_", " ") : null;
  const env = row.environment ?? null;
  if (project && env) return `${project} · ${env}`;
  if (project) return project;
  if (env) return env;
  return projectLabel(row);
}

export function periodLabel(sinceDay: string, untilDay: string): string {
  return sinceDay === untilDay ? sinceDay : `${sinceDay} to ${untilDay}`;
}

export function extraObservedItems(
  items: readonly UsageRepeatedInputItem[],
  catalog: readonly UsageRepeatedInputCatalogItem[] | undefined,
): UsageRepeatedInputItem[] {
  if (catalog === undefined) return [...items];
  const catalogKeys = new Set(
    catalog.map(
      (entry) => `${entry.sourceKind}:${entry.contentHash}:${entry.fileRevisionHash ?? ""}`,
    ),
  );
  return items.filter(
    (item) =>
      !catalogKeys.has(`${item.sourceKind}:${item.contentHash}:${item.fileRevisionHash ?? ""}`),
  );
}

function mergeGroup(left: ComparisonGroup, right: ComparisonGroup): ComparisonGroup {
  return {
    ...left,
    tokens: addTokens(left.tokens, right.tokens),
    occurrences: left.occurrences + right.occurrences,
    value:
      left.value === null && right.value === null ? null : (left.value ?? 0) + (right.value ?? 0),
    incomplete: left.incomplete || right.incomplete,
    sinceDay: left.sinceDay < right.sinceDay ? left.sinceDay : right.sinceDay,
    untilDay: left.untilDay > right.untilDay ? left.untilDay : right.untilDay,
  };
}

/** Groups server rollups without distributing interval totals into invented daily values. */
export function comparisonGroups(
  rows: readonly UsageRepeatedInputBreakdown[],
  dimension: ComparisonDimension,
): ComparisonGroup[] {
  const groups = new Map<string, ComparisonGroup>();
  for (const row of rows) {
    const key =
      dimension === "source"
        ? row.sourceKind
        : dimension === "model"
          ? JSON.stringify(row.model)
          : dimension === "project"
            ? JSON.stringify([row.project, row.environment])
            : JSON.stringify([row.sinceDay, row.untilDay]);
    const group: ComparisonGroup = {
      key,
      label:
        dimension === "source"
          ? SOURCE_LABELS[row.sourceKind]
          : dimension === "model"
            ? (row.model ?? "Unknown model")
            : dimension === "project"
              ? friendlyWorkspaceLabel(row)
              : periodLabel(row.sinceDay, row.untilDay),
      tokens: row.directTokens,
      occurrences: row.occurrences,
      value: row.estimatedApiCostUsd,
      incomplete: row.priceStatus === "unpriced" || row.estimatedApiCostUsd === null,
      sinceDay: row.sinceDay,
      untilDay: row.untilDay,
    };
    const previous = groups.get(key);
    groups.set(key, previous === undefined ? group : mergeGroup(previous, group));
  }
  const result = [...groups.values()];
  if (dimension !== "time") return result;
  result.sort(
    (a, b) => a.sinceDay.localeCompare(b.sinceDay) || a.untilDay.localeCompare(b.untilDay),
  );
  const stride = Math.ceil(result.length / 48);
  if (stride <= 1) return result;
  const buckets: ComparisonGroup[] = [];
  for (let index = 0; index < result.length; index += stride) {
    const combined = result.slice(index, index + stride).reduce(mergeGroup);
    buckets.push({ ...combined, label: periodLabel(combined.sinceDay, combined.untilDay) });
  }
  return buckets;
}

export function comparisonValue(group: ComparisonGroup, metric: ComparisonMetric): number | null {
  return metric === "tokens"
    ? totalTokens(group.tokens)
    : metric === "value"
      ? group.value
      : group.occurrences;
}
