import {
  AlignLeftIcon,
  BellIcon,
  BotIcon,
  CalendarIcon,
  EllipsisVerticalIcon,
  ExternalLinkIcon,
  MailIcon,
  MapPinIcon,
  PaperclipIcon,
  PencilIcon,
  PhoneIcon,
  Trash2Icon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "~/components/ui/menu";

import { ItemAsk } from "../ai/ItemAsk";
import { calendarEntryItem, calendarEntryKey } from "../selection/items";
import { SelectMenuItem } from "../selection/useSelectable";
import { ItemBrief } from "../ai/ItemBrief";
import { eventTitle } from "./EventChip";
import { FormRow } from "./FormRow";
import { GuestAvatar, useGuestName } from "./GuestAvatar";
import { CopyAction, IconAction } from "./IconAction";
import { MeetJoin } from "./MeetRow";
import type { CalendarListEntry, EventAttendee, GoogleEvent, ResponseStatus } from "./calendarApi";
import { type CalendarEntry, conferenceLink, invitationResponse } from "./calendarEvents";
import { addDays, formatDay, formatTime, zoneAbbreviation } from "./calendarTime";
import {
  calendarEventObject,
  descriptionHtml,
  eventBriefItem,
  reminderLabel,
  shortTimeRange,
} from "./eventText";
import { calendarEventRef, presentRefs } from "../links/itemRef";

const COLLAPSED_GUESTS = 8;

/** `Tuesday, December 8 · 8:00 – 8:30pm`, as Google Calendar's event card reads. */
function whenLine(entry: CalendarEntry, timeZone: string, hour12: boolean) {
  const day = (date: string) => formatDay(date, { weekday: "long", month: "long", day: "numeric" });
  const lastDay = addDays(entry.endDay, -1);
  if (entry.allDay) {
    return lastDay === entry.startDay
      ? day(entry.startDay)
      : `${day(entry.startDay)} – ${day(lastDay)}`;
  }
  if (lastDay !== entry.startDay) {
    return `${day(entry.startDay)}, ${formatTime(entry.start, timeZone, hour12)} – ${day(lastDay)}, ${formatTime(entry.end, timeZone, hour12)}`;
  }
  return `${day(entry.startDay)} · ${shortTimeRange(entry.start, entry.end, timeZone, hour12, true)}`;
}

function guestCounts(attendees: readonly EventAttendee[]) {
  const counts = { accepted: 0, declined: 0, tentative: 0, needsAction: 0 };
  for (const attendee of attendees) counts[attendee.responseStatus ?? "needsAction"]++;
  return [
    counts.accepted > 0 ? `${counts.accepted} yes` : null,
    counts.declined > 0 ? `${counts.declined} no` : null,
    counts.tentative > 0 ? `${counts.tentative} maybe` : null,
    counts.needsAction > 0 ? `${counts.needsAction} awaiting` : null,
  ].filter((line) => line !== null);
}

function mapsUrl(location: string) {
  return /^https?:\/\//i.test(location)
    ? location
    : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(location)}`;
}

function PhoneRows({ event }: { readonly event: GoogleEvent }) {
  const entryPoints = event.conferenceData?.entryPoints ?? [];
  const phone = entryPoints.find((entryPoint) => entryPoint.entryPointType === "phone");
  const more = entryPoints.find((entryPoint) => entryPoint.entryPointType === "more");
  return (
    <>
      {phone?.uri ? (
        <FormRow icon={<PhoneIcon />}>
          <div className="flex min-h-8 flex-col justify-center">
            <a href={phone.uri} className="w-fit font-medium text-primary text-sm hover:underline">
              Join by phone
            </a>
            <span className="text-muted-foreground text-xs">
              {phone.regionCode ? `(${phone.regionCode}) ` : ""}
              {phone.label ?? phone.uri.replace(/^tel:/, "")}
              {phone.pin ? ` PIN: ${phone.pin}#` : ""}
            </span>
          </div>
        </FormRow>
      ) : null}
      {more?.uri ? (
        <FormRow icon={<ExternalLinkIcon />}>
          <a
            href={more.uri}
            target="_blank"
            rel="noopener noreferrer"
            className="flex min-h-8 items-center text-sm hover:underline"
          >
            More phone numbers
          </a>
        </FormRow>
      ) : null}
    </>
  );
}

function GuestRow({ attendee }: { readonly attendee: EventAttendee }) {
  const email = attendee.email ?? "";
  const name = useGuestName(email, attendee.displayName) || "Unknown";
  const note = attendee.organizer
    ? "Organizer"
    : attendee.optional
      ? "Optional"
      : attendee.responseStatus === "declined" && attendee.comment
        ? attendee.comment
        : null;
  const subline = [note, name === email ? null : email].filter(Boolean).join(" · ");
  return (
    <li className="flex items-center gap-3 py-1">
      <GuestAvatar name={name} email={email} response={attendee.responseStatus} />
      <span className="flex min-w-0 flex-col">
        <span className="truncate text-sm">
          {name}
          {attendee.self ? <span className="text-muted-foreground"> (you)</span> : null}
        </span>
        {subline === "" ? null : (
          <span className="truncate text-muted-foreground text-xs">{subline}</span>
        )}
      </span>
    </li>
  );
}

function Guests({ event }: { readonly event: GoogleEvent }) {
  const [showAll, setShowAll] = useState(false);
  const attendees = (event.attendees ?? [])
    .filter((attendee) => !attendee.resource)
    .toSorted((a, b) => Number(b.organizer === true) - Number(a.organizer === true));
  const emails = attendees.flatMap((attendee) => (attendee.email ? [attendee.email] : []));
  const shown = showAll ? attendees : attendees.slice(0, COLLAPSED_GUESTS);
  return (
    <FormRow icon={<UsersIcon />}>
      <div className="flex items-start gap-1">
        <div className="flex min-h-8 min-w-0 flex-1 flex-col justify-center">
          <p className="text-sm">
            {attendees.length} {attendees.length === 1 ? "guest" : "guests"}
            {event.attendeesOmitted ? "+" : ""}
          </p>
          {guestCounts(attendees).map((line) => (
            <p key={line} className="text-muted-foreground text-xs">
              {line}
            </p>
          ))}
        </div>
        <CopyAction label="Copy guest emails" text={emails.join(", ")} />
        <IconAction
          label="Email guests"
          href={`mailto:${emails.join(",")}?subject=${encodeURIComponent(event.summary ?? "")}`}
        >
          <MailIcon />
        </IconAction>
      </div>
      <ul className="mt-1 flex flex-col">
        {shown.map((attendee) => (
          <GuestRow key={attendee.email ?? attendee.displayName} attendee={attendee} />
        ))}
      </ul>
      {attendees.length > COLLAPSED_GUESTS ? (
        <Button size="xs" variant="ghost" onClick={() => setShowAll(!showAll)}>
          {showAll ? "Show fewer" : `Show all ${attendees.length}`}
        </Button>
      ) : null}
    </FormRow>
  );
}

function remindersText(event: GoogleEvent, calendar: CalendarListEntry | undefined) {
  const reminders =
    event.reminders === undefined || event.reminders.useDefault
      ? (calendar?.defaultReminders ?? [])
      : (event.reminders.overrides ?? []);
  return reminders
    .toSorted((a, b) => a.minutes - b.minutes)
    .map(
      (reminder) =>
        reminderLabel(reminder.minutes) + (reminder.method === "email" ? ", as email" : ""),
    );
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
  const guests = (event.attendees ?? []).filter((attendee) => !attendee.resource);
  const rooms = (event.attendees ?? []).filter((attendee) => attendee.resource);
  const eventZone = event.start.timeZone;
  const otherZone = !entry.allDay && eventZone !== undefined && eventZone !== timeZone;
  const canDelete = calendar?.accessRole === "owner" || calendar?.accessRole === "writer";
  const reminders = entry.freeBusy ? [] : remindersText(event, calendar);
  const organizerName = useGuestName(event.organizer?.email ?? "", event.organizer?.displayName);
  const creatorName = useGuestName(event.creator?.email ?? "", event.creator?.displayName);
  const organizer =
    event.organizer && !event.organizer.self ? organizerName || undefined : undefined;
  // A solo event with no notes has nothing to prepare.
  const prepItem =
    !entry.freeBusy && (guests.length > 0 || event.description)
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
        <Menu>
          <MenuTrigger
            render={<Button size="icon-sm" variant="ghost-muted" aria-label="More actions" />}
          >
            <EllipsisVerticalIcon />
          </MenuTrigger>
          <MenuPopup align="end">
            <MenuItem onClick={onPrep}>
              <BotIcon />
              Prep with my agent
            </MenuItem>
            {entry.freeBusy ? null : (
              <SelectMenuItem
                itemKey={calendarEntryKey(entry)}
                build={() => calendarEntryItem(entry)}
              />
            )}
            {event.htmlLink ? (
              <MenuItem
                render={<a href={event.htmlLink} target="_blank" rel="noopener noreferrer" />}
              >
                <ExternalLinkIcon />
                Open in Google Calendar
              </MenuItem>
            ) : null}
          </MenuPopup>
        </Menu>
        <IconAction label="Close" onClick={onClose}>
          <XIcon />
        </IconAction>
      </div>

      <div className="flex min-h-0 flex-col gap-2 overflow-y-auto px-5 pb-5">
        <FormRow
          className="mb-2"
          icon={<span className="size-4 rounded" style={{ backgroundColor: entry.color }} />}
        >
          <h2 className="wrap-anywhere text-xl leading-snug">{eventTitle(entry)}</h2>
          <p className="mt-1 text-sm">{whenLine(entry, timeZone, hour12)}</p>
          {recurrence !== null || event.recurringEventId !== undefined ? (
            <p className="text-sm">{recurrence ?? "Repeats"}</p>
          ) : null}
          {otherZone ? (
            <p className="text-muted-foreground text-xs">
              {formatTime(entry.start, eventZone, hour12)} –{" "}
              {formatTime(entry.end, eventZone, hour12)} {zoneAbbreviation(entry.start, eventZone)}{" "}
              ({eventZone.replaceAll("_", " ")})
            </p>
          ) : null}
        </FormRow>

        {link !== null ? (
          <MeetJoin link={link} name={event.conferenceData?.conferenceSolution?.name} />
        ) : null}
        <PhoneRows event={event} />

        {event.location ? (
          <FormRow icon={<MapPinIcon />}>
            <a
              href={mapsUrl(event.location)}
              target="_blank"
              rel="noopener noreferrer"
              className="wrap-anywhere flex min-h-8 items-center text-sm hover:underline"
            >
              {event.location}
            </a>
          </FormRow>
        ) : null}
        {rooms.length > 0 ? (
          <FormRow icon={<MapPinIcon />}>
            <p className="flex min-h-8 items-center text-sm">
              {rooms.map((room) => room.displayName ?? room.email).join(", ")}
            </p>
          </FormRow>
        ) : null}

        {guests.length > 0 ? <Guests event={event} /> : null}

        {reminders.length > 0 ? (
          <FormRow icon={<BellIcon />}>
            <div className="flex min-h-8 flex-col justify-center text-sm">
              {reminders.map((line) => (
                <p key={line}>{line}</p>
              ))}
            </div>
          </FormRow>
        ) : null}

        <FormRow icon={<CalendarIcon />}>
          <div className="flex min-h-8 flex-col justify-center text-sm">
            <p>{organizer ?? calendar?.summaryOverride ?? calendar?.summary ?? entry.calendarId}</p>
            {event.creator?.email &&
            !event.creator.self &&
            event.creator.email !== event.organizer?.email ? (
              <p className="text-muted-foreground text-xs">Created by {creatorName}</p>
            ) : null}
          </div>
        </FormRow>

        {event.description ? (
          <FormRow icon={<AlignLeftIcon />}>
            <div
              className="chat-markdown wrap-anywhere pt-1.5 text-sm"
              dangerouslySetInnerHTML={{ __html: descriptionHtml(event.description) }}
            />
          </FormRow>
        ) : null}

        {event.attachments && event.attachments.length > 0 ? (
          <FormRow icon={<PaperclipIcon />}>
            <ul className="flex flex-col gap-1 pt-1.5 text-sm">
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
          </FormRow>
        ) : null}

        {prepItem !== null ? (
          <div className="mt-2 flex flex-col gap-2">
            <ItemBrief item={prepItem} label="Meeting prep" />
            <ItemAsk
              item={prepItem}
              links={presentRefs([calendarEventRef(event)])}
              loadObjects={() =>
                Promise.resolve([
                  calendarEventObject(entry, { timeZone, hour12, calendar, recurrence }),
                ])
              }
            />
          </div>
        ) : null}
      </div>

      {response !== null ? (
        <div className="flex items-center gap-2 border-t px-5 py-3 text-sm">
          <span className="me-auto">Going?</span>
          {(
            [
              ["accepted", "Yes"],
              ["declined", "No"],
              ["tentative", "Maybe"],
            ] as const
          ).map(([value, label]) => (
            <Button
              key={value}
              size="sm-pill"
              variant={response === value ? "default" : "outline"}
              aria-pressed={response === value}
              disabled={responding}
              onClick={() => {
                if (response !== value) onRespond(value);
              }}
            >
              {label}
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
