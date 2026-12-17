/* oxlint-disable t3code/no-untranslated-copy -- Christine’s private triage controls */
import type { EnvironmentId, TriageChange, TriageChangeOutcome } from "@t3tools/contracts";
import { create } from "zustand";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import type { Point } from "./orlaTriage.logic";
import { formatSourceTimestamp } from "./triageFormat";

type Check = {
  environmentId: EnvironmentId;
  id: string;
  title: string;
  status: "pending" | "checked" | "failed";
  message: string;
  at: number;
};

// A check can outlast the originating view or remove the item altogether.
// Keep the receipt in this window only, across navigation and lane changes.
const useChecks = create<{ items: readonly Check[] }>(() => ({ items: [] }));

function remove(check: Check) {
  useChecks.setState(({ items }) => ({ items: items.filter((item) => item !== check) }));
}

type Change = (change: TriageChange) => Promise<TriageChangeOutcome | string | null>;
type CheckPoint = Pick<
  Point,
  | "id"
  | "refreshId"
  | "clientName"
  | "text"
  | "answerKey"
  | "actionKey"
  | "mayBeStale"
  | "checkedAt"
>;

async function runCheck(environmentId: EnvironmentId, point: CheckPoint, change: Change) {
  const id = point.refreshId ?? point.id;
  const sameItem = (item: Check) => item.id === id && item.environmentId === environmentId;
  if (useChecks.getState().items.some((item) => sameItem(item) && item.status === "pending"))
    return;
  const title = [point.clientName, point.text].filter(Boolean).join(" · ");
  const update = (status: Check["status"], message: string) => {
    const entry = { environmentId, id, title, status, message, at: Date.now() };
    useChecks.setState(({ items }) => ({
      items: [
        entry,
        ...items.filter(
          (item) =>
            !sameItem(item) && (item.status === "pending" || entry.at - item.at < 86_400_000),
        ),
      ],
    }));
  };
  update("pending", "");
  const key = point.answerKey || point.actionKey;
  const result = await change({ action: "refresh", itemId: id, keys: key ? [key] : [] }).catch(
    () => null,
  );
  const outcome = typeof result === "object" ? result : null;
  const success = outcome?.status === "checked";
  const message =
    success || outcome?.status === "unavailable" || outcome?.status === "already_handled"
      ? outcome.message
      : "Couldn’t confirm the result. Refresh the list before trying again.";
  update(success ? "checked" : "failed", message);
  toastManager.add({
    type: success ? "success" : "warning",
    title: (success ? "Just checked · " : "Couldn’t check · ") + title,
    description: message,
  });
}

function whenChecked(at: number, now: number) {
  return now - at < 5 * 60_000
    ? "Just checked"
    : "Checked " + formatSourceTimestamp(new Date(at).toISOString());
}

export function TriageCheck({
  environmentId,
  point,
  change,
  now,
  disabled,
}: {
  environmentId: EnvironmentId;
  point: CheckPoint;
  change: Change | undefined;
  now: number;
  disabled: boolean;
}) {
  const id = point.refreshId ?? point.id;
  const check = useChecks(({ items }) =>
    items.find((item) => item.environmentId === environmentId && item.id === id),
  );
  const pending = check?.status === "pending";
  const checkedAt = Math.max(
    Date.parse(point.checkedAt ?? "") || 0,
    check?.status === "checked" ? check.at : 0,
  );
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5 text-xs">
      <Button
        size="xs"
        variant={point.mayBeStale ? "default" : "outline"}
        disabled={!change || disabled || pending}
        aria-busy={pending}
        onClick={() => change && void runCheck(environmentId, point, change)}
      >
        {pending ? "Checking…" : "Check this"}
      </Button>
      {!pending &&
        (point.mayBeStale ? (
          <strong className="text-warning-foreground">May be out of date</strong>
        ) : checkedAt > 0 ? (
          <span className="text-muted-foreground">{whenChecked(checkedAt, now)}</span>
        ) : null)}
    </span>
  );
}

export function TriageCheckResults({
  environmentId,
  now,
}: {
  environmentId: EnvironmentId;
  now: number;
}) {
  const checks = useChecks(({ items }) => items);
  const results = checks.filter(
    (item) =>
      item.environmentId === environmentId &&
      item.status !== "pending" &&
      now - item.at < 86_400_000,
  );
  if (!results.length) return null;
  return (
    <div className="grid min-w-0 gap-1.5" role="status">
      {results.slice(0, 3).map((item) => (
        <div
          key={item.id}
          className="flex items-start gap-2 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2 text-xs"
        >
          <div className="min-w-0 flex-1">
            <strong>
              {item.status === "checked" ? whenChecked(item.at, now) : "Couldn’t check"} ·{" "}
              {item.title}
            </strong>
            <p>{item.message}</p>
          </div>
          <Button size="xs" variant="ghost" onClick={() => remove(item)}>
            Dismiss
          </Button>
        </div>
      ))}
    </div>
  );
}
