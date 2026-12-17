/* oxlint-disable t3code/no-untranslated-copy -- Christine's private triage filters */
import { useState } from "react";
import { ArrowDownWideNarrowIcon, SearchIcon } from "lucide-react";
import { Button } from "../ui/button";
import { Input } from "../ui/input";

const choices = ["All", "Open", "Waiting", "Done"] as const;
type Filter = {
  query: string;
  company: string;
  status: (typeof choices)[number];
  due: boolean;
  recent: boolean;
  count: number;
};
export const initialFilter: Filter = {
  query: "",
  company: "",
  status: "All",
  due: false,
  recent: false,
  count: 50,
};

export function TriageSearch({
  filter,
  clients,
  update,
}: {
  filter: Filter;
  clients: readonly string[];
  update: (value: Filter) => void;
}) {
  const [showFilters, setShowFilters] = useState(false);
  function change(value: Partial<Filter>) {
    update({ ...filter, ...value, count: initialFilter.count });
  }
  const active =
    filter.due || filter.recent || filter.company || filter.query || filter.status !== "All";
  return (
    <div className="grid min-w-0 gap-2 pb-2" role="search" aria-label="Triage">
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <label className="flex min-w-0 flex-1 basis-64 items-center gap-2 max-sm:basis-0">
          <SearchIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <Input
            type="search"
            size="lg"
            data-triage-search=""
            aria-label="Search triage"
            placeholder="Search triage (press /)"
            value={filter.query}
            onChange={(e) => change({ query: e.target.value })}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.currentTarget.blur();
              }
            }}
          />
        </label>
        <Button
          className="hidden max-sm:inline-flex"
          variant={active ? "secondary" : "outline"}
          size="sm"
          aria-expanded={showFilters}
          onClick={() => setShowFilters(!showFilters)}
        >
          Filters{active ? " · On" : ""}
        </Button>
        {clients.length > 0 && (
          <select
            aria-label="Filter by client"
            className={
              "min-w-0 max-w-full flex-1 basis-44 rounded-md border border-input bg-card px-2 py-1.5 text-sm" +
              (showFilters ? " max-sm:basis-full" : " max-sm:hidden")
            }
            value={filter.company}
            onChange={(e) => change({ company: e.target.value })}
          >
            <option value="">All clients</option>
            {filter.company && !clients.includes(filter.company) && (
              <option>{filter.company}</option>
            )}
            {clients.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        )}
      </div>
      <div className={"flex flex-wrap items-center gap-1" + (showFilters ? "" : " max-sm:hidden")}>
        {choices.map((status) => (
          <Button
            key={status}
            size="sm"
            variant={filter.status === status ? "default" : "ghost-muted"}
            aria-pressed={filter.status === status}
            onClick={() => change({ status })}
          >
            {status}
          </Button>
        ))}
        <Button
          size="sm"
          variant={filter.recent ? "secondary" : "outline"}
          aria-pressed={filter.recent}
          onClick={() => change({ recent: !filter.recent, due: false })}
        >
          <ArrowDownWideNarrowIcon aria-hidden />
          Last worked on
        </Button>
        <Button
          size="sm"
          variant={filter.due ? "secondary" : "outline"}
          aria-pressed={filter.due}
          onClick={() => change({ due: !filter.due, recent: false })}
        >
          Due date
        </Button>
        {active && (
          <Button size="sm" variant="ghost" onClick={() => update(initialFilter)}>
            Clear filters
          </Button>
        )}
      </div>
    </div>
  );
}
