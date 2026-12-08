import { useNavigate } from "@tanstack/react-router";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  PlusIcon,
  RefreshCwIcon,
  TriangleAlertIcon,
} from "lucide-react";
import type { KeybindingCommand } from "@t3tools/contracts";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { cn } from "~/lib/utils";
import { Button } from "~/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "~/components/ui/empty";
import { Kbd } from "~/components/ui/kbd";
import { Popover, PopoverPopup } from "~/components/ui/popover";
import { useSidebarVisibility } from "~/components/ui/sidebar";
import { Spinner } from "~/components/ui/spinner";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";

import { registerPageCommands, usePageShortcutLabel } from "../pageShortcuts";
import { PantherPage, TitlecatQueryView } from "../PantherPage";
import { fetchConnections } from "../titlecat/workspaceApi";
import { useTitlecatQuery } from "../useTitlecatQuery";
import { AgendaView } from "./AgendaView";
import { type ChangeChoice, ChangeDialog, type ChangePrompt } from "./ChangeDialog";
import { type EditorSession, EventEditor } from "./EventEditor";
import { EventDetails } from "./EventDetails";
import { MonthView } from "./MonthView";
import { QuickCreate } from "./QuickCreate";
import { type TimeRange, TimeGrid } from "./TimeGrid";
import { addMeetNow, loadSeries, removeEvent, respondToEvent, saveDraft } from "./calendarActions";
import { type GoogleEvent, type ResponseStatus, getEvent } from "./calendarApi";
import { type CalendarEntry, conferenceLink, hasOtherGuests } from "./calendarEvents";
import { useCalendarRoute, useNow } from "./calendarRoute";
import { calendarStore as store, showError, useCalendarSnapshot } from "./calendarStore";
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
import { type EventDraft, draftEnd, draftFromEvent, draftStart, newDraft } from "./eventForm";
import { prepPrompt } from "./eventText";
import { describeRule } from "./recurrence";
import { errorMessage } from "../errorMessage";

const VIEW_LABELS = { day: "Day", week: "Week", month: "Month", agenda: "Schedule" } as const;
const EMPTY_HINTS = {
  day: "No events this day",
  week: "No events this week",
  month: "No events this month",
} as const;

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

const quickRange = (draft: EventDraft): TimeRange => ({
  start: draftStart(draft),
  end: draftEnd(draft),
  allDay: draft.allDay,
});

interface EditorState {
  readonly session: EditorSession;
  readonly entry?: CalendarEntry;
  readonly series: GoogleEvent | null;
}

let editorSessions = 0;
const nextEditorSession = () => ++editorSessions;

export function CalendarPage() {
  const navigate = useNavigate();
  const snapshot = useCalendarSnapshot();
  const { settings, calendars, entries, load } = snapshot;
  const timeZone = settings.timeZone;
  const now = useNow();
  const today = epochToCivilDate(now, timeZone);
  const route = useCalendarRoute();
  const { view } = route;
  const anchor = route.date ?? today;
  const setView = (next: CalendarView) => route.show({ view: next });
  const setAnchor = (day: CivilDate | null) => route.show({ date: day === today ? null : day });
  const sidebarVisible = useSidebarVisibility();
  const todayShortcut = usePageShortcutLabel("calendar", "panther.calendar.today");
  const newEventShortcut = usePageShortcutLabel("calendar", "panther.calendar.newEvent");
  const [selected, setSelected] = useState<{
    readonly key: string;
    readonly anchor: Element;
  } | null>(null);
  const [editor, setEditor] = useState<EditorState | null>(null);
  const [quick, setQuick] = useState<EventDraft | null>(null);
  const lastPointer = useRef({ x: 0, y: 0 });
  const [prompt, setPrompt] = useState<ChangePrompt | null>(null);
  const [responding, setResponding] = useState(false);

  const range = visibleRange(view, anchor, settings.weekStart);
  const days = daysInRange(range);
  const timeMin = startOfDayEpoch(range.start, timeZone);
  const timeMax = startOfDayEpoch(range.end, timeZone);
  const eventsLoaded = snapshot.loadedRange === `${timeMin}:${timeMax}`;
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the store which range of Google events to load
  useEffect(() => {
    store.setRange(timeMin, timeMax);
  }, [timeMin, timeMax]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads (or on a return visit refreshes) the Google data; while open, the background check watches every shown calendar
  useEffect(() => {
    void store.refresh(true);
    return store.watchPage();
  }, []);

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

  const openNewEditor = (initial: EventDraft) => {
    setSelected(null);
    setQuick(null);
    setEditor({
      series: null,
      session: {
        id: nextEditorSession(),
        initial,
        original: null,
        loading: false,
        canChangeCalendar: true,
        defaultReminders: calendarsById.get(initial.calendarId)?.defaultReminders ?? [],
        meetLink: null,
      },
    });
  };

  const openCreate = (time: TimeRange) => {
    setSelected(null);
    setQuick(newDraft({ calendarId: store.defaultCalendarId(), timeZone, ...time }));
  };

  const createAtNextSlot = () => {
    const nextSlot = Math.ceil(now / 1_800_000) * 1_800_000;
    const start =
      nextSlot >= timeMin && nextSlot < timeMax
        ? nextSlot
        : zonedTimeToEpoch(anchor, 9 * 60, timeZone);
    const end = start + settings.defaultEventLength * 60_000;
    openNewEditor(
      newDraft({ calendarId: store.defaultCalendarId(), timeZone, start, end, allDay: false }),
    );
  };

  const openEdit = (entry: CalendarEntry) => {
    const recurring = entry.event.recurringEventId !== undefined;
    const fallbackZone = calendarsById.get(entry.calendarId)?.timeZone ?? timeZone;
    const session = (draft: EventDraft, loading: boolean): EditorSession => ({
      id: nextEditorSession(),
      initial: draft,
      original: draft,
      loading,
      canChangeCalendar: !recurring,
      defaultReminders: calendarsById.get(entry.calendarId)?.defaultReminders ?? [],
      meetLink: conferenceLink(entry.event),
      ...(recurring ? {} : { addMeet: () => addMeetNow(store, entry) }),
    });
    setSelected(null);
    setEditor({
      entry,
      series: null,
      session: session(draftFromEvent(entry.calendarId, entry.event, fallbackZone), recurring),
    });
    if (!recurring) return;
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
        showError("Couldn't open the event", errorMessage(error));
      });
  };

  /** Saves a new or edited event, first asking which occurrences and whether to email guests. */
  const save = async (
    draft: EventDraft,
    original: EventDraft | null,
    editing?: Omit<EditorState, "session">,
  ) => {
    const recurring = editing?.entry !== undefined && editing.series !== null;
    const guests = [...draft.attendees, ...(original?.attendees ?? [])].some(
      (attendee) => attendee.email.toLowerCase() !== selfEmail?.toLowerCase(),
    );
    let choice: ChangeChoice = { scope: "this", sendUpdates: "none" };
    if (recurring || guests) {
      const answer = await ask({
        title: recurring
          ? "Edit recurring event"
          : original === null
            ? "Send invitations?"
            : "Save changes?",
        scopes: recurring ? ["this", "following", "all"] : [],
        askNotify: guests,
        confirmLabel: "Save",
      });
      if (answer === null) return false;
      choice = answer;
    }
    void saveDraft(store, {
      ...(editing?.entry === undefined ? {} : { entry: editing.entry }),
      series: editing?.series ?? null,
      original,
      next: draft,
      scope: choice.scope,
      sendUpdates: guests ? choice.sendUpdates : "none",
    });
    return true;
  };

  const saveEditor = async (draft: EventDraft, original: EventDraft | null) => {
    if (editor === null) return;
    if (await save(draft, original, editor)) setEditor(null);
  };

  const saveQuick = async () => {
    if (quick === null) return;
    const draft = quick;
    setQuick(null);
    if (!(await save(draft, null))) setQuick(draft);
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

  const goToDay = (day: CivilDate) => route.show({ date: day === today ? null : day, view: "day" });

  const onCreateRequest = useEffectEvent(() => {
    if (load.status === "ready") createAtNextSlot();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the sidebar's New event button lives outside this page
  useEffect(() => store.handleCreate(() => onCreateRequest()), []);

  const pageKeysFree = () =>
    editor === null && quick === null && prompt === null && load.status === "ready";

  const onCommand = useEffectEvent((command: KeybindingCommand) => {
    if (!pageKeysFree()) return false;
    const handlers: Partial<Record<KeybindingCommand, () => void>> = {
      "panther.calendar.day": () => setView("day"),
      "panther.calendar.week": () => setView("week"),
      "panther.calendar.month": () => setView("month"),
      "panther.calendar.agenda": () => setView("agenda"),
      "panther.calendar.today": () => setAnchor(null),
      "panther.calendar.next": () => setAnchor(shiftAnchor(view, anchor, 1)),
      "panther.calendar.previous": () => setAnchor(shiftAnchor(view, anchor, -1)),
      "panther.calendar.newEvent": createAtNextSlot,
      "panther.calendar.refresh": () => void store.refresh(true),
    };
    const handler = handlers[command];
    if (!handler) return false;
    handler();
    setSelected(null);
  });

  const onEscape = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "Escape" || selected === null || !pageKeysFree()) return false;
    setSelected(null);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- registers Google Calendar's single-key shortcuts with the shortcut dispatcher
  useEffect(
    () =>
      registerPageCommands(
        "calendar",
        (command) => onCommand(command),
        (event) => onEscape(event),
      ),
    [],
  );

  const selectEntry = (entry: CalendarEntry, element: Element) =>
    setSelected((current) =>
      current?.key === entry.key ? null : { key: entry.key, anchor: element },
    );

  const openLinkedEvent = useEffectEvent(() => {
    const entry = visible.find((candidate) => candidate.event.id === route.event);
    const element =
      entry === undefined
        ? null
        : document.querySelector(`[data-entry-key="${CSS.escape(entry.key)}"]`);
    if (entry !== undefined && element !== null) {
      element.scrollIntoView({ block: "nearest" });
      setSelected({ key: entry.key, anchor: element });
    }
    route.clearEvent();
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a link (Home's Prep) names an event to open; its rendered chip anchors the details
  useEffect(() => {
    if (route.event === null || !eventsLoaded) return;
    const frame = requestAnimationFrame(() => openLinkedEvent());
    return () => cancelAnimationFrame(frame);
  }, [route.event, eventsLoaded]);

  const newEventColor =
    calendarsById.get(quick?.calendarId ?? store.defaultCalendarId())?.backgroundColor ?? "#1a73e8";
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
            eventsLoaded={eventsLoaded}
            defaultEventLength={settings.defaultEventLength}
            onCreate={openCreate}
            onMoveEntry={(entry, start, end) => void moveEntry(entry, start, end)}
            pending={quick === null ? null : { ...quickRange(quick), title: quick.summary }}
            newEventColor={newEventColor}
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
  // The quick-create card points at the placeholder in the grid, or where the click landed.
  const quickAnchor = () =>
    document.querySelector("[data-pending-event]") ?? {
      getBoundingClientRect: () =>
        DOMRect.fromRect({
          x: lastPointer.current.x,
          y: lastPointer.current.y,
          width: 0,
          height: 0,
        }),
    };
  const emptyHint =
    ready &&
    eventsLoaded &&
    view !== "agenda" &&
    visible.length === 0 &&
    snapshot.rangeError === null
      ? EMPTY_HINTS[view]
      : null;

  return (
    <PantherPage title="Calendar">
      {editor !== null ? (
        <EventEditor
          key={editor.session.id}
          session={editor.session}
          calendars={calendars}
          displayTimeZone={timeZone}
          onCancel={() => setEditor(null)}
          onSave={(draft, original) => void saveEditor(draft, original)}
        />
      ) : null}
      {/* Kept mounted under the editor so the grid returns where it was. */}
      <div
        className={cn("relative flex min-h-0 flex-1", editor !== null && "hidden")}
        onPointerDownCapture={(event) => {
          lastPointer.current = { x: event.clientX, y: event.clientY };
        }}
      >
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
                  {todayShortcut ? <Kbd>{todayShortcut}</Kbd> : null}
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
              {sidebarVisible ? null : (
                <Tooltip>
                  <TooltipTrigger
                    render={
                      <Button
                        size="icon-sm"
                        variant="outline"
                        aria-label="New event"
                        onClick={createAtNextSlot}
                      />
                    }
                  >
                    <PlusIcon />
                  </TooltipTrigger>
                  <TooltipPopup>
                    New event {newEventShortcut ? <Kbd>{newEventShortcut}</Kbd> : null}
                  </TooltipPopup>
                </Tooltip>
              )}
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
        {emptyHint === null ? null : (
          <p className="pointer-events-none absolute inset-x-0 bottom-6 z-40 flex justify-center">
            <span className="rounded-full border bg-background/90 px-3 py-1 text-muted-foreground text-xs shadow-xs/5">
              {emptyHint}
            </span>
          </p>
        )}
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
            padding="none"
            className="w-[28rem]"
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

      <Popover
        open={quick !== null}
        onOpenChange={(open) => {
          if (!open) setQuick(null);
        }}
        modal={false}
      >
        {quick !== null ? (
          <PopoverPopup
            anchor={quickAnchor}
            side="left"
            align="start"
            sideOffset={12}
            padding="none"
            className="w-[28rem]"
          >
            <QuickCreate
              draft={quick}
              calendars={calendars}
              displayTimeZone={timeZone}
              hour12={settings.hour12}
              onChange={setQuick}
              onSave={() => void saveQuick()}
              onMoreOptions={() => openNewEditor(quick)}
              onClose={() => setQuick(null)}
            />
          </PopoverPopup>
        ) : null}
      </Popover>
      {prompt !== null ? <ChangeDialog prompt={prompt} /> : null}
    </PantherPage>
  );
}
