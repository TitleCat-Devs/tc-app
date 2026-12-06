import { reloadSharedTitlecatQueries, useSharedTitlecatQuery } from "../useTitlecatQuery";
import {
  getCompany,
  getTeamOptions,
  listIssues,
  listIssueViews,
  listProjects,
  listTasks,
  type CrmIssueView,
  type CrmTeamOptions,
} from "./crmApi";
import { sortStates, viewFilters } from "./crmModel";

// The CRM pages and the sidebar nav read these through shared keys, so each loads once.
const MY_ISSUES_KEY = "crm-my-issues";
const VIEWS_KEY = "crm-views";
const PROJECTS_KEY = "crm-projects";

/** The "My issues" view id; any other id names a saved CRM view. */
export const MY_ISSUES = "mine";

const fetchMyIssues = (signal: AbortSignal) => listTasks({}, signal);
const fetchViews = (signal: AbortSignal) =>
  listIssueViews(signal).then((response) => response.views);
const fetchProjects = (signal: AbortSignal) =>
  listProjects(signal).then((response) => response.projects);

export const useCrmMyIssues = () => useSharedTitlecatQuery(MY_ISSUES_KEY, fetchMyIssues);
export const useCrmViews = () => useSharedTitlecatQuery(VIEWS_KEY, fetchViews);
export const useCrmProjects = () => useSharedTitlecatQuery(PROJECTS_KEY, fetchProjects);

export function reloadCrmLists() {
  reloadSharedTitlecatQueries(MY_ISSUES_KEY, VIEWS_KEY, PROJECTS_KEY);
}

/** A saved view's issues; the "My issues" tab needs the viewer's email, which the task queue names. */
export async function fetchViewIssues(view: CrmIssueView, signal: AbortSignal) {
  const viewer = view.state.tab === "mine" ? (await listTasks({ limit: 1 }, signal)).viewer : null;
  return listIssues({ ...viewFilters(view.state, viewer), limit: 100 }, signal);
}

const MAX_LINKED_COMPANIES = 3;

export function fetchLinkedCompanies(companyIds: ReadonlyArray<string>, signal: AbortSignal) {
  return Promise.all(
    companyIds
      .slice(0, MAX_LINKED_COMPANIES)
      .map((companyId) => getCompany(companyId, signal).then((response) => response.company)),
  );
}

// Team options rarely change; one load per team per session is enough for the editors.
const teamOptions = new Map<string, Promise<CrmTeamOptions>>();

export function loadTeamOptions(teamId: string): Promise<CrmTeamOptions> {
  let options = teamOptions.get(teamId);
  if (options === undefined) {
    options = getTeamOptions(teamId).then((result) => ({
      ...result,
      states: sortStates(result.states),
    }));
    options.catch(() => teamOptions.delete(teamId));
    teamOptions.set(teamId, options);
  }
  return options;
}
