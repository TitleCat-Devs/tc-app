import { titlecatErrorStatus } from "../titlecat/titlecatAdmin";
import { onTitlecatSessionReset } from "../titlecat/titlecatSession";
import {
  refreshSharedTitlecatQuery,
  reloadSharedTitlecatQueries,
  useSharedTitlecatData,
  useSharedTitlecatQuery,
} from "../useTitlecatQuery";
import {
  getCompany,
  getTeamOptions,
  listIssueViews,
  listProjects,
  listTasks,
  type CrmIssueView,
  type CrmTeamOptions,
} from "./crmApi";
import { sortStates } from "./crmModel";

// The CRM pages and the sidebar nav read these through shared keys, so each loads once.
const STAFF_KEY = "volatile:crm-staff";
const VIEWS_KEY = "volatile:crm-views";
const PROJECTS_KEY = "volatile:crm-projects";

export const MY_ISSUES = "mine";

// The task queue names the authenticated viewer and the staff they may assign work to.
const fetchStaff = (signal: AbortSignal) =>
  listTasks({ limit: 1 }, signal).then(({ viewer, people }) => ({ viewer, people: people ?? [] }));
const fetchViews = (signal: AbortSignal) =>
  listIssueViews(signal).then((response) => response.views);
const fetchProjects = (signal: AbortSignal) =>
  listProjects(signal).then((response) => response.projects);

export const useCrmStaff = () => useSharedTitlecatQuery(STAFF_KEY, fetchStaff);
export const useCachedCrmViews = () =>
  useSharedTitlecatData<ReadonlyArray<CrmIssueView>>(VIEWS_KEY);
export const useCrmViews = () => useSharedTitlecatQuery(VIEWS_KEY, fetchViews);
export const useCrmProjects = () => useSharedTitlecatQuery(PROJECTS_KEY, fetchProjects);

export function reloadCrmLists() {
  reloadSharedTitlecatQueries(STAFF_KEY, VIEWS_KEY, PROJECTS_KEY);
}

export function publishCrmViews(views: ReadonlyArray<CrmIssueView>) {
  refreshSharedTitlecatQuery(VIEWS_KEY, () => Promise.resolve(views));
}

const MAX_LINKED_COMPANIES = 3;

export async function fetchLinkedCompanies(companyIds: ReadonlyArray<string>, signal: AbortSignal) {
  const companies = await Promise.all(
    companyIds.slice(0, MAX_LINKED_COMPANIES).map((companyId) =>
      getCompany(companyId, signal).then(
        ({ company }) => company,
        (error: unknown) => {
          const status = titlecatErrorStatus(error);
          if (status === 403 || status === 404) return null;
          throw error;
        },
      ),
    ),
  );
  return companies.filter((company) => company !== null);
}

// Team options rarely change; one load per team per session is enough for the editors.
const teamOptions = new Map<string, Promise<CrmTeamOptions>>();

onTitlecatSessionReset(() => teamOptions.clear());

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
