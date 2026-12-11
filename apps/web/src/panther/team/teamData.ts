import { useSyncExternalStore } from "react";

import {
  getCompanyTimeline,
  listActivities,
  listCompanies,
  listIssues,
  listTasks,
} from "../crm/crmApi";
import { useSharedTitlecatQuery } from "../useTitlecatQuery";
import {
  activityRow,
  customerTeams,
  DEFAULT_FEED_FILTERS,
  type FeedFilters,
  type FeedRow,
  type FeedSlice,
  type FeedSource,
  FEED_SOURCES,
  issueRow,
  mergeFeed,
} from "./teamFeed";

/** The route segment for every team at once. */
export const ALL_TEAMS = "all";

const TEAMS_KEY = "crm-teams";
const fetchTeams = (signal: AbortSignal) =>
  listCompanies("", signal).then((response) => customerTeams(response.companies));

/** Customer teams, shared by the sidebar's Teams group and the team pages. */
export const useCrmTeams = () => useSharedTitlecatQuery(TEAMS_KEY, fetchTeams);

// "Show older" widens every source by one step and refetches them together.
const ACTIVITY_PAGES_PER_STEP = 2;
const ISSUES_PER_STEP = 100;
const SETTLED_PER_STEP = 50;

const issueRows = (issues: ReadonlyArray<Parameters<typeof issueRow>[0]>) =>
  issues.flatMap((issue) => issueRow(issue) ?? []);

async function pages(
  count: number,
  load: (
    page: number,
  ) => Promise<{ readonly rows: ReadonlyArray<FeedRow>; readonly more: boolean }>,
): Promise<FeedSlice> {
  const rows: FeedRow[] = [];
  for (let page = 1; page <= count; page += 1) {
    const result = await load(page);
    rows.push(...result.rows);
    if (!result.more) return { rows, complete: true };
  }
  return { rows, complete: false };
}

/** The open tasks queue is ordered by priority, so it is read whole (up to the cap). */
async function openIssues(companyId: string, signal: AbortSignal): Promise<FeedSlice> {
  const result = await listTasks(
    { owner: "all", company: companyId, view: "open", limit: 100 },
    signal,
  );
  return { rows: issueRows(result.items), complete: result.nextOffset == null };
}

function closedIssues(companyId: string, steps: number, signal: AbortSignal) {
  return pages(steps, async (page) => {
    const result = await listTasks(
      {
        owner: "all",
        company: companyId,
        view: "settled",
        limit: SETTLED_PER_STEP,
        offset: (page - 1) * SETTLED_PER_STEP,
      },
      signal,
    );
    return { rows: issueRows(result.items), more: result.nextOffset != null };
  });
}

function companyActivities(companyId: string, steps: number, signal: AbortSignal) {
  return pages(steps * ACTIVITY_PAGES_PER_STEP, async (page) => {
    const result = await getCompanyTimeline(companyId, signal, page);
    return {
      rows: result.activities.map(activityRow),
      more: result.pagination?.hasMore ?? false,
    };
  });
}

function allActivities(steps: number, signal: AbortSignal) {
  return pages(steps * ACTIVITY_PAGES_PER_STEP, async (page) => {
    const result = await listActivities(page, signal);
    return { rows: result.activities.map(activityRow), more: result.pagination.hasMore };
  });
}

/** Recently updated issues across every team; hidden labels are left out server side. */
async function allIssues(
  steps: number,
  hiddenLabels: ReadonlyArray<string>,
  signal: AbortSignal,
): Promise<FeedSlice> {
  const rows: FeedRow[] = [];
  let after: string | undefined;
  for (let step = 0; step < steps; step += 1) {
    const page = await listIssues(
      {
        sort: "updated",
        limit: ISSUES_PER_STEP,
        ...(hiddenLabels.length > 0 ? { excludeLabelNames: hiddenLabels } : {}),
        ...(after === undefined ? {} : { after }),
      },
      signal,
    );
    rows.push(...issueRows(page.nodes));
    if (!page.pageInfo.hasNextPage || !page.pageInfo.endCursor) return { rows, complete: true };
    after = page.pageInfo.endCursor;
  }
  return { rows, complete: false };
}

export interface TeamFeed {
  readonly rows: ReadonlyArray<FeedRow>;
  readonly horizon: string | null;
  readonly steps: number;
}

export function feedKey(team: string, filters: FeedFilters) {
  // Only the all-teams feed filters labels on the server, so only it refetches when they change.
  const labels = team === ALL_TEAMS ? filters.hiddenLabels.toSorted().join("|") : "";
  return `team-feed:${team}:${labels}`;
}

const requestedSteps = new Map<string, number>();

export async function loadTeamFeed(
  team: string,
  filters: FeedFilters,
  signal: AbortSignal,
): Promise<TeamFeed> {
  const steps = requestedSteps.get(feedKey(team, filters)) ?? 1;
  const slices =
    team === ALL_TEAMS
      ? await Promise.all([
          allIssues(steps, filters.hiddenLabels, signal),
          allActivities(steps, signal),
        ])
      : await Promise.all([
          openIssues(team, signal),
          closedIssues(team, steps, signal),
          companyActivities(team, steps, signal),
        ]);
  return { ...mergeFeed(slices), steps };
}

/** Makes the next load of `key` reach one step further back. */
export function requestOlder(key: string, loadedSteps: number) {
  requestedSteps.set(key, loadedSteps + 1);
}

// Each viewer's filters stay on this device.
const FILTERS_KEY = "panther:team-feed-filters";
const isFeedSource = (value: string): value is FeedSource =>
  FEED_SOURCES.some((source) => source.value === value);

function readFilters(): FeedFilters {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(FILTERS_KEY) ?? "null");
    if (typeof parsed !== "object" || parsed === null) return DEFAULT_FEED_FILTERS;
    const { hiddenSources, hiddenLabels } = parsed as Record<string, unknown>;
    const strings = (value: unknown) =>
      Array.isArray(value)
        ? value.filter((entry): entry is string => typeof entry === "string")
        : null;
    return {
      hiddenSources: (strings(hiddenSources) ?? []).filter(isFeedSource),
      hiddenLabels: strings(hiddenLabels) ?? DEFAULT_FEED_FILTERS.hiddenLabels,
    };
  } catch {
    return DEFAULT_FEED_FILTERS;
  }
}

let filters = readFilters();
const listeners = new Set<() => void>();

export function setFeedFilters(next: FeedFilters) {
  filters = next;
  try {
    localStorage.setItem(FILTERS_KEY, JSON.stringify(next));
  } catch {
    // Storage can be unavailable (private windows); the filters still apply for this session.
  }
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const useFeedFilters = () => useSyncExternalStore(subscribe, () => filters);
