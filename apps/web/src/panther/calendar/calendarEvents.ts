import type { CalendarColors, CalendarListEntry, GoogleEvent, ResponseStatus } from "./calendarApi";
import {
  type CivilDate,
  addDays,
  epochToCivilDate,
  minutesIntoDay,
  startOfDayEpoch,
} from "./calendarTime";

const FALLBACK_COLOR = "#168dd8";
const ONE_DAY_MS = 86_400_000;

/** A Google event placed on the display timezone's calendar. */
export interface CalendarEntry {
  readonly key: string;
  readonly calendarId: string;
  readonly event: GoogleEvent;
  readonly color: string;
  readonly allDay: boolean;
  /** Shown in the all-day row: all-day events and timed events of a day or longer. */
  readonly spansDays: boolean;
  readonly start: number;
  readonly end: number;
  readonly startDay: CivilDate;
  /** Day after the last day the event covers. */
  readonly endDay: CivilDate;
  readonly editable: boolean;
  readonly selfResponse: ResponseStatus | null;
  /** From a calendar shared as free/busy only, so Google sends the time and nothing else. */
  readonly freeBusy: boolean;
}

export const entryKey = (calendarId: string, eventId: string) => `${calendarId}\u0000${eventId}`;

function eventColor(
  event: GoogleEvent,
  calendar: CalendarListEntry | undefined,
  colors: CalendarColors | null,
) {
  const eventColor = event.colorId === undefined ? undefined : colors?.event[event.colorId];
  return eventColor?.background ?? calendar?.backgroundColor ?? FALLBACK_COLOR;
}

function canEditEvent(event: GoogleEvent, calendar: CalendarListEntry | undefined) {
  if (calendar?.accessRole !== "owner" && calendar?.accessRole !== "writer") return false;
  if (event.eventType === "birthday" || event.eventType === "fromGmail") return false;
  if (event.locked === true || event.privateCopy === true) return false;
  // Google omits `self` when false, so only an explicit organizer from elsewhere blocks edits.
  return (
    event.organizer === undefined || event.organizer.self === true || event.guestsCanModify === true
  );
}

export function normalizeEvent(
  calendarId: string,
  event: GoogleEvent,
  calendar: CalendarListEntry | undefined,
  colors: CalendarColors | null,
  timeZone: string,
): CalendarEntry {
  const allDay = event.start.date !== undefined;
  let start: number;
  let end: number;
  let startDay: CivilDate;
  let endDay: CivilDate;
  if (allDay) {
    startDay = event.start.date ?? "1970-01-01";
    endDay = event.end.date ?? addDays(startDay, 1);
    if (endDay <= startDay) endDay = addDays(startDay, 1);
    start = startOfDayEpoch(startDay, timeZone);
    end = startOfDayEpoch(endDay, timeZone);
  } else {
    start = Date.parse(event.start.dateTime ?? "");
    end = Date.parse(event.end.dateTime ?? "");
    if (!(end > start)) end = start;
    startDay = epochToCivilDate(start, timeZone);
    const lastInstant = end > start ? end - 1 : end;
    endDay = addDays(epochToCivilDate(lastInstant, timeZone), 1);
  }
  return {
    key: entryKey(calendarId, event.id),
    calendarId,
    event,
    color: eventColor(event, calendar, colors),
    allDay,
    spansDays: allDay || end - start >= ONE_DAY_MS,
    start,
    end,
    startDay,
    endDay,
    editable: canEditEvent(event, calendar),
    selfResponse: event.attendees?.find((attendee) => attendee.self)?.responseStatus ?? null,
    freeBusy: calendar?.accessRole === "freeBusyReader",
  };
}

export function compareEntries(a: CalendarEntry, b: CalendarEntry) {
  return (
    a.start - b.start ||
    b.end - a.end ||
    (a.event.summary ?? "").localeCompare(b.event.summary ?? "") ||
    a.key.localeCompare(b.key)
  );
}

/** The part of a timed entry inside `day`, in minutes from that day's midnight. */
export interface DaySegment {
  readonly entry: CalendarEntry;
  readonly startMinute: number;
  readonly endMinute: number;
}

export function daySegments(
  entries: readonly CalendarEntry[],
  day: CivilDate,
  timeZone: string,
): DaySegment[] {
  const dayStart = startOfDayEpoch(day, timeZone);
  const dayEnd = startOfDayEpoch(addDays(day, 1), timeZone);
  const dayLength = Math.round((dayEnd - dayStart) / 60_000);
  const segments: DaySegment[] = [];
  for (const entry of entries) {
    if (entry.spansDays) continue;
    const zeroLength = entry.end === entry.start;
    if (entry.start >= dayEnd || (zeroLength ? entry.start < dayStart : entry.end <= dayStart)) {
      continue;
    }
    const startMinute = entry.start <= dayStart ? 0 : minutesIntoDay(entry.start, timeZone);
    const endMinute = entry.end >= dayEnd ? dayLength : minutesIntoDay(entry.end, timeZone);
    segments.push({
      entry,
      startMinute: Math.min(startMinute, 1440),
      endMinute: Math.min(Math.max(endMinute, startMinute), 1440),
    });
  }
  return segments;
}

/** Response of the signed-in employee, ignoring events they organise. */
export function invitationResponse(event: GoogleEvent) {
  const self = event.attendees?.find((attendee) => attendee.self);
  if (self === undefined || self.organizer === true || event.organizer?.self === true) return null;
  return self.responseStatus ?? "needsAction";
}

export function conferenceLink(event: GoogleEvent) {
  const video = event.conferenceData?.entryPoints?.find(
    (entry) => entry.entryPointType === "video",
  );
  return video?.uri ?? event.hangoutLink ?? null;
}

export function hasOtherGuests(event: GoogleEvent) {
  return (event.attendees ?? []).some((attendee) => attendee.self !== true);
}
