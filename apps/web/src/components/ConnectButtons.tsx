/* oxlint-disable t3code/no-untranslated-copy -- RSQ Connect is Christine's internal English bookkeeping workspace */
import { ChevronDownIcon, ExternalLinkIcon, ListPlusIcon } from "lucide-react";
import * as Schema from "effect/Schema";
import {
  CONNECT_LISTS,
  CONNECT_LIST_PICKS_KEY,
  chatUrlForConnect,
  connectClientDisplayName,
  connectListFor,
  connectListLabel,
  connectRequestId,
  connectTaskListFor,
  seeInConnectUrl,
  sendToConnectUrl,
  type ConnectClient,
  type ConnectList,
} from "~/connectLinks";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { readLocalApi } from "~/localApi";
import { Button } from "./ui/button";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "./ui/menu";
import { SharedTooltipTrigger } from "./ui/shared-tooltip";
import { toastManager } from "./ui/toast";

const ListPicks = Schema.Record(Schema.String, Schema.String);

function useConnectList(
  client: ConnectClient,
): readonly [ConnectList, (list: ConnectList) => void] {
  const [picks, setPicks] = useLocalStorage(CONNECT_LIST_PICKS_KEY, {}, ListPicks);
  return [
    connectListFor(picks, client),
    (list) => setPicks((current) => ({ ...current, [client.key]: list })),
  ] as const;
}

async function openConnect(url: string): Promise<boolean> {
  try {
    const api = readLocalApi();
    if (api) {
      await api.shell.openExternal(url);
      return true;
    }
    const popup = window.open(url, "_blank", "noopener,noreferrer");
    if (!popup) {
      toastManager.add({
        type: "error",
        title: "RSQ Connect did not open",
        description:
          "Nothing was saved or sent. Check if your browser blocked the new tab, then try again.",
      });
      return false;
    }
    return true;
  } catch {
    toastManager.add({
      type: "error",
      title: "RSQ Connect did not open",
      description: "Nothing was saved or sent. Please try again.",
    });
    return false;
  }
}

function seeInConnectDescription(client: ConnectClient, list: ConnectList): string {
  const clientName = connectClientDisplayName(client);
  const listName = connectListLabel(list);
  if (client.multipleClients) {
    return `Opens RSQ Connect so you can pick which client in ${clientName} to view (${listName}). View only: nothing is changed or sent to the client.`;
  }
  return `Opens ${clientName} in RSQ Connect (${listName}). View only: nothing is changed or sent to the client.`;
}

function addTaskDescription(client: ConnectClient | null, list: ConnectList): string {
  const targetList = connectTaskListFor(list);
  const listName = connectListLabel(targetList);
  const reassurance =
    "Nothing is saved until you click Add task, so you can review or cancel. Nothing is ever sent to the client, and this chat stays as it is.";
  if (!client) {
    return `Opens RSQ Connect so you can pick a client, then opens the Add task form prefilled with this chat's title and a link back here. ${reassurance}`;
  }
  const clientName = connectClientDisplayName(client);
  if (client.multipleClients) {
    return `Opens RSQ Connect so you can pick which client in ${clientName}, then opens the Add task form prefilled with this chat's title and a link back here. ${reassurance}`;
  }
  return `Opens RSQ Connect's Add task form for ${clientName} (${listName}), prefilled with this chat's title and a link back here. ${reassurance}`;
}

/** Opens the client's page in RSQ Connect on the list she last picked for that client. */
export function SeeInConnectButton({
  client,
  compact = false,
  onOpen,
}: {
  client: ConnectClient;
  compact?: boolean;
  onOpen?: () => void;
}) {
  const [list, setList] = useConnectList(client);
  const clientName = connectClientDisplayName(client);
  const open = (target: ConnectList) => {
    onOpen?.();
    void openConnect(seeInConnectUrl(client, target));
  };
  const tooltip = (
    <span className="block max-w-72 py-1 text-sm leading-snug whitespace-normal">
      {seeInConnectDescription(client, list)}
    </span>
  );
  if (compact)
    return (
      <SharedTooltipTrigger
        side="right"
        label={tooltip}
        render={
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={`See ${clientName} in Connect`}
            data-connect-see={client.key}
            onClick={() => open(list)}
          />
        }
      >
        <ExternalLinkIcon aria-hidden />
      </SharedTooltipTrigger>
    );
  return (
    <div
      className="inline-flex min-w-0 shrink-0 items-center gap-0.5"
      data-connect-see={client.key}
    >
      <SharedTooltipTrigger
        side="bottom"
        align="end"
        label={tooltip}
        render={
          <Button
            variant="outline"
            size="xs"
            aria-label={`See ${clientName} in Connect`}
            onClick={() => open(list)}
          />
        }
      >
        <ExternalLinkIcon aria-hidden />
        <span className="hidden sm:inline">See in Connect</span>
      </SharedTooltipTrigger>
      <Menu>
        <MenuTrigger
          render={
            <Button
              variant="ghost-muted"
              size="icon-xs"
              aria-label={`Choose the Connect list for ${clientName}`}
            />
          }
        >
          <ChevronDownIcon aria-hidden />
        </MenuTrigger>
        <MenuPopup align="end">
          <MenuRadioGroup value={list}>
            {CONNECT_LISTS.map((entry) => (
              <MenuRadioItem
                key={entry.id}
                value={entry.id}
                closeOnClick
                onClick={() => {
                  setList(entry.id);
                  open(entry.id);
                }}
              >
                {entry.label}
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuPopup>
      </Menu>
    </div>
  );
}

/** Opens Connect's prefilled Add task form for this chat, with a link back to the chat. */
export function SendToConnectButton({
  client,
  environmentId,
  threadId,
  title,
}: {
  client: ConnectClient | null;
  environmentId: string;
  threadId: string;
  title: string;
}) {
  const [list] = useConnectList(client ?? { key: "unfiled", label: "Choose client" });
  const targetList = connectTaskListFor(list);
  const listName = connectListLabel(targetList);
  const clientName = client ? connectClientDisplayName(client) : "";
  const ariaLabel = !client
    ? "Add task in Connect"
    : !client.multipleClients && targetList === "close"
      ? `Add task in Connect for ${clientName} (${listName})`
      : `Add task in Connect for ${clientName}`;
  return (
    <SharedTooltipTrigger
      side="bottom"
      align="end"
      label={
        <span className="block max-w-80 py-1 text-sm leading-snug whitespace-normal">
          {addTaskDescription(client, list)}
        </span>
      }
      render={
        <Button
          variant="outline"
          size="xs"
          className="shrink-0"
          aria-label={ariaLabel}
          data-connect-send={client?.key ?? "unfiled"}
          onClick={() => {
            const url = sendToConnectUrl(
              client,
              {
                title,
                chatUrl: chatUrlForConnect(environmentId, threadId, window.location.origin),
                requestId: connectRequestId(threadId, Date.now()),
              },
              list,
            );
            void openConnect(url).then((didOpen) => {
              if (!didOpen) return;
              toastManager.add({
                type: "info",
                title: "Opened Add task in RSQ Connect",
                description:
                  client && !client.multipleClients
                    ? `Prefilled for ${clientName} (${listName}). Nothing is saved until you click Add task, and nothing is sent to the client.`
                    : "Pick a client in Connect to fill the Add task form. Nothing is saved until you click Add task, and nothing is sent to the client.",
              });
            });
          }}
        />
      }
    >
      <ListPlusIcon aria-hidden />
      <span className="hidden sm:inline">Add task in Connect</span>
    </SharedTooltipTrigger>
  );
}
