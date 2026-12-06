/* oxlint-disable shadcn/no-unknown-classes -- These classes are defined in today.css. */
import type { TodayEntry } from "@t3tools/contracts";
import { ArrowUpRightIcon } from "lucide-react";
import { useState } from "react";

export function ReviewAnswer({
  review,
  due,
  open,
  onOpen,
}: {
  review: NonNullable<TodayEntry["review"]>;
  due: string;
  open: (() => Promise<boolean>) | undefined;
  onOpen: (at: string) => void;
}) {
  const [status, setStatus] = useState<"opening" | "failed">();
  return (
    <>
      {due ? <p className="today-detail">{due}</p> : null}
      {review.facts.length ? (
        <ul className="today-review-facts">
          {[...new Set(review.facts)].map((fact) => (
            <li key={fact}>{fact}</li>
          ))}
        </ul>
      ) : null}
      {open ? (
        <button
          className="today-open"
          type="button"
          disabled={status === "opening"}
          onClick={async () => {
            const openedAt = new Date().toISOString();
            setStatus("opening");
            const opened = await open().catch(() => false);
            if (opened) onOpen(openedAt);
            setStatus(opened ? undefined : "failed");
          }}
        >
          Open Dragon Review <ArrowUpRightIcon />
        </button>
      ) : (
        <p className="today-detail">Answer in Dragon Review on Elora.</p>
      )}
      {status === "failed" ? <p role="status">Dragon Review could not open. Try again.</p> : null}
    </>
  );
}
