import * as Schema from "effect/Schema";

import { workspaceRequest } from "../titlecat/workspaceApi";

const optionalString = Schema.optionalKey(Schema.String);
const optionalBoolean = Schema.optionalKey(Schema.Boolean);

const EventDateTime = Schema.Struct({
  date: optionalString,
  dateTime: optionalString,
  timeZone: optionalString,
});

const ResponseStatus = Schema.Literals(["needsAction", "declined", "tentative", "accepted"]);
export type ResponseStatus = typeof ResponseStatus.Type;

const EventAttendee = Schema.Struct({
  email: optionalString,
  displayName: optionalString,
  responseStatus: Schema.optionalKey(ResponseStatus),
  optional: optionalBoolean,
  organizer: optionalBoolean,
  self: optionalBoolean,
  resource: optionalBoolean,
  comment: optionalString,
});
export type EventAttendee = typeof EventAttendee.Type;

const EventReminder = Schema.Struct({
  method: Schema.Literals(["email", "popup"]),
  minutes: Schema.Number,
});
export type EventReminder = typeof EventReminder.Type;

const ConferenceData = Schema.Struct({
  entryPoints: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        entryPointType: Schema.optionalKey(Schema.Literals(["video", "phone", "sip", "more"])),
        uri: optionalString,
        label: optionalString,
        pin: optionalString,
        regionCode: optionalString,
      }),
    ),
  ),
  conferenceSolution: Schema.optionalKey(Schema.Struct({ name: optionalString })),
  createRequest: Schema.optionalKey(
    Schema.Struct({
      requestId: Schema.String,
      conferenceSolutionKey: Schema.Struct({ type: Schema.String }),
      status: Schema.optionalKey(Schema.Struct({ statusCode: optionalString })),
    }),
  ),
});

const EventPerson = Schema.Struct({
  email: optionalString,
  displayName: optionalString,
  self: optionalBoolean,
});

const GoogleEvent = Schema.Struct({
  id: Schema.String,
  status: Schema.optionalKey(Schema.Literals(["confirmed", "tentative", "cancelled"])),
  htmlLink: optionalString,
  summary: optionalString,
  description: optionalString,
  location: optionalString,
  colorId: optionalString,
  start: EventDateTime,
  end: EventDateTime,
  recurrence: Schema.optionalKey(Schema.Array(Schema.String)),
  recurringEventId: optionalString,
  /** The same for every guest's copy, unlike `id`. */
  iCalUID: optionalString,
  originalStartTime: Schema.optionalKey(EventDateTime),
  transparency: Schema.optionalKey(Schema.Literals(["opaque", "transparent"])),
  visibility: Schema.optionalKey(Schema.Literals(["default", "public", "private", "confidential"])),
  organizer: Schema.optionalKey(EventPerson),
  creator: Schema.optionalKey(EventPerson),
  attendees: Schema.optionalKey(Schema.Array(EventAttendee)),
  attendeesOmitted: optionalBoolean,
  guestsCanModify: optionalBoolean,
  guestsCanInviteOthers: optionalBoolean,
  guestsCanSeeOtherGuests: optionalBoolean,
  hangoutLink: optionalString,
  conferenceData: Schema.optionalKey(ConferenceData),
  reminders: Schema.optionalKey(
    Schema.Struct({
      useDefault: Schema.Boolean,
      overrides: Schema.optionalKey(Schema.Array(EventReminder)),
    }),
  ),
  attachments: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        fileUrl: Schema.String,
        title: optionalString,
        iconLink: optionalString,
        mimeType: optionalString,
      }),
    ),
  ),
  eventType: optionalString,
  locked: optionalBoolean,
  privateCopy: optionalBoolean,
});
export type GoogleEvent = typeof GoogleEvent.Type;

const CalendarListEntry = Schema.Struct({
  id: Schema.String,
  summary: Schema.String,
  summaryOverride: optionalString,
  backgroundColor: optionalString,
  selected: optionalBoolean,
  primary: optionalBoolean,
  hidden: optionalBoolean,
  accessRole: Schema.Literals(["freeBusyReader", "reader", "writer", "owner"]),
  timeZone: optionalString,
  defaultReminders: Schema.optionalKey(Schema.Array(EventReminder)),
});
export type CalendarListEntry = typeof CalendarListEntry.Type;

export interface CalendarSettings {
  readonly timeZone: string | null;
  readonly weekStart: number;
  readonly hour12: boolean;
  readonly defaultEventLength: number;
}

const CalendarColors = Schema.Struct({
  event: Schema.Record(
    Schema.String,
    Schema.Struct({ background: Schema.String, foreground: Schema.String }),
  ),
});
export type CalendarColors = typeof CalendarColors.Type;

export type SendUpdates = "all" | "externalOnly" | "none";

const calendarPath = (calendarId: string) =>
  `/calendar/v3/calendars/${encodeURIComponent(calendarId)}`;
const eventPath = (calendarId: string, eventId: string) =>
  `${calendarPath(calendarId)}/events/${encodeURIComponent(eventId)}`;

const Page = <A>(item: Schema.Codec<A>) =>
  Schema.Struct({ items: Schema.optionalKey(Schema.Array(item)), nextPageToken: optionalString });
const CalendarListPage = Page(CalendarListEntry);
const SettingsPage = Page(Schema.Struct({ id: Schema.String, value: Schema.String }));
const EventPage = Page(GoogleEvent);

export async function listCalendars() {
  const calendars: CalendarListEntry[] = [];
  let pageToken: string | undefined;
  do {
    const page = await workspaceRequest(
      {
        service: "calendar",
        path: "/calendar/v3/users/me/calendarList",
        query: { maxResults: 250, ...(pageToken === undefined ? {} : { pageToken }) },
      },
      CalendarListPage,
    );
    calendars.push(...(page.items ?? []));
    pageToken = page.nextPageToken;
  } while (pageToken !== undefined);
  return calendars.filter((calendar) => calendar.hidden !== true);
}

export async function fetchSettings(): Promise<CalendarSettings> {
  const page = await workspaceRequest(
    { service: "calendar", path: "/calendar/v3/users/me/settings" },
    SettingsPage,
  );
  const values = new Map((page.items ?? []).map((item) => [item.id, item.value]));
  return {
    timeZone: values.get("timezone") ?? null,
    weekStart: Number(values.get("weekStart") ?? 0) || 0,
    hour12: values.get("format24HourTime") !== "true",
    defaultEventLength: Number(values.get("defaultEventLength") ?? 60) || 60,
  };
}

export function fetchColors() {
  return workspaceRequest({ service: "calendar", path: "/calendar/v3/colors" }, CalendarColors);
}

export function setCalendarSelected(calendarId: string, selected: boolean) {
  return workspaceRequest(
    {
      service: "calendar",
      method: "PATCH",
      path: `/calendar/v3/users/me/calendarList/${encodeURIComponent(calendarId)}`,
      body: { selected },
    },
    CalendarListEntry,
  );
}

export async function listEvents(calendarId: string, timeMin: number, timeMax: number) {
  const events: GoogleEvent[] = [];
  let pageToken: string | undefined;
  do {
    const page = await workspaceRequest(
      {
        service: "calendar",
        path: `${calendarPath(calendarId)}/events`,
        query: {
          timeMin: new Date(timeMin).toISOString(),
          timeMax: new Date(timeMax).toISOString(),
          singleEvents: true,
          orderBy: "startTime",
          maxResults: 250,
          ...(pageToken === undefined ? {} : { pageToken }),
        },
      },
      EventPage,
    );
    events.push(...(page.items ?? []).filter((event) => event.status !== "cancelled"));
    pageToken = page.nextPageToken;
  } while (pageToken !== undefined);
  return events;
}

export function getEvent(calendarId: string, eventId: string, signal?: AbortSignal) {
  return workspaceRequest(
    {
      service: "calendar",
      path: eventPath(calendarId, eventId),
      ...(signal === undefined ? {} : { signal }),
    },
    GoogleEvent,
  );
}

interface WriteOptions {
  readonly sendUpdates?: SendUpdates;
  readonly conference?: boolean;
}

function writeQuery({ sendUpdates, conference }: WriteOptions) {
  return {
    ...(sendUpdates === undefined ? {} : { sendUpdates }),
    ...(conference ? { conferenceDataVersion: 1 } : {}),
    supportsAttachments: true,
  };
}

export function insertEvent(calendarId: string, body: object, options: WriteOptions) {
  return workspaceRequest(
    {
      service: "calendar",
      method: "POST",
      path: `${calendarPath(calendarId)}/events`,
      query: writeQuery(options),
      body,
    },
    GoogleEvent,
  );
}

export function patchEvent(
  calendarId: string,
  eventId: string,
  body: object,
  options: WriteOptions,
) {
  return workspaceRequest(
    {
      service: "calendar",
      method: "PATCH",
      path: eventPath(calendarId, eventId),
      query: writeQuery(options),
      body,
    },
    GoogleEvent,
  );
}

export function moveEvent(calendarId: string, eventId: string, destination: string) {
  return workspaceRequest(
    {
      service: "calendar",
      method: "POST",
      path: `${eventPath(calendarId, eventId)}/move`,
      query: { destination },
    },
    GoogleEvent,
  );
}

export async function deleteEvent(calendarId: string, eventId: string, sendUpdates?: SendUpdates) {
  await workspaceRequest({
    service: "calendar",
    method: "DELETE",
    path: eventPath(calendarId, eventId),
    ...(sendUpdates === undefined ? {} : { query: { sendUpdates } }),
  });
}

export function quickAddEvent(calendarId: string, text: string) {
  return workspaceRequest(
    {
      service: "calendar",
      method: "POST",
      path: `${calendarPath(calendarId)}/events/quickAdd`,
      query: { text },
    },
    GoogleEvent,
  );
}

export interface ContactSuggestion {
  readonly email: string;
  readonly name: string | null;
}

const PeopleSearch = Schema.Struct({
  results: Schema.optionalKey(
    Schema.Array(
      Schema.Struct({
        person: Schema.optionalKey(
          Schema.Struct({
            names: Schema.optionalKey(Schema.Array(Schema.Struct({ displayName: optionalString }))),
            emailAddresses: Schema.optionalKey(
              Schema.Array(Schema.Struct({ value: optionalString })),
            ),
          }),
        ),
      }),
    ),
  ),
});

function suggestionsFrom(search: typeof PeopleSearch.Type): ContactSuggestion[] {
  return (search.results ?? []).flatMap(({ person }) =>
    (person?.emailAddresses ?? []).flatMap((address) =>
      address.value
        ? [{ email: address.value, name: person?.names?.[0]?.displayName ?? null }]
        : [],
    ),
  );
}

/** Saved contacts and people the employee has emailed, deduplicated by address. */
export async function searchContacts(query: string, signal: AbortSignal) {
  const search = (path: string) =>
    workspaceRequest(
      {
        service: "contacts",
        path,
        query: { query, readMask: "names,emailAddresses", pageSize: 10 },
        signal,
      },
      PeopleSearch,
    )
      .then(suggestionsFrom)
      .catch((error: unknown) => {
        if (signal.aborted) throw error;
        return [];
      });
  const [contacts, others] = await Promise.all([
    search("/v1/people:searchContacts"),
    search("/v1/otherContacts:search"),
  ]);
  const seen = new Set<string>();
  return [...contacts, ...others].filter((suggestion) => {
    const key = suggestion.email.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

let contactsWarmedUp = false;

/** People API search caches lazily; an empty query first makes the next real search complete. */
export function warmUpContactSearch() {
  if (contactsWarmedUp) return;
  contactsWarmedUp = true;
  for (const path of ["/v1/people:searchContacts", "/v1/otherContacts:search"]) {
    void workspaceRequest({
      service: "contacts",
      path,
      query: { query: "", readMask: "names,emailAddresses" },
    }).catch(() => undefined);
  }
}
