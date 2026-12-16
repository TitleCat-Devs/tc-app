import * as Schema from "effect/Schema";

import {
  decodeTitlecatResponse,
  requestTitlecat,
  titlecatErrorStatus,
  type TitlecatRequestOptions,
} from "../titlecat/titlecatAdmin";
import { reloadSharedTitlecatQueries } from "../useTitlecatQuery";

const nullable = Schema.NullOr(Schema.String);
const supportFields = {
  id: Schema.String,
  subject: Schema.String,
  status: Schema.Literals(["needs_review", "needs_reply", "waiting", "resolved"]),
  ownerId: nullable,
  mine: Schema.Boolean,
  companyId: nullable,
  threadId: Schema.String,
  hasSupportThread: Schema.optionalKey(Schema.Boolean),
  version: Schema.Number,
  observedVersion: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  observedAt: Schema.optionalKey(nullable),
  holdReason: Schema.optionalKey(
    Schema.NullOr(Schema.Literals(["no_progress", "invalid_checkpoint"])),
  ),
  attempts: Schema.optionalKey(Schema.Int),
  issueIds: Schema.optionalKey(Schema.Array(Schema.String)),
  lastMessageAt: nullable,
  lastInboundAt: nullable,
  lastOutboundAt: nullable,
  awaitingTriageSince: nullable,
  nextActionDue: nullable,
  deliveryIssueAt: nullable,
  resolvedAt: nullable,
  updatedAt: Schema.String,
  lastKitAction: Schema.NullOr(Schema.Struct({ action: Schema.String, occurredAt: Schema.String })),
};
const SupportRow = Schema.Struct(supportFields);
export type SupportRow = typeof SupportRow.Type;
const WorkPage = Schema.Struct({
  supportEnabled: Schema.Boolean,
  cases: Schema.Array(SupportRow),
  inProgressIds: Schema.optionalKey(Schema.Array(Schema.String)),
  page: Schema.Number,
  hasMore: Schema.Boolean,
});
export type WorkPage = typeof WorkPage.Type;
export type WorkView = "attention" | "waiting" | "activity";

const AutomationCase = Schema.Struct({
  ...supportFields,
  state: Schema.Literals([
    "pending",
    "running",
    "queued",
    "backoff",
    "held",
    "waiting",
    "assessed",
  ]),
  lastCheckAt: nullable,
  nextCheckAt: nullable,
  attempts: Schema.Number,
});
export type AutomationCase = typeof AutomationCase.Type;
const Automation = Schema.Struct({
  enabled: Schema.Boolean,
  state: Schema.Literals(["disabled", "running", "queued", "idle", "backoff", "unavailable"]),
  lastCheckAt: nullable,
  nextCheckAt: nullable,
  pendingCount: Schema.Number,
  readyCount: Schema.Number,
  retryingCount: Schema.Number,
  heldCount: Schema.optionalKey(Schema.Int),
  cases: Schema.Array(AutomationCase),
});
export type Automation = typeof Automation.Type;
const AutomationResponse = Schema.Struct({
  supportEnabled: Schema.Boolean,
  hasMore: Schema.optionalKey(Schema.Boolean),
  automation: Schema.NullOr(Automation),
});
export type AutomationResponse = typeof AutomationResponse.Type;

// A Panther client can update before the admin API. Only a missing route is optional.
async function readWork<A>(
  path: string,
  schema: Schema.Codec<A>,
  signal: AbortSignal | undefined,
  query?: Readonly<Record<string, string>>,
  priority?: TitlecatRequestOptions["priority"],
) {
  try {
    const response = await requestTitlecat<unknown>(path, {
      ...(query ? { query } : {}),
      ...(signal ? { signal } : {}),
      ...(priority ? { priority } : {}),
    });
    return decodeTitlecatResponse(schema, response, "TitleCat work");
  } catch (error) {
    const status = titlecatErrorStatus(error);
    if (status === 404 || status === 405) return null;
    throw error;
  }
}

export function fetchWork(
  filters: {
    readonly view: WorkView;
    readonly page?: number;
    readonly perPage?: number;
    readonly companyId?: string;
  },
  signal?: AbortSignal,
  priority?: TitlecatRequestOptions["priority"],
): Promise<WorkPage | null> {
  const { view, page = 1, perPage = 25, companyId } = filters;
  return readWork(
    "/api/work",
    WorkPage,
    signal,
    {
      view,
      page: String(page),
      perPage: String(perPage),
      ...(companyId ? { companyId } : {}),
    },
    priority,
  );
}

export function fetchAutomation(signal: AbortSignal) {
  return readWork("/api/work/automation", AutomationResponse, signal);
}

export type SupportAction = "claim" | "release" | "resolve" | "reopen" | "waiting" | "needs_reply";
const UpdatedSupport = Schema.Struct({ case: SupportRow });

export const workQueryKey = (view: WorkView | "automation", page = 1) =>
  `volatile:home:work:${view}:${page}`;

export const HANDOVERS_KEY = "volatile:home:handovers";
export const QUESTIONS_KEY = "volatile:home:questions";

export function reloadWork() {
  reloadSharedTitlecatQueries(
    workQueryKey("attention"),
    workQueryKey("waiting"),
    workQueryKey("activity"),
    workQueryKey("automation"),
  );
}

export async function updateSupport(
  item: Pick<SupportRow, "id" | "version">,
  action: SupportAction,
) {
  const response = await requestTitlecat<unknown>(
    `/api/work/support/${encodeURIComponent(item.id)}`,
    {
      method: "POST",
      body: { version: item.version, action },
    },
  );
  const updated = decodeTitlecatResponse(UpdatedSupport, response, "TitleCat support").case;
  reloadWork();
  return updated;
}
