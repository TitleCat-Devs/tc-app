import { useEffect, useSyncExternalStore } from "react";
import { create } from "zustand";

import { getDocumentActivity, subscribeDocumentActivity } from "../../lib/documentActivity";
import { listKitProposals } from "../crm/crmApi";
import { readCache, subscribeCache, useCacheLoaded, writeCache } from "../persistedCache";
import { isTitlecatNotConnected, type TitlecatRequestOptions } from "../titlecat/titlecatAdmin";
import { onTitlecatSessionReset, titlecatSessionEpoch } from "../titlecat/titlecatSession";
import { fetchAttention, workspaceRequest, type AttentionPage } from "../titlecat/workspaceApi";
import {
  prefetchSharedTitlecatQuery,
  refreshSharedTitlecatQuery,
  reloadSharedTitlecatGroup,
  reloadSharedTitlecatQueries,
  useSharedTitlecatData,
  useSharedTitlecatQuery,
} from "../useTitlecatQuery";
import {
  attentionForView,
  groupAttention,
  nextAttentionDeadline,
  type AttentionGroup,
  type CalendarEvent,
} from "./homeLogic";
import { supportDecisions } from "./inbox";
import {
  refreshInboxInBackground,
  useHomeHandovers,
  useHomeQuestions,
  useHomeWork,
  useKitClock,
  useWorkClock,
} from "./workData";

// Home and background sync share these query keys.
const ATTENTION_KEY = "home-queue";
const ACTIVITY_KEY = "volatile:home:recent-crm";
export const CALENDAR_KEY = "volatile:home:calendar";
const KIT_KEY = "volatile:home:proposals";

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

const ATTENTION_PAGE_SIZE = 100;

function queuePage(open?: AttentionPage, waiting?: AttentionPage) {
  return {
    groups: groupAttention(open?.items ?? [], waiting?.items ?? []),
    openCursor: open?.next_cursor ?? null,
    waitingCursor: waiting?.next_cursor ?? null,
    incomplete: open?.complete === false || waiting?.complete === false,
  };
}

async function fetchAttentionGroups(
  signal: AbortSignal,
  priority?: TitlecatRequestOptions["priority"],
) {
  const [open, waiting] = await Promise.allSettled([
    fetchAttention({ limit: ATTENTION_PAGE_SIZE }, signal, priority),
    fetchAttention({ filterBy: "waiting", limit: ATTENTION_PAGE_SIZE }, signal, priority),
  ]);
  if (open.status === "rejected" && waiting.status === "rejected") throw open.reason;
  const page = queuePage(
    open.status === "fulfilled" ? open.value : undefined,
    waiting.status === "fulfilled" ? waiting.value : undefined,
  );
  return {
    ...page,
    incomplete: page.incomplete || open.status === "rejected" || waiting.status === "rejected",
  };
}

type HomeQueue = Awaited<ReturnType<typeof fetchAttentionGroups>>;

export function useHomeAttention(waiting: boolean, cursor: number) {
  const filterBy = waiting ? "waiting" : "all";
  const key = cursor === 0 ? ATTENTION_KEY : `volatile:home:queue:${filterBy}:${cursor}`;
  return useSharedTitlecatQuery(key, async (signal) => {
    if (cursor === 0) return fetchAttentionGroups(signal);
    const page = await fetchAttention({ limit: ATTENTION_PAGE_SIZE, filterBy, cursor }, signal);
    return waiting ? queuePage(undefined, page) : queuePage(page);
  });
}

export function useHomeRecentIssues() {
  return useSharedTitlecatQuery(ACTIVITY_KEY, (signal) =>
    fetchAttention({ filterBy: "settled", limit: 20 }, signal),
  );
}

export const CALENDAR_EVENT_FIELDS =
  "id,iCalUID,status,summary,description,location,htmlLink,hangoutLink,organizer(email,displayName),start(dateTime,date),end(dateTime,date),attendees(email,displayName,self,resource,responseStatus),conferenceData(entryPoints(entryPointType,uri))";

// Today and tomorrow, so Next up can show tomorrow's first meeting once today's are over.
function fetchCalendarEvents(signal: AbortSignal, priority?: TitlecatRequestOptions["priority"]) {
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
        fields: `items(${CALENDAR_EVENT_FIELDS})`,
      },
      signal,
      ...(priority ? { priority } : {}),
    }).then((response) => response.items ?? []),
  );
}

function fetchKitSuggestions(signal: AbortSignal, priority?: TitlecatRequestOptions["priority"]) {
  return listKitProposals(undefined, signal, priority);
}

export const useHomeCalendarEvents = () =>
  useSharedTitlecatQuery(CALENDAR_KEY, fetchCalendarEvents);
export const useHomeKitSuggestions = () => useSharedTitlecatQuery(KIT_KEY, fetchKitSuggestions);

const SEEN_KEY = "seen:home-decisions";

// Shared by the rail and mobile menu, never persisted with CRM decisions.
const useSeenInbox = create<ReadonlySet<string>>(() => new Set());
onTitlecatSessionReset(() => useSeenInbox.setState(new Set(), true));

function useUnseenInbox(active: boolean, groups: ReadonlyArray<AttentionGroup>) {
  const handovers = useHomeHandovers("badge");
  const questions = useHomeQuestions(0, "badge");
  const support = useHomeWork("attention", 1, "badge");
  const page = support.status === "ready" ? support.data : null;
  const now = useKitClock(page?.cases);
  const offers = handovers.status === "ready" ? handovers.data?.offers : undefined;
  const items = questions.status === "ready" ? questions.data?.items : undefined;
  const ids = new Set([
    ...(offers?.map((row) => `handover:${row.id}:${row.version}`) ?? []),
    ...(items?.map((row) => `question:${row.id}:${row.status}`) ?? []),
    ...supportDecisions(groups, page, now),
  ]);
  const complete =
    handovers.status === "ready" && questions.status === "ready" && support.status === "ready";
  const epoch = useSyncExternalStore(onTitlecatSessionReset, titlecatSessionEpoch);
  const seen = useSeenInbox();
  const unseen = Array.from(ids).some((id) => !seen.has(id));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- share the visible inbox's acknowledgements between workspace switchers
  useEffect(() => {
    if (!active || epoch !== titlecatSessionEpoch()) return;
    if (!unseen && (!complete || seen.size === ids.size)) return;
    // A failed source hasn't withdrawn its requests.
    useSeenInbox.setState(complete ? ids : new Set([...seen, ...ids]), true);
  }, [active, epoch, ids, seen, unseen, complete]);
  return unseen;
}

/** Only new decisions make Home unread. A future task shouldn't send someone back to Home. */
export function useHomeUnseen(showingNeeds: boolean) {
  const activity = useSyncExternalStore(subscribeDocumentActivity, getDocumentActivity);
  const active = showingNeeds && activity.visible && activity.focused;
  const queue = useSharedTitlecatData<HomeQueue>(ATTENTION_KEY);
  const kit = useSharedTitlecatData<Awaited<ReturnType<typeof fetchKitSuggestions>>>(KIT_KEY);
  const now = new Date(useWorkClock(queue?.groups, nextAttentionDeadline));
  const seen = useSyncExternalStore(subscribeCache, () =>
    readCache<ReadonlyArray<string>>(SEEN_KEY),
  );
  const loaded = useCacheLoaded();
  const groups = attentionForView(queue?.groups ?? [], "needs", now, "");
  const inboxUnseen = useUnseenInbox(active, groups);
  const ids = [
    ...groups.flatMap((group) => group.items.map((item) => `${group.id}:${item.id}`)),
    ...(kit?.proposals.map((proposal) => `proposal:${proposal.id}`) ?? []),
  ];
  const seenIds = new Set(seen);
  const unseen = seen !== undefined && ids.some((id) => !seenIds.has(id));
  const record =
    queue !== undefined &&
    loaded &&
    (seen === undefined || (active && (unseen || seen.length !== ids.length)));
  const current = ids.join("\n");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- records in the persisted cache which attention items the user has seen
  useEffect(() => {
    if (record) writeCache(SEEN_KEY, current === "" ? [] : current.split("\n"));
  }, [record, current]);
  return !active && (unseen || inboxUnseen);
}

export async function refreshHomeInBackground() {
  refreshInboxInBackground();
  await Promise.all([
    prefetchSharedTitlecatQuery(ATTENTION_KEY, (signal) =>
      fetchAttentionGroups(signal, "background"),
    ),
    prefetchSharedTitlecatQuery(
      KIT_KEY,
      (signal) => fetchKitSuggestions(signal, "background"),
      15 * 60_000,
    ),
  ]);
}

export function prefetchHomeCalendar() {
  return prefetchSharedTitlecatQuery(
    CALENDAR_KEY,
    (signal) => fetchCalendarEvents(signal, "background"),
    15_000,
  );
}

export function refreshHomeCalendar() {
  refreshSharedTitlecatQuery(CALENDAR_KEY, (signal) => fetchCalendarEvents(signal, "background"));
}

export function reloadHomeAttention() {
  reloadSharedTitlecatQueries(ATTENTION_KEY, ACTIVITY_KEY);
}

export function reloadHomeProposals() {
  reloadSharedTitlecatQueries(ATTENTION_KEY, ACTIVITY_KEY, KIT_KEY);
}

export function reloadHome() {
  reloadSharedTitlecatGroup("volatile:home:", ATTENTION_KEY);
}
