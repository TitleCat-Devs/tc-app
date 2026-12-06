import type { CalendarEntry, DaySegment } from "./calendarEvents";
import { type CivilDate, daysBetween } from "./calendarTime";

interface PlacedSegment extends DaySegment {
  /** Fraction of the column width before the event. */
  readonly left: number;
  /** Fraction of the column width the event covers. */
  readonly width: number;
}

const MIN_LAYOUT_MINUTES = 20;

/**
 * Lays out one day's timed events Google-style: events that overlap (directly or through a chain)
 * share the width in columns, and each event widens into free columns to its right. Short events
 * occupy at least `MIN_LAYOUT_MINUTES` so their labels do not collide.
 */
export function layoutDay(segments: readonly DaySegment[]): PlacedSegment[] {
  const sorted = segments
    .map((segment) => ({
      segment,
      top: segment.startMinute,
      bottom: Math.max(segment.endMinute, segment.startMinute + MIN_LAYOUT_MINUTES),
    }))
    .toSorted(
      (a, b) =>
        a.top - b.top ||
        b.bottom - a.bottom ||
        a.segment.entry.key.localeCompare(b.segment.entry.key),
    );

  const placed: PlacedSegment[] = [];
  let cluster: Array<(typeof sorted)[number] & { column: number }> = [];
  let columnEnds: number[] = [];
  let clusterBottom = -1;

  const flush = () => {
    const columns = columnEnds.length;
    for (const item of cluster) {
      let span = 1;
      while (
        item.column + span < columns &&
        !cluster.some(
          (other) =>
            other.column === item.column + span &&
            other.top < item.bottom &&
            item.top < other.bottom,
        )
      ) {
        span++;
      }
      placed.push({ ...item.segment, left: item.column / columns, width: span / columns });
    }
    cluster = [];
    columnEnds = [];
  };

  for (const item of sorted) {
    if (item.top >= clusterBottom) flush();
    let column = columnEnds.findIndex((end) => end <= item.top);
    if (column === -1) {
      column = columnEnds.length;
      columnEnds.push(item.bottom);
    } else {
      columnEnds[column] = item.bottom;
    }
    cluster.push({ ...item, column });
    clusterBottom = cluster.length === 1 ? item.bottom : Math.max(clusterBottom, item.bottom);
  }
  flush();
  return placed;
}

export interface LaneSegment {
  readonly entry: CalendarEntry;
  /** First column the bar covers. */
  readonly startColumn: number;
  /** Column after the last one the bar covers. */
  readonly endColumn: number;
  readonly lane: number;
  readonly continuesBefore: boolean;
  readonly continuesAfter: boolean;
}

/**
 * Stacks events across a row of consecutive `days` (a week, or the all-day row) into lanes so no
 * two bars in a lane overlap. Longer events take the top lanes, then earlier ones.
 */
export function layoutLanes(
  entries: readonly CalendarEntry[],
  days: readonly CivilDate[],
): LaneSegment[] {
  const first = days[0];
  if (first === undefined) return [];
  const columns = days.length;
  const candidates = entries
    .map((entry) => {
      const startColumn = daysBetween(first, entry.startDay);
      const endColumn = daysBetween(first, entry.endDay);
      return {
        entry,
        startColumn: Math.max(0, startColumn),
        endColumn: Math.min(columns, endColumn),
        continuesBefore: startColumn < 0,
        continuesAfter: endColumn > columns,
        length: endColumn - startColumn,
      };
    })
    .filter((item) => item.endColumn > item.startColumn)
    .toSorted(
      (a, b) =>
        a.startColumn - b.startColumn ||
        b.length - a.length ||
        Number(b.entry.allDay) - Number(a.entry.allDay) ||
        a.entry.start - b.entry.start ||
        a.entry.key.localeCompare(b.entry.key),
    );

  const lanes: boolean[][] = [];
  return candidates.map(({ length: _length, ...item }) => {
    let lane = 0;
    for (; ; lane++) {
      const used = (lanes[lane] ??= []);
      let free = true;
      for (let column = item.startColumn; column < item.endColumn; column++) {
        if (used[column]) {
          free = false;
          break;
        }
      }
      if (free) {
        for (let column = item.startColumn; column < item.endColumn; column++) used[column] = true;
        break;
      }
    }
    return { ...item, lane };
  });
}

/** Lanes shown per day when only `visibleLanes` fit, and how many events each day hides. */
export function hiddenCounts(
  segments: readonly LaneSegment[],
  columns: number,
  visibleLanes: number,
) {
  const totals = Array.from({ length: columns }, () => 0);
  for (const segment of segments) {
    for (let column = segment.startColumn; column < segment.endColumn; column++) totals[column]!++;
  }
  const limit = (column: number) =>
    totals[column]! > visibleLanes ? Math.max(visibleLanes - 1, 0) : visibleLanes;
  const hidden = Array.from({ length: columns }, () => 0);
  const shown: LaneSegment[] = [];
  for (const segment of segments) {
    let fits = true;
    for (let column = segment.startColumn; column < segment.endColumn; column++) {
      if (segment.lane >= limit(column)) fits = false;
    }
    if (fits) {
      shown.push(segment);
    } else {
      for (let column = segment.startColumn; column < segment.endColumn; column++)
        hidden[column]!++;
    }
  }
  return { shown, hidden };
}

const WORKDAY_START_MINUTE = 8 * 60;

/**
 * Where the time grid opens: 8 AM, unless the first event of the range starts earlier or below
 * the fold, then an hour before it. `firstStart` is minutes from midnight; `viewport` is how many
 * minutes of the grid fit on screen.
 */
export function initialScrollMinute(firstStart: number | null, viewport: number) {
  const latest = Math.max(0, 24 * 60 - viewport);
  if (
    firstStart === null ||
    (firstStart >= WORKDAY_START_MINUTE && firstStart + 30 <= WORKDAY_START_MINUTE + viewport)
  ) {
    return Math.min(WORKDAY_START_MINUTE, latest);
  }
  return Math.min(Math.max(0, firstStart - 60), latest);
}
