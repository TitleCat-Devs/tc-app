import { createFileRoute } from "@tanstack/react-router";

import { CalendarPage } from "../panther/calendar/CalendarPage";
import { type CalendarSearch, parseCalendarSearch } from "../panther/calendar/calendarRoute";

export const Route = createFileRoute("/_chat/calendar")({
  validateSearch: (raw: Record<string, unknown>): CalendarSearch => parseCalendarSearch(raw),
  component: CalendarPage,
});
