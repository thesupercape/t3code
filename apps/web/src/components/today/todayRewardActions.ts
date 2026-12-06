import { resolvedRequestKey } from "./rewardPolicy";

const resolved = new Map<string, number>();

export function recordTodayResponse(environmentId: string, threadId: string, requestId: string) {
  const now = Date.now();
  for (const [key, at] of resolved) {
    if (now - at > 5 * 60_000) resolved.delete(key);
  }
  resolved.set(resolvedRequestKey(environmentId, threadId, requestId), now);
}

export function recentTodayResponses() {
  const now = Date.now();
  return new Set([...resolved].filter(([, at]) => now - at <= 5 * 60_000).map(([key]) => key));
}
