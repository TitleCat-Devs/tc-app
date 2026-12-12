import DOMPurify from "dompurify";
import { CalendarClockIcon, VideoIcon } from "lucide-react";

import { Button } from "../../components/ui/button";
import { cn } from "../../lib/utils";
import { findAgendaNotes } from "../granola/agendaNotes";
import { hasGranolaBridge } from "../granola/granola";
import { calendarEventRef, presentRefs } from "../links/itemRef";
import { workObject } from "../objects/workObject";
import { PantherLink, usePantherNavigate } from "../panel/pantherRouter";
import { useAddItemsToThread } from "../panel/useAddItemsToThread";
import { AddToThreadButton, HomeList } from "./HomeParts";
import { HomeSection } from "./HomeSection";
import { dayLabel, startsIn, type TodayEvent } from "./homeLogic";

const timeFormat = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
const longDateFormat = new Intl.DateTimeFormat("en-US", {
  weekday: "long",
  month: "long",
  day: "numeric",
  year: "numeric",
});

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
      {events.map((event) => {
        const start = event.start ?? now;
        const ended = !event.allDay && (event.end ?? start) <= now;
        const current = !event.allDay && start <= now && !ended;
        const when = event.allDay
          ? "All day"
          : `${timeFormat.format(start)}${event.end ? `–${timeFormat.format(event.end)}` : ""}`;
        const meta = [
          preview && dayLabel(start, now),
          when,
          current ? "In progress" : preview && startsIn(start, now),
          event.attendees > 1 && `${event.attendees} people`,
        ].filter(Boolean);
        return (
          <li
            key={event.id}
            className="@container/event flex items-center gap-2 px-3 py-3 @md:px-4"
          >
            <CalendarClockIcon
              aria-hidden
              className="me-1 hidden size-4 shrink-0 text-muted-foreground @sm/event:block"
            />
            <div className="min-w-0 flex-1">
              <p
                className={cn(
                  "line-clamp-2 font-medium text-sm text-pretty wrap-anywhere",
                  ended && "text-muted-foreground",
                )}
              >
                {event.url ? (
                  <a
                    href={event.url}
                    target="_blank"
                    rel="noreferrer"
                    data-home-row=""
                    className="rounded-sm outline-ring hover:underline"
                  >
                    {event.title}
                  </a>
                ) : (
                  event.title
                )}
              </p>
              <p
                className={cn(
                  "mt-0.5 text-xs tabular-nums",
                  current ? "text-info-foreground" : "text-muted-foreground",
                )}
              >
                {meta.join(" · ")}
              </p>
            </div>
            {event.joinUrl && !ended ? (
              <Button
                size="sm"
                variant={current ? "default" : "outline"}
                render={<a href={event.joinUrl} target="_blank" rel="noreferrer" />}
              >
                <VideoIcon />
                Join
              </Button>
            ) : null}
            {ended && hasGranolaBridge() ? (
              <Button
                size="sm"
                variant="outline"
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

export function NextUpCard({ event, now }: { readonly event: TodayEvent; readonly now: Date }) {
  const today = event.start?.toDateString() === now.toDateString();
  return (
    <HomeSection
      title="Next meeting"
      action={
        <Button
          size="xs"
          variant="ghost-muted"
          render={
            today ? (
              <PantherLink to="/home" search={{ view: "today" }} />
            ) : (
              <PantherLink to="/calendar" />
            )
          }
        >
          {today ? "View today" : "Open calendar"}
        </Button>
      }
    >
      <MeetingList events={[event]} now={now} preview />
    </HomeSection>
  );
}
