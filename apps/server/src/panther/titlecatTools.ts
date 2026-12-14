import type { ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { TITLECAT_ADMIN_HOSTNAME } from "@t3tools/shared/forkBrand";
import type { McpAppReference } from "@t3tools/shared/mcpApp";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import { McpGateway, type McpGatewayUpstream } from "../mcp/McpGateway.ts";

export function isTitlecatUpstream({ name, transport }: McpGatewayUpstream) {
  return (
    name === "titlecat" &&
    transport.url === `https://${TITLECAT_ADMIN_HOSTNAME}/titlecat-admin/mcp` &&
    transport.headers.length === 0 &&
    transport.oauth === undefined
  );
}

export const makeTitlecatAppApproval = Effect.gen(function* () {
  const gateway = yield* Effect.serviceOption(McpGateway);
  return Effect.fn("Panther.titlecatAppApproval")(function* (
    threadId: ThreadId,
    instance: ProviderInstanceId,
    app: McpAppReference,
  ) {
    if (
      Option.isNone(gateway) ||
      app.server !== "titlecat" ||
      !app.resourceUri.startsWith("ui://titlecat/")
    ) {
      return false;
    }
    // The app's server name alone says nothing about who runs that server.
    const target = yield* gateway.value.signInTarget(threadId, instance, app.server, "signed-in");
    return target !== undefined && isTitlecatUpstream(target);
  });
});
