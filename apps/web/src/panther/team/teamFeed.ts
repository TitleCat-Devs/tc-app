import type { CrmActivity, CrmCompany, CrmIssue } from "../crm/crmApi";
import { addressText } from "../crm/crmModel";

// A team is a customer: a CRM company synced from an app team (crm_companies.team_id), which the
// directory exposes as `account.teamId`. The feed is raw: every issue and activity, newest first.

export type FeedSource = "issue" | "email" | "meeting" | "other";

export const FEED_SOURCES: ReadonlyArray<{ readonly value: FeedSource; readonly label: string }> = [
  { value: "issue", label: "Issues" },
  { value: "email", label: "Emails" },
  { value: "meeting", label: "Meetings" },
  { value: "other", label: "Notes" },
];

export interface FeedFilters {
  readonly hiddenSources: ReadonlyArray<FeedSource>;
  /** Issue label names, compared case-insensitively; an issue with any of them is hidden. */
  readonly hiddenLabels: ReadonlyArray<string>;
}

/** Ops' default: Sentry errors and title commitment feedback have their own queues. */
export const DEFAULT_FEED_FILTERS: FeedFilters = {
  hiddenSources: [],
  hiddenLabels: ["Sentry", "Title Commitment Feedback"],
};

export interface CrmTeam {
  readonly companyId: string;
  readonly name: string;
}

export function customerTeams(companies: ReadonlyArray<CrmCompany>): CrmTeam[] {
  return companies
    .filter((company) => {
      const account = company.account;
      return (
        typeof account === "object" &&
        account !== null &&
        typeof (account as { readonly teamId?: unknown }).teamId === "number"
      );
    })
    .map((company) => ({ companyId: company.id, name: company.name }))
    .toSorted((a, b) => a.name.localeCompare(b.name));
}

export type FeedTarget =
  | { readonly kind: "issue"; readonly id: string }
  | { readonly kind: "thread" | "support" | "activity"; readonly id: string };

export interface FeedRow {
  readonly key: string;
  readonly at: string;
  readonly source: FeedSource;
  readonly title: string;
  /** What happened, in plain words: "Created", "From Jane Doe", "Meeting". */
  readonly change: string;
  readonly issue: CrmIssue | null;
  readonly labels: ReadonlyArray<string>;
  readonly assignee: string | null;
  readonly target: FeedTarget | null;
}

const CLOSED = new Set(["completed", "canceled", "duplicate"]);
// The CRM stamps a new issue's created and updated times a moment apart.
const SAME_MOMENT_MS = 60_000;

export function issueRow(issue: CrmIssue): FeedRow | null {
  const at = issue.updatedAt ?? issue.createdAt;
  if (!at) return null;
  const created = issue.createdAt ? Date.parse(issue.createdAt) : Number.NaN;
  const change =
    Math.abs(Date.parse(at) - created) < SAME_MOMENT_MS
      ? "Created"
      : issue.state.type && CLOSED.has(issue.state.type)
        ? "Closed"
        : "Updated";
  return {
    key: `issue:${issue.id}`,
    at,
    source: "issue",
    title: issue.title,
    change,
    issue,
    labels: issue.labels.nodes.flatMap((label) => (label.name ? [label.name] : [])),
    assignee: issue.assignee?.name ?? issue.assignee?.email ?? null,
    target: { kind: "issue", id: issue.id },
  };
}

function firstAddress(list: CrmActivity["data"]["to"]) {
  if (!list) return null;
  if (typeof list === "string") return list.split(",")[0]?.trim() || null;
  return addressText(list[0]);
}

function activityChange(activity: CrmActivity) {
  const { data } = activity;
  if (activity.kind === "email") {
    const from = addressText(data.from);
    const to = firstAddress(data.to);
    if (data.direction === "outbound") {
      return [from ? `Sent by ${from}` : "Sent", to ? `to ${to}` : null].filter(Boolean).join(" ");
    }
    return from ? `From ${from}` : "Email";
  }
  if (activity.kind === "meeting") return "Meeting";
  if (activity.kind === "note") return data.author ? `Note by ${data.author}` : "Note";
  return activity.kind.charAt(0).toUpperCase() + activity.kind.slice(1);
}

export function activityRow(activity: CrmActivity): FeedRow {
  const source: FeedSource =
    activity.kind === "email" ? "email" : activity.kind === "meeting" ? "meeting" : "other";
  return {
    key: `activity:${activity.id}`,
    at: activity.occurredAt,
    source,
    title:
      activity.visibility === "metadata"
        ? "Shared metadata only"
        : activity.subject || (source === "email" ? "(no subject)" : "Untitled"),
    change:
      activity.visibility === "metadata"
        ? "Details hidden"
        : [
            activity.visibility === "private" && "Private",
            activity.visibility === "support" && "Support",
            activityChange(activity),
          ]
            .filter(Boolean)
            .join(" · "),
    issue: null,
    labels: [],
    assignee: null,
    target:
      activity.visibility === "metadata"
        ? null
        : activity.kind === "email" && activity.threadId
          ? {
              kind: activity.visibility === "support" ? "support" : "thread",
              id: activity.threadId,
            }
          : { kind: "activity", id: activity.id },
  };
}

/** One source's rows, and whether it has older ones it didn't return. */
export interface FeedSlice {
  readonly rows: ReadonlyArray<FeedRow>;
  readonly complete: boolean;
}

export interface FeedPage<Cursor> extends FeedSlice {
  readonly next: Cursor | null;
}

function oldestRow(rows: ReadonlyArray<FeedRow>) {
  return rows.reduce((oldest, row) => Math.min(oldest, Date.parse(row.at)), Infinity);
}

// Only the stream at the feed boundary needs a new page. Rows older than the boundary
// stay in their own stream until every source covers that period.
export async function extendFeed<Cursor>(
  previous: FeedPage<Cursor> | undefined,
  horizon: string | null,
  load: (
    cursor: Cursor | null,
  ) => Promise<{ readonly rows: ReadonlyArray<FeedRow>; readonly next: Cursor | null }>,
): Promise<FeedPage<Cursor>> {
  if (
    previous &&
    (previous.complete || (horizon && oldestRow(previous.rows) < Date.parse(horizon)))
  ) {
    return previous;
  }
  const { rows, next } = await load(previous?.next ?? null);
  return { rows: previous ? [...previous.rows, ...rows] : rows, complete: next === null, next };
}

/**
 * Merges the slices newest first. A slice with more to load is only complete back to its oldest
 * row, so the feed stops there (`horizon`) rather than showing a gap in that source as quiet.
 */
export function mergeFeed(slices: ReadonlyArray<FeedSlice>) {
  let horizon: number | null = null;
  for (const slice of slices) {
    if (slice.complete || slice.rows.length === 0) continue;
    const oldest = oldestRow(slice.rows);
    if (horizon === null || oldest > horizon) horizon = oldest;
  }
  const rows = new Map<string, FeedRow>();
  for (const slice of slices) {
    for (const row of slice.rows) {
      if (horizon !== null && Date.parse(row.at) < horizon) continue;
      const seen = rows.get(row.key);
      if (!seen || Date.parse(row.at) > Date.parse(seen.at)) rows.set(row.key, row);
    }
  }
  return {
    rows: [...rows.values()].toSorted((a, b) => Date.parse(b.at) - Date.parse(a.at)),
    horizon: horizon === null ? null : new Date(horizon).toISOString(),
  };
}

export function applyFilters(rows: ReadonlyArray<FeedRow>, filters: FeedFilters) {
  const hiddenSources = new Set(filters.hiddenSources);
  const hiddenLabels = new Set(filters.hiddenLabels.map((label) => label.toLowerCase()));
  return rows.filter(
    (row) =>
      !hiddenSources.has(row.source) &&
      !row.labels.some((label) => hiddenLabels.has(label.toLowerCase())),
  );
}

/** Every label on the loaded issues plus the hidden ones, so a hidden label can be shown again. */
export function labelChoices(rows: ReadonlyArray<FeedRow>, filters: FeedFilters) {
  const byKey = new Map<string, string>();
  for (const label of [...filters.hiddenLabels, ...rows.flatMap((row) => row.labels)]) {
    if (!byKey.has(label.toLowerCase())) byKey.set(label.toLowerCase(), label);
  }
  return [...byKey.values()].toSorted((a, b) => a.localeCompare(b));
}

const localDay = (date: Date) => `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;

const weekdayFormat = new Intl.DateTimeFormat("en-US", {
  weekday: "short",
  month: "short",
  day: "numeric",
});
const weekdayYearFormat = new Intl.DateTimeFormat("en-US", {
  weekday: "short",
  month: "short",
  day: "numeric",
  year: "numeric",
});

function dayLabel(date: Date, now: Date) {
  const today = localDay(now);
  if (localDay(date) === today) return "Today";
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (localDay(date) === localDay(yesterday)) return "Yesterday";
  return (date.getFullYear() === now.getFullYear() ? weekdayFormat : weekdayYearFormat).format(
    date,
  );
}

/**
 * Rows grouped by local day, in order; rows must already be newest first. `nowMinute` is the
 * shared clock's UTC minute (`YYYY-MM-DDTHH:mm`).
 */
export function groupByDay(rows: ReadonlyArray<FeedRow>, nowMinute: string) {
  const now = new Date(`${nowMinute}:00Z`);
  const days: Array<{ key: string; label: string; rows: FeedRow[] }> = [];
  for (const row of rows) {
    const date = new Date(row.at);
    const key = localDay(date);
    const last = days.at(-1);
    if (last?.key === key) last.rows.push(row);
    else days.push({ key, label: dayLabel(date, now), rows: [row] });
  }
  return days;
}
