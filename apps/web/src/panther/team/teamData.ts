import { useSyncExternalStore } from "react";

import {
  getCompanyTimeline,
  listActivities,
  listCompanies,
  listIssues,
  listTasks,
} from "../crm/crmApi";
import { readCache, subscribeCache, writeCache } from "../persistedCache";
import { useSharedTitlecatQuery } from "../useTitlecatQuery";
import {
  activityRow,
  customerTeams,
  DEFAULT_FEED_FILTERS,
  type FeedFilters,
  type FeedRow,
  type FeedPage,
  extendFeed,
  issueRow,
  mergeFeed,
} from "./teamFeed";

/** The route segment for every team at once. */
export const ALL_TEAMS = "all";

const TEAMS_KEY = "volatile:crm-teams";
const fetchTeams = (signal: AbortSignal) =>
  listCompanies("", signal).then((response) => customerTeams(response.companies));

/** Customer teams, shared by the sidebar's Teams group and the team pages. */
export const useCrmTeams = () => useSharedTitlecatQuery(TEAMS_KEY, fetchTeams);

const ISSUES_PER_PAGE = 100;

const issueRows = (issues: ReadonlyArray<Parameters<typeof issueRow>[0]>) =>
  issues.flatMap((issue) => issueRow(issue) ?? []);

export interface TeamFeed {
  readonly rows: ReadonlyArray<FeedRow>;
  readonly horizon: string | null;
  readonly activities: FeedPage<number>;
  readonly issues: FeedPage<number | string>;
  readonly settled?: FeedPage<number>;
  readonly companyName?: string | undefined;
}

export function feedKey(team: string, filters: FeedFilters) {
  // Only the all-teams feed filters labels on the server, so only it refetches when they change.
  const labels = team === ALL_TEAMS ? JSON.stringify(filters.hiddenLabels.toSorted()) : "";
  return `volatile:team-feed:${team}:${labels}`;
}

export async function loadTeamFeed(
  team: string,
  filters: FeedFilters,
  signal: AbortSignal,
  previous?: TeamFeed,
): Promise<TeamFeed> {
  const horizon = previous?.horizon ?? null;
  const all = team === ALL_TEAMS;
  let companyName = previous?.companyName;
  const activities = extendFeed(previous?.activities, horizon, async (cursor) => {
    const page = cursor ?? 1;
    const timeline = all
      ? await listActivities(page, signal)
      : await getCompanyTimeline(team, signal, page);
    if ("company" in timeline) companyName = timeline.company.name;
    return {
      rows: timeline.activities.map(activityRow),
      next: timeline.pagination?.hasMore && page < 1000 ? page + 1 : null,
    };
  });

  const companyIssues = async (view: "open" | "settled", offset: number) => {
    const page = await listTasks(
      { owner: "all", company: team, view, order: "updated", limit: ISSUES_PER_PAGE, offset },
      signal,
    );
    return { rows: issueRows(page.items), next: page.nextOffset ?? null };
  };

  const issues = extendFeed(previous?.issues, horizon, async (cursor) => {
    if (!all) return companyIssues("open", typeof cursor === "number" ? cursor : 0);
    const page = await listIssues(
      {
        sort: "updated",
        limit: ISSUES_PER_PAGE,
        ...(filters.hiddenLabels.length ? { excludeLabelNames: filters.hiddenLabels } : {}),
        ...(typeof cursor === "string" ? { after: cursor } : {}),
      },
      signal,
    );
    return {
      rows: issueRows(page.nodes),
      next: page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null,
    };
  });

  const settled = all
    ? null
    : extendFeed(previous?.settled, horizon, (offset) => companyIssues("settled", offset ?? 0));
  const [activityPage, issuePage, closedPage] = await Promise.all([activities, issues, settled]);
  return {
    ...mergeFeed(closedPage ? [activityPage, issuePage, closedPage] : [activityPage, issuePage]),
    activities: activityPage,
    issues: issuePage,
    ...(closedPage ? { settled: closedPage } : {}),
    companyName,
  };
}

// Hidden labels can name customers. Keep them in the signed-in employee's cache.
const FILTERS_KEY = "crm:team-feed-filters";

export function setFeedFilters(filters: FeedFilters) {
  writeCache(FILTERS_KEY, filters);
}

export const useFeedFilters = () =>
  useSyncExternalStore(
    subscribeCache,
    () => readCache<FeedFilters>(FILTERS_KEY) ?? DEFAULT_FEED_FILTERS,
  );
