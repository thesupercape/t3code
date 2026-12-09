/* oxlint-disable shadcn/no-unknown-classes -- These classes are defined in today.css. */
import type { TodayCollection, TodayDragon } from "@t3tools/contracts";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { newlyHatchedDragons } from "./rewardPolicy";
import { todayDragons } from "./todayDragons";

const names = new Intl.ListFormat("en", { style: "long", type: "conjunction" });

function viewingToday() {
  return document.visibilityState === "visible" && document.hasFocus();
}

export function TodayHatch({
  collection,
  live,
  onClaim,
}: {
  collection: TodayCollection | undefined;
  live: boolean;
  onClaim: ((dragon: TodayDragon) => Promise<boolean>) | undefined;
}) {
  const previous = useRef<TodayCollection | undefined>(undefined);
  const seen = useRef(new Set<TodayDragon>());
  const lifetime = useRef(0);
  const [queue, setQueue] = useState<TodayDragon[][]>([]);
  const active = queue[0];

  const claim = useEffectEvent(async (dragons: TodayDragon[]) => {
    if (!onClaim || !dragons.length || !viewingToday()) return;
    const connection = lifetime.current;
    const confirmed = await Promise.all(
      dragons.map(async (dragon) => {
        try {
          return (await onClaim(dragon)) ? dragon : null;
        } catch {
          return null;
        }
      }),
    );
    const hatched = confirmed.filter((dragon) => dragon !== null);
    if (connection === lifetime.current && viewingToday() && hatched.length) {
      setQueue((current) => [...current, hatched]);
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Drop outstanding claims when this view or its connection ends.
  useEffect(() => {
    if (!live) return;
    return () => {
      lifetime.current += 1;
    };
  }, [live]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Claim live hatches once through the server before celebrating.
  useEffect(() => {
    if (!live || !collection) {
      previous.current = undefined;
      return;
    }
    if (previous.current && collection.revision < previous.current.revision) return;
    const hatched = newlyHatchedDragons(previous.current, collection).filter(
      (dragon) => !seen.current.has(dragon),
    );
    previous.current = collection;
    for (const dragon of hatched) seen.current.add(dragon);
    void claim(hatched);
  }, [collection, live]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Dismiss this transient announcement after it has been read.
  useEffect(() => {
    if (!active) return;
    const timer = window.setTimeout(() => setQueue((current) => current.slice(1)), 4400);
    return () => window.clearTimeout(timer);
  }, [active]);

  return (
    <div role="status" aria-atomic="true">
      {active ? (
        <div className="today-hatch" key={active.join(",")}>
          <div className="today-hatch-dragons">
            {active.map((id) => (
              <img key={id} src={todayDragons[id].badge} width="48" height="48" alt="" />
            ))}
          </div>
          <p>{names.format(active.map((id) => todayDragons[id].name))} hatched!</p>
        </div>
      ) : null}
    </div>
  );
}
