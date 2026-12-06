import { useSyncExternalStore } from "react";

import { toastManager } from "~/components/ui/toast";

import { isTitlecatNotConnected, isTitlecatSignInRequired } from "../titlecat/titlecatAdmin";
import { fetchConnections } from "../titlecat/workspaceApi";
import {
  type CalendarColors,
  type CalendarListEntry,
  type CalendarSettings,
  type GoogleEvent,
  fetchColors,
  fetchSettings,
  listCalendars,
  listEvents,
  setCalendarSelected,
} from "./calendarApi";
import { type CalendarEntry, compareEntries, entryKey, normalizeEvent } from "./calendarEvents";
import { browserTimeZone } from "./calendarTime";

const POLL_INTERVAL_MS = 120_000;

export type CalendarLoadState =
  | { readonly status: "loading" }
  | { readonly status: "signed-out" }
  | { readonly status: "needs-google" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready" };

export interface CalendarSnapshot {
  readonly load: CalendarLoadState;
  readonly settings: CalendarSettings & { readonly timeZone: string };
  readonly calendars: readonly CalendarListEntry[];
  readonly entries: readonly CalendarEntry[];
  readonly fetching: boolean;
  readonly rangeError: string | null;
  /** The range whose events have arrived, as `timeMin:timeMax`. */
  readonly loadedRange: string | null;
}

const DEFAULT_SETTINGS = {
  timeZone: browserTimeZone(),
  weekStart: 0,
  hour12: true,
  defaultEventLength: 60,
};

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

type Override = { readonly calendarId: string; readonly event: GoogleEvent } | null;

/**
 * Calendar data for the page: settings, the calendar list, and the events of the visible range
 * for every shown calendar. Edits apply at once as overrides and roll back if Google refuses them.
 */
export class CalendarStore {
  private listeners = new Set<() => void>();
  private load: CalendarLoadState = { status: "loading" };
  private settings: CalendarSnapshot["settings"] = DEFAULT_SETTINGS;
  private calendars: CalendarListEntry[] = [];
  private colors: CalendarColors | null = null;
  private base = new Map<string, Map<string, GoogleEvent>>();
  private overrides = new Map<string, Override>();
  private range: { readonly timeMin: number; readonly timeMax: number } | null = null;
  private fetchId = 0;
  private fetching = false;
  private rangeError: string | null = null;
  private mutationVersion = 0;
  private normalized = new WeakMap<GoogleEvent, CalendarEntry>();
  private snapshot: CalendarSnapshot;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private lastSyncedAt = 0;
  private loadedRange: string | null = null;
  private createHandler: (() => void) | null = null;

  constructor(private readonly onError: (title: string, message: string) => void) {
    this.snapshot = this.buildSnapshot();
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = () => this.snapshot;

  private emit() {
    this.snapshot = this.buildSnapshot();
    for (const listener of this.listeners) listener();
  }

  private buildSnapshot(): CalendarSnapshot {
    const calendarsById = new Map(this.calendars.map((calendar) => [calendar.id, calendar]));
    const shown = new Set(
      this.calendars
        .filter((calendar) => calendar.selected === true)
        .map((calendar) => calendar.id),
    );
    const entries: CalendarEntry[] = [];
    const add = (calendarId: string, event: GoogleEvent) => {
      if (!shown.has(calendarId)) return;
      let entry = this.normalized.get(event);
      if (entry === undefined || entry.calendarId !== calendarId) {
        entry = normalizeEvent(
          calendarId,
          event,
          calendarsById.get(calendarId),
          this.colors,
          this.settings.timeZone,
        );
        this.normalized.set(event, entry);
      }
      entries.push(entry);
    };
    for (const [calendarId, events] of this.base) {
      for (const event of events.values()) {
        if (!this.overrides.has(entryKey(calendarId, event.id))) add(calendarId, event);
      }
    }
    for (const override of this.overrides.values()) {
      if (override !== null) add(override.calendarId, override.event);
    }
    return {
      load: this.load,
      settings: this.settings,
      calendars: this.calendars,
      entries: entries.toSorted(compareEntries),
      fetching: this.fetching,
      rangeError: this.rangeError,
      loadedRange: this.loadedRange,
    };
  }

  private fail(error: unknown, title: string) {
    if (isTitlecatSignInRequired(error)) {
      this.load = { status: "signed-out" };
      this.emit();
      return;
    }
    if (isTitlecatNotConnected(error)) {
      this.load = { status: "needs-google" };
      this.emit();
      return;
    }
    this.onError(title, errorMessage(error));
  }

  async start() {
    this.load = { status: "loading" };
    this.emit();
    try {
      const connections = await fetchConnections();
      if (!connections.google.connected) {
        this.load = { status: "needs-google" };
        this.emit();
        return;
      }
      const [calendars, settings, colors] = await Promise.all([
        listCalendars(),
        fetchSettings(),
        fetchColors().catch(() => null),
      ]);
      this.calendars = calendars;
      this.settings = {
        ...settings,
        timeZone:
          settings.timeZone ??
          calendars.find((calendar) => calendar.primary)?.timeZone ??
          browserTimeZone(),
      };
      this.colors = colors;
      this.normalized = new WeakMap();
      this.base = new Map();
      this.loadedRange = null;
      this.load = { status: "ready" };
      this.emit();
      await this.fetchEvents();
    } catch (error) {
      if (isTitlecatSignInRequired(error)) {
        this.load = { status: "signed-out" };
      } else if (isTitlecatNotConnected(error)) {
        this.load = { status: "needs-google" };
      } else {
        this.load = { status: "error", message: errorMessage(error) };
      }
      this.emit();
    }
  }

  setRange(timeMin: number, timeMax: number) {
    if (this.range?.timeMin === timeMin && this.range.timeMax === timeMax) return;
    this.range = { timeMin, timeMax };
    if (this.load.status === "ready") void this.fetchEvents();
  }

  /** Reloads the visible range; `withCalendars` also reloads the calendar list. */
  async refresh(withCalendars = false) {
    if (this.load.status !== "ready") {
      await this.start();
      return;
    }
    if (withCalendars) {
      try {
        this.calendars = await listCalendars();
        this.emit();
      } catch (error) {
        this.fail(error, "Couldn't refresh your calendars");
      }
    }
    await this.fetchEvents();
  }

  private async fetchEvents() {
    const range = this.range;
    if (range === null || this.load.status !== "ready") return;
    const id = ++this.fetchId;
    const version = this.mutationVersion;
    const calendarIds = this.calendars
      .filter((calendar) => calendar.selected === true)
      .map((calendar) => calendar.id);
    this.fetching = true;
    this.emit();
    const results = await Promise.allSettled(
      calendarIds.map((calendarId) => listEvents(calendarId, range.timeMin, range.timeMax)),
    );
    if (id !== this.fetchId) return;
    this.fetching = false;
    if (version !== this.mutationVersion) {
      // An edit landed mid-fetch; this page may predate it, so fetch again rather than flicker.
      this.emit();
      if (this.overrides.size === 0) void this.fetchEvents();
      return;
    }
    const failures: string[] = [];
    let firstError: unknown = null;
    results.forEach((result, index) => {
      const calendarId = calendarIds[index]!;
      if (result.status === "fulfilled") {
        this.base.set(calendarId, new Map(result.value.map((event) => [event.id, event])));
      } else {
        firstError ??= result.reason;
        failures.push(
          this.calendars.find((calendar) => calendar.id === calendarId)?.summary ?? calendarId,
        );
      }
    });
    for (const calendarId of this.base.keys()) {
      if (!calendarIds.includes(calendarId)) this.base.delete(calendarId);
    }
    if (firstError !== null && failures.length === calendarIds.length) {
      if (isTitlecatSignInRequired(firstError) || isTitlecatNotConnected(firstError)) {
        this.fail(firstError, "Couldn't load events");
        return;
      }
    }
    this.rangeError =
      failures.length === 0
        ? null
        : `Couldn't load ${failures.join(", ")}: ${errorMessage(firstError)}`;
    this.lastSyncedAt = Date.now();
    this.loadedRange = `${range.timeMin}:${range.timeMax}`;
    this.emit();
  }

  startPolling() {
    const tick = () => {
      if (document.visibilityState === "visible") void this.fetchEvents();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible" && Date.now() - this.lastSyncedAt > 60_000) {
        void this.fetchEvents();
      }
    };
    this.pollTimer = setInterval(tick, POLL_INTERVAL_MS);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      if (this.pollTimer !== null) clearInterval(this.pollTimer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }

  async toggleCalendar(calendarId: string) {
    const calendar = this.calendars.find((candidate) => candidate.id === calendarId);
    if (calendar === undefined) return;
    const selected = calendar.selected !== true;
    const setSelected = (value: boolean) => {
      this.calendars = this.calendars.map((candidate) =>
        candidate.id === calendarId ? { ...candidate, selected: value } : candidate,
      );
      this.emit();
    };
    setSelected(selected);
    if (selected) void this.fetchEvents();
    try {
      await setCalendarSelected(calendarId, selected);
    } catch (error) {
      setSelected(!selected);
      this.fail(error, `Couldn't ${selected ? "show" : "hide"} ${calendar.summary}`);
    }
  }

  /**
   * Shows `optimistic` for `key` (null hides it) while `request` runs, then keeps Google's answer
   * or restores the previous state. Resolves to Google's event, or null on failure.
   */
  async mutate(
    target: { readonly key: string; readonly calendarId: string },
    optimistic: Override,
    request: () => Promise<{ readonly calendarId: string; readonly event: GoogleEvent } | null>,
    failureTitle: string,
  ) {
    this.mutationVersion++;
    this.overrides.set(target.key, optimistic);
    this.emit();
    try {
      const result = await request();
      this.overrides.delete(target.key);
      const [calendarId, eventId] = target.key.split("\u0000");
      if (calendarId !== undefined && eventId !== undefined)
        this.base.get(calendarId)?.delete(eventId);
      if (result !== null) {
        const events = this.base.get(result.calendarId) ?? new Map<string, GoogleEvent>();
        events.set(result.event.id, result.event);
        this.base.set(result.calendarId, events);
      }
      this.mutationVersion++;
      this.emit();
      return result;
    } catch (error) {
      this.overrides.delete(target.key);
      this.mutationVersion++;
      this.emit();
      this.fail(error, failureTitle);
      return null;
    }
  }

  /** Runs a change Google applies to many occurrences, then reloads the range. */
  async runSeriesChange(request: () => Promise<unknown>, failureTitle: string) {
    this.mutationVersion++;
    try {
      await request();
      return true;
    } catch (error) {
      this.fail(error, failureTitle);
      return false;
    } finally {
      this.mutationVersion++;
      void this.fetchEvents();
    }
  }

  /** The calendar new events go to: the primary one, else the first writable shown one. */
  defaultCalendarId() {
    const writable = this.calendars.filter(
      (calendar) =>
        calendar.selected && (calendar.accessRole === "owner" || calendar.accessRole === "writer"),
    );
    return (
      (this.calendars.find((calendar) => calendar.primary) ?? writable[0] ?? this.calendars[0])
        ?.id ?? "primary"
    );
  }

  /** The page owns the event editor; the sidebar's Create button reaches it through here. */
  handleCreate(handler: () => void) {
    this.createHandler = handler;
    return () => {
      if (this.createHandler === handler) this.createHandler = null;
    };
  }

  requestCreate() {
    this.createHandler?.();
  }

  insertFetched(calendarId: string, event: GoogleEvent) {
    const events = this.base.get(calendarId) ?? new Map<string, GoogleEvent>();
    events.set(event.id, event);
    this.base.set(calendarId, events);
    this.emit();
  }
}

function showError(title: string, description: string) {
  toastManager.add({ type: "error", title, description });
}

/** One store for the Calendar page and its sidebar, kept across visits so returning is instant. */
export const calendarStore = new CalendarStore(showError);

export function useCalendarSnapshot() {
  return useSyncExternalStore(calendarStore.subscribe, calendarStore.getSnapshot);
}
