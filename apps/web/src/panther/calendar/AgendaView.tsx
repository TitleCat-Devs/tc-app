import { CalendarCheckIcon, VideoIcon } from "lucide-react";

import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "~/components/ui/empty";
import { cn } from "~/lib/utils";

import { calendarEntryItem, calendarEntryKey } from "../selection/items";
import { SelectableListItem } from "../selection/useSelectable";
import { eventTitle } from "./EventChip";
import { type CalendarEntry, conferenceLink } from "./calendarEvents";
import { type CivilDate, addDays, formatDay, formatTime, parseCivilDate } from "./calendarTime";

function timeLabel(entry: CalendarEntry, day: CivilDate, timeZone: string, hour12: boolean) {
  if (entry.allDay) return "All day";
  const startsToday = entry.startDay === day;
  const endsToday = entry.endDay === addDays(day, 1);
  if (!startsToday && !endsToday) return "All day";
  const start = startsToday ? formatTime(entry.start, timeZone, hour12) : "";
  const end = endsToday ? formatTime(entry.end, timeZone, hour12) : "";
  return start && end ? `${start} – ${end}` : start ? `From ${start}` : `Until ${end}`;
}

export function AgendaView({
  days,
  entries,
  today,
  timeZone,
  hour12,
  selectedKey,
  onSelectEntry,
  onSelectDay,
}: {
  readonly days: readonly CivilDate[];
  readonly entries: readonly CalendarEntry[];
  readonly today: CivilDate;
  readonly timeZone: string;
  readonly hour12: boolean;
  readonly selectedKey: string | null;
  readonly onSelectEntry: (entry: CalendarEntry, anchor: Element) => void;
  readonly onSelectDay: (day: CivilDate) => void;
}) {
  const groups = days.flatMap((day) => {
    const items = entries.filter((entry) =>
      entry.end === entry.start
        ? entry.startDay === day
        : entry.startDay <= day && entry.endDay > day,
    );
    return items.length === 0 ? [] : [{ day, items }];
  });

  if (groups.length === 0) {
    return (
      <Empty className="flex-1">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <CalendarCheckIcon />
          </EmptyMedia>
          <EmptyTitle>Nothing scheduled</EmptyTitle>
          <EmptyDescription>
            No events from {formatDay(days[0] ?? today, { month: "short", day: "numeric" })} to{" "}
            {formatDay(days.at(-1) ?? today, { month: "short", day: "numeric" })} on the calendars
            you show.
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <div className="scrollbar-gutter-both min-h-0 flex-1 overflow-y-auto">
      <ol className="mx-auto flex max-w-7xl flex-col px-4 py-2">
        {groups.map(({ day, items }) => {
          const isToday = day === today;
          return (
            <li key={day} className="flex gap-4 border-b py-2 last:border-b-0">
              <button
                type="button"
                onClick={() => onSelectDay(day)}
                className="flex w-28 shrink-0 items-start gap-2 rounded-md p-1 text-start outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              >
                <span
                  className={cn(
                    "flex size-8 shrink-0 items-center justify-center rounded-full font-semibold text-lg tabular-nums",
                    isToday && "bg-primary text-primary-foreground",
                  )}
                >
                  {parseCivilDate(day).day}
                </span>
                <span
                  className={cn(
                    "pt-1.5 text-muted-foreground text-xs uppercase",
                    isToday && "text-primary",
                  )}
                >
                  {formatDay(day, { month: "short", weekday: "short" })}
                </span>
              </button>
              <ul className="flex min-w-0 flex-1 flex-col">
                {items.map((entry) => (
                  <SelectableListItem
                    key={entry.key}
                    itemKey={entry.freeBusy ? null : calendarEntryKey(entry)}
                    build={() => calendarEntryItem(entry)}
                    className="rounded-md"
                  >
                    <button
                      type="button"
                      data-entry-key={entry.key}
                      onClick={(event) => onSelectEntry(entry, event.currentTarget)}
                      className={cn(
                        "flex w-full min-w-0 items-center gap-3 rounded-md px-2 py-2 text-start text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                        selectedKey === entry.key && "bg-accent",
                        entry.selfResponse === "declined" && "text-muted-foreground line-through",
                      )}
                    >
                      <span
                        className={cn(
                          "size-2.5 shrink-0 rounded-full border-2",
                          entry.selfResponse === "needsAction" && "bg-background",
                        )}
                        style={{
                          borderColor: entry.color,
                          ...(entry.selfResponse === "needsAction"
                            ? {}
                            : { backgroundColor: entry.color }),
                        }}
                      />
                      <span className="w-40 shrink-0 text-muted-foreground tabular-nums">
                        {timeLabel(entry, day, timeZone, hour12)}
                      </span>
                      <span className="min-w-0 flex-1 truncate font-medium">
                        {eventTitle(entry)}
                      </span>
                      {conferenceLink(entry.event) === null ? null : (
                        <VideoIcon
                          className="size-4 shrink-0 text-muted-foreground"
                          aria-label="Has a video call"
                        />
                      )}
                      {entry.event.location ? (
                        <span className="hidden max-w-56 truncate text-muted-foreground lg:block">
                          {entry.event.location}
                        </span>
                      ) : null}
                    </button>
                  </SelectableListItem>
                ))}
              </ul>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
