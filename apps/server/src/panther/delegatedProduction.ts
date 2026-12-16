import {
  parsePantherDeploymentReference,
  type OrchestrationV2AppThread,
  type ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import { ProductionCommitStore } from "./ProductionCommitStore.ts";

type Link = { readonly url: string; readonly replacedBy: string | null };

export const delegatedProductionLinks = Effect.fn("Panther.delegatedProductionLinks")(
  function* (scope: McpInvocationScope, child: OrchestrationV2AppThread) {
    const client = scope.client;
    const origin = child.delegatedFrom;
    if (
      client?.linked !== true ||
      child.linkOrigin?.sessionId !== client.sessionId ||
      !origin ||
      client.senderThread?.environmentId !== origin.environmentId ||
      client.senderThread.threadId !== origin.threadId
    )
      return [];
    const store = yield* Effect.serviceOption(ProductionCommitStore);
    return Option.isSome(store)
      ? yield* store.value.list(child.id).pipe(Effect.map((links) => links.slice(0, 100)))
      : [];
  },
  Effect.orElseSucceed(() => []),
);

export const importDelegatedProduction = Effect.fn("Panther.importDelegatedProduction")(
  function* (threadId: ThreadId, rows: ReadonlyArray<Link>) {
    if (rows.length === 0) return;
    const store = yield* Effect.serviceOption(ProductionCommitStore);
    if (Option.isNone(store)) return;
    const link = (url: string) => {
      const parsed = parsePantherDeploymentReference(url);
      return parsed?.revision?.length === 40 ? parsed : null;
    };
    const urls = [];
    const replacements = [];
    for (const row of rows) {
      const current = link(row.url);
      if (!current) continue;
      urls.push(current.url);
      const next = row.replacedBy ? link(row.replacedBy) : null;
      if (next && current.repository.toLowerCase() === next.repository.toLowerCase()) {
        urls.push(next.url);
        replacements.push({ oldUrl: current.url, newUrl: next.url });
      }
    }
    if (urls.length > 0) yield* store.value.update(threadId, urls, [], replacements, false);
  },
  Effect.catch((cause) =>
    Effect.logWarning("Couldn’t import delegated Panther production links.", { cause }),
  ),
);
