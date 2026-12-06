import { describe, expect, it } from "vite-plus/test";

import type { GoogleEvent } from "./calendarApi";
import {
  conferenceChange,
  draftFromEvent,
  draftPatch,
  draftToBody,
  newDraft,
  rebaseOnSeries,
  withStart,
} from "./eventForm";

const ZONE = "America/New_York";

const meeting: GoogleEvent = {
  id: "evt",
  summary: "Harbor Point review",
  description: "<b>Agenda</b> to follow",
  start: { dateTime: "2026-12-11T15:00:00Z", timeZone: ZONE },
  end: { dateTime: "2026-12-11T15:45:00Z", timeZone: ZONE },
  attendees: [
    { email: "me@titlecat.com", self: true, responseStatus: "accepted", organizer: true },
    { email: "sam@example.com", responseStatus: "tentative", comment: "Running late" },
  ],
  reminders: { useDefault: true },
};

describe("newDraft → draftToBody", () => {
  it("builds a timed event in the chosen zone", () => {
    const draft = newDraft({
      calendarId: "primary",
      timeZone: ZONE,
      allDay: false,
      start: Date.parse("2026-12-07T14:00:00Z"),
      end: Date.parse("2026-12-07T15:00:00Z"),
    });
    const body = draftToBody({
      ...draft,
      summary: " Standup ",
      repeat: { kind: "weekdays", end: { kind: "never" }, rule: null },
      attendees: [{ email: "sam@example.com", optional: true }],
      useDefaultReminders: false,
      reminders: [{ method: "popup", minutes: 10 }],
    });
    expect(body).toMatchObject({
      summary: "Standup",
      start: { dateTime: "2026-12-07T14:00:00.000Z", timeZone: ZONE },
      end: { dateTime: "2026-12-07T15:00:00.000Z", timeZone: ZONE },
      recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"],
      attendees: [{ email: "sam@example.com", optional: true }],
      reminders: { useDefault: false, overrides: [{ method: "popup", minutes: 10 }] },
    });
  });

  it("sends all-day ends as the exclusive next day", () => {
    const draft = newDraft({
      calendarId: "primary",
      timeZone: ZONE,
      allDay: true,
      start: Date.parse("2026-12-07T05:00:00Z"),
      end: Date.parse("2026-12-09T05:00:00Z"),
    });
    expect(draft.endDate).toBe("2026-12-08");
    expect(draftToBody(draft)).toMatchObject({
      start: { date: "2026-12-07" },
      end: { date: "2026-12-09" },
    });
  });
});

describe("draftPatch", () => {
  const original = draftFromEvent("primary", meeting, ZONE);

  it("reads an event back in its own timezone", () => {
    expect(original).toMatchObject({
      startDate: "2026-12-11",
      startTime: "10:00",
      endTime: "10:45",
      timeZone: ZONE,
    });
  });

  it("sends nothing for an untouched form, so HTML descriptions survive", () => {
    expect(draftPatch(original, original)).toEqual({});
  });

  it("sends only changed fields and keeps guests' responses", () => {
    const patch = draftPatch(original, {
      ...original,
      location: "Room 4",
      attendees: [...original.attendees, { email: "kit@example.com", optional: false }],
    });
    expect(patch).toEqual({
      location: "Room 4",
      attendees: [
        { email: "me@titlecat.com", self: true, responseStatus: "accepted", organizer: true },
        { email: "sam@example.com", responseStatus: "tentative", comment: "Running late" },
        { email: "kit@example.com" },
      ],
    });
  });

  it("sends start and end together when either moves", () => {
    const patch = draftPatch(original, { ...original, endTime: "11:00" });
    expect(patch).toEqual({
      start: { dateTime: "2026-12-11T15:00:00.000Z", timeZone: ZONE },
      end: { dateTime: "2026-12-11T16:00:00.000Z", timeZone: ZONE },
    });
  });
});

describe("withStart", () => {
  it("keeps the duration when the start moves past midnight", () => {
    const draft = withStart(draftFromEvent("primary", meeting, ZONE), "2026-12-11", "23:30");
    expect([draft.endDate, draft.endTime]).toEqual(["2026-12-12", "00:15"]);
  });
});

describe("conferenceChange", () => {
  const draft = draftFromEvent("primary", meeting, ZONE);

  it("asks Google for a Meet link only when one is added", () => {
    expect(conferenceChange(draft, { ...draft, meet: true }, "req-1")).toEqual({
      conferenceData: {
        createRequest: { requestId: "req-1", conferenceSolutionKey: { type: "hangoutsMeet" } },
      },
    });
    expect(
      conferenceChange({ ...draft, meet: true }, { ...draft, meet: true }, "req-2"),
    ).toBeNull();
    expect(conferenceChange({ ...draft, meet: true }, draft, "req-3")).toEqual({
      conferenceData: null,
    });
  });
});

describe("rebaseOnSeries", () => {
  it("moves the series start by the occurrence's shift", () => {
    const series = draftFromEvent(
      "primary",
      {
        ...meeting,
        start: { dateTime: "2026-12-04T15:00:00Z", timeZone: ZONE },
        end: { dateTime: "2026-12-04T15:45:00Z", timeZone: ZONE },
      },
      ZONE,
    );
    const occurrence = draftFromEvent("primary", meeting, ZONE);
    const rebased = rebaseOnSeries(
      { ...occurrence, startTime: "11:00", endTime: "12:00" },
      occurrence,
      series,
    );
    expect(draftToBody(rebased)).toMatchObject({
      start: { dateTime: "2026-12-04T16:00:00.000Z" },
      end: { dateTime: "2026-12-04T17:00:00.000Z" },
    });
  });
});
