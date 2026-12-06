import { describe, expect, it } from "vite-plus/test";

import {
  addMonths,
  epochToCivilDate,
  minutesIntoDay,
  shiftAnchor,
  visibleRange,
  zonedTimeToEpoch,
} from "./calendarTime";
import { parseCalendarSearch } from "./calendarRoute";

describe("zonedTimeToEpoch", () => {
  it.each([
    ["New York winter", "2026-01-15", 9 * 60, "America/New_York", "2026-01-15T14:00:00.000Z"],
    ["New York summer", "2026-07-15", 9 * 60, "America/New_York", "2026-07-15T13:00:00.000Z"],
    ["half-hour zone", "2026-03-01", 0, "Asia/Kolkata", "2026-02-28T18:30:00.000Z"],
    [
      "skipped spring-forward hour",
      "2026-03-08",
      2 * 60 + 30,
      "America/New_York",
      "2026-03-08T07:30:00.000Z",
    ],
    [
      "repeated fall-back hour takes the first",
      "2026-11-01",
      60 + 30,
      "America/New_York",
      "2026-11-01T05:30:00.000Z",
    ],
    [
      "day after a DST change starts at midnight",
      "2026-03-09",
      0,
      "America/New_York",
      "2026-03-09T04:00:00.000Z",
    ],
  ])("%s", (_name, day, minutes, zone, expected) => {
    expect(new Date(zonedTimeToEpoch(day, minutes, zone)).toISOString()).toBe(expected);
  });

  it("round-trips through the zone's wall clock", () => {
    const epoch = Date.parse("2026-12-06T23:45:00Z");
    expect(epochToCivilDate(epoch, "Asia/Tokyo")).toBe("2026-12-07");
    expect(minutesIntoDay(epoch, "Asia/Tokyo")).toBe(8 * 60 + 45);
    expect(zonedTimeToEpoch("2026-12-07", 8 * 60 + 45, "Asia/Tokyo")).toBe(epoch);
  });
});

describe("visibleRange", () => {
  it.each([
    ["week from Sunday", "week", "2026-12-09", 0, { start: "2026-12-06", end: "2026-12-13" }],
    ["week from Monday", "week", "2026-12-06", 1, { start: "2026-11-30", end: "2026-12-07" }],
    [
      "month fills whole weeks",
      "month",
      "2026-02-14",
      0,
      { start: "2026-02-01", end: "2026-03-01" },
    ],
    [
      "month spills into neighbours",
      "month",
      "2026-12-25",
      1,
      { start: "2026-11-30", end: "2027-01-04" },
    ],
    ["day", "day", "2026-12-31", 0, { start: "2026-12-31", end: "2027-01-01" }],
  ] as const)("%s", (_name, view, anchor, weekStart, expected) => {
    expect(visibleRange(view, anchor, weekStart)).toEqual(expected);
  });
});

describe("month arithmetic", () => {
  it("clamps to the last day of shorter months", () => {
    expect(addMonths("2026-01-31", 1)).toBe("2026-02-28");
    expect(shiftAnchor("month", "2026-03-31", -1)).toBe("2026-02-28");
    expect(addMonths("2026-12-15", 1)).toBe("2027-01-15");
  });
});

describe("parseCalendarSearch", () => {
  it.each([
    [
      "keeps a real date and view",
      { date: "2026-12-08", view: "day" },
      { date: "2026-12-08", view: "day" },
    ],
    ["drops the default view", { view: "week" }, { date: undefined, view: undefined }],
    ["drops an impossible date", { date: "2026-02-30" }, { date: undefined, view: undefined }],
    ["drops junk", { date: 20261208, view: "year" }, { date: undefined, view: undefined }],
  ])("%s", (_name, raw, expected) => {
    expect(parseCalendarSearch(raw)).toEqual(expected);
  });
});
