import {
  GranolaAgentRead,
  type GranolaAgentReply,
  type GranolaAgentResult,
} from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

const encode = Schema.encodeEffect(Schema.fromJsonString(GranolaAgentRead));

export function granolaChannel(send: (line: string) => Effect.Effect<void, unknown>) {
  const pending = new Map<string, Deferred.Deferred<GranolaAgentResult>>();
  return {
    read: Effect.fn("GranolaAgentChannel.read")(function* (
      input: Omit<GranolaAgentRead, "type" | "requestId">,
    ) {
      const requestId = SecureRandom.uuidV4Unsafe();
      const answer = yield* Deferred.make<GranolaAgentResult>();
      pending.set(requestId, answer);
      return yield* encode({ type: "granolaRead", requestId, ...input }).pipe(
        Effect.flatMap(send),
        Effect.andThen(Deferred.await(answer)),
        Effect.timeout("46 seconds"),
        Effect.orElseSucceed(() => ({ error: "unavailable" }) as const),
        Effect.ensuring(Effect.sync(() => pending.delete(requestId))),
      );
    }),
    receive({ requestId, result }: GranolaAgentReply) {
      const answer = pending.get(requestId);
      return answer ? Deferred.succeed(answer, result).pipe(Effect.asVoid) : Effect.void;
    },
  };
}
