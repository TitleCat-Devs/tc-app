import { describe, expect, it } from "vite-plus/test";

import type { AttentionItem } from "../titlecat/workspaceApi";
import {
  attentionChip,
  attentionPrompt,
  attentionForView,
  agendaForToday,
  attentionTarget,
  isHomeView,
  groupAttention,
  nextAttentionDeadline,
  upcomingMeetings,
  startsIn,
  type CalendarEvent,
} from "./homeLogic";
import { supportDecisions } from "./inbox";
import type { SupportRow, WorkPage } from "./workApi";
import {
  hasDeliveryIssue,
  linkSupportCases,
  nextKitDeadline,
  supportActionLabel,
  supportActions,
  visibleCases,
} from "./workLogic";

const item = (overrides: Partial<AttentionItem> & { id: string }): AttentionItem => ({
  kind: "linear_task",
  title: `Item ${overrides.id}`,
  ...overrides,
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
  });

  it("keeps decisions, drafts and urgent work visible without promoting the whole backlog", () => {
    const now = new Date(2026, 11, 6, 10);
    const later = new Date(2026, 11, 6, 11);
    const groups = groupAttention(
      [
        item({ id: "ordinary", due_date: "2026-12-07" }),
        item({
          id: "question",
          companies: [{ name: "Agency" }],
          input_question: "Which survey?",
          drafts: [{ to: "team@example.com" }],
        }),
        item({ id: "draft", drafts: [{ subject: "Re: survey" }] }),
        item({ id: "urgent", priority: 1 }),
        item({ id: "today", due_date: "2026-12-06" }),
        item({ id: "late", due_date: "2026-12-03" }),
      ],
      [
        item({ id: "question", waiting: true }),
        item({ id: "checkpoint", due_date: "2026-12-05", review_at: later.toISOString() }),
      ],
    );
    const visible = (at: Date, filter = "") =>
      attentionForView(groups, "needs", at, filter).flatMap((group) =>
        group.items.map((row) => row.id),
      );
    expect(visible(now)).toEqual(["question", "draft", "urgent", "today", "late"]);
    expect(nextAttentionDeadline(groups, now.getTime())).toBe(later.getTime());
    expect(visible(later)).toContain("checkpoint");
    const midnight = new Date(2026, 11, 7).getTime();
    expect(nextAttentionDeadline(groups, later.getTime())).toBe(midnight);
    expect(nextAttentionDeadline(groups, midnight)).toBeNull();
    expect(visible(now, "SURVEY agency")).toEqual(["question"]);
    expect(visible(now, "team@")).toEqual(["question"]);
    expect(attentionForView(groups, "waiting", now, "")[0]?.items[0]?.waiting).toBe(true);
    expect(attentionForView(groups, "tasks", now, "")[0]?.items[0]?.id).toBe("ordinary");
  });

  it("supports older group links without accepting arbitrary keys as views", () => {
    expect(
      [
        "needs",
        "waiting",
        "activity",
        "running",
        "tasks",
        "today",
        "automations",
        "replies",
        "decision",
      ].every(isHomeView),
    ).toBe(true);
    expect([null, 42, "all", "valueOf", "__proto__"].some(isHomeView)).toBe(false);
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

  it("uses actual check-ins, without treating the last edit as the task start", () => {
    expect(label({ waiting: true, review_at: new Date(2026, 11, 14, 14).toISOString() })).toBe(
      "Check Dec 14",
    );
    expect(label({ updated_at: new Date(2026, 10, 1, 9).toISOString() })).toBeUndefined();
  });
});

describe("prompts", () => {
  it("carries the item and its sources into a draft", () => {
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

  it("finds upcoming meetings today and tomorrow within 36 hours", () => {
    const next = upcomingMeetings(events, now);
    expect(next.map((event) => event.id)).toEqual(["meet", "tomorrow"]);
    expect(startsIn(next[0]!.start!, now)).toBe("in 1h");
    const evening = new Date("2026-12-06T20:00:00Z");
    expect(upcomingMeetings(events, evening)[0]?.id).toBe("tomorrow");
    expect(upcomingMeetings(events, new Date("2026-12-08T09:00:00Z"))).toEqual([]);
  });
});

describe("calendar safety", () => {
  it("keeps today’s overlapping events and declines bad or untrusted links", () => {
    const today = new Date(2026, 4, 3, 10);
    const rows = agendaForToday(
      [
        { id: "trip", start: { date: "2026-05-01" }, end: { date: "2026-05-04" } },
        { id: "past", start: { date: "2026-05-01" }, end: { date: "2026-05-03" } },
        { id: "broken", start: { dateTime: "tomorrow" } },
        { id: "cancelled", status: "cancelled", start: { date: "2026-05-03" } },
        { id: "tomorrow", start: { date: "2026-05-04" } },
        {
          id: "call",
          start: { dateTime: today.toISOString() },
          hangoutLink: "javascript:alert(1)",
          htmlLink: "file:///private/calendar",
        },
      ],
      today,
    );
    expect(rows.map((event) => event.id)).toEqual(["trip", "call"]);
    expect(rows[1]).toMatchObject({ joinUrl: null, url: null });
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

describe("support handoff", () => {
  const support: SupportRow = {
    id: "free",
    threadId: "thread",
    status: "needs_reply",
    subject: "Survey for agency",
    ownerId: null,
    mine: false,
    version: 3,
    companyId: null,
    awaitingTriageSince: null,
    deliveryIssueAt: null,
    lastInboundAt: null,
    lastMessageAt: null,
    lastOutboundAt: null,
    lastKitAction: null,
    nextActionDue: null,
    resolvedAt: null,
    updatedAt: "2026-09-10T12:00:00Z",
  };
  const mine = { ...support, id: "mine", ownerId: "employee@example.com", mine: true };

  it("uses explicit CRM links once, keeps separate issues, and preserves both sides when filtering", () => {
    const groups = groupAttention(
      [
        item({ id: "question", input_question: "Which county?", drafts: [{ id: "draft" }] }),
        item({ id: "second", priority: 1 }),
        item({ id: "unrelated", title: support.subject }),
      ],
      [],
    );
    const linked = { ...mine, issueIds: ["question", "second"] };
    const work = linkSupportCases(groups, [support, linked], "");
    expect(work.separate).toEqual([support]);
    expect([...work.byIssue]).toEqual([["question", [linked]]]);
    expect(work.groups.flatMap((group) => group.items.map((row) => row.id))).toEqual([
      "question",
      "second",
      "unrelated",
    ]);
    expect(linkSupportCases(groups, [linked], "county").byIssue.get("question")).toEqual([linked]);
    expect(linkSupportCases(groups, [linked], "survey").byIssue.get("question")).toEqual([linked]);
    expect(linkSupportCases(groups, [linked], "support county").byIssue.get("question")).toEqual([
      linked,
    ]);
    expect(linkSupportCases(groups, [linked], "second").byIssue.get("second")).toEqual([linked]);
    expect(linkSupportCases([], [linked], "").separate).toEqual([linked]);
    const page = { supportEnabled: true, cases: [support, linked], page: 1, hasMore: false };
    const decisions = supportDecisions(groups, page, 0);
    expect(decisions.size).toBe(2);
    expect(supportDecisions([], page, 0)).toEqual(decisions);
  });

  it("needs a claim first, protects another owner and allows review after resolution", () => {
    expect(supportActions(support)).toEqual(["claim"]);
    expect(supportActions({ ...mine, mine: false })).toEqual([]);
    expect(supportActions(mine)).toEqual(["waiting", "resolve", "release"]);
    const done = { ...mine, status: "resolved" as const };
    expect(supportActions(done)).toEqual(["reopen", "release"]);
    const incoming = { ...done, awaitingTriageSince: "2026-09-11T00:00:00Z" };
    expect(supportActions(incoming)).toEqual(["reopen", "resolve", "release"]);
    expect(supportActionLabel(incoming, "resolve")).toBe("Keep resolved");
  });

  it("only sets aside unassigned cases actively handled by Kit, retaining delivery problems", () => {
    const now = Date.parse("2026-09-11T12:00:00Z");
    const active: SupportRow = {
      ...support,
      status: "needs_review",
      observedVersion: support.version,
      observedAt: new Date(now).toISOString(),
    };
    const claimed = { ...active, id: mine.id, mine: true, ownerId: mine.ownerId };
    const failed = { ...active, id: "failed", deliveryIssueAt: "2026-09-11T12:00:00Z" };
    const reply = { ...active, id: "reply", status: "needs_reply" as const };
    const source: WorkPage = {
      supportEnabled: true,
      cases: [active, claimed, failed, reply],
      page: 1,
      hasMore: false,
    };
    expect(visibleCases(source, "", now)).toEqual(source.cases);
    expect(
      visibleCases({ ...source, inProgressIds: source.cases.map((row) => row.id) }, "", now),
    ).toEqual([claimed, failed, reply]);
    const pending = { ...source, inProgressIds: [active.id], cases: [active] };
    expect(supportDecisions([], pending, now).size).toBe(0);
    const decisions = (row: SupportRow) => supportDecisions([], { ...pending, cases: [row] }, now);
    expect(decisions(failed).size).toBe(1);
    expect(decisions({ ...claimed, mine: false }).size).toBe(0);
    expect(decisions({ ...claimed, status: "waiting" }).size).toBe(0);
    expect(decisions({ ...claimed, version: 4, attempts: 2 })).toEqual(decisions(claimed));
    expect(decisions({ ...claimed, lastInboundAt: active.observedAt ?? null })).not.toEqual(
      decisions(claimed),
    );
    expect(visibleCases({ ...source, supportEnabled: false }, "", now)).toEqual([]);
    expect(visibleCases(null, "", now)).toEqual([]);
    expect(hasDeliveryIssue({ ...failed, lastOutboundAt: "2026-09-12T00:00:00Z" })).toBe(false);
    expect(hasDeliveryIssue({ ...failed, status: "resolved", resolvedAt: null })).toBe(true);
  });

  it("brings a case back at its follow-up or evidence expiry and never hides a newer revision", () => {
    const now = Date.parse("2026-09-11T12:00:00Z");
    const active: SupportRow = {
      ...support,
      status: "needs_review",
      observedVersion: support.version,
      observedAt: new Date(now).toISOString(),
    };
    const source: WorkPage = {
      supportEnabled: true,
      cases: [active],
      inProgressIds: [active.id],
      page: 1,
      hasMore: false,
    };
    const shown = (row: SupportRow, at = now) =>
      visibleCases({ ...source, cases: [row] }, "", at).length > 0;
    expect(shown(active)).toBe(false);
    expect(shown({ ...active, version: support.version + 1 })).toBe(true);
    expect(shown({ ...active, observedAt: null })).toBe(true);
    expect(shown({ ...active, observedVersion: null })).toBe(true);
    expect(shown({ ...active, observedAt: "unknown" })).toBe(true);
    expect(shown({ ...active, holdReason: "no_progress", attempts: 3 })).toBe(true);
    expect(shown({ ...active, holdReason: "invalid_checkpoint", attempts: 0 })).toBe(true);
    expect(shown(active, now - 1)).toBe(true);
    const expiry = now + 15 * 60_000;
    expect(nextKitDeadline([active], now)).toBe(expiry);
    expect(shown(active, expiry - 1)).toBe(false);
    expect(shown(active, expiry)).toBe(true);
    const due = { ...active, nextActionDue: new Date(now + 1_000).toISOString() };
    expect(nextKitDeadline([due], now)).toBe(now + 1_000);
    expect(shown(due, now + 1_000)).toBe(true);
  });

  it("reopens a bounced reply after resolution without offering a no-op acknowledgement", () => {
    const bounced: SupportRow = {
      ...mine,
      status: "resolved",
      awaitingTriageSince: "2026-09-10T12:00:20Z",
      resolvedAt: "2026-09-10T12:00:10Z",
      lastOutboundAt: "2026-09-10T12:00:00Z",
      deliveryIssueAt: "2026-09-10T12:00:30Z",
    };
    expect(hasDeliveryIssue(bounced)).toBe(true);
    expect(supportActions(bounced)).toEqual(["reopen", "release"]);
    expect(hasDeliveryIssue({ ...bounced, resolvedAt: bounced.deliveryIssueAt })).toBe(false);
    expect(hasDeliveryIssue({ ...bounced, lastOutboundAt: "2026-09-10T12:00:40Z" })).toBe(false);
  });
});
