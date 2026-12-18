import { expect, it } from "@effect/vitest";
import { centralDay } from "./TodayT3.ts";
import {
  evaluateWaitingReturn,
  extractMissedPaymentDate,
  parseWaitingHeader,
  promoteDueWaitingLoops,
} from "./TodayWaitingReturn.ts";

it("returns waiting items whose follow-up date passed or whose scheduled payment was missed", () => {
  const today = "2026-12-16";

  // Imprimus: follow-up date 2026-12-15 passed AND Dec 14 $36,000 installment missed.
  const imprimus = evaluateWaitingReturn(
    {
      id: "ita-imprimus-dec14-installment-check",
      owner: "Client contact",
      status: "watching",
      title: "Imprimus — December 14 $36,000 installment",
      summary:
        "Triage: Waiting on Client until 2026-12-15\nSigned SOW 255 scheduled the $36,000 second installment for Dec 14.",
    },
    today,
  );
  expect(imprimus.shouldReturn).toBe(true);
  expect(imprimus.reason).toBe("missed_payment");
  expect(imprimus.missedPaymentDate).toBe("2026-12-14");
  expect(imprimus.label).toContain("Dec 14");

  // Generic item with passed remind date (no payment missed).
  const passedFollowUp = evaluateWaitingReturn(
    {
      id: "ita-threadfin",
      owner: "Client contact",
      status: "watching",
      title: "Threadfin — December PO question",
      summary: "Triage: Waiting on Vendor until 2026-12-16\nWaiting on PO confirmation.",
    },
    today,
  );
  expect(passedFollowUp.shouldReturn).toBe(true);
  expect(passedFollowUp.reason).toBe("followup_passed");
  expect(passedFollowUp.who).toBe("Vendor");
});

it("respects explicit future follow-up dates and never returns historical mentions prematurely", () => {
  const today = "2026-12-16";

  // Forthright has an explicit future follow-up date (2026-12-17) -> must stay in Waiting.
  const forthright = evaluateWaitingReturn(
    {
      id: "ita-forthright",
      owner: "Client contact",
      status: "watching",
      title: "Forthright — December 1 $1,680 retainer",
      summary:
        "Triage: Waiting on Client until 2026-12-17\nQuickBooks shows October and November paid ($1,680 monthly retainer).",
    },
    today,
  );
  expect(forthright.shouldReturn).toBe(false);

  // CyberSecure mentions an Oct 31 historical bill with future follow-up -> stays in Waiting.
  const cyber = evaluateWaitingReturn(
    {
      id: "ita-cyber",
      owner: "Client contact",
      status: "watching",
      title: "CyberSecure — Jason Steiner's October payment shortfall",
      summary: "Triage: Waiting on Client until 2026-12-17\nAsked on Dec 14 about Oct 31 bill.",
    },
    today,
  );
  expect(cyber.shouldReturn).toBe(false);
});

it("returns waiting items without a follow-up date when a scheduled payment date passes", () => {
  const today = "2026-12-16";
  expect(
    extractMissedPaymentDate(
      "Always Best Care — December 14 $37,500 installment",
      "Signed agreement scheduled the installment for Dec 14.",
      today,
    ),
  ).toBe("2026-12-14");

  const unscheduled = evaluateWaitingReturn(
    {
      id: "no-header",
      owner: "Client contact",
      status: "watching",
      title: "Imprimus — December 14 $36,000 installment",
      summary: "Signed SOW scheduled the $36,000 installment for Dec 14.",
    },
    today,
  );
  expect(unscheduled.shouldReturn).toBe(true);
  expect(unscheduled.reason).toBe("missed_payment");

  expect(parseWaitingHeader("Triage: Waiting on Client until 2026-12-21\nNext line")).toEqual({
    who: "Client",
    until: "2026-12-21",
  });

  // Historical scheduled date already noted as paid/received for that same month must NOT trigger a missed-payment return.
  expect(
    extractMissedPaymentDate(
      "Always Best Care — December 14 $37,500 installment",
      "Signed agreement scheduled the installment for Dec 14. Payment was received on Dec 15 and cleared.",
      today,
    ),
  ).toBeNull();

  // Negated receipt or an unrelated earlier month must STILL flag the overdue payment.
  expect(
    extractMissedPaymentDate(
      "Client invoice installment",
      "Payment was due Dec 12. Payment has not been received.",
      today,
    ),
  ).toBe("2026-12-12");
  expect(
    extractMissedPaymentDate(
      "Client invoice installment",
      "Payment was due Dec 12. The November installment was paid.",
      today,
    ),
  ).toBe("2026-12-12");
  expect(
    extractMissedPaymentDate(
      "Client invoice installment",
      "Payment was due Dec 12. November payment was received in December.",
      today,
    ),
  ).toBe("2026-12-12");
  expect(
    extractMissedPaymentDate(
      "Client invoice installment",
      "Payment was due Dec 12. Payment hasn’t been received.",
      today,
    ),
  ).toBe("2026-12-12");
  expect(
    extractMissedPaymentDate(
      "Client invoice installment",
      "Payment was due Nov 15. The November payment was received for $50.00 in December.",
      today,
    ),
  ).toBe("2026-11-15");
  expect(
    extractMissedPaymentDate(
      "Client invoice installment",
      "Payment was due Nov 15. The November payment was received on Nov.  12 in December.",
      today,
    ),
  ).toBe("2026-11-15");
});

it("decodes promoted and skipped loop IDs from the transactional runner", async () => {
  const result = await promoteDueWaitingLoops(async () =>
    JSON.stringify({
      promoted: ["ita-imprimus-dec14-installment-check"],
      skipped: [{ id: "long-summary-row", reason: "summary_limit" }],
    }),
  );
  expect(result).toEqual({
    promoted: ["ita-imprimus-dec14-installment-check"],
    skipped: [{ id: "long-summary-row", reason: "summary_limit" }],
  });
});

it("keeps an explicit draft follow-up asleep through the Central DST change", () => {
  const loop = {
    id: "draft",
    owner: "Client contact",
    status: "watching",
    title: "Review saved email",
    summary: "Triage: Waiting on Vendor until 2027-03-15\nPayment due March 10.",
    dueAt: "2027-03-11",
  };
  expect(evaluateWaitingReturn(loop, "2027-03-14").shouldReturn).toBe(false);
  expect(evaluateWaitingReturn(loop, "2027-03-15").shouldReturn).toBe(true);
  expect(evaluateWaitingReturn({ ...loop, owner: "Orla" }, "2027-03-15").shouldReturn).toBe(false);
  expect(
    evaluateWaitingReturn(
      { ...loop, snoozeUntil: "2027-03-16T05:00:00Z" },
      "2027-03-15",
      Date.parse("2027-03-15T05:00:00Z"),
    ).shouldReturn,
  ).toBe(false);
});

it("keeps date-only snoozes until Central midnight even on overdue items", () => {
  const loop = {
    id: "snoozed",
    owner: "Client contact",
    status: "watching",
    title: "Client follow-up",
    summary: "Triage: Waiting on Client until 2026-12-15",
    snoozeUntil: "2026-12-18",
  };
  const returnsAt = (ms: number) => evaluateWaitingReturn(loop, centralDay(ms), ms).shouldReturn;
  const midnight = Date.parse("2026-12-18T06:00:00Z");
  expect(returnsAt(Date.parse("2026-12-17T21:00:00-06:00"))).toBe(false);
  expect(returnsAt(midnight - 1)).toBe(false);
  expect(returnsAt(midnight)).toBe(true);
  expect(evaluateWaitingReturn(loop, "2026-12-17").shouldReturn).toBe(false);
});
