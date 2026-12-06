import DOMPurify from "dompurify";

import { PANTHER_BRIEF_CONTEXT_MAX_LENGTH } from "@t3tools/contracts";
import { PROMPT_LINK_MAX_PROMPT_LENGTH } from "@t3tools/shared/promptLinks";

import type { BriefItem } from "../ai/briefStore";

import type { GoogleEvent } from "./calendarApi";
import { type CalendarEntry, conferenceLink } from "./calendarEvents";
import { addDays, formatDay, formatTime } from "./calendarTime";

const HTML_TAG = /<\/?[a-z][\s\S]*?>/i;
const URL_PATTERN = /(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"])/g;

function escapeHtml(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

/** Google stores descriptions as HTML or plain text; both become safe HTML with live links. */
export function descriptionHtml(description: string) {
  const html = HTML_TAG.test(description)
    ? description
    : escapeHtml(description).replace(URL_PATTERN, '<a href="$1">$1</a>').replaceAll("\n", "<br>");
  const fragment = DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ["style", "img", "form", "input", "button"],
    RETURN_DOM_FRAGMENT: true,
  });
  for (const link of fragment.querySelectorAll("a")) {
    link.setAttribute("target", "_blank");
    link.setAttribute("rel", "noopener noreferrer");
  }
  const container = document.createElement("div");
  container.append(fragment);
  return container.innerHTML;
}

function htmlToText(description: string) {
  if (!HTML_TAG.test(description)) return description.trim();
  const html = description.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li|h\d)>/gi, "\n");
  const document_ = new DOMParser().parseFromString(DOMPurify.sanitize(html), "text/html");
  return (document_.body.textContent ?? "").replace(/\n{3,}/g, "\n\n").trim();
}

export function whenText(entry: CalendarEntry, timeZone: string, hour12: boolean) {
  const dayOptions = { weekday: "long", month: "long", day: "numeric", year: "numeric" } as const;
  if (entry.allDay) {
    const last = addDays(entry.endDay, -1);
    return last === entry.startDay
      ? formatDay(entry.startDay, dayOptions)
      : `${formatDay(entry.startDay, dayOptions)} – ${formatDay(last, dayOptions)}`;
  }
  const start = `${formatDay(entry.startDay, dayOptions)}, ${formatTime(entry.start, timeZone, hour12)}`;
  const lastDay = addDays(entry.endDay, -1);
  return lastDay === entry.startDay
    ? `${start} – ${formatTime(entry.end, timeZone, hour12)}`
    : `${start} – ${formatDay(lastDay, dayOptions)}, ${formatTime(entry.end, timeZone, hour12)}`;
}

const RESPONSE_LABELS = {
  accepted: "accepted",
  declined: "declined",
  tentative: "maybe",
  needsAction: "no response",
} as const;

function person(attendee: { readonly email?: string; readonly displayName?: string }) {
  return attendee.displayName
    ? `${attendee.displayName} <${attendee.email ?? ""}>`
    : (attendee.email ?? "");
}

// The event as plain text: when, where, who and the description, kept under `maxLength`.
function eventContext(
  entry: CalendarEntry,
  timeZone: string,
  hour12: boolean,
  recurrence: string | null,
  maxLength: number,
) {
  const event: GoogleEvent = entry.event;
  const lines = [
    `Title: ${event.summary ?? "(No title)"}`,
    `When: ${whenText(entry, timeZone, hour12)} (${timeZone})`,
  ];
  if (recurrence !== null) lines.push(`Repeats: ${recurrence}`);
  if (event.location) lines.push(`Location: ${event.location}`);
  const link = conferenceLink(event);
  if (link !== null) lines.push(`Video call: ${link}`);
  if (event.organizer) lines.push(`Organizer: ${person(event.organizer)}`);
  const attendees = (event.attendees ?? []).filter((attendee) => !attendee.resource);
  if (attendees.length > 0) {
    lines.push("Guests:");
    for (const attendee of attendees.slice(0, 40)) {
      lines.push(
        `- ${person(attendee)} (${RESPONSE_LABELS[attendee.responseStatus ?? "needsAction"]})`,
      );
    }
    if (attendees.length > 40) lines.push(`- and ${attendees.length - 40} more`);
  }
  if (event.htmlLink) lines.push(`Google Calendar: ${event.htmlLink}`);
  const header = lines.join("\n");
  const description = event.description ? htmlToText(event.description) : "";
  if (description === "") return header;
  const room = maxLength - header.length - 40;
  const body =
    description.length > room ? `${description.slice(0, Math.max(room, 0))}…` : description;
  return `${header}\n\nDescription:\n${body}`;
}

const PREP_INSTRUCTIONS =
  "Help me prepare for this meeting. Pull in relevant context from my email, CRM, tickets and recent sessions, then give me a short brief: who is attending and their context, what is likely to come up, open questions and follow-ups I owe, and a suggested agenda.";

/** The first message of a "Prep with my agent" thread, kept under the deep link's length limit. */
export function prepPrompt(
  entry: CalendarEntry,
  timeZone: string,
  hour12: boolean,
  recurrence: string | null,
) {
  const room = PROMPT_LINK_MAX_PROMPT_LENGTH - PREP_INSTRUCTIONS.length - 2;
  return `${PREP_INSTRUCTIONS}\n\n${eventContext(entry, timeZone, hour12, recurrence, room)}`;
}

/**
 * The event as a meeting prep brief and ask item. The series rule loads after the event opens,
 * so it stays out: adding it would change the content and start a second brief.
 */
export function eventBriefItem(entry: CalendarEntry, timeZone: string, hour12: boolean): BriefItem {
  return {
    id: `calendar:${entry.key}`,
    kind: "calendar-event",
    title: entry.event.summary ?? "(No title)",
    context: eventContext(entry, timeZone, hour12, null, PANTHER_BRIEF_CONTEXT_MAX_LENGTH),
  };
}
