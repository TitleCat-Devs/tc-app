import { XIcon } from "lucide-react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";

import { CalendarSelect } from "./CalendarSelect";
import { IconAction } from "./IconAction";
import type { CalendarListEntry, EventReminder } from "./calendarApi";
import { type EventDraft, draftReminders, withReminders } from "./eventForm";
import { reminderLabel } from "./eventText";

const UNITS = [
  { value: "weeks", label: "weeks", minutes: 10080 },
  { value: "days", label: "days", minutes: 1440 },
  { value: "hours", label: "hours", minutes: 60 },
  { value: "minutes", label: "minutes", minutes: 1 },
] as const;
type Unit = (typeof UNITS)[number]["value"];

/** Google allows reminders up to four weeks before. */
const MAX_REMINDER_MINUTES = 40320;

function splitMinutes(minutes: number) {
  const unit =
    UNITS.find((candidate) => minutes >= candidate.minutes && minutes % candidate.minutes === 0) ??
    UNITS[3];
  return { count: minutes / unit.minutes, unit: unit.value };
}

function toMinutes(count: number, unit: Unit) {
  const factor = UNITS.find((candidate) => candidate.value === unit)?.minutes ?? 1;
  return Math.min(Math.max(Math.round(count), 0) * factor, MAX_REMINDER_MINUTES);
}

function ReminderLine({
  reminder,
  onChange,
  onRemove,
}: {
  readonly reminder: EventReminder;
  readonly onChange: (reminder: EventReminder) => void;
  readonly onRemove: () => void;
}) {
  const { count, unit } = splitMinutes(reminder.minutes);
  return (
    <div className="flex items-center gap-2">
      <CalendarSelect
        label="Notification type"
        className="w-36"
        value={reminder.method}
        options={[
          { value: "popup", label: "Notification" },
          { value: "email", label: "Email" },
        ]}
        onChange={(method) => onChange({ ...reminder, method })}
      />
      <div className="w-16">
        <Input
          type="number"
          size="sm"
          min={0}
          aria-label="Notification time"
          value={count}
          onChange={(event) =>
            onChange({
              ...reminder,
              minutes: toMinutes(Number(event.currentTarget.value) || 0, unit),
            })
          }
        />
      </div>
      <CalendarSelect
        label="Notification unit"
        className="w-28"
        value={unit}
        options={UNITS}
        onChange={(next) => onChange({ ...reminder, minutes: toMinutes(count, next) })}
      />
      <IconAction label="Remove notification" onClick={onRemove}>
        <XIcon />
      </IconAction>
    </div>
  );
}

/** The event's notifications; the calendar's defaults until the first edit. */
export function ReminderEditor({
  draft,
  defaults,
  onReplace,
}: {
  readonly draft: EventDraft;
  readonly defaults: readonly EventReminder[];
  readonly onReplace: (draft: EventDraft) => void;
}) {
  const reminders = draftReminders(draft, defaults);
  const set = (next: readonly EventReminder[]) => onReplace(withReminders(draft, next));
  return (
    <div className="flex flex-col items-start gap-2">
      {reminders.map((reminder, index) => (
        <ReminderLine
          // oxlint-disable-next-line react/no-array-index-key -- reminders have no identity beyond their position
          key={index}
          reminder={reminder}
          onChange={(changed) =>
            set(reminders.map((candidate, position) => (position === index ? changed : candidate)))
          }
          onRemove={() => set(reminders.filter((_, position) => position !== index))}
        />
      ))}
      {reminders.length < 5 ? (
        <Button
          size="sm"
          variant="ghost"
          onClick={() => set([...reminders, { method: "popup", minutes: 10 }])}
        >
          Add notification
        </Button>
      ) : null}
    </div>
  );
}

export function calendarName(calendar: CalendarListEntry | undefined) {
  return calendar?.summaryOverride ?? calendar?.summary ?? "";
}

export function CalendarChoice({
  draft,
  calendars,
  disabled,
  onChange,
}: {
  readonly draft: EventDraft;
  readonly calendars: readonly CalendarListEntry[];
  readonly disabled: boolean;
  readonly onChange: (changes: Partial<EventDraft>) => void;
}) {
  return (
    <CalendarSelect
      label="Calendar"
      className="w-64 max-w-full"
      value={draft.calendarId}
      options={calendars
        .filter((calendar) => calendar.accessRole === "owner" || calendar.accessRole === "writer")
        .map((calendar) => ({
          value: calendar.id,
          label: (
            <span className="flex min-w-0 items-center gap-2">
              <span
                className="size-3 shrink-0 rounded-full"
                style={{ backgroundColor: calendar.backgroundColor }}
              />
              <span className="truncate">{calendarName(calendar)}</span>
            </span>
          ),
        }))}
      onChange={(calendarId) => {
        if (!disabled) onChange({ calendarId });
      }}
    />
  );
}

const VISIBILITY_LABELS = {
  default: "Default visibility",
  public: "Public",
  private: "Private",
  confidential: "Confidential",
} as const;

export function AvailabilityFields({
  draft,
  onChange,
}: {
  readonly draft: EventDraft;
  readonly onChange: (changes: Partial<EventDraft>) => void;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      <CalendarSelect
        label="Show as"
        className="w-28"
        value={draft.transparency}
        options={[
          { value: "opaque", label: "Busy" },
          { value: "transparent", label: "Free" },
        ]}
        onChange={(transparency) => onChange({ transparency })}
      />
      <CalendarSelect
        label="Visibility"
        className="w-44"
        value={draft.visibility}
        options={Object.entries(VISIBILITY_LABELS)
          .filter(([value]) => value !== "confidential" || draft.visibility === value)
          .map(([value, label]) => ({ value: value as EventDraft["visibility"], label }))}
        onChange={(visibility) => onChange({ visibility })}
      />
    </div>
  );
}

/** "Busy · Default visibility · Notify 10 minutes before", as the quick-create card shows. */
export function optionsSummary(draft: EventDraft, defaults: readonly EventReminder[]) {
  const reminders = draftReminders(draft, defaults);
  const first = reminders.toSorted((a, b) => a.minutes - b.minutes)[0];
  return [
    draft.transparency === "opaque" ? "Busy" : "Free",
    VISIBILITY_LABELS[draft.visibility],
    first === undefined
      ? "No notifications"
      : `Notify ${reminderLabel(first.minutes).replace("At start", "at start")}`,
  ].join(" · ");
}
