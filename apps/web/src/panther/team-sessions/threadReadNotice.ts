import { ThreadId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

const subagentId = ThreadId.check(Schema.isMaxLength(200), Schema.isPattern(/^[^\0]+$/u));
export const isSharedSubagentId = Schema.is(subagentId);
export const MAX_SUBAGENT_DEPTH = 16;
const subagentPath = Schema.Array(subagentId).check(Schema.isMaxLength(MAX_SUBAGENT_DEPTH));

const key = Schema.String.check(Schema.isPattern(/^[a-f0-9]{32}$/));
const ThreadReadNotice = Schema.Struct({
  source: Schema.Literals(["thread-read", "thread-subagent-read"]),
  subagents: Schema.optionalKey(subagentPath),
  id: Schema.String.check(Schema.isPattern(/^thread:[a-f0-9]{32}$/)),
  ticket: key,
  readId: key,
  op: Schema.Literals(["stream", "history", "item", "attachment", "command", "close"]),
  target: Schema.String.check(Schema.isMaxLength(2048)),
});
export type ThreadReadNotice = typeof ThreadReadNotice.Type;
export const isThreadReadNotice = Schema.is(ThreadReadNotice);
