import { useDeferredValue, useState } from "react";
import { ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, SearchIcon } from "lucide-react";
import type {
  UsageRepeatedInputCatalogItem,
  UsageRepeatedInputItem,
  UsageRepeatedInputSummary,
  UsageRepeatedInputTokenAttribution,
} from "@t3tools/contracts";
import { formatTokens } from "@t3tools/shared/usageFormat";
import { Button } from "../ui/button";
import { cn } from "../../lib/utils";
import {
  addTokens,
  comparisonGroups,
  comparisonValue,
  CONFIDENCE_LABELS,
  emptyTokens,
  extraObservedItems,
  formatGuideSize,
  formatObservedDate,
  formatSkillTitle,
  formatUsageMoney,
  friendlyWorkspaceLabel,
  isBuiltInSystemSkill,
  payloadValue,
  projectLabel,
  SOURCE_LABELS,
  TOKEN_SEGMENTS,
  totalTokens,
  type ComparisonDimension,
  type ComparisonMetric,
} from "./repeatedInputPresentation";

export type RepeatedInputSectionData = UsageRepeatedInputSummary;
type PayloadItem = UsageRepeatedInputItem | UsageRepeatedInputCatalogItem;

const integer = (value: number) => value.toLocaleString("en-US");
const detailedMoney = (value: number | null) =>
  value === null
    ? "Not priced"
    : new Intl.NumberFormat("en-US", {
        style: "currency",
        currency: "USD",
        minimumFractionDigits: 2,
        maximumFractionDigits: 4,
      }).format(value);

const SELECT_CLASS =
  "min-h-10 min-w-0 rounded-lg border border-border bg-background px-3 text-xs text-foreground focus-visible:outline-2 focus-visible:outline-ring";

const PAGE_SIZE = 12;

const DIMENSIONS = [
  ["source", "By category"],
  ["project", "By workspace"],
  ["time", "Over time"],
  ["model", "By model"],
] as const;

const METRICS = [
  ["occurrences", "Times used"],
  ["tokens", "Input size"],
  ["value", "Estimated value"],
] as const;

function pluralize(count: number, singular: string, plural: string): string {
  return `${integer(count)} ${count === 1 ? singular : plural}`;
}

function TokenBreakdown({ tokens }: { readonly tokens: UsageRepeatedInputTokenAttribution }) {
  const total = totalTokens(tokens);
  return (
    <div className="space-y-2">
      <div
        className="flex h-2 overflow-hidden rounded-full bg-muted"
        role="img"
        aria-label={`Direct token composition: ${TOKEN_SEGMENTS.map(({ key, label }) => `${label} ${integer(tokens[key])}`).join(", ")}`}
      >
        {TOKEN_SEGMENTS.map(({ key, color }) => (
          <span
            key={key}
            className={color}
            style={{ width: `${total === 0 ? 0 : (tokens[key] / total) * 100}%` }}
          />
        ))}
      </div>
      <dl className="flex flex-wrap gap-x-5 gap-y-2 text-xs">
        {TOKEN_SEGMENTS.map(({ key, label, color }) => (
          <div key={key} className="flex items-center gap-1.5">
            <span aria-hidden className={cn("size-2 rounded-full", color)} />
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="tabular-nums text-foreground">{integer(tokens[key])}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function ConfidenceBreakdown({
  counts,
}: {
  readonly counts: UsageRepeatedInputItem["confidenceCounts"];
}) {
  const total = counts.reference + counts.likelyRead + counts.confirmedPayload;
  return (
    <div className="space-y-2">
      <div
        className="flex h-2 overflow-hidden rounded-full bg-muted"
        role="img"
        aria-label={`Observation confidence: ${Object.entries(CONFIDENCE_LABELS)
          .map(([key, label]) => `${label} ${integer(counts[key as keyof typeof counts])}`)
          .join(", ")}`}
      >
        {(
          [
            ["confirmedPayload", "bg-orla"],
            ["likelyRead", "bg-orla-glow"],
            ["reference", "bg-muted-foreground"],
          ] as const
        ).map(([key, color]) => (
          <span
            key={key}
            className={color}
            style={{ width: `${total === 0 ? 0 : (counts[key] / total) * 100}%` }}
          />
        ))}
      </div>
      <dl className="flex flex-wrap gap-x-5 gap-y-2 text-xs">
        {Object.entries(CONFIDENCE_LABELS).map(([key, label]) => (
          <div key={key} className="flex gap-1.5">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="tabular-nums">{integer(counts[key as keyof typeof counts])}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function Pagination({
  page,
  count,
  label,
  onChange,
}: {
  readonly page: number;
  readonly count: number;
  readonly label: string;
  readonly onChange: (page: number) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-3 pt-2 text-xs text-muted-foreground">
      <span aria-live="polite">
        {integer(page * PAGE_SIZE + 1)} to {integer(Math.min((page + 1) * PAGE_SIZE, count))} of{" "}
        {integer(count)} {label}
      </span>
      <div className="flex gap-1">
        <Button
          size="icon-sm"
          className="min-h-10 min-w-10"
          variant="ghost"
          aria-label={`Previous ${label}`}
          disabled={page === 0}
          onClick={() => onChange(page - 1)}
        >
          <ChevronLeftIcon />
        </Button>
        <Button
          size="icon-sm"
          className="min-h-10 min-w-10"
          variant="ghost"
          aria-label={`Next ${label}`}
          disabled={(page + 1) * PAGE_SIZE >= count}
          onClick={() => onChange(page + 1)}
        >
          <ChevronRightIcon />
        </Button>
      </div>
    </div>
  );
}

function statusPillForItem(item: PayloadItem) {
  const catalogItem = "observed" in item ? item : null;
  if (catalogItem && !catalogItem.observed) {
    return {
      label: "Not used",
      className: "bg-muted text-muted-foreground",
    };
  }
  if (item.confidence === "reference") {
    return {
      label: "Mentioned",
      className: "bg-muted text-foreground",
    };
  }
  return {
    label: "Used",
    className: "bg-orla/15 text-orla-ink dark:bg-orla/20 dark:text-orla-glow",
  };
}

function SkillRow({
  item,
  value,
  tokens,
  showKindBadge,
}: {
  readonly item: PayloadItem;
  readonly value: number | null;
  readonly tokens: number;
  readonly showKindBadge: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const catalogItem = "observed" in item ? item : null;
  const unobserved = catalogItem?.observed === false;
  const incomplete =
    catalogItem?.priceStatus === "unpriced" ||
    item.modelCosts.some(
      (model) => model.priceStatus === "unpriced" || model.estimatedApiCostUsd === null,
    );
  const friendlyTitle = formatSkillTitle(item.displayName);
  const statusPill = statusPillForItem(item);
  const lastUsed = formatObservedDate(item.lastObservedAt);
  const guideSize = catalogItem ? formatGuideSize(catalogItem.byteLength) : null;
  const formattedMoney = formatUsageMoney(value);
  const workspaces = [...new Set(item.breakdowns.map(friendlyWorkspaceLabel))];
  const metaParts: string[] = [];
  if (showKindBadge) metaParts.push(SOURCE_LABELS[item.sourceKind]);
  if (unobserved) {
    metaParts.push("Not used in this period");
  } else {
    if (lastUsed) metaParts.push(`Last used ${lastUsed}`);
    if (item.affectedSessions > 0)
      metaParts.push(pluralize(item.affectedSessions, "chat", "chats"));
  }
  if (guideSize) metaParts.push(guideSize);

  return (
    <div className="border-b border-border/60 last:border-b-0">
      <button
        type="button"
        aria-expanded={expanded}
        aria-label={`${catalogItem ? "Skill details" : "Details"} for ${friendlyTitle}`}
        onClick={() => setExpanded(!expanded)}
        className="grid w-full cursor-pointer grid-cols-[minmax(0,1fr)_auto_1rem] items-center gap-3 px-4 py-3.5 text-left transition-colors hover:bg-muted/35 focus-visible:outline-2 focus-visible:outline-ring sm:grid-cols-[minmax(0,1fr)_6.5rem_5.5rem_1rem]"
      >
        <span className="min-w-0">
          <span className="flex flex-wrap items-center gap-2">
            <span className="truncate text-sm font-medium text-foreground">{friendlyTitle}</span>
            <span
              className={cn(
                "inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-2xs font-medium",
                statusPill.className,
              )}
            >
              {statusPill.label}
            </span>
          </span>
          <span className="mt-1 block truncate text-xs text-muted-foreground">
            {metaParts.join(" · ")}
          </span>
        </span>
        <span className="hidden text-right text-xs tabular-nums sm:block">
          {unobserved ? (
            <span className="text-muted-foreground">-</span>
          ) : (
            <span className="font-medium text-foreground">
              {pluralize(item.occurrences, "use", "uses")}
            </span>
          )}
        </span>
        <span className="text-right text-xs tabular-nums">
          {formattedMoney !== null ? (
            <>
              <span className="text-foreground">{formattedMoney}</span>
              {incomplete ? (
                <span className="block text-3xs text-muted-foreground">partial</span>
              ) : null}
            </>
          ) : !unobserved ? (
            <>
              <span className="text-muted-foreground sm:hidden">
                {pluralize(item.occurrences, "use", "uses")}
              </span>
              <span className="hidden text-muted-foreground sm:inline">-</span>
            </>
          ) : (
            <span className="text-muted-foreground">-</span>
          )}
        </span>
        <ChevronDownIcon
          aria-hidden
          className={cn(
            "size-4 justify-self-end text-muted-foreground transition-transform",
            expanded && "rotate-180",
          )}
        />
      </button>

      {expanded ? (
        <div className="mx-3 mb-3 space-y-4 rounded-xl border border-border/60 bg-muted/25 p-4 text-xs">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h4 className="break-words text-sm font-medium text-foreground">{friendlyTitle}</h4>
            {friendlyTitle !== item.displayName ? (
              <span className="font-mono text-2xs text-muted-foreground">{item.displayName}</span>
            ) : null}
          </div>

          <dl className="grid min-w-0 grid-cols-2 gap-3 sm:grid-cols-4">
            <div>
              <dt className="text-muted-foreground">Times used</dt>
              <dd className="mt-0.5 font-medium tabular-nums text-foreground">
                {unobserved ? "0" : integer(item.occurrences)}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Chats</dt>
              <dd className="mt-0.5 font-medium tabular-nums text-foreground">
                {unobserved ? "0" : integer(item.affectedSessions)}
              </dd>
            </div>
            <div>
              <dt className="text-muted-foreground">Last used</dt>
              <dd className="mt-0.5 text-foreground">{lastUsed ?? "Not used in this period"}</dd>
            </div>
            <div>
              <dt className="text-muted-foreground">
                {formattedMoney !== null ? "Estimated value" : "Guide size"}
              </dt>
              <dd className="mt-0.5 tabular-nums text-foreground">
                {formattedMoney !== null ? (
                  <>
                    {formattedMoney}
                    {incomplete ? " (partial)" : ""}
                  </>
                ) : (
                  (guideSize ?? (tokens > 0 ? formatTokens(tokens) : "-"))
                )}
              </dd>
            </div>
          </dl>

          {workspaces.length > 0 ? (
            <div className="space-y-1.5">
              <p className="text-muted-foreground">Used in</p>
              <div className="flex flex-wrap gap-1.5">
                {workspaces.map((label) => (
                  <span
                    key={label}
                    className="rounded-md border border-border/70 bg-background px-2 py-0.5 text-2xs text-foreground"
                  >
                    {label}
                  </span>
                ))}
              </div>
            </div>
          ) : null}

          <details className="rounded-lg border border-border/60 bg-background/60 px-3 py-2">
            <summary className="cursor-pointer font-medium text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
              Technical details
            </summary>
            <div className="mt-3 space-y-4 border-t border-border/50 pt-3">
              <dl className="grid min-w-0 gap-3 sm:grid-cols-2">
                <div className="min-w-0">
                  <dt className="text-muted-foreground">Category</dt>
                  <dd>{SOURCE_LABELS[item.sourceKind]}</dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-muted-foreground">Uses / chats / turns</dt>
                  <dd className="tabular-nums">
                    {integer(item.occurrences)} / {integer(item.affectedSessions)} /{" "}
                    {integer(item.affectedTurns)}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-muted-foreground">First observed</dt>
                  <dd>
                    {item.firstObservedAt === null
                      ? "Not observed in this period"
                      : new Date(item.firstObservedAt).toLocaleString()}
                  </dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-muted-foreground">Last observed</dt>
                  <dd>
                    {item.lastObservedAt === null
                      ? "Not observed in this period"
                      : new Date(item.lastObservedAt).toLocaleString()}
                  </dd>
                </div>
                {catalogItem ? (
                  <>
                    <div>
                      <dt className="text-muted-foreground">File size</dt>
                      <dd className="tabular-nums">
                        {catalogItem.byteLength === null
                          ? "Unavailable"
                          : `${integer(catalogItem.byteLength)} bytes`}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">Content tokens</dt>
                      <dd className="tabular-nums">
                        {catalogItem.tokenCount === null
                          ? "Unavailable"
                          : integer(catalogItem.tokenCount)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-muted-foreground">Price status</dt>
                      <dd>
                        {catalogItem.priceStatus === "unpriced"
                          ? "Not priced"
                          : catalogItem.priceStatus === "providerReported"
                            ? "Provider reported"
                            : "Estimated"}
                      </dd>
                    </div>
                  </>
                ) : null}
                <div className="min-w-0">
                  <dt className="text-muted-foreground">Content fingerprint</dt>
                  <dd className="break-all font-mono text-2xs">{item.contentHash}</dd>
                </div>
                <div className="min-w-0">
                  <dt className="text-muted-foreground">File revision</dt>
                  <dd className="break-all font-mono text-2xs">
                    {item.fileRevisionHash ?? "Unavailable"}
                  </dd>
                </div>
              </dl>

              <div className="space-y-2">
                <h5 className="font-medium text-foreground">Direct input tokens</h5>
                {unobserved ? (
                  <p className="text-muted-foreground">No input was recorded in this period.</p>
                ) : (
                  <TokenBreakdown tokens={item.directTokens} />
                )}
              </div>

              <div className="space-y-2">
                <h5 className="font-medium text-foreground">How it was detected</h5>
                {item.confidence === null ? (
                  <p className="text-muted-foreground">No usage recorded in this period.</p>
                ) : (
                  <ConfidenceBreakdown counts={item.confidenceCounts} />
                )}
              </div>

              <div className="space-y-2">
                <h5 className="font-medium text-foreground">Breakdown by model</h5>
                {item.modelCosts.length === 0 ? (
                  <p className="text-muted-foreground">
                    {unobserved
                      ? "Not priced (not used in this period)."
                      : "No model pricing available."}
                  </p>
                ) : (
                  <div className="max-h-48 overflow-auto">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="text-left text-muted-foreground">
                          <th className="py-1 font-normal">Model</th>
                          <th className="text-right font-normal">Direct tokens</th>
                          <th className="text-right font-normal">Estimate</th>
                        </tr>
                      </thead>
                      <tbody>
                        {item.modelCosts.map((model) => (
                          <tr key={model.model}>
                            <td className="break-all py-1 pr-2">{model.model}</td>
                            <td className="text-right tabular-nums">
                              {integer(totalTokens(model.directTokens))}
                            </td>
                            <td className="text-right tabular-nums">
                              {detailedMoney(model.estimatedApiCostUsd)}
                              {model.priceStatus === "unpriced" &&
                              model.estimatedApiCostUsd !== null
                                ? " (partial)"
                                : ""}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              {!unobserved ? (
                <div className="border-t border-border/60 pt-3">
                  <p>
                    Full affected session input{" "}
                    <span className="ml-2 tabular-nums">
                      {integer(totalTokens(item.fullSessionInputTokens))}
                    </span>
                  </p>
                  <p className="mt-1 text-muted-foreground">
                    Sessions often use several guides together, so full session totals overlap and
                    do not represent this guide&apos;s cost.
                  </p>
                </div>
              ) : null}
            </div>
          </details>
        </div>
      ) : null}
    </div>
  );
}

function SkillList({
  items,
  catalog = false,
  heading,
  headingId,
  description,
  emptyLabel,
  itemLabel,
}: {
  readonly items: readonly PayloadItem[];
  readonly catalog?: boolean;
  readonly heading: string;
  readonly headingId: string;
  readonly description: string;
  readonly emptyLabel: string;
  readonly itemLabel: string;
}) {
  const [search, setSearch] = useState("");
  const query = useDeferredValue(search.trim().toLowerCase());
  const [source, setSource] = useState("all");
  const [observed, setObserved] = useState<"all" | "observed" | "unobserved">("all");
  const [sort, setSort] = useState<"occurrences" | "recent" | "name" | "value" | "size">(
    "occurrences",
  );
  const [showBuiltIn, setShowBuiltIn] = useState(false);
  const [page, setPage] = useState(0);

  const hiddenBuiltInCount = catalog
    ? items.filter(
        (item) => "observed" in item && !item.observed && isBuiltInSystemSkill(item.displayName),
      ).length
    : 0;

  const indexed = (() =>
    items.map((item) => {
      const friendlyTitle = formatSkillTitle(item.displayName);
      const catalogItem = "observed" in item ? item : null;
      return {
        item,
        friendlyTitle,
        hiddenBuiltIn:
          catalog &&
          catalogItem !== null &&
          !catalogItem.observed &&
          isBuiltInSystemSkill(item.displayName),
        value: "observed" in item ? item.estimatedApiCostUsd : payloadValue(item),
        tokens: totalTokens(item.directTokens),
        bytes: catalogItem?.byteLength ?? -1,
        search: [
          friendlyTitle,
          item.displayName,
          SOURCE_LABELS[item.sourceKind],
          item.contentHash,
          item.fileRevisionHash ?? "",
          ...item.modelCosts.map((model) => model.model),
          ...item.breakdowns.map(friendlyWorkspaceLabel),
          ...item.breakdowns.map(projectLabel),
        ]
          .join("\n")
          .toLowerCase(),
      };
    }))();

  const filtered = (() =>
    indexed
      .filter(({ item, hiddenBuiltIn, search: text }) => {
        if (hiddenBuiltIn && !showBuiltIn && query === "") return false;
        if (source !== "all" && item.sourceKind !== source) return false;
        if (
          observed !== "all" &&
          "observed" in item &&
          item.observed !== (observed === "observed")
        ) {
          return false;
        }
        return query === "" || text.includes(query);
      })
      .sort((a, b) => {
        if (sort === "name") {
          return (
            a.friendlyTitle.localeCompare(b.friendlyTitle) ||
            a.item.contentHash.localeCompare(b.item.contentHash) ||
            (a.item.fileRevisionHash ?? "").localeCompare(b.item.fileRevisionHash ?? "")
          );
        }
        if (sort === "recent") {
          return (
            (b.item.lastObservedAt ?? "").localeCompare(a.item.lastObservedAt ?? "") ||
            a.friendlyTitle.localeCompare(b.friendlyTitle)
          );
        }
        if (sort === "value") {
          return (
            (b.value ?? -1) - (a.value ?? -1) ||
            b.item.occurrences - a.item.occurrences ||
            a.friendlyTitle.localeCompare(b.friendlyTitle)
          );
        }
        if (sort === "size") {
          return b.bytes - a.bytes || a.friendlyTitle.localeCompare(b.friendlyTitle);
        }
        return (
          b.item.occurrences - a.item.occurrences ||
          a.friendlyTitle.localeCompare(b.friendlyTitle) ||
          a.item.contentHash.localeCompare(b.item.contentHash)
        );
      }))();

  const currentPage = Math.min(page, Math.max(0, Math.ceil(filtered.length / PAGE_SIZE) - 1));
  const hasFilters = search !== "" || source !== "all" || observed !== "all";
  const visibleTotal = catalog && !showBuiltIn ? items.length - hiddenBuiltInCount : items.length;
  const distinctKinds = [...new Set(items.map((item) => item.sourceKind))];

  return (
    <section aria-labelledby={headingId} className="min-w-0 space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div>
          <h2 id={headingId} className="text-base font-semibold text-foreground">
            {heading}{" "}
            <span className="ml-1 text-xs font-normal tabular-nums text-muted-foreground">
              {integer(visibleTotal)}
            </span>
          </h2>
          <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <label className="flex min-h-10 min-w-0 basis-full items-center gap-2 rounded-lg border border-border bg-background px-3 focus-within:outline-2 focus-within:outline-ring lg:flex-1 lg:basis-auto">
          <SearchIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
          <input
            aria-label={catalog ? "Search your skills" : "Search other guides"}
            placeholder={catalog ? "Find a skill..." : "Find a guide or workspace..."}
            className="min-w-0 flex-1 bg-transparent text-xs outline-none"
            value={search}
            onChange={(event) => {
              setSearch(event.target.value);
              setPage(0);
            }}
          />
        </label>

        {catalog ? (
          <div
            role="group"
            aria-label="Filter skills by usage"
            className="inline-flex rounded-lg border border-border bg-muted/25 p-0.5"
          >
            {(
              [
                ["all", "All"],
                ["observed", "Used"],
                ["unobserved", "Not used"],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={observed === value}
                onClick={() => {
                  setObserved(value);
                  setPage(0);
                }}
                className={cn(
                  "min-h-9 cursor-pointer rounded-md px-3 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring",
                  observed === value
                    ? "bg-orla/15 text-orla-ink dark:bg-orla/25 dark:text-orla-glow"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {label}
              </button>
            ))}
          </div>
        ) : distinctKinds.length > 1 ? (
          <select
            aria-label="Filter by category"
            className={SELECT_CLASS}
            value={source}
            onChange={(event) => {
              setSource(event.target.value);
              setPage(0);
            }}
          >
            <option value="all">All categories</option>
            {distinctKinds.map((kind) => (
              <option key={kind} value={kind}>
                {SOURCE_LABELS[kind]}
              </option>
            ))}
          </select>
        ) : null}

        <select
          aria-label={catalog ? "Sort your skills" : "Sort other guides"}
          className={SELECT_CLASS}
          value={sort}
          onChange={(event) => {
            setSort(event.target.value as typeof sort);
            setPage(0);
          }}
        >
          <option value="occurrences">Most used</option>
          <option value="recent">Recently used</option>
          <option value="name">Name (A–Z)</option>
          <option value="value">Estimated value</option>
          {catalog ? <option value="size">Guide size</option> : null}
        </select>

        {hasFilters ? (
          <Button
            size="compact"
            className="min-h-10"
            variant="ghost"
            onClick={() => {
              setSearch("");
              setSource("all");
              setObserved("all");
              setPage(0);
            }}
          >
            {catalog ? "Clear filters" : "Reset filters"}
          </Button>
        ) : null}
      </div>

      {filtered.length === 0 ? (
        <div className="rounded-xl border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
          {items.length === 0 ? emptyLabel : `No ${itemLabel} match that filter.`}
        </div>
      ) : (
        <div className="overflow-hidden rounded-xl border border-border/80 bg-card/40">
          <div className="hidden grid-cols-[minmax(0,1fr)_6.5rem_5.5rem_1rem] gap-3 border-b border-border/60 bg-muted/20 px-4 py-2 text-2xs font-medium text-muted-foreground sm:grid">
            <span>{catalog ? "Skill" : "Guide"}</span>
            <span className="text-right">Times used</span>
            <span className="text-right">Est. value</span>
            <span aria-hidden />
          </div>
          {filtered
            .slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE)
            .map(({ item, value, tokens }) => (
              <SkillRow
                key={`${catalog ? "catalog" : "extra"}:${item.sourceKind}:${item.contentHash}:${item.fileRevisionHash ?? ""}`}
                item={item}
                value={value}
                tokens={tokens}
                showKindBadge={!catalog}
              />
            ))}
        </div>
      )}

      {filtered.length > PAGE_SIZE ? (
        <Pagination
          page={currentPage}
          count={filtered.length}
          label={itemLabel}
          onChange={setPage}
        />
      ) : null}

      {catalog && hiddenBuiltInCount > 0 ? (
        <div className="flex justify-start">
          <button
            type="button"
            onClick={() => {
              setShowBuiltIn((current) => !current);
              setPage(0);
            }}
            className="cursor-pointer rounded-md px-1 py-1 text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-2 focus-visible:outline-ring"
          >
            {showBuiltIn
              ? "Hide unused built-in developer skills"
              : `Show ${pluralize(hiddenBuiltInCount, "unused built-in developer skill", "unused built-in developer skills")}`}
          </button>
        </div>
      ) : null}
    </section>
  );
}

function UsageBreakdown({ data }: { readonly data: UsageRepeatedInputSummary }) {
  const [dimension, setDimension] = useState<ComparisonDimension>("source");
  const [metric, setMetric] = useState<ComparisonMetric>("occurrences");
  const [page, setPage] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);

  const groups = (() => {
    const result = comparisonGroups(data.totals, dimension);
    return dimension === "time"
      ? result
      : result.sort(
          (a, b) =>
            (comparisonValue(b, metric) ?? -1) - (comparisonValue(a, metric) ?? -1) ||
            a.label.localeCompare(b.label),
        );
  })();

  const currentPage = Math.min(page, Math.max(0, Math.ceil(groups.length / PAGE_SIZE) - 1));
  const visible =
    dimension === "time"
      ? groups
      : groups.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);
  const maximum = groups.reduce(
    (max, group) => Math.max(max, comparisonValue(group, metric) ?? 0),
    0,
  );
  const active = groups.find((group) => group.key === selected) ?? visible[0];

  const displayValue = (value: number | null) => {
    if (metric === "value") return formatUsageMoney(value) ?? "-";
    if (value === null) return "-";
    return metric === "tokens" ? formatTokens(value) : integer(value);
  };

  return (
    <section
      aria-labelledby="repeated-input-comparison-heading"
      className="min-w-0 space-y-4 border-t border-border pt-6"
    >
      <div>
        <h2 id="repeated-input-comparison-heading" className="text-base font-semibold">
          Usage breakdown
        </h2>
        <p className="mt-0.5 text-xs text-muted-foreground">
          See where your skills and guides show up most across categories, workspaces, models, or
          time.
        </p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          className="inline-flex flex-wrap gap-1 rounded-lg border border-border bg-muted/25 p-0.5"
          role="group"
          aria-label="Usage breakdown view"
        >
          {DIMENSIONS.map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={dimension === value}
              onClick={() => {
                setDimension(value);
                setPage(0);
                setSelected(null);
              }}
              className={cn(
                "min-h-9 cursor-pointer rounded-md px-3 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring",
                dimension === value
                  ? "bg-orla/15 text-orla-ink dark:bg-orla/25 dark:text-orla-glow"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {label}
            </button>
          ))}
        </div>
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          Show
          <select
            aria-label="Usage breakdown measure"
            className={SELECT_CLASS}
            value={metric}
            onChange={(event) => {
              setMetric(event.target.value as ComparisonMetric);
              setPage(0);
              setSelected(null);
            }}
          >
            {METRICS.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </div>

      {groups.length === 0 ? (
        <p className="text-xs text-muted-foreground">No breakdown is available for this period.</p>
      ) : (
        <div className="grid min-w-0 gap-5 rounded-xl border border-border/80 bg-card/40 p-4 lg:grid-cols-[minmax(0,1fr)_14rem]">
          <div className="min-w-0 space-y-2">
            {dimension === "time" ? (
              <>
                <div
                  className="flex h-36 items-end gap-1 border-b border-border/80"
                  role="group"
                  aria-label="Skills usage over time"
                >
                  {visible.map((group) => {
                    const value = comparisonValue(group, metric);
                    const label = `${group.label}: ${displayValue(value)}${metric === "value" && group.incomplete && value !== null ? " (partial)" : ""}`;
                    return (
                      <button
                        key={group.key}
                        type="button"
                        aria-label={label}
                        aria-pressed={active?.key === group.key}
                        className="group flex h-full min-w-0 flex-1 cursor-pointer items-end rounded-t-sm focus-visible:outline-2 focus-visible:outline-ring"
                        onClick={() => setSelected(group.key)}
                      >
                        <span
                          className={cn(
                            "w-full rounded-t-sm transition-colors",
                            active?.key === group.key
                              ? "bg-orla"
                              : "bg-orla/35 group-hover:bg-orla/60",
                            value === null && "bg-muted-foreground/30",
                          )}
                          style={{
                            height:
                              value === null || value === 0 || maximum === 0
                                ? 2
                                : `${Math.max(4, (value / maximum) * 100)}%`,
                          }}
                        />
                      </button>
                    );
                  })}
                </div>
                <div className="flex justify-between text-2xs text-muted-foreground">
                  <span>{groups[0]?.sinceDay}</span>
                  <span>{groups[groups.length - 1]?.untilDay}</span>
                </div>
                <label className="flex flex-col gap-1.5 text-xs text-muted-foreground sm:hidden">
                  Inspect a date range
                  <select
                    aria-label="Usage time period"
                    className={SELECT_CLASS}
                    value={active?.key ?? ""}
                    onChange={(event) => setSelected(event.target.value)}
                  >
                    {groups.map((group) => (
                      <option key={group.key} value={group.key}>
                        {group.label}
                      </option>
                    ))}
                  </select>
                </label>
              </>
            ) : (
              <div className="space-y-1" role="group" aria-label="Usage breakdown chart">
                {visible.map((group) => {
                  const value = comparisonValue(group, metric);
                  return (
                    <button
                      key={group.key}
                      type="button"
                      aria-pressed={active?.key === group.key}
                      onClick={() => setSelected(group.key)}
                      className={cn(
                        "grid min-h-10 w-full cursor-pointer grid-cols-[minmax(0,1fr)_4.5rem] items-center gap-x-3 gap-y-1.5 rounded-lg px-2.5 py-2 text-left text-xs transition-colors hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-ring sm:grid-cols-[minmax(6rem,1fr)_minmax(3rem,1.4fr)_5rem]",
                        active?.key === group.key && "bg-orla/10",
                      )}
                    >
                      <span className="break-words font-medium sm:truncate">{group.label}</span>
                      <span
                        aria-hidden
                        className="col-span-2 row-start-2 h-2 overflow-hidden rounded-full bg-muted sm:col-span-1 sm:row-auto"
                      >
                        <span
                          className={cn(
                            "block h-full rounded-full",
                            active?.key === group.key ? "bg-orla" : "bg-orla/45",
                          )}
                          style={{
                            width: `${maximum === 0 || value === null ? 0 : (value / maximum) * 100}%`,
                          }}
                        />
                      </span>
                      <span className="col-start-2 row-start-1 text-right tabular-nums sm:col-auto sm:row-auto">
                        {displayValue(value)}
                        {metric === "value" && group.incomplete && value !== null ? (
                          <span className="block text-3xs text-muted-foreground">partial</span>
                        ) : null}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
            {dimension !== "time" && groups.length > PAGE_SIZE ? (
              <Pagination
                page={currentPage}
                count={groups.length}
                label="groups"
                onChange={(next) => {
                  setPage(next);
                  setSelected(null);
                }}
              />
            ) : null}
          </div>

          {active ? (
            <div
              className="min-w-0 space-y-3 border-t border-border/60 pt-3 lg:border-t-0 lg:border-l-2 lg:border-orla/35 lg:pt-0 lg:pl-4"
              aria-live="polite"
            >
              <p className="break-words text-sm font-medium text-foreground">{active.label}</p>
              <dl className="space-y-2 text-xs">
                <div className="flex justify-between gap-2">
                  <dt className="text-muted-foreground">Times used</dt>
                  <dd className="font-medium tabular-nums">{integer(active.occurrences)}</dd>
                </div>
                {totalTokens(active.tokens) > 0 ? (
                  <div className="flex justify-between gap-2">
                    <dt className="text-muted-foreground">Input size</dt>
                    <dd className="tabular-nums">{formatTokens(totalTokens(active.tokens))}</dd>
                  </div>
                ) : null}
                {formatUsageMoney(active.value) !== null ? (
                  <div className="flex justify-between gap-2">
                    <dt className="text-muted-foreground">
                      {active.incomplete ? "Partial estimate" : "Estimated value"}
                    </dt>
                    <dd className="tabular-nums">{formatUsageMoney(active.value)}</dd>
                  </div>
                ) : null}
              </dl>
              {active.incomplete && active.value !== null ? (
                <p className="text-2xs text-muted-foreground">
                  Some models in this group aren&apos;t priced yet.
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      )}
    </section>
  );
}

export function RepeatedInputSection({
  data,
}: {
  readonly data?: UsageRepeatedInputSummary | null;
}) {
  const totals = (() => {
    let tokens = emptyTokens();
    let occurrences = 0;
    const confidence = { reference: 0, likelyRead: 0, confirmedPayload: 0 };
    for (const item of data?.items ?? []) {
      tokens = addTokens(tokens, item.directTokens);
      occurrences += item.occurrences;
      confidence.reference += item.confidenceCounts.reference;
      confidence.likelyRead += item.confidenceCounts.likelyRead;
      confidence.confirmedPayload += item.confidenceCounts.confirmedPayload;
    }
    return { tokens, occurrences, confidence };
  })();

  if (data == null) return null;

  const catalog = data.catalog;
  const extraItems = extraObservedItems(data.items, catalog);
  const directTotal = totalTokens(totals.tokens);
  const headlineMoney = formatUsageMoney(data.estimatedApiCostUsd);
  const activeSkillCount = catalog
    ? catalog.filter((item) => item.observed).length
    : data.items.length;
  const visibleCatalogCount = catalog
    ? catalog.filter((item) => item.observed || !isBuiltInSystemSkill(item.displayName)).length
    : 0;
  const unknownGaps = data.coverageGaps
    .filter((gap) => gap.reason === "unattributed")
    .reduce((total, gap) => total + gap.count, 0);

  const summaryCards: ReadonlyArray<{
    readonly label: string;
    readonly value: string;
    readonly detail?: string;
    readonly accent?: boolean;
  }> = [
    {
      label: catalog ? "Active skills" : "Active guides",
      value:
        catalog && visibleCatalogCount > 0
          ? `${integer(activeSkillCount)} of ${integer(visibleCatalogCount)}`
          : integer(activeSkillCount),
      accent: true,
    },
    {
      label: "Times used",
      value: integer(totals.occurrences),
    },
    directTotal > 0
      ? {
          label: "Guide input read",
          value: formatTokens(directTotal),
        }
      : {
          label: "Installed skills",
          value: catalog ? integer(catalog.length) : integer(data.items.length),
        },
    {
      label:
        data.priceStatus === "unpriced" && data.estimatedApiCostUsd !== null
          ? "Estimated value (partial)"
          : "Estimated value",
      value: headlineMoney ?? "-",
      ...(headlineMoney === null ? { detail: "Not priced" } : {}),
    },
  ];

  return (
    <section aria-labelledby="skills-overview-heading" className="flex min-w-0 flex-col gap-7">
      <div className="space-y-2">
        <h2 id="skills-overview-heading" className="sr-only">
          Skills summary
        </h2>
        <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {summaryCards.map((card) => (
            <div
              key={card.label}
              className={cn(
                "min-w-0 rounded-xl border px-4 py-3.5",
                card.accent
                  ? "border-orla/25 bg-orla/5 dark:border-orla/25 dark:bg-orla/10"
                  : "border-border/80 bg-card/40",
              )}
            >
              <dt className="text-xs text-muted-foreground">{card.label}</dt>
              <dd className="mt-1.5 break-words text-2xl font-semibold tabular-nums tracking-tight text-foreground">
                {card.value}
              </dd>
              {card.detail ? (
                <p className="mt-0.5 text-2xs text-muted-foreground">{card.detail}</p>
              ) : null}
            </div>
          ))}
        </dl>
        {headlineMoney !== null ? (
          <p className="text-xs text-muted-foreground">
            Estimated value is for comparison only, not a separate charge on your plan.
            {data.priceStatus === "unpriced"
              ? " Some models don't have rates yet, so this shows the priced portion."
              : ""}
          </p>
        ) : null}
      </div>

      {catalog ? (
        <SkillList
          items={catalog}
          catalog
          heading="Your skills"
          headingId="repeated-input-catalog-heading"
          description="Click any skill to see when and where your assistants used it."
          emptyLabel="No skills were found on this computer."
          itemLabel="skills"
        />
      ) : data.items.length > 0 ? (
        <SkillList
          items={data.items}
          heading="Skills & guides"
          headingId="repeated-input-payloads-heading"
          description="Click any item to see when and where it was used."
          emptyLabel="No skills or guides were used in this period."
          itemLabel="guides"
        />
      ) : (
        <div className="rounded-xl border border-dashed border-border px-5 py-8 text-center text-sm text-muted-foreground">
          No skills or guides were used during this period.
        </div>
      )}

      {data.totals.length > 0 ? <UsageBreakdown data={data} /> : null}

      {catalog && extraItems.length > 0 ? (
        <div className="border-t border-border pt-6">
          <SkillList
            items={extraItems}
            heading="Other guides & earlier versions"
            headingId="repeated-input-payloads-heading"
            description="Workroom rules, repeated instructions, and earlier skill versions used in this period."
            emptyLabel="No other guides were used in this period."
            itemLabel="guides"
          />
        </div>
      ) : null}

      <details className="rounded-xl border border-border/70 bg-muted/20 px-4 py-3 text-xs">
        <summary className="cursor-pointer font-medium text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring">
          Technical details &amp; diagnostics
          {data.coverageGaps.length > 0 ? (
            <span className="ml-2 font-normal text-muted-foreground">
              ({pluralize(data.coverageGaps.length, "note", "notes")})
            </span>
          ) : null}
        </summary>
        <div className="mt-4 space-y-5 border-t border-border/50 pt-4">
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="space-y-2">
              <h3 className="text-xs font-medium text-foreground">Direct token attribution</h3>
              <TokenBreakdown tokens={totals.tokens} />
            </div>
            <div className="space-y-2">
              <h3 className="text-xs font-medium text-foreground">Observation confidence</h3>
              <ConfidenceBreakdown counts={totals.confidence} />
              <p className="text-2xs text-muted-foreground">
                A mention alone does not confirm the full guide was read.
              </p>
            </div>
          </div>
          {data.coverageGaps.length > 0 ? (
            <div className="space-y-1.5 border-t border-border/50 pt-3 text-muted-foreground">
              <h3 className="text-xs font-medium text-foreground">Coverage notes</h3>
              {unknownGaps > 0 ? (
                <p>
                  {integer(unknownGaps)} unresolved attribution units could not be matched to a
                  single guide.
                </p>
              ) : null}
              {data.coverageGaps.map((gap) => (
                <p key={`${gap.reason}:${gap.message}`}>
                  {gap.message} <span className="tabular-nums">({integer(gap.count)})</span>
                </p>
              ))}
            </div>
          ) : null}
          {!catalog ? (
            <p className="text-muted-foreground">
              This computer did not return an installed skills list; showing observed history only.
            </p>
          ) : null}
        </div>
      </details>
    </section>
  );
}
