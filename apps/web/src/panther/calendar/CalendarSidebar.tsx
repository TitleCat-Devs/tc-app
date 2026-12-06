import { CheckIcon, CornerDownLeftIcon, PlusIcon } from "lucide-react";
import { type FormEvent, useState } from "react";

import { Button } from "~/components/ui/button";
import { Calendar } from "~/components/ui/calendar";
import { Input } from "~/components/ui/input";
import { Spinner } from "~/components/ui/spinner";
import { cn } from "~/lib/utils";

import type { CalendarListEntry } from "./calendarApi";
import { type CivilDate, civilDateToLocalDate, localDateToCivilDate } from "./calendarTime";

function CalendarToggle({
  calendar,
  onToggle,
}: {
  readonly calendar: CalendarListEntry;
  readonly onToggle: () => void;
}) {
  const selected = calendar.selected === true;
  const color = calendar.backgroundColor ?? "var(--primary)";
  return (
    <li>
      <button
        type="button"
        role="checkbox"
        aria-checked={selected}
        onClick={onToggle}
        className="flex w-full min-w-0 items-center gap-2.5 rounded-md px-2 py-1 text-start text-sm outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span
          className="flex size-4 shrink-0 items-center justify-center rounded border-2 text-white"
          style={{ borderColor: color, backgroundColor: selected ? color : "transparent" }}
        >
          {selected ? <CheckIcon className="size-3" strokeWidth={3} /> : null}
        </span>
        <span className={cn("truncate", !selected && "text-muted-foreground")}>
          {calendar.summaryOverride ?? calendar.summary}
        </span>
      </button>
    </li>
  );
}

function CalendarGroup({
  title,
  calendars,
  onToggle,
}: {
  readonly title: string;
  readonly calendars: readonly CalendarListEntry[];
  readonly onToggle: (calendarId: string) => void;
}) {
  if (calendars.length === 0) return null;
  return (
    <section className="flex flex-col gap-1">
      <h3 className="px-2 font-medium text-muted-foreground text-xs">{title}</h3>
      <ul className="flex flex-col">
        {calendars.map((calendar) => (
          <CalendarToggle
            key={calendar.id}
            calendar={calendar}
            onToggle={() => onToggle(calendar.id)}
          />
        ))}
      </ul>
    </section>
  );
}

function QuickAdd({ onQuickAdd }: { readonly onQuickAdd: (text: string) => Promise<boolean> }) {
  const [text, setText] = useState("");
  const [pending, setPending] = useState(false);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const value = text.trim();
    if (value === "" || pending) return;
    setPending(true);
    void onQuickAdd(value).then((added) => {
      setPending(false);
      if (added) setText("");
    });
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-1">
      <span className="px-2 font-medium text-muted-foreground text-xs">Quick add</span>
      <div className="flex items-center gap-1">
        <Input
          size="sm"
          value={text}
          disabled={pending}
          onChange={(event) => setText(event.currentTarget.value)}
          placeholder="Lunch with Sam Fri 1pm"
          aria-label="Quick add an event"
        />
        <Button
          type="submit"
          size="icon-sm"
          variant="ghost"
          aria-label="Add event"
          disabled={pending}
        >
          {pending ? <Spinner /> : <CornerDownLeftIcon />}
        </Button>
      </div>
    </form>
  );
}

export function CalendarSidebar({
  anchor,
  today,
  weekStart,
  calendars,
  onSelectDay,
  onCreate,
  onToggleCalendar,
  onQuickAdd,
}: {
  readonly anchor: CivilDate;
  readonly today: CivilDate;
  readonly weekStart: number;
  readonly calendars: readonly CalendarListEntry[];
  readonly onSelectDay: (day: CivilDate) => void;
  readonly onCreate: () => void;
  readonly onToggleCalendar: (calendarId: string) => void;
  readonly onQuickAdd: (text: string) => Promise<boolean>;
}) {
  const [month, setMonth] = useState<{ readonly anchor: CivilDate; readonly shown: Date } | null>(
    null,
  );
  const shownMonth = month?.anchor === anchor ? month.shown : civilDateToLocalDate(anchor);
  const mine = calendars.filter((calendar) => calendar.accessRole === "owner");
  const others = calendars.filter((calendar) => calendar.accessRole !== "owner");

  return (
    <aside className="hidden w-72 shrink-0 flex-col gap-4 overflow-y-auto border-e px-3 py-3 lg:flex">
      <div>
        <Button onClick={onCreate}>
          <PlusIcon />
          Create
        </Button>
      </div>
      <Calendar
        mode="single"
        required
        selected={civilDateToLocalDate(anchor)}
        onSelect={(date: Date | undefined) => {
          if (date !== undefined) onSelectDay(localDateToCivilDate(date));
        }}
        month={shownMonth}
        onMonthChange={(shown: Date) => setMonth({ anchor, shown })}
        weekStartsOn={weekStart as 0 | 1 | 2 | 3 | 4 | 5 | 6}
        today={civilDateToLocalDate(today)}
        fixedWeeks
      />
      <QuickAdd onQuickAdd={onQuickAdd} />
      <CalendarGroup title="My calendars" calendars={mine} onToggle={onToggleCalendar} />
      <CalendarGroup title="Other calendars" calendars={others} onToggle={onToggleCalendar} />
    </aside>
  );
}
