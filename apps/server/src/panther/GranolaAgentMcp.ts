import {
  GranolaAgentInput,
  GranolaAgentPage,
  granolaReferenceId,
  OrchestratorMcpFailure,
  type OrchestrationV2ConversationMessage,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import { collectComposerContextReferences } from "@t3tools/shared/composerContextReferences";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as McpClientOAuth from "../mcp/McpClientOAuth.ts";
import * as McpGateway from "../mcp/McpGateway.ts";
import { gatewayStillAllows } from "../mcp/mcpGatewayPolicy.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import { readCaller, unavailable } from "../mcp/threadAccess.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as DesktopBrowserChannel from "../preview/DesktopBrowserChannel.ts";
import * as ServerSettings from "../serverSettings.ts";
import { agentReadRun } from "./agentReads.ts";

export const toolkit = Toolkit.make(
  Tool.make("t3_granola_read", {
    description:
      "Read the summary or transcript of a Granola meeting attached to this turn. Pass the exact noteId from the meeting reference. Continue with nextCursor as cursor until null. Private notes are excluded.",
    parameters: GranolaAgentInput,
    success: GranolaAgentPage,
    failure: OrchestratorMcpFailure,
    failureMode: "return",
    dependencies: [
      McpInvocationContext.McpInvocationContext,
      ThreadManagementService.ThreadManagementService,
      DesktopBrowserChannel.DesktopBrowserChannel,
      McpGateway.McpGateway,
      McpClientOAuth.McpClientOAuth,
      ServerSettings.ServerSettingsService,
    ],
  })
    .annotate(Tool.Readonly, true)
    .annotate(Tool.Destructive, false)
    .annotate(Tool.OpenWorld, true)
    .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients),
);

const problems = {
  reattach:
    "Ask the user to open this meeting in Panther desktop, choose Add to thread and send the new reference.",
  expired: "This meeting page expired. Read again from the first page.",
  reconnect:
    "Ask the user to check Granola and TitleCat tools in Panther Settings, then attach this meeting again.",
  unavailable: "Panther couldn't read this meeting. Keep Panther desktop open and retry.",
};

export function attachedMeeting(
  messages: ReadonlyArray<OrchestrationV2ConversationMessage>,
  threadId: ThreadId,
  runId: RunId,
  noteId: string,
) {
  for (const message of messages.toReversed()) {
    if (
      message.role !== "user" ||
      message.threadId !== threadId ||
      message.createdBy !== "user" ||
      message.creationSource !== "web" ||
      message.runId !== runId ||
      message.senderThreadId ||
      message.linkedSender ||
      message.scheduledTaskId ||
      !message.context
    )
      continue;
    const chips = collectComposerContextReferences(message.text);
    for (const item of message.context.records) {
      if (
        "payload" in item &&
        granolaReferenceId(item) === noteId &&
        message.context.records.filter((record) => record.contextId === item.contextId).length ===
          1 &&
        chips.some(({ kind, contextId }) => kind === item.kind && contextId === item.contextId)
      ) {
        return item;
      }
    }
  }
  return null;
}

const read = Effect.fn("GranolaAgentMcp.read")(function* (input: GranolaAgentInput) {
  const { scope, caller, threads } = yield* readCaller();
  const desktop = yield* DesktopBrowserChannel.DesktopBrowserChannel;
  const denied = new OrchestratorMcpFailure({
    code: "capability_denied",
    message: problems.reattach,
  });
  if (!desktop.granola || !caller || scope.client) return yield* denied;
  const session = yield* McpInvocationContext.requireThreadScope(scope, "Reading a meeting");
  const gateway = yield* McpGateway.McpGateway;
  const route = yield* gateway.upstream(session, "titlecat");
  const oauth = yield* McpClientOAuth.McpClientOAuth;
  const settings = yield* ServerSettings.ServerSettingsService;
  const reconnect = new OrchestratorMcpFailure({
    code: "capability_denied",
    message: problems.reconnect,
  });
  if (!route) return yield* reconnect;
  const allowed = Effect.fnUntraced(function* (thread: NonNullable<typeof caller>) {
    return (
      gatewayStillAllows(
        yield* settings.getSettings.pipe(Effect.mapError(unavailable)),
        thread,
        route.upstream,
      ) &&
      (yield* oauth.holdsToken(route.upstream)) &&
      !(yield* gateway.signInRequired(thread.id, "titlecat")) &&
      (yield* route.active)
    );
  });
  if (!(yield* allowed(caller))) return yield* reconnect;
  const runId = agentReadRun(session, route.upstream, caller);
  if (!runId) return yield* denied;
  const { messages } = yield* threads
    .getThreadRecords(caller.id, ["messages"], {
      messageRunIds: [runId],
      messageRoles: ["user"],
    })
    .pipe(Effect.mapError(unavailable));

  const noteId = input.noteId.replace(/^granola:/, "");
  const record = attachedMeeting(messages, caller.id, runId, noteId);
  if (!record || !(yield* route.active)) return yield* denied;
  const result = yield* desktop.granola({
    environmentId: scope.environmentId,
    threadId: caller.id,
    record,
    input: { ...input, noteId },
  });
  const current = yield* threads.getThreadShell(caller.id).pipe(Effect.mapError(unavailable));
  if (!current || agentReadRun(session, route.upstream, current) !== runId) return yield* denied;
  if (!(yield* allowed(current))) return yield* reconnect;
  if ("error" in result)
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: problems[result.error],
    });
  return result;
});

export const handlers = McpToolAccess.toLayer(toolkit, {
  t3_granola_read: McpToolAccess.readsAsCaller(read),
});

export const onDesktop = <A, E, R>(registration: Layer.Layer<A, E, R>) =>
  Layer.unwrap(
    DesktopBrowserChannel.DesktopBrowserChannel.pipe(
      Effect.map((channel) => (channel.granola ? registration : Layer.empty)),
    ),
  ).pipe(Layer.provide(DesktopBrowserChannel.layer));
