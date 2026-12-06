import { Link } from "@tanstack/react-router";
import { CalendarClockIcon, NotebookPenIcon, VideoIcon } from "lucide-react";

import { Button } from "../../components/ui/button";
import { HomeSection } from "./HomeSection";
import { civilDate, dayLabel, startsIn, type TodayEvent } from "./homeLogic";

const timeFormat = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });

/** The meeting in progress or coming next; Prep opens its details on the Calendar page. */
export function NextUpCard({ event, now }: { readonly event: TodayEvent; readonly now: Date }) {
  const start = event.start ?? now;
  const countdown = startsIn(start, now);
  const meta = [
    `${dayLabel(start, now)} · ${timeFormat.format(start)}${event.end ? `–${timeFormat.format(event.end)}` : ""}`,
    event.attendees > 1 ? `${event.attendees} people` : null,
  ].filter((part) => part !== null);
  return (
    <HomeSection title="Next up">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-xl border bg-card px-4 py-3 shadow-xs/5">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border bg-muted text-muted-foreground">
          <CalendarClockIcon className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium text-sm">{event.title}</p>
          <p className="truncate text-muted-foreground text-xs tabular-nums">
            {meta.join(" · ")}
            <span className={countdown === "now" ? "text-foreground" : undefined}>
              {` · ${countdown === "now" ? "Happening now" : countdown}`}
            </span>
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {event.joinUrl ? (
            <Button
              size="sm"
              variant="outline"
              render={<a href={event.joinUrl} target="_blank" rel="noreferrer" />}
            >
              <VideoIcon />
              Join
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="outline"
            render={<Link to="/calendar" search={{ date: civilDate(start), event: event.id }} />}
          >
            <NotebookPenIcon />
            Prep
          </Button>
        </div>
      </div>
    </HomeSection>
  );
}
