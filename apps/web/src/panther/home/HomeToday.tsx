import { CalendarIcon, ExternalLinkIcon, NotebookPenIcon } from "lucide-react";

import { Button } from "../../components/ui/button";
import { connectAccount } from "../connections/connections";
import { PantherLink } from "../panel/pantherRouter";
import { RefreshButton, TitlecatQueryView } from "../PantherPage";
import { useHomeCalendarEvents } from "./homeData";
import { agendaForToday, matchesFilter } from "./homeLogic";
import { MeetingList } from "./HomeNextUp";
import { HomeEmpty, SourceError } from "./HomeParts";
import { HomeCard, HomeSection } from "./HomeSection";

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
  return (
    <>
      <div className="flex flex-wrap gap-2">
        {externalCalendarUrl ? (
          <Button
            size="sm"
            variant="outline"
            render={<a href={externalCalendarUrl} target="_blank" rel="noreferrer" />}
          >
            Open Google Calendar <ExternalLinkIcon />
          </Button>
        ) : (
          <Button size="sm" variant="outline" render={<PantherLink to="/calendar" />}>
            <CalendarIcon />
            Calendar
          </Button>
        )}
        <Button size="sm" variant="outline" render={<PantherLink to="/granola" />}>
          <NotebookPenIcon />
          Meeting notes
        </Button>
        {externalCalendarUrl && events.status === "ready" && events.data.connected ? (
          <div className="ms-auto">
            <RefreshButton onClick={events.reload} />
          </div>
        ) : null}
      </div>
      {events.status === "error" ? (
        <SourceError state={events} label="your calendar" />
      ) : (
        <TitlecatQueryView
          state={events}
          reason="Today’s agenda uses your work account. You can still open Google Calendar separately."
        >
          {(calendar) => {
            if (!calendar.connected)
              return (
                <HomeCard>
                  <p className="text-muted-foreground text-sm">
                    Connect Google to see today’s meetings here. Your Calendar window has its own
                    sign-in.
                  </p>
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => void connectAccount("google", events.reload)}
                    >
                      Connect Google
                    </Button>
                    <Button size="sm" variant="ghost-muted" onClick={events.reload}>
                      Check again
                    </Button>
                  </div>
                </HomeCard>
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
                  <HomeSection title="Today’s agenda" description={agenda.length}>
                    <MeetingList events={agenda} now={now} />
                  </HomeSection>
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
