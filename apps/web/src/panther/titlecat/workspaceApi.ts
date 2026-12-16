import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { gmailOperation, measureMailAttempt } from "../mail/mailUsage";
import {
  decodeTitlecatResponse,
  requestTitlecat,
  type TitlecatRequestOptions,
  unreadableTitlecatResponse,
} from "./titlecatAdmin";

// The admin server forwards these calls to the signed-in employee's own Google or Slack account
// (titlecat-plugin connections.request), so every view here acts as that employee.
export type WorkspaceService = "gmail" | "calendar" | "slack" | "contacts" | "drive";

export interface WorkspaceRequest {
  readonly service: WorkspaceService;
  /** Google API resource path (e.g. `/gmail/v1/users/me/messages`) or a Slack method name. */
  readonly path: string;
  readonly method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  readonly query?: Readonly<Record<string, string | number | boolean | readonly string[]>>;
  readonly body?: unknown;
  readonly signal?: AbortSignal;
  readonly priority?: "background" | "interactive";
}

/** Calls Google or Slack through the admin server; with `schema`, a malformed response fails here. */
export function workspaceRequest<A>(request: WorkspaceRequest, schema: Schema.Codec<A>): Promise<A>;
export function workspaceRequest<A = unknown>(request: WorkspaceRequest): Promise<A>;
export async function workspaceRequest<A>(
  { signal, priority, ...request }: WorkspaceRequest,
  schema?: Schema.Codec<A>,
): Promise<A> {
  const operation = request.service === "gmail" ? gmailOperation(request) : undefined;
  const response = await requestTitlecat<unknown>("/api/workspace", {
    ...(priority ? { priority } : {}),
    ...(operation
      ? {
          measure: (queueWaitMs) => measureMailAttempt(operation, queueWaitMs),
          ...(request.method && request.method !== "GET"
            ? { priority: "interactive" as const }
            : {}),
        }
      : {}),
    method: "POST",
    body: request,
    // Slack read methods go as GET too, so the forwarded method alone says whether a retry is safe.
    read: (request.method ?? "GET") === "GET",
    ...(request.service === "gmail" &&
    request.method === "POST" &&
    /^\/gmail\/v1\/users\/me\/threads\/[A-Za-z0-9_-]+\/modify$/.test(request.path)
      ? { retryRateLimit: true }
      : {}),
    ...(signal === undefined ? {} : { signal }),
  });
  return schema === undefined
    ? (response as A)
    : decodeTitlecatResponse(schema, response, `${request.service} ${request.path}`);
}

const ConnectionStatus = Schema.Struct({
  connected: Schema.Boolean,
  email: Schema.optionalKey(Schema.NullOr(Schema.String)),
  missingScopes: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Starts the provider's OAuth flow; sent only while disconnected and expires in ~10 minutes. */
  connectUrl: Schema.optionalKey(Schema.String),
  /** The provider couldn't be checked (an outage), which isn't a disconnect. */
  unavailable: Schema.optionalKey(Schema.Boolean),
});
export type ConnectionStatus = typeof ConnectionStatus.Type;

const WorkspaceConnections = Schema.Struct({
  employee: Schema.String,
  google: ConnectionStatus,
  slack: ConnectionStatus,
});
export type WorkspaceConnections = typeof WorkspaceConnections.Type;

export async function fetchConnections(signal?: AbortSignal): Promise<WorkspaceConnections> {
  const response = await requestTitlecat<unknown>(
    "/api/connections",
    signal === undefined ? {} : { signal },
  );
  return decodeTitlecatResponse(WorkspaceConnections, response, "TitleCat connections");
}

export type ConnectionProvider = "google" | "slack";

const ConnectLink = Schema.Struct({ url: Schema.String });

/** A fresh consent link, also while connected, to reconnect or grant new permissions. */
export async function fetchConnectLink(provider: ConnectionProvider): Promise<string> {
  const response = await requestTitlecat<unknown>("/api/connections/connect", {
    method: "POST",
    body: { provider },
  });
  return decodeTitlecatResponse(ConnectLink, response, "TitleCat connect link").url;
}

/** Revokes this employee's own Google or Slack grant on the TitleCat server. */
export async function disconnectProvider(provider: ConnectionProvider): Promise<void> {
  await requestTitlecat<unknown>("/api/connections/disconnect", {
    method: "POST",
    body: { provider },
  });
}

const nullableString = Schema.optionalKey(Schema.NullOr(Schema.String));

const AttentionItem = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
  identifier: nullableString,
  issue_version: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  priority: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  priority_group: nullableString,
  context_summary: nullableString,
  title: Schema.String,
  status: nullableString,
  due_date: nullableString,
  next_action: nullableString,
  why_you: nullableString,
  companies: Schema.optionalKey(
    Schema.Array(Schema.Struct({ id: nullableString, name: Schema.String })),
  ),
  sources: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        url: Schema.String,
        type: Schema.optionalKey(Schema.String),
        label: Schema.optionalKey(Schema.String),
      }),
    ),
  ),
  /** Email drafts naming this employee as sender, waiting for review. */
  drafts: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        /** The CRM draft id; drafts from the legacy Linear backend have none. */
        id: Schema.optionalKey(Schema.String),
        subject: nullableString,
        to: nullableString,
      }),
    ),
  ),
  /** A question Kit needs this employee to answer before the work can move. */
  input_question: nullableString,
  waiting: Schema.optionalKey(Schema.Boolean),
  waiting_for: nullableString,
  review_at: nullableString,
  updated_at: nullableString,
});
export type AttentionItem = typeof AttentionItem.Type;

const AttentionPage = Schema.Struct({
  items: Schema.Array(AttentionItem),
  next_cursor: Schema.optionalKey(Schema.NullOr(Schema.Number)),
  filter_counts: Schema.optionalKey(Schema.Record(Schema.String, Schema.Number)),
  complete: Schema.optionalKey(Schema.Boolean),
});
export type AttentionPage = typeof AttentionPage.Type;
const decodeAttentionPage = Schema.decodeUnknownOption(AttentionPage);

export async function fetchAttention(
  query: { readonly filterBy?: string; readonly cursor?: number; readonly limit?: number } = {},
  signal?: AbortSignal,
  priority?: TitlecatRequestOptions["priority"],
): Promise<AttentionPage> {
  const response = await requestTitlecat<unknown>("/api/attention", {
    query: {
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      filter_by: query.filterBy ?? "all",
      cursor: String(query.cursor ?? 0),
      limit: String(query.limit ?? 25),
    },
    ...(signal === undefined ? {} : { signal }),
    ...(priority === undefined ? {} : { priority }),
  });
  // Home persists this page. Strip extra CRM people, history and draft fields before caching.
  return Option.getOrThrowWith(decodeAttentionPage(response), () =>
    unreadableTitlecatResponse("TitleCat attention"),
  );
}
