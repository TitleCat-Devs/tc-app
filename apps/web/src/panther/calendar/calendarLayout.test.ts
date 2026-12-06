import { describe, expect, it } from "vite-plus/test";

import type { GoogleEvent } from "./calendarApi";
import { type CalendarEntry, daySegments, normalizeEvent } from "./calendarEvents";
import { hiddenCounts, initialScrollMinute, layoutDay, layoutLanes } from "./calendarLayout";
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

describe("initialScrollMinute", () => {
  it.each([
    ["opens at 8 AM with no events", null, 600, 8 * 60],
    ["keeps 8 AM when the first event is on screen", 9 * 60 + 30, 600, 8 * 60],
    ["starts an hour before an early event", 6 * 60 + 30, 600, 5 * 60 + 30],
    ["starts an hour before an evening-only week", 18 * 60, 360, 17 * 60],
    ["never scrolls past the end of the day", 23 * 60, 600, 14 * 60],
    ["never above midnight", 15, 600, 0],
  ])("%s", (_name, firstStart, viewport, expected) => {
    expect(initialScrollMinute(firstStart, viewport)).toBe(expected);
  });
});

describe("Google's event shape", () => {
  it("places an event by its offset, not the organizer's zone", () => {
    // As events.list returns it: the offset of the calendar's zone plus the organizer's zone.
    const entry = normalizeEvent(
      "me@example.com",
      {
        id: "abc_20261208T190000Z",
        start: { dateTime: "2026-12-08T20:00:00+01:00", timeZone: "America/Los_Angeles" },
        end: { dateTime: "2026-12-08T20:30:00+01:00", timeZone: "America/Los_Angeles" },
      },
      undefined,
      null,
      "Europe/Stockholm",
    );
    expect(daySegments([entry], "2026-12-08", "Europe/Stockholm")).toMatchObject([
      { startMinute: 20 * 60, endMinute: 20 * 60 + 30 },
    ]);
  });
});
