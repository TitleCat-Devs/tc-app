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
  upcomingEvents,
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

  it("labels due dates relative to today", () => {
    expect(attentionChip(item({ id: "a", due_date: "2026-12-05" }), now)?.label).toBe("Overdue");
    expect(attentionChip(item({ id: "a", due_date: "2026-12-06" }), now)?.label).toBe("Due today");
    expect(attentionChip(item({ id: "a", due_date: "2026-12-09" }), now)?.label).toBe("Due Dec 9");
  });

  it("uses the check-in date for waiting work and age otherwise", () => {
    expect(
      attentionChip(item({ id: "a", waiting: true, review_at: "2026-12-07T15:00:00Z" }), now)
        ?.label,
    ).toBe("Check tomorrow");
    expect(
      attentionChip(item({ id: "a", updated_at: new Date(2026, 11, 3, 9).toISOString() }), now)
        ?.label,
    ).toBe("3d");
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
    ]);
    expect(sessions.map((session) => [session.thread.id, session.label])).toEqual([
      ["asking", "Needs your answer"],
      ["working", "Working"],
    ]);
  });
});

describe("upcomingEvents", () => {
  it("keeps today's remaining events, drops declined ones and finds Meet links", () => {
    const now = new Date("2026-12-06T15:00:00Z");
    const events = upcomingEvents(
      [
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
          start: { dateTime: "2026-12-06T17:00:00Z" },
          end: { dateTime: "2026-12-06T18:00:00Z" },
          attendees: [{ self: true, responseStatus: "declined" }],
        },
        { id: "allday", summary: "Offsite", start: { date: "2026-12-06" } },
      ],
      now,
    );
    expect(events.map((event) => [event.id, event.joinUrl])).toEqual([
      ["allday", null],
      ["meet", "https://meet.google.com/abc"],
    ]);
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
