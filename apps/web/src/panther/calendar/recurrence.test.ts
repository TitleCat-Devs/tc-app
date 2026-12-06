import { describe, expect, it } from "vite-plus/test";

import { type Repeat, buildRule, describeRule, endSeriesBefore, parseRepeat } from "./recurrence";

const never = { kind: "never" } as const;

describe("buildRule", () => {
  it.each([
    [
      "weekly on the start's weekday",
      { kind: "weekly", end: never, rule: null },
      "RRULE:FREQ=WEEKLY;BYDAY=TU",
    ],
    [
      "weekdays",
      { kind: "weekdays", end: never, rule: null },
      "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR",
    ],
    [
      "nth weekday of the month",
      { kind: "monthly-weekday", end: never, rule: null },
      "RRULE:FREQ=MONTHLY;BYDAY=2TU",
    ],
    [
      "day of the month",
      { kind: "monthly-day", end: never, rule: null },
      "RRULE:FREQ=MONTHLY;BYMONTHDAY=8",
    ],
    [
      "until a date, as a UTC instant for timed events",
      { kind: "daily", end: { kind: "until", date: "2027-01-31" }, rule: null },
      "RRULE:FREQ=DAILY;UNTIL=20270131T235959Z",
    ],
    [
      "a number of times",
      { kind: "yearly", end: { kind: "count", count: 5 }, rule: null },
      "RRULE:FREQ=YEARLY;COUNT=5",
    ],
  ] satisfies Array<[string, Repeat, string]>)("%s", (_name, repeat, expected) => {
    expect(buildRule(repeat, "2026-12-08", false)).toBe(expected);
  });

  it("uses the last weekday when the date is in the month's final week", () => {
    expect(
      buildRule({ kind: "monthly-weekday", end: never, rule: null }, "2026-12-29", false),
    ).toBe("RRULE:FREQ=MONTHLY;BYDAY=-1TU");
  });

  it("uses a date for all-day series ends", () => {
    expect(
      buildRule(
        { kind: "daily", end: { kind: "until", date: "2027-01-31" }, rule: null },
        "2026-12-08",
        true,
      ),
    ).toBe("RRULE:FREQ=DAILY;UNTIL=20270131");
  });
});

describe("parseRepeat", () => {
  it.each([
    ["RRULE:FREQ=WEEKLY;BYDAY=TU", { kind: "weekly", end: never, rule: null }],
    ["RRULE:FREQ=WEEKLY;WKST=SU;BYDAY=TU;INTERVAL=1", { kind: "weekly", end: never, rule: null }],
    [
      "RRULE:FREQ=MONTHLY;BYDAY=2TU;COUNT=3",
      { kind: "monthly-weekday", end: { kind: "count", count: 3 }, rule: null },
    ],
    [
      "RRULE:FREQ=DAILY;UNTIL=20270131T045959Z",
      { kind: "daily", end: { kind: "until", date: "2027-01-31" }, rule: null },
    ],
    [
      "RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=TU",
      { kind: "custom", end: never, rule: "RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=TU" },
    ],
    [
      "RRULE:FREQ=WEEKLY;BYDAY=MO,WE",
      { kind: "custom", end: never, rule: "RRULE:FREQ=WEEKLY;BYDAY=MO,WE" },
    ],
  ] satisfies Array<[string, Repeat]>)("%s", (rule, expected) => {
    expect(parseRepeat([rule], "2026-12-08")).toEqual(expected);
  });

  it("treats rules with exceptions as custom so they are kept", () => {
    expect(parseRepeat(["RRULE:FREQ=DAILY", "EXDATE:20261210T090000Z"], "2026-12-08").kind).toBe(
      "custom",
    );
  });
});

describe("describeRule", () => {
  it.each([
    ["RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR", "Weekly on weekdays"],
    ["RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE", "Every 2 weeks on Monday and Wednesday"],
    ["RRULE:FREQ=MONTHLY;BYDAY=-1FR;COUNT=4", "Monthly on the last Friday, 4 times"],
  ])("%s", (rule, expected) => {
    expect(describeRule([rule])).toBe(expected);
  });
});

describe("endSeriesBefore", () => {
  it("ends a timed series one second before the occurrence and drops COUNT", () => {
    expect(
      endSeriesBefore(["RRULE:FREQ=DAILY;COUNT=10", "EXDATE:20261209T140000Z"], {
        dateTime: "2026-12-10T09:00:00-05:00",
      }),
    ).toEqual(["RRULE:FREQ=DAILY;UNTIL=20261210T135959Z", "EXDATE:20261209T140000Z"]);
  });

  it("ends an all-day series on the previous day", () => {
    expect(endSeriesBefore(["RRULE:FREQ=WEEKLY;UNTIL=20270101"], { date: "2026-12-01" })).toEqual([
      "RRULE:FREQ=WEEKLY;UNTIL=20261130",
    ]);
  });
});
