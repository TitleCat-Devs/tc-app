import { Link } from "@tanstack/react-router";
import { CalendarIcon, ChevronRightIcon, MailIcon, VideoIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "../../components/ui/button";
import { Spinner } from "../../components/ui/spinner";
import { useTitlecatQuery, type TitlecatQueryState } from "../useTitlecatQuery";
import { workspaceRequest, type ConnectionStatus } from "../titlecat/workspaceApi";
import { HomeCard, HomeCardKicker, HomeSection } from "./HomeSection";
import { upcomingEvents, type CalendarEvent, type TodayEvent } from "./homeLogic";

const timeFormat = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });

function fetchTodayEvents(signal: AbortSignal) {
  const now = new Date();
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const endOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return workspaceRequest<{ readonly items?: ReadonlyArray<CalendarEvent> }>({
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
  }).then((response) => response.items ?? []);
}

function fetchUnreadInboxCount(signal: AbortSignal) {
  return workspaceRequest<{ readonly messagesUnread?: number }>({
    service: "gmail",
    path: "/gmail/v1/users/me/labels/INBOX",
    signal,
  }).then((label) => label.messagesUnread ?? 0);
}

/** Calendar and inbox at a glance; Google-backed, so it steps aside when Google isn't linked. */
export function HomeToday({
  google,
  now,
  refreshKey,
}: {
  readonly google: ConnectionStatus;
  readonly now: Date;
  readonly refreshKey: number;
}) {
  if (google.connected && (google.missingScopes?.length ?? 0) === 0) {
    return <TodayCards connectUrl={google.connectUrl} now={now} refreshKey={refreshKey} />;
  }
  if (!google.connectUrl) return null;
  return (
    <HomeSection title="Today">
      <HomeCard>
        <p className="text-muted-foreground text-sm">
          {google.connected
            ? "Reconnect Google to see today's meetings and your inbox here."
            : "Connect Google to see today's meetings and your inbox here."}
        </p>
        <div>
          <Button
            size="sm"
            variant="outline"
            render={<a href={google.connectUrl} target="_blank" rel="noreferrer" />}
          >
            {google.connected ? "Reconnect Google" : "Connect Google"}
          </Button>
        </div>
      </HomeCard>
    </HomeSection>
  );
}

function TodayCards({
  connectUrl,
  now,
  refreshKey,
}: {
  readonly connectUrl: string | undefined;
  readonly now: Date;
  readonly refreshKey: number;
}) {
  const events = useTitlecatQuery(`home-calendar#${refreshKey}`, fetchTodayEvents);
  const unread = useTitlecatQuery(`home-inbox#${refreshKey}`, fetchUnreadInboxCount);
  if (events.status === "signed-out" || unread.status === "signed-out") return null;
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
            <TodayQueryBody state={events} connectUrl={connectUrl} what="your calendar">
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
          <TodayQueryBody state={unread} connectUrl={connectUrl} what="your inbox">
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
  connectUrl,
  what,
  children,
}: {
  readonly state: TitlecatQueryState<A>;
  readonly connectUrl: string | undefined;
  readonly what: string;
  readonly children: (data: A) => ReactNode;
}) {
  if (state.status === "ready") return children(state.data);
  if (state.status === "error") {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-muted-foreground text-sm">Couldn't load {what}.</p>
        {connectUrl ? (
          <Button
            size="xs"
            variant="outline"
            render={<a href={connectUrl} target="_blank" rel="noreferrer" />}
          >
            Reconnect Google
          </Button>
        ) : null}
      </div>
    );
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
