import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { describe, expect, it } from "vite-plus/test";

import type { AttentionItem } from "../titlecat/workspaceApi";
import {
  activeSessions,
  attentionChip,
  attentionPrompt,
  attentionSummary,
  attentionTarget,
  firstNameFrom,
  greetingFor,
  groupAttention,
  newThreadHref,
  nextMeeting,
  startsIn,
  upcomingEvents,
  type CalendarEvent,
} from "./homeLogic";

const item = (overrides: Partial<AttentionItem> & { id: string }): AttentionItem => ({
  kind: "linear_task",
  title: `Item ${overrides.id}`,
  ...overrides,
});

describe("greeting", () => {
  it("follows the time of day", () => {
    expect(greetingFor(new Date(2026, 11, 6, 7))).toBe("Good morning");
    expect(greetingFor(new Date(2026, 11, 6, 13))).toBe("Good afternoon");
    expect(greetingFor(new Date(2026, 11, 6, 2))).toBe("Good evening");
  });

  it("reads a first name from a display name or an email", () => {
    expect(firstNameFrom("Sam Lee")).toBe("Sam");
    expect(firstNameFrom("sam.lee@titlecat.com")).toBe("Sam");
    expect(firstNameFrom("  ")).toBeNull();
    expect(firstNameFrom(undefined)).toBeNull();
  });
});

describe("groupAttention", () => {
  it("sorts items into decision, replies, tasks and waiting, keeping server order", () => {
    const groups = groupAttention(
      [
        item({ id: "a" }),
        item({ id: "b", drafts: [{ subject: "Re: delay" }] }),
        item({ id: "c", input_question: "Which range?" }),
        item({ id: "d" }),
      ],
      [item({ id: "w", waiting: true }), item({ id: "a" })],
    );
    expect(groups.map((group) => [group.id, group.items.map((entry) => entry.id)])).toEqual([
      ["decision", ["c"]],
      ["replies", ["b"]],
      ["tasks", ["a", "d"]],
      ["waiting", ["w"]],
    ]);
    expect(attentionSummary(groups)).toBe(
      "1 needs your decision, 1 reply to review and 2 tasks are on your list.",
    );
  });

  it("says so when nothing needs the user", () => {
    expect(attentionSummary(groupAttention([], [item({ id: "w", waiting: true })]))).toBe(
      "Nothing needs you right now.",
    );
  });
});

describe("attentionChip", () => {
  const now = new Date(2026, 11, 6, 9);
  const label = (overrides: Partial<AttentionItem>) =>
    attentionChip(item({ id: "a", ...overrides }), now)?.label;

  it("says what a due date means relative to today", () => {
    expect(label({ due_date: "2026-12-03" })).toBe("Overdue 3d");
    expect(label({ due_date: "2026-12-06" })).toBe("Due today");
    expect(label({ due_date: "2026-12-08" })).toBe("Due in 2d");
    expect(label({ due_date: "2026-12-31" })).toBe("Due Dec 31");
  });

  it("names the check-in for waiting work and the age of other open work", () => {
    expect(label({ waiting: true, review_at: "2026-12-14T15:00:00Z" })).toBe(
      "Waiting · check Dec 14",
    );
    expect(label({ updated_at: new Date(2026, 10, 1, 9).toISOString() })).toBe("Open 35d");
  });
});

describe("prompts", () => {
  it("builds a /new link carrying the item as context", () => {
    const prompt = attentionPrompt(
      item({
        id: "a",
        identifier: "TIT-1",
        title: "Kitsap delay",
        companies: [{ name: "Cascade Title" }],
        sources: [{ url: "https://linear.app/x" }],
      }),
    );
    expect(prompt).toContain("TIT-1 Kitsap delay");
    expect(prompt).toContain("Companies: Cascade Title");
    expect(prompt).toContain("Sources: https://linear.app/x");
    const href = newThreadHref(prompt);
    expect(href.startsWith("/new?prompt=")).toBe(true);
    expect(new URLSearchParams(href.slice("/new".length)).get("prompt")).toBe(prompt);
  });
});

describe("activeSessions", () => {
  const thread = (id: string, overrides: Partial<EnvironmentThreadShell>): EnvironmentThreadShell =>
    ({
      environmentId: "env",
      id,
      title: id,
      archivedAt: null,
      deletedAt: null,
      updatedAt: "2026-12-06T08:00:00.000Z",
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      pendingBackgroundTasks: [],
      runtime: null,
      source: { tags: [] },
      ...overrides,
    }) as unknown as EnvironmentThreadShell;

  it("lists running and waiting-on-you threads, those asking for the user first", () => {
    const sessions = activeSessions([
      thread("idle", {}),
      thread("working", {
        runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
        updatedAt: "2026-12-06T09:00:00.000Z",
      }),
      thread("asking", { hasPendingUserInput: true }),
      thread("archived", { hasPendingUserInput: true, archivedAt: "2026-12-01T00:00:00.000Z" }),
      thread("brief", {
        runtime: { status: "running" } as EnvironmentThreadShell["runtime"],
        source: { tags: ["panther-brief"] } as unknown as EnvironmentThreadShell["source"],
      }),
    ]);
    expect(sessions.map((session) => [session.thread.id, session.label])).toEqual([
      ["asking", "Needs your answer"],
      ["working", "Working"],
    ]);
  });
});

describe("calendar", () => {
  const now = new Date("2026-12-06T15:00:00Z");
  const events: ReadonlyArray<CalendarEvent> = [
    {
      id: "past",
      start: { dateTime: "2026-12-06T13:00:00Z" },
      end: { dateTime: "2026-12-06T14:00:00Z" },
    },
    {
      id: "meet",
      summary: "Standup",
      start: { dateTime: "2026-12-06T16:00:00Z" },
      end: { dateTime: "2026-12-06T16:15:00Z" },
      hangoutLink: "https://meet.google.com/abc",
    },
    {
      id: "declined",
      start: { dateTime: "2026-12-06T15:30:00Z" },
      end: { dateTime: "2026-12-06T18:00:00Z" },
      attendees: [{ self: true, responseStatus: "declined" }],
    },
    { id: "allday", summary: "Offsite", start: { date: "2026-12-06" } },
    {
      id: "tomorrow",
      start: { dateTime: "2026-12-07T17:00:00Z" },
      end: { dateTime: "2026-12-07T18:00:00Z" },
    },
  ];

  it("keeps today's remaining events, drops declined ones and finds Meet links", () => {
    expect(upcomingEvents(events, now).map((event) => [event.id, event.joinUrl])).toEqual([
      ["allday", null],
      ["meet", "https://meet.google.com/abc"],
    ]);
  });

  it("finds the next meeting today, else tomorrow's first within 36 hours", () => {
    const next = nextMeeting(events, now);
    expect(next?.id).toBe("meet");
    expect(startsIn(next!.start!, now)).toBe("in 1h");
    const evening = new Date("2026-12-06T20:00:00Z");
    expect(nextMeeting(events, evening)?.id).toBe("tomorrow");
    expect(nextMeeting(events, new Date("2026-12-08T09:00:00Z"))).toBeNull();
  });
});

describe("attentionTarget", () => {
  const issueId = "0b6c7d6e-5f0a-4a51-9d0f-0c9a3c1f2e11";
  const draftId = "6f1d2c3b-4a5e-4f60-8a7b-9c8d7e6f5a4b";

  it("opens a draft's review before its issue, and the issue otherwise", () => {
    expect(attentionTarget(item({ id: issueId, drafts: [{ id: draftId }] }))).toEqual({
      kind: "draft",
      draftId,
    });
    expect(attentionTarget(item({ id: issueId, drafts: [{ subject: "Legacy" }] }))).toEqual({
      kind: "issue",
      issueId,
    });
  });

  it("has no native view for a follow-up without an issue", () => {
    expect(attentionTarget(item({ id: "work:12" }))).toBeNull();
  });
});
