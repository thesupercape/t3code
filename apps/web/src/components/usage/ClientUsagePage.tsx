import { T, Var, useGT } from "gt-react";
import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import type { ClientUsageInput, ClientUsageSection, EnvironmentId } from "@t3tools/contracts";
import {
  clientUsageCsv,
  clientUsageMonth,
  clientUsagePresets,
  clientUsageWindow,
  customClientUsageWindow,
  type ClientUsagePreset,
} from "@t3tools/shared/clientUsage";
import { formatCount, formatUsd } from "@t3tools/shared/usageFormat";
import { environmentPresentations } from "../../state/presentation";
import { serverEnvironment } from "../../state/server";
import { AppRouteModal, AppRouteModalClose } from "../AppRouteModal";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { ScrollArea } from "../ui/scroll-area";

function exportMonth(section: ClientUsageSection, month: string) {
  const { clientName } = section;
  const url = URL.createObjectURL(
    new Blob([clientUsageCsv(section)], { type: "text/csv;charset=utf-8" }),
  );
  const link = document.createElement("a");
  link.download = clientName.replace(/[^\p{L}\p{N} -]/gu, "_") + "-" + month + ".csv";
  link.href = url;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function Cost({ value }: { value: number | null }) {
  return value === null ? <T>Unpriced</T> : formatUsd(value);
}

function SectionDetails({
  section,
  month,
  expanded,
}: {
  section: ClientUsageSection;
  month: string | null;
  expanded: boolean;
}) {
  const { clientName } = section;
  return (
    <details open={expanded} className="border-b py-3">
      <summary className="cursor-pointer text-sm">
        <span className="inline-flex w-[calc(100%-1.5rem)] flex-wrap justify-between gap-x-4 gap-y-1 align-top">
          <span className="font-medium">{clientName}</span>
          <span className="flex flex-wrap gap-x-4 tabular-nums">
            <span>
              {section.chatCount === 1 ? (
                <T>1 chat</T>
              ) : (
                <T>
                  <Var>{formatCount(section.chatCount)}</Var> chats
                </T>
              )}
            </span>
            <span>
              <T>
                <Var>{formatCount(section.tokens)}</Var> tokens
              </T>
            </span>
            <strong>
              <Cost value={section.estimatedCostUsd} />
              {section.unpricedTokens > 0 ? " *" : ""}
            </strong>
          </span>
        </span>
      </summary>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full text-left text-xs tabular-nums">
          <thead className="text-muted-foreground">
            <tr>
              <th>
                <T>Billing</T>
              </th>
              <th>
                <T>Provider</T>
              </th>
              <th>
                <T>Model</T>
              </th>
              <th className="text-right">
                <T>Chats</T>
              </th>
              <th className="text-right">
                <T>Tokens</T>
              </th>
              <th className="text-right">
                <T>Est. USD</T>
              </th>
            </tr>
          </thead>
          <tbody>
            {section.rows.map((row) => (
              <tr
                key={JSON.stringify([row.billing, row.provider, row.model])}
                className="border-t [&>td]:py-2 [&>td]:pe-2"
              >
                <td>{row.billing}</td>
                <td>{row.provider}</td>
                <td>{row.model}</td>
                <td className="text-right">{formatCount(row.chatCount)}</td>
                <td className="text-right">{formatCount(row.tokens)}</td>
                <td className="text-right">
                  <Cost value={row.estimatedCostUsd} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <div>
          {section.rows.length === 0 && (
            <p>
              <T>No recorded turns in this range.</T>
            </p>
          )}
          {section.incompleteTurns > 0 && (
            <p>
              <T>
                <Var>{section.incompleteTurns}</Var> turns have partial or missing counts.
              </T>
            </p>
          )}
          {section.unpricedTokens > 0 && (
            <p>
              <T>
                * <Var>{formatCount(section.unpricedTokens)}</Var> tokens excluded from cost.
              </T>
            </p>
          )}
          {!month && (
            <p>
              <T>Select a full month to export.</T>
            </p>
          )}
        </div>
        {month && section.rows.length > 0 && (
          <Button variant="outline" size="sm" onClick={() => exportMonth(section, month)}>
            <T>
              Export CSV · <Var>{month}</Var>
            </T>
          </Button>
        )}
      </div>
    </details>
  );
}

interface ClientFilter {
  environmentId?: string;
  projectId?: string;
  sectionId?: string;
}

function EnvironmentReport({
  environmentId,
  input,
  filter,
  query,
}: {
  environmentId: EnvironmentId;
  input: ClientUsageInput;
  filter: ClientFilter;
  query: string;
}) {
  const result = useAtomValue(serverEnvironment.clientUsage({ environmentId, input }));
  if (result._tag === "Failure")
    return (
      <p role="alert">
        <T>Could not read client usage. Check the connection and server version.</T>
      </p>
    );
  if (result._tag !== "Success")
    return (
      <p role="status">
        <T>Loading client usage…</T>
      </p>
    );
  const report = result.value;
  const sections = report.sections.filter(({ clientName, sectionId, projectId }) =>
    filter.sectionId
      ? sectionId === filter.sectionId && projectId === filter.projectId
      : clientName.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const month = input.sinceDay.slice(0, 7);
  const fullMonth =
    input.sinceDay.endsWith("-01") && clientUsageMonth(month)?.untilDay === input.untilDay;
  return (
    <>
      <p className="text-xs text-muted-foreground">
        <T>
          Estimated API value at <Var>{report.ratesAsOf}</Var> standard rates, including plan usage.
          Actual charges may differ. Billing uses the current provider login. Unknown means no
          verified match.
        </T>
      </p>
      {sections.length === 0 && (
        <p className="py-4 text-sm">
          <T>No matching client.</T>
        </p>
      )}
      {sections.map((section) => (
        <SectionDetails
          key={JSON.stringify([section.projectId, section.sectionId])}
          section={section}
          month={fullMonth ? month : null}
          expanded={!!filter.sectionId || sections.length === 1}
        />
      ))}
    </>
  );
}

export function ClientUsagePage(filter: ClientFilter) {
  const gt = useGT();
  const presets = {
    "This week": gt`This week`,
    "This month": gt`This month`,
    "Last month": gt`Last month`,
    Custom: gt`Custom`,
  };
  const presentations = useAtomValue(environmentPresentations.presentationsAtom);
  const environments = [...presentations].filter(
    ([id, p]) =>
      (!filter.environmentId || filter.environmentId === id) && p.connection.phase === "connected",
  );
  const [preset, setPreset] = useState<ClientUsagePreset>("This month");
  const [custom, setCustom] = useState<{ sinceDay: string; untilDay: string }>(() =>
    clientUsageWindow("This month"),
  );
  const [query, setQuery] = useState("");
  const input =
    preset === "Custom"
      ? customClientUsageWindow(custom.sinceDay, custom.untilDay)
      : clientUsageWindow(preset);
  return (
    <AppRouteModal label={gt`Usage by client`}>
      <header className="flex min-h-12 items-center gap-4 border-b ps-5 pe-2">
        <h1 className="flex-1 font-medium">
          <T>Usage by client</T>
        </h1>
        {filter.sectionId && (
          <Link className="text-sm underline" to="/usage" search={{ clients: true }}>
            <T>All clients</T>
          </Link>
        )}
        <Link className="text-sm underline" to="/usage" search={{}}>
          <T>Usage</T>
        </Link>
        <AppRouteModalClose />
      </header>
      <ScrollArea className="min-h-0 flex-1" observeContent>
        <WorkspacePageContainer width="wide">
          <div className="flex flex-wrap items-center gap-2">
            {clientUsagePresets.map((value) => (
              <Button
                key={value}
                size="sm"
                variant={preset === value ? "secondary" : "ghost"}
                aria-pressed={preset === value}
                onClick={() => setPreset(value)}
              >
                {presets[value]}
              </Button>
            ))}
            {!filter.sectionId && (
              <div className="ms-auto">
                <Input
                  type="search"
                  size="sm"
                  aria-label={gt`Find client`}
                  placeholder={gt`Find client`}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </div>
            )}
          </div>
          {preset === "Custom" && (
            <div className="mt-3 flex flex-wrap gap-3 text-xs">
              <label>
                <T>From</T>
                <Input
                  type="date"
                  value={custom.sinceDay}
                  onChange={(e) => setCustom({ ...custom, sinceDay: e.target.value })}
                />
              </label>
              <label>
                <T>Through</T>
                <Input
                  type="date"
                  value={custom.untilDay}
                  onChange={(e) => setCustom({ ...custom, untilDay: e.target.value })}
                />
              </label>
            </div>
          )}
          {input ? (
            <>
              <p className="my-3 text-sm">
                <T>
                  <Var>{input.sinceDay}</Var> through <Var>{input.untilDay}</Var> · Central time ·
                  Includes child and helper chats
                </T>
              </p>
              {environments.length === 0 && (
                <p>
                  <T>Connect to this environment to read usage.</T>
                </p>
              )}
              {environments.map(([id, p]) => (
                <section key={id} className="mb-6">
                  <h2 className="mb-1 text-sm font-semibold">{p.entry.target.label}</h2>
                  <EnvironmentReport
                    environmentId={id}
                    input={input}
                    filter={filter}
                    query={query}
                  />
                </section>
              ))}
            </>
          ) : (
            <p role="alert">
              <T>Enter a valid start and end date.</T>
            </p>
          )}
        </WorkspacePageContainer>
      </ScrollArea>
    </AppRouteModal>
  );
}
