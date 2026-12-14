/* oxlint-disable effecttsgo/global-fetch -- Host status comes from launchd and the existing Fleet collector. */
import * as DateTime from "effect/DateTime";
import type { TodayEntry } from "@t3tools/contracts";
import { emptyEntry, execute } from "./TodayT3.ts";

export type TodaySource = { entries: TodayEntry[]; unavailable: string[] };
type Job = {
  id: string;
  kind: string;
  title: string;
  started?: number;
  ended?: number;
  last?: number;
  state: string;
  client: string | null;
  result: string | null;
  activity: { label: string }[];
};
type FleetMac = {
  name: string;
  status: string;
  agents: Job[];
  services: string[];
  sources: { name: string; status: string; detail?: string }[];
};

const serviceNames: Record<string, string> = {
  "harvest-week": "Harvest weekly time check",
  "codexdeck.scorecard": "Work summary for the Deck",
  "codexdeck.chats": "Chat updates for the Deck",
  "codexdeck.server": "Deck service",
  "codexdeck.tunnel": "Millie’s connection to the Deck",
  "codexdeck.waiting": "Questions waiting for you in the Deck",
  "codexdeck.millie-collect": "Collect work updates from Millie",
  "codexdeck.phone": "Deck on the phone",
  "codexdeck.next-step": "Next steps in the Deck",
  "agent-fleet-view": "Agent activity viewer",
  "agent-fleet-view-v2": "Agent activity viewer, updated version",
  "agent-fleet-view-phone": "Agent activity on the phone",
  "worker-mcp-browser": "Connection to bookkeeping websites",
  "worker-mcp": "Bookkeeping app connections",
  "tailscale-keepup": "Connection between the Macs",
  "shared-workspace.sync": "Sync the shared workroom",
  "codex-usage-pacer": "Space out background work",
  "clients-on-hold-refresh": "Refresh the client hold list",
};

const iso = (epoch: number | undefined) =>
  epoch ? DateTime.formatIso(DateTime.makeUnsafe(epoch * 1000)) : null;
const human = (name: string) =>
  name
    .replace(/^\d+[a-z]?\s+|^com\.christine\./g, "")
    .replace(/[._-]+/g, " ")
    .replace(/^\w/, (letter) => letter.toUpperCase());

export async function readBackground(): Promise<TodaySource> {
  const unavailable: string[] = [];
  const response = await fetch("http://127.0.0.1:8796/api/fleet", {
    signal: AbortSignal.timeout(12_000),
  });
  if (!response.ok) throw new Error("Background work unavailable");
  const fleet = (await response.json()) as { machines: FleetMac[] };
  const machines = await Promise.all(
    fleet.machines.map(async (mac) => {
      const name = /^millie/i.test(mac.name)
        ? "Millie"
        : /^(?:elora|mavis)/i.test(mac.name)
          ? "Mavis"
          : mac.name;
      const launchStatus = new Map<string, { pid: string; exit: string }>();
      try {
        const list =
          name === "Mavis"
            ? await execute("/bin/launchctl", ["list"])
            : await execute("/usr/bin/ssh", [
                "-o",
                "BatchMode=yes",
                "-o",
                "ConnectTimeout=4",
                "millie-codex",
                "/bin/launchctl list",
              ]);
        for (const line of list.split("\n")) {
          const [pid, exit, label] = line.trim().split(/\s+/);
          if (label?.startsWith("com.christine.") && pid && exit)
            launchStatus.set(label, { pid, exit });
        }
      } catch {
        unavailable.push(`${name}’s background services`);
      }
      const runner = mac.sources.find((source) => source.name === "Background runner");
      // Fleet represents Millie's unpublished history with an empty unavailable runner entry.
      if (runner?.status !== "ok" && (name === "Mavis" || runner?.detail)) {
        unavailable.push(`${name}’s background jobs`);
      }
      const services = [...new Set([...mac.services, ...launchStatus.keys()])]
        .filter((label) => label.startsWith("com.christine."))
        .map((label): TodayEntry => {
          const state = launchStatus.get(label);
          const status =
            state === undefined
              ? null
              : state.pid !== "-"
                ? "Running"
                : state.exit === "0"
                  ? "Waiting"
                  : "Last run did not finish";
          return {
            ...emptyEntry,
            id: label,
            area: "working",
            machine: name,
            title: serviceNames[label.slice("com.christine.".length)] ?? human(label),
            status,
            nextAction:
              state === undefined
                ? ""
                : state.pid !== "-"
                  ? "The service is running."
                  : state.exit === "0"
                    ? "This starts automatically."
                    : "Otis checks this service.",
            destination: `Background work on ${name}`,
          };
        });
      const jobs = mac.agents
        .filter((job) => job.kind === "Background")
        .map((job): TodayEntry => {
          const ended = job.state === "finished";
          const failed = /status [1-9]\d*$/.test(job.activity.at(-1)?.label ?? "");
          return {
            ...emptyEntry,
            id: job.id,
            area: "working",
            machine: name,
            client: job.client,
            title: human(job.title),
            status: ended
              ? failed
                ? "Did not finish"
                : "Finished"
              : job.state === "stuck"
                ? "Quiet for a while"
                : "Running",
            detail: job.state === "stuck" ? "No new activity for at least 30 minutes." : null,
            lastAt: iso(ended ? job.ended : (job.started ?? job.last)),
            nextAction:
              failed || job.state === "stuck"
                ? "Otis checks this job."
                : ended
                  ? ""
                  : "The agent is working.",
            destination: job.result ? `Job report on ${name}` : `Background work on ${name}`,
          };
        });
      return [...jobs, ...services];
    }),
  );
  return { entries: machines.flat(), unavailable };
}
