import DOMPurify from "dompurify";
import { VideoIcon } from "lucide-react";

import { Button } from "../../components/ui/button";
import { cn } from "../../lib/utils";
import { findAgendaNotes } from "../granola/agendaNotes";
import { hasGranolaBridge } from "../granola/granola";
import { calendarEventRef, presentRefs } from "../links/itemRef";
import { workObject } from "../objects/workObject";
import { PantherLink, usePantherNavigate } from "../panel/pantherRouter";
import { useAddItemsToThread } from "../panel/useAddItemsToThread";
import { AddToThreadButton, HomeList } from "./HomeParts";
import { dayLabel, startsIn, type TodayEvent } from "./homeLogic";

const timeFormat = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
const longDateFormat = new Intl.DateTimeFormat("en-US", {
  weekday: "long",
  month: "long",
  day: "numeric",
  year: "numeric",
});

const IMMINENT_WINDOW_MS = 15 * 60_000;
const HTML_TAG = /<\/?[a-z][\s\S]*?>/i;

function descriptionText(description: string) {
  if (!HTML_TAG.test(description)) return description.trim();
  const html = description.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li|h\d)>/gi, "\n");
  const parsed = DOMPurify.sanitize(html, { ALLOWED_TAGS: [], RETURN_DOM_FRAGMENT: true });
  return (parsed.textContent ?? "").replace(/\n{3,}/g, "\n\n").trim();
}

function formatOrganizer(organizer: NonNullable<TodayEvent["organizer"]>) {
  if (organizer.displayName && organizer.email) {
    return `${organizer.displayName} <${organizer.email}>`;
  }
  return organizer.displayName ?? organizer.email ?? "";
}

function buildMeetingPrep(event: TodayEvent, start: Date) {
  const when = event.allDay
    ? `${longDateFormat.format(start)} (all day)`
    : `${longDateFormat.format(start)}, ${timeFormat.format(start)}${event.end ? `–${timeFormat.format(event.end)}` : ""}`;
  const ref = calendarEventRef({
    id: event.id,
    ...(event.iCalUID ? { iCalUID: event.iCalUID } : {}),
    summary: event.title,
    ...(event.url ? { htmlLink: event.url } : {}),
    ...(event.organizer ? { organizer: event.organizer } : {}),
  });
  const fields = [
    { label: "When", value: when },
    { label: "Where", value: event.location ?? "" },
    { label: "Video call", value: event.joinUrl ?? "" },
    { label: "Organizer", value: event.organizer ? formatOrganizer(event.organizer) : "" },
    {
      label: "Guests",
      value:
        event.guests.length > 0
          ? event.guests.join(", ")
          : event.attendees > 1
            ? `${event.attendees} attendees`
            : "",
    },
  ].filter((field) => field.value !== "");
  const body = event.description ? descriptionText(event.description) : "";
  const object = workObject({
    kind: "calendar-event",
    title: event.title,
    ref,
    body,
    details: {
      source: "Meeting",
      at: event.start?.toISOString(),
      link: event.url ?? undefined,
      fields,
    },
  });
  return { object, ref };
}

export function MeetingList({
  events,
  now,
  preview = false,
}: {
  readonly events: ReadonlyArray<TodayEvent>;
  readonly now: Date;
  readonly preview?: boolean;
}) {
  const addToThread = useAddItemsToThread();
  const navigate = usePantherNavigate();
  return (
    <HomeList>
      {events.map((event, index) => {
        const start = event.start ?? now;
        const ended = !event.allDay && (event.end ?? start) <= now;
        const current = !event.allDay && start <= now && !ended;
        const soon =
          !event.allDay && start > now && start.getTime() <= now.getTime() + IMMINENT_WINDOW_MS;
        const when = event.allDay
          ? "All day"
          : `${timeFormat.format(start)}${event.end ? `–${timeFormat.format(event.end)}` : ""}`;
        const meta = [
          current ? "In progress" : (soon || (preview && index === 0)) && startsIn(start, now),
          !preview && (event.organizer?.displayName || event.organizer?.email),
          !preview && event.attendees > 1 && `${event.attendees} people`,
        ].filter(Boolean);
        const title = (
          <span className="line-clamp-2 font-medium text-sm text-pretty wrap-anywhere">
            {event.title}
          </span>
        );
        const time = (
          <span
            className={cn(
              "text-xs tabular-nums",
              current || soon ? "font-medium text-info-foreground" : "text-muted-foreground",
            )}
          >
            {preview && start.toDateString() !== now.toDateString()
              ? `${dayLabel(start, now)} · `
              : null}
            {when}
          </span>
        );
        return (
          <li
            key={event.id}
            className={cn(
              "@container/event flex min-h-14 items-center gap-1.5 py-2.5 ps-1",
              preview && index > 0 && "@max-4xl/home:hidden",
              event.url && "relative transition-[background-color] hover:bg-accent/60",
              ended && "text-muted-foreground",
            )}
          >
            {!preview ? <span className="hidden w-40 shrink-0 @lg/event:block">{time}</span> : null}
            <div className="min-w-0 flex-1">
              {event.url ? (
                <a
                  href={event.url}
                  target="_blank"
                  rel="noreferrer"
                  data-home-row=""
                  className="block rounded-sm outline-ring after:absolute after:inset-0 after:rounded-md focus-visible:outline-2"
                >
                  {title}
                </a>
              ) : (
                title
              )}
              <div className="mt-0.5 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-muted-foreground text-xs">
                <span className={cn(!preview && "@lg/event:hidden")}>{time}</span>
                {meta.length ? (
                  <span
                    className={cn(
                      "line-clamp-2 wrap-anywhere",
                      (current || soon) && "text-info-foreground",
                    )}
                  >
                    {meta.join(" · ")}
                  </span>
                ) : null}
              </div>
            </div>
            {event.joinUrl && !ended ? (
              <Button
                size="compact"
                variant={current || soon ? "default" : "ghost-muted"}
                render={<a href={event.joinUrl} target="_blank" rel="noreferrer" />}
              >
                <VideoIcon className="size-4" />
                Join
              </Button>
            ) : null}
            {ended && hasGranolaBridge() ? (
              <Button
                size="compact"
                variant="ghost-muted"
                aria-label={`Find notes for ${event.title}`}
                onClick={() => {
                  void navigate({ to: "/granola", search: { agenda: findAgendaNotes(event.id) } });
                }}
              >
                Find notes
              </Button>
            ) : null}
            <AddToThreadButton
              label="Add invitation to thread"
              title={`invitation for ${event.title}`}
              onClick={(newThread) => {
                const { object, ref } = buildMeetingPrep(event, start);
                void addToThread({ objects: [object], links: presentRefs([ref]), newThread });
              }}
            />
          </li>
        );
      })}
    </HomeList>
  );
}

export function AgendaPreview({
  events,
  now,
}: {
  readonly events: ReadonlyArray<TodayEvent>;
  readonly now: Date;
}) {
  const start = events[0]?.start;
  const today = start?.toDateString() === now.toDateString();
  const imminent = start && start.getTime() <= now.getTime() + IMMINENT_WINDOW_MS;
  return (
    <section
      aria-label="Agenda"
      data-imminent={imminent || undefined}
      className={cn(
        "min-w-0",
        imminent && "@max-4xl/home:sticky @max-4xl/home:bottom-0 @max-4xl/home:bg-background",
      )}
    >
      <div
        className={cn(
          "mb-1 flex min-h-9 items-center justify-between",
          imminent && "@max-4xl/home:hidden",
        )}
      >
        <h3 className="font-semibold text-sm">Agenda</h3>
        <PantherLink
          {...(today ? { to: "/home", search: { view: "today" } } : { to: "/calendar" })}
          className="flex min-h-9 items-center rounded-sm text-info-foreground text-xs outline-ring hover:underline focus-visible:outline-2"
        >
          {today ? "View today" : "Open calendar"}
        </PantherLink>
      </div>
      <MeetingList events={events} now={now} preview />
    </section>
  );
}
