import { useEffect, useRef, useState } from "react";

import { observeResize } from "~/lib/observeResize";
import { cn } from "~/lib/utils";

import { LaneChip, useDayDrag } from "./DayLanes";
import type { CalendarEntry } from "./calendarEvents";
import { hiddenCounts, layoutLanes } from "./calendarLayout";
import { type CivilDate, formatDay, parseCivilDate, weeksOf } from "./calendarTime";

/** Height of a lane plus the gap under it, and the day-number header above the lanes (px). */
const LANE_PITCH = 22;
const DAY_HEADER = 28;

function useElementHeight() {
  const ref = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tracks the rendered grid height so month cells show as many events as fit
  useEffect(() => {
    const node = ref.current;
    if (node === null) return;
    return observeResize(node, (entries) => setHeight(entries.at(-1)?.contentRect.height ?? 0));
  }, []);
  return { ref, height };
}

export function MonthView({
  days,
  anchor,
  today,
  entries,
  timeZone,
  hour12,
  selectedKey,
  onSelectEntry,
  onSelectDay,
  onCreate,
  onMoveEntry,
}: {
  readonly days: readonly CivilDate[];
  readonly anchor: CivilDate;
  readonly today: CivilDate;
  readonly entries: readonly CalendarEntry[];
  readonly timeZone: string;
  readonly hour12: boolean;
  readonly selectedKey: string | null;
  readonly onSelectEntry: (entry: CalendarEntry, anchor: Element) => void;
  readonly onSelectDay: (day: CivilDate) => void;
  readonly onCreate: (day: CivilDate) => void;
  readonly onMoveEntry: (entry: CalendarEntry, start: number, end: number) => void;
}) {
  const weeks = weeksOf(days);
  const { ref: gridRef, height: gridHeight } = useElementHeight();
  const drag = useDayDrag({
    days,
    columns: 7,
    rows: weeks.length,
    entries,
    timeZone,
    onCreate,
    onMoveEntry,
  });
  const rowHeight = weeks.length === 0 ? 0 : gridHeight / weeks.length;
  const visibleLanes = Math.max(1, Math.floor((rowHeight - DAY_HEADER - 4) / LANE_PITCH));
  const month = parseCivilDate(anchor).month;
  const shownEntries = entries.map(drag.preview);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="grid grid-cols-7 border-b">
        {days.slice(0, 7).map((day) => (
          <div
            key={day}
            className="py-2 text-center font-medium text-muted-foreground text-xs uppercase tracking-wide"
          >
            {formatDay(day, { weekday: "short" })}
          </div>
        ))}
      </div>
      <div
        ref={gridRef}
        className="grid min-h-0 flex-1 touch-none"
        style={{ gridTemplateRows: `repeat(${weeks.length}, minmax(0, 1fr))` }}
        {...drag.handlers}
      >
        {weeks.map((week) => {
          const lanes = layoutLanes(shownEntries, week);
          const { shown, hidden } = hiddenCounts(lanes, 7, visibleLanes);
          return (
            <div key={week[0]} className="relative min-h-0 border-b last:border-b-0">
              <div className="absolute inset-0 grid grid-cols-7">
                {week.map((day) => {
                  const isToday = day === today;
                  const outside = parseCivilDate(day).month !== month;
                  return (
                    <div
                      key={day}
                      className={cn(
                        "flex justify-center border-border/70 border-e pt-1 last:border-e-0",
                        outside && "bg-muted/40",
                      )}
                    >
                      <button
                        type="button"
                        data-lane-control=""
                        onClick={() => onSelectDay(day)}
                        aria-label={formatDay(day, {
                          weekday: "long",
                          month: "long",
                          day: "numeric",
                        })}
                        className={cn(
                          "flex h-6 min-w-6 items-center justify-center rounded-full px-1 font-medium text-xs tabular-nums outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                          isToday && "bg-primary text-primary-foreground hover:bg-primary/90",
                          !isToday && outside && "text-muted-foreground",
                        )}
                      >
                        {parseCivilDate(day).day === 1
                          ? formatDay(day, { month: "short", day: "numeric" })
                          : parseCivilDate(day).day}
                      </button>
                    </div>
                  );
                })}
              </div>
              <div
                className="pointer-events-none absolute inset-x-0 top-7 bottom-1 grid content-start gap-y-0.5 *:pointer-events-auto"
                style={{
                  gridTemplateColumns: "repeat(7, minmax(0, 1fr))",
                  gridTemplateRows: `repeat(${visibleLanes}, 1.25rem)`,
                }}
              >
                {shown.map((segment) => (
                  <LaneChip
                    key={segment.entry.key}
                    segment={segment}
                    timeZone={timeZone}
                    hour12={hour12}
                    selected={selectedKey === segment.entry.key}
                    dragging={drag.draggingKey === segment.entry.key}
                    onSelect={(anchorElement) => {
                      if (!drag.consumeDragClick()) onSelectEntry(segment.entry, anchorElement);
                    }}
                  />
                ))}
                {hidden.map((count, column) =>
                  count === 0 ? null : (
                    <button
                      key={week[column]}
                      type="button"
                      data-lane-control=""
                      onClick={() => onSelectDay(week[column]!)}
                      className="mx-0.5 h-5 truncate rounded-md px-1.5 text-start font-medium text-muted-foreground text-xs hover:bg-accent hover:text-foreground"
                      style={{ gridColumn: column + 1, gridRow: visibleLanes }}
                    >
                      {count} more
                    </button>
                  ),
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
