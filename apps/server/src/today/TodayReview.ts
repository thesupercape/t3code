// @effect-diagnostics globalFetch:off nodeBuiltinImport:off -- The internal Desk bridge is loopback-only.
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type { TodayEntry, TodayReviewAnswer, TodayReviewResult } from "@t3tools/contracts";
import { emptyEntry, execute } from "./TodayT3.ts";
import type { TodaySource } from "./TodayBackground.ts";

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
  cslug?: string;
  slug?: string;
  grade?: string;
  choices: { k: string; l: string; note?: string }[];
  facts?: [string, string][];
  cols?: string[];
  rows?: string[][];
};
type ReviewCards = {
  cards: ReviewCard[];
  decide: ReviewCard[];
  originals: ReviewCard[];
  built?: string;
};
type Answer = {
  card?: string;
  choice?: string;
  choice_label?: string;
  at?: string;
  note?: string;
  saved?: string;
};
type ReviewAnswers = { cards: Record<string, Answer> };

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

function versionedCards(data: ReviewCards) {
  return new Map([...data.cards, ...data.originals, ...data.decide].map((card) => [card.id, card]));
}

export async function readReview(): Promise<TodaySource> {
  const [data, answers] = await Promise.all([
    readDesk<ReviewCards>("cards"),
    readDesk<ReviewAnswers>("answers"),
  ]);
  const entries: TodayEntry[] = [];
  for (const card of versionedCards(data).values()) {
    const choice = answers.cards[card.id]?.choice;
    if (choice && choice !== "withdrawn") continue;
    entries.push({
      ...emptyEntry,
      id: "review:" + card.id,
      area: "needs",
      title: card.title,
      client: card.client,
      detail: [card.q, card.detail].filter(Boolean).join(" ") || null,
      status: "Ready for your answer",
      nextAction: card.due ? `Christine answers. Due ${card.due}.` : "Christine answers.",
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
  return { entries, unavailable: [] };
}

// Reuse Desk's existing signed page channel. Its version, client hold, duplicate,
// and answer readback checks remain authoritative on this route.
const submit = `
import sys
from pathlib import Path
from urllib.request import Request, build_opener, ProxyHandler
from urllib.error import HTTPError
sys.path.insert(0, sys.argv[1])
from desk_page_channel import page_signature
body = sys.stdin.buffer.read()
request = Request("http://127.0.0.1:3499/v2/page-answer", data=body, headers={
    "Content-Type": "text/plain",
    "X-Desk-Page-Signature": page_signature(Path(sys.argv[2]), body),
})
try:
    with build_opener(ProxyHandler({})).open(request, timeout=5) as response:
        print(response.status)
except HTTPError as error:
    print(error.code)
`;

export async function answerReview(input: TodayReviewAnswer): Promise<TodayReviewResult> {
  if (!/^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(input.at) || !Number.isFinite(Date.parse(input.at)))
    return "invalid";
  const confirms = (record: Answer | undefined) =>
    record?.card === input.id &&
    record.choice === input.choice &&
    record.note === input.note &&
    record.at === input.at &&
    Boolean(record.saved);
  try {
    const [data, answers] = await Promise.all([
      readDesk<ReviewCards>("cards"),
      readDesk<ReviewAnswers>("answers"),
    ]);
    const prior = answers.cards[input.id];
    if (confirms(prior)) return "saved";
    const card = versionedCards(data).get(input.id);
    if (!card || card.version !== input.version || prior?.choice) return "changed";
    const choice = choicesFor(card).find((option) => option.k === input.choice);
    if (!choice || ((choice.note || choice.k === "mine") && !input.note.trim())) return "invalid";
    const home = NodeOS.homedir();
    const request = {
      card: card.id,
      client: card.client,
      title: card.title,
      slug: card.cslug ?? card.slug ?? "",
      grade: card.grade ?? "",
      choice: choice.k,
      choice_label: choice.l,
      note: input.note,
      detail: "",
      at: input.at,
      expected_saved: prior?.saved ?? "",
      expected_card: card.version,
    };
    const status = await execute(
      "/usr/bin/python3",
      [
        "-B",
        "-c",
        submit,
        NodePath.join(home, "Codex_Workroom/Automation_Harnesses/fix_review"),
        NodePath.join(home, "Library/Logs/otis-pair"),
      ],
      JSON.stringify(request),
    ).catch(() => "");
    if (status.trim() === "409") return "changed";
    if (status.trim() === "400") return "invalid";
    const current = await readDesk<ReviewAnswers>("answers");
    return confirms(current.cards[input.id]) ? "saved" : "unavailable";
  } catch {
    return "unavailable";
  }
}
