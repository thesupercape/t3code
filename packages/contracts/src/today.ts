import * as Schema from "effect/Schema";

const Text = Schema.String;
const MaybeText = Schema.NullOr(Text);

export const TriagePriorityFields = {
  eligible: Schema.optionalKey(Schema.Boolean),
  priorityKind: Schema.optionalKey(Schema.NullOr(Schema.Literals(["draft_review", "fast_answer"]))),
  priorityTier: Schema.optionalKey(
    Schema.Literals(["protected", "draft_review", "fast_answer", "today", "ordinary"]),
  ),
  sortKey: Schema.optionalKey(
    Schema.Tuple([
      Schema.Number,
      Schema.Number,
      Text,
      Schema.Number,
      Schema.Number,
      Schema.Number,
      Text,
    ]),
  ),
  checkRequired: Schema.optionalKey(Schema.Boolean),
  readOnly: Schema.optionalKey(Schema.Boolean),
};

export const ConnectClientDirectory = Schema.Array(
  Schema.Struct({ code: Text, name: Text, aliases: Schema.optionalKey(Schema.Array(Text)) }),
);
export type ConnectClientDirectory = typeof ConnectClientDirectory.Type;

export const TodayChat = Schema.Struct({
  environmentId: Text,
  threadId: Text,
  messageId: MaybeText,
  webOrigin: MaybeText,
});

const TodayReviewChoice = Schema.Struct({
  id: Text,
  label: Text,
  noteRequired: Schema.Boolean,
});

const TodayReview = Schema.Struct({
  id: Text,
  version: Text,
  choices: Schema.Array(TodayReviewChoice),
  facts: Schema.Array(Schema.String),
});

const TriageConflictContext = {
  itemId: Schema.optionalKey(Text),
  expectedQuestion: Schema.optionalKey(Text),
  expectedDue: Schema.optionalKey(Text),
  expectedOwner: Schema.optionalKey(Text),
};

export const TriageChange = Schema.Union([
  Schema.Struct({ action: Schema.Literal("reload") }),
  Schema.Struct({
    action: Schema.Literal("refresh"),
    keys: Schema.Array(Text),
    ...TriageConflictContext,
    itemId: Text,
  }),
  Schema.Struct({ action: Schema.Literal("undo"), token: Text }),
  Schema.Struct({
    action: Schema.Literals(["settle", "return", "unsnooze"]),
    keys: Schema.Array(Text),
    ...TriageConflictContext,
  }),
  Schema.Struct({
    action: Schema.Literal("wait"),
    keys: Schema.Array(Text),
    who: Schema.Literals(["Client", "Vendor"]),
    date: Text,
    ...TriageConflictContext,
  }),
  Schema.Struct({
    action: Schema.Literal("nudge"),
    keys: Schema.Array(Text),
    routeTo: Schema.optionalKey(Text),
    ...TriageConflictContext,
  }),
  Schema.Struct({
    action: Schema.Literal("answer"),
    keys: Schema.Array(Text),
    reply: Text,
    note: Schema.optionalKey(Text),
    routeTo: Schema.optionalKey(Text),
    ...TriageConflictContext,
  }),
  Schema.Struct({
    action: Schema.Literal("defer"),
    keys: Schema.Array(Text),
    until: Text,
    note: Schema.optionalKey(Text),
    ...TriageConflictContext,
  }),
  Schema.Struct({
    action: Schema.Literal("ask"),
    keys: Schema.Array(Text),
    note: Text,
    routeTo: Schema.optionalKey(Text),
    ...TriageConflictContext,
  }),
]);
export type TriageChange = typeof TriageChange.Type;

export const TriageChangeOutcome = Schema.Union([
  Schema.Struct({ status: Schema.Literal("checked"), message: Text }),
  Schema.Struct({
    status: Schema.Literal("ok"),
    token: Text,
    routedTo: Schema.optionalKey(Text),
  }),
  Schema.Struct({
    status: Schema.Literal("question_changed"),
    itemId: Text,
    previousQuestion: Text,
    currentQuestion: Text,
    changedSummary: Text,
    freshKey: Text,
  }),
  Schema.Struct({
    status: Schema.Literal("already_handled"),
    message: Text,
  }),
  Schema.Struct({
    status: Schema.Literal("unavailable"),
    message: Text,
  }),
]);
export type TriageChangeOutcome = typeof TriageChangeOutcome.Type;

const TriageItemSighting = Schema.Struct({
  firstSeenAt: Schema.NullOr(Schema.Number),
  meaningfulChangedAt: Schema.NullOr(Schema.Number),
  isNew: Schema.Boolean,
  changedSummary: Text,
});

const TriageMorningDigest = Schema.Struct({
  sinceAt: Schema.Number,
  sinceLabel: Text,
  newCount: Schema.Int,
  changedCount: Schema.Int,
  answeredByAgents: Schema.Int,
  clientReplied: Schema.Int,
  summaryLine: Text,
});

const TriageSightings = Schema.Struct({
  items: Schema.Record(Text, TriageItemSighting),
  digest: TriageMorningDigest,
});
export type TriageSightings = typeof TriageSightings.Type;

export const TriageHeldBack = Schema.Struct({
  id: Text,
  client: Text,
  owner: Text,
  reason: Text,
  detail: Text,
});
export type TriageHeldBack = typeof TriageHeldBack.Type;

export const TodayEntry = Schema.Struct({
  id: Text,
  area: Schema.Literals(["needs", "working", "done"]),
  machine: MaybeText,
  projectId: MaybeText,
  sectionId: MaybeText,
  client: MaybeText,
  title: Text,
  detail: MaybeText,
  status: MaybeText,
  lastAt: MaybeText,
  nextAt: MaybeText,
  nextAction: Text,
  destination: Text,
  chat: Schema.NullOr(TodayChat),
  url: MaybeText,
  review: Schema.optionalKey(TodayReview),
  triage: Schema.optionalKey(
    Schema.Struct({
      outcome: Schema.optionalKey(Schema.Literals(["proved_done", "not_needed", "answered"])),
      actionKey: Schema.optionalKey(Text),
      refreshKey: Schema.optionalKey(Text),
      mayBeStale: Schema.optionalKey(Schema.Boolean),
      checkedAt: Schema.optionalKey(Text),
      answerKey: Schema.optionalKey(Text),
      actionTitle: Schema.optionalKey(Text),
      question: Schema.optionalKey(Text),
      workKind: Schema.optionalKey(Text),
      ...TriagePriorityFields,
      reminderOnly: Schema.optionalKey(Schema.Boolean),
      decisionClass: Schema.optionalKey(
        Schema.Literals(["draft_review", "fast_answer", "check_draft"]),
      ),
      choices: Schema.optionalKey(Schema.Array(Text)),
      sourceLabel: Schema.optionalKey(Text),
      sourceAt: Schema.optionalKey(Text),
      owner: Schema.optionalKey(Text),
      actingOwner: Schema.optionalKey(Text),
      yesEffect: Schema.optionalKey(Text),
      noEffect: Schema.optionalKey(Text),
      snoozedUntil: Schema.optionalKey(Text),
      askedSummary: Schema.optionalKey(Text),
      askedOwner: Schema.optionalKey(Text),
      askedAt: Schema.optionalKey(Text),
      replyText: Schema.optionalKey(Text),
      answeredText: Schema.optionalKey(Text),
      answeredOwner: Schema.optionalKey(Text),
      answeredAt: Schema.optionalKey(Text),
      waitingOn: Schema.optionalKey(Text),
      blockedBy: Schema.optionalKey(Text),
      remind: Schema.optionalKey(Text),
      waitingReturned: Schema.optionalKey(Schema.Boolean),
      waitingReturnReason: Schema.optionalKey(Text),
      nudgedOwner: Schema.optionalKey(Text),
      nudgedAt: Schema.optionalKey(Text),
      assignedElsewhere: Schema.optionalKey(Schema.Boolean),
      clientCode: Text,
      priority: Text,
      cadence: Schema.optionalKey(Text),
      revision: Text,
      threadId: Text,
      fix: Text,
      changes: Text,
      unchecked: Text,
      facts: Schema.Array(Text),
      suggestedAnswers: Schema.optionalKey(Schema.Array(Text)),
      suggestedPrompts: Schema.optionalKey(Schema.Array(Text)),
      whatWeThink: Schema.optionalKey(Text),
      whatHappened: Schema.optionalKey(Text),
      recommendedAction: Schema.optionalKey(Text),
      whatsNext: Schema.optionalKey(Text),
      expectedNextSteps: Schema.optionalKey(Text),
    }),
  ),
  requestId: Schema.optionalKey(Text),
  watchable: Schema.optionalKey(Schema.Boolean),
  countsTowardDay: Schema.optionalKey(Schema.Boolean),
});
export type TodayEntry = typeof TodayEntry.Type;

export const TodayClientStatus = Schema.Literals(["green", "yellow", "orange"]);
export type TodayClientStatus = typeof TodayClientStatus.Type;
export const TodayDragon = Schema.Literals([
  "egg",
  "lavender",
  "clover",
  "ripple",
  "ember",
  "honey",
  "fig",
  "pebble",
]);
export type TodayDragon = typeof TodayDragon.Type;
export const TodayDragonMetric = Schema.Literals(["answers", "finished", "fine", "chats"]);
export type TodayDragonMetric = typeof TodayDragonMetric.Type;
export const TodayCollection = Schema.Struct({
  revision: Schema.Int,
  selected: TodayDragon,
  dragons: Schema.Array(
    Schema.Struct({
      id: TodayDragon,
      hatchedOn: MaybeText,
      progress: Schema.NullOr(
        Schema.Struct({ metric: TodayDragonMetric, done: Schema.Int, total: Schema.Int }),
      ),
    }),
  ),
});
export type TodayCollection = typeof TodayCollection.Type;

const ClientKey = Text.check(Schema.isMinLength(1), Schema.isMaxLength(300));
const TodayPin = Schema.Struct({ key: ClientKey, name: Text, color: TodayClientStatus });
export const TodayPreferences = Schema.Struct({
  revision: Schema.Int,
  pins: Schema.Array(TodayPin),
  dragon: TodayDragon,
});
export type TodayPreferences = typeof TodayPreferences.Type;
export const TodayPreferencesResult = Schema.Struct({
  ...TodayPreferences.fields,
  collection: Schema.optionalKey(TodayCollection),
  claimedHatch: Schema.optionalKey(TodayDragon),
});
export type TodayPreferencesResult = typeof TodayPreferencesResult.Type;
export const TodayPreferencesChange = Schema.Union([
  Schema.Struct({ action: Schema.Literal("pin"), key: ClientKey }),
  Schema.Struct({ action: Schema.Literal("unpin"), key: ClientKey }),
  Schema.Struct({ action: Schema.Literal("color"), key: ClientKey, color: TodayClientStatus }),
  Schema.Struct({ action: Schema.Literal("dragon"), dragon: TodayDragon }),
  Schema.Struct({ action: Schema.Literal("claimHatch"), dragon: TodayDragon }),
]);
export type TodayPreferencesChange = typeof TodayPreferencesChange.Type;

const TodayClient = Schema.Struct({
  key: ClientKey,
  name: Text,
  aliases: Schema.Array(Text),
  sections: Schema.Array(Schema.Struct({ environmentId: Text, projectId: Text, sectionId: Text })),
  lastAt: MaybeText,
  chatAt: MaybeText,
  chat: Schema.NullOr(TodayChat),
});
export type TodayClient = typeof TodayClient.Type;

export const TriageAnswer = Schema.Struct({
  savedAt: Text,
  revision: Text,
  projectId: Text,
  sectionId: Text,
  threadId: Text,
  item: Text,
  title: Text,
  think: Text,
  fix: Text,
  changed: Text,
  unchecked: Text,
});
export type TriageAnswer = typeof TriageAnswer.Type;

export const TodaySnapshot = Schema.Struct({
  connectAt: Schema.optionalKey(Schema.Number),
  triageAnswers: Schema.optionalKey(Schema.Array(TriageAnswer)),
  triageSightings: Schema.optionalKey(TriageSightings),
  heldBack: Schema.optionalKey(Schema.Array(TriageHeldBack)),
  entries: Schema.Array(TodayEntry),
  unavailable: Schema.Array(Text),
  clients: Schema.optionalKey(Schema.Array(TodayClient)),
  preferences: Schema.optionalKey(TodayPreferences),
  collection: Schema.optionalKey(TodayCollection),
  reviewProgress: Schema.optionalKey(
    Schema.Array(Schema.Struct({ client: Text, start: Schema.Int, answered: Schema.Int })),
  ),
  reviewCompletions: Schema.optionalKey(
    Schema.Array(Schema.Struct({ id: Text, client: Text, at: Text })),
  ),
  dayProgress: Schema.optionalKey(Schema.Struct({ done: Schema.Int, total: Schema.Int })),
  updatedAt: Schema.optionalKey(Schema.Number),
  refreshing: Schema.optionalKey(Schema.Boolean),
});
export type TodaySnapshot = typeof TodaySnapshot.Type;
