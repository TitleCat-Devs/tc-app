import { AuthOrchestrationReadScope, EnvironmentHttpApi } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import { annotateEnvironmentRequest, requireEnvironmentScope } from "../auth/http.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";

export const layer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "pantherTranscript",
  Effect.fnUntraced(function* (handlers) {
    const projections = yield* ProjectionStoreV2;
    return handlers.handle(
      "quoteSource",
      Effect.fn("environment.pantherTranscript.quoteSource")(function* ({ endpoint, payload }) {
        yield* annotateEnvironmentRequest(endpoint.identifier);
        yield* requireEnvironmentScope(AuthOrchestrationReadScope);
        return yield* Effect.gen(function* () {
          const thread = yield* projections.findThread(payload.threadId);
          if (!thread || thread.deletedAt) return null;
          const messages = yield* projections.getMessagesById(payload.threadId, [
            payload.messageId,
          ]);
          const source = messages.get(payload.messageId);
          if (source?.role !== "assistant") return null;
          if (source.runId !== null) {
            const { runs } = yield* projections.getThreadRecords(payload.threadId, ["runs"], {
              runIds: [source.runId],
            });
            if (runs.length !== 1 || runs[0]?.status === "rolled_back") return null;
          }
          return source.text;
        }).pipe(Effect.orElseSucceed(() => null));
      }),
    );
  }),
);
