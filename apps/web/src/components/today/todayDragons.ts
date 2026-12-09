import type { TodayDragon } from "@t3tools/contracts";
import babyDragon from "./assets/baby-dragon.webp";
import headerDragon from "./assets/header-dragon.webp";
import cloverBadge from "./assets/dragons/clover-badge.webp";
import cloverEgg from "./assets/dragons/clover-egg.webp";
import cloverPortrait from "./assets/dragons/clover-portrait.webp";
import eggBadge from "./assets/dragons/egg-badge.webp";
import eggShell from "./assets/dragons/egg-egg.webp";
import emberBadge from "./assets/dragons/ember-badge.webp";
import emberEgg from "./assets/dragons/ember-egg.webp";
import emberPortrait from "./assets/dragons/ember-portrait.webp";
import figBadge from "./assets/dragons/fig-badge.webp";
import figEgg from "./assets/dragons/fig-egg.webp";
import figPortrait from "./assets/dragons/fig-portrait.webp";
import honeyBadge from "./assets/dragons/honey-badge.webp";
import honeyEgg from "./assets/dragons/honey-egg.webp";
import honeyPortrait from "./assets/dragons/honey-portrait.webp";
import lavenderBadge from "./assets/dragons/lavender-badge.webp";
import lavenderEgg from "./assets/dragons/lavender-egg.webp";
import pebbleBadge from "./assets/dragons/pebble-badge.webp";
import pebbleEgg from "./assets/dragons/pebble-egg.webp";
import pebblePortrait from "./assets/dragons/pebble-portrait.webp";
import rippleBadge from "./assets/dragons/ripple-badge.webp";
import rippleEgg from "./assets/dragons/ripple-egg.webp";
import ripplePortrait from "./assets/dragons/ripple-portrait.webp";

export const todayDragons = {
  egg: {
    name: "Egg dragon",
    personality: "All giggles",
    portrait: babyDragon,
    egg: eggShell,
    badge: eggBadge,
  },
  lavender: {
    name: "Lavender dragon",
    personality: "Eager to help",
    portrait: headerDragon,
    egg: lavenderEgg,
    badge: lavenderBadge,
  },
  clover: {
    name: "Clover",
    personality: "Curious and kind",
    portrait: cloverPortrait,
    egg: cloverEgg,
    badge: cloverBadge,
  },
  ripple: {
    name: "Ripple",
    personality: "Easygoing",
    portrait: ripplePortrait,
    egg: rippleEgg,
    badge: rippleBadge,
  },
  ember: {
    name: "Ember",
    personality: "Warm-hearted",
    portrait: emberPortrait,
    egg: emberEgg,
    badge: emberBadge,
  },
  honey: {
    name: "Honey",
    personality: "Quietly cheerful",
    portrait: honeyPortrait,
    egg: honeyEgg,
    badge: honeyBadge,
  },
  fig: {
    name: "Fig",
    personality: "A little mischievous",
    portrait: figPortrait,
    egg: figEgg,
    badge: figBadge,
  },
  pebble: {
    name: "Pebble",
    personality: "Champion napper",
    portrait: pebblePortrait,
    egg: pebbleEgg,
    badge: pebbleBadge,
  },
} satisfies Record<
  TodayDragon,
  { name: string; personality: string; portrait: string; egg: string; badge: string }
>;

export const starterDragons = ["egg", "lavender"] as const;
