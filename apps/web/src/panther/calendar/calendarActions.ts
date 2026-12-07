import {
  type GoogleEvent,
  type ResponseStatus,
  type SendUpdates,
  deleteEvent,
  getEvent,
  insertEvent,
  moveEvent,
  patchEvent,
  quickAddEvent,
} from "./calendarApi";
import { type CalendarEntry, conferenceLink, entryKey } from "./calendarEvents";
import type { CalendarStore } from "./calendarStore";
import {
  type EventDraft,
  conferenceChange,
  draftFromEvent,
  draftPatch,
  draftToBody,
  rebaseOnSeries,
} from "./eventForm";
import { endSeriesBefore } from "./recurrence";

export type ChangeScope = "this" | "following" | "all";

interface SaveRequest {
  /** The event being edited; absent for a new event. */
  readonly entry?: CalendarEntry;
  /** The series an occurrence belongs to, when `entry` is one. */
  readonly series?: GoogleEvent | null;
  readonly original: EventDraft | null;
  readonly next: EventDraft;
  readonly scope: ChangeScope;
  readonly sendUpdates: SendUpdates;
}

let optimisticIds = 0;

function sameInstant(a: GoogleEvent["start"] | undefined, b: GoogleEvent["start"] | undefined) {
  if (a?.date !== undefined || b?.date !== undefined) return a?.date === b?.date;
  return Date.parse(a?.dateTime ?? "") === Date.parse(b?.dateTime ?? "");
}

/** Loads the series of a recurring occurrence, or null for one-off events. */
export function loadSeries(entry: CalendarEntry) {
  const seriesId = entry.event.recurringEventId;
  return seriesId === undefined ? Promise.resolve(null) : getEvent(entry.calendarId, seriesId);
}

function copiedConference(series: GoogleEvent) {
  if (series.conferenceData === undefined) return null;
  const { createRequest: _createRequest, ...conference } = series.conferenceData;
  return { conferenceData: conference };
}

function newRequestId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
}

/**
 * Adds Google Meet to a saved one-off event right away, so the editor can show the real link.
 * Google only creates a Meet link while saving an event. Guests hear about it with the next save.
 */
export async function addMeetNow(store: CalendarStore, entry: CalendarEntry) {
  const body = {
    conferenceData: {
      createRequest: { requestId: newRequestId(), conferenceSolutionKey: { type: "hangoutsMeet" } },
    },
  };
  const result = await store.mutate(
    entry.key,
    { calendarId: entry.calendarId, event: entry.event },
    async () => ({
      calendarId: entry.calendarId,
      event: await patchEvent(entry.calendarId, entry.event.id, body, {
        sendUpdates: "none",
        conference: true,
      }),
    }),
    "Couldn't add Google Meet",
  );
  return result === null ? null : conferenceLink(result.event);
}

export async function saveDraft(store: CalendarStore, request: SaveRequest) {
  const { entry, original, next, scope, sendUpdates } = request;
  const requestId = newRequestId();

  if (entry === undefined || original === null) {
    const conference = conferenceChange(null, next, requestId);
    const body = { ...draftToBody(next), ...conference };
    const temporary = `optimistic-${++optimisticIds}`;
    const placeholder: GoogleEvent = {
      id: temporary,
      summary: body.summary,
      location: body.location,
      start: body.start,
      end: body.end,
      attendees: body.attendees,
    };
    return store.mutate(
      entryKey(next.calendarId, temporary),
      { calendarId: next.calendarId, event: placeholder },
      async () => ({
        calendarId: next.calendarId,
        event: await insertEvent(next.calendarId, body, {
          sendUpdates,
          conference: conference !== null,
        }),
      }),
      "Couldn't create the event",
    );
  }

  const series = request.series ?? null;
  const conference = conferenceChange(original, next, requestId);

  if (series === null || scope === "this") {
    const changed = draftPatch(original, next);
    const { recurrence: _recurrence, ...occurrenceChanges } = changed;
    const patch = series === null ? changed : occurrenceChanges;
    const moving = next.calendarId !== entry.calendarId;
    const changes = { ...patch, ...conference };
    const optimistic = {
      ...entry.event,
      ...patch,
      ...(conference === null ? {} : { conferenceData: entry.event.conferenceData }),
    } as GoogleEvent;
    return store.mutate(
      entry.key,
      { calendarId: next.calendarId, event: optimistic },
      async () => {
        let event = entry.event;
        if (Object.keys(changes).length > 0) {
          event = await patchEvent(entry.calendarId, entry.event.id, changes, {
            sendUpdates,
            conference: conference !== null,
          });
        }
        if (moving) event = await moveEvent(entry.calendarId, event.id, next.calendarId);
        return { calendarId: next.calendarId, event };
      },
      "Couldn't save the event",
    );
  }

  const seriesDraft = draftFromEvent(entry.calendarId, series, next.timeZone);
  const occurrenceStart = entry.event.originalStartTime ?? entry.event.start;
  const firstOccurrence = sameInstant(occurrenceStart, series.start);

  if (scope === "all" || firstOccurrence) {
    const changed = draftPatch(original, next);
    const rebased = draftToBody(rebaseOnSeries(next, original, seriesDraft));
    const patch: Record<string, unknown> = { ...changed };
    for (const key of ["start", "end", "recurrence"] as const) {
      if (key in changed) patch[key] = rebased[key];
    }
    // A preset rule names the start's weekday or date, so moving the series rewrites it too.
    if ("start" in changed && next.repeat.kind !== "none" && next.repeat.kind !== "custom") {
      patch.recurrence = rebased.recurrence;
    }
    return store.runSeriesChange(async () => {
      await patchEvent(
        entry.calendarId,
        series.id,
        { ...patch, ...conference },
        {
          sendUpdates,
          conference: conference !== null,
        },
      );
      if (next.calendarId !== entry.calendarId) {
        await moveEvent(entry.calendarId, series.id, next.calendarId);
      }
    }, "Couldn't save the series");
  }

  return store.runSeriesChange(async () => {
    await patchEvent(
      entry.calendarId,
      series.id,
      { recurrence: endSeriesBefore(series.recurrence ?? [], occurrenceStart) },
      { sendUpdates },
    );
    const keepConference = next.meet && original.meet ? copiedConference(series) : conference;
    await insertEvent(
      next.calendarId,
      { ...draftToBody(next), ...keepConference },
      { sendUpdates, conference: keepConference !== null },
    );
  }, "Couldn't split the series");
}

export async function removeEvent(
  store: CalendarStore,
  entry: CalendarEntry,
  scope: ChangeScope,
  sendUpdates: SendUpdates,
) {
  const seriesId = entry.event.recurringEventId;
  if (seriesId === undefined || scope === "this") {
    return store.mutate(
      entry.key,
      null,
      async () => {
        await deleteEvent(entry.calendarId, entry.event.id, sendUpdates);
        return null;
      },
      "Couldn't delete the event",
    );
  }
  return store.runSeriesChange(async () => {
    const series = await getEvent(entry.calendarId, seriesId);
    const occurrenceStart = entry.event.originalStartTime ?? entry.event.start;
    if (scope === "all" || sameInstant(occurrenceStart, series.start)) {
      await deleteEvent(entry.calendarId, seriesId, sendUpdates);
      return;
    }
    await patchEvent(
      entry.calendarId,
      seriesId,
      { recurrence: endSeriesBefore(series.recurrence ?? [], occurrenceStart) },
      { sendUpdates },
    );
  }, "Couldn't delete the events");
}

export async function respondToEvent(
  store: CalendarStore,
  entry: CalendarEntry,
  response: ResponseStatus,
  scope: "this" | "all",
) {
  const attendees = entry.event.attendees ?? [];
  const updated = attendees.map((attendee) =>
    attendee.self ? { ...attendee, responseStatus: response } : attendee,
  );
  const body = entry.event.attendeesOmitted
    ? { attendeesOmitted: true, attendees: updated.filter((attendee) => attendee.self) }
    : { attendees: updated };
  const seriesId = entry.event.recurringEventId;
  if (scope === "all" && seriesId !== undefined) {
    return store.runSeriesChange(
      () => patchEvent(entry.calendarId, seriesId, body, { sendUpdates: "all" }),
      "Couldn't send your response",
    );
  }
  return store.mutate(
    entry.key,
    { calendarId: entry.calendarId, event: { ...entry.event, attendees: updated } },
    async () => ({
      calendarId: entry.calendarId,
      event: await patchEvent(entry.calendarId, entry.event.id, body, { sendUpdates: "all" }),
    }),
    "Couldn't send your response",
  );
}

export async function quickAdd(store: CalendarStore, calendarId: string, text: string) {
  const event = await quickAddEvent(calendarId, text);
  store.insertFetched(calendarId, event);
  return event;
}
