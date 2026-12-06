import { describe, expect, it } from "vite-plus/test";

import type { GoogleEvent } from "./calendarApi";
import { type CalendarEntry, daySegments, normalizeEvent } from "./calendarEvents";
import { hiddenCounts, layoutDay, layoutLanes } from "./calendarLayout";
import { daysInRange } from "./calendarTime";

const ZONE = "America/New_York";

function timed(id: string, start: string, end: string): CalendarEntry {
  const event: GoogleEvent = {
    id,
    start: { dateTime: `${start}-05:00` },
    end: { dateTime: `${end}-05:00` },
  };
  return normalizeEvent("primary", event, undefined, null, ZONE);
}

function allDay(id: string, start: string, end: string): CalendarEntry {
  return normalizeEvent(
    "primary",
    { id, start: { date: start }, end: { date: end } },
    undefined,
    null,
    ZONE,
  );
}

function placement(entries: CalendarEntry[], day = "2026-12-07") {
  return Object.fromEntries(
    layoutDay(daySegments(entries, day, ZONE)).map((segment) => [
      segment.entry.event.id,
      [segment.left, segment.width],
    ]),
  );
}

describe("layoutDay", () => {
  it("gives non-overlapping events the full width", () => {
    expect(
      placement([
        timed("a", "2026-12-07T09:00", "2026-12-07T10:00"),
        timed("b", "2026-12-07T10:00", "2026-12-07T11:00"),
      ]),
    ).toEqual({ a: [0, 1], b: [0, 1] });
  });

  it("splits a chain of overlaps into columns and widens events into free columns", () => {
    expect(
      placement([
        timed("long", "2026-12-07T09:00", "2026-12-07T12:00"),
        timed("first", "2026-12-07T09:30", "2026-12-07T10:30"),
        timed("second", "2026-12-07T09:45", "2026-12-07T10:15"),
        timed("later", "2026-12-07T11:00", "2026-12-07T11:30"),
      ]),
    ).toEqual({
      long: [0, 1 / 3],
      first: [1 / 3, 1 / 3],
      second: [2 / 3, 1 / 3],
      later: [1 / 3, 2 / 3],
    });
  });

  it("keeps short events from sharing a label line", () => {
    expect(
      placement([
        timed("a", "2026-12-07T09:00", "2026-12-07T09:05"),
        timed("b", "2026-12-07T09:10", "2026-12-07T09:30"),
      ]),
    ).toEqual({ a: [0, 0.5], b: [0.5, 0.5] });
  });

  it("clips overnight events to each day", () => {
    const overnight = timed("late", "2026-12-07T22:00", "2026-12-08T02:00");
    const minutes = (day: string) =>
      daySegments([overnight], day, ZONE).map((segment) => [
        segment.startMinute,
        segment.endMinute,
      ]);
    expect(minutes("2026-12-07")).toEqual([[1320, 1440]]);
    expect(minutes("2026-12-08")).toEqual([[0, 120]]);
  });
});

describe("layoutLanes", () => {
  const week = daysInRange({ start: "2026-12-06", end: "2026-12-13" });

  it("stacks overlapping multi-day events and clips them to the week", () => {
    const lanes = layoutLanes(
      [
        allDay("trip", "2026-12-04", "2026-12-09"),
        allDay("holiday", "2026-12-08", "2026-12-09"),
        allDay("conference", "2026-12-10", "2026-12-15"),
      ],
      week,
    );
    expect(
      lanes.map((lane) => [
        lane.entry.event.id,
        lane.startColumn,
        lane.endColumn,
        lane.lane,
        lane.continuesBefore,
        lane.continuesAfter,
      ]),
    ).toEqual([
      ["trip", 0, 3, 0, true, false],
      ["holiday", 2, 3, 1, false, false],
      ["conference", 4, 7, 0, false, true],
    ]);
  });

  it("hides what does not fit and counts it per day", () => {
    const lanes = layoutLanes(
      [
        allDay("a", "2026-12-07", "2026-12-08"),
        allDay("b", "2026-12-07", "2026-12-08"),
        allDay("c", "2026-12-07", "2026-12-08"),
        allDay("d", "2026-12-08", "2026-12-09"),
      ],
      week,
    );
    const { shown, hidden } = hiddenCounts(lanes, 7, 2);
    expect(shown.map((lane) => lane.entry.event.id)).toEqual(["a", "d"]);
    expect(hidden).toEqual([0, 2, 0, 0, 0, 0, 0]);
  });
});
