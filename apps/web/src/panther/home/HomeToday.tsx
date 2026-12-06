import { Link } from "@tanstack/react-router";
import { CalendarIcon, ChevronRightIcon, MailIcon, VideoIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { Spinner } from "../../components/ui/spinner";
import { toastManager } from "../../components/ui/toast";
import { readLocalApi } from "../../localApi";
import { isTitlecatNotConnected } from "../titlecat/titlecatAdmin";
import { fetchConnections, workspaceRequest } from "../titlecat/workspaceApi";
import { useTitlecatQuery, type TitlecatQueryState } from "../useTitlecatQuery";
import { HomeCard, HomeCardKicker, HomeSection } from "./HomeSection";
import { upcomingEvents, type CalendarEvent, type TodayEvent } from "./homeLogic";

const timeFormat = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });

type GoogleResult<A> =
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

/** Calendar and inbox at a glance, or a way to connect Google when it isn't. */
export function HomeToday({
  googleConnected,
  now,
  refreshKey,
  onRefresh,
}: {
  readonly googleConnected: boolean;
  readonly now: Date;
  readonly refreshKey: number;
  readonly onRefresh: () => void;
}) {
  if (!googleConnected) return <ConnectGoogleCard onRefresh={onRefresh} />;
  return <TodayCards now={now} refreshKey={refreshKey} onRefresh={onRefresh} />;
}

// connectUrl expires after about ten minutes, so it is fetched when the user asks to connect.
async function openGoogleConnect(onRefresh: () => void) {
  const google = (await fetchConnections().catch(() => null))?.google;
  if (google?.connected) {
    onRefresh();
    return;
  }
  const shell = readLocalApi()?.shell;
  const opened =
    google?.connectUrl !== undefined &&
    shell !== undefined &&
    (await shell.openExternal(google.connectUrl).then(
      () => true,
      () => false,
    ));
  if (!opened) {
    toastManager.add({ type: "error", title: "Couldn't open the Google connection page." });
  }
}

function ConnectGoogleCard({ onRefresh }: { readonly onRefresh: () => void }) {
  return (
    <HomeSection title="Today">
      <HomeCard>
        <p className="text-muted-foreground text-sm">
          Connect Google to see today's meetings and your inbox here.
        </p>
        <div className="flex gap-2">
          <Button size="sm" variant="outline" onClick={() => void openGoogleConnect(onRefresh)}>
            Connect Google
          </Button>
          <Button size="sm" variant="ghost-muted" onClick={onRefresh}>
            Check again
          </Button>
        </div>
      </HomeCard>
    </HomeSection>
  );
}

function TodayCards({
  now,
  refreshKey,
  onRefresh,
}: {
  readonly now: Date;
  readonly refreshKey: number;
  readonly onRefresh: () => void;
}) {
  const events = useTitlecatQuery(`home-calendar#${refreshKey}`, fetchTodayEvents);
  const unread = useTitlecatQuery(`home-inbox#${refreshKey}`, fetchUnreadInboxCount);
  if (events.status === "signed-out" || unread.status === "signed-out") return null;
  if (
    (events.status === "ready" && !events.data.connected) ||
    (unread.status === "ready" && !unread.data.connected)
  ) {
    return <ConnectGoogleCard onRefresh={onRefresh} />;
  }
  return (
    <HomeSection title="Today">
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="sm:col-span-2">
          <HomeCard>
            <HomeCardKicker
              icon={<CalendarIcon />}
              action={
                <Button size="xs" variant="ghost-muted" render={<Link to="/calendar" />}>
                  Calendar
                  <ChevronRightIcon />
                </Button>
              }
            >
              Next on your calendar
            </HomeCardKicker>
            <TodayQueryBody state={events} what="your calendar">
              {(list) => <EventList events={upcomingEvents(list, now)} />}
            </TodayQueryBody>
          </HomeCard>
        </div>
        <HomeCard>
          <HomeCardKicker
            icon={<MailIcon />}
            action={
              <Button size="xs" variant="ghost-muted" render={<Link to="/mail" />}>
                Mail
                <ChevronRightIcon />
              </Button>
            }
          >
            Inbox
          </HomeCardKicker>
          <TodayQueryBody state={unread} what="your inbox">
            {(count) => (
              <Link to="/mail" className="flex items-baseline gap-2 rounded-md outline-ring">
                <span className="font-medium text-3xl tabular-nums tracking-tight">{count}</span>
                <span className="text-muted-foreground text-sm">unread</span>
              </Link>
            )}
          </TodayQueryBody>
        </HomeCard>
      </div>
    </HomeSection>
  );
}

function TodayQueryBody<A>({
  state,
  what,
  children,
}: {
  readonly state: TitlecatQueryState<GoogleResult<A>>;
  readonly what: string;
  readonly children: (data: A) => ReactNode;
}) {
  if (state.status === "ready") return state.data.connected ? children(state.data.data) : null;
  if (state.status === "error") {
    return <p className="text-muted-foreground text-sm">Couldn't load {what}.</p>;
  }
  return (
    <div className="flex py-2">
      <Spinner />
    </div>
  );
}

function EventList({ events }: { readonly events: ReadonlyArray<TodayEvent> }) {
  if (events.length === 0) {
    return <p className="text-muted-foreground text-sm">Nothing else on your calendar today.</p>;
  }
  return (
    <ul className="flex flex-col gap-1">
      {events.map((event) => (
        <li key={event.id} className="flex min-h-7 items-center gap-3 text-sm">
          <span className="w-16 shrink-0 text-muted-foreground text-xs tabular-nums">
            {event.allDay || event.start === null ? "All day" : timeFormat.format(event.start)}
          </span>
          <span className="min-w-0 flex-1 truncate">{event.title}</span>
          {event.joinUrl ? (
            <Button
              size="xs"
              variant="outline"
              render={<a href={event.joinUrl} target="_blank" rel="noreferrer" />}
            >
              <VideoIcon />
              Join
            </Button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
