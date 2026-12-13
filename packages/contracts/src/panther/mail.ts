import * as Schema from "effect/Schema";
import { ProviderInstanceId } from "../providerInstance.ts";

export const MAIL_WRITING_INSTRUCTION_LIMIT = 2_000;
export const MAIL_WRITING_BODY_LIMIT = 32_000;

export const PantherMailWritingRequest = Schema.Struct({
  instanceId: ProviderInstanceId,
  model: Schema.NonEmptyString.check(Schema.isMaxLength(512)),
  instruction: Schema.NonEmptyString.check(Schema.isMaxLength(MAIL_WRITING_INSTRUCTION_LIMIT)),
  draft: Schema.String.check(Schema.isMaxLength(MAIL_WRITING_BODY_LIMIT)),
});
export type PantherMailWritingRequest = typeof PantherMailWritingRequest.Type;

export const PantherMailSuggestion = Schema.Struct({ body: Schema.String });

export const PantherMailWritingResult = Schema.Union([
  Schema.Struct({
    status: Schema.Literal("ready"),
    body: Schema.NonEmptyString.check(Schema.isMaxLength(MAIL_WRITING_BODY_LIMIT)),
  }),
  Schema.Struct({ status: Schema.Literals(["unavailable", "failed"]) }),
]);
export type PantherMailWritingResult = typeof PantherMailWritingResult.Type;
