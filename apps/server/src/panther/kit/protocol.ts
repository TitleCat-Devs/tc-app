import { ProviderInstanceId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";

const threadId = Schema.String.check(Schema.isPattern(/^kit-[0-9a-f]{32}$/u));
const requestId = Schema.String.check(Schema.isPattern(/^[0-9a-f]{32}$/u));

const KitRequest = Schema.Union([
  Schema.Struct({
    op: Schema.Literal("turn"),
    threadId,
    requestId,
    providerInstanceId: ProviderInstanceId,
    backend: Schema.Literals(["claude", "codex", "antigravity"]),
    model: Schema.String.check(Schema.isMaxLength(256)),
    effort: Schema.String.check(Schema.isMaxLength(64)),
    prompt: Schema.NonEmptyString,
  }),
  Schema.Struct({ op: Schema.Literals(["status", "interrupt"]), threadId, requestId }),
]);
export type KitRequest = typeof KitRequest.Type;

export const decodeRequest = Schema.decodeUnknownOption(
  Schema.Union([KitRequest, Schema.Struct({ op: Schema.Literal("authorize"), threadId })]),
  { onExcessProperty: "error" },
);

export interface KitResponse {
  readonly threadId: string;
  readonly requestId: string;
  readonly runId: string | null;
  readonly status:
    | "unknown"
    | "pending"
    | "running"
    | "completed"
    | "failed"
    | "cancelled"
    | "interrupted"
    | "rolled_back";
  readonly text?: string;
  readonly detail?: string;
  readonly promptDropped?: true;
  readonly activity?: string;
  readonly nativeSessionId?: string;
  readonly usage?: Readonly<Record<string, number>>;
}
