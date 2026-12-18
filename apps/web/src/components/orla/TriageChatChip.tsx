/* oxlint-disable t3code/no-untranslated-copy -- Christine's private English triage link */
import { useNavigate, useRouter } from "@tanstack/react-router";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { usePrimaryEnvironmentId } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { todayViewAtomFamily } from "../today/todayViewAtom";
import { Button } from "../ui/button";
import { triageThreadId } from "./orlaTriage.logic";
import { setTriageRouterValue } from "./triageView";

/** Jumps from a chat to the open triage item that points at it, under its client. */
export function TriageChatChip({
  environmentId,
  threadId,
}: {
  environmentId: EnvironmentId;
  threadId: ThreadId;
}) {
  const primary = usePrimaryEnvironmentId();
  const query = useEnvironmentQuery(
    primary && primary === environmentId
      ? todayViewAtomFamily({ environmentId: primary, input: {} })
      : null,
  );
  const router = useRouter();
  const navigate = useNavigate();
  const items = (query.data?.entries ?? []).filter(
    (row) =>
      row.triage &&
      !row.triage.outcome &&
      (row.triage.threadId === threadId ||
        (threadId.startsWith("triage-") && triageThreadId(row.id) === threadId)),
  );
  const item = items.find((row) => row.triage?.workKind !== "chat_work") ?? items[0];
  if (!item) return null;
  // oxlint-disable-next-line t3code/no-rpc-permission-bypass -- A Connect client name is business data.
  const { client: rawClient } = item;
  const client = rawClient?.trim() || "Unassigned";
  return (
    <div className="w-24 min-w-0 shrink sm:w-auto sm:max-w-48">
      <Button
        variant="outline"
        size="xs"
        className="max-w-full"
        aria-label={"Show this chat's triage item for " + client}
        onClick={() => {
          setTriageRouterValue(router, "triage:focus", item.id);
          setTriageRouterValue(router, "today:show", false);
          void navigate({ to: "/" });
        }}
      >
        <span className="truncate">Triage · {client}</span>
      </Button>
    </div>
  );
}
