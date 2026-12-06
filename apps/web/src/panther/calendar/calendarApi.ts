import { workspaceRequest } from "../titlecat/workspaceApi";

export interface EventDateTime {
  readonly date?: string;
  readonly dateTime?: string;
  readonly timeZone?: string;
}

export type ResponseStatus = "needsAction" | "declined" | "tentative" | "accepted";

export interface EventAttendee {
  readonly email?: string;
  readonly displayName?: string;
  readonly responseStatus?: ResponseStatus;
  readonly optional?: boolean;
  readonly organizer?: boolean;
  readonly self?: boolean;
  readonly resource?: boolean;
  readonly comment?: string;
}

export interface EventReminder {
  readonly method: "email" | "popup";
  readonly minutes: number;
}

export interface ConferenceData {
  readonly entryPoints?: ReadonlyArray<{
    readonly entryPointType?: "video" | "phone" | "sip" | "more";
    readonly uri?: string;
    readonly label?: string;
  }>;
  readonly conferenceSolution?: { readonly name?: string; readonly iconUri?: string };
  readonly createRequest?: {
    readonly requestId: string;
    readonly conferenceSolutionKey: { readonly type: string };
    readonly status?: { readonly statusCode?: string };
  };
}

export interface GoogleEvent {
  readonly id: string;
  readonly status?: "confirmed" | "tentative" | "cancelled";
  readonly htmlLink?: string;
  readonly summary?: string;
  readonly description?: string;
  readonly location?: string;
  readonly colorId?: string;
  readonly start: EventDateTime;
  readonly end: EventDateTime;
  readonly endTimeUnspecified?: boolean;
  readonly recurrence?: readonly string[];
  readonly recurringEventId?: string;
  readonly originalStartTime?: EventDateTime;
  readonly transparency?: "opaque" | "transparent";
  readonly visibility?: "default" | "public" | "private" | "confidential";
  readonly organizer?: {
    readonly email?: string;
    readonly displayName?: string;
    readonly self?: boolean;
  };
  readonly creator?: {
    readonly email?: string;
    readonly displayName?: string;
    readonly self?: boolean;
  };
  readonly attendees?: readonly EventAttendee[];
  readonly attendeesOmitted?: boolean;
  readonly guestsCanModify?: boolean;
  readonly hangoutLink?: string;
  readonly conferenceData?: ConferenceData;
  readonly reminders?: {
    readonly useDefault: boolean;
    readonly overrides?: readonly EventReminder[];
  };
  readonly attachments?: ReadonlyArray<{
    readonly fileUrl: string;
    readonly title?: string;
    readonly iconLink?: string;
    readonly mimeType?: string;
  }>;
  readonly eventType?: string;
  readonly locked?: boolean;
  readonly privateCopy?: boolean;
}

export interface CalendarListEntry {
  readonly id: string;
  readonly summary: string;
  readonly summaryOverride?: string;
  readonly backgroundColor?: string;
  readonly foregroundColor?: string;
  readonly selected?: boolean;
  readonly primary?: boolean;
  readonly hidden?: boolean;
  readonly accessRole: "freeBusyReader" | "reader" | "writer" | "owner";
  readonly timeZone?: string;
  readonly defaultReminders?: readonly EventReminder[];
}

export interface CalendarSettings {
  readonly timeZone: string | null;
  readonly weekStart: number;
  readonly hour12: boolean;
  readonly defaultEventLength: number;
}

export interface CalendarColors {
  readonly event: Readonly<
    Record<string, { readonly background: string; readonly foreground: string }>
  >;
}

export type SendUpdates = "all" | "externalOnly" | "none";

const calendarPath = (calendarId: string) =>
  `/calendar/v3/calendars/${encodeURIComponent(calendarId)}`;
const eventPath = (calendarId: string, eventId: string) =>
  `${calendarPath(calendarId)}/events/${encodeURIComponent(eventId)}`;

interface Page<A> {
  readonly items?: readonly A[];
  readonly nextPageToken?: string;
}

export async function listCalendars(signal?: AbortSignal) {
  const calendars: CalendarListEntry[] = [];
  let pageToken: string | undefined;
  do {
    const page: Page<CalendarListEntry> = await workspaceRequest({
      service: "calendar",
      path: "/calendar/v3/users/me/calendarList",
      query: { maxResults: 250, ...(pageToken === undefined ? {} : { pageToken }) },
      ...(signal === undefined ? {} : { signal }),
    });
    calendars.push(...(page.items ?? []));
    pageToken = page.nextPageToken;
  } while (pageToken !== undefined);
  return calendars.filter((calendar) => calendar.hidden !== true);
}

export async function fetchSettings(signal?: AbortSignal): Promise<CalendarSettings> {
  const page: Page<{ readonly id: string; readonly value: string }> = await workspaceRequest({
    service: "calendar",
    path: "/calendar/v3/users/me/settings",
    ...(signal === undefined ? {} : { signal }),
  });
  const values = new Map((page.items ?? []).map((item) => [item.id, item.value]));
  return {
    timeZone: values.get("timezone") ?? null,
    weekStart: Number(values.get("weekStart") ?? 0) || 0,
    hour12: values.get("format24HourTime") !== "true",
    defaultEventLength: Number(values.get("defaultEventLength") ?? 60) || 60,
  };
}

export function fetchColors(signal?: AbortSignal) {
  return workspaceRequest<CalendarColors>({
    service: "calendar",
    path: "/calendar/v3/colors",
    ...(signal === undefined ? {} : { signal }),
  });
}

export function setCalendarSelected(calendarId: string, selected: boolean) {
  return workspaceRequest<CalendarListEntry>({
    service: "calendar",
    method: "PATCH",
    path: `/calendar/v3/users/me/calendarList/${encodeURIComponent(calendarId)}`,
    body: { selected },
  });
}

export async function listEvents(
  calendarId: string,
  timeMin: number,
  timeMax: number,
  signal?: AbortSignal,
) {
  const events: GoogleEvent[] = [];
  let pageToken: string | undefined;
  do {
    const page: Page<GoogleEvent> = await workspaceRequest({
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
      ...(signal === undefined ? {} : { signal }),
    });
    events.push(...(page.items ?? []).filter((event) => event.status !== "cancelled"));
    pageToken = page.nextPageToken;
  } while (pageToken !== undefined);
  return events;
}

export function getEvent(calendarId: string, eventId: string, signal?: AbortSignal) {
  return workspaceRequest<GoogleEvent>({
    service: "calendar",
    path: eventPath(calendarId, eventId),
    ...(signal === undefined ? {} : { signal }),
  });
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

export function insertEvent(calendarId: string, body: object, options: WriteOptions = {}) {
  return workspaceRequest<GoogleEvent>({
    service: "calendar",
    method: "POST",
    path: `${calendarPath(calendarId)}/events`,
    query: writeQuery(options),
    body,
  });
}

export function patchEvent(
  calendarId: string,
  eventId: string,
  body: object,
  options: WriteOptions = {},
) {
  return workspaceRequest<GoogleEvent>({
    service: "calendar",
    method: "PATCH",
    path: eventPath(calendarId, eventId),
    query: writeQuery(options),
    body,
  });
}

export function moveEvent(calendarId: string, eventId: string, destination: string) {
  return workspaceRequest<GoogleEvent>({
    service: "calendar",
    method: "POST",
    path: `${eventPath(calendarId, eventId)}/move`,
    query: { destination },
  });
}

export async function deleteEvent(calendarId: string, eventId: string, sendUpdates?: SendUpdates) {
  await workspaceRequest<unknown>({
    service: "calendar",
    method: "DELETE",
    path: eventPath(calendarId, eventId),
    ...(sendUpdates === undefined ? {} : { query: { sendUpdates } }),
  });
}

export function quickAddEvent(calendarId: string, text: string) {
  return workspaceRequest<GoogleEvent>({
    service: "calendar",
    method: "POST",
    path: `${calendarPath(calendarId)}/events/quickAdd`,
    query: { text },
  });
}

export interface ContactSuggestion {
  readonly email: string;
  readonly name: string | null;
}

interface PeopleSearch {
  readonly results?: ReadonlyArray<{
    readonly person?: {
      readonly names?: ReadonlyArray<{ readonly displayName?: string }>;
      readonly emailAddresses?: ReadonlyArray<{ readonly value?: string }>;
    };
  }>;
}

function suggestionsFrom(search: PeopleSearch): ContactSuggestion[] {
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
    workspaceRequest<PeopleSearch>({
      service: "contacts",
      path,
      query: { query, readMask: "names,emailAddresses", pageSize: 10 },
      signal,
    })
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
