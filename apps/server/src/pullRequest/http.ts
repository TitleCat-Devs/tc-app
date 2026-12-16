import {
  AuthOrchestrationReadScope,
  EnvironmentHttpApi,
  parsePantherDeploymentReference,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import { ProductionDeployments } from "@t3tools/source-control-github/server/panther/deployments";

import { annotateEnvironmentRequest, requireEnvironmentScope } from "../auth/http.ts";
import { traceLocalHandlerWork } from "../cloud/traceRelayRequest.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { readThreadProductionRevisions } from "../panther/threadProductionRevisions.ts";
import { ProjectService } from "../project/ProjectService.ts";
import * as PullRequestService from "./PullRequestService.ts";

// Large patches benefit from HTTP compression and flow control.
export const layer = HttpApiBuilder.group(
  EnvironmentHttpApi,
  "pullRequests",
  Effect.fnUntraced(function* (handlers) {
    const pullRequests = yield* PullRequestService.PullRequestService;
    const production = yield* ProductionDeployments;
    const projections = yield* ProjectionStoreV2;
    const projects = yield* ProjectService;
    return handlers
      .handle(
        "diff",
        Effect.fn("environment.pullRequests.diff")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          return yield* pullRequests.diff(args.payload).pipe(traceLocalHandlerWork);
        }),
      )
      .handle(
        "production",
        Effect.fn("environment.pullRequests.production")(function* (args) {
          yield* annotateEnvironmentRequest(args.endpoint.identifier);
          yield* requireEnvironmentScope(AuthOrchestrationReadScope);
          const recordedCommits =
            "threadId" in args.payload
              ? yield* readThreadProductionRevisions(args.payload.threadId, projections, projects)
              : [];
          const fallback = "threadId" in args.payload ? args.payload.fallbackReference : undefined;
          const reference = parsePantherDeploymentReference(
            args.payload.reference ?? recordedCommits[0] ?? fallback ?? "",
          );
          const commits = recordedCommits.length ? { recordedCommits } : {};
          if (!reference || !(yield* pullRequests.hasGitHubRepository(reference.repository))) {
            return {
              revision: null,
              commitUrl: null,
              checks: "unknown" as const,
              targets: [],
              ...commits,
            };
          }
          return {
            ...(yield* production.read(reference.url).pipe(traceLocalHandlerWork)),
            ...commits,
          };
        }),
      );
  }),
);
