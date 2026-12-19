import { OrchestratorMcpFailure } from "@t3tools/contracts";
import { MCP_APP_MIME_TYPE } from "@t3tools/shared/mcpApp";
import {
  GmailDraftAppResult,
  GmailDraftId,
  PANTHER_GMAIL_DRAFT_RESOURCE,
  PANTHER_GMAIL_DRAFT_TOOL,
} from "@t3tools/shared/panther/gmailDraftApp";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";

import * as McpClientOAuth from "../mcp/McpClientOAuth.ts";
import * as McpGateway from "../mcp/McpGateway.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import { gatewayStillAllows } from "../mcp/mcpGatewayPolicy.ts";
import { readCaller } from "../mcp/threadAccess.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerSettings from "../serverSettings.ts";
import { isTitlecatUpstream } from "./titlecatTools.ts";

const existingDraft = {
  draft_id: Schema.optionalKey(GmailDraftId),
  revision: Schema.optionalKey(GmailDraftId),
};
const draftBody = Schema.String.check(Schema.isMaxLength(30_000));
const requestId = Schema.String.check(Schema.isUUID());
const Input = Schema.Union([
  Schema.Struct({ action: Schema.Literal("open"), draft_id: GmailDraftId }),
  Schema.Struct({
    action: Schema.Literal("reply"),
    thread_id: GmailDraftId,
    reply_to: GmailDraftId,
    reply_all: Schema.optionalKey(Schema.Boolean),
    body: draftBody,
    request_id: requestId,
    ...existingDraft,
  }),
  Schema.Struct({
    action: Schema.Literal("save"),
    to: Schema.String,
    cc: Schema.optionalKey(Schema.String),
    bcc: Schema.optionalKey(Schema.String),
    subject: Schema.String,
    body: draftBody,
    html: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(120_000))),
    files: Schema.optionalKey(
      Schema.Array(
        Schema.Struct({ name: Schema.String, type: Schema.String, data: Schema.String }),
      ).check(Schema.isMaxLength(12)),
    ),
    reply_to: Schema.optionalKey(GmailDraftId),
    forward_id: Schema.optionalKey(GmailDraftId),
    request_id: requestId,
    ...existingDraft,
  }),
]);

const draft = Tool.make(PANTHER_GMAIL_DRAFT_TOOL, {
  description:
    "Save an unsent draft in your connected Gmail and open its editor in Panther. Use reply after reading the linked email, save for a new message or explicit recipients, HTML, and attachments, or open with an existing Gmail draft ID. To revise, supply the existing draft_id and its current revision. Reuse request_id only when retrying the same save. This tool never sends email.",
  parameters: Input,
  success: GmailDraftAppResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService,
    McpGateway.McpGateway,
    McpClientOAuth.McpClientOAuth,
    ServerSettings.ServerSettingsService,
    HttpClient.HttpClient,
  ],
})
  .annotate(Tool.Title, "Gmail draft")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.Meta, { ui: { resourceUri: PANTHER_GMAIL_DRAFT_RESOURCE, visibility: ["model"] } })
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenFromOutsideClients);

export const toolkit = Toolkit.make(draft);

const resultEnvelope = Schema.Struct({
  result: Schema.Struct({
    isError: Schema.optionalKey(Schema.Boolean),
    structuredContent: Schema.optionalKey(Schema.Unknown),
    _meta: Schema.optionalKey(Schema.Struct({ mailbox: Schema.optionalKey(Schema.Unknown) })),
  }),
});
const mailboxIdentity = Schema.Struct({ employee: GmailDraftAppResult.fields.mailbox });
const draftIdentity = Schema.Struct({ id: GmailDraftId, revision: GmailDraftId });
const replyIdentity = Schema.Struct({
  draft_id: GmailDraftId,
  revision: GmailDraftId,
  mailbox: GmailDraftAppResult.fields.mailbox,
});

const refused = () =>
  new OrchestratorMcpFailure({
    code: "capability_denied",
    message: "Connect TitleCat tools for this thread and connect your Google mailbox in Panther.",
  });
const failed = () =>
  new OrchestratorMcpFailure({
    code: "invalid_request",
    message: "Gmail couldn’t confirm the draft. Check Gmail Drafts before trying again.",
  });

const runDraft = Effect.fn("PantherGmailDraft.run")(function* (input: typeof Input.Type) {
  const { scope, caller } = yield* readCaller();
  if (!caller || !scope.thread || scope.client || scope.thread.subagent) return yield* refused();
  const gateway = yield* McpGateway.McpGateway;
  const oauth = yield* McpClientOAuth.McpClientOAuth;
  const settings = yield* ServerSettings.ServerSettingsService;
  const client = yield* HttpClient.HttpClient;
  const route = yield* gateway.upstream({ ...scope, thread: scope.thread }, "titlecat");
  if (
    !route ||
    !isTitlecatUpstream(route.upstream) ||
    !gatewayStillAllows(
      yield* settings.getSettings.pipe(Effect.mapError(refused)),
      caller,
      route.upstream,
    )
  ) {
    return yield* refused();
  }
  const token = yield* oauth.accessToken(route.upstream);
  if (!token || !(yield* route.active)) return yield* refused();

  const invoke = Effect.fn("PantherGmailDraft.invoke")(function* (
    name: "admin_status" | "read_mail_draft" | "draft_mail_reply" | "save_mail_draft",
    args: object,
  ) {
    const request = HttpClientRequest.post(route.upstream.transport.url).pipe(
      HttpClientRequest.bearerToken(token),
      HttpClientRequest.setHeader("accept", "application/json, text/event-stream"),
      HttpClientRequest.bodyJsonUnsafe({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      }),
    );
    const response = yield* client
      .execute(request)
      .pipe(
        Effect.provideService(FetchHttpClient.RequestInit, { redirect: "error" }),
        Effect.provideService(HttpClient.TracerPropagationEnabled, false),
        Effect.mapError(failed),
      );
    if (response.status === 401 || response.status === 403) return yield* refused();
    if (response.status !== 200) return yield* failed();
    const { result } = yield* response.json.pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(resultEnvelope)),
      Effect.mapError(failed),
    );
    if (result.isError) return yield* failed();
    return result._meta?.mailbox ?? result.structuredContent;
  });

  const { action, ...args } = input;
  if (input.action !== "open" && Boolean(input.draft_id) !== Boolean(input.revision)) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "Open the saved Gmail draft to get its current revision before editing.",
    });
  }
  const saved = yield* Effect.gen(function* () {
    if (action === "reply") {
      const { mailbox, draft_id, revision } = yield* invoke("draft_mail_reply", args).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(replyIdentity)),
      );
      return { mailbox, draftId: draft_id, revision };
    }
    const { employee: mailbox } = yield* invoke("admin_status", {}).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(mailboxIdentity)),
    );
    const identity = yield* invoke(
      action === "open" ? "read_mail_draft" : "save_mail_draft",
      args,
    ).pipe(Effect.flatMap(Schema.decodeUnknownEffect(draftIdentity)));
    return { mailbox, draftId: identity.id, revision: identity.revision };
  }).pipe(
    Effect.catchTags({ SchemaError: () => Effect.fail(failed()) }),
    Effect.raceFirst(route.ended.pipe(Effect.andThen(Effect.fail(refused())))),
    Effect.timeoutOrElse({ duration: "45 seconds", orElse: () => Effect.fail(failed()) }),
  );
  if (input.draft_id && input.draft_id !== saved.draftId) return yield* failed();
  return {
    ...saved,
    url: `https://mail.google.com/mail/?authuser=${encodeURIComponent(saved.mailbox)}#drafts`,
  };
});

export const handlers = McpToolAccess.toLayer(toolkit, {
  panther_gmail_draft: McpToolAccess.actsAsCaller(runDraft),
});

// Panther's web surfaces mount the full Mail composer for this resource. Other MCP
// hosts can still open the saved draft in the same Gmail account.
export const resource = {
  uri: PANTHER_GMAIL_DRAFT_RESOURCE,
  name: "Gmail draft",
  mimeType: MCP_APP_MIME_TYPE,
  content: Effect.succeed(`<!doctype html>
    <html lang="en"><meta charset="utf-8"><title>Gmail draft</title>
    <style>body{font:14px system-ui;margin:16px;color:CanvasText;background:Canvas;color-scheme:light dark}
    button{font:inherit}</style>
    <p>Draft saved to Gmail.</p><button disabled>Open Gmail Drafts</button>
    <script>
      const button = document.querySelector("button");
      let url;
      function send(message) { parent.postMessage({ jsonrpc: "2.0", ...message }, "*"); }
      addEventListener("message", ({ source, data }) => {
        if (source !== parent || data?.jsonrpc !== "2.0") return;
        if (data.id === 1 && data.result) {
          send({ method: "ui/notifications/initialized" });
          send({ method: "ui/notifications/size-changed", params: { height: 110 } });
        }
        if (data.method !== "ui/notifications/tool-result") return;
        const content = data.params?.structuredContent ?? data.params?.content?.[0]?.text;
        try {
          const value = typeof content === "string" ? JSON.parse(content) : content;
          const candidate = new URL(value.url);
          if (candidate.origin !== "https://mail.google.com" || candidate.hash !== "#drafts") return;
          url = candidate.href;
          button.disabled = false;
        } catch { }
      });
      button.onclick = () => send({ id: 2, method: "ui/open-link", params: { url } });
      send({ id: 1, method: "ui/initialize", params: { protocolVersion: "2026-01-26",
        appInfo: { name: "Gmail draft", version: "1.0.0" }, appCapabilities: {} } });
    </script></html>`),
};
