import * as Schema from "effect/Schema";

const key = Schema.String.check(Schema.isPattern(/^[a-f0-9]{32}$/));
const ThreadReadNotice = Schema.Struct({
  source: Schema.Literal("thread-read"),
  id: Schema.String.check(Schema.isPattern(/^thread:[a-f0-9]{32}$/)),
  ticket: key,
  readId: key,
  op: Schema.Literals(["stream", "history", "item", "attachment", "command", "close"]),
  target: Schema.String.check(Schema.isMaxLength(2048)),
});
export type ThreadReadNotice = typeof ThreadReadNotice.Type;
export const isThreadReadNotice = Schema.is(ThreadReadNotice);
