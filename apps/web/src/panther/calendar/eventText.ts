import DOMPurify from "dompurify";

import { PANTHER_BRIEF_CONTEXT_MAX_LENGTH } from "../ai/briefPrompt";
import type { BriefItem } from "../ai/briefStore";
import { escapeHtml } from "../escapeHtml";
import { calendarEventRef } from "../links/itemRef";
import { workObject, type WorkObject } from "../objects/workObject";

import type { CalendarListEntry, GoogleEvent } from "./calendarApi";
import { type CalendarEntry, conferenceLink } from "./calendarEvents";
import { addDays, formatDay, formatTime, minutesIntoDay } from "./calendarTime";

const HTML_TAG = /<\/?[a-z][\s\S]*?>/i;
const URL_PATTERN = /(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"])/g;

function linkify(root: DocumentFragment) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const texts: Text[] = [];
  while (walker.nextNode()) texts.push(walker.currentNode as Text);
  for (const text of texts) {
    const parts = text.data.split(URL_PATTERN);
    if (parts.length === 1 || text.parentElement?.closest("a")) continue;
    text.replaceWith(
      ...parts.map((part, index) => {
        if (index % 2 === 0) return part;
        const link = document.createElement("a");
        link.href = part;
        link.textContent = part;
        return link;
      }),
    );
  }
}

/** Google stores descriptions as HTML or plain text; both become safe HTML with live links. */
export function descriptionHtml(description: string) {
  const html = HTML_TAG.test(description)
    ? description
    : escapeHtml(description).replaceAll("\n", "<br>");
  const fragment = DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ["style", "img", "form", "input", "button"],
    RETURN_DOM_FRAGMENT: true,
  });
  linkify(fragment);
  for (const link of fragment.querySelectorAll("a")) {
    link.setAttribute("target", "_blank");
    link.setAttribute("rel", "noopener noreferrer");
  }
  const container = document.createElement("div");
  container.append(fragment);
  return container.innerHTML;
}

/**
 * The description editor's HTML in the form Google Calendar's own editor saves: lines split by
 * `<br>` rather than paragraphs, which Google's apps and invitation emails space out.
 */
export function editorDescription(html: string) {
  const body = new DOMParser().parseFromString(html, "text/html").body;
  for (const link of body.querySelectorAll("a")) {
    for (const name of link.getAttributeNames()) if (name !== "href") link.removeAttribute(name);
  }
  for (const parent of [body, ...body.querySelectorAll("li")]) {
    let afterParagraph = false;
    for (const child of Array.from(parent.children)) {
      const paragraph = child.tagName === "P";
      if (paragraph && afterParagraph) child.before(document.createElement("br"));
      if (paragraph) child.replaceWith(...child.childNodes);
      afterParagraph = paragraph;
    }
  }
  return body.innerHTML;
}

function htmlToText(description: string) {
  if (!HTML_TAG.test(description)) return description.trim();
  const html = description.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li|h\d)>/gi, "\n");
  const document_ = new DOMParser().parseFromString(DOMPurify.sanitize(html), "text/html");
  return (document_.body.textContent ?? "").replace(/\n{3,}/g, "\n\n").trim();
}

function whenText(entry: CalendarEntry, timeZone: string, hour12: boolean) {
  const dayOptions = { weekday: "long", month: "long", day: "numeric", year: "numeric" } as const;
  const lastDay = addDays(entry.endDay, -1);
  if (entry.allDay) {
    return lastDay === entry.startDay
      ? formatDay(entry.startDay, dayOptions)
      : `${formatDay(entry.startDay, dayOptions)} – ${formatDay(lastDay, dayOptions)}`;
  }
  const start = `${formatDay(entry.startDay, dayOptions)}, ${formatTime(entry.start, timeZone, hour12)}`;
  return lastDay === entry.startDay
    ? `${start} – ${formatTime(entry.end, timeZone, hour12)}`
    : `${start} – ${formatDay(lastDay, dayOptions)}, ${formatTime(entry.end, timeZone, hour12)}`;
}

/** Google's compact clock: `8pm`, `8:30pm` (with `padHour`, `8:00pm`), or `20:00`. */
function clock(epoch: number, timeZone: string, hour12: boolean, padHour: boolean) {
  const minutes = minutesIntoDay(epoch, timeZone);
  const hour = Math.floor(minutes / 60);
  const minute = String(minutes % 60).padStart(2, "0");
  if (!hour12) return { time: `${String(hour).padStart(2, "0")}:${minute}`, suffix: "" };
  const time = minute === "00" && !padHour ? `${hour % 12 || 12}` : `${hour % 12 || 12}:${minute}`;
  return { time, suffix: hour < 12 ? "am" : "pm" };
}

export function shortTime(epoch: number, timeZone: string, hour12: boolean) {
  const { time, suffix } = clock(epoch, timeZone, hour12, false);
  return time + suffix;
}

/** `11am – 12pm`, or `8:00 – 8:30pm` with `padHour`; one suffix when both share it. */
export function shortTimeRange(
  start: number,
  end: number,
  timeZone: string,
  hour12: boolean,
  padHour = false,
) {
  const from = clock(start, timeZone, hour12, padHour);
  const to = clock(end, timeZone, hour12, padHour);
  const fromText = from.suffix === to.suffix ? from.time : from.time + from.suffix;
  return `${fromText} – ${to.time}${to.suffix}`;
}

export function reminderLabel(minutes: number) {
  if (minutes === 0) return "At start";
  if (minutes % 10080 === 0) return `${minutes / 10080} week${minutes === 10080 ? "" : "s"} before`;
  if (minutes % 1440 === 0) return `${minutes / 1440} day${minutes === 1440 ? "" : "s"} before`;
  if (minutes % 60 === 0) return `${minutes / 60} hour${minutes === 60 ? "" : "s"} before`;
  return `${minutes} minute${minutes === 1 ? "" : "s"} before`;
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

const LISTED_GUESTS = 40;

/** Each guest with their response, such as `Ana <ana@example.com> (accepted)`. */
function guestLines(event: GoogleEvent) {
  const attendees = (event.attendees ?? []).filter((attendee) => !attendee.resource);
  const lines = attendees
    .slice(0, LISTED_GUESTS)
    .map(
      (attendee) =>
        `${person(attendee)} (${RESPONSE_LABELS[attendee.responseStatus ?? "needsAction"]})`,
    );
  return attendees.length > LISTED_GUESTS
    ? [...lines, `and ${attendees.length - LISTED_GUESTS} more`]
    : lines;
}

// The event as plain text: when, where, who and the description, kept under `maxLength`.
function eventContext(
  entry: CalendarEntry,
  timeZone: string,
  hour12: boolean,
  recurrence: string | null,
  maxLength: number,
) {
  const { event } = entry;
  const lines = [
    `Title: ${event.summary ?? "(No title)"}`,
    `When: ${whenText(entry, timeZone, hour12)} (${timeZone})`,
  ];
  if (recurrence !== null) lines.push(`Repeats: ${recurrence}`);
  if (event.location) lines.push(`Location: ${event.location}`);
  const link = conferenceLink(event);
  if (link !== null) lines.push(`Video call: ${link}`);
  if (event.organizer) lines.push(`Organizer: ${person(event.organizer)}`);
  const guests = guestLines(event);
  if (guests.length > 0) lines.push("Guests:", ...guests.map((guest) => `- ${guest}`));
  if (event.htmlLink) lines.push(`Google Calendar: ${event.htmlLink}`);
  const header = lines.join("\n");
  const description = event.description ? htmlToText(event.description) : "";
  if (description === "") return header;
  const room = maxLength - header.length - 40;
  const body =
    description.length > room ? `${description.slice(0, Math.max(room, 0))}…` : description;
  return `${header}\n\nDescription:\n${body}`;
}

/** What "Prep with my agent" asks; the meeting itself rides along as an object. */
export const PREP_REQUEST =
  "Help me prepare for this meeting. Pull in relevant context from my email, CRM, tickets and recent sessions, then give me a short brief: who is attending and their context, what is likely to come up, open questions and follow-ups I owe, and a suggested agenda.";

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

/**
 * The event as a session carries it: its facts as fields, the organizer as author, and the
 * description as body. It is read when the session starts, so it can name the series' rule.
 */
export function calendarEventObject(
  entry: CalendarEntry,
  options: {
    readonly timeZone: string;
    readonly hour12: boolean;
    /** The calendar the event is on; it names the source unless it is the primary one. */
    readonly calendar?: CalendarListEntry | undefined;
    /** The series' rule in words, once loaded. */
    readonly recurrence?: string | null | undefined;
  },
): WorkObject {
  const { event } = entry;
  const { timeZone, hour12, calendar } = options;
  const fields = [
    { label: "When", value: `${whenText(entry, timeZone, hour12)} (${timeZone})` },
    { label: "Repeats", value: options.recurrence ?? "" },
    { label: "Where", value: event.location ?? "" },
    { label: "Video call", value: conferenceLink(event) ?? "" },
    { label: "Organizer", value: event.organizer ? person(event.organizer) : "" },
    { label: "Guests", value: guestLines(event).join(", ") },
  ].filter((field) => field.value !== "");
  return workObject({
    kind: "calendar-event",
    title: event.summary?.trim() || "(No title)",
    ref: calendarEventRef(event),
    body: event.description ? htmlToText(event.description) : "",
    details: {
      source:
        calendar && !calendar.primary ? (calendar.summaryOverride ?? calendar.summary) : "Meeting",
      // An all-day event has no time of its own; When already names the day.
      at: entry.allDay ? undefined : new Date(entry.start).toISOString(),
      link: event.htmlLink,
      fields,
    },
  });
}
