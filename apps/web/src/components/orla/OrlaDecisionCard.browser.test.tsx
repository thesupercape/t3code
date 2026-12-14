import { EnvironmentId, ORLA_THREAD_ID, ThreadId } from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import "../../index.css";

import { render } from "../../../test/render";
import ChatMarkdown from "../ChatMarkdown";
import { OrlaDecisionCard } from "./OrlaDecisionCard";

const SAMPLE_DECK = JSON.stringify({
  id: "test-deck-dec12",
  title: "Decisions for Christine",
  intro: "Click any topic below to see what's happening and add notes.",
  sections: [
    {
      id: "it-ally",
      title: "IT Ally: Wire fee rule",
      category: "Client",
      whatIsHappening: "Two November PNC wire fees landed without a vendor name.",
      whyItMatters: "Adding a review-only bank rule prevents blank vendors next month.",
      facts: [{ label: "Account", value: "PNC CKG 4812" }],
      questions: [
        {
          id: "rule",
          question: "How should we set up the bank rule?",
          options: [
            {
              id: "bank-fees",
              label: "Code to Bank Charges & Fees",
              recommended: true,
              recommendedReason: "Matches existing wire fee history.",
            },
            {
              id: "vendor-only",
              label: "Populate PNC Bank vendor only",
              recommended: true,
              recommendedReason: "Best if wire fees vary by category.",
            },
          ],
        },
      ],
    },
    {
      id: "personal",
      title: "Home: Vet visit",
      category: "Personal",
      whatIsHappening: "The clinic has two openings next week.",
      questions: [
        {
          id: "day",
          question: "Which day works best?",
          options: [
            { id: "thu", label: "Thursday afternoon", recommended: true },
            { id: "fri", label: "Friday morning" },
          ],
        },
      ],
    },
  ],
});

it("drills into a topic, shows multiple recommended options + note box, returns to list, and submits", async () => {
  using stack = new DisposableStack();
  window.localStorage.clear();
  stack.defer(() => window.localStorage.clear());

  const submitted: string[] = [];
  const threadRef = scopeThreadRef(EnvironmentId.make("env-1"), ThreadId.make(ORLA_THREAD_ID));
  await using screen = await render(
    <OrlaDecisionCard
      code={SAMPLE_DECK}
      threadRef={threadRef}
      onSubmitAnswers={(text) => {
        submitted.push(text);
        return true;
      }}
    />,
  );

  await expect.element(screen.getByText("Decisions for Christine")).toBeInTheDocument();
  await expect.element(screen.getByText("IT Ally: Wire fee rule")).toBeInTheDocument();
  await expect.element(screen.getByText("Home: Vet visit")).toBeInTheDocument();
  await expect.element(screen.getByText("0 of 2 topics answered")).toBeInTheDocument();

  await userEvent.click(screen.getByText("IT Ally: Wire fee rule"));
  await expect
    .element(screen.getByText("Two November PNC wire fees landed without a vendor name."))
    .toBeInTheDocument();
  await expect
    .element(screen.getByText("Adding a review-only bank rule prevents blank vendors next month."))
    .toBeInTheDocument();
  await expect.element(screen.getByText("PNC CKG 4812")).toBeInTheDocument();

  const recommendedBadges = screen.container.querySelectorAll("button span");
  const recommendedCount = Array.from(recommendedBadges).filter(
    (el) => el.textContent?.trim() === "Recommended",
  ).length;
  expect(recommendedCount).toBe(2);

  await userEvent.click(screen.getByText("Code to Bank Charges & Fees"));
  const noteBox = screen.getByLabelText("Add a note or extra details (optional)");
  await noteBox.fill("Keep Auto-post OFF and check December too.");

  await userEvent.click(screen.getByRole("button", { name: "Save & back to topics" }));
  await expect.element(screen.getByText("1 of 2 topics answered")).toBeInTheDocument();
  await expect
    .element(screen.getByText(/Code to Bank Charges & Fees \(Note: Keep Auto-post OFF/))
    .toBeInTheDocument();

  await userEvent.click(screen.getByText("Home: Vet visit"));
  await userEvent.click(screen.getByText("Thursday afternoon"));
  await expect.element(screen.getByText("All answered. Sending to Orla…")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "Wait / add note" }));
  await userEvent.click(screen.getByRole("button", { name: "Review all topics" }));
  await expect.element(screen.getByText("All 2 ready")).toBeInTheDocument();

  await userEvent.click(screen.getByRole("button", { name: "Send answers to Orla" }));
  await expect
    .element(screen.getByText("Decisions for Christine: Answers sent to Orla"))
    .toBeInTheDocument();

  expect(submitted).toHaveLength(1);
  expect(submitted[0]).toContain("### IT Ally: Wire fee rule");
  expect(submitted[0]).toContain("Code to Bank Charges & Fees");
  expect(submitted[0]).toContain("Note: Keep Auto-post OFF and check December too.");
  expect(submitted[0]).toContain("### Home: Vet visit");
  expect(submitted[0]).toContain("Thursday afternoon");
});

it("scrolls the card to the top on opening a topic and auto-sends once all topics are answered", async () => {
  using stack = new DisposableStack();
  window.localStorage.clear();
  stack.defer(() => window.localStorage.clear());

  const scrollSpy = vi
    .spyOn(HTMLElement.prototype, "scrollIntoView")
    .mockImplementation(() => undefined);
  stack.defer(() => scrollSpy.mockRestore());

  const submitted: string[] = [];
  const threadRef = scopeThreadRef(EnvironmentId.make("env-1"), ThreadId.make(ORLA_THREAD_ID));
  await using screen = await render(
    <OrlaDecisionCard
      code={SAMPLE_DECK}
      threadRef={threadRef}
      autoSendDelayMs={60}
      onSubmitAnswers={(text) => {
        submitted.push(text);
        return true;
      }}
    />,
  );

  await userEvent.click(screen.getByText("IT Ally: Wire fee rule"));
  await vi.waitFor(() => {
    expect(scrollSpy).toHaveBeenCalledWith({ behavior: "smooth", block: "start" });
  });
  await userEvent.click(screen.getByText("Code to Bank Charges & Fees"));

  scrollSpy.mockClear();
  await userEvent.click(screen.getByRole("button", { name: /Next: Home: Vet visit/ }));
  await vi.waitFor(() => {
    expect(scrollSpy).toHaveBeenCalledWith({ behavior: "smooth", block: "start" });
  });

  await userEvent.click(screen.getByText("Thursday afternoon"));
  await expect
    .element(screen.getByText("Decisions for Christine: Answers sent to Orla"))
    .toBeInTheDocument();

  expect(submitted).toHaveLength(1);
  expect(submitted[0]).toContain("Code to Bank Charges & Fees");
  expect(submitted[0]).toContain("Thursday afternoon");
});

it("pauses auto-send when focusing the optional note box so notes are never cut off", async () => {
  using stack = new DisposableStack();
  window.localStorage.clear();
  stack.defer(() => window.localStorage.clear());

  const submitted: string[] = [];
  const threadRef = scopeThreadRef(EnvironmentId.make("env-1"), ThreadId.make(ORLA_THREAD_ID));
  await using screen = await render(
    <OrlaDecisionCard
      code={SAMPLE_DECK}
      threadRef={threadRef}
      autoSendDelayMs={250}
      onSubmitAnswers={(text) => {
        submitted.push(text);
        return true;
      }}
    />,
  );

  await userEvent.click(screen.getByText("IT Ally: Wire fee rule"));
  await userEvent.click(screen.getByText("Code to Bank Charges & Fees"));
  await userEvent.click(screen.getByRole("button", { name: /Next: Home: Vet visit/ }));
  await userEvent.click(screen.getByText("Thursday afternoon"));

  const noteBox = screen.getByLabelText("Add a note or extra details (optional)");
  await noteBox.click();
  await expect
    .element(screen.getByRole("button", { name: "Send answers to Orla" }))
    .toBeInTheDocument();
  expect(screen.container.querySelector('[role="status"]')).toBeNull();
  await noteBox.fill("After 2pm works best.");

  expect(submitted).toHaveLength(0);

  await userEvent.click(screen.getByRole("button", { name: "Send answers to Orla" }));
  await expect
    .element(screen.getByText("Decisions for Christine: Answers sent to Orla"))
    .toBeInTheDocument();
  expect(submitted).toHaveLength(1);
  expect(submitted[0]).toContain("After 2pm works best.");
});

it("renders the interactive decision card only inside Orla's chat, never on client chats", async () => {
  using stack = new DisposableStack();
  window.localStorage.clear();
  stack.defer(() => window.localStorage.clear());

  const markdown = `Here is what needs your call:\n\n\`\`\`orla-decisions\n${SAMPLE_DECK}\n\`\`\``;
  const environmentId = EnvironmentId.make("env-1");

  await using orlaScreen = await render(
    <ChatMarkdown
      text={markdown}
      cwd={undefined}
      threadRef={scopeThreadRef(environmentId, ThreadId.make(ORLA_THREAD_ID))}
    />,
  );
  await expect
    .element(orlaScreen.getByRole("region", { name: "Decisions for Christine" }))
    .toBeInTheDocument();
  expect(orlaScreen.container.querySelector('[data-orla-decision-card="list"]')).not.toBeNull();

  await using clientScreen = await render(
    <ChatMarkdown
      text={markdown}
      cwd={undefined}
      threadRef={scopeThreadRef(environmentId, ThreadId.make("client-thread-123"))}
    />,
  );
  expect(clientScreen.container.querySelector("[data-orla-decision-card]")).toBeNull();
});
