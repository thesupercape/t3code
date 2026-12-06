import type { TodayDragon } from "@t3tools/contracts";
import babyDragon from "./assets/baby-dragon.webp";
import headerDragon from "./assets/header-dragon.webp";

export const todayDragons = {
  egg: { name: "Egg dragon", portrait: babyDragon, header: babyDragon },
  lavender: { name: "Lavender dragon", portrait: headerDragon, header: headerDragon },
} satisfies Record<TodayDragon, { name: string; portrait: string; header: string }>;

export const dragonChoices = ["egg", "lavender"] satisfies TodayDragon[];
