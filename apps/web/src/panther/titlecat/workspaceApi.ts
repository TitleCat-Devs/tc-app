import { requestTitlecat } from "./titlecatAdmin";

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
}

export function workspaceRequest<A>({ signal, ...request }: WorkspaceRequest): Promise<A> {
  return requestTitlecat<A>("/api/workspace", {
    method: "POST",
    body: request,
    ...(signal === undefined ? {} : { signal }),
  });
}

export interface ConnectionStatus {
  readonly connected: boolean;
  readonly email?: string | null;
  readonly missingScopes?: readonly string[];
  /** Admin page that starts the provider's OAuth flow for this employee. */
  readonly connectUrl?: string;
}

export interface WorkspaceConnections {
  readonly employee: string;
  readonly google: ConnectionStatus;
  readonly slack: ConnectionStatus;
}

export function fetchConnections(signal?: AbortSignal): Promise<WorkspaceConnections> {
  return requestTitlecat<WorkspaceConnections>(
    "/api/connections",
    signal === undefined ? {} : { signal },
  );
}

export interface AttentionItem {
  readonly id: string;
  readonly kind: string;
  readonly identifier?: string | null;
  readonly title: string;
  readonly status?: string | null;
  readonly due_date?: string | null;
  readonly next_action?: string | null;
  readonly why_you?: string | null;
  readonly companies?: ReadonlyArray<{ readonly name: string }>;
  readonly sources?: ReadonlyArray<{ readonly url: string; readonly label?: string }>;
}

export interface AttentionPage {
  readonly items: ReadonlyArray<AttentionItem>;
  readonly next_cursor?: number | null;
  readonly filter_counts?: Readonly<Record<string, number>>;
}

export function fetchAttention(
  query: { readonly filterBy?: string; readonly cursor?: number; readonly limit?: number } = {},
  signal?: AbortSignal,
): Promise<AttentionPage> {
  return requestTitlecat<AttentionPage>("/api/attention", {
    query: {
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      filter_by: query.filterBy ?? "all",
      cursor: String(query.cursor ?? 0),
      limit: String(query.limit ?? 25),
    },
    ...(signal === undefined ? {} : { signal }),
  });
}
