import { type PointerEvent as ReactPointerEvent, useLayoutEffect, useRef, useState } from "react";

import { cn } from "~/lib/utils";

import { EventChip, eventTitle, textOn } from "./EventChip";
import { AllDayRow, DRAG_THRESHOLD_PX } from "./DayLanes";
import { type CalendarEntry, daySegments } from "./calendarEvents";
import { initialScrollMinute, layoutDay } from "./calendarLayout";
import {
  type CivilDate,
  MINUTES_PER_DAY,
  addDays,
  dayOfWeek,
  epochToCivilDate,
  formatDay,
  formatHour,
  minutesIntoDay,
  parseCivilDate,
  snapMinutes,
  zoneAbbreviation,
  zonedTimeToEpoch,
} from "./calendarTime";
import { shortTime, shortTimeRange } from "./eventText";

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const SNAP = 15;

export interface TimeRange {
  readonly start: number;
  readonly end: number;
  readonly allDay: boolean;
}

interface TimeGridProps {
  readonly days: readonly CivilDate[];
  readonly entries: readonly CalendarEntry[];
  readonly timeZone: string;
  readonly hour12: boolean;
  readonly today: CivilDate;
  readonly now: number;
  /** Whether `entries` holds this range's events yet, so the grid can open on them. */
  readonly eventsLoaded: boolean;
  readonly defaultEventLength: number;
  readonly selectedKey: string | null;
  readonly onSelectEntry: (entry: CalendarEntry, anchor: Element) => void;
  readonly onSelectDay: (day: CivilDate) => void;
  readonly onCreate: (range: TimeRange) => void;
  readonly onMoveEntry: (entry: CalendarEntry, start: number, end: number) => void;
  /** The event being created, drawn as a placeholder the quick-create card points at. */
  readonly pending: (TimeRange & { readonly title: string }) | null;
  readonly newEventColor: string;
}

type Drag =
  | {
      readonly kind: "create";
      readonly pointerId: number;
      readonly originDay: number;
      readonly originMinute: number;
      readonly day: number;
      readonly minute: number;
      readonly moved: boolean;
    }
  | {
      readonly kind: "move" | "resize";
      readonly pointerId: number;
      readonly entry: CalendarEntry;
      readonly originX: number;
      readonly originY: number;
      readonly originDay: number;
      readonly originMinute: number;
      readonly start: number;
      readonly end: number;
      readonly moved: boolean;
    };

function pointerPosition(event: ReactPointerEvent<HTMLElement>, columns: number) {
  const rect = event.currentTarget.getBoundingClientRect();
  const day = Math.min(
    columns - 1,
    Math.max(0, Math.floor(((event.clientX - rect.left) / rect.width) * columns)),
  );
  const minute = Math.min(
    MINUTES_PER_DAY,
    Math.max(0, ((event.clientY - rect.top) / rect.height) * MINUTES_PER_DAY),
  );
  return { day, minute };
}

function DayHeader({
  day,
  today,
  onSelectDay,
}: {
  readonly day: CivilDate;
  readonly today: CivilDate;
  readonly onSelectDay: (day: CivilDate) => void;
}) {
  const isToday = day === today;
  return (
    <button
      type="button"
      onClick={() => onSelectDay(day)}
      className="flex min-w-0 flex-col items-center gap-0.5 py-2 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      aria-label={formatDay(day, { weekday: "long", month: "long", day: "numeric" })}
    >
      <span
        className={cn(
          "font-medium text-xs uppercase tracking-wide",
          isToday ? "text-primary" : "text-muted-foreground",
        )}
      >
        {formatDay(day, { weekday: "short" })}
      </span>
      <span
        className={cn(
          "flex size-8 items-center justify-center rounded-full font-semibold text-lg tabular-nums transition-colors",
          isToday ? "bg-primary text-primary-foreground" : "text-foreground hover:bg-accent",
        )}
      >
        {parseCivilDate(day).day}
      </span>
    </button>
  );
}

export function TimeGrid({
  days,
  entries,
  timeZone,
  hour12,
  today,
  now,
  eventsLoaded,
  defaultEventLength,
  selectedKey,
  onSelectEntry,
  onSelectDay,
  onCreate,
  onMoveEntry,
  pending,
  newEventColor,
}: TimeGridProps) {
  const [drag, setDrag] = useState<Drag | null>(null);
  const suppressClick = useRef(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  const scrolledFor = useRef<string | null>(null);
  const columns = days.length;
  const rangeKey = `${days[0]}:${columns}`;
  const firstStart = entries.reduce<number | null>((earliest, entry) => {
    if (entry.spansDays || !days.includes(entry.startDay)) return earliest;
    const minute = minutesIntoDay(entry.start, timeZone);
    return earliest === null ? minute : Math.min(earliest, minute);
  }, null);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens each range on its working day once its events arrive, before paint
  useLayoutEffect(() => {
    const node = scrollRef.current;
    const body = node?.querySelector<HTMLElement>("[data-time-body]");
    if (!node || !body || scrolledFor.current === rangeKey) return;
    const header = body.offsetTop;
    const viewport = ((node.clientHeight - header) / body.offsetHeight) * MINUTES_PER_DAY;
    const minute = initialScrollMinute(eventsLoaded ? firstStart : null, viewport);
    // A little earlier than the hour, so its label is not cut by the sticky header.
    node.scrollTop = (body.offsetHeight * minute) / MINUTES_PER_DAY - 12;
    if (eventsLoaded) scrolledFor.current = rangeKey;
  }, [rangeKey, eventsLoaded, firstStart]);

  const epochAt = (day: number, minute: number) =>
    zonedTimeToEpoch(days[day] ?? days[0]!, minute, timeZone);

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || drag !== null) return;
    const target = event.target as Element;
    const chip = target.closest("[data-entry-key]");
    const { day, minute } = pointerPosition(event, columns);
    if (chip === null) {
      event.currentTarget.setPointerCapture(event.pointerId);
      const snapped = Math.floor(minute / SNAP) * SNAP;
      setDrag({
        kind: "create",
        pointerId: event.pointerId,
        originDay: day,
        originMinute: snapped,
        day,
        minute: snapped,
        moved: false,
      });
      return;
    }
    const entry = entries.find(
      (candidate) => candidate.key === chip.getAttribute("data-entry-key"),
    );
    if (entry === undefined || !entry.editable) return;
    setDrag({
      kind: target.closest("[data-resize-handle]") === null ? "move" : "resize",
      pointerId: event.pointerId,
      entry,
      originX: event.clientX,
      originY: event.clientY,
      originDay: day,
      originMinute: minute,
      start: entry.start,
      end: entry.end,
      moved: false,
    });
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (drag === null || event.pointerId !== drag.pointerId) return;
    const { day, minute } = pointerPosition(event, columns);
    if (drag.kind === "create") {
      const snapped = snapMinutes(minute, SNAP);
      setDrag({
        ...drag,
        day,
        minute: snapped,
        moved: drag.moved || snapped !== drag.originMinute || day !== drag.originDay,
      });
      return;
    }
    const distance = Math.hypot(event.clientX - drag.originX, event.clientY - drag.originY);
    if (!drag.moved && distance < DRAG_THRESHOLD_PX) return;
    if (!drag.moved) event.currentTarget.setPointerCapture(event.pointerId);
    const deltaMinutes = snapMinutes(minute - drag.originMinute, SNAP);
    if (drag.kind === "resize") {
      const end = Math.max(
        drag.entry.end + deltaMinutes * 60_000,
        drag.entry.start + SNAP * 60_000,
      );
      setDrag({ ...drag, end, moved: true });
      return;
    }
    const entryDay = epochToCivilDate(drag.entry.start, timeZone);
    const startMinute = minutesIntoDay(drag.entry.start, timeZone) + deltaMinutes;
    const start = zonedTimeToEpoch(addDays(entryDay, day - drag.originDay), startMinute, timeZone);
    setDrag({ ...drag, start, end: start + (drag.entry.end - drag.entry.start), moved: true });
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (drag === null || event.pointerId !== drag.pointerId) return;
    setDrag(null);
    if (drag.kind === "create") {
      if (!drag.moved) {
        const start = epochAt(drag.originDay, Math.floor(drag.originMinute / 30) * 30);
        onCreate({ start, end: start + defaultEventLength * 60_000, allDay: false });
        return;
      }
      const [first, last] =
        drag.day * MINUTES_PER_DAY + drag.minute >=
        drag.originDay * MINUTES_PER_DAY + drag.originMinute
          ? [
              { day: drag.originDay, minute: drag.originMinute },
              { day: drag.day, minute: drag.minute },
            ]
          : [
              { day: drag.day, minute: drag.minute },
              { day: drag.originDay, minute: drag.originMinute },
            ];
      const start = epochAt(first.day, first.minute);
      const end = Math.max(epochAt(last.day, last.minute), start + SNAP * 60_000);
      onCreate({ start, end, allDay: false });
      return;
    }
    if (!drag.moved) return;
    suppressClick.current = true;
    if (drag.start !== drag.entry.start || drag.end !== drag.entry.end) {
      onMoveEntry(drag.entry, drag.start, drag.end);
    }
  };

  const preview = (entry: CalendarEntry): CalendarEntry =>
    drag !== null && drag.kind !== "create" && drag.moved && drag.entry.key === entry.key
      ? {
          ...entry,
          start: drag.start,
          end: drag.end,
          startDay: epochToCivilDate(drag.start, timeZone),
          endDay: addDays(epochToCivilDate(drag.end - 1, timeZone), 1),
        }
      : entry;
  const shown = entries.map(preview);
  const timed = shown.filter((entry) => !entry.spansDays);
  const allDay = shown.filter((entry) => entry.spansDays);
  const nowMinute = minutesIntoDay(now, timeZone);
  const todayIndex = days.indexOf(today);

  // Minutes from the first day's midnight, while dragging out a new event or once it is pending.
  const ghost = (() => {
    if (drag?.kind === "create") {
      if (!drag.moved) return null;
      const startKey = drag.originDay * MINUTES_PER_DAY + drag.originMinute;
      const endKey = drag.day * MINUTES_PER_DAY + drag.minute;
      const [from, to] = startKey <= endKey ? [startKey, endKey] : [endKey, startKey];
      return { from, to: Math.max(to, from + SNAP), title: "" };
    }
    if (pending === null || pending.allDay) return null;
    const day = days.indexOf(epochToCivilDate(pending.start, timeZone));
    if (day < 0) return null;
    const from = day * MINUTES_PER_DAY + minutesIntoDay(pending.start, timeZone);
    const length = Math.round((pending.end - pending.start) / 60_000);
    return { from, to: from + Math.max(length, SNAP), title: pending.title };
  })();
  const ghostTime =
    ghost === null
      ? ""
      : shortTimeRange(
          epochAt(Math.floor(ghost.from / MINUTES_PER_DAY), ghost.from % MINUTES_PER_DAY),
          epochAt(Math.floor(ghost.to / MINUTES_PER_DAY), ghost.to % MINUTES_PER_DAY),
          timeZone,
          hour12,
        );
  const ghostTitle = ghost?.title.trim() || "(No title)";

  const clickEntry = (entry: CalendarEntry, anchor: Element) => {
    if (suppressClick.current) {
      suppressClick.current = false;
      return;
    }
    onSelectEntry(entry, anchor);
  };

  return (
    <div ref={scrollRef} className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain">
      <div className="sticky top-0 z-40 bg-background">
        <div className="flex border-b">
          <div className="flex w-16 shrink-0 items-end justify-end pe-2 pb-1 text-muted-foreground text-xs">
            {zoneAbbreviation(now, timeZone)}
          </div>
          <div
            className="grid min-w-0 flex-1"
            style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
          >
            {days.map((day) => (
              <DayHeader key={day} day={day} today={today} onSelectDay={onSelectDay} />
            ))}
          </div>
        </div>
        <AllDayRow
          days={days}
          entries={allDay}
          selectedKey={selectedKey}
          onSelectEntry={onSelectEntry}
          onCreate={(day) =>
            onCreate({
              start: zonedTimeToEpoch(day, 0, timeZone),
              end: zonedTimeToEpoch(addDays(day, 1), 0, timeZone),
              allDay: true,
            })
          }
          onMoveEntry={onMoveEntry}
          timeZone={timeZone}
          hour12={hour12}
        />
      </div>
      <div data-time-body="" className="relative flex h-288">
        <div className="relative w-16 shrink-0">
          {HOURS.slice(1).map((hour) => (
            <span
              key={hour}
              className="-translate-y-1/2 absolute end-2 text-muted-foreground text-xs tabular-nums"
              style={{ top: `${(hour / 24) * 100}%` }}
            >
              {formatHour(hour, hour12)}
            </span>
          ))}
        </div>
        <div
          className="relative grid min-w-0 flex-1 touch-pan-y border-s"
          style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={() => setDrag(null)}
        >
          <div className="pointer-events-none absolute inset-0 flex flex-col">
            {HOURS.map((hour) => (
              <div key={hour} className="flex-1 border-border/70 border-b last:border-b-0" />
            ))}
          </div>
          {days.map((day, index) => {
            const placed = layoutDay(daySegments(timed, day, timeZone));
            const weekend = dayOfWeek(day) === 0 || dayOfWeek(day) === 6;
            return (
              <div
                key={day}
                className={cn(
                  "relative border-border/70 border-e last:border-e-0",
                  weekend && "bg-muted/40",
                )}
              >
                {placed.map((segment) => {
                  const { entry } = segment;
                  const minutes = segment.endMinute - segment.startMinute;
                  const compact = minutes < 45;
                  const title = eventTitle(entry);
                  const dragging =
                    drag !== null &&
                    drag.kind !== "create" &&
                    drag.entry.key === entry.key &&
                    drag.moved;
                  return (
                    <EventChip
                      key={entry.key}
                      entry={entry}
                      onClick={(event) => clickEntry(entry, event.currentTarget)}
                      aria-label={`${title}, ${shortTime(entry.start, timeZone, hour12)}`}
                      className={cn(
                        "absolute flex-col px-1.5 py-0.5 leading-tight",
                        compact && "items-center py-0",
                        entry.editable && "cursor-grab",
                        dragging && "z-20 cursor-grabbing shadow-lg",
                        selectedKey === entry.key && "z-10 shadow-lg",
                      )}
                      style={{
                        top: `${(segment.startMinute / MINUTES_PER_DAY) * 100}%`,
                        height: `max(${(Math.max(minutes, 15) / MINUTES_PER_DAY) * 100}%, 1.125rem)`,
                        left: `calc(${segment.left * 100}%)`,
                        width: `calc(${segment.width * 100}% - 4px)`,
                      }}
                    >
                      {compact ? (
                        <span className="w-full truncate">
                          <span className="font-medium">{title}</span>,{" "}
                          {shortTime(entry.start, timeZone, hour12)}
                        </span>
                      ) : (
                        <>
                          <span className="line-clamp-2 wrap-anywhere font-medium">{title}</span>
                          <span className="truncate">
                            {shortTimeRange(entry.start, entry.end, timeZone, hour12)}
                          </span>
                          {entry.event.location === undefined ? null : (
                            <span className="truncate">{entry.event.location}</span>
                          )}
                        </>
                      )}
                      {entry.editable && !compact ? (
                        <span
                          data-resize-handle=""
                          className="absolute inset-x-0 bottom-0 h-1.5 cursor-ns-resize"
                        />
                      ) : null}
                    </EventChip>
                  );
                })}
                {ghost !== null &&
                index >= Math.floor(ghost.from / MINUTES_PER_DAY) &&
                index <= Math.floor((ghost.to - 1) / MINUTES_PER_DAY) ? (
                  <div
                    data-pending-event={
                      index === Math.floor(ghost.from / MINUTES_PER_DAY) ? "" : undefined
                    }
                    className="pointer-events-none absolute start-0 end-1 z-20 flex flex-col overflow-hidden rounded-md px-1.5 py-0.5 text-xs leading-tight shadow-lg"
                    style={{
                      top: `${(Math.max(ghost.from - index * MINUTES_PER_DAY, 0) / MINUTES_PER_DAY) * 100}%`,
                      bottom: `${(1 - Math.min(ghost.to - index * MINUTES_PER_DAY, MINUTES_PER_DAY) / MINUTES_PER_DAY) * 100}%`,
                      backgroundColor: newEventColor,
                      color: textOn(newEventColor),
                    }}
                  >
                    {ghost.to - ghost.from < 45 ? (
                      <span className="truncate">
                        <span className="font-medium">{ghostTitle}</span>, {ghostTime}
                      </span>
                    ) : (
                      <>
                        <span className="truncate font-medium">{ghostTitle}</span>
                        <span className="truncate">{ghostTime}</span>
                      </>
                    )}
                  </div>
                ) : null}
                {index === todayIndex ? (
                  <div
                    className="pointer-events-none absolute inset-x-0 z-30 h-0.5 bg-destructive"
                    style={{ top: `${(nowMinute / MINUTES_PER_DAY) * 100}%` }}
                  >
                    <span className="-start-1.5 -top-1 absolute size-2.5 rounded-full bg-destructive" />
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
