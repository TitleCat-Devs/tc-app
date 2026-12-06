// TitleCat's ops CRM, read and written as the signed-in employee. Every CRM path Panther uses is
// in this file, so it can be checked against the admin server's /api/crm allowlist in one place.
// Shapes follow the CRM's IssueWorkflow, CrmDirectory, CrmActivityResource and WorkPresenter.

import { requestTitlecat } from "../titlecat/titlecatAdmin";

type CrmMethod = "GET" | "POST" | "PUT" | "PATCH";
type CrmQueryValue = string | number | boolean | ReadonlyArray<string | number>;
type CrmQuery = Readonly<Record<string, CrmQueryValue | undefined>>;

// Laravel reads `key[]` as a list and accepts 1/0 for booleans.
function crmQuery(query: CrmQuery) {
  const result: Record<string, string | ReadonlyArray<string>> = {};
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) result[`${key}[]`] = value.map(String);
    else if (typeof value === "boolean") result[key] = value ? "1" : "0";
    else result[key] = String(value);
  }
  return result;
}

/** One call to the ops CRM, forwarded by the admin server's `POST /api/crm`. */
function crmRequest<A>(
  method: CrmMethod,
  path: string,
  options: {
    readonly query?: CrmQuery;
    readonly body?: unknown;
    readonly signal?: AbortSignal | undefined;
  },
): Promise<A> {
  const { query, body, signal } = options;
  return requestTitlecat<A>("/api/crm", {
    method: "POST",
    body: {
      path,
      method,
      ...(query === undefined ? {} : { query: crmQuery(query) }),
      ...(body === undefined ? {} : { body }),
    },
    ...(signal === undefined ? {} : { signal }),
  });
}

const id = (value: string) => encodeURIComponent(value);

export type CrmStateType =
  | "triage"
  | "backlog"
  | "unstarted"
  | "started"
  | "completed"
  | "canceled"
  | "duplicate";

export interface CrmIssueState {
  readonly id: string | null;
  readonly type: CrmStateType | null;
  readonly name: string | null;
  readonly color: string | null;
}

export interface CrmIssue {
  readonly id: string;
  readonly identifier: string;
  readonly url: string;
  readonly title: string;
  readonly description?: string | null;
  /** 0 none, 1 urgent, 2 high, 3 normal, 4 low. */
  readonly priority: number;
  readonly state: CrmIssueState;
  readonly teamId: string;
  readonly project: { readonly id: string; readonly name: string | null } | null;
  readonly assignee: {
    readonly id: string | null;
    readonly name: string | null;
    readonly email?: string | null;
  } | null;
  readonly labels: {
    readonly nodes: ReadonlyArray<{
      readonly id: string;
      readonly name: string | null;
      readonly color: string | null;
    }>;
  };
  readonly dueDate: string | null;
  readonly waitingFor?: string | null;
  readonly checkpointAt?: string | null;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
  /** The revision every write must name; a stale one answers 409. */
  readonly version: number;
}

interface CrmPage<A> {
  readonly nodes: ReadonlyArray<A>;
  readonly pageInfo: { readonly hasNextPage: boolean; readonly endCursor: string | null };
}

/** The issue list filters (IssuesController::listFilters) Panther uses. */
export interface CrmIssueFilters {
  readonly teamId?: string;
  readonly search?: string;
  readonly sort?: "created" | "newest" | "updated" | "priority" | "due" | "title";
  readonly stateTypes?: ReadonlyArray<string>;
  readonly excludeStateTypes?: ReadonlyArray<string>;
  readonly stateIds?: ReadonlyArray<string>;
  readonly excludeStateIds?: ReadonlyArray<string>;
  readonly assignees?: ReadonlyArray<string>;
  readonly excludeAssignees?: ReadonlyArray<string>;
  readonly priorities?: ReadonlyArray<number>;
  readonly excludePriorities?: ReadonlyArray<number>;
  readonly labelIds?: ReadonlyArray<string>;
  readonly excludeLabelIds?: ReadonlyArray<string>;
  readonly projectIds?: ReadonlyArray<string>;
  readonly excludeProjectIds?: ReadonlyArray<string>;
  readonly hasDueDate?: boolean;
  readonly dueAfter?: string;
  readonly dueBefore?: string;
  readonly createdAfter?: string;
  readonly updatedSince?: string;
  readonly topLevelOnly?: boolean;
  readonly includeArchived?: boolean;
}

export function listIssues(
  filters: CrmIssueFilters & { readonly limit?: number; readonly after?: string },
  signal?: AbortSignal,
) {
  return crmRequest<CrmPage<CrmIssue>>("GET", "/issues", {
    query: { ...filters, summary: true },
    signal,
  });
}

/** A saved issue-list setup from the CRM's Issues page; `filters` is its `field:op:values;…` string. */
export interface CrmIssueView {
  readonly id: string;
  readonly name: string;
  readonly shared: boolean;
  readonly mine: boolean;
  readonly owner: string;
  readonly state: {
    readonly tab?: string | null;
    readonly team?: string | null;
    readonly search?: string | null;
    readonly filters?: string | null;
    readonly display?: Readonly<Record<string, unknown>>;
  };
}

export function listIssueViews(signal?: AbortSignal) {
  return crmRequest<{ readonly views: ReadonlyArray<CrmIssueView> }>("GET", "/issues/views", {
    signal,
  });
}

export interface CrmTaskDraft {
  readonly id: string;
  readonly companyId: string | null;
  readonly subject?: string | null;
  readonly to?: string | null;
  readonly status?: string;
  readonly senderEmail?: string;
  readonly placeholderCount?: number;
}

export interface CrmPerson {
  readonly id: string;
  readonly name: string | null;
  readonly email: string;
  readonly emails?: ReadonlyArray<string> | null;
  readonly title: string | null;
  readonly companyId: string | null;
  readonly summary?: string | null;
}

/** An issue with the people and drafts linked to it (PluginAttentionController::task). */
export function getTask(issueId: string, signal?: AbortSignal) {
  return crmRequest<{
    readonly issue: CrmIssue;
    readonly people: ReadonlyArray<CrmPerson>;
    readonly drafts: ReadonlyArray<CrmTaskDraft>;
  }>("GET", `/tasks/${id(issueId)}`, { signal });
}

/**
 * Defers an issue until `checkpointAt` while waiting on `waitingFor`; both null resumes it. The CRM
 * requires a future time and a reason.
 */
export function checkpointTask(
  issueId: string,
  version: number,
  fields: { readonly checkpointAt: string | null; readonly waitingFor: string | null },
) {
  return crmRequest<{ readonly issue: CrmIssue }>("PUT", `/tasks/${id(issueId)}/checkpoint`, {
    body: { ...fields, version },
  });
}

export interface CrmTaskItem extends CrmIssue {
  readonly companies: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly drafts: ReadonlyArray<CrmTaskDraft>;
}

/**
 * The CRM's task queue: issues ordered by assessed impact and priority. Without `owner` it lists
 * the signed-in employee's own, and `viewer` names them.
 */
export function listTasks(
  filter: {
    readonly owner?: "all";
    readonly company?: string;
    readonly person?: string;
    readonly limit?: number;
  },
  signal?: AbortSignal,
) {
  return crmRequest<{
    readonly items: ReadonlyArray<CrmTaskItem>;
    readonly viewer: string;
    readonly counts: Readonly<Record<string, number>>;
  }>("GET", "/tasks", {
    query: { view: "open", limit: 50, ...filter },
    signal,
  });
}

/** The issue with the companies it is linked to (PluginAttentionController::issue). */
export function getIssueLinks(issueId: string, signal?: AbortSignal) {
  return crmRequest<{ readonly issue: CrmIssue; readonly companyIds: ReadonlyArray<string> }>(
    "GET",
    `/issues/${id(issueId)}`,
    { signal },
  );
}

export interface CrmIssueFields {
  readonly stateId?: string;
  readonly assigneeEmail?: string | null;
  readonly priority?: number;
  readonly dueOn?: string | null;
}

export function updateIssue(issueId: string, version: number, fields: CrmIssueFields) {
  return crmRequest<{ readonly issue: CrmIssue }>("PATCH", `/issues/${id(issueId)}`, {
    body: { ...fields, version },
  });
}

/** Moves an issue into a completed or canceled state; plain PATCH can't close one. */
export function transitionIssue(
  issueId: string,
  version: number,
  fields: { readonly stateId: string; readonly outcome: "complete" | "dismiss" },
) {
  return crmRequest<{ readonly issue: CrmIssue }>("POST", `/issues/${id(issueId)}/transition`, {
    body: { ...fields, version },
  });
}

export interface CrmComment {
  readonly id: string;
  readonly body: string;
  readonly user: { readonly name: string | null; readonly isMe?: boolean } | null;
  readonly createdAt: string | null;
}

export function listIssueComments(issueId: string, signal?: AbortSignal) {
  return crmRequest<CrmPage<CrmComment> & { readonly canComment?: boolean }>(
    "GET",
    `/issues/${id(issueId)}/comments`,
    { query: { limit: 50 }, signal },
  );
}

/** `commentId` makes a retry idempotent. */
export function addIssueComment(issueId: string, commentId: string, body: string) {
  return crmRequest<{ readonly comment: CrmComment; readonly issueVersion?: number }>(
    "POST",
    `/issues/${id(issueId)}/comments`,
    { body: { id: commentId, body } },
  );
}

export interface CrmIssueEvent {
  readonly id: string;
  readonly action: "created" | "updated" | "related";
  readonly actor: { readonly name: string | null };
  readonly occurredAt: string | null;
  readonly changes: ReadonlyArray<{
    readonly field: string;
    readonly from: string | null;
    readonly to: string | null;
  }>;
}

/** The issue with its comments, activity and relations (IssuesController::detail); Panther reads the activity. */
export function getIssueDetail(issueId: string, signal?: AbortSignal) {
  return crmRequest<{ readonly activity: ReadonlyArray<CrmIssueEvent> }>(
    "GET",
    `/issues/${id(issueId)}/detail`,
    { signal },
  );
}

export interface CrmTeamOptions {
  readonly states: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly type: CrmStateType;
    readonly color?: string | null;
    readonly position?: number | null;
  }>;
  readonly assignees: ReadonlyArray<{ readonly name: string; readonly email: string }>;
}

export function getTeamOptions(teamId: string, signal?: AbortSignal) {
  return crmRequest<CrmTeamOptions>("GET", `/teams/${id(teamId)}/options`, {
    signal,
  });
}

export interface CrmProject {
  readonly id: string;
  readonly name: string;
  readonly status: { readonly name: string; readonly type: string } | null;
  readonly lead: { readonly name: string; readonly email?: string | null } | null;
  readonly targetDate: string | null;
  readonly health: string | null;
  readonly progress: { readonly total: number; readonly completed: number };
  readonly description?: string | null;
}

export function listProjects(signal?: AbortSignal) {
  return crmRequest<{ readonly projects: ReadonlyArray<CrmProject> }>("GET", "/projects", {
    signal,
  });
}

export function getProject(projectId: string, signal?: AbortSignal) {
  return crmRequest<{ readonly project: CrmProject }>("GET", `/projects/${id(projectId)}`, {
    signal,
  });
}

export interface CrmCompany {
  readonly id: string;
  readonly name: string;
  readonly domains?: ReadonlyArray<string> | null;
  readonly stage?: string | null;
  readonly status?: string | null;
  readonly category?: string | null;
  readonly ownerId?: string | null;
  readonly summary?: string | null;
  readonly lastActivityAt?: string | null;
}

export interface CrmAddress {
  readonly name?: string | null;
  readonly email?: string | null;
}

export interface CrmActivity {
  readonly id: string;
  readonly kind: "email" | "meeting" | "note" | (string & {});
  readonly subject: string | null;
  readonly occurredAt: string;
  readonly threadId: string | null;
  readonly source: string | null;
  readonly visibility: string;
  readonly data: {
    readonly from?: CrmAddress | string | null;
    readonly to?: ReadonlyArray<CrmAddress | string> | string | null;
    readonly cc?: ReadonlyArray<CrmAddress | string> | string | null;
    readonly direction?: string | null;
    readonly text?: string | null;
    readonly summary?: string | null;
    readonly author?: string | null;
    readonly attachments?: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  };
}

/** Every company, or those matching `search` by name, alias, domain or one of their people. */
export function listCompanies(search: string, signal?: AbortSignal) {
  return crmRequest<{ readonly companies: ReadonlyArray<CrmCompany> }>("GET", "/directory", {
    query: { q: search || undefined },
    signal,
  });
}

export function getCompany(companyId: string, signal?: AbortSignal) {
  return crmRequest<{ readonly company: CrmCompany }>("GET", `/companies/${id(companyId)}`, {
    signal,
  });
}

/** The company with its people and its timeline of email, meetings and notes. */
export function getCompanyTimeline(companyId: string, signal?: AbortSignal) {
  return crmRequest<{
    readonly company: CrmCompany;
    readonly people: ReadonlyArray<CrmPerson>;
    readonly activities: ReadonlyArray<CrmActivity>;
  }>("GET", `/companies/${id(companyId)}/timeline`, { signal });
}

export function listPeople(search: string, page: number, signal?: AbortSignal) {
  return crmRequest<{
    readonly people: ReadonlyArray<CrmPerson>;
    readonly peoplePagination: { readonly page: number; readonly hasMore: boolean };
  }>("GET", "/people", {
    query: { q: search || undefined, peoplePage: page },
    signal,
  });
}

export function getPerson(personId: string, signal?: AbortSignal) {
  return crmRequest<{
    readonly person: CrmPerson;
    readonly company: CrmCompany | null;
    readonly activities: ReadonlyArray<CrmActivity>;
  }>("GET", `/people/${id(personId)}`, { signal });
}

export function getThread(threadId: string, signal?: AbortSignal) {
  return crmRequest<{
    readonly subject: string | null;
    readonly companyIds: ReadonlyArray<string>;
    readonly personIds: ReadonlyArray<string>;
    readonly messages: ReadonlyArray<CrmActivity>;
    readonly pagination: { readonly page: number; readonly hasMore: boolean };
  }>("GET", `/threads/${id(threadId)}`, { signal });
}

export interface CrmKitProposal {
  readonly id: string;
  readonly companyId: string;
  readonly kind: "human_work" | "draft";
  readonly title: string;
  readonly body: string;
  readonly dueOn: string | null;
  readonly status: string;
  readonly createdAt: string;
}

/** Pending proposals for one company, or across every company when `companyId` is undefined. */
export function listKitProposals(companyId: string | undefined, signal?: AbortSignal) {
  return crmRequest<{ readonly proposals: ReadonlyArray<CrmKitProposal> }>(
    "GET",
    "/kit-proposals",
    { query: { companyId, status: "pending" }, signal },
  );
}

export function decideKitProposal(proposalId: string, decision: "accepted" | "dismissed") {
  return crmRequest<{ readonly proposal: CrmKitProposal }>(
    "POST",
    `/kit-proposals/${id(proposalId)}/decision`,
    { body: { decision } },
  );
}

export interface CrmSender {
  readonly name: string | null;
  readonly email: string;
}

export interface CrmDraft {
  readonly id: string;
  readonly issueId: string | null;
  readonly companyId: string | null;
  readonly status: string;
  readonly version: number;
  /** 1 means placeholders use `{{needs_input: …}}`. */
  readonly placeholderFormat: number;
  readonly sender: CrmSender;
  readonly senderOptions: ReadonlyArray<CrmSender>;
  readonly to: string;
  readonly cc: string;
  readonly bcc: string;
  readonly subject: string | null;
  readonly bodyText: string | null;
  /** The whole body when it has markup; null for plain text. */
  readonly bodyHtml: string | null;
  readonly attachments: ReadonlyArray<{ readonly id: string; readonly name: string }>;
  readonly canEdit: boolean;
  readonly canApproveRecipients?: boolean;
  readonly sendAttempt: { readonly state: string; readonly message: string } | null;
  readonly updatedAt: string | null;
}

export function getDraft(draftId: string, signal?: AbortSignal) {
  return crmRequest<{
    readonly draft: CrmDraft;
    readonly issue: CrmIssue | null;
    readonly company: CrmCompany | null;
  }>("GET", `/drafts/${id(draftId)}`, { signal });
}

export function saveDraft(
  draftId: string,
  version: number,
  fields: { readonly subject: string; readonly body: string; readonly placeholderFormat?: 1 },
) {
  return crmRequest<{ readonly draft: CrmDraft }>("PUT", `/drafts/${id(draftId)}`, {
    body: { ...fields, version },
  });
}

export function discardDraft(draftId: string, version: number) {
  return crmRequest<{ readonly draft: CrmDraft }>("POST", `/drafts/${id(draftId)}/discard`, {
    body: { version },
  });
}

export interface DraftSendResult {
  readonly state: "sent" | "pending" | "rejected" | "not_started";
  readonly message: string;
}

/**
 * Sends a reviewed draft as `fromEmail`. The admin server re-reads the draft, refuses a stale
 * revision or an unfilled placeholder, and `requestId` makes a retry reuse the same attempt.
 */
export function sendDraft(input: {
  readonly draftId: string;
  readonly companyId: string;
  readonly revision: number;
  readonly requestId: string;
  readonly fromEmail: string;
}) {
  return requestTitlecat<DraftSendResult>("/api/drafts/send", {
    method: "POST",
    body: {
      draft_id: input.draftId,
      company_id: input.companyId,
      revision: input.revision,
      request_id: input.requestId,
      from_email: input.fromEmail,
    },
  });
}
