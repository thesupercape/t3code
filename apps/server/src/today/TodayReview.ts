/* oxlint-disable effecttsgo/global-fetch -- The internal Desk reader is loopback-only. */
import type { TodayEntry, TodaySnapshot } from "@t3tools/contracts";
import { centralDay, emptyEntry } from "./TodayT3.ts";

const desk = "http://127.0.0.1:3499/v2/";
const customLabel = "Something else (type it in the box)";

type ReviewCard = {
  id: string;
  client: string;
  title: string;
  q?: string;
  detail?: string;
  due?: string;
  version: string;
  choices: { k: string; l: string; note?: string }[];
  facts?: [string, string][];
  cols?: string[];
  rows?: string[][];
};
type ReviewCards = {
  cards: ReviewCard[];
  decide: ReviewCard[];
  originals: ReviewCard[];
  chats?: Record<string, { client?: string; thread?: string } | null>;
};
type Answer = {
  card: string;
  client?: string;
  choice?: string;
  at?: string;
  saved?: string;
};
type ReviewAnswers = { cards: Record<string, Answer>; history?: Answer[] };
type ReviewSnapshot = Required<
  Pick<TodaySnapshot, "entries" | "unavailable" | "reviewProgress" | "reviewCompletions">
>;

async function readDesk<T>(name: string): Promise<T> {
  const response = await fetch(desk + name, { signal: AbortSignal.timeout(6_000) });
  if (!response.ok) throw new Error("Review unavailable");
  return (await response.json()) as T;
}

function choicesFor(card: ReviewCard) {
  const choices = card.choices.filter((choice) => choice.k !== "withdrawn");
  return choices.some((choice) => choice.k === "mine")
    ? choices
    : [...choices, { k: "mine", l: customLabel }];
}

function isAnswered(answer: Answer | undefined) {
  return Boolean(answer?.choice && answer.choice !== "withdrawn");
}

export async function readReview(now: number) {
  const [data, answers] = await Promise.all([
    readDesk<ReviewCards>("cards"),
    readDesk<ReviewAnswers>("answers"),
  ]);
  const reviewChats = Object.values(data.chats ?? {}).flatMap((chat) =>
    typeof chat?.thread === "string" && typeof chat.client === "string"
      ? [{ client: chat.client, thread: chat.thread }]
      : [],
  );
  return { ...reviewSnapshot(data, answers, now), reviewChats };
}

export function reviewSnapshot(
  data: ReviewCards,
  answers: ReviewAnswers,
  now: number,
): ReviewSnapshot {
  const cards = new Map(
    [...data.cards, ...data.originals, ...data.decide].map((card) => [card.id, card]),
  );
  const entries: TodayEntry[] = [];
  for (const card of cards.values()) {
    if (isAnswered(answers.cards[card.id])) continue;
    entries.push({
      ...emptyEntry,
      id: "review:" + card.id,
      area: "needs",
      title: card.title,
      client: card.client,
      detail: [card.q, card.detail].filter(Boolean).join(" ") || null,
      status: "Ready for your answer",
      nextAction: card.due ? `Due ${card.due}.` : "",
      destination: "Dragon Review",
      machine: null,
      review: {
        id: card.id,
        version: card.version,
        choices: choicesFor(card).map((choice) => ({
          id: choice.k,
          label: choice.l,
          noteRequired: choice.k === "mine" || Boolean(choice.note),
        })),
        facts: [
          ...(card.facts ?? []).map(([name, value]) => `${name} · ${value}`),
          ...(card.rows ?? []).map((row) =>
            row
              .map((value, index) =>
                card.cols?.[index] ? `${card.cols[index]} · ${value}` : value,
              )
              .join(" · "),
          ),
        ],
      },
    });
  }

  const today = centralDay(now);
  const history = new Map<string, { answer: Answer; time: number }[]>();
  for (const answer of [...(answers.history ?? []), ...Object.values(answers.cards)]) {
    if (!answer.saved) continue;
    const time = Date.parse(answer.saved);
    if (!Number.isFinite(time) || time > now) continue;
    const event = { answer, time };
    const revisions = history.get(answer.card);
    if (revisions) revisions.push(event);
    else history.set(answer.card, [event]);
  }

  const progress = new Map<string, { client: string; start: number; answered: number }>();
  const reviewCompletions: ReviewSnapshot["reviewCompletions"][number][] = [];
  // Desk has no card creation time. The current cards and cards with a saved change today
  // tell us which cards we can reconstruct, even if an answered card has since disappeared.
  for (const id of new Set([...cards.keys(), ...history.keys()])) {
    const revisions = history.get(id)?.sort((left, right) => left.time - right.time) ?? [];
    const todayAt = revisions.findIndex(({ time }) => centralDay(time) === today);
    const card = cards.get(id);
    const current = answers.cards[id];
    const client = card?.client ?? current?.client ?? revisions.at(-1)?.answer.client;
    if (!client || (!card && todayAt < 0)) continue;

    const lastBeforeToday = todayAt < 0 ? revisions.at(-1) : revisions[todayAt - 1];
    const startedOpen = !isAnswered(lastBeforeToday?.answer);
    let answered = isAnswered(lastBeforeToday?.answer);
    let completion: Answer | undefined;
    for (const { answer } of todayAt < 0 ? [] : revisions.slice(todayAt)) {
      if (!isAnswered(answer)) {
        answered = false;
        completion = undefined;
      } else if (!answered) {
        answered = true;
        completion = answer;
      }
    }

    const clientProgress = progress.get(client) ?? { client, start: 0, answered: 0 };
    progress.set(client, clientProgress);
    if (startedOpen) clientProgress.start++;
    if (!isAnswered(current) || !completion) continue;
    if (startedOpen) clientProgress.answered++;
    if (completion.at && Number.isFinite(Date.parse(completion.at))) {
      reviewCompletions.push({ id, client, at: completion.at });
    }
  }
  return {
    entries,
    unavailable: [],
    reviewProgress: [...progress.values()]
      .filter(({ start }) => start > 0)
      .sort((left, right) => left.client.localeCompare(right.client)),
    reviewCompletions,
  };
}
