import type { EventAttendee, EventReminder, GoogleEvent } from "./calendarApi";
import {
  type CivilDate,
  addDays,
  daysBetween,
  epochToCivilDate,
  formatClock,
  minutesIntoDay,
  parseClock,
  zonedTimeToEpoch,
} from "./calendarTime";
import { NO_REPEAT, type Repeat, buildRule, parseRepeat } from "./recurrence";

interface DraftAttendee {
  readonly email: string;
  readonly optional: boolean;
  /** The attendee as Google returned it, so saving keeps their response and comment. */
  readonly original?: EventAttendee;
}

export interface EventDraft {
  readonly calendarId: string;
  readonly summary: string;
  readonly allDay: boolean;
  readonly startDate: CivilDate;
  /** `HH:MM` on the wall clock of `timeZone`. */
  readonly startTime: string;
  /** For all-day events, the last day (inclusive), as Google Calendar's form shows it. */
  readonly endDate: CivilDate;
  readonly endTime: string;
  readonly timeZone: string;
  readonly repeat: Repeat;
  /** The event's recurrence lines, kept verbatim while the repeat choice is unchanged. */
  readonly recurrence: readonly string[] | null;
  readonly location: string;
  readonly description: string;
  readonly attendees: readonly DraftAttendee[];
  readonly meet: boolean;
  readonly useDefaultReminders: boolean;
  readonly reminders: readonly EventReminder[];
  readonly visibility: "default" | "public" | "private" | "confidential";
  readonly transparency: "opaque" | "transparent";
  readonly guestsCanModify: boolean;
  readonly guestsCanInviteOthers: boolean;
  readonly guestsCanSeeOtherGuests: boolean;
}

interface NewDraftInput {
  readonly calendarId: string;
  readonly timeZone: string;
  readonly allDay: boolean;
  readonly start: number;
  readonly end: number;
}

export function newDraft({ calendarId, timeZone, allDay, start, end }: NewDraftInput): EventDraft {
  const startDate = epochToCivilDate(start, timeZone);
  const lastDate = epochToCivilDate(Math.max(start, end - 1), timeZone);
  return {
    calendarId,
    summary: "",
    allDay,
    startDate,
    startTime: formatClock(minutesIntoDay(start, timeZone)),
    endDate: allDay ? lastDate : epochToCivilDate(end, timeZone),
    endTime: formatClock(minutesIntoDay(end, timeZone)),
    timeZone,
    repeat: NO_REPEAT,
    recurrence: null,
    location: "",
    description: "",
    attendees: [],
    meet: false,
    useDefaultReminders: true,
    reminders: [],
    visibility: "default",
    transparency: allDay ? "transparent" : "opaque",
    guestsCanModify: false,
    guestsCanInviteOthers: true,
    guestsCanSeeOtherGuests: true,
  };
}

function timedParts(value: string | undefined, timeZone: string) {
  const epoch = Date.parse(value ?? "");
  return {
    date: epochToCivilDate(epoch, timeZone),
    time: formatClock(minutesIntoDay(epoch, timeZone)),
  };
}

/** The form for an existing event. `recurrence` is the series' rule when `event` is an occurrence. */
export function draftFromEvent(
  calendarId: string,
  event: GoogleEvent,
  fallbackTimeZone: string,
  recurrence: readonly string[] | undefined = event.recurrence,
): EventDraft {
  const allDay = event.start.date !== undefined;
  const timeZone = event.start.timeZone ?? fallbackTimeZone;
  const start = allDay
    ? { date: event.start.date ?? "", time: "09:00" }
    : timedParts(event.start.dateTime, timeZone);
  const end = allDay
    ? { date: addDays(event.end.date ?? addDays(start.date, 1), -1), time: "10:00" }
    : timedParts(event.end.dateTime, event.end.timeZone ?? timeZone);
  return {
    calendarId,
    summary: event.summary ?? "",
    allDay,
    startDate: start.date,
    startTime: start.time,
    endDate: end.date < start.date ? start.date : end.date,
    endTime: end.time,
    timeZone,
    repeat: parseRepeat(recurrence, start.date),
    recurrence: recurrence ?? null,
    location: event.location ?? "",
    description: event.description ?? "",
    attendees: (event.attendees ?? []).flatMap((attendee) =>
      attendee.email
        ? [{ email: attendee.email, optional: attendee.optional === true, original: attendee }]
        : [],
    ),
    meet: event.conferenceData !== undefined || event.hangoutLink !== undefined,
    useDefaultReminders: event.reminders?.useDefault ?? true,
    reminders: event.reminders?.overrides ?? [],
    visibility: event.visibility ?? "default",
    transparency: event.transparency ?? "opaque",
    guestsCanModify: event.guestsCanModify ?? false,
    guestsCanInviteOthers: event.guestsCanInviteOthers ?? true,
    guestsCanSeeOtherGuests: event.guestsCanSeeOtherGuests ?? true,
  };
}

export function draftStart(draft: EventDraft) {
  return draft.allDay
    ? zonedTimeToEpoch(draft.startDate, 0, draft.timeZone)
    : zonedTimeToEpoch(draft.startDate, parseClock(draft.startTime), draft.timeZone);
}

export function draftEnd(draft: EventDraft) {
  return draft.allDay
    ? zonedTimeToEpoch(addDays(draft.endDate, 1), 0, draft.timeZone)
    : zonedTimeToEpoch(draft.endDate, parseClock(draft.endTime), draft.timeZone);
}

export function draftError(draft: EventDraft) {
  if (draft.allDay ? draft.endDate < draft.startDate : draftEnd(draft) < draftStart(draft)) {
    return "The event ends before it starts.";
  }
  return null;
}

/** Moves the start, keeping the event's length, as Google Calendar's form does. */
export function withStart(draft: EventDraft, startDate: CivilDate, startTime: string): EventDraft {
  if (draft.allDay) {
    const length = daysBetween(draft.startDate, draft.endDate);
    return { ...draft, startDate, endDate: addDays(startDate, length) };
  }
  const duration = draftEnd(draft) - draftStart(draft);
  const moved = { ...draft, startDate, startTime };
  const end = draftStart(moved) + Math.max(duration, 0);
  return {
    ...moved,
    endDate: epochToCivilDate(end, draft.timeZone),
    endTime: formatClock(minutesIntoDay(end, draft.timeZone)),
  };
}

/** The reminders the event fires: its own, or the calendar's defaults. */
export function draftReminders(draft: EventDraft, defaults: readonly EventReminder[]) {
  return draft.useDefaultReminders ? defaults : draft.reminders;
}

/** Any edit to the shown reminders replaces the calendar's defaults, as in Google Calendar. */
export function withReminders(draft: EventDraft, reminders: readonly EventReminder[]): EventDraft {
  return { ...draft, useDefaultReminders: false, reminders };
}

function recurrenceLines(draft: EventDraft) {
  if (draft.repeat.kind === "custom") return draft.recurrence ?? [];
  const rule = buildRule(draft.repeat, draft.startDate, draft.allDay);
  return rule === null ? [] : [rule];
}

function attendeeBody({ email, optional, original }: DraftAttendee): EventAttendee {
  const { optional: _optional, ...rest } = original ?? {};
  return { ...rest, email, ...(optional ? { optional: true } : {}) };
}

/** The event resource for `draft`, without conference data. */
export function draftToBody(draft: EventDraft) {
  const start = draftStart(draft);
  const end = draftEnd(draft);
  return {
    summary: draft.summary.trim(),
    location: draft.location.trim(),
    description: draft.description,
    start: draft.allDay
      ? { date: draft.startDate }
      : { dateTime: new Date(start).toISOString(), timeZone: draft.timeZone },
    end: draft.allDay
      ? { date: addDays(draft.endDate, 1) }
      : { dateTime: new Date(Math.max(end, start)).toISOString(), timeZone: draft.timeZone },
    recurrence: recurrenceLines(draft),
    attendees: draft.attendees.map(attendeeBody),
    reminders: draft.useDefaultReminders
      ? { useDefault: true }
      : { useDefault: false, overrides: draft.reminders },
    visibility: draft.visibility,
    transparency: draft.transparency,
    guestsCanModify: draft.guestsCanModify,
    guestsCanInviteOthers: draft.guestsCanInviteOthers,
    guestsCanSeeOtherGuests: draft.guestsCanSeeOtherGuests,
  };
}

type EventBody = ReturnType<typeof draftToBody>;

/** Only the fields the form changed, so a save never rewrites what the user did not touch. */
export function draftPatch(original: EventDraft, next: EventDraft): Partial<EventBody> {
  const before = draftToBody(original);
  const after = draftToBody(next);
  const patch: Record<string, unknown> = {};
  for (const key of Object.keys(after) as Array<keyof EventBody>) {
    if (JSON.stringify(before[key]) !== JSON.stringify(after[key])) patch[key] = after[key];
  }
  if ("start" in patch || "end" in patch || "recurrence" in patch) {
    patch.start = after.start;
    patch.end = after.end;
  }
  return patch as Partial<EventBody>;
}

export function conferenceChange(original: EventDraft | null, next: EventDraft, requestId: string) {
  const had = original?.meet ?? false;
  if (next.meet && !had) {
    return {
      conferenceData: {
        createRequest: { requestId, conferenceSolutionKey: { type: "hangoutsMeet" } },
      },
    };
  }
  if (!next.meet && had) return { conferenceData: null };
  return null;
}

/**
 * Applies an edit made on one occurrence to the whole series: the occurrence's shift in start
 * time moves the series' first occurrence by the same amount.
 */
export function rebaseOnSeries(
  next: EventDraft,
  occurrence: EventDraft,
  series: EventDraft,
): EventDraft {
  if (next.allDay) {
    const startDate = addDays(series.startDate, daysBetween(occurrence.startDate, next.startDate));
    return {
      ...next,
      startDate,
      endDate: addDays(startDate, daysBetween(next.startDate, next.endDate)),
    };
  }
  const start = draftStart(series) + (draftStart(next) - draftStart(occurrence));
  const end = start + (draftEnd(next) - draftStart(next));
  return {
    ...next,
    startDate: epochToCivilDate(start, next.timeZone),
    startTime: formatClock(minutesIntoDay(start, next.timeZone)),
    endDate: epochToCivilDate(end, next.timeZone),
    endTime: formatClock(minutesIntoDay(end, next.timeZone)),
  };
}
