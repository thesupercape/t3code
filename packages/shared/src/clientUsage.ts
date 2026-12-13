// oxlint-disable effecttsgo/global-date -- Calendar arithmetic uses UTC dates after selecting the Central day.
import { UsageDay, type ClientUsageSection, type ClientUsageInput } from "@t3tools/contracts";

export const clientUsagePresets = ["This week", "This month", "Last month", "Custom"] as const;
export type ClientUsagePreset = (typeof clientUsagePresets)[number];

function day(date: Date) {
  return UsageDay.make(date.toISOString().slice(0, 10));
}

export function clientUsageMonth(month: string): ClientUsageInput | null {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return null;
  const first = new Date(month + "-01T00:00:00Z");
  const last = new Date(first);
  last.setUTCMonth(first.getUTCMonth() + 1, 0);
  return { sinceDay: day(first), untilDay: day(last) };
}

export function clientUsageWindow(preset: Exclude<ClientUsagePreset, "Custom">, now = new Date()) {
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  const start = new Date(today + "T00:00:00Z");
  if (preset === "This week") {
    start.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
    return { sinceDay: day(start), untilDay: UsageDay.make(today) };
  }
  if (preset === "Last month") start.setUTCMonth(start.getUTCMonth() - 1, 1);
  return clientUsageMonth(day(start).slice(0, 7))!;
}

export function customClientUsageWindow(from: string, to: string): ClientUsageInput | null {
  const valid = (value: string) =>
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    day(new Date(value)) === value;
  if (!valid(from) || !valid(to) || from > to) return null;
  return { sinceDay: UsageDay.make(from), untilDay: UsageDay.make(to) };
}

function csvCell(value: string) {
  const safe = /^[\s]*[=+@-]|^[\t\r\n]/.test(value) ? "'" + value : value;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export function clientUsageCsv(section: ClientUsageSection) {
  return (
    [
      "client,provider,model,tokens,estimated cost,chat count",
      ...section.rows.map((row) =>
        [
          csvCell(section.clientName),
          csvCell(row.provider + " (" + row.billing + ")"),
          csvCell(row.model),
          row.tokens,
          row.estimatedCostUsd?.toFixed(6) ?? "",
          row.chatCount,
        ].join(","),
      ),
    ].join("\r\n") + "\r\n"
  );
}
