import { ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { type PointerEvent as ReactPointerEvent, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";

import { EventChip, eventTitle } from "./EventChip";
import type { CalendarEntry } from "./calendarEvents";
import { type LaneSegment, hiddenCounts, layoutLanes } from "./calendarLayout";
import {
  type CivilDate,
  addDays,
  epochToCivilDate,
  formatTime,
  minutesIntoDay,
  zonedTimeToEpoch,
} from "./calendarTime";

export const DRAG_THRESHOLD_PX = 4;

interface DayDrag {
  readonly pointerId: number;
  readonly entry: CalendarEntry | null;
  readonly originX: number;
  readonly originY: number;
  readonly originIndex: number;
  readonly index: number;
  readonly moved: boolean;
}

function cellIndex(event: ReactPointerEvent<HTMLElement>, columns: number, rows: number) {
  const rect = event.currentTarget.getBoundingClientRect();
  const column = Math.min(
    columns - 1,
    Math.max(0, Math.floor(((event.clientX - rect.left) / rect.width) * columns)),
  );
  const row = Math.min(
    rows - 1,
    Math.max(0, Math.floor(((event.clientY - rect.top) / rect.height) * rows)),
  );
  return row * columns + column;
}

function shiftEntry(entry: CalendarEntry, days: number, timeZone: string) {
  const shift = (epoch: number) =>
    zonedTimeToEpoch(
      addDays(epochToCivilDate(epoch, timeZone), days),
      minutesIntoDay(epoch, timeZone),
      timeZone,
    );
  return {
    start: shift(entry.start),
    end: entry.end === entry.start ? shift(entry.start) : shift(entry.end),
  };
}

/**
 * Drags events between whole days on a grid of `columns` × `rows` day cells (the all-day row or
 * the month), and turns a click on an empty cell into `onCreate(day)`.
 */
export function useDayDrag({
  days,
  columns,
  rows,
  entries,
  timeZone,
  onCreate,
  onMoveEntry,
}: {
  readonly days: readonly CivilDate[];
  readonly columns: number;
  readonly rows: number;
  readonly entries: readonly CalendarEntry[];
  readonly timeZone: string;
  readonly onCreate: (day: CivilDate) => void;
  readonly onMoveEntry: (entry: CalendarEntry, start: number, end: number) => void;
}) {
  const [drag, setDrag] = useState<DayDrag | null>(null);
  const suppressClick = useRef(false);

  const handlers = {
    onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 || drag !== null) return;
      const target = event.target as Element;
      if (target.closest("[data-lane-control]") !== null) return;
      const chip = target.closest("[data-entry-key]");
      const entry =
        chip === null
          ? null
          : (entries.find((candidate) => candidate.key === chip.getAttribute("data-entry-key")) ??
            null);
      if (chip !== null && (entry === null || !entry.editable)) return;
      const index = cellIndex(event, columns, rows);
      setDrag({
        pointerId: event.pointerId,
        entry,
        originX: event.clientX,
        originY: event.clientY,
        originIndex: index,
        index,
        moved: false,
      });
    },
    onPointerMove: (event: ReactPointerEvent<HTMLDivElement>) => {
      if (drag === null || drag.entry === null || event.pointerId !== drag.pointerId) return;
      if (
        !drag.moved &&
        Math.hypot(event.clientX - drag.originX, event.clientY - drag.originY) < DRAG_THRESHOLD_PX
      ) {
        return;
      }
      if (!drag.moved) event.currentTarget.setPointerCapture(event.pointerId);
      setDrag({ ...drag, index: cellIndex(event, columns, rows), moved: true });
    },
    onPointerUp: (event: ReactPointerEvent<HTMLDivElement>) => {
      if (drag === null || event.pointerId !== drag.pointerId) return;
      setDrag(null);
      if (drag.entry === null) {
        const day = days[cellIndex(event, columns, rows)];
        if (day !== undefined && (event.target as Element).closest("[data-entry-key]") === null)
          onCreate(day);
        return;
      }
      if (!drag.moved) return;
      suppressClick.current = true;
      const delta = drag.index - drag.originIndex;
      if (delta !== 0) {
        const moved = shiftEntry(drag.entry, delta, timeZone);
        onMoveEntry(drag.entry, moved.start, moved.end);
      }
    },
    onPointerCancel: () => setDrag(null),
  };

  const preview = (entry: CalendarEntry): CalendarEntry => {
    if (drag?.entry?.key !== entry.key || !drag.moved) return entry;
    const delta = drag.index - drag.originIndex;
    const moved = shiftEntry(entry, delta, timeZone);
    return {
      ...entry,
      ...moved,
      startDay: addDays(entry.startDay, delta),
      endDay: addDays(entry.endDay, delta),
    };
  };

  /** Click handler guard: a click that ends a drag is not a selection. */
  const consumeDragClick = () => {
    if (!suppressClick.current) return false;
    suppressClick.current = false;
    return true;
  };

  return {
    handlers,
    preview,
    consumeDragClick,
    draggingKey: drag?.moved ? (drag.entry?.key ?? null) : null,
  };
}

export function LaneChip({
  segment,
  timeZone,
  hour12,
  selected,
  dragging,
  onSelect,
}: {
  readonly segment: LaneSegment;
  readonly timeZone: string;
  readonly hour12: boolean;
  readonly selected: boolean;
  readonly dragging: boolean;
  readonly onSelect: (anchor: Element) => void;
}) {
  const { entry } = segment;
  const timedDot = !entry.spansDays;
  const style = {
    gridColumn: `${segment.startColumn + 1} / ${segment.endColumn + 1}`,
    gridRow: segment.lane + 1,
  };
  const className = cn(
    "mx-0.5 h-5 items-center gap-1 px-1.5 leading-5",
    segment.continuesBefore && "ms-0 rounded-s-none",
    segment.continuesAfter && "me-0 rounded-e-none",
    entry.editable && "cursor-grab",
    dragging && "z-20 cursor-grabbing shadow-lg",
    selected && "z-10 ring-2 ring-ring",
  );
  if (timedDot) {
    return (
      <button
        type="button"
        data-entry-key={entry.key}
        onClick={(event) => onSelect(event.currentTarget)}
        className={cn(
          className,
          "flex min-w-0 cursor-pointer select-none rounded-md text-start text-foreground text-xs outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
          entry.selfResponse === "declined" && "text-muted-foreground line-through",
        )}
        style={style}
      >
        <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: entry.color }} />
        <span className="shrink-0 text-muted-foreground tabular-nums">
          {formatTime(entry.start, timeZone, hour12)}
        </span>
        <span className="truncate font-medium">{eventTitle(entry)}</span>
      </button>
    );
  }
  return (
    <EventChip
      entry={entry}
      onClick={(event) => onSelect(event.currentTarget)}
      className={className}
      style={style}
    >
      <span className="truncate font-semibold">{eventTitle(entry)}</span>
      {entry.allDay ? null : (
        <span className="shrink-0 text-muted-foreground">
          {formatTime(entry.start, timeZone, hour12)}
        </span>
      )}
    </EventChip>
  );
}

const COLLAPSED_LANES = 3;

export function AllDayRow({
  days,
  entries,
  timeZone,
  hour12,
  selectedKey,
  onSelectEntry,
  onCreate,
  onMoveEntry,
}: {
  readonly days: readonly CivilDate[];
  readonly entries: readonly CalendarEntry[];
  readonly timeZone: string;
  readonly hour12: boolean;
  readonly selectedKey: string | null;
  readonly onSelectEntry: (entry: CalendarEntry, anchor: Element) => void;
  readonly onCreate: (day: CivilDate) => void;
  readonly onMoveEntry: (entry: CalendarEntry, start: number, end: number) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const columns = days.length;
  const drag = useDayDrag({ days, columns, rows: 1, entries, timeZone, onCreate, onMoveEntry });
  const lanes = layoutLanes(entries.map(drag.preview), days);
  const laneCount = lanes.reduce((max, lane) => Math.max(max, lane.lane + 1), 0);
  const collapsible = laneCount > COLLAPSED_LANES;
  const { shown, hidden } =
    collapsible && !expanded
      ? hiddenCounts(lanes, columns, COLLAPSED_LANES)
      : { shown: lanes, hidden: Array.from({ length: columns }, () => 0) };
  const visibleLanes = collapsible && !expanded ? COLLAPSED_LANES : Math.max(laneCount, 1);

  return (
    <div className="flex border-b">
      <div className="flex w-16 shrink-0 flex-col items-end justify-start gap-0.5 pe-1 pt-1">
        <span className="pe-1 text-muted-foreground text-xs">All day</span>
        {collapsible ? (
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={expanded ? "Show fewer all-day events" : "Show all all-day events"}
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? <ChevronUpIcon /> : <ChevronDownIcon />}
          </Button>
        ) : null}
      </div>
      <div
        className="relative grid min-h-7 min-w-0 flex-1 touch-pan-y content-start gap-y-0.5 border-s py-1"
        style={{
          gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))`,
          gridTemplateRows: `repeat(${visibleLanes}, 1.25rem)`,
        }}
        {...drag.handlers}
      >
        <div className="pointer-events-none absolute inset-0 flex">
          {days.map((day) => (
            <div key={day} className="flex-1 border-border/70 border-e last:border-e-0" />
          ))}
        </div>
        {shown.map((segment) => (
          <LaneChip
            key={segment.entry.key}
            segment={segment}
            timeZone={timeZone}
            hour12={hour12}
            selected={selectedKey === segment.entry.key}
            dragging={drag.draggingKey === segment.entry.key}
            onSelect={(anchor) => {
              if (!drag.consumeDragClick()) onSelectEntry(segment.entry, anchor);
            }}
          />
        ))}
        {hidden.map((count, column) =>
          count === 0 ? null : (
            <button
              key={days[column]}
              type="button"
              data-lane-control=""
              onClick={() => setExpanded(true)}
              className="z-10 mx-0.5 h-5 truncate rounded-md px-1.5 text-start font-medium text-muted-foreground text-xs hover:bg-accent hover:text-foreground"
              style={{ gridColumn: column + 1, gridRow: COLLAPSED_LANES }}
            >
              {count} more
            </button>
          ),
        )}
      </div>
    </div>
  );
}
