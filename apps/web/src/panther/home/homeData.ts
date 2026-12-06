import { getCompany, listKitProposals, type CrmKitProposal } from "../crm/crmApi";
import { countUnreadThreads } from "../mail/gmailApi";
import { useMailFolders } from "../mail/mailStore";
import { isTitlecatNotConnected } from "../titlecat/titlecatAdmin";
import { fetchAttention, workspaceRequest } from "../titlecat/workspaceApi";
import { reloadSharedTitlecatQueries, useSharedTitlecatQuery } from "../useTitlecatQuery";
import { groupAttention, type CalendarEvent } from "./homeLogic";

// Home's page and its sidebar nav read the same data through these shared keys.
const ATTENTION_KEY = "home-attention";
const CALENDAR_KEY = "home-calendar";
const INBOX_KEY = "home-inbox";
const KIT_KEY = "home-kit-proposals";

export type GoogleResult<A> =
  | { readonly connected: true; readonly data: A }
  | { readonly connected: false };

function whenConnected<A>(request: Promise<A>): Promise<GoogleResult<A>> {
  return request.then(
    (data) => ({ connected: true, data }),
    (error: unknown) => {
      if (isTitlecatNotConnected(error)) return { connected: false };
      throw error;
    },
  );
}

function fetchAttentionGroups(signal: AbortSignal) {
  return Promise.all([
    fetchAttention({ limit: 50 }, signal),
    fetchAttention({ filterBy: "waiting", limit: 20 }, signal),
  ]).then(([open, waiting]) => groupAttention(open.items, waiting.items));
}

// Today and tomorrow, so Next up can show tomorrow's first meeting once today's are over.
function fetchCalendarEvents(signal: AbortSignal) {
  const now = new Date();
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const endOfTomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 2);
  return whenConnected(
    workspaceRequest<{ readonly items?: ReadonlyArray<CalendarEvent> }>({
      service: "calendar",
      path: "/calendar/v3/calendars/primary/events",
      query: {
        timeMin: startOfDay.toISOString(),
        timeMax: endOfTomorrow.toISOString(),
        singleEvents: true,
        orderBy: "startTime",
        maxResults: 50,
      },
      signal,
    }).then((response) => response.items ?? []),
  );
}

const INBOX = "INBOX";

function fetchUnreadInboxCount(signal: AbortSignal) {
  return whenConnected(countUnreadThreads(INBOX, signal));
}

export interface KitSuggestions {
  readonly proposals: ReadonlyArray<CrmKitProposal>;
  readonly companyNames: ReadonlyMap<string, string>;
}

async function fetchKitSuggestions(signal: AbortSignal): Promise<KitSuggestions> {
  const { proposals } = await listKitProposals(undefined, signal);
  const companyIds = [...new Set(proposals.map((proposal) => proposal.companyId))];
  // A company that fails to load only loses its name; the proposal still shows.
  const companies = await Promise.all(
    companyIds.map((companyId) =>
      getCompany(companyId, signal).then(
        (response) => response.company,
        () => null,
      ),
    ),
  );
  return {
    proposals,
    companyNames: new Map(
      companies
        .filter((company) => company !== null)
        .map((company) => [company.id, company.name] as const),
    ),
  };
}

export const useHomeAttention = () => useSharedTitlecatQuery(ATTENTION_KEY, fetchAttentionGroups);
export const useHomeCalendarEvents = () =>
  useSharedTitlecatQuery(CALENDAR_KEY, fetchCalendarEvents);
export const useHomeKitSuggestions = () => useSharedTitlecatQuery(KIT_KEY, fetchKitSuggestions);

/**
 * The inbox's unread-thread count, counted the same way as the Mail section. Once Mail has
 * loaded its folders, their live count wins, so reading mail there updates Home too.
 */
export function useHomeUnreadInbox() {
  const folders = useMailFolders();
  const query = useSharedTitlecatQuery(INBOX_KEY, fetchUnreadInboxCount);
  const live = folders?.unread.get(INBOX);
  if (live === undefined || query.status !== "ready" || !query.data.connected) return query;
  return { ...query, data: { connected: true as const, data: live } };
}

export function reloadHome() {
  reloadSharedTitlecatQueries(ATTENTION_KEY, CALENDAR_KEY, INBOX_KEY, KIT_KEY);
}
