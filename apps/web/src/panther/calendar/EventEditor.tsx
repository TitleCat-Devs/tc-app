import { BellIcon, PlusIcon, VideoIcon, XIcon } from "lucide-react";
import { type FormEvent, type ReactNode, useState } from "react";

import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
} from "~/components/ui/combobox";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Spinner } from "~/components/ui/spinner";
import { Switch } from "~/components/ui/switch";
import { Textarea } from "~/components/ui/textarea";

import { AttendeeInput } from "./AttendeeInput";
import { CalendarSelect } from "./CalendarSelect";
import type { CalendarListEntry, EventReminder, SendUpdates } from "./calendarApi";
import { supportedTimeZones } from "./calendarTime";
import { type EventDraft, draftError, draftPatch, withStart } from "./eventForm";
import { type RepeatEnd, type RepeatKind, repeatLabel } from "./recurrence";

const REMINDER_MINUTES = [0, 5, 10, 15, 30, 60, 120, 1440, 2880, 10080];

function reminderLabel(minutes: number) {
  if (minutes === 0) return "At start";
  if (minutes % 10080 === 0) return `${minutes / 10080} week${minutes === 10080 ? "" : "s"} before`;
  if (minutes % 1440 === 0) return `${minutes / 1440} day${minutes === 1440 ? "" : "s"} before`;
  if (minutes % 60 === 0) return `${minutes / 60} hour${minutes === 60 ? "" : "s"} before`;
  return `${minutes} minutes before`;
}

const REPEAT_KINDS: readonly RepeatKind[] = [
  "none",
  "daily",
  "weekly",
  "weekdays",
  "monthly-weekday",
  "monthly-day",
  "yearly",
];

function Field({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="grid grid-cols-1 items-start gap-1.5 sm:grid-cols-6 sm:gap-3">
      <span className="pt-1.5 font-medium text-muted-foreground text-sm">{label}</span>
      <div className="flex min-w-0 flex-col gap-2 sm:col-span-5">{children}</div>
    </div>
  );
}

function TimeZonePicker({
  value,
  onChange,
}: {
  readonly value: string;
  readonly onChange: (zone: string) => void;
}) {
  return (
    <Combobox
      items={supportedTimeZones()}
      value={value}
      onValueChange={(zone) => {
        if (typeof zone === "string") onChange(zone);
      }}
    >
      <ComboboxInput size="sm" placeholder="Time zone" aria-label="Time zone" />
      <ComboboxPopup>
        <ComboboxEmpty>No matching time zone</ComboboxEmpty>
        <ComboboxList scrollAreaClassName="max-h-72">
          {(zone: string) => (
            <ComboboxItem key={zone} value={zone}>
              {zone.replaceAll("_", " ")}
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  );
}

export interface EditorSession {
  readonly id: number;
  readonly title: string;
  readonly initial: EventDraft;
  /** The saved event's form, to save only what changed; null for a new event. */
  readonly original: EventDraft | null;
  readonly loading: boolean;
  readonly canChangeCalendar: boolean;
  readonly defaultReminders: readonly EventReminder[];
}

export function EventEditor({
  session,
  calendars,
  selfEmail,
  onCancel,
  onSave,
}: {
  readonly session: EditorSession;
  readonly calendars: readonly CalendarListEntry[];
  readonly selfEmail: string | null;
  readonly onCancel: () => void;
  readonly onSave: (draft: EventDraft, sendUpdates: SendUpdates) => void;
}) {
  const [draft, setDraft] = useState(session.initial);
  const [notify, setNotify] = useState<SendUpdates>("all");
  const [submitted, setSubmitted] = useState(false);
  const update = (changes: Partial<EventDraft>) =>
    setDraft((current) => ({ ...current, ...changes }));
  const error = draftError(draft);
  const writable = calendars.filter(
    (calendar) => calendar.accessRole === "owner" || calendar.accessRole === "writer",
  );
  const guests = draft.attendees.filter(
    (attendee) => attendee.email.toLowerCase() !== selfEmail?.toLowerCase(),
  );
  const changed =
    session.original === null || Object.keys(draftPatch(session.original, draft)).length > 0;
  const changedMeet = session.original !== null && session.original.meet !== draft.meet;
  const showNotify = guests.length > 0 || (session.original?.attendees.length ?? 0) > 0;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    setSubmitted(true);
    if (error !== null || session.loading) return;
    if (!changed && !changedMeet) {
      onCancel();
      return;
    }
    onSave(draft, showNotify ? notify : "none");
  };

  const setRepeatEnd = (end: RepeatEnd) => update({ repeat: { ...draft.repeat, end } });
  const repeatOptions = [
    ...REPEAT_KINDS.map((kind) => ({ value: kind, label: repeatLabel(kind, draft.startDate) })),
    ...(draft.repeat.kind === "custom"
      ? [{ value: "custom" as const, label: "Custom (kept as is)" }]
      : []),
  ];

  return (
    <Dialog open onOpenChange={(open) => !open && onCancel()}>
      <DialogPopup className="sm:max-w-3xl">
        <form onSubmit={submit} className="contents">
          <DialogHeader>
            <DialogTitle>{session.title}</DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-4">
              {session.loading ? (
                <div className="flex items-center gap-2 text-muted-foreground text-sm">
                  <Spinner /> Loading the series…
                </div>
              ) : null}
              <Input
                size="lg"
                autoFocus
                placeholder="Add title"
                aria-label="Title"
                value={draft.summary}
                onChange={(event) => update({ summary: event.currentTarget.value })}
              />

              <Field label="When">
                <div className="flex flex-wrap items-center gap-2">
                  <div className="w-36">
                    <Input
                      type="date"
                      size="sm"
                      aria-label="Start date"
                      value={draft.startDate}
                      onChange={(event) => {
                        const value = event.currentTarget.value;
                        if (value) setDraft(withStart(draft, value, draft.startTime));
                      }}
                    />
                  </div>
                  {draft.allDay ? null : (
                    <div className="w-28">
                      <Input
                        type="time"
                        size="sm"
                        step={300}
                        aria-label="Start time"
                        value={draft.startTime}
                        onChange={(event) => {
                          const value = event.currentTarget.value;
                          if (value) setDraft(withStart(draft, draft.startDate, value));
                        }}
                      />
                    </div>
                  )}
                  <span className="text-muted-foreground text-sm">to</span>
                  {draft.allDay ? null : (
                    <div className="w-28">
                      <Input
                        type="time"
                        size="sm"
                        step={300}
                        aria-label="End time"
                        value={draft.endTime}
                        onChange={(event) => {
                          const value = event.currentTarget.value;
                          if (value) update({ endTime: value });
                        }}
                      />
                    </div>
                  )}
                  <div className="w-36">
                    <Input
                      type="date"
                      size="sm"
                      aria-label="End date"
                      value={draft.endDate}
                      onChange={(event) => {
                        const value = event.currentTarget.value;
                        if (value) update({ endDate: value });
                      }}
                    />
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-4">
                  <Label>
                    <Switch
                      size="sm"
                      checked={draft.allDay}
                      onCheckedChange={(allDay) =>
                        update({ allDay, transparency: allDay ? "transparent" : "opaque" })
                      }
                    />
                    All day
                  </Label>
                  {draft.allDay ? null : (
                    <div className="w-64">
                      <TimeZonePicker
                        value={draft.timeZone}
                        onChange={(timeZone) => update({ timeZone })}
                      />
                    </div>
                  )}
                </div>
                {submitted && error !== null ? (
                  <p className="text-destructive-foreground text-sm" role="alert">
                    {error}
                  </p>
                ) : null}
              </Field>

              <Field label="Repeat">
                <div className="flex flex-wrap items-center gap-2">
                  <CalendarSelect
                    label="Repeat"
                    className="w-72 max-w-full"
                    value={draft.repeat.kind}
                    options={repeatOptions}
                    onChange={(kind) =>
                      update({
                        repeat:
                          kind === "custom"
                            ? draft.repeat
                            : { kind, end: draft.repeat.end, rule: null },
                      })
                    }
                  />
                  {draft.repeat.kind === "none" || draft.repeat.kind === "custom" ? null : (
                    <>
                      <CalendarSelect
                        label="Ends"
                        className="w-36"
                        value={draft.repeat.end.kind}
                        options={[
                          { value: "never", label: "Never ends" },
                          { value: "until", label: "Ends on" },
                          { value: "count", label: "Ends after" },
                        ]}
                        onChange={(kind) =>
                          setRepeatEnd(
                            kind === "never"
                              ? { kind }
                              : kind === "until"
                                ? { kind, date: draft.endDate }
                                : { kind, count: 10 },
                          )
                        }
                      />
                      {draft.repeat.end.kind === "until" ? (
                        <div className="w-36">
                          <Input
                            type="date"
                            size="sm"
                            aria-label="Repeat until"
                            value={draft.repeat.end.date}
                            onChange={(event) => {
                              const date = event.currentTarget.value;
                              if (date) setRepeatEnd({ kind: "until", date });
                            }}
                          />
                        </div>
                      ) : null}
                      {draft.repeat.end.kind === "count" ? (
                        <div className="flex items-center gap-2">
                          <div className="w-20">
                            <Input
                              type="number"
                              size="sm"
                              min={1}
                              max={730}
                              aria-label="Number of occurrences"
                              value={draft.repeat.end.count}
                              onChange={(event) =>
                                setRepeatEnd({
                                  kind: "count",
                                  count: Math.max(1, Number(event.currentTarget.value) || 1),
                                })
                              }
                            />
                          </div>
                          <span className="text-muted-foreground text-sm">times</span>
                        </div>
                      ) : null}
                    </>
                  )}
                </div>
              </Field>

              <Field label="Calendar">
                <CalendarSelect
                  label="Calendar"
                  className="w-72 max-w-full"
                  value={draft.calendarId}
                  options={writable.map((calendar) => ({
                    value: calendar.id,
                    label: (
                      <span className="flex min-w-0 items-center gap-2">
                        <span
                          className="size-2.5 shrink-0 rounded-full"
                          style={{ backgroundColor: calendar.backgroundColor }}
                        />
                        <span className="truncate">
                          {calendar.summaryOverride ?? calendar.summary}
                        </span>
                      </span>
                    ),
                  }))}
                  onChange={(calendarId) => {
                    if (session.canChangeCalendar) update({ calendarId });
                  }}
                />
              </Field>

              <Field label="Video">
                {draft.meet ? (
                  <div className="flex items-center gap-2 text-sm">
                    <VideoIcon className="size-4 text-muted-foreground" />
                    <span className="flex-1">
                      {session.original?.meet
                        ? "Google Meet video conferencing"
                        : "A Google Meet link will be added"}
                    </span>
                    <Button size="xs" variant="ghost-muted" onClick={() => update({ meet: false })}>
                      Remove
                    </Button>
                  </div>
                ) : (
                  <div>
                    <Button size="sm" variant="outline" onClick={() => update({ meet: true })}>
                      <VideoIcon />
                      Add Google Meet video conferencing
                    </Button>
                  </div>
                )}
              </Field>

              <Field label="Location">
                <Input
                  size="sm"
                  placeholder="Add location"
                  aria-label="Location"
                  value={draft.location}
                  onChange={(event) => update({ location: event.currentTarget.value })}
                />
              </Field>

              <Field label="Guests">
                <AttendeeInput
                  existing={draft.attendees.map((attendee) => attendee.email)}
                  onAdd={(email) =>
                    setDraft((current) =>
                      current.attendees.some(
                        (attendee) => attendee.email.toLowerCase() === email.toLowerCase(),
                      )
                        ? current
                        : {
                            ...current,
                            attendees: [...current.attendees, { email, optional: false }],
                          },
                    )
                  }
                />
                {draft.attendees.length > 0 ? (
                  <ul className="flex flex-col">
                    {draft.attendees.map((attendee) => (
                      <li key={attendee.email} className="flex items-center gap-2 py-0.5 text-sm">
                        <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-muted font-medium text-muted-foreground text-xs uppercase">
                          {(attendee.original?.displayName ?? attendee.email).slice(0, 1)}
                        </span>
                        <span className="min-w-0 flex-1 truncate">
                          {attendee.original?.displayName ?? attendee.email}
                          {attendee.original?.organizer ? (
                            <span className="text-muted-foreground"> · Organizer</span>
                          ) : null}
                        </span>
                        <Label>
                          <Checkbox
                            checked={attendee.optional}
                            onCheckedChange={(optional) =>
                              update({
                                attendees: draft.attendees.map((candidate) =>
                                  candidate.email === attendee.email
                                    ? { ...candidate, optional }
                                    : candidate,
                                ),
                              })
                            }
                          />
                          Optional
                        </Label>
                        <Button
                          size="icon-xs"
                          variant="ghost-muted"
                          aria-label={`Remove ${attendee.email}`}
                          onClick={() =>
                            update({
                              attendees: draft.attendees.filter(
                                (candidate) => candidate.email !== attendee.email,
                              ),
                            })
                          }
                        >
                          <XIcon />
                        </Button>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </Field>

              <Field label="Notifications">
                {draft.useDefaultReminders ? (
                  <div className="flex items-center gap-2 text-sm">
                    <BellIcon className="size-4 text-muted-foreground" />
                    <span className="flex-1">
                      {session.defaultReminders.length === 0
                        ? "Calendar default (none)"
                        : `Calendar default: ${session.defaultReminders.map((reminder) => reminderLabel(reminder.minutes)).join(", ")}`}
                    </span>
                    <Button
                      size="xs"
                      variant="ghost-muted"
                      onClick={() =>
                        update({ useDefaultReminders: false, reminders: session.defaultReminders })
                      }
                    >
                      Customize
                    </Button>
                  </div>
                ) : (
                  <>
                    {draft.reminders.map((reminder, index) => (
                      // oxlint-disable-next-line react/no-array-index-key -- reminders have no identity beyond their position
                      <div key={index} className="flex items-center gap-2">
                        <CalendarSelect
                          label="Notification type"
                          className="w-36"
                          value={reminder.method}
                          options={[
                            { value: "popup", label: "Notification" },
                            { value: "email", label: "Email" },
                          ]}
                          onChange={(method) =>
                            update({
                              reminders: draft.reminders.map((candidate, position) =>
                                position === index ? { ...candidate, method } : candidate,
                              ),
                            })
                          }
                        />
                        <CalendarSelect
                          label="Notification time"
                          className="w-44"
                          value={String(reminder.minutes)}
                          options={[...new Set([...REMINDER_MINUTES, reminder.minutes])]
                            .toSorted((a, b) => a - b)
                            .map((minutes) => ({
                              value: String(minutes),
                              label: reminderLabel(minutes),
                            }))}
                          onChange={(minutes) =>
                            update({
                              reminders: draft.reminders.map((candidate, position) =>
                                position === index
                                  ? { ...candidate, minutes: Number(minutes) }
                                  : candidate,
                              ),
                            })
                          }
                        />
                        <Button
                          size="icon-xs"
                          variant="ghost-muted"
                          aria-label="Remove notification"
                          onClick={() =>
                            update({
                              reminders: draft.reminders.filter(
                                (_, position) => position !== index,
                              ),
                            })
                          }
                        >
                          <XIcon />
                        </Button>
                      </div>
                    ))}
                    <div className="flex gap-2">
                      {draft.reminders.length < 5 ? (
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={() =>
                            update({
                              reminders: [...draft.reminders, { method: "popup", minutes: 10 }],
                            })
                          }
                        >
                          <PlusIcon />
                          Add notification
                        </Button>
                      ) : null}
                      <Button
                        size="xs"
                        variant="ghost-muted"
                        onClick={() => update({ useDefaultReminders: true, reminders: [] })}
                      >
                        Use calendar default
                      </Button>
                    </div>
                  </>
                )}
              </Field>

              <Field label="Visibility">
                <div className="flex flex-wrap gap-2">
                  <CalendarSelect
                    label="Visibility"
                    className="w-44"
                    value={draft.visibility}
                    options={[
                      { value: "default", label: "Default visibility" },
                      { value: "public", label: "Public" },
                      { value: "private", label: "Private" },
                      ...(draft.visibility === "confidential"
                        ? [{ value: "confidential" as const, label: "Confidential" }]
                        : []),
                    ]}
                    onChange={(visibility) => update({ visibility })}
                  />
                  <CalendarSelect
                    label="Show as"
                    className="w-28"
                    value={draft.transparency}
                    options={[
                      { value: "opaque", label: "Busy" },
                      { value: "transparent", label: "Free" },
                    ]}
                    onChange={(transparency) => update({ transparency })}
                  />
                </div>
              </Field>

              <Field label="Description">
                <Textarea
                  rows={4}
                  placeholder="Add description"
                  aria-label="Description"
                  value={draft.description}
                  onChange={(event) => update({ description: event.currentTarget.value })}
                />
              </Field>
            </div>
          </DialogPanel>
          <DialogFooter className="items-center">
            {showNotify ? (
              <div className="flex items-center gap-2 sm:me-auto">
                <span className="text-muted-foreground text-sm">Email guests</span>
                <CalendarSelect
                  label="Email guests"
                  className="w-44"
                  value={notify}
                  options={[
                    { value: "all", label: "Send updates" },
                    { value: "externalOnly", label: "Only to external guests" },
                    { value: "none", label: "Don't send" },
                  ]}
                  onChange={setNotify}
                />
              </div>
            ) : null}
            <Button variant="ghost" onClick={onCancel}>
              Cancel
            </Button>
            <Button type="submit" disabled={session.loading}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
