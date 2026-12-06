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

export const TodayReviewAnswer = Schema.Struct({
  id: Schema.String.check(Schema.isMaxLength(250)),
  version: Schema.String.check(Schema.isMaxLength(250)),
  choice: Schema.String.check(Schema.isMaxLength(250)),
  note: Schema.String.check(Schema.isMaxLength(4000)),
  at: Schema.String.check(Schema.isMaxLength(64)),
});
export type TodayReviewAnswer = typeof TodayReviewAnswer.Type;
export const TodayReviewResult = Schema.Literals(["saved", "changed", "invalid", "unavailable"]);
export type TodayReviewResult = typeof TodayReviewResult.Type;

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
});
export type TodayEntry = typeof TodayEntry.Type;

export const TodaySnapshot = Schema.Struct({
  entries: Schema.Array(TodayEntry),
  unavailable: Schema.Array(Text),
});
export type TodaySnapshot = typeof TodaySnapshot.Type;
