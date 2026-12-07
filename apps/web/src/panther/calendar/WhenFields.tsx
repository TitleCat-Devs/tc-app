import { useState } from "react";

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
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";

import { CalendarSelect } from "./CalendarSelect";
import { type EventDraft, draftError, withStart } from "./eventForm";
import { type RepeatEnd, type RepeatKind, repeatLabel } from "./recurrence";

const REPEAT_KINDS: readonly RepeatKind[] = [
  "none",
  "daily",
  "weekly",
  "weekdays",
  "monthly-weekday",
  "monthly-day",
  "yearly",
];

function TimeZonePicker({
  value,
  onChange,
}: {
  readonly value: string;
  readonly onChange: (zone: string) => void;
}) {
  return (
    <Combobox
      items={Intl.supportedValuesOf("timeZone")}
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

function RepeatFields({
  draft,
  onChange,
}: {
  readonly draft: EventDraft;
  readonly onChange: (changes: Partial<EventDraft>) => void;
}) {
  const setEnd = (end: RepeatEnd) => onChange({ repeat: { ...draft.repeat, end } });
  const options = [
    ...REPEAT_KINDS.map((kind) => ({ value: kind, label: repeatLabel(kind, draft.startDate) })),
    ...(draft.repeat.kind === "custom"
      ? [{ value: "custom" as const, label: "Custom (kept as is)" }]
      : []),
  ];
  const { end } = draft.repeat;
  return (
    <>
      <CalendarSelect
        label="Repeat"
        className="w-auto max-w-full"
        value={draft.repeat.kind}
        options={options}
        onChange={(kind) =>
          onChange({
            repeat: kind === "custom" ? draft.repeat : { kind, end: draft.repeat.end, rule: null },
          })
        }
      />
      {draft.repeat.kind === "none" || draft.repeat.kind === "custom" ? null : (
        <>
          <CalendarSelect
            label="Ends"
            className="w-36"
            value={end.kind}
            options={[
              { value: "never", label: "Never ends" },
              { value: "until", label: "Ends on" },
              { value: "count", label: "Ends after" },
            ]}
            onChange={(kind) =>
              setEnd(
                kind === "never"
                  ? { kind }
                  : kind === "until"
                    ? { kind, date: draft.endDate }
                    : { kind, count: 10 },
              )
            }
          />
          {end.kind === "until" ? (
            <div className="w-36">
              <Input
                type="date"
                size="sm"
                aria-label="Repeat until"
                value={end.date}
                onChange={(event) => {
                  const date = event.currentTarget.value;
                  if (date) setEnd({ kind: "until", date });
                }}
              />
            </div>
          ) : null}
          {end.kind === "count" ? (
            <div className="flex items-center gap-2">
              <div className="w-16">
                <Input
                  type="number"
                  size="sm"
                  min={1}
                  max={730}
                  aria-label="Number of occurrences"
                  value={end.count}
                  onChange={(event) =>
                    setEnd({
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
    </>
  );
}

/**
 * Start and end, all day, repeat and time zone, laid out like Google Calendar's editor. `compact`
 * (the quick-create card) hides the end date while the event stays within one day.
 */
export function WhenFields({
  draft,
  onChange,
  onReplace,
  displayTimeZone,
  showError,
  compact = false,
}: {
  readonly draft: EventDraft;
  readonly onChange: (changes: Partial<EventDraft>) => void;
  /** Replaces the whole draft, for edits that move several fields together. */
  readonly onReplace: (draft: EventDraft) => void;
  readonly displayTimeZone: string;
  readonly showError: boolean;
  readonly compact?: boolean;
}) {
  const [pickZone, setPickZone] = useState(draft.timeZone !== displayTimeZone);
  const error = draftError(draft);
  const showEndDate = !compact || draft.allDay || draft.endDate !== draft.startDate;
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <div className="w-32">
          <Input
            type="date"
            size="sm"
            aria-label="Start date"
            value={draft.startDate}
            onChange={(event) => {
              const value = event.currentTarget.value;
              if (value) onReplace(withStart(draft, value, draft.startTime));
            }}
          />
        </div>
        {draft.allDay ? null : (
          <div className="w-24">
            <Input
              type="time"
              size="sm"
              step={300}
              aria-label="Start time"
              value={draft.startTime}
              onChange={(event) => {
                const value = event.currentTarget.value;
                if (value) onReplace(withStart(draft, draft.startDate, value));
              }}
            />
          </div>
        )}
        <span className="text-muted-foreground text-sm">to</span>
        {draft.allDay ? null : (
          <div className="w-24">
            <Input
              type="time"
              size="sm"
              step={300}
              aria-label="End time"
              value={draft.endTime}
              onChange={(event) => {
                const value = event.currentTarget.value;
                if (value) onChange({ endTime: value });
              }}
            />
          </div>
        )}
        {showEndDate ? (
          <div className="w-32">
            <Input
              type="date"
              size="sm"
              aria-label="End date"
              value={draft.endDate}
              onChange={(event) => {
                const value = event.currentTarget.value;
                if (value) onChange({ endDate: value });
              }}
            />
          </div>
        ) : null}
        {draft.allDay || pickZone ? null : (
          <Button size="sm" variant="ghost" onClick={() => setPickZone(true)}>
            Time zone
          </Button>
        )}
      </div>
      {pickZone && !draft.allDay ? (
        <div className="w-72 max-w-full">
          <TimeZonePicker value={draft.timeZone} onChange={(timeZone) => onChange({ timeZone })} />
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Label>
          <Checkbox
            checked={draft.allDay}
            onCheckedChange={(allDay) =>
              onChange({ allDay, transparency: allDay ? "transparent" : "opaque" })
            }
          />
          All day
        </Label>
        <div className="flex flex-wrap items-center gap-2">
          <RepeatFields draft={draft} onChange={onChange} />
        </div>
      </div>
      {showError && error !== null ? (
        <p className="text-destructive-foreground text-sm" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}
