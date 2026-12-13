/* oxlint-disable t3code/no-untranslated-copy -- RSQ Connect is Christine's internal English bookkeeping workspace */
import { connectClientForSection, type ConnectClient } from "@t3tools/contracts";

export { connectClientForSection, type ConnectClient };

/**
 * Links from a client section into RSQ Connect. The section names its client by
 * firm code ("HT FALR Faler Roofing") or by its saved company name; Connect
 * matches those against its own client list, so there is no second list here.
 */
export const CONNECT_ORIGIN = "https://elora-1.taila26515.ts.net:3463";
/** Direct local link to RSQ Connect's Review Open Items screen. */
export const CONNECT_REVIEW_OPEN_ITEMS_URL = "http://127.0.0.1:3462/#review-open-items";
/** Elora's T3 on the tailnet, used when this window runs from the desktop's loopback server. */
const ELORA_T3_ORIGIN = "https://elora-1.taila26515.ts.net:3774";

export const CONNECT_LISTS = [
  { id: "tasks", label: "One-off tasks" },
  { id: "close", label: "Monthly close" },
  { id: "work", label: "Agent work" },
  { id: "accounts", label: "Bank accounts" },
  { id: "info", label: "Client details" },
  { id: "communication", label: "Communication" },
] as const;
export type ConnectList = (typeof CONNECT_LISTS)[number]["id"];
const DEFAULT_CONNECT_LIST: ConnectList = "tasks";

/** Plain display name for tooltips and notices; uses the saved company name on inherited child sections. */
export function connectClientDisplayName(client: ConnectClient): string {
  if (client.clientName && !client.code && !client.name) return client.clientName;
  return client.label;
}

/** Add-task links target Monthly close if picked for that client, otherwise One-off tasks. */
export function connectTaskListFor(list: ConnectList): "close" | "tasks" {
  return list === "close" ? "close" : "tasks";
}

function clientParams(client: ConnectClient, list: ConnectList): URLSearchParams {
  const params = new URLSearchParams({ label: client.label });
  if (client.code) params.set("code", client.code);
  if (client.name) params.set("name", client.name);
  if (client.clientName) params.set("client", client.clientName);
  params.set("list", list);
  return params;
}

export function seeInConnectUrl(client: ConnectClient, list: ConnectList): string {
  return `${CONNECT_ORIGIN}/#from-t3?${clientParams(client, list)}`;
}

/** One send is one Connect request; reopening the same link shows the saved task instead of adding another. */
export function connectRequestId(threadId: string, sentAt: number): string {
  const safe = threadId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 120);
  return `t3-${safe}-${sentAt.toString(36)}`;
}

export function sendToConnectUrl(
  client: ConnectClient | null,
  item: { readonly title: string; readonly chatUrl: string; readonly requestId: string },
  list: ConnectList = "tasks",
): string {
  const params = client
    ? clientParams(client, connectTaskListFor(list))
    : new URLSearchParams({ choose: "1", list: "tasks" });
  params.set("add", "1");
  params.set("title", item.title.trim().slice(0, 250));
  params.set("chat", item.chatUrl);
  params.set("request", item.requestId);
  return `${CONNECT_ORIGIN}/#from-t3?${params}`;
}

/** A link that opens this chat from Connect, on any of her devices on the tailnet. */
export function chatUrlForConnect(
  environmentId: string,
  threadId: string,
  currentOrigin: string | undefined,
): string {
  let base = ELORA_T3_ORIGIN;
  if (currentOrigin) {
    try {
      const url = new URL(currentOrigin);
      const loopback = ["127.0.0.1", "localhost", "[::1]", "0.0.0.0"].includes(url.hostname);
      if ((url.protocol === "https:" || url.protocol === "http:") && !loopback) base = url.origin;
    } catch {
      // Keep Elora's address.
    }
  }
  return `${base}/${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`;
}

export const CONNECT_LIST_PICKS_KEY = "t3code:connect-list-picks:v1";

export function connectListFor(
  picks: Readonly<Record<string, string>>,
  client: ConnectClient,
): ConnectList {
  const pick = picks[client.key] ?? picks[client.label];
  return CONNECT_LISTS.some((list) => list.id === pick)
    ? (pick as ConnectList)
    : DEFAULT_CONNECT_LIST;
}

export function connectListLabel(list: ConnectList): string {
  return CONNECT_LISTS.find((entry) => entry.id === list)?.label ?? "One-off tasks";
}
