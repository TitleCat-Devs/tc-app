import {
  AlignLeftIcon,
  BotIcon,
  CalendarIcon,
  CheckIcon,
  ExternalLinkIcon,
  HelpCircleIcon,
  MapPinIcon,
  PaperclipIcon,
  PencilIcon,
  RepeatIcon,
  Trash2Icon,
  UsersIcon,
  VideoIcon,
  XIcon,
} from "lucide-react";
import type { ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";

import { ItemAsk } from "../ai/ItemAsk";
import { ItemBrief } from "../ai/ItemBrief";
import { eventTitle } from "./EventChip";
import type { CalendarListEntry, EventAttendee, ResponseStatus } from "./calendarApi";
import { type CalendarEntry, conferenceLink, invitationResponse } from "./calendarEvents";
import { formatTime, zoneAbbreviation } from "./calendarTime";
import { descriptionHtml, eventBriefItem, whenText } from "./eventText";

function IconAction({
  label,
  onClick,
  children,
  href,
}: {
  readonly label: string;
  readonly onClick?: () => void;
  readonly children: ReactNode;
  readonly href?: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          href === undefined ? (
            <Button size="icon-sm" variant="ghost" aria-label={label} onClick={onClick} />
          ) : (
            <Button
              size="icon-sm"
              variant="ghost"
              aria-label={label}
              render={<a href={href} target="_blank" rel="noopener noreferrer" />}
            />
          )
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipPopup>{label}</TooltipPopup>
    </Tooltip>
  );
}

function Row({ icon, children }: { readonly icon: ReactNode; readonly children: ReactNode }) {
  return (
    <div className="flex gap-3 text-sm">
      <span className="flex h-5 w-5 shrink-0 items-center justify-center text-muted-foreground *:size-4">
        {icon}
      </span>
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

const RESPONSE_ICON = {
  accepted: <CheckIcon className="size-3 text-success-foreground" aria-label="Going" />,
  declined: <XIcon className="size-3 text-destructive-foreground" aria-label="Not going" />,
  tentative: <HelpCircleIcon className="size-3 text-muted-foreground" aria-label="Maybe" />,
  needsAction: null,
} as const;

function AttendeeRow({ attendee }: { readonly attendee: EventAttendee }) {
  const name = attendee.displayName ?? attendee.email ?? "Unknown";
  const response = attendee.responseStatus ?? "needsAction";
  return (
    <li className="flex items-center gap-2 py-0.5">
      <span className="relative flex size-6 shrink-0 items-center justify-center rounded-full bg-muted font-medium text-muted-foreground text-xs uppercase">
        {name.slice(0, 1)}
        {RESPONSE_ICON[response] === null ? null : (
          <span className="-end-0.5 -bottom-0.5 absolute flex size-3.5 items-center justify-center rounded-full bg-popover">
            {RESPONSE_ICON[response]}
          </span>
        )}
      </span>
      <span className="min-w-0 flex-1 truncate">
        {name}
        {attendee.self ? <span className="text-muted-foreground"> (you)</span> : null}
      </span>
      {attendee.organizer ? (
        <span className="shrink-0 text-muted-foreground text-xs">Organizer</span>
      ) : null}
      {attendee.optional ? (
        <span className="shrink-0 text-muted-foreground text-xs">Optional</span>
      ) : null}
    </li>
  );
}

function guestSummary(attendees: readonly EventAttendee[]) {
  const counts = { accepted: 0, declined: 0, tentative: 0, needsAction: 0 };
  for (const attendee of attendees) counts[attendee.responseStatus ?? "needsAction"]++;
  return [
    counts.accepted > 0 ? `${counts.accepted} yes` : null,
    counts.declined > 0 ? `${counts.declined} no` : null,
    counts.tentative > 0 ? `${counts.tentative} maybe` : null,
    counts.needsAction > 0 ? `${counts.needsAction} awaiting` : null,
  ]
    .filter(Boolean)
    .join(", ");
}

function mapsUrl(location: string) {
  return /^https?:\/\//i.test(location)
    ? location
    : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(location)}`;
}

export function EventDetails({
  entry,
  calendar,
  timeZone,
  hour12,
  recurrence,
  responding,
  onEdit,
  onDelete,
  onRespond,
  onPrep,
  onClose,
}: {
  readonly entry: CalendarEntry;
  readonly calendar: CalendarListEntry | undefined;
  readonly timeZone: string;
  readonly hour12: boolean;
  /** Human description of the series' rule, once loaded. */
  readonly recurrence: string | null;
  readonly responding: boolean;
  readonly onEdit: () => void;
  readonly onDelete: () => void;
  readonly onRespond: (response: ResponseStatus) => void;
  readonly onPrep: () => void;
  readonly onClose: () => void;
}) {
  const { event } = entry;
  const link = conferenceLink(event);
  const response = invitationResponse(event);
  const attendees = (event.attendees ?? []).filter((attendee) => !attendee.resource);
  const rooms = (event.attendees ?? []).filter((attendee) => attendee.resource);
  const eventZone = event.start.timeZone;
  const otherZone = !entry.allDay && eventZone !== undefined && eventZone !== timeZone;
  const canDelete = calendar?.accessRole === "owner" || calendar?.accessRole === "writer";
  // A solo event with no notes has nothing to prepare.
  const prepItem =
    !entry.freeBusy && (attendees.length > 0 || event.description)
      ? eventBriefItem(entry, timeZone, hour12)
      : null;

  return (
    <div className="flex max-h-(--available-height) w-full flex-col">
      <div className="flex items-center justify-end gap-0.5 px-2 pt-2">
        {entry.editable ? (
          <IconAction label="Edit event" onClick={onEdit}>
            <PencilIcon />
          </IconAction>
        ) : null}
        {canDelete ? (
          <IconAction label="Delete event" onClick={onDelete}>
            <Trash2Icon />
          </IconAction>
        ) : null}
        <IconAction label="Prep with my agent" onClick={onPrep}>
          <BotIcon />
        </IconAction>
        {event.htmlLink ? (
          <IconAction label="Open in Google Calendar" href={event.htmlLink}>
            <ExternalLinkIcon />
          </IconAction>
        ) : null}
        <IconAction label="Close" onClick={onClose}>
          <XIcon />
        </IconAction>
      </div>
      <div className="flex min-h-0 flex-col gap-3 overflow-y-auto px-4 pt-1 pb-4">
        <div className="flex gap-3">
          <span
            className="mt-1.5 size-3.5 shrink-0 rounded-sm"
            style={{ backgroundColor: entry.color }}
          />
          <div className="min-w-0">
            <h2 className="wrap-anywhere font-semibold text-lg leading-snug">
              {eventTitle(entry)}
            </h2>
            <p className="text-muted-foreground text-sm">{whenText(entry, timeZone, hour12)}</p>
            {otherZone ? (
              <p className="text-muted-foreground text-xs">
                {formatTime(entry.start, eventZone, hour12)} –{" "}
                {formatTime(entry.end, eventZone, hour12)}{" "}
                {zoneAbbreviation(entry.start, eventZone)} ({eventZone.replaceAll("_", " ")})
              </p>
            ) : null}
          </div>
        </div>

        {prepItem !== null ? (
          <div className="flex flex-col gap-2">
            <ItemBrief item={prepItem} label="Meeting prep" />
            <ItemAsk item={prepItem} />
          </div>
        ) : null}

        {recurrence !== null || event.recurringEventId !== undefined ? (
          <Row icon={<RepeatIcon />}>{recurrence ?? "Repeats"}</Row>
        ) : null}

        {link !== null ? (
          <Row icon={<VideoIcon />}>
            <div className="flex flex-col items-start gap-1">
              <Button
                size="sm"
                render={<a href={link} target="_blank" rel="noopener noreferrer" />}
              >
                Join {event.conferenceData?.conferenceSolution?.name ?? "Google Meet"}
              </Button>
              <span className="max-w-full truncate text-muted-foreground text-xs">
                {link.replace(/^https?:\/\//, "")}
              </span>
            </div>
          </Row>
        ) : null}

        {event.location ? (
          <Row icon={<MapPinIcon />}>
            <a
              href={mapsUrl(event.location)}
              target="_blank"
              rel="noopener noreferrer"
              className="wrap-anywhere hover:underline"
            >
              {event.location}
            </a>
          </Row>
        ) : null}

        {rooms.length > 0 ? (
          <Row icon={<MapPinIcon />}>
            {rooms.map((room) => room.displayName ?? room.email).join(", ")}
          </Row>
        ) : null}

        {attendees.length > 0 ? (
          <Row icon={<UsersIcon />}>
            <p>
              {attendees.length} {attendees.length === 1 ? "guest" : "guests"}
              {event.attendeesOmitted ? "+" : ""}
            </p>
            <p className="text-muted-foreground text-xs">{guestSummary(attendees)}</p>
            <ul className="mt-1.5 flex max-h-48 flex-col overflow-y-auto">
              {attendees.map((attendee) => (
                <AttendeeRow key={attendee.email ?? attendee.displayName} attendee={attendee} />
              ))}
            </ul>
          </Row>
        ) : event.organizer && !event.organizer.self ? (
          <Row icon={<UsersIcon />}>
            Organized by {event.organizer.displayName ?? event.organizer.email}
          </Row>
        ) : null}

        {event.description ? (
          <Row icon={<AlignLeftIcon />}>
            <div
              className="chat-markdown wrap-anywhere max-h-64 overflow-y-auto text-sm"
              dangerouslySetInnerHTML={{ __html: descriptionHtml(event.description) }}
            />
          </Row>
        ) : null}

        {event.attachments && event.attachments.length > 0 ? (
          <Row icon={<PaperclipIcon />}>
            <ul className="flex flex-col gap-1">
              {event.attachments.map((attachment) => (
                <li key={attachment.fileUrl} className="flex items-center gap-2">
                  {attachment.iconLink ? (
                    <img src={attachment.iconLink} alt="" className="size-4" />
                  ) : null}
                  <a
                    href={attachment.fileUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="truncate hover:underline"
                  >
                    {attachment.title ?? attachment.fileUrl}
                  </a>
                </li>
              ))}
            </ul>
          </Row>
        ) : null}

        <Row icon={<CalendarIcon />}>
          <span>{calendar?.summaryOverride ?? calendar?.summary ?? entry.calendarId}</span>
          {event.creator?.email &&
          !event.creator.self &&
          event.creator.email !== event.organizer?.email ? (
            <span className="block text-muted-foreground text-xs">
              Created by {event.creator.displayName ?? event.creator.email}
            </span>
          ) : null}
        </Row>
      </div>
      {response !== null ? (
        <div className="flex items-center gap-3 border-t px-4 py-3 text-sm">
          <span className="text-muted-foreground">Going?</span>
          <ToggleGroup
            value={response === "needsAction" ? [] : [response]}
            onValueChange={(values) => {
              const next = values[0] as ResponseStatus | undefined;
              if (next !== undefined && next !== response) onRespond(next);
            }}
            disabled={responding}
          >
            <Toggle value="accepted">Yes</Toggle>
            <Toggle value="declined">No</Toggle>
            <Toggle value="tentative">Maybe</Toggle>
          </ToggleGroup>
        </div>
      ) : null}
    </div>
  );
}
