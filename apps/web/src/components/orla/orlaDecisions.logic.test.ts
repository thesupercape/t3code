import { describe, expect, it } from "vite-plus/test";
import {
  answerKeyForQuestion,
  deriveOrlaDeckProgress,
  formatOrlaDecisionReply,
  parseOrlaDecisionDeck,
  summarizeSectionAnswers,
  toggleOrlaOption,
  type OrlaDecisionAnswerMap,
} from "./orlaDecisions.logic";

const SAMPLE_DECK_JSON = JSON.stringify({
  title: "Today's decisions",
  intro: "Pick any topic below to see what's happening and add your notes.",
  sections: [
    {
      id: "it-ally",
      title: "IT Ally — Wire fee & vendor",
      category: "Client",
      whatIsHappening:
        "Two November PNC checking fees landed with blank payees while running the vendorless cleanup.",
      whyItMatters:
        "We want the bank rule right so future PNC wire fees fill in cleanly without auto-posting.",
      facts: [
        { label: "Account", value: "PNC CKG 4812" },
        { label: "Amount", value: "$35.00" },
      ],
      questions: [
        {
          id: "coding",
          question: "How should we handle the PNC wire fee rule?",
          options: [
            {
              id: "bank-fees",
              label: "Code to Bank Charges & Fees (review-only rule)",
              recommended: true,
              recommendedReason: "Matches existing PNC fee history.",
            },
            {
              id: "vendor-only",
              label: "Populate PNC Bank vendor only, leave category blank",
              recommended: true,
              recommendedReason: "Good if wire fees sometimes belong to a project.",
            },
            {
              id: "skip",
              label: "Skip creating a rule for now",
            },
          ],
        },
      ],
    },
    {
      id: "home",
      title: "Home — Vet appointment",
      category: "Personal",
      whatIsHappening: "The vet clinic offered two openings next week.",
      questions: [
        {
          id: "slot",
          question: "Which times work for you?",
          multiSelect: true,
          options: ["(Recommended) Thursday 2:00 PM CT", "Friday 10:00 AM CT (Recommended)"],
        },
      ],
    },
  ],
});

describe("parseOrlaDecisionDeck", () => {
  it("parses multi-section decks with multiple recommended choices and string shorthand", () => {
    const deck = parseOrlaDecisionDeck(SAMPLE_DECK_JSON);
    expect(deck).not.toBeNull();
    expect(deck?.title).toBe("Today's decisions");
    expect(deck?.sections).toHaveLength(2);

    const first = deck?.sections[0];
    expect(first?.whatIsHappening).toContain("PNC checking fees");
    expect(first?.whyItMatters).toContain("without auto-posting");
    expect(first?.facts).toEqual([
      { label: "Account", value: "PNC CKG 4812" },
      { label: "Amount", value: "$35.00" },
    ]);
    const recommendedInFirst = first?.questions[0]?.options.filter((o) => o.recommended) ?? [];
    expect(recommendedInFirst).toHaveLength(2);

    const second = deck?.sections[1];
    expect(second?.questions[0]?.multiSelect).toBe(true);
    expect(second?.questions[0]?.options).toEqual([
      { id: "opt-1", label: "Thursday 2:00 PM CT", recommended: true },
      { id: "opt-2", label: "Friday 10:00 AM CT", recommended: true },
    ]);
  });

  it("returns null for malformed JSON or empty sections", () => {
    expect(parseOrlaDecisionDeck("{not json")).toBeNull();
    expect(parseOrlaDecisionDeck(JSON.stringify({ title: "Empty", sections: [] }))).toBeNull();
  });
});

describe("progress and reply formatting", () => {
  it("tracks option selections, free-text notes, and partial submissions", () => {
    const deck = parseOrlaDecisionDeck(SAMPLE_DECK_JSON)!;
    let answers: OrlaDecisionAnswerMap = {};

    const initial = deriveOrlaDeckProgress(deck, answers);
    expect(initial.answeredSectionCount).toBe(0);
    expect(initial.hasAnyAnswer).toBe(false);

    // Pick an option AND add an optional note on section 1
    const key1 = answerKeyForQuestion("it-ally", "coding");
    answers = {
      ...answers,
      [key1]: {
        ...toggleOrlaOption(answers[key1], "bank-fees", false),
        note: "Also apply this to December fees.",
      },
    };

    const partial = deriveOrlaDeckProgress(deck, answers);
    expect(partial.answeredSectionCount).toBe(1);
    expect(partial.totalSectionCount).toBe(2);
    expect(partial.allComplete).toBe(false);
    expect(partial.bySectionId["it-ally"]?.isComplete).toBe(true);
    expect(summarizeSectionAnswers(deck.sections[0]!, answers)).toEqual([
      "Code to Bank Charges & Fees (review-only rule) (Note: Also apply this to December fees.)",
    ]);

    const partialReply = formatOrlaDecisionReply(deck, answers);
    expect(partialReply).toContain("### IT Ally — Wire fee & vendor");
    expect(partialReply).toContain("Code to Bank Charges & Fees (review-only rule)");
    expect(partialReply).toContain("Note: Also apply this to December fees.");
    expect(partialReply).toContain("_Leaving for later: Home — Vet appointment_");

    // Answer section 2 using a free-text note only (no preset clicked)
    const key2 = answerKeyForQuestion("home", "slot");
    answers = {
      ...answers,
      [key2]: { selectedOptionIds: [], note: "Let's check Monday afternoon instead." },
    };

    const complete = deriveOrlaDeckProgress(deck, answers);
    expect(complete.allComplete).toBe(true);
    expect(complete.answeredSectionCount).toBe(2);

    const fullReply = formatOrlaDecisionReply(deck, answers);
    expect(fullReply).toContain("### Home — Vet appointment");
    expect(fullReply).toContain("Note: Let's check Monday afternoon instead.");
    expect(fullReply).not.toContain("Leaving for later");
  });

  it("supports toggling multi-select and deselecting single-select choices", () => {
    const singleOn = toggleOrlaOption(undefined, "a", false);
    expect(singleOn.selectedOptionIds).toEqual(["a"]);
    const singleOff = toggleOrlaOption(singleOn, "a", false);
    expect(singleOff.selectedOptionIds).toEqual([]);

    const multi1 = toggleOrlaOption(undefined, "a", true);
    const multi2 = toggleOrlaOption(multi1, "b", true);
    expect(multi2.selectedOptionIds).toEqual(["a", "b"]);
    const multi3 = toggleOrlaOption(multi2, "a", true);
    expect(multi3.selectedOptionIds).toEqual(["b"]);
  });
});
