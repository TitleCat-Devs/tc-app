import { AlignLeftIcon, CalendarIcon, ClockIcon, MapPinIcon, UsersIcon, XIcon } from "lucide-react";
import { type FormEvent, useState } from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";

import {
  AvailabilityFields,
  CalendarChoice,
  calendarName,
  optionsSummary,
} from "./EventOptionFields";
import { FormRow, RowButton } from "./FormRow";
import { GuestEditor } from "./GuestEditor";
import { IconAction } from "./IconAction";
import { MeetRow } from "./MeetRow";
import { WhenFields } from "./WhenFields";
import type { CalendarListEntry } from "./calendarApi";
import { formatDay, parseClock, zonedTimeToEpoch } from "./calendarTime";
import { type EventDraft, draftError } from "./eventForm";
import { shortTimeRange } from "./eventText";
import { repeatLabel } from "./recurrence";

type Section = "when" | "guests" | "location" | "description" | "calendar";

function whenSummary(draft: EventDraft, hour12: boolean) {
  const day = (date: string) => formatDay(date, { weekday: "long", month: "long", day: "numeric" });
  if (draft.allDay) {
    return draft.endDate === draft.startDate
      ? day(draft.startDate)
      : `${day(draft.startDate)} – ${day(draft.endDate)}`;
  }
  const start = zonedTimeToEpoch(draft.startDate, parseClock(draft.startTime), draft.timeZone);
  const end = zonedTimeToEpoch(draft.endDate, parseClock(draft.endTime), draft.timeZone);
  return `${day(draft.startDate)}  ${shortTimeRange(start, end, draft.timeZone, hour12, true)}`;
}

/**
 * The card that opens on an empty slot, like Google Calendar's: a title, the essentials as rows
 * that open into fields, and "More options" for the full editor. The page owns the draft, so the
 * placeholder in the grid follows every edit.
 */
export function QuickCreate({
  draft,
  calendars,
  displayTimeZone,
  hour12,
  onChange,
  onSave,
  onMoreOptions,
  onClose,
}: {
  readonly draft: EventDraft;
  readonly calendars: readonly CalendarListEntry[];
  readonly displayTimeZone: string;
  readonly hour12: boolean;
  readonly onChange: (draft: EventDraft) => void;
  readonly onSave: () => void;
  readonly onMoreOptions: () => void;
  readonly onClose: () => void;
}) {
  const [open, setOpen] = useState<ReadonlySet<Section>>(new Set());
  const [submitted, setSubmitted] = useState(false);
  const show = (section: Section) => setOpen(new Set([...open, section]));
  const update = (changes: Partial<EventDraft>) => onChange({ ...draft, ...changes });
  const calendar = calendars.find((candidate) => candidate.id === draft.calendarId);
  const guestCount = draft.attendees.length;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setSubmitted(true);
    if (draftError(draft) === null) onSave();
  };

  return (
    <form onSubmit={submit} className="flex max-h-(--available-height) flex-col">
      <div className="flex justify-end px-2 pt-2">
        <IconAction label="Close" onClick={onClose}>
          <XIcon />
        </IconAction>
      </div>
      <div className="flex min-h-0 flex-col gap-1.5 overflow-y-auto px-5 pb-2">
        <input
          autoFocus
          aria-label="Title"
          placeholder="Add title"
          value={draft.summary}
          onChange={(event) => update({ summary: event.currentTarget.value })}
          className="mb-3 ms-9 border-b border-input bg-transparent pb-1 text-2xl outline-none placeholder:text-muted-foreground focus:border-primary"
        />

        <FormRow icon={<ClockIcon />}>
          {open.has("when") ? (
            <div className="py-1">
              <WhenFields
                compact
                draft={draft}
                onChange={update}
                onReplace={onChange}
                displayTimeZone={displayTimeZone}
                showError={submitted}
              />
            </div>
          ) : (
            <RowButton onClick={() => show("when")}>
              <span className="whitespace-pre-wrap text-foreground">
                {whenSummary(draft, hour12)}
              </span>
              <span className="text-muted-foreground text-xs">
                {draft.allDay ? "" : `${draft.timeZone.replaceAll("_", " ")} · `}
                {repeatLabel(draft.repeat.kind, draft.startDate)}
              </span>
            </RowButton>
          )}
        </FormRow>

        <FormRow icon={<UsersIcon />}>
          {open.has("guests") || guestCount > 0 ? (
            <div className="py-0.5">
              <GuestEditor draft={draft} onChange={update} autoFocus={guestCount === 0} />
            </div>
          ) : (
            <RowButton onClick={() => show("guests")}>Add guests</RowButton>
          )}
        </FormRow>

        <MeetRow
          meet={draft.meet}
          link={null}
          adding={false}
          onAdd={() => update({ meet: true })}
          onRemove={() => update({ meet: false })}
        />

        <FormRow icon={<MapPinIcon />}>
          {open.has("location") || draft.location !== "" ? (
            <Input
              autoFocus={draft.location === ""}
              placeholder="Add location"
              aria-label="Location"
              value={draft.location}
              onChange={(event) => update({ location: event.currentTarget.value })}
            />
          ) : (
            <RowButton onClick={() => show("location")}>Add location</RowButton>
          )}
        </FormRow>

        <FormRow icon={<AlignLeftIcon />}>
          {open.has("description") || draft.description !== "" ? (
            <Textarea
              autoFocus={draft.description === ""}
              rows={3}
              placeholder="Add description"
              aria-label="Description"
              value={draft.description}
              onChange={(event) => update({ description: event.currentTarget.value })}
            />
          ) : (
            <RowButton onClick={() => show("description")}>Add description</RowButton>
          )}
        </FormRow>

        <FormRow icon={<CalendarIcon />}>
          {open.has("calendar") ? (
            <div className="flex flex-col gap-2 py-0.5">
              <CalendarChoice
                draft={draft}
                calendars={calendars}
                disabled={false}
                onChange={update}
              />
              <AvailabilityFields draft={draft} onChange={update} />
            </div>
          ) : (
            <RowButton onClick={() => show("calendar")}>
              <span className="flex items-center gap-2 text-foreground">
                {calendarName(calendar)}
                <span
                  className="size-3 rounded-full"
                  style={{ backgroundColor: calendar?.backgroundColor }}
                />
              </span>
              <span className="text-muted-foreground text-xs">
                {optionsSummary(draft, calendar?.defaultReminders ?? [])}
              </span>
            </RowButton>
          )}
        </FormRow>
      </div>
      <div className="flex justify-end gap-2 px-5 pt-2 pb-4">
        <Button variant="ghost" onClick={onMoreOptions}>
          More options
        </Button>
        <Button type="submit">Save</Button>
      </div>
    </form>
  );
}
