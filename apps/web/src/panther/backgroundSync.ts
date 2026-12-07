import { useLocation } from "@tanstack/react-router";

import { useBackgroundRefresh } from "./backgroundRefresh";
import { checkCalendarChanges } from "./calendar/calendarStore";
import { refreshHomeCalendar, refreshHomeInBackground } from "./home/homeData";
import { syncMailInBackground } from "./mail/mailSync";
import { refreshSlackInBackground } from "./slack/slackStore";
import { useTitlecatSignedIn } from "./useTitlecatQuery";

const MAIL_MS = 60_000;
const SLACK_MS = 120_000;
const CALENDAR_MS = 180_000;
const HOME_MS = 300_000;

async function syncCalendar() {
  if (await checkCalendarChanges()) refreshHomeCalendar();
}

/**
 * Keeps every workspace section current wherever the user is, so a section opens on fresh data
 * and the switcher's dots are right. Each section asks its API what changed before loading more.
 */
export function useWorkspaceBackgroundSync() {
  const signedIn = useTitlecatSignedIn();
  const onSlack = useLocation({
    select: (location) => location.pathname === "/slack" || location.pathname.startsWith("/slack/"),
  });
  useBackgroundRefresh(syncMailInBackground, MAIL_MS, signedIn, 15_000);
  useBackgroundRefresh(() => refreshSlackInBackground(onSlack), SLACK_MS, signedIn);
  useBackgroundRefresh(syncCalendar, CALENDAR_MS, signedIn);
  useBackgroundRefresh(refreshHomeInBackground, HOME_MS, signedIn, 60_000);
}
