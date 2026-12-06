import * as Schema from "effect/Schema";

const Text = Schema.String;
const MaybeText = Schema.NullOr(Text);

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
  requestId: Schema.optionalKey(Text),
  watchable: Schema.optionalKey(Schema.Boolean),
  countsTowardDay: Schema.optionalKey(Schema.Boolean),
});
export type TodayEntry = typeof TodayEntry.Type;

export const TodaySnapshot = Schema.Struct({
  entries: Schema.Array(TodayEntry),
  unavailable: Schema.Array(Text),
  reviewProgress: Schema.optionalKey(
    Schema.Array(Schema.Struct({ client: Text, start: Schema.Int, answered: Schema.Int })),
  ),
  reviewCompletions: Schema.optionalKey(
    Schema.Array(Schema.Struct({ id: Text, client: Text, at: Text })),
  ),
  dayProgress: Schema.optionalKey(Schema.Struct({ done: Schema.Int, total: Schema.Int })),
});
export type TodaySnapshot = typeof TodaySnapshot.Type;
