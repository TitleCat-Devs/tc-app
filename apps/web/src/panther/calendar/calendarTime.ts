/** A calendar date with no time or zone, as `YYYY-MM-DD` (Google's all-day `date` format). */
export type CivilDate = string;

export type CalendarView = "day" | "week" | "month" | "agenda";

export const MINUTES_PER_DAY = 1440;
const MS_PER_MINUTE = 60_000;
const MS_PER_DAY = 86_400_000;
const AGENDA_DAYS = 30;

const pad = (value: number, length = 2) => String(value).padStart(length, "0");

function civilDate(year: number, month: number, day: number): CivilDate {
  const date = new Date(Date.UTC(year, month - 1, day));
  return `${pad(date.getUTCFullYear(), 4)}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

export function parseCivilDate(day: CivilDate) {
  const [year = 1970, month = 1, date = 1] = day.split("-").map(Number);
  return { year, month, day: date };
}

function civilToUtcMs(day: CivilDate) {
  const parts = parseCivilDate(day);
  return Date.UTC(parts.year, parts.month - 1, parts.day);
}

export function addDays(day: CivilDate, amount: number): CivilDate {
  const parts = parseCivilDate(day);
  return civilDate(parts.year, parts.month, parts.day + amount);
}

export function addMonths(day: CivilDate, amount: number): CivilDate {
  const parts = parseCivilDate(day);
  const target = new Date(Date.UTC(parts.year, parts.month - 1 + amount, 1));
  const lastDay = new Date(
    Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0),
  ).getUTCDate();
  return civilDate(target.getUTCFullYear(), target.getUTCMonth() + 1, Math.min(parts.day, lastDay));
}

export function daysBetween(from: CivilDate, to: CivilDate) {
  return Math.round((civilToUtcMs(to) - civilToUtcMs(from)) / MS_PER_DAY);
}

/** 0 = Sunday … 6 = Saturday. */
export function dayOfWeek(day: CivilDate) {
  return new Date(civilToUtcMs(day)).getUTCDay();
}

function startOfWeek(day: CivilDate, weekStart: number): CivilDate {
  return addDays(day, -((dayOfWeek(day) - weekStart + 7) % 7));
}

function startOfMonth(day: CivilDate): CivilDate {
  const parts = parseCivilDate(day);
  return civilDate(parts.year, parts.month, 1);
}

const partsFormatters = new Map<string, Intl.DateTimeFormat>();

function partsFormatter(timeZone: string) {
  let formatter = partsFormatters.get(timeZone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat("en-US", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    partsFormatters.set(timeZone, formatter);
  }
  return formatter;
}

/** Wall-clock fields of `epoch` in `timeZone`. */
function zonedParts(epoch: number, timeZone: string) {
  const fields: Record<string, number> = {};
  for (const part of partsFormatter(timeZone).formatToParts(epoch)) {
    if (part.type !== "literal") fields[part.type] = Number(part.value);
  }
  return {
    year: fields.year ?? 1970,
    month: fields.month ?? 1,
    day: fields.day ?? 1,
    hour: fields.hour ?? 0,
    minute: fields.minute ?? 0,
    second: fields.second ?? 0,
  };
}

/** Minutes `timeZone` is ahead of UTC at `epoch`. */
function zoneOffsetMinutes(epoch: number, timeZone: string) {
  const parts = zonedParts(epoch, timeZone);
  const asUtc = Date.UTC(
    parts.year,
    parts.month - 1,
    parts.day,
    parts.hour,
    parts.minute,
    parts.second,
  );
  return Math.round((asUtc - Math.floor(epoch / 1000) * 1000) / MS_PER_MINUTE);
}

/**
 * The instant at `minutes` past midnight of `day` on the wall clock of `timeZone`. A time skipped
 * by a DST jump resolves to the same distance past the jump, as Google Calendar does.
 */
export function zonedTimeToEpoch(day: CivilDate, minutes: number, timeZone: string) {
  const wall = civilToUtcMs(day) + minutes * MS_PER_MINUTE;
  const firstOffset = zoneOffsetMinutes(wall, timeZone);
  const guess = wall - firstOffset * MS_PER_MINUTE;
  const secondOffset = zoneOffsetMinutes(guess, timeZone);
  if (secondOffset === firstOffset) return guess;
  const corrected = wall - secondOffset * MS_PER_MINUTE;
  return zoneOffsetMinutes(corrected, timeZone) === secondOffset ? corrected : guess;
}

export function epochToCivilDate(epoch: number, timeZone: string): CivilDate {
  const parts = zonedParts(epoch, timeZone);
  return civilDate(parts.year, parts.month, parts.day);
}

/** Minutes since local midnight of `epoch` in `timeZone`. */
export function minutesIntoDay(epoch: number, timeZone: string) {
  const parts = zonedParts(epoch, timeZone);
  return parts.hour * 60 + parts.minute;
}

export function startOfDayEpoch(day: CivilDate, timeZone: string) {
  return zonedTimeToEpoch(day, 0, timeZone);
}

export interface VisibleRange {
  /** First visible day. */
  readonly start: CivilDate;
  /** Day after the last visible day. */
  readonly end: CivilDate;
}

export function visibleRange(view: CalendarView, anchor: CivilDate, weekStart: number) {
  switch (view) {
    case "day":
      return { start: anchor, end: addDays(anchor, 1) };
    case "week": {
      const start = startOfWeek(anchor, weekStart);
      return { start, end: addDays(start, 7) };
    }
    case "month": {
      const start = startOfWeek(startOfMonth(anchor), weekStart);
      const nextMonth = addMonths(startOfMonth(anchor), 1);
      const lastWeek = startOfWeek(addDays(nextMonth, -1), weekStart);
      return { start, end: addDays(lastWeek, 7) };
    }
    case "agenda":
      return { start: anchor, end: addDays(anchor, AGENDA_DAYS) };
  }
}

export function shiftAnchor(view: CalendarView, anchor: CivilDate, direction: 1 | -1) {
  switch (view) {
    case "day":
      return addDays(anchor, direction);
    case "week":
      return addDays(anchor, 7 * direction);
    case "month":
      return addMonths(anchor, direction);
    case "agenda":
      return addDays(anchor, AGENDA_DAYS * direction);
  }
}

export function daysInRange(range: VisibleRange): CivilDate[] {
  const days: CivilDate[] = [];
  for (let day = range.start; day < range.end; day = addDays(day, 1)) days.push(day);
  return days;
}

/** Splits `days` into rows of seven. */
export function weeksOf(days: readonly CivilDate[]): CivilDate[][] {
  const weeks: CivilDate[][] = [];
  for (let index = 0; index < days.length; index += 7) weeks.push(days.slice(index, index + 7));
  return weeks;
}

export function snapMinutes(minutes: number, step = 15) {
  return Math.round(minutes / step) * step;
}

/** `HH:MM` for a minute count. */
export function formatClock(minutes: number) {
  return `${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}`;
}

export function parseClock(value: string) {
  const [hours = 0, minutes = 0] = value.split(":").map(Number);
  return hours * 60 + minutes;
}

export function browserTimeZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** Local `Date` at midnight of `day`, for date pickers that work in the browser's zone. */
export function civilDateToLocalDate(day: CivilDate) {
  const parts = parseCivilDate(day);
  return new Date(parts.year, parts.month - 1, parts.day);
}

export function localDateToCivilDate(date: Date): CivilDate {
  return civilDate(date.getFullYear(), date.getMonth() + 1, date.getDate());
}

const displayFormatters = new Map<string, Intl.DateTimeFormat>();

function displayFormatter(key: string, options: Intl.DateTimeFormatOptions) {
  let formatter = displayFormatters.get(key);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat(undefined, options);
    displayFormatters.set(key, formatter);
  }
  return formatter;
}

/** Formats a civil date; the UTC zone keeps the date from shifting. */
export function formatDay(day: CivilDate, options: Intl.DateTimeFormatOptions) {
  return displayFormatter(`day:${JSON.stringify(options)}`, { ...options, timeZone: "UTC" }).format(
    civilToUtcMs(day),
  );
}

export function formatTime(epoch: number, timeZone: string, hour12: boolean) {
  return displayFormatter(`time:${timeZone}:${hour12}`, {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
    hour12,
  }).format(epoch);
}

export function formatHour(hour: number, hour12: boolean) {
  if (!hour12) return `${pad(hour)}:00`;
  const suffix = hour < 12 ? "AM" : "PM";
  return `${hour % 12 === 0 ? 12 : hour % 12} ${suffix}`;
}

export function zoneAbbreviation(epoch: number, timeZone: string) {
  const parts = displayFormatter(`zone:${timeZone}`, {
    timeZone,
    timeZoneName: "short",
  }).formatToParts(epoch);
  return parts.find((part) => part.type === "timeZoneName")?.value ?? timeZone;
}

export function rangeTitle(view: CalendarView, range: VisibleRange, anchor: CivilDate) {
  if (view === "day") {
    return formatDay(anchor, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
  }
  if (view === "month") return formatDay(anchor, { month: "long", year: "numeric" });
  const last = addDays(range.end, -1);
  const first = parseCivilDate(range.start);
  const final = parseCivilDate(last);
  if (first.year !== final.year) {
    return `${formatDay(range.start, { month: "short", year: "numeric" })} – ${formatDay(last, { month: "short", year: "numeric" })}`;
  }
  if (first.month !== final.month) {
    return `${formatDay(range.start, { month: "short" })} – ${formatDay(last, { month: "short", year: "numeric" })}`;
  }
  return formatDay(range.start, { month: "long", year: "numeric" });
}

export function supportedTimeZones(): readonly string[] {
  return Intl.supportedValuesOf("timeZone");
}
