import {
  McpCapabilityUnavailableError,
  OrchestratorMcpFailure,
  parsePantherDeploymentReference,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import { unavailable } from "../mcp/threadAccess.ts";
import { ProjectionStoreV2 } from "../orchestration-v2/ProjectionStore.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";

const CommitUrls = Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(350)));
const LinkInput = Schema.Struct({
  urls: CommitUrls.check(Schema.isMinLength(1), Schema.isMaxLength(50)).annotate({
    description: "GitHub commit URLs with full 40-character SHAs, oldest first.",
  }),
});

export const toolkit = Toolkit.make(
  Tool.make("link_commits", {
    description:
      "Link the GitHub commits you made or pushed to this thread's Production status. After committing or pushing, batch all exact commit URLs from that work in one call. Skip revisions you only inspected.",
    parameters: LinkInput,
    success: Schema.Struct({ linked: CommitUrls, invalidUrls: CommitUrls }),
    failure: Schema.Union([OrchestratorMcpFailure, McpCapabilityUnavailableError]),
    failureMode: "return",
    dependencies: [
      McpInvocationContext.McpInvocationContext,
      ThreadManagementService,
      ProjectionStoreV2,
    ],
  })
    .annotate(Tool.Title, "Link commits to thread")
    .annotate(Tool.Readonly, false)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.Idempotent, true)
    .annotate(Tool.OpenWorld, false)
    .annotate(
      McpSchema.EnabledWhen,
      () =>
        McpInvocationContext.hiddenFromOutsideClients() &&
        McpInvocationContext.hiddenWithoutForge(),
    ),
);

const link = Effect.fn("PantherProduction.linkCommits")(function* ({
  urls,
}: typeof LinkInput.Type) {
  const { thread } = yield* McpInvocationContext.requireMcpCapability("pull-requests");
  if (!thread)
    return yield* new OrchestratorMcpFailure({
      code: "target_required",
      message: "Link commits from the Panther thread that made them.",
    });
  const projections = yield* ProjectionStoreV2;
  const linked = new Set<string>();
  const invalidUrls: Array<string> = [];
  for (const url of urls) {
    const ref = parsePantherDeploymentReference(url);
    if (ref?.revision?.length !== 40) {
      invalidUrls.push(url);
      continue;
    }
    linked.add(`https://github.com/${ref.repository.toLowerCase()}/commit/${ref.revision}`);
  }
  const commitUrls = [...linked];
  if (commitUrls.length > 0) {
    yield* projections
      .saveThreadProductionCommitLinks(thread.threadId, commitUrls)
      .pipe(Effect.mapError(unavailable));
  }
  return { linked: commitUrls, invalidUrls };
});

export const handlers = McpToolAccess.toLayer(toolkit, {
  link_commits: McpToolAccess.writesThreads(() => [undefined], link),
});
