import DOMPurify from "dompurify";
import { CalendarClockIcon, MessageSquarePlusIcon, NotebookPenIcon, VideoIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../../components/ui/button";
import { Spinner } from "../../components/ui/spinner";
import { calendarEventRef, presentRefs } from "../links/itemRef";
import { workObject } from "../objects/workObject";
import { usePantherPanelHost } from "../panel/pantherRouter";
import { useStartPantherSession } from "../sessions/startSession";
import { HomeSection } from "./HomeSection";
import { dayLabel, startsIn, type TodayEvent } from "./homeLogic";

const timeFormat = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
const longDateFormat = new Intl.DateTimeFormat("en-US", {
  weekday: "long",
  month: "long",
  day: "numeric",
  year: "numeric",
});

const PREP_REQUEST =
  "Help me prepare for this meeting. Pull in relevant context from my email, CRM, tickets and recent sessions, then give me a short brief: who is attending and their context, what is likely to come up, open questions and follow-ups I owe, and a suggested agenda.";

const HTML_TAG = /<\/?[a-z][\s\S]*?>/i;

function descriptionText(description: string) {
  if (!HTML_TAG.test(description)) return description.trim();
  const html = description.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li|h\d)>/gi, "\n");
  const parsed = new DOMParser().parseFromString(DOMPurify.sanitize(html), "text/html");
  return (parsed.body.textContent ?? "").replace(/\n{3,}/g, "\n\n").trim();
}

function formatOrganizer(organizer: NonNullable<TodayEvent["organizer"]>) {
  if (organizer.displayName && organizer.email) {
    return `${organizer.displayName} <${organizer.email}>`;
  }
  return organizer.displayName ?? organizer.email ?? "";
}

function buildMeetingPrep(event: TodayEvent, start: Date) {
  const when = `${longDateFormat.format(start)}, ${timeFormat.format(start)}${event.end ? `–${timeFormat.format(event.end)}` : ""}`;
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

/** The meeting in progress or coming next; Prep starts a meeting-prep session with your agent. */
export function NextUpCard({ event, now }: { readonly event: TodayEvent; readonly now: Date }) {
  const panelHost = usePantherPanelHost();
  const startSession = useStartPantherSession();
  const [starting, setStarting] = useState(false);
  const start = event.start ?? now;
  const countdown = startsIn(start, now);
  const meta = [
    `${dayLabel(start, now)} · ${timeFormat.format(start)}${event.end ? `–${timeFormat.format(event.end)}` : ""}`,
    event.attendees > 1 ? `${event.attendees} people` : null,
  ].filter((part) => part !== null);

  const onPrep = () => {
    const { object, ref } = buildMeetingPrep(event, start);
    if (panelHost !== null) {
      panelHost.attachToThread({ objects: [object], links: presentRefs([ref]) });
      return;
    }
    setStarting(true);
    void startSession({
      prompt: PREP_REQUEST,
      title: `Prep: ${event.title}`,
      links: presentRefs([ref]),
      objects: [object],
    }).finally(() => setStarting(false));
  };

  return (
    <HomeSection title="Next up">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-xl border bg-card px-4 py-3 shadow-xs/5">
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border bg-muted text-muted-foreground">
          <CalendarClockIcon className="size-4" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium text-sm">{event.title}</p>
          <p className="truncate text-muted-foreground text-xs tabular-nums">
            {meta.join(" · ")}
            <span className={countdown === "now" ? "text-foreground" : undefined}>
              {` · ${countdown === "now" ? "Happening now" : countdown}`}
            </span>
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {event.joinUrl ? (
            <Button
              size="sm"
              variant="outline"
              render={<a href={event.joinUrl} target="_blank" rel="noreferrer" />}
            >
              <VideoIcon />
              Join
            </Button>
          ) : null}
          <Button size="sm" variant="outline" disabled={starting} onClick={onPrep}>
            {starting ? (
              <Spinner />
            ) : panelHost !== null ? (
              <MessageSquarePlusIcon />
            ) : (
              <NotebookPenIcon />
            )}
            {panelHost !== null ? "Add to thread" : "Prep"}
          </Button>
        </div>
      </div>
    </HomeSection>
  );
}
