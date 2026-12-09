/* oxlint-disable shadcn/no-unknown-classes -- These classes are defined in today.css. */
import type { TodayCollection, TodayDragon } from "@t3tools/contracts";
import { CheckIcon, ChevronDownIcon, LockKeyholeIcon } from "lucide-react";
import { useRef, useState, type KeyboardEvent } from "react";
import { starterDragons, todayDragons } from "./todayDragons";

type DragonEntry = TodayCollection["dragons"][number];
type DragonProgress = NonNullable<DragonEntry["progress"]>;

const hatchDate = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

function goalLabel(metric: DragonProgress["metric"], count: number) {
  switch (metric) {
    case "answers":
      return count === 1 ? "answer" : "answers";
    case "finished":
      return count === 1 ? "finished card" : "finished cards";
    case "fine":
      return count === 1 ? "client pin marked Fine" : "client pins marked Fine";
    case "chats":
      return count === 1 ? "chat reply" : "chat replies";
  }
}

function HatchProgress({ progress, label }: { progress: DragonProgress; label: string }) {
  return (
    <progress
      className="today-progress"
      value={Math.min(progress.done, progress.total)}
      max={Math.max(progress.total, 1)}
      aria-label={label}
    />
  );
}

function moveInCollection(event: KeyboardEvent<HTMLDivElement>) {
  const { key, currentTarget: grid } = event;
  if (
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    event.shiftKey ||
    (key !== "ArrowLeft" && key !== "ArrowRight" && key !== "ArrowUp" && key !== "ArrowDown")
  ) {
    return;
  }

  const cards = Array.from(grid.querySelectorAll("button"));
  const index = cards.findIndex((card) => card === event.target);
  if (index < 0) return;
  const step =
    key === "ArrowUp" || key === "ArrowDown"
      ? getComputedStyle(grid).gridTemplateColumns.split(" ").length
      : 1;
  const offset = key === "ArrowLeft" || key === "ArrowUp" ? -step : step;
  const target = cards[index + offset];
  if (!target) return;

  event.preventDefault();
  target.focus();
}

export function TodayDragonCollection({
  collection,
  selected,
  onSelect,
}: {
  collection: TodayCollection | undefined;
  selected: TodayDragon;
  onSelect: ((dragon: TodayDragon) => Promise<boolean>) | undefined;
}) {
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const chosen = todayDragons[selected];
  const dragons =
    collection?.dragons ?? starterDragons.map((id) => ({ id, hatchedOn: null, progress: null }));
  const next = collection?.dragons.find((dragon) => dragon.hatchedOn === null);
  const progress = next?.progress;
  const remaining = progress ? Math.max(0, progress.total - progress.done) : null;
  const hatched = collection
    ? dragons.filter((dragon) => dragon.hatchedOn !== null).length
    : dragons.length;
  const nextLabel = next
    ? progress && remaining !== null
      ? `${todayDragons[next.id].name} hatches in ${remaining} more ${goalLabel(progress.metric, remaining)}`
      : `${todayDragons[next.id].name} is next to hatch`
    : "All dragons hatched";

  const select = async (id: TodayDragon) => {
    if (!onSelect || id === selected || pending) return;
    setPending(true);
    setFailed(false);
    try {
      setFailed(!(await onSelect(id)));
    } catch {
      setFailed(true);
    } finally {
      setPending(false);
    }
  };

  return (
    <section
      className="today-collection"
      aria-labelledby="today-dragons-heading"
      onKeyDown={(event) => {
        if (!open || event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        trigger.current?.focus();
      }}
    >
      <div className="today-collection-head">
        <h2 id="today-dragons-heading">
          <button
            type="button"
            className="today-collection-toggle"
            aria-expanded={open}
            aria-controls="today-dragon-collection"
            aria-label="My dragons"
            aria-describedby="today-dragon-count"
            onClick={() => setOpen(!open)}
            ref={trigger}
          >
            <img src={chosen.badge} width="44" height="44" alt="" />
            <span>
              My dragons
              <small id="today-dragon-count">
                {hatched} of {dragons.length} hatched
              </small>
            </span>
            <ChevronDownIcon aria-hidden />
          </button>
        </h2>
        {collection ? (
          <div className="today-next-hatch">
            {next ? (
              <img src={todayDragons[next.id].egg} width="42" height="42" alt="" />
            ) : (
              <CheckIcon aria-hidden />
            )}
            <div>
              <p>{nextLabel}</p>
              {progress ? <HatchProgress progress={progress} label={nextLabel} /> : null}
            </div>
          </div>
        ) : null}
      </div>
      <div id="today-dragon-collection" hidden={!open} className="today-collection-body">
        {failed ? (
          <p className="today-dragon-error" role="status">
            That dragon couldn’t be selected. Try again.
          </p>
        ) : null}
        {open ? (
          <div
            className="today-dragon-grid"
            role="group"
            aria-label="Dragon collection"
            onKeyDown={moveInCollection}
          >
            {dragons.map(({ id, hatchedOn, progress }) => {
              const dragon = todayDragons[id];
              const locked = !!collection && hatchedOn === null;
              const active = selected === id;
              const goal = progress
                ? `${progress.done} of ${progress.total} ${goalLabel(progress.metric, progress.total)}`
                : null;
              return (
                <div
                  key={id}
                  className="today-dragon-card"
                  data-dragon={id}
                  data-active={active || undefined}
                >
                  <button
                    type="button"
                    className="today-dragon-choice"
                    aria-disabled={locked || !onSelect || pending || undefined}
                    aria-pressed={locked ? undefined : active}
                    aria-label={dragon.name}
                    aria-describedby={
                      locked
                        ? `today-dragon-goal-${id}`
                        : hatchedOn
                          ? `today-dragon-personality-${id} today-dragon-date-${id}`
                          : `today-dragon-personality-${id}`
                    }
                    onClick={() => {
                      if (!locked) void select(id);
                    }}
                  >
                    <span className="today-dragon-art">
                      <img
                        src={locked ? dragon.egg : dragon.portrait}
                        width="72"
                        height="72"
                        alt=""
                      />
                      {locked ? (
                        <LockKeyholeIcon aria-hidden />
                      ) : active ? (
                        <CheckIcon aria-hidden />
                      ) : null}
                    </span>
                    <span className="today-dragon-name">{dragon.name}</span>
                    {!locked ? (
                      <span
                        id={`today-dragon-personality-${id}`}
                        className="today-dragon-personality"
                      >
                        {dragon.personality}
                      </span>
                    ) : null}
                    {hatchedOn ? (
                      <span id={`today-dragon-date-${id}`} className="today-dragon-date">
                        Hatched{" "}
                        <time dateTime={hatchedOn}>
                          {hatchDate.format(new Date(`${hatchedOn}T00:00:00Z`))}
                        </time>
                      </span>
                    ) : locked ? (
                      <span className="today-dragon-date">Egg</span>
                    ) : null}
                  </button>
                  {locked ? (
                    <div id={`today-dragon-goal-${id}`} className="today-dragon-goal">
                      <p>{goal ?? "Hatch progress pending"}</p>
                      {progress && goal ? (
                        <HatchProgress progress={progress} label={`${dragon.name}: ${goal}`} />
                      ) : null}
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : null}
      </div>
    </section>
  );
}
