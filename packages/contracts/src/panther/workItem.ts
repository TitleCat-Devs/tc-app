import * as Schema from "effect/Schema";
import { MessageId } from "../baseSchemas.ts";
import { ComposerContextId } from "../composerContext.ts";

export const PANTHER_WORK_ITEM_KIND = "panther-item";
export const PANTHER_WORK_ITEM_READ_TOOL = "t3_work_item_read";

export const PantherWorkItemReadInput = Schema.Struct({
  messageId: MessageId,
  contextId: ComposerContextId,
  offset: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 64_000 }))),
});
export type PantherWorkItemReadInput = typeof PantherWorkItemReadInput.Type;

export const PantherWorkItemReadResult = Schema.Struct({
  text: Schema.String,
  nextOffset: Schema.NullOr(Schema.Int),
  file: Schema.optionalKey(
    Schema.Struct({ name: Schema.String, mimeType: Schema.String, path: Schema.String }),
  ),
});
