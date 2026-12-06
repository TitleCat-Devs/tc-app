import { CheckIcon, CornerDownLeftIcon, PlusIcon, ZapIcon } from "lucide-react";
import { type FormEvent, type ReactNode, useState } from "react";

import { Calendar } from "~/components/ui/calendar";
import {
  SidebarGroup,
  SidebarInput,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebarMobile,
} from "~/components/ui/sidebar";
import { Spinner } from "~/components/ui/spinner";
import { toastManager } from "~/components/ui/toast";

import { quickAdd } from "./calendarActions";
import type { CalendarListEntry } from "./calendarApi";
import { useCalendarRoute, useNow } from "./calendarRoute";
import { calendarStore, useCalendarSnapshot } from "./calendarStore";
import {
  type CivilDate,
  civilDateToLocalDate,
  epochToCivilDate,
  localDateToCivilDate,
} from "./calendarTime";
import { errorMessage } from "../errorMessage";

function NavLabel({ children }: { readonly children: ReactNode }) {
  return (
    <h3 className="px-(--sidebar-row-content-inset) pt-3 pb-1 font-medium text-2xs text-sidebar-muted-foreground">
      {children}
    </h3>
  );
}

function CalendarRows({
  title,
  calendars,
}: {
  readonly title: string;
  readonly calendars: readonly CalendarListEntry[];
}) {
  if (calendars.length === 0) return null;
  return (
    <section>
      <NavLabel>{title}</NavLabel>
      <SidebarMenu>
        {calendars.map((calendar) => {
          const selected = calendar.selected === true;
          const color = calendar.backgroundColor ?? "var(--primary)";
          const name = calendar.summaryOverride ?? calendar.summary;
          return (
            <SidebarMenuItem key={calendar.id}>
              <SidebarMenuButton
                role="checkbox"
                aria-checked={selected}
                title={name}
                onClick={() => void calendarStore.toggleCalendar(calendar.id)}
              >
                <span
                  aria-hidden
                  className="flex size-3.5 shrink-0 items-center justify-center rounded-sm border-2 text-white"
                  style={{ borderColor: color, backgroundColor: selected ? color : "transparent" }}
                >
                  {selected ? <CheckIcon className="size-2.5" strokeWidth={3.5} /> : null}
                </span>
                <span>{name}</span>
              </SidebarMenuButton>
            </SidebarMenuItem>
          );
        })}
      </SidebarMenu>
    </section>
  );
}

function QuickAdd({ onAdded }: { readonly onAdded: (day: CivilDate | null) => void }) {
  const [text, setText] = useState("");
  const [pending, setPending] = useState(false);
  const { timeZone } = useCalendarSnapshot().settings;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const value = text.trim();
    if (value === "" || pending) return;
    setPending(true);
    void quickAdd(calendarStore, calendarStore.defaultCalendarId(), value)
      .then((added) => {
        setText("");
        toastManager.add({ type: "success", title: `Added “${added.summary ?? "event"}”` });
        onAdded(
          added.start.date ??
            (added.start.dateTime
              ? epochToCivilDate(Date.parse(added.start.dateTime), timeZone)
              : null),
        );
      })
      .catch((error: unknown) => {
        toastManager.add({
          type: "error",
          title: "Couldn't add the event",
          description: errorMessage(error),
        });
      })
      .finally(() => setPending(false));
  };
  return (
    <form
      onSubmit={submit}
      className="flex h-8 items-center gap-2 rounded-md px-(--sidebar-row-content-inset) font-medium text-sidebar-muted-foreground text-sm focus-within:bg-sidebar-row-hover focus-within:text-sidebar-foreground focus-within:ring-1 focus-within:ring-ring/70 focus-within:ring-inset hover:bg-sidebar-row-hover hover:text-sidebar-foreground"
    >
      {pending ? (
        <Spinner className="size-4 shrink-0" />
      ) : (
        <ZapIcon className="size-4 shrink-0 text-(--sidebar-icon-color)" />
      )}
      <SidebarInput
        nativeInput
        value={text}
        disabled={pending}
        onChange={(event) => setText(event.currentTarget.value)}
        placeholder="Quick add"
        aria-label="Quick add an event, like “Lunch with Sam Friday 1pm”"
        title="Type an event in plain words, like “Lunch with Sam Friday 1pm”, then press Enter"
        className="min-w-0 flex-1"
      />
      {text.trim() === "" ? null : (
        <CornerDownLeftIcon aria-hidden className="size-3.5 shrink-0 opacity-70" />
      )}
    </form>
  );
}

/** Calendar's navigation inside the app sidebar, shown in place of the thread list on /calendar. */
export function CalendarSectionNav() {
  const snapshot = useCalendarSnapshot();
  const route = useCalendarRoute();
  const now = useNow();
  const { isMobile, setOpenMobile } = useSidebarMobile();
  const [month, setMonth] = useState<{ readonly anchor: CivilDate; readonly shown: Date } | null>(
    null,
  );
  if (snapshot.load.status !== "ready") return null;

  const { calendars, settings } = snapshot;
  const today = epochToCivilDate(now, settings.timeZone);
  const anchor = route.date ?? today;
  const shownMonth = month?.anchor === anchor ? month.shown : civilDateToLocalDate(anchor);
  const mine = calendars.filter((calendar) => calendar.accessRole === "owner");
  const others = calendars.filter((calendar) => calendar.accessRole !== "owner");
  const closeMobile = () => {
    if (isMobile) setOpenMobile(false);
  };
  const showDay = (day: CivilDate | null) => {
    if (day !== null) route.show({ date: day === today ? null : day });
    closeMobile();
  };

  return (
    <SidebarGroup>
      <div className="flex flex-col gap-2 text-sidebar-foreground">
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              title="New event (C)"
              onClick={() => {
                closeMobile();
                calendarStore.requestCreate();
              }}
            >
              <PlusIcon />
              <span>New event</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
          <SidebarMenuItem>
            <QuickAdd onAdded={showDay} />
          </SidebarMenuItem>
        </SidebarMenu>
        <Calendar
          size="sm"
          mode="single"
          required
          selected={civilDateToLocalDate(anchor)}
          onSelect={(date: Date | undefined) => {
            if (date !== undefined) showDay(localDateToCivilDate(date));
          }}
          month={shownMonth}
          onMonthChange={(shown: Date) => setMonth({ anchor, shown })}
          weekStartsOn={settings.weekStart as 0 | 1 | 2 | 3 | 4 | 5 | 6}
          today={civilDateToLocalDate(today)}
          fixedWeeks
        />
        <CalendarRows title="My calendars" calendars={mine} />
        <CalendarRows title="Other calendars" calendars={others} />
      </div>
    </SidebarGroup>
  );
}
