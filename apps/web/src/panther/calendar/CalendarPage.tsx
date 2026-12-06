import { useNavigate } from "@tanstack/react-router";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  PlusIcon,
  RefreshCwIcon,
  TriangleAlertIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";

import { Button } from "~/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "~/components/ui/empty";
import { Kbd } from "~/components/ui/kbd";
import { Popover, PopoverPopup } from "~/components/ui/popover";
import { Spinner } from "~/components/ui/spinner";
import { toastManager } from "~/components/ui/toast";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";

import { PantherPage, TitlecatQueryView } from "../PantherPage";
import { fetchConnections } from "../titlecat/workspaceApi";
import { useTitlecatQuery } from "../useTitlecatQuery";
import { AgendaView } from "./AgendaView";
import { CalendarSidebar } from "./CalendarSidebar";
import { type ChangeChoice, ChangeDialog, type ChangePrompt } from "./ChangeDialog";
import { type EditorSession, EventEditor } from "./EventEditor";
import { EventDetails } from "./EventDetails";
import { MonthView } from "./MonthView";
import { type TimeRange, TimeGrid } from "./TimeGrid";
import {
  type ChangeScope,
  loadSeries,
  quickAdd,
  removeEvent,
  respondToEvent,
  saveDraft,
} from "./calendarActions";
import { type GoogleEvent, type ResponseStatus, type SendUpdates, getEvent } from "./calendarApi";
import { type CalendarEntry, hasOtherGuests } from "./calendarEvents";
import { CalendarStore } from "./calendarStore";
import {
  type CalendarView,
  type CivilDate,
  addDays,
  daysInRange,
  epochToCivilDate,
  formatClock,
  formatDay,
  minutesIntoDay,
  rangeTitle,
  shiftAnchor,
  startOfDayEpoch,
  visibleRange,
  zonedTimeToEpoch,
} from "./calendarTime";
import { type EventDraft, draftFromEvent, newDraft } from "./eventForm";
import { prepPrompt } from "./eventText";
import { describeRule } from "./recurrence";

const VIEW_LABELS = { day: "Day", week: "Week", month: "Month", agenda: "Schedule" } as const;
const VIEW_KEYS = { d: "day", w: "week", m: "month", a: "agenda" } as const;

function useNow() {
  const [now, setNow] = useState(Date.now);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the current-time line and "today" follow the wall clock
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

function isTypingTarget(target: EventTarget | null) {
  return (
    target instanceof HTMLElement &&
    (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName))
  );
}

function showError(title: string, description: string) {
  toastManager.add({ type: "error", title, description });
}

async function openGoogleConnection() {
  // The connect link expires within minutes, so fetch a fresh one for each click.
  const connections = await fetchConnections().catch(() => null);
  const url = connections?.google.connectUrl;
  if (url) {
    window.open(url, "_blank", "noopener");
  } else {
    showError("Couldn't start the Google connection", "Try again from TitleCat Admin.");
  }
}

/** Moves an event's form to `start`–`end` on the display calendar. */
function movedDraft(
  draft: EventDraft,
  start: number,
  end: number,
  displayTimeZone: string,
): EventDraft {
  if (draft.allDay) {
    return {
      ...draft,
      startDate: epochToCivilDate(start, displayTimeZone),
      endDate: addDays(epochToCivilDate(end, displayTimeZone), -1),
    };
  }
  return {
    ...draft,
    startDate: epochToCivilDate(start, draft.timeZone),
    startTime: formatClock(minutesIntoDay(start, draft.timeZone)),
    endDate: epochToCivilDate(end, draft.timeZone),
    endTime: formatClock(minutesIntoDay(end, draft.timeZone)),
  };
}

interface EditorState {
  readonly session: EditorSession;
  readonly entry?: CalendarEntry;
  readonly series: GoogleEvent | null;
}

let editorSessions = 0;
const nextEditorSession = () => ++editorSessions;

export function CalendarPage() {
  const navigate = useNavigate();
  const [store] = useState(() => new CalendarStore(showError));
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const { settings, calendars, entries, load } = snapshot;
  const timeZone = settings.timeZone;
  const now = useNow();
  const today = epochToCivilDate(now, timeZone);
  const [view, setView] = useState<CalendarView>("week");
  const [anchorState, setAnchor] = useState<CivilDate | null>(null);
  const anchor = anchorState ?? today;
  const [selected, setSelected] = useState<{
    readonly key: string;
    readonly anchor: Element;
  } | null>(null);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [prompt, setPrompt] = useState<ChangePrompt | null>(null);
  const [responding, setResponding] = useState(false);

  const range = visibleRange(view, anchor, settings.weekStart);
  const days = daysInRange(range);
  const timeMin = startOfDayEpoch(range.start, timeZone);
  const timeMax = startOfDayEpoch(range.end, timeZone);
  const visible = entries.filter((entry) =>
    entry.end === entry.start
      ? entry.start >= timeMin && entry.start < timeMax
      : entry.start < timeMax && entry.end > timeMin,
  );
  const calendarsById = new Map(calendars.map((calendar) => [calendar.id, calendar]));
  const primary = calendars.find((calendar) => calendar.primary);
  const selfEmail = primary?.id ?? null;
  const selectedEntry =
    selected === null ? undefined : entries.find((entry) => entry.key === selected.key);
  const seriesId = selectedEntry?.event.recurringEventId;
  const series = useTitlecatQuery(
    `series:${selectedEntry?.calendarId ?? ""}:${seriesId ?? ""}`,
    (signal) =>
      selectedEntry === undefined || seriesId === undefined
        ? Promise.resolve(null)
        : getEvent(selectedEntry.calendarId, seriesId, signal),
  );
  const loadedSeries = series.status === "ready" ? series.data : null;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- starts loading and the two-minute refresh of the Google data
  useEffect(() => {
    void store.start();
    return store.startPolling();
  }, [store]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the store which range of Google events to load
  useEffect(() => {
    store.setRange(timeMin, timeMax);
  }, [store, timeMin, timeMax]);

  const ask = (request: Omit<ChangePrompt, "resolve">) =>
    new Promise<ChangeChoice | null>((resolve) => {
      setSelected(null);
      setPrompt({
        ...request,
        resolve: (choice) => {
          setPrompt(null);
          resolve(choice);
        },
      });
    });

  const defaultCalendarId = () => {
    const writable = calendars.filter(
      (calendar) =>
        calendar.selected && (calendar.accessRole === "owner" || calendar.accessRole === "writer"),
    );
    return (primary ?? writable[0] ?? calendars[0])?.id ?? "primary";
  };

  const openCreate = (time: TimeRange) => {
    const calendarId = defaultCalendarId();
    setSelected(null);
    setEditor({
      series: null,
      session: {
        id: nextEditorSession(),
        title: "New event",
        initial: newDraft({ calendarId, timeZone, ...time }),
        original: null,
        loading: false,
        canChangeCalendar: true,
        defaultReminders: calendarsById.get(calendarId)?.defaultReminders ?? [],
      },
    });
  };

  const createAtNextSlot = () => {
    const nextSlot = Math.ceil(now / 1_800_000) * 1_800_000;
    const start =
      nextSlot >= timeMin && nextSlot < timeMax
        ? nextSlot
        : zonedTimeToEpoch(anchor, 9 * 60, timeZone);
    openCreate({ start, end: start + settings.defaultEventLength * 60_000, allDay: false });
  };

  const openEdit = (entry: CalendarEntry) => {
    const fallbackZone = calendarsById.get(entry.calendarId)?.timeZone ?? timeZone;
    const session = (draft: EventDraft, loading: boolean): EditorSession => ({
      id: nextEditorSession(),
      title: "Edit event",
      initial: draft,
      original: draft,
      loading,
      canChangeCalendar: entry.event.recurringEventId === undefined,
      defaultReminders: calendarsById.get(entry.calendarId)?.defaultReminders ?? [],
    });
    setSelected(null);
    if (entry.event.recurringEventId === undefined) {
      setEditor({
        entry,
        series: null,
        session: session(draftFromEvent(entry.calendarId, entry.event, fallbackZone), false),
      });
      return;
    }
    setEditor({
      entry,
      series: null,
      session: session(draftFromEvent(entry.calendarId, entry.event, fallbackZone), true),
    });
    void loadSeries(entry)
      .then((seriesEvent) => {
        setEditor((current) =>
          current?.entry?.key !== entry.key
            ? current
            : {
                entry,
                series: seriesEvent,
                session: session(
                  draftFromEvent(
                    entry.calendarId,
                    entry.event,
                    fallbackZone,
                    seriesEvent?.recurrence,
                  ),
                  false,
                ),
              },
        );
      })
      .catch((error: unknown) => {
        setEditor(null);
        showError(
          "Couldn't open the event",
          error instanceof Error ? error.message : String(error),
        );
      });
  };

  const saveEditor = async (draft: EventDraft, sendUpdates: SendUpdates) => {
    if (editor === null) return;
    const { entry, series: seriesEvent, session } = editor;
    let scope: ChangeScope = "this";
    if (entry !== undefined && seriesEvent !== null) {
      const choice = await ask({
        title: "Edit recurring event",
        scopes: ["this", "following", "all"],
        askNotify: false,
        confirmLabel: "Save",
      });
      if (choice === null) return;
      scope = choice.scope;
    }
    setEditor(null);
    void saveDraft(store, {
      ...(entry === undefined ? {} : { entry }),
      series: seriesEvent,
      original: session.original,
      next: draft,
      scope,
      sendUpdates,
    });
  };

  const moveEntry = async (entry: CalendarEntry, start: number, end: number) => {
    const recurring = entry.event.recurringEventId !== undefined;
    const notifyGuests = hasOtherGuests(entry.event) && entry.event.organizer?.self === true;
    let choice: ChangeChoice = { scope: "this", sendUpdates: "none" };
    if (recurring || notifyGuests) {
      const answer = await ask({
        title: recurring ? "Change recurring event" : "Move event",
        ...(recurring ? {} : { description: "This event has guests." }),
        scopes: recurring ? ["this", "following", "all"] : [],
        askNotify: notifyGuests,
        confirmLabel: "Save",
      });
      if (answer === null) return;
      choice = answer;
    }
    const fallbackZone = calendarsById.get(entry.calendarId)?.timeZone ?? timeZone;
    const seriesEvent =
      recurring && choice.scope !== "this" ? await loadSeries(entry).catch(() => null) : null;
    if (recurring && choice.scope !== "this" && seriesEvent === null) {
      showError("Couldn't move the series", "The recurring event could not be loaded.");
      return;
    }
    const original = draftFromEvent(
      entry.calendarId,
      entry.event,
      fallbackZone,
      seriesEvent?.recurrence,
    );
    void saveDraft(store, {
      entry,
      series: seriesEvent,
      original,
      next: movedDraft(original, start, end, timeZone),
      scope: choice.scope,
      sendUpdates: choice.sendUpdates,
    });
  };

  const deleteEntry = async (entry: CalendarEntry) => {
    const recurring = entry.event.recurringEventId !== undefined;
    const notifyGuests = hasOtherGuests(entry.event) && entry.event.organizer?.self === true;
    const choice = await ask({
      title: recurring ? "Delete recurring event" : "Delete this event?",
      ...(recurring ? {} : { description: entry.event.summary ?? "(No title)" }),
      scopes: recurring ? ["this", "following", "all"] : [],
      askNotify: notifyGuests,
      confirmLabel: "Delete",
      destructive: true,
    });
    if (choice === null) return;
    setSelected(null);
    void removeEvent(store, entry, choice.scope, notifyGuests ? choice.sendUpdates : "none");
  };

  const respond = async (entry: CalendarEntry, response: ResponseStatus) => {
    let scope: "this" | "all" = "this";
    if (entry.event.recurringEventId !== undefined) {
      const choice = await ask({
        title: "RSVP to recurring event",
        scopes: ["this", "all"],
        askNotify: false,
        confirmLabel: "Send",
      });
      if (choice === null) return;
      scope = choice.scope === "all" ? "all" : "this";
    }
    setResponding(true);
    await respondToEvent(store, entry, response, scope);
    setResponding(false);
  };

  const prep = (entry: CalendarEntry) => {
    const recurrence = describeRule(loadedSeries?.recurrence);
    const text = prepPrompt(entry, timeZone, settings.hour12, recurrence);
    void navigate({ href: `/new?prompt=${encodeURIComponent(text)}` });
  };

  const runQuickAdd = (text: string) =>
    quickAdd(store, defaultCalendarId(), text)
      .then((event) => {
        const day =
          event.start.date ??
          (event.start.dateTime
            ? epochToCivilDate(Date.parse(event.start.dateTime), timeZone)
            : null);
        if (day !== null) setAnchor(day);
        toastManager.add({ type: "success", title: `Added “${event.summary ?? "event"}”` });
        return true;
      })
      .catch((error: unknown) => {
        showError("Couldn't add the event", error instanceof Error ? error.message : String(error));
        return false;
      });

  const goToDay = (day: CivilDate) => {
    setAnchor(day);
    setView("day");
  };

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    if (
      isTypingTarget(event.target) ||
      editor !== null ||
      prompt !== null ||
      load.status !== "ready"
    )
      return;
    const key = event.key;
    if (key === "Escape") {
      if (selected !== null) setSelected(null);
      return;
    }
    if (key in VIEW_KEYS) {
      setView(VIEW_KEYS[key as keyof typeof VIEW_KEYS]);
    } else if (key === "t") {
      setAnchor(null);
    } else if (key === "j" || key === "n" || key === "ArrowRight") {
      setAnchor(shiftAnchor(view, anchor, 1));
    } else if (key === "k" || key === "p" || key === "ArrowLeft") {
      setAnchor(shiftAnchor(view, anchor, -1));
    } else if (key === "c") {
      createAtNextSlot();
    } else if (key === "r") {
      void store.refresh(true);
    } else {
      return;
    }
    event.preventDefault();
    setSelected(null);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Google Calendar's single-key shortcuts listen on the window
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKeyDown(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  const selectEntry = (entry: CalendarEntry, element: Element) =>
    setSelected((current) =>
      current?.key === entry.key ? null : { key: entry.key, anchor: element },
    );

  const body = (() => {
    if (load.status === "signed-out") {
      return (
        <TitlecatQueryView
          state={{ status: "signed-out" }}
          reason="Your calendar comes from your own Google account through your TitleCat connection."
        >
          {() => null}
        </TitlecatQueryView>
      );
    }
    if (load.status === "loading") {
      return (
        <div className="flex flex-1 items-center justify-center py-16">
          <Spinner />
        </div>
      );
    }
    if (load.status === "needs-google" || load.status === "error") {
      return (
        <Empty className="flex-1">
          <EmptyHeader className="max-w-md">
            <EmptyTitle>
              {load.status === "needs-google"
                ? "Connect Google first"
                : "Couldn't load your calendar"}
            </EmptyTitle>
            <EmptyDescription>
              {load.status === "needs-google"
                ? "Panther shows your own Google Calendar through TitleCat. Connect your Google account, then come back here."
                : load.message}
            </EmptyDescription>
            <div className="mt-5 flex justify-center gap-2">
              {load.status === "needs-google" ? (
                <Button size="sm" onClick={() => void openGoogleConnection()}>
                  Connect Google
                </Button>
              ) : null}
              <Button size="sm" variant="outline" onClick={() => void store.start()}>
                {load.status === "needs-google" ? "I've connected" : "Try again"}
              </Button>
            </div>
          </EmptyHeader>
        </Empty>
      );
    }
    const shared = {
      entries: visible,
      timeZone,
      hour12: settings.hour12,
      selectedKey: selected?.key ?? null,
      onSelectEntry: selectEntry,
      onSelectDay: goToDay,
    };
    switch (view) {
      case "day":
      case "week":
        return (
          <TimeGrid
            {...shared}
            days={days}
            today={today}
            now={now}
            defaultEventLength={settings.defaultEventLength}
            onCreate={openCreate}
            onMoveEntry={(entry, start, end) => void moveEntry(entry, start, end)}
          />
        );
      case "month":
        return (
          <MonthView
            {...shared}
            days={days}
            anchor={anchor}
            today={today}
            onCreate={(day) =>
              openCreate({
                start: startOfDayEpoch(day, timeZone),
                end: startOfDayEpoch(addDays(day, 1), timeZone),
                allDay: true,
              })
            }
            onMoveEntry={(entry, start, end) => void moveEntry(entry, start, end)}
          />
        );
      case "agenda":
        return <AgendaView {...shared} days={days} today={today} />;
    }
  })();

  const ready = load.status === "ready";

  return (
    <PantherPage title="Calendar">
      <div className="flex min-h-0 flex-1">
        {ready ? (
          <CalendarSidebar
            anchor={anchor}
            today={today}
            weekStart={settings.weekStart}
            calendars={calendars}
            onSelectDay={(day) => setAnchor(day)}
            onCreate={createAtNextSlot}
            onToggleCalendar={(calendarId) => void store.toggleCalendar(calendarId)}
            onQuickAdd={runQuickAdd}
          />
        ) : null}
        <div className="flex min-w-0 flex-1 flex-col">
          {ready ? (
            <div className="flex flex-wrap items-center gap-2 border-b px-3 py-2">
              <Tooltip>
                <TooltipTrigger
                  render={<Button size="sm" variant="outline" onClick={() => setAnchor(null)} />}
                >
                  Today
                </TooltipTrigger>
                <TooltipPopup>
                  {formatDay(today, { weekday: "long", month: "long", day: "numeric" })}{" "}
                  <Kbd>T</Kbd>
                </TooltipPopup>
              </Tooltip>
              <div className="flex items-center">
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Previous"
                  onClick={() => setAnchor(shiftAnchor(view, anchor, -1))}
                >
                  <ChevronLeftIcon />
                </Button>
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label="Next"
                  onClick={() => setAnchor(shiftAnchor(view, anchor, 1))}
                >
                  <ChevronRightIcon />
                </Button>
              </div>
              <h2 className="min-w-0 truncate font-semibold text-lg">
                {rangeTitle(view, range, anchor)}
              </h2>
              <div className="flex-1" />
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      size="icon-sm"
                      variant="ghost"
                      aria-label="Refresh"
                      disabled={snapshot.fetching}
                      onClick={() => void store.refresh(true)}
                    />
                  }
                >
                  {snapshot.fetching ? <Spinner className="size-4" /> : <RefreshCwIcon />}
                </TooltipTrigger>
                <TooltipPopup>Refresh</TooltipPopup>
              </Tooltip>
              <ToggleGroup
                value={[view]}
                onValueChange={(values) => {
                  const next = values[0] as CalendarView | undefined;
                  if (next !== undefined) setView(next);
                }}
                aria-label="View"
              >
                {(Object.keys(VIEW_LABELS) as CalendarView[]).map((option) => (
                  <Toggle key={option} value={option} aria-label={`${VIEW_LABELS[option]} view`}>
                    {VIEW_LABELS[option]}
                  </Toggle>
                ))}
              </ToggleGroup>
              <div className="lg:hidden">
                <Button size="sm" onClick={createAtNextSlot}>
                  <PlusIcon />
                  New event
                </Button>
              </div>
            </div>
          ) : null}
          {ready && snapshot.rangeError !== null ? (
            <div className="flex items-center gap-2 border-b bg-warning-surface px-3 py-1.5 text-sm text-warning-foreground">
              <TriangleAlertIcon className="size-4 shrink-0" />
              <span className="min-w-0 flex-1 truncate">{snapshot.rangeError}</span>
              <Button size="xs" variant="ghost-warning" onClick={() => void store.refresh()}>
                Retry
              </Button>
            </div>
          ) : null}
          {body}
        </div>
      </div>

      <Popover
        open={selectedEntry !== undefined && selected !== null}
        onOpenChange={(open) => {
          if (!open) setSelected(null);
        }}
        modal={false}
      >
        {selectedEntry !== undefined && selected !== null ? (
          <PopoverPopup
            anchor={selected.anchor}
            side="right"
            align="start"
            width="lg"
            padding="none"
          >
            <EventDetails
              entry={selectedEntry}
              calendar={calendarsById.get(selectedEntry.calendarId)}
              timeZone={timeZone}
              hour12={settings.hour12}
              recurrence={describeRule(loadedSeries?.recurrence)}
              responding={responding}
              onEdit={() => openEdit(selectedEntry)}
              onDelete={() => void deleteEntry(selectedEntry)}
              onRespond={(response) => void respond(selectedEntry, response)}
              onPrep={() => prep(selectedEntry)}
              onClose={() => setSelected(null)}
            />
          </PopoverPopup>
        ) : null}
      </Popover>

      {editor !== null ? (
        <EventEditor
          key={editor.session.id}
          session={editor.session}
          calendars={calendars}
          selfEmail={selfEmail}
          onCancel={() => setEditor(null)}
          onSave={(draft, sendUpdates) => void saveEditor(draft, sendUpdates)}
        />
      ) : null}
      {prompt !== null ? <ChangeDialog prompt={prompt} /> : null}
    </PantherPage>
  );
}
