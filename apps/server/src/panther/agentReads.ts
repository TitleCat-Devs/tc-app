import type { OrchestrationV2ThreadShell } from "@t3tools/contracts";
import { pantherTurnDigest } from "@t3tools/shared/panther/turnDigest";
import * as Effect from "effect/Effect";

import type { McpGatewayUpstream } from "../mcp/McpGateway.ts";
import type { McpThreadInvocationScope } from "../mcp/McpInvocationContext.ts";
import { isTitlecatUpstream } from "./titlecatTools.ts";

export function agentReadRun(
  scope: McpThreadInvocationScope,
  upstream: McpGatewayUpstream,
  shell: OrchestrationV2ThreadShell,
) {
  const runId = shell.activeRunId;
  if (
    !isTitlecatUpstream(upstream) ||
    scope.thread.subagent ||
    scope.thread.threadId !== shell.id ||
    scope.thread.providerInstanceId !== shell.providerInstanceId ||
    !runId ||
    runId !== shell.latestRunId ||
    shell.latestRunBackgroundWake ||
    shell.deletedAt ||
    shell.archivedAt ||
    shell.forkedFrom ||
    shell.lineage.parentThreadId ||
    shell.linkOrigin ||
    shell.delegatedFrom ||
    shell.workflowRun ||
    shell.handoff
  )
    return null;
  return runId;
}

export function agentReadHeaders(
  scope: McpThreadInvocationScope,
  upstream: McpGatewayUpstream,
  shell: OrchestrationV2ThreadShell,
) {
  const runId = agentReadRun(scope, upstream, shell);
  if (!runId) return Effect.succeed({});
  return Effect.promise(async () => {
    const digest = await pantherTurnDigest(
      { environmentId: scope.environmentId, threadId: shell.id },
      runId,
    );
    return digest ? { "x-panther-turn": digest } : {};
  });
}
