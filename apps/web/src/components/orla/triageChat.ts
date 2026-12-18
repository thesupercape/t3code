import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useLocation, useRouter } from "@tanstack/react-router";
import { randomUUID } from "../../lib/utils";

export interface TriageBrief {
  itemId: string;
  clientName: string;
  title: string;
  facts: readonly { label: string; text: string }[];
  suggestions: readonly string[];
}

declare module "@tanstack/react-router" {
  interface HistoryState {
    triageVisit?: string;
  }
}

// Keep card contents out of URLs, history and storage. Only the explicit visit gets the panel.
type Visit = { threadKey: string; brief: TriageBrief };
const visits = new WeakMap<object, Map<string, Visit>>();

export function prepareTriageVisit(router: object, ref: ScopedThreadRef, brief: TriageBrief) {
  const map = visits.get(router) ?? new Map<string, Visit>();
  visits.set(router, map);
  const token = randomUUID();
  if (map.size >= 32) map.delete(map.keys().next().value!);
  map.set(token, { threadKey: scopedThreadKey(ref), brief });
  return { triageVisit: token };
}

export function useTriageVisit() {
  const router = useRouter();
  const token = useLocation({ select: (location) => location.state.triageVisit });
  return token ? visits.get(router)?.get(token) : undefined;
}

export function useTriageBrief(threadKey: string | null) {
  const visit = useTriageVisit();
  return visit?.threadKey === threadKey ? visit.brief : null;
}

export function triageContext(brief: TriageBrief) {
  return [
    [brief.clientName, brief.title].join(" · "),
    ...brief.facts.map(({ label, text }) => label + " · " + text),
  ].join("\n");
}
