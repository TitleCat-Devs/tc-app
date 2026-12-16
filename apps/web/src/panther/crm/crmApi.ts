// TitleCat's ops CRM, read and written as the signed-in employee. Every CRM path Panther uses is
// in this file, so it can be checked against the admin server's /api/crm allowlist in one place.
// Shapes follow the CRM's IssueWorkflow, CrmDirectory, CrmActivityResource and WorkPresenter.

import * as Schema from "effect/Schema";

import { titlecatSiteUrl } from "../records/recordLinks";
import {
  decodeTitlecatResponse,
  requestTitlecat,
  type TitlecatRequestOptions,
} from "../titlecat/titlecatAdmin";

type CrmMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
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
export async function crmRequest<A>(
  method: CrmMethod,
  path: string,
  schema: Schema.Codec<A>,
  options: {
    readonly query?: CrmQuery;
    readonly body?: unknown;
    readonly signal?: AbortSignal | undefined;
    readonly priority?: TitlecatRequestOptions["priority"];
  },
): Promise<A> {
  const { query, body, signal, priority } = options;
  const response = await requestTitlecat<unknown>("/api/crm", {
    method: "POST",
    body: {
      path,
      method,
      ...(query === undefined ? {} : { query: crmQuery(query) }),
      ...(body === undefined ? {} : { body }),
    },
    read: method === "GET",
    ...(signal === undefined ? {} : { signal }),
    ...(priority === undefined ? {} : { priority }),
  });
  return decodeTitlecatResponse(schema, response, `CRM ${method} ${path}`);
}

const nullable = <A>(schema: Schema.Codec<A>) => Schema.NullOr(schema);
const NullableString = Schema.NullOr(Schema.String);
const optionalNullableString = Schema.optionalKey(NullableString);
const Strings = Schema.Array(Schema.String);

const id = (value: string) => encodeURIComponent(value);

const CrmStateType = Schema.Literals([
  "triage",
  "backlog",
  "unstarted",
  "started",
  "completed",
  "canceled",
  "duplicate",
]);
export type CrmStateType = typeof CrmStateType.Type;

const CrmIssueState = Schema.Struct({
  id: NullableString,
  type: nullable(CrmStateType),
  name: NullableString,
  color: NullableString,
});
export type CrmIssueState = typeof CrmIssueState.Type;

const CrmIssue = Schema.Struct({
  id: Schema.String,
  staffWide: Schema.optionalKey(Schema.Boolean),
  archivedAt: optionalNullableString,
  identifier: Schema.String,
  url: Schema.String,
  title: Schema.String,
  description: optionalNullableString,
  /** 0 none, 1 urgent, 2 high, 3 normal, 4 low. */
  priority: Schema.Number,
  state: CrmIssueState,
  teamId: Schema.String,
  project: nullable(Schema.Struct({ id: Schema.String, name: NullableString })),
  assignee: nullable(
    Schema.Struct({ id: NullableString, name: NullableString, email: optionalNullableString }),
  ),
  labels: Schema.Struct({
    nodes: Schema.Array(
      Schema.Struct({ id: Schema.String, name: NullableString, color: NullableString }),
    ),
  }),
  dueDate: NullableString,
  waitingFor: optionalNullableString,
  checkpointAt: optionalNullableString,
  createdAt: NullableString,
  updatedAt: NullableString,
  /** The revision every write must name; a stale one answers 409. */
  version: Schema.Number,
});
export type CrmIssue = typeof CrmIssue.Type;

const CrmPage = <A>(node: Schema.Codec<A>) =>
  Schema.Struct({
    nodes: Schema.Array(node),
    pageInfo: Schema.Struct({ hasNextPage: Schema.Boolean, endCursor: NullableString }),
  });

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
  readonly excludeLabelNames?: ReadonlyArray<string>;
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

const IssuesPage = CrmPage(CrmIssue);

export function listIssues(
  filters: CrmIssueFilters & { readonly limit?: number; readonly after?: string },
  signal?: AbortSignal,
) {
  return crmRequest("GET", "/issues", IssuesPage, {
    query: { ...filters, summary: true },
    signal,
  });
}

/** A saved issue-list setup from the CRM's Issues page; `filters` is its `field:op:values;…` string. */
const CrmIssueView = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  shared: Schema.Boolean,
  mine: Schema.Boolean,
  owner: Schema.String,
  state: Schema.Struct({
    tab: optionalNullableString,
    team: optionalNullableString,
    search: optionalNullableString,
    filters: optionalNullableString,
    display: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  }),
});
export type CrmIssueView = typeof CrmIssueView.Type;

const IssueViewsResponse = Schema.Struct({ views: Schema.Array(CrmIssueView) });

export function listIssueViews(signal?: AbortSignal) {
  return crmRequest("GET", "/issues/views", IssueViewsResponse, { signal });
}

const CreatedIssueView = Schema.Struct({ id: Schema.String, ...IssueViewsResponse.fields });

export function createIssueView(name: string, state: CrmIssueView["state"]) {
  return crmRequest("POST", "/issues/views", CreatedIssueView, {
    body: { name, shared: false, state },
  });
}

export function updateIssueView(viewId: string, state: CrmIssueView["state"]) {
  return crmRequest("PATCH", `/issues/views/${id(viewId)}`, IssueViewsResponse, {
    body: { state },
  });
}

export function deleteIssueView(viewId: string) {
  return crmRequest("DELETE", `/issues/views/${id(viewId)}`, IssueViewsResponse, {});
}

const CrmTaskDraft = Schema.Struct({
  id: Schema.String,
  companyId: NullableString,
  subject: optionalNullableString,
  to: optionalNullableString,
  status: Schema.optionalKey(Schema.String),
  senderEmail: Schema.optionalKey(Schema.String),
  placeholderCount: Schema.optionalKey(Schema.Number),
});
export type CrmTaskDraft = typeof CrmTaskDraft.Type;

const CrmPerson = Schema.Struct({
  id: Schema.String,
  name: NullableString,
  email: Schema.String,
  emails: Schema.optionalKey(nullable(Strings)),
  title: NullableString,
  companyId: NullableString,
  summary: optionalNullableString,
});
export type CrmPerson = typeof CrmPerson.Type;

const TaskResponse = Schema.Struct({
  issue: CrmIssue,
  threadId: optionalNullableString,
  sourceActivityId: optionalNullableString,
  people: Schema.Array(CrmPerson),
  drafts: Schema.Array(CrmTaskDraft),
});

/** An issue with the people and drafts linked to it (PluginAttentionController::task). */
export function getTask(issueId: string, signal?: AbortSignal) {
  return crmRequest("GET", `/tasks/${id(issueId)}`, TaskResponse, { signal });
}

const IssueResponse = Schema.Struct({ issue: CrmIssue });

export interface CrmIssueSource {
  readonly companyId?: string;
  readonly personIds?: ReadonlyArray<string>;
  readonly threadId?: string;
  readonly sourceActivityId?: string;
}

export function createIssue(
  fields: CrmIssueSource & {
    readonly id: string;
    readonly title: string;
    readonly description?: string;
    readonly assigneeEmail?: string | null;
    readonly priority: number;
  },
) {
  return crmRequest("POST", "/tasks", IssueResponse, { body: fields });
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
  return crmRequest("PUT", `/tasks/${id(issueId)}/checkpoint`, IssueResponse, {
    body: { ...fields, version },
  });
}

const CrmTaskItem = Schema.Struct({
  ...CrmIssue.fields,
  companies: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
  drafts: Schema.Array(CrmTaskDraft),
});
export type CrmTaskItem = typeof CrmTaskItem.Type;

const TasksResponse = Schema.Struct({
  items: Schema.Array(CrmTaskItem),
  viewer: Schema.String,
  people: Schema.optionalKey(
    Schema.Array(Schema.Struct({ name: NullableString, email: Schema.String })),
  ),
  counts: Schema.Record(Schema.String, Schema.Number),
  nextOffset: Schema.optionalKey(Schema.NullOr(Schema.Number)),
});

/**
 * The CRM's task queue: issues ordered by assessed impact and priority (`settled` lists closed
 * ones, most recently updated first). Without `owner` it lists the signed-in employee's own, and
 * `viewer` names them.
 */
export function listTasks(
  filter: {
    readonly owner?: "all";
    readonly order?: "updated";
    readonly company?: string;
    readonly person?: string;
    readonly view?: "open" | "waiting" | "drafts" | "settled";
    readonly search?: string;
    readonly limit?: number;
    readonly offset?: number;
  },
  signal?: AbortSignal,
) {
  return crmRequest("GET", "/tasks", TasksResponse, {
    query: { view: "open", limit: 50, ...filter },
    signal,
  });
}

const IssueLinksResponse = Schema.Struct({ issue: CrmIssue, companyIds: Strings });

/** The issue with the companies it is linked to (PluginAttentionController::issue). */
export function getIssueLinks(issueId: string, signal?: AbortSignal) {
  return crmRequest("GET", `/issues/${id(issueId)}`, IssueLinksResponse, { signal });
}

export interface CrmIssueFields {
  readonly stateId?: string;
  readonly assigneeEmail?: string | null;
  readonly priority?: number;
  readonly dueOn?: string | null;
}

export function updateIssue(issueId: string, version: number, fields: CrmIssueFields) {
  return crmRequest("PATCH", `/issues/${id(issueId)}`, IssueResponse, {
    body: { ...fields, version },
  });
}

/** Moves an issue into a completed or canceled state; plain PATCH can't close one. */
export function transitionIssue(
  issueId: string,
  version: number,
  fields: { readonly stateId: string; readonly outcome: "complete" | "dismiss" },
) {
  return crmRequest("POST", `/issues/${id(issueId)}/transition`, IssueResponse, {
    body: { ...fields, version },
  });
}

const CrmComment = Schema.Struct({
  id: Schema.String,
  body: Schema.String,
  user: nullable(Schema.Struct({ name: NullableString, isMe: Schema.optionalKey(Schema.Boolean) })),
  createdAt: NullableString,
});
export type CrmComment = typeof CrmComment.Type;

const CommentsPage = Schema.Struct({
  ...CrmPage(CrmComment).fields,
  canComment: Schema.optionalKey(Schema.Boolean),
});

export function listIssueComments(issueId: string, signal?: AbortSignal, after?: string) {
  return crmRequest("GET", `/issues/${id(issueId)}/comments`, CommentsPage, {
    query: { limit: 50, after },
    signal,
  });
}

const CommentResponse = Schema.Struct({
  comment: CrmComment,
  previousIssueVersion: Schema.optionalKey(Schema.Number),
  issueVersion: Schema.optionalKey(Schema.Number),
});

/** `commentId` makes a retry idempotent. */
export function addIssueComment(issueId: string, commentId: string, body: string) {
  return crmRequest("POST", `/issues/${id(issueId)}/comments`, CommentResponse, {
    body: { id: commentId, body },
  });
}

const CrmIssueEvent = Schema.Struct({
  id: Schema.String,
  action: Schema.Literals(["created", "updated", "related"]),
  actor: Schema.Struct({ name: NullableString }),
  occurredAt: NullableString,
  changes: Schema.Array(
    Schema.Struct({ field: Schema.String, from: NullableString, to: NullableString }),
  ),
});
export type CrmIssueEvent = typeof CrmIssueEvent.Type;

const IssueDetailResponse = Schema.Struct({ activity: Schema.Array(CrmIssueEvent) });

/** The issue with its comments, activity and relations (IssuesController::detail); Panther reads the activity. */
export function getIssueDetail(issueId: string, signal?: AbortSignal) {
  return crmRequest("GET", `/issues/${id(issueId)}/detail`, IssueDetailResponse, { signal });
}

const CrmTeamOptions = Schema.Struct({
  states: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      type: CrmStateType,
      color: optionalNullableString,
      position: Schema.optionalKey(nullable(Schema.Number)),
    }),
  ),
  assignees: Schema.Array(Schema.Struct({ name: Schema.String, email: Schema.String })),
});
export type CrmTeamOptions = typeof CrmTeamOptions.Type;

export function getTeamOptions(teamId: string, signal?: AbortSignal) {
  return crmRequest("GET", `/teams/${id(teamId)}/options`, CrmTeamOptions, { signal });
}

const CrmProject = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  status: nullable(Schema.Struct({ name: Schema.String, type: Schema.String })),
  lead: nullable(Schema.Struct({ name: Schema.String, email: optionalNullableString })),
  targetDate: NullableString,
  health: NullableString,
  progress: Schema.Struct({ total: Schema.Number, completed: Schema.Number }),
  description: optionalNullableString,
});
export type CrmProject = typeof CrmProject.Type;

const ProjectsResponse = Schema.Struct({ projects: Schema.Array(CrmProject) });

export function listProjects(signal?: AbortSignal) {
  return crmRequest("GET", "/projects", ProjectsResponse, {
    signal,
  });
}

const ProjectResponse = Schema.Struct({ project: CrmProject });

export function getProject(projectId: string, signal?: AbortSignal) {
  return crmRequest("GET", `/projects/${id(projectId)}`, ProjectResponse, { signal });
}

const CrmCompany = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  domains: Schema.optionalKey(nullable(Strings)),
  stage: optionalNullableString,
  status: optionalNullableString,
  category: optionalNullableString,
  ownerId: optionalNullableString,
  summary: optionalNullableString,
  summaryReviewedAt: optionalNullableString,
  lastActivityAt: optionalNullableString,
  /** The product account a customer company is synced from; `teamId` names its app team. */
  account: Schema.optionalKey(Schema.Unknown),
});
export type CrmCompany = typeof CrmCompany.Type;

// Directory snapshots may predate the product account fields. A malformed snapshot shouldn't
// keep the employee from opening the rest of the customer record.
export const isCompanyAccount = Schema.is(
  Schema.Struct({
    teamName: optionalNullableString,
    status: optionalNullableString,
    databaseStatus: optionalNullableString,
    orders30d: Schema.optionalKey(Schema.NullOr(Schema.Number)),
    lastOrderAt: optionalNullableString,
    since: optionalNullableString,
  }),
);

const CrmAddress = Schema.Struct({ name: optionalNullableString, email: optionalNullableString });
const Address = Schema.Union([CrmAddress, Schema.String]);
const AddressList = Schema.optionalKey(
  Schema.NullOr(Schema.Union([Schema.String, Schema.Array(Address)])),
);

const ActivityData = Schema.Struct({
  // Gmail imports provide one sender. CRM's own sent-mail records use an array.
  from: Schema.optionalKey(Schema.NullOr(Schema.Union([Schema.Array(Address), Address]))),
  to: AddressList,
  cc: AddressList,
  direction: optionalNullableString,
  text: optionalNullableString,
  html: optionalNullableString,
  truncated: Schema.optionalKey(Schema.Boolean),
  summary: optionalNullableString,
  author: optionalNullableString,
  description: optionalNullableString,
  notes: optionalNullableString,
  attendees: AddressList,
  // Calendar imports come from several generations of the sync service.
  status: Schema.optionalKey(Schema.Unknown),
  cancelled: Schema.optionalKey(Schema.Unknown),
  canceled: Schema.optionalKey(Schema.Unknown),
  isCanceled: Schema.optionalKey(Schema.Unknown),
  allDay: Schema.optionalKey(Schema.Unknown),
  all_day: Schema.optionalKey(Schema.Unknown),
  transcript: optionalNullableString,
  transcript_state: Schema.optionalKey(Schema.Unknown),
  transcriptComplete: Schema.optionalKey(Schema.Unknown),
  transcript_complete: Schema.optionalKey(Schema.Unknown),
  hasTranscript: Schema.optionalKey(Schema.Boolean),
  attachments: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        id: Schema.String,
        name: Schema.String,
        size: Schema.optionalKey(Schema.NullOr(Schema.Number)),
        url: optionalNullableString,
        contentId: Schema.optionalKey(Schema.String),
        image: Schema.optionalKey(Schema.String),
      }),
    ),
  ),
});

const ActivityResponse = Schema.Struct({
  id: Schema.String,
  /** "email", "meeting" or "note" today; the CRM may add kinds. */
  kind: Schema.String,
  subject: NullableString,
  occurredAt: Schema.String,
  threadId: NullableString,
  source: NullableString,
  sourceUrl: optionalNullableString,
  visibility: Schema.String,
  /** An email's thread root Message-ID, which agent sessions link emails by. */
  rootMessageId: optionalNullableString,
  // PHP serializes an empty metadata map as [].
  data: Schema.Union([ActivityData, Schema.Tuple([])]),
});

export type CrmActivity = Omit<typeof ActivityResponse.Type, "data"> & {
  readonly data: typeof ActivityData.Type;
};

function visibleActivity(activity: typeof ActivityResponse.Type): CrmActivity {
  const data: typeof ActivityData.Type = "length" in activity.data ? {} : activity.data;
  return activity.visibility === "metadata"
    ? {
        ...activity,
        subject: "Shared metadata only",
        data: {},
        rootMessageId: null,
        sourceUrl: null,
      }
    : { ...activity, data };
}

const ActivityDetail = Schema.Struct({ activity: ActivityResponse });

export async function getActivity(activityId: string, signal?: AbortSignal, include?: "html") {
  const { activity } = await crmRequest("GET", `/activities/${id(activityId)}`, ActivityDetail, {
    ...(include && { query: { include } }),
    signal,
  });
  return visibleActivity(activity);
}

export interface CrmTimelineFilters {
  readonly kind?: "email" | "meeting" | "note";
  readonly when?: "upcoming";
  readonly q?: string;
}

const CompaniesResponse = Schema.Struct({
  companies: Schema.Array(CrmCompany),
  viewerId: Schema.optionalKey(Schema.String),
  stages: Schema.optionalKey(
    Schema.Array(Schema.Struct({ key: Schema.String, label: Schema.String })),
  ),
});

/** Every company, or those matching `search` by name, alias, domain or one of their people. */
export function listCompanies(search: string, signal?: AbortSignal) {
  return crmRequest("GET", "/directory", CompaniesResponse, {
    query: { q: search || undefined },
    signal,
  });
}

const CompanyResponse = Schema.Struct({ company: CrmCompany });

export function getCompany(companyId: string, signal?: AbortSignal) {
  return crmRequest("GET", `/companies/${id(companyId)}`, CompanyResponse, { signal });
}

const Pagination = Schema.Struct({ page: Schema.Number, hasMore: Schema.Boolean });

const CompanyTimelineResponse = Schema.Struct({
  company: CrmCompany,
  people: Schema.Array(CrmPerson),
  activities: Schema.Array(ActivityResponse),
  pagination: Schema.optionalKey(Pagination),
});

/** The company with its people and its timeline of email, meetings and notes, 30 per page. */
export async function getCompanyTimeline(
  companyId: string,
  signal?: AbortSignal,
  page = 1,
  filters: CrmTimelineFilters = {},
) {
  const result = await crmRequest(
    "GET",
    `/companies/${id(companyId)}/timeline`,
    CompanyTimelineResponse,
    {
      query: { ...filters, page: page === 1 ? undefined : page },
      signal,
    },
  );
  return { ...result, activities: result.activities.map(visibleActivity) };
}

const ActivitiesPage = Schema.Struct({
  activities: Schema.Array(ActivityResponse),
  pagination: Pagination,
});

/** Every activity the employee can see, newest first, 30 per page. */
export async function listActivities(page: number, signal?: AbortSignal) {
  const result = await crmRequest("GET", "/activities", ActivitiesPage, {
    query: { page },
    signal,
  });
  return { ...result, activities: result.activities.map(visibleActivity) };
}

const PeoplePage = Schema.Struct({ people: Schema.Array(CrmPerson), peoplePagination: Pagination });

export function listPeople(search: string, page: number, signal?: AbortSignal) {
  return crmRequest("GET", "/people", PeoplePage, {
    query: { q: search || undefined, peoplePage: page },
    signal,
  });
}

const PersonResponse = Schema.Struct({
  person: CrmPerson,
  company: nullable(CrmCompany),
  activities: Schema.Array(ActivityResponse),
  pagination: Schema.optionalKey(Pagination),
});

export async function getPerson(
  personId: string,
  signal?: AbortSignal,
  page = 1,
  filters: CrmTimelineFilters = {},
) {
  const result = await crmRequest("GET", `/people/${id(personId)}`, PersonResponse, {
    query: { ...filters, page: page === 1 ? undefined : page },
    signal,
  });
  return { ...result, activities: result.activities.map(visibleActivity) };
}

const ThreadResponse = Schema.Struct({
  subject: NullableString,
  companyIds: Strings,
  personIds: Strings,
  messages: Schema.Array(ActivityResponse),
  pagination: Pagination,
});

export async function getThread(
  threadId: string,
  signal?: AbortSignal,
  page = 1,
  include?: "html",
) {
  const result = await crmRequest("GET", `/threads/${id(threadId)}`, ThreadResponse, {
    query: { page: page === 1 ? undefined : page, include },
    signal,
  });
  return { ...result, messages: result.messages.map(visibleActivity) };
}

const CompanyFeedbackResponse = Schema.Struct({ id: Schema.String, companyName: Schema.String });

export function saveCompanyFeedback(companyId: string, noteId: string, text: string) {
  return crmRequest("POST", `/companies/${id(companyId)}/feedback`, CompanyFeedbackResponse, {
    body: { id: noteId, text },
  });
}

const CrmKitProposal = Schema.Struct({
  id: Schema.String,
  companyId: Schema.String,
  companyName: optionalNullableString,
  kind: Schema.Literals(["human_work", "draft"]),
  draft: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        to: Strings,
        cc: Strings,
        subject: Schema.String,
      }),
    ),
  ),
  assigneeEmail: optionalNullableString,
  evidence: Schema.optionalKey(Strings),
  issueId: optionalNullableString,
  draftId: optionalNullableString,
  title: Schema.String,
  body: Schema.String,
  dueOn: NullableString,
  status: Schema.String,
  createdAt: Schema.String,
});
export type CrmKitProposal = typeof CrmKitProposal.Type;

const KitProposalsResponse = Schema.Struct({ proposals: Schema.Array(CrmKitProposal) });

/** Pending proposals for one company, or across every company when `companyId` is undefined. */
export function listKitProposals(
  companyId: string | undefined,
  signal?: AbortSignal,
  priority?: TitlecatRequestOptions["priority"],
) {
  return crmRequest("GET", "/kit-proposals", KitProposalsResponse, {
    query: { companyId, status: "pending" },
    signal,
    priority,
  });
}

const KitProposalResponse = Schema.Struct({ proposal: CrmKitProposal });

export function decideKitProposal(proposalId: string, decision: "accepted" | "dismissed") {
  return crmRequest("POST", `/kit-proposals/${id(proposalId)}/decision`, KitProposalResponse, {
    body: { decision },
  });
}

const CrmSender = Schema.Struct({ name: NullableString, email: Schema.String });
export type CrmSender = typeof CrmSender.Type;

const Attachments = Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String }));

const CrmSendAttempt = Schema.Struct({
  id: Schema.String,
  approvedBy: Schema.String,
  from: Schema.String,
  draftRevision: Schema.Number,
  state: Schema.String,
  message: Schema.String,
});

const CrmDraft = Schema.Struct({
  id: Schema.String,
  threadId: optionalNullableString,
  issueId: NullableString,
  companyId: NullableString,
  status: Schema.String,
  version: Schema.Number,
  /** 1 means placeholders use `{{needs_input: …}}`. */
  placeholderFormat: Schema.Number,
  sender: CrmSender,
  senderOptions: Schema.Array(CrmSender),
  to: Schema.String,
  cc: Schema.String,
  bcc: Schema.String,
  subject: NullableString,
  bodyText: NullableString,
  /** The whole body when it has markup; null for plain text. */
  bodyHtml: NullableString,
  signatureHtml: optionalNullableString,
  attachments: Attachments,
  canEdit: Schema.Boolean,
  canApproveRecipients: Schema.optionalKey(Schema.Boolean),
  sendAttempt: nullable(CrmSendAttempt),
  updatedAt: NullableString,
});
export type CrmDraft = typeof CrmDraft.Type;

const DraftResponse = Schema.Struct({ draft: CrmDraft });

const DraftDetailResponse = Schema.Struct({
  draft: CrmDraft,
  sendDriver: Schema.optionalKey(Schema.String),
  writesEnabled: Schema.optionalKey(Schema.Boolean),
  workItem: Schema.optionalKey(
    nullable(Schema.Struct({ state: Schema.String, view: Schema.String })),
  ),
  issue: nullable(CrmIssue),
  company: nullable(CrmCompany),
});

export function getDraft(draftId: string, signal?: AbortSignal) {
  return crmRequest("GET", `/drafts/${id(draftId)}`, DraftDetailResponse, { signal });
}

const DraftAttachment = Schema.Struct({ file_id: Schema.String, url: Schema.String });

export async function draftAttachmentUrl(draftId: string, fileId: string, signal: AbortSignal) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(fileId));
  const key = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
  signal.throwIfAborted();
  const result = await crmRequest(
    "GET",
    `/drafts/${id(draftId)}/attachments/${key}`,
    DraftAttachment,
    { signal },
  );
  const url = titlecatSiteUrl(result.url);
  if (
    result.file_id !== fileId ||
    url?.pathname !== `/api/internal/crm/plugin/download/${id(draftId)}/${key}` ||
    !url.searchParams.get("signature")
  ) {
    throw new Error("The download link is invalid.");
  }
  return url.href;
}

export function saveDraft(
  draftId: string,
  version: number,
  fields: { readonly subject: string; readonly bodyText?: string },
) {
  return crmRequest("PUT", `/drafts/${id(draftId)}`, DraftResponse, {
    body: { ...fields, version },
  });
}

export function discardDraft(draftId: string, version: number) {
  return crmRequest("POST", `/drafts/${id(draftId)}/discard`, DraftResponse, {
    body: { version },
  });
}

const DraftSendResult = Schema.Struct({
  state: Schema.Literals(["sent", "pending", "rejected", "not_started"]),
  message: Schema.String,
  newMessages: Schema.optionalKey(Schema.Array(Schema.Struct({ id: Schema.String }))),
});
export type DraftSendResult = typeof DraftSendResult.Type;

interface DraftDelivery {
  readonly draftId: string;
  readonly companyId: string;
  readonly revision: number;
  readonly requestId: string;
  readonly personEmail: string;
  readonly fromEmail: string;
}

function deliveryFields(input: DraftDelivery) {
  return {
    draft_id: input.draftId,
    company_id: input.companyId,
    revision: input.revision,
    request_id: input.requestId,
    // A personal draft can be reviewed and sent by another employee from their own mailbox.
    person_email: input.personEmail,
    from_email: input.fromEmail,
  };
}

export async function sendDraft(input: DraftDelivery, acknowledgeActivityId?: string) {
  const response = await requestTitlecat<unknown>("/api/drafts/send", {
    method: "POST",
    body: {
      ...deliveryFields(input),
      ...(acknowledgeActivityId ? { acknowledgeActivityId, approved: true } : {}),
    },
  });
  return decodeTitlecatResponse(DraftSendResult, response, "TitleCat draft send");
}

export async function reconcileDraftSend(input: DraftDelivery) {
  const response = await requestTitlecat<unknown>("/api/drafts/reconcile", {
    method: "POST",
    body: deliveryFields(input),
  });
  return decodeTitlecatResponse(DraftSendResult, response, "TitleCat delivery check");
}
