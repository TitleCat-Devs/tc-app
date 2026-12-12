import type { GranolaNoteRow } from "@t3tools/contracts";

import { randomUUID } from "../../lib/utils";
import { localDate } from "../crm/crmModel";
import { CALENDAR_KEY, type GoogleResult } from "../home/homeData";
import type { CalendarEvent } from "../home/homeLogic";
import { onTitlecatSessionReset } from "../titlecat/titlecatSession";
import { useSharedTitlecatData } from "../useTitlecatQuery";

// Several threads can have different meetings open. Only opaque handles enter panel history.
const eventIds = new Map<string, string>();
onTitlecatSessionReset(() => eventIds.clear());

export function findAgendaNotes(eventId: string) {
  const key = randomUUID();
  eventIds.set(key, eventId);
  if (eventIds.size > 50) eventIds.delete(eventIds.keys().next().value!);
  return key;
}

export function useAgendaMeeting(key: string) {
  const calendar = useSharedTitlecatData<GoogleResult<ReadonlyArray<CalendarEvent>>>(CALENDAR_KEY);
  const eventId = eventIds.get(key);
  if (!calendar?.connected || !eventId) return null;
  const event = calendar.data.find((item) => item.id === eventId);
  if (!event?.start?.dateTime || event.status === "cancelled") return null;
  const start = new Date(event.start.dateTime);
  if (Number.isNaN(start.getTime())) return null;
  const end = event.end?.dateTime ? new Date(event.end.dateTime) : start;
  return {
    title: event.summary?.trim() || "(No title)",
    start,
    after: localDate(0, start),
    before: localDate(0, end > start ? end : start),
  };
}

export type AgendaMeeting = ReturnType<typeof useAgendaMeeting>;

/** Granola can rename an invitation. Keep the day's other notes available without disclosing the invite. */
export function orderAgendaNotes(notes: GranolaNoteRow[], meeting: AgendaMeeting) {
  if (!meeting) return notes;
  const title = meeting.title.toLowerCase();
  const matches = (note: GranolaNoteRow) => Number(note.title.trim().toLowerCase() === title);
  const gap = (note: GranolaNoteRow) =>
    Math.abs(Date.parse(note.meetingAt) - meeting.start.getTime());
  return notes.toSorted((a, b) => matches(b) - matches(a) || gap(a) - gap(b));
}
