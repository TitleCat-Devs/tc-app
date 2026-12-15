import { CalendarIcon, ExternalLinkIcon, NotebookPenIcon } from "lucide-react";

import { Button } from "../../components/ui/button";
import { connectAccount } from "../connections/connections";
import { usePageRefresh } from "../pageShortcuts";
import { PantherLink } from "../panel/pantherRouter";
import { RefreshButton, TitlecatQueryView } from "../PantherPage";
import { useHomeCalendarEvents } from "./homeData";
import { agendaForToday, matchesFilter } from "./homeLogic";
import { MeetingList } from "./HomeNextUp";
import { HomeEmpty, SourceError } from "./HomeParts";
import { HomeDetails, HomeSection } from "./HomeSection";

export function HomeToday({
  now,
  query,
  externalCalendarUrl,
}: {
  readonly now: Date;
  readonly query: string;
  readonly externalCalendarUrl?: string;
}) {
  const events = useHomeCalendarEvents();
  usePageRefresh(externalCalendarUrl ? events.reload : null);
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h3 className="me-auto min-w-0 font-semibold text-lg tracking-tight">
          {now.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })}
        </h3>
        <div className="flex items-center gap-1">
          {externalCalendarUrl ? (
            <Button
              size="compact"
              variant="ghost-muted"
              aria-label="Open Google Calendar"
              render={<a href={externalCalendarUrl} target="_blank" rel="noreferrer" />}
            >
              Google Calendar <ExternalLinkIcon className="size-4" />
            </Button>
          ) : (
            <Button size="compact" variant="ghost-muted" render={<PantherLink to="/calendar" />}>
              <CalendarIcon className="size-4" />
              Calendar
            </Button>
          )}
          <Button size="compact" variant="ghost-muted" render={<PantherLink to="/granola" />}>
            <NotebookPenIcon className="size-4" />
            Meeting notes
          </Button>
          {externalCalendarUrl && events.status === "ready" && events.data.connected ? (
            <RefreshButton onClick={events.reload} />
          ) : null}
        </div>
      </div>
      {events.status === "error" ? (
        <SourceError state={events} label="your calendar" />
      ) : (
        <TitlecatQueryView state={events}>
          {(calendar) => {
            if (!calendar.connected)
              return (
                <HomeDetails>
                  <p className="text-muted-foreground text-sm">
                    Connect Google to see today’s meetings.
                  </p>
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => void connectAccount("google", events.reload)}
                    >
                      Connect Google
                    </Button>
                  </div>
                </HomeDetails>
              );
            const agenda = agendaForToday(calendar.data, now).filter((event) =>
              matchesFilter(query, event.title, event.location, ...event.guests),
            );
            const tomorrow = externalCalendarUrl
              ? agendaForToday(
                  calendar.data,
                  new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1),
                )
              : [];
            return (
              <>
                {agenda.length ? (
                  <section aria-label="Today’s agenda" className="-mt-3">
                    <MeetingList events={agenda} now={now} />
                  </section>
                ) : (
                  <HomeEmpty query={query}>No meetings today.</HomeEmpty>
                )}
                {tomorrow.length ? (
                  <HomeSection title="Tomorrow" description={tomorrow.length}>
                    <MeetingList events={tomorrow} now={now} />
                  </HomeSection>
                ) : null}
              </>
            );
          }}
        </TitlecatQueryView>
      )}
    </>
  );
}
