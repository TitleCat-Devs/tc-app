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
import { ProductionCommitStore } from "./ProductionCommitStore.ts";
import { ThreadProduction } from "./ThreadProduction.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";

const CommitUrls = Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(350)));
const LinkInput = Schema.Struct({
  urls: CommitUrls.check(Schema.isMaxLength(50)).annotate({
    description: "GitHub commit URLs with full 40-character SHAs, oldest first.",
  }),
  removeUrls: Schema.optionalKey(
    CommitUrls.check(Schema.isMaxLength(50)).annotate({
      description: "Exact commit URLs previously linked in error.",
    }),
  ),
  replaces: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        oldUrl: TrimmedNonEmptyString.check(Schema.isMaxLength(350)),
        newUrl: TrimmedNonEmptyString.check(Schema.isMaxLength(350)),
      }),
    )
      .check(Schema.isMaxLength(50))
      .annotate({
        description:
          "Known commit replacements after an amend or rebase. Never infer replacements just from ancestry.",
      }),
  ),
});

export const toolkit = Toolkit.make(
  Tool.make("link_commits", {
    description:
      "After pushing or publishing commits with GitHub, link every exact commit URL from that work in one call so Panther can track production. Include each independent commit. Skip unpublished local commits and revisions you only inspected. Record known replacements after amending or rebasing, or remove incorrect links.",
    parameters: LinkInput,
    success: Schema.Struct({ linked: CommitUrls, invalidUrls: CommitUrls }),
    failure: Schema.Union([OrchestratorMcpFailure, McpCapabilityUnavailableError]),
    failureMode: "return",
    dependencies: [
      McpInvocationContext.McpInvocationContext,
      ThreadManagementService,
      ProjectionStoreV2,
      ProductionCommitStore,
      ThreadProduction,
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

function exactUrl(url: string) {
  const ref = parsePantherDeploymentReference(url);
  return ref?.revision?.length === 40
    ? `https://github.com/${ref.repository.toLowerCase()}/commit/${ref.revision}`
    : null;
}

const link = Effect.fn("PantherProduction.linkCommits")(function* ({
  urls,
  removeUrls = [],
  replaces = [],
}: typeof LinkInput.Type) {
  const { thread } = yield* McpInvocationContext.requireMcpCapability("pull-requests");
  if (!thread)
    return yield* new OrchestratorMcpFailure({
      code: "target_required",
      message: "Link commits from the Panther thread that made them.",
    });
  const projections = yield* ProjectionStoreV2;
  const store = yield* ProductionCommitStore;
  const production = yield* ThreadProduction;
  const native = yield* projections.findThread(thread.threadId).pipe(Effect.mapError(unavailable));
  const targets = new Set([thread.threadId]);
  let parent = native;
  while (parent?.lineage.relationshipToParent === "subagent" && parent.lineage.parentThreadId) {
    const id = parent.lineage.parentThreadId;
    if (targets.has(id)) break;
    parent = yield* projections.findThread(id).pipe(Effect.mapError(unavailable));
    if (
      !parent ||
      parent.deletedAt ||
      parent.linkOrigin?.sessionId !== native?.linkOrigin?.sessionId
    )
      break;
    targets.add(id);
  }

  const linked = new Set<string>();
  const invalidUrls = new Set<string>();
  const references = [...new Set([...urls, ...replaces.map(({ newUrl }) => newUrl)])];
  const checked = yield* Effect.forEach(
    references,
    (url) => (exactUrl(url) ? production.published(url) : Effect.succeed(null)),
    { concurrency: 4 },
  );
  for (const [index, url] of references.entries()) {
    const canonical = checked[index];
    if (canonical) linked.add(canonical);
    else invalidUrls.add(url);
  }

  const removals = removeUrls.flatMap((url) => {
    const canonical = exactUrl(url);
    if (!canonical) invalidUrls.add(url);
    return canonical ? [canonical] : [];
  });
  const replacements = replaces.flatMap(({ oldUrl, newUrl }) => {
    const old = exactUrl(oldUrl);
    const next = exactUrl(newUrl);
    if (
      !old ||
      !next ||
      !linked.has(next) ||
      old.split("/commit/")[0] !== next.split("/commit/")[0]
    ) {
      invalidUrls.add(!old ? oldUrl : newUrl);
      return [];
    }
    return [{ oldUrl: old, newUrl: next }];
  });
  for (const target of targets) {
    yield* store
      .update(target, [...linked], removals, replacements)
      .pipe(Effect.mapError(unavailable));
  }
  return { linked: [...linked], invalidUrls: [...invalidUrls] };
});

export const handlers = McpToolAccess.toLayer(toolkit, {
  link_commits: McpToolAccess.writesThreads(() => [undefined], link),
});
