import * as Schema from "effect/Schema";
import { ProjectId, ThreadId } from "./baseSchemas.ts";

/** How a client asks for a section's open items; the server decides whether to ask the model again. */
export const SectionNeedsRefresh = Schema.Literals(["auto", "turn", "manual"]);
export type SectionNeedsRefresh = typeof SectionNeedsRefresh.Type;

export const SectionNeedsRequest = Schema.Struct({
  projectId: ProjectId,
  sectionId: Schema.String,
  refresh: SectionNeedsRefresh,
});
export type SectionNeedsRequest = typeof SectionNeedsRequest.Type;

export const SectionNeedsItemKind = Schema.Literals([
  "question",
  "next",
  "blocked",
  "follow_up",
  "due",
]);
export type SectionNeedsItemKind = typeof SectionNeedsItemKind.Type;

export const SectionNeedsItem = Schema.Struct({
  threadId: ThreadId,
  chatTitle: Schema.String,
  kind: SectionNeedsItemKind,
  text: Schema.String,
  due: Schema.NullOr(Schema.String),
});
export type SectionNeedsItem = typeof SectionNeedsItem.Type;

export const SectionNeedsView = Schema.Struct({
  projectId: ProjectId,
  sectionId: Schema.String,
  sectionName: Schema.String,
  items: Schema.Array(SectionNeedsItem),
  /** When the model last answered, or null when it never has. */
  updatedAt: Schema.NullOr(Schema.String),
  /** Set when the latest refresh failed; the items are the last good list. */
  error: Schema.NullOr(Schema.String),
});
export type SectionNeedsView = typeof SectionNeedsView.Type;
