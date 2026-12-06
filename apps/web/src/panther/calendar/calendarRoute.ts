import { useNavigate, useSearch } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import type { CalendarView, CivilDate } from "./calendarTime";

/**
 * `/calendar?date=YYYY-MM-DD&view=day`; no date means today and no view means week. `event` names
 * a Google event id whose details open once it is on screen, then leaves the URL.
 */
export interface CalendarSearch {
  readonly date?: CivilDate | undefined;
  readonly view?: CalendarView | undefined;
  readonly event?: string | undefined;
}

const VIEWS: readonly CalendarView[] = ["day", "week", "month", "agenda"];
const DEFAULT_VIEW: CalendarView = "week";

function isCivilDate(value: unknown): value is CivilDate {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [year = 0, month = 0, day = 0] = value.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

export function parseCalendarSearch(raw: Record<string, unknown>): CalendarSearch {
  return {
    date: isCivilDate(raw.date) ? raw.date : undefined,
    view: VIEWS.find((view) => view === raw.view && view !== DEFAULT_VIEW),
    event: typeof raw.event === "string" && raw.event.length > 0 ? raw.event : undefined,
  };
}

/**
 * The calendar's shown date and view, kept in the URL so the sidebar and the page agree and
 * links, reloads and back/forward keep the place. `date: null` returns to today.
 */
export function useCalendarRoute() {
  // The sidebar follows the address, so it renders a moment before the calendar route matches.
  const search: CalendarSearch = useSearch({ from: "/_chat/calendar", shouldThrow: false }) ?? {};
  const navigate = useNavigate();
  const show = (next: { readonly date?: CivilDate | null; readonly view?: CalendarView }) => {
    const date = next.date === undefined ? search.date : (next.date ?? undefined);
    const view = next.view ?? search.view ?? DEFAULT_VIEW;
    void navigate({
      to: "/calendar",
      search: { date, view: view === DEFAULT_VIEW ? undefined : view },
    });
  };
  const clearEvent = () =>
    void navigate({
      to: "/calendar",
      search: { date: search.date, view: search.view },
      replace: true,
    });
  return {
    date: search.date ?? null,
    view: search.view ?? DEFAULT_VIEW,
    event: search.event ?? null,
    show,
    clearEvent,
  };
}

export function useNow() {
  const [now, setNow] = useState(Date.now);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- the current-time line and "today" follow the wall clock
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}
