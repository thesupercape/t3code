/* oxlint-disable shadcn/no-unknown-classes -- These classes are defined in today.css. */
import { Link } from "@tanstack/react-router";
import { ArrowUpRightIcon, CheckIcon, PlusIcon, XIcon } from "lucide-react";
import type {
  TodayClientStatus,
  TodayEntry,
  TodayPreferencesChange,
  TodaySnapshot,
} from "@t3tools/contracts";
import { useState } from "react";
import { isElectron } from "../../env";
import { myClients } from "./todayPinnedClients";
import { dragonChoices, todayDragons } from "./todayDragons";
import { chatHref, easternTime } from "./todayLogic";

const colors = [
  { color: "green", name: "Fine" },
  { color: "yellow", name: "Watch" },
  { color: "orange", name: "Alert" },
] satisfies { color: TodayClientStatus; name: string }[];

type ClientRows = ReturnType<typeof myClients>;

function ClientChat({
  chat,
  connected,
}: {
  chat: ClientRows["pins"][number]["chat"];
  connected: ReadonlySet<string>;
}) {
  if (!chat) return <span className="today-pin-no-chat">No active chat</span>;
  const href = chatHref(chat, isElectron, connected.has(chat.environmentId));
  const content = (
    <>
      Open chat <ArrowUpRightIcon aria-hidden />
    </>
  );
  return href.startsWith("/") ? (
    <Link
      className="today-open"
      to="/$environmentId/$threadId"
      params={{ environmentId: chat.environmentId, threadId: chat.threadId }}
    >
      {content}
    </Link>
  ) : (
    <a className="today-open" href={href}>
      {content}
    </a>
  );
}

export function MyClients({
  snapshot,
  rows,
  connected,
  now,
  onChange,
  onReview,
}: {
  snapshot: TodaySnapshot | undefined;
  rows: readonly TodayEntry[];
  connected: ReadonlySet<string>;
  now: number;
  onChange: ((change: TodayPreferencesChange) => Promise<boolean>) | undefined;
  onReview: (key: string) => void;
}) {
  const [picker, setPicker] = useState<"clients" | "dragons" | null>(null);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const { pins, recent, others } = myClients(
    snapshot?.clients ?? [],
    snapshot?.preferences,
    rows,
    now,
  );
  const dragon = snapshot?.preferences?.dragon ?? "egg";
  const canEdit = Boolean(onChange && snapshot?.preferences);
  const reviewUnavailable = snapshot?.unavailable.includes("Dragon Review");
  const change = async (value: TodayPreferencesChange) => {
    if (!canEdit || pending || !onChange) return;
    setPending(true);
    setFailed(false);
    try {
      setFailed(!(await onChange(value)));
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  };
  const pick = (type: typeof picker) => setPicker(picker === type ? null : type);
  const clientChoices = (clients: ClientRows["recent"]) => (
    <div className="today-pin-choices">
      {clients.map(({ key, name }) => (
        <button
          className="today-open"
          type="button"
          key={key}
          aria-disabled={pending}
          onClick={() => void change({ action: "pin", key })}
        >
          <PlusIcon aria-hidden /> {name}
        </button>
      ))}
    </div>
  );

  return (
    <section aria-labelledby="today-my-clients-heading" className="today-my-clients">
      <div className="today-pins-heading">
        <h2 id="today-my-clients-heading">My clients</h2>
        <div className="today-pin-actions">
          <button
            type="button"
            className="today-open"
            onClick={() => pick("clients")}
            disabled={!canEdit}
            aria-expanded={picker === "clients"}
            aria-controls="today-pick-clients"
          >
            <PlusIcon aria-hidden /> Pin clients
          </button>
          <button
            type="button"
            className="today-open"
            onClick={() => pick("dragons")}
            disabled={!canEdit}
            aria-expanded={picker === "dragons"}
            aria-controls="today-pick-dragon"
          >
            <img src={todayDragons[dragon].portrait} alt="" /> My dragon
          </button>
        </div>
      </div>
      {failed ? <p role="status">That change couldn’t be saved. Try again.</p> : null}
      {picker === "clients" ? (
        <div id="today-pick-clients" className="today-pin-picker">
          {recent.length ? (
            <>
              <h3>Worked on in the last 2 days</h3>
              {clientChoices(recent)}
            </>
          ) : null}
          {others.length ? (
            <details>
              <summary>Other clients</summary>
              {clientChoices(others)}
            </details>
          ) : null}
          {!recent.length && !others.length ? <p>No more client sections to pin.</p> : null}
        </div>
      ) : null}
      {picker === "dragons" ? (
        <div
          id="today-pick-dragon"
          className="today-dragon-picker"
          role="group"
          aria-label="Choose your dragon"
        >
          {dragonChoices.map((id) => (
            <button
              type="button"
              className="today-open"
              key={id}
              aria-pressed={id === dragon}
              aria-disabled={pending}
              onClick={() => void change({ action: "dragon", dragon: id })}
            >
              <img src={todayDragons[id].portrait} alt="" />
              {todayDragons[id].name} {id === dragon ? <CheckIcon aria-hidden /> : null}
            </button>
          ))}
        </div>
      ) : null}
      {pins.length ? (
        <ul className="today-pin-list">
          {pins.map((pin) => {
            const last = pin.lastAt ? easternTime(pin.lastAt, now) : null;
            const counts = [
              `${pin.waiting} waiting ${pin.waiting === 1 ? "chat" : "chats"}`,
              reviewUnavailable
                ? "Review unavailable"
                : `${pin.questions.length} review ${pin.questions.length === 1 ? "question" : "questions"}`,
            ];
            return (
              <li className="today-pin" data-color={pin.color} key={pin.key}>
                <div className="today-pin-copy">
                  <h3>
                    <img src={todayDragons[dragon].portrait} alt="" /> {pin.name}
                  </h3>
                  <p>{counts.join(" · ")}</p>
                  {last ? (
                    <p>
                      Last worked <time dateTime={pin.lastAt ?? undefined}>{last}</time>
                    </p>
                  ) : (
                    <p>No recent work recorded</p>
                  )}
                </div>
                <div className="today-pin-controls">
                  <div
                    className="today-pin-colors"
                    role="group"
                    aria-label={`Status for ${pin.name}`}
                  >
                    {colors.map(({ color, name }) => (
                      <button
                        key={color}
                        type="button"
                        data-color={color}
                        aria-pressed={pin.color === color}
                        aria-label={`${name} (${color})`}
                        aria-disabled={!canEdit || pending}
                        onClick={() => void change({ action: "color", key: pin.key, color })}
                      >
                        <span aria-hidden /> {name}
                      </button>
                    ))}
                  </div>
                  <div className="today-pin-links">
                    <ClientChat chat={pin.chat} connected={connected} />
                    <button type="button" className="today-open" onClick={() => onReview(pin.key)}>
                      Dragon Review
                    </button>
                    <button
                      type="button"
                      className="today-unpin"
                      aria-label={`Unpin ${pin.name}`}
                      aria-disabled={!canEdit || pending}
                      onClick={() => void change({ action: "unpin", key: pin.key })}
                    >
                      <XIcon aria-hidden />
                    </button>
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      ) : (
        <p className="today-pins-empty">
          {snapshot?.preferences
            ? "Pin the clients you’re working on to find them here."
            : "Checking your pins…"}
        </p>
      )}
    </section>
  );
}
