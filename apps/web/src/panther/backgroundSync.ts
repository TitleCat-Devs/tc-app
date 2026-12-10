import { useLocation } from "@tanstack/react-router";

import { useBackgroundRefresh } from "./backgroundRefresh";
import { checkCalendarChanges } from "./calendar/calendarStore";
import { refreshHomeCalendar, refreshHomeInBackground } from "./home/homeData";
import { refreshPresence, routePresenceEvent } from "./links/itemSessionsStore";
import { type LiveEvent, useLiveEvents, useLiveFeedConnected } from "./liveEvents";
import { createLiveRouter } from "./liveRouting";
import { syncMailInBackground } from "./mail/mailSync";
import {
  applySlackChanges,
  loadMentions,
  refreshSlackInBackground,
  reloadOpenSlackLists,
} from "./slack/slackStore";
import { useTitlecatSignedIn } from "./useTitlecatQuery";

const MAIL_MS = 60_000;
const SLACK_MS = 120_000;
const CALENDAR_MS = 180_000;
const HOME_MS = 300_000;
// While the change feed is connected, the timers are only a safety net for missed notices.
const LIVE_MAIL_MS = 600_000;
const LIVE_SLACK_MS = 300_000;
const LIVE_CALENDAR_MS = 600_000;

async function syncCalendar() {
  if (await checkCalendarChanges()) refreshHomeCalendar();
}

const routeLiveEvent = createLiveRouter({
  syncMail: (historyId) => syncMailInBackground(historyId ?? undefined),
  syncCalendar,
  syncSlackConversation: applySlackChanges,
  syncSlackMentions: loadMentions,
  syncSlack: () => Promise.all([refreshSlackInBackground(true), reloadOpenSlackLists()]),
});

function routeEvent(event: LiveEvent) {
  routeLiveEvent(event);
  routePresenceEvent(event);
}

function onFeedConnected() {
  void reloadOpenSlackLists();
  refreshPresence();
}

/**
 * Keeps every workspace section current wherever the user is, so a section opens on fresh data
 * and the switcher's dots are right. Each section asks its API what changed before loading more.
 */
export function useWorkspaceBackgroundSync() {
  const signedIn = useTitlecatSignedIn();
  const live = useLiveFeedConnected();
  const onSlack = useLocation({
    select: (location) => location.pathname === "/slack" || location.pathname.startsWith("/slack/"),
  });
  useLiveEvents(signedIn, routeEvent, onFeedConnected);
  // A new interval restarts each timer with a run, so connecting or dropping the feed catches up
  // on whatever its notices may have missed.
  useBackgroundRefresh(syncMailInBackground, live ? LIVE_MAIL_MS : MAIL_MS, signedIn, 15_000);
  useBackgroundRefresh(
    () => refreshSlackInBackground(onSlack),
    live ? LIVE_SLACK_MS : SLACK_MS,
    signedIn,
  );
  useBackgroundRefresh(syncCalendar, live ? LIVE_CALENDAR_MS : CALENDAR_MS, signedIn);
  useBackgroundRefresh(refreshHomeInBackground, HOME_MS, signedIn, 60_000);
}
