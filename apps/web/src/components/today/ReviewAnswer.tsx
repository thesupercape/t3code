/* oxlint-disable shadcn/no-unknown-classes -- These classes are defined in today.css. */
import type { TodayEntry, TodayReviewAnswer, TodayReviewResult } from "@t3tools/contracts";
import { useId, useState } from "react";

export type SaveReview = (answer: TodayReviewAnswer) => Promise<TodayReviewResult>;

export function ReviewAnswer({
  review,
  save,
}: {
  review: NonNullable<TodayEntry["review"]>;
  save: SaveReview | undefined;
}) {
  const formId = useId();
  const [choice, setChoice] = useState("");
  const [note, setNote] = useState("");
  const [attempt, setAttempt] = useState<TodayReviewAnswer>();
  const [status, setStatus] = useState<TodayReviewResult | "saving">();
  const required = review.choices.find((item) => item.id === choice)?.noteRequired ?? false;
  const uncertain = status === "unavailable";
  const message =
    status === "saved"
      ? "Your answer was saved in Dragon Review."
      : status === "changed"
        ? "This card changed. Open it again before answering."
        : status === "invalid"
          ? "Choose an answer and fill in the note if it is required."
          : uncertain
            ? "Couldn’t confirm the save. Try checking this answer again."
            : null;

  return (
    <details className="today-review">
      <summary>Review and answer</summary>
      {review.facts.length ? (
        <ul>
          {[...new Set(review.facts)].map((fact) => (
            <li key={fact}>{fact}</li>
          ))}
        </ul>
      ) : null}
      {save && status !== "saved" && status !== "changed" ? (
        <form
          onSubmit={async (event) => {
            event.preventDefault();
            if (status === "saving") return;
            const input =
              uncertain && attempt
                ? attempt
                : {
                    id: review.id,
                    version: review.version,
                    choice,
                    note,
                    at: new Date().toISOString(),
                  };
            setAttempt(input);
            setStatus("saving");
            setStatus(await save(input).catch(() => "unavailable"));
          }}
        >
          <div>
            <label htmlFor={formId + "-choice"}>Your answer</label>
            <select
              id={formId + "-choice"}
              required
              value={choice}
              disabled={status === "saving" || uncertain}
              onChange={(event) => setChoice(event.currentTarget.value)}
            >
              <option value="">Choose an answer</option>
              {review.choices.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor={formId + "-note"}>
              {required ? "Your note" : "Your note (optional)"}
            </label>
            <textarea
              id={formId + "-note"}
              required={required}
              maxLength={4000}
              value={note}
              disabled={status === "saving" || uncertain}
              onChange={(event) => setNote(event.currentTarget.value)}
            />
          </div>
          <button type="submit" disabled={status === "saving"}>
            {status === "saving" ? "Checking…" : uncertain ? "Check this answer" : "Save answer"}
          </button>
        </form>
      ) : null}
      {message ? (
        <p className="today-detail" role="status">
          {message}
        </p>
      ) : !save ? (
        <p className="today-detail">Answers are unavailable here right now.</p>
      ) : null}
    </details>
  );
}
