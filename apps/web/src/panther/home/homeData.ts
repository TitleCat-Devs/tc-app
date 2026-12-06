import { isTitlecatNotConnected } from "../titlecat/titlecatAdmin";
import { fetchAttention, workspaceRequest } from "../titlecat/workspaceApi";
import { reloadSharedTitlecatQueries, useSharedTitlecatQuery } from "../useTitlecatQuery";
import { groupAttention, type CalendarEvent } from "./homeLogic";

// Home's page and its sidebar nav read the same data through these shared keys.
const ATTENTION_KEY = "home-attention";
const CALENDAR_KEY = "home-calendar";
const INBOX_KEY = "home-inbox";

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

function fetchTodayEvents(signal: AbortSignal) {
  const now = new Date();
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const endOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return whenConnected(
    workspaceRequest<{ readonly items?: ReadonlyArray<CalendarEvent> }>({
      service: "calendar",
      path: "/calendar/v3/calendars/primary/events",
      query: {
        timeMin: startOfDay.toISOString(),
        timeMax: endOfDay.toISOString(),
        singleEvents: true,
        orderBy: "startTime",
        maxResults: 25,
      },
      signal,
    }).then((response) => response.items ?? []),
  );
}

// The Gmail allowlist has no labels.get, so the count is the search's estimate.
function fetchUnreadInboxCount(signal: AbortSignal) {
  return whenConnected(
    workspaceRequest<{ readonly resultSizeEstimate?: number }>({
      service: "gmail",
      path: "/gmail/v1/users/me/messages",
      query: { q: "in:inbox is:unread", maxResults: 1 },
      signal,
    }).then((response) => response.resultSizeEstimate ?? 0),
  );
}

export const useHomeAttention = () => useSharedTitlecatQuery(ATTENTION_KEY, fetchAttentionGroups);
export const useHomeTodayEvents = () => useSharedTitlecatQuery(CALENDAR_KEY, fetchTodayEvents);
export const useHomeUnreadInbox = () => useSharedTitlecatQuery(INBOX_KEY, fetchUnreadInboxCount);

export function reloadHome() {
  reloadSharedTitlecatQueries(ATTENTION_KEY, CALENDAR_KEY, INBOX_KEY);
}
