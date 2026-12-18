// oxlint-disable-next-line effecttsgo/node-builtin-import -- Guardrail test reads triageFormat.ts source.
import * as NodeFS from "node:fs";
import { describe, expect, it } from "vite-plus/test";
import {
  buildConsequences,
  classifyDecisionKind,
  classifyQuestionMode,
  cleanBookkeeperWords,
  cleanClientName,
  estimateMinutes,
  extractChange,
  extractPrimaryAmount,
  formatApproxMinutes,
  formatDueDay,
  formatDecisionTitle,
  formatFullDollars,
  formatSnoozeReturnLabel,
  isUrgentDecision,
  nextBusinessDayCentral,
  resolveActingOwner,
  shapeDecisionPoint,
} from "./triageFormat";

describe("triageFormat", () => {
  it("keeps client names, vendor names, and hardcoded dollar amounts out of triageFormat.ts", () => {
    const source = NodeFS.readFileSync(new URL("./triageFormat.ts", import.meta.url), "utf8");
    const bannedNames = [
      /\bmobotrex\b/i,
      /\broyak\b/i,
      /\bbluwave\b/i,
      /\bcopperpoint\b/i,
      /\bbuckeye\b/i,
      /\bgottcha\b/i,
      /\bzontec\b/i,
      /\bcatalis\b/i,
      /\byunker\b/i,
      /\bnew day\b/i,
      /\blincoln\b/i,
      /\belliott\b/i,
      /\blucas\b/i,
      /\bpost 153\b/i,
      /\balp153\b/i,
      /\bpinnacle\b/i,
      /\bimprimus\b/i,
      /\bferris\b/i,
      /\baywc\b/i,
      /\bramp\b/i,
      /\bgusto\b/i,
      /\bdouble\b/i,
    ];
    for (const pattern of bannedNames) {
      expect(source).not.toMatch(pattern);
    }
    // Only "$0" zero-check and "$1" regex replacement capture are allowed in formatting logic.
    const dollarLiterals = [...source.matchAll(/\$\d[\d,.]*/g)].map((m) => m[0]);
    expect(dollarLiterals.filter((v) => v !== "$0" && v !== "$1")).toEqual([]);
  });

  it("expands shorthand dollars, formats unformatted dollars, and skips avoidance/penalty amounts", () => {
    expect(formatFullDollars("Reconcile $30k AP Other and $1.5k fee")).toBe(
      "Reconcile $30,000 AP Other and $1,500 fee",
    );
    expect(formatFullDollars("Invoice $3500 and $15.00 check")).toBe(
      "Invoice $3,500 and $15 check",
    );
    expect(formatFullDollars("Send $1,303.50 and $34,772.76")).toBe(
      "Send $1,303.50 and $34,772.76",
    );
    expect(extractPrimaryAmount({ id: "1", text: "Approve $12345.67 bill?" })).toBe("$12,345.67");
    expect(extractPrimaryAmount({ id: "2", text: "Approve $1.5k invoice?" })).toBe("$1,500");
    expect(
      extractPrimaryAmount({
        id: "3",
        text: "Should we send the cancellation notice by Jan 8 to avoid another $200 minimum?",
      }),
    ).toBe("");
    expect(
      extractPrimaryAmount({
        id: "4",
        text: "Approve $3,750 vendor bill to avoid a $50 late fee?",
      }),
    ).toBe("$3,750");
  });

  it("formats due dates and snooze return labels in Central time", () => {
    expect(formatDueDay("2026-12-18")).toBe("Due Fri Dec 18");
    expect(formatDueDay("2026-12-23")).toBe("Due Wed Dec 23");
    expect(formatDueDay("2027-01-08")).toBe("Due Fri Jan 8");
    expect(formatSnoozeReturnLabel("2026-12-18")).toBe("Fri 12 AM");
    expect(nextBusinessDayCentral(Date.parse("2026-12-19T02:00:00Z"))).toBe("2026-12-21");
    expect(nextBusinessDayCentral(Date.parse("2026-12-17T02:00:00Z"))).toBe("2026-12-17");
  });

  it("cleans generic firm prefixes from client names and uses bookkeeping vocabulary", () => {
    expect(cleanClientName("HT ACME Acme Services, LLC")).toBe("Acme Services");
    expect(cleanClientName("BE NH New Hope, Inc.")).toBe("New Hope");
    expect(cleanBookkeeperWords("Check QBO Payables & Receivables on 3 Connect cards")).toBe(
      "Check QuickBooks AP & AR on 3 open items",
    );
  });

  it("keeps the decision question as title for Needs you items and formats was -> now changes", () => {
    expect(
      formatDecisionTitle(
        {
          id: "1",
          text: "Approve payroll invoice",
          question: "Approve the $29,870 November payroll invoice?",
        },
        true,
      ),
    ).toBe("Approve the $29,870 November payroll invoice?");
    expect(
      extractChange({
        id: "1",
        text: "Confirm primary admin",
        detail:
          "QuickBooks kept Form 1065 after denying the Dec 15 change. The approved setting is Form 1120S.",
      }),
    ).toBe("Tax form 1065 → 1120S");
    expect(
      extractChange({
        id: "2",
        text: "Due update",
        detail: "Due date moved from Dec 15 to Dec 19.",
      }),
    ).toBe("Due Dec 15 → Dec 19");
    expect(
      extractChange({
        id: "3",
        text: "Amount adjustment",
        detail: "Invoice adjusted from $31,000 to $30,000.",
      }),
    ).toBe("$31,000 → $30,000");
  });

  it("routes strictly by explicit owner without guessing and defaults unclear owners to Orla", () => {
    expect(
      resolveActingOwner({
        id: "1",
        owner: "Christine",
        actingOwner: "Millie",
        text: "Should we send the follow-up?",
      }),
    ).toBe("Millie");
    expect(
      resolveActingOwner({
        id: "2",
        owner: "Christine",
        text: "Should we check the payroll report?",
      }),
    ).toBe("Orla");
    expect(
      resolveActingOwner({
        id: "3",
        owner: "Tricia",
        text: "Check sales tax status",
      }),
    ).toBe("Tricia");
  });

  it("matches buttons to question types and shows Yes/No effects only when carried on the item", () => {
    const now = Date.parse("2026-12-17T02:00:00Z"); // Dec 16 8 PM CT
    const signIn = {
      id: "1",
      priority: "urgent",
      workKind: "access_alert",
      question: "Was the Dec 14 sign-in from another city at 1:46 PM Central yours?",
      text: "Verify sign-in",
    };
    const reconnect = {
      id: "2",
      workKind: "tax_access",
      question: "Can you renew the QuickBooks connection for the Nov sales tax return due Dec 23?",
      text: "Reconnect QuickBooks",
    };
    const twoPart = {
      id: "3",
      actingOwner: "Millie",
      question:
        "Should we pay the full $660 on invoices 2021213 and 2021214, and what payment date can we send them?",
      text: "Approve AP reply",
    };
    const explicit = {
      id: "4",
      actingOwner: "Millie",
      yesEffect: "Millie posts the invoice and sends the AR draft.",
      noEffect: "Stays in Drafts on hold.",
      question: "May we send the AR draft for $12,000?",
      text: "Send AR draft",
    };
    const explicitChoices = {
      id: "5",
      actingOwner: "Millie",
      choices: ["Use ACH", "Use check"],
      question: "How should we pay invoice 1044?",
      text: "Choose payment method",
    };

    expect(classifyQuestionMode(signIn).mode).toBe("yes_no");
    expect(isUrgentDecision(signIn, Number.POSITIVE_INFINITY, now)).toBe(true);
    expect(
      shapeDecisionPoint(signIn, "Client A", Number.POSITIVE_INFINITY, true, now).canSnooze,
    ).toBe(false);

    // Due within 2 days -> urgent, cannot snooze
    expect(
      shapeDecisionPoint(
        { id: "due-soon", text: "Approve invoice?", due: "2026-12-18" },
        "Client A",
        Date.parse("2026-12-18T18:00:00Z"),
        true,
        now,
      ).canSnooze,
    ).toBe(false);

    expect(classifyQuestionMode(reconnect).mode).toBe("self_task");
    expect(classifyDecisionKind(reconnect)).toBe("review");
    expect(estimateMinutes(reconnect, "review")).toBe(5);
    expect(classifyQuestionMode(twoPart).mode).toBe("yes_no_date");
    // Explicit binary Yes/No choices must NOT bypass payment-date or optional-No-reason controls
    expect(classifyQuestionMode({ ...twoPart, choices: ["Yes", "No"] }).mode).toBe("yes_no_date");
    expect(classifyQuestionMode(explicitChoices)).toEqual({
      mode: "choice",
      choices: ["Use ACH", "Use check"],
      choicesExplicit: true,
    });

    const plainConseq = buildConsequences(twoPart, "Millie", true, "Thu 8 AM");
    expect(plainConseq.yesEffect).toBeUndefined();
    expect(plainConseq.defaultNote).toBe(
      "Goes to Millie. Nothing moves money or emails a client on its own.",
    );
    expect(plainConseq.snoozeNote).toBe("Not now: back on your list Thu 8 AM.");

    const explicitConseq = buildConsequences(explicit, "Millie", true, "Thu 8 AM");
    expect(explicitConseq.yesEffect).toBe("Millie posts the invoice and sends the AR draft.");
    expect(explicitConseq.noEffect).toBe("Stays in Drafts on hold.");

    expect(formatApproxMinutes(14)).toBe("about 14 min");
    expect(formatApproxMinutes(43)).toBe("about 45 min");

    // Suggested answers from enrichment become one-tap choice buttons (marked non-explicit) without breaking binary Yes/No
    expect(
      classifyQuestionMode({
        id: "6",
        question: "Should we use Connect alone or Canopy for client files?",
        text: "Choose file system",
        choices: ["Yes", "No"],
        suggestedAnswers: ["Connect alone", "Canopy"],
      }),
    ).toEqual({
      mode: "choice",
      choices: ["Connect alone", "Canopy"],
      choicesExplicit: false,
    });
    expect(
      classifyQuestionMode({
        id: "7",
        question: "Should we approve this invoice?",
        text: "Approve invoice",
        suggestedAnswers: ["Yes", "No"],
      }),
    ).toEqual({
      mode: "yes_no",
      choices: [],
    });
    // Generated suggestedAnswers must never bypass required payment dates, details, or self-tasks
    expect(
      classifyQuestionMode({
        ...twoPart,
        suggestedAnswers: ["Yes, proceed", "Hold for now"],
      }),
    ).toEqual({
      mode: "yes_no_date",
      choices: [],
    });
    expect(
      classifyQuestionMode({
        id: "8",
        question: "What payment date can we give the vendor?",
        text: "Give payment date",
        suggestedAnswers: ["Pay this Friday", "Pay next week"],
      }),
    ).toEqual({
      mode: "reply_date",
      choices: [],
    });
    expect(
      classifyQuestionMode({
        ...reconnect,
        suggestedAnswers: ["Yes, proceed", "Hold for now"],
      }),
    ).toEqual({
      mode: "self_task",
      choices: [],
    });
  });
});

it("checks real controls, effort and writable scope independently of suggestions", () => {
  const quick = {
    id: "q",
    text: "Should we use blue?",
    decisionClass: "fast_answer" as const,
    answerKey: "write",
  };
  const shape = (point: Parameters<typeof shapeDecisionPoint>[0]) =>
    shapeDecisionPoint(point, "Sample", Infinity, true, 0);
  expect(shape(quick).fastAnswer).toBe(true);
  expect(
    shape({ ...quick, text: "Use PDF or CSV?", suggestedAnswers: ["Yes", "Later"] }),
  ).toMatchObject({
    fastAnswer: true,
    consequences: { mode: "choice", choices: ["PDF", "CSV"] },
  });
  for (const text of [
    "Review Social Security tax rates",
    "Social Security issue with payroll withholding.",
    "Social-security issue with payroll withholding.",
  ]) {
    expect(shape({ ...quick, text })).toMatchObject({ protectedUrgency: false, urgent: false });
  }
  for (const text of [
    "Access issue",
    "Social Security issue and a security alert",
    "Fraud",
    "Breach",
    "Account lockout",
    "Phishing",
    "Unauthorized activity",
  ]) {
    expect(shape({ ...quick, text }).protectedUrgency).toBe(true);
  }
  expect(shape({ ...quick, text: "Access issue", priorityTier: "ordinary" }).protectedUrgency).toBe(
    false,
  );
  expect(shape({ ...quick, text: "Which color?", choices: ["Red", "Blue"] }).fastAnswer).toBe(true);
  for (const point of [
    { ...quick, answerKey: undefined },
    { ...quick, blockedBy: "Vendor" },
    { ...quick, mayBeStale: true },
    { ...quick, decisionClass: undefined, suggestedAnswers: ["Yes", "No"] },
    { ...quick, text: "Which color?", suggestedAnswers: ["Red", "Blue"] },
    { ...quick, text: "Is it right?", detail: "Closed period" },
    ...[
      "Should we pay and what date?",
      "Can you sign in?",
      "Should we reconcile?",
      "Should we research the variance?",
      "Is this correct, and how much?",
      "Should we send a draft?",
    ].map((text) => ({ ...quick, text, choices: ["Yes, proceed", "Hold"] })),
  ])
    expect(shape(point).fastAnswer).toBe(false);
  const stale = shape({
    ...quick,
    decisionClass: "check_draft",
    text: "May we send the email?",
    choices: ["Yes, send", "No"],
    suggestedAnswers: ["Send draft", "Hold"],
  });
  expect(stale.consequences.mode).toBe("reply");
  expect(stale.fastAnswer).toBe(false);
});
