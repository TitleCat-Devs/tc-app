import * as Schema from "effect/Schema";

/** Context beyond this is cut by the client; the server rejects longer requests. */
export const PANTHER_BRIEF_CONTEXT_MAX_LENGTH = 24_000;

export const PantherBriefKind = Schema.Literals([
  "mail-thread",
  "calendar-event",
  "slack-catch-up",
  "issue",
  "company",
  "daily",
]);
export type PantherBriefKind = typeof PantherBriefKind.Type;

export const PantherBriefInput = Schema.Struct({
  kind: PantherBriefKind,
  title: Schema.String.check(Schema.isMaxLength(500)),
  context: Schema.String.check(Schema.isMaxLength(PANTHER_BRIEF_CONTEXT_MAX_LENGTH)),
  instructions: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(2_000))),
});
export type PantherBriefInput = typeof PantherBriefInput.Type;

export const PantherSuggestedReply = Schema.Struct({
  label: Schema.String,
  text: Schema.String,
});
export type PantherSuggestedReply = typeof PantherSuggestedReply.Type;

/** Every list is present; an empty one means the item has none. */
export const PantherBrief = Schema.Struct({
  summary: Schema.String,
  asks: Schema.Array(Schema.String),
  suggestedReplies: Schema.Array(PantherSuggestedReply),
  nextSteps: Schema.Array(Schema.String),
});
export type PantherBrief = typeof PantherBrief.Type;

export class PantherAssistUnavailableError extends Schema.TaggedError<PantherAssistUnavailableError>()(
  "PantherAssistUnavailableError",
  {},
) {
  override get message(): string {
    return "No signed-in provider can write briefs. Connect one in Settings → Providers.";
  }
}

export class PantherBriefGenerationError extends Schema.TaggedError<PantherBriefGenerationError>()(
  "PantherBriefGenerationError",
  { cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return "Your agent could not write a brief for this item.";
  }
}
