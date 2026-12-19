import { useBackgroundRefresh } from "./backgroundRefresh";
import {
  prefetchHomeCalendar,
  refreshHomeCalendar,
  refreshHomeInBackground,
} from "./home/homeData";
import { reloadTeamInbox } from "./home/workData";
import { refreshPresence, routePresenceEvent } from "./links/itemSessionsStore";
import { type LiveEvent, useLiveEvents, useLiveFeedConnected } from "./liveEvents";
import { createLiveRouter } from "./liveRouting";
import { syncMailCache, syncMailInBackground } from "./mail/mailSync";
import { refreshTeamThreads } from "./team-sessions/useSessionQuery";
import { titlecatSessionEpoch } from "./titlecat/titlecatSession";
import { useTitlecatSignedIn } from "./useTitlecatQuery";

const MAIL_MS = 60_000;
const CALENDAR_MS = 180_000;
const HOME_MS = 300_000;
// While the change feed is connected, the timers are only a safety net for missed notices.
const LIVE_MAIL_MS = 120_000;
const LIVE_CALENDAR_MS = 600_000;

function syncCalendar() {
  refreshHomeCalendar();
  return Promise.resolve();
}

const routeLiveEvent = createLiveRouter({
  syncMailCache,
  syncMail: (historyId) => syncMailInBackground(historyId ?? undefined),
  syncCalendar,
  syncTeamInbox: reloadTeamInbox,
});

export const MAIL_FOCUS_GAP_MS = (live: boolean) => (live ? LIVE_MAIL_MS : 15_000);

export async function syncPersonalMail() {
  await Promise.allSettled([syncMailCache(false), syncMailInBackground()]);
}

function routeEvent(event: LiveEvent) {
  if (
    event.kind === "change" &&
    (event.notice.source === "thread-read" || event.notice.source === "thread-subagent-read")
  ) {
    const { notice } = event;
    const epoch = titlecatSessionEpoch();
    void import("./capture/hostThreadRead")
      .then(({ hostThreadRead }) => {
        if (epoch === titlecatSessionEpoch()) hostThreadRead(notice);
      })
      .catch(() => undefined);
    return;
  }
  if (event.kind === "resync" || event.notice.source === "team-threads") refreshTeamThreads();
  routeLiveEvent(event);
  routePresenceEvent(event);
}

function onFeedConnected(reconnected: boolean) {
  refreshPresence();
  // The rail already loads the inbox on sign-in. Only catch up after a gap in the stream.
  if (reconnected) {
    refreshTeamThreads();
    routeLiveEvent({ kind: "change", notice: { source: "team-inbox" } });
    routeLiveEvent({ kind: "change", notice: { source: "gmail-cache" } });
    routeLiveEvent({ kind: "change", notice: { source: "gmail", historyId: null } });
  }
}

/**
 * Keeps workspace sections current wherever the user is, so sections open on fresh data
 * and the switcher's unseen dots stay accurate.
 */
export function useWorkspaceBackgroundSync() {
  const signedIn = useTitlecatSignedIn();
  const live = useLiveFeedConnected();
  useLiveEvents(signedIn, routeEvent, onFeedConnected);
  // Focus can bounce between Electron and its guests. On a healthy stream the
  // change notices still update immediately while focus refreshes are less frequent.
  useBackgroundRefresh(
    syncPersonalMail,
    live ? LIVE_MAIL_MS : MAIL_MS,
    signedIn,
    MAIL_FOCUS_GAP_MS(live),
  );
  useBackgroundRefresh(
    prefetchHomeCalendar,
    live ? LIVE_CALENDAR_MS : CALENDAR_MS,
    signedIn,
    live ? CALENDAR_MS : 30_000,
  );
  useBackgroundRefresh(refreshHomeInBackground, HOME_MS, signedIn, 60_000);
}
