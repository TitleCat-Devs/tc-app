import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { EnvironmentId, EventId, ThreadId } from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import {
  idleThreadProjection,
  liveThreadShell,
  liveThreadsLayer,
} from "../mcp/McpToolAccess.testkit.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import { ProductionCommitStore, layer as storeLayer } from "./ProductionCommitStore.ts";
import { ThreadProduction } from "./ThreadProduction.ts";
import { parsePantherDeploymentReference } from "@t3tools/contracts";
import { handlers, toolkit } from "./ProductionCommitMcp.ts";

const services = Layer.mergeAll(
  liveThreadsLayer,
  ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
  storeLayer,
  Layer.succeed(ThreadProduction, {
    published: (url) => Effect.succeed(parsePantherDeploymentReference(url)?.url ?? null),
    read: () => Effect.die("This test only links revisions"),
    legacyRead: () => Effect.die("This test only links revisions"),
  }),
).pipe(Layer.provide(Sqlite.layerMemory));

it.effect(
  "links multiple validated revisions to their calling thread and keeps retries idempotent",
  () =>
    Effect.gen(function* () {
      const store = yield* ProductionCommitStore;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const threadId = ThreadId.make("production-commit-thread");
      const thread = idleThreadProjection(liveThreadShell(threadId)).thread;
      yield* projections.apply({
        id: EventId.make("event:production-commit-thread"),
        type: "thread.created",
        threadId,
        occurredAt: thread.createdAt,
        payload: thread,
      });
      const tools = yield* toolkit.pipe(
        Effect.provide(McpToolAccess.HandlersLayer.layer(handlers)),
      );
      const first = `https://github.com/acme/app/commit/${"a".repeat(40)}`;
      const last = `https://github.com/acme/app/commit/${"b".repeat(40)}`;
      const invalid = "https://github.com/acme/app/commit/short";
      const link = tools.handle("link_commits", { urls: [first, last, invalid, first] }).pipe(
        Stream.unwrap,
        Stream.runCollect,
        Effect.provideService(McpInvocationContext.McpInvocationContext, {
          environmentId: EnvironmentId.make("production-commit-environment"),
          requestNamespace: "production-commit-session",
          thread: {
            threadId,
            providerInstanceId: thread.providerInstanceId,
            providerSessionId: "production-commit-session",
          },
          client: undefined,
          capabilities: new Set(["orchestration", "pull-requests"] as const),
          issuedAt: 1,
        }),
      );
      expect((yield* link).at(-1)?.result).toEqual({
        linked: [first, last],
        invalidUrls: [invalid],
      });
      yield* link;
      expect((yield* store.list(threadId)).map(({ url }) => url)).toEqual([last, first]);
      expect(yield* store.list(ThreadId.make("other"))).toEqual([]);
      yield* store.update(threadId, [], [last], []);
      yield* store.update(threadId, [last], [], [{ oldUrl: first, newUrl: last }], false);
      expect(yield* store.list(threadId)).toEqual([{ url: first, replacedBy: null }]);
      yield* store.update(threadId, [last], [], [{ oldUrl: first, newUrl: last }]);
      expect(yield* store.list(threadId)).toEqual([
        { url: last, replacedBy: null },
        { url: first, replacedBy: last },
      ]);
    }).pipe(Effect.provide(services)),
);
