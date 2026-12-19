import { AuthOrchestrationReadScope, EnvironmentHttpApi } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import { annotateEnvironmentRequest, requireEnvironmentScope } from "../auth/http.ts";
import { traceLocalHandlerWork } from "../cloud/traceRelayRequest.ts";
import { ProductionCommitStore } from "./ProductionCommitStore.ts";
import { ThreadProduction } from "./ThreadProduction.ts";

export const layer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "pantherProduction",
  Effect.fnUntraced(function* (handlers) {
    const production = yield* ThreadProduction;
    const links = yield* ProductionCommitStore;
    return handlers
      .handle(
        "read",
        Effect.fn("environment.pantherProduction.read")(function* ({ endpoint, payload }) {
          yield* annotateEnvironmentRequest(endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* production
            .read(payload.threadId, payload.includeWorkflows, payload.workflowFor)
            .pipe(traceLocalHandlerWork);
        }),
      )
      .handle(
        "changes",
        Effect.fn("environment.pantherProduction.changes")(function* ({ endpoint, params }) {
          yield* annotateEnvironmentRequest(endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* links.nextChange(params.threadId);
        }),
      )
      .handle(
        "legacy",
        Effect.fn("environment.pantherProduction.legacy")(function* ({ endpoint, payload }) {
          yield* annotateEnvironmentRequest(endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          const result = "threadId" in payload ? yield* production.read(payload.threadId) : null;
          const reference =
            payload.reference ??
            result?.commits[0]?.url ??
            ("fallbackReference" in payload ? payload.fallbackReference : undefined);
          const evidence =
            result?.commits.find(({ url }) => url === reference)?.evidence ??
            (yield* production.legacyRead(reference ?? "").pipe(traceLocalHandlerWork));
          return result
            ? { ...evidence, recordedCommits: result.commits.map(({ url }) => url) }
            : evidence;
        }),
      );
  }),
);
