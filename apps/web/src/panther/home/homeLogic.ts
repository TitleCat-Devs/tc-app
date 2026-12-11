import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  resolveThreadListStatus,
  type ThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";

import { isBriefThread } from "../ai/briefPrompt";
import type { UnreadCount } from "../mail/mailModel";
import type { AttentionItem } from "../titlecat/workspaceApi";

export function greetingFor(now: Date): string {
  const hour = now.getHours();
  if (hour >= 5 && hour < 12) return "Good morning";
  if (hour >= 12 && hour < 17) return "Good afternoon";
  return "Good evening";
}

/** `employee` is a display name or an email; emails use their local part (`sam.lee@` is Sam). */
export function firstNameFrom(employee: string | null | undefined): string | null {
  const source = employee?.includes("@") ? employee.split("@")[0] : employee;
  const first = source
    ?.trim()
    .split(/[\s._-]+/)
    .find((part) => part.length > 0);
  if (first === undefined) return null;
  return first.charAt(0).toUpperCase() + first.slice(1);
}

export function newThreadHref(prompt: string): string {
  return `/new?${new URLSearchParams({ prompt })}`;
}

export function attentionPrompt(item: AttentionItem): string {
  const companies = item.companies?.map((company) => company.name).join(", ");
  const sources = item.sources?.map((source) => source.url) ?? [];
  return [
    `Help me with this TitleCat item: ${item.identifier ? `${item.identifier} ` : ""}${item.title}`,
    companies ? `Companies: ${companies}` : null,
    item.input_question ? `Open question for me: ${item.input_question}` : null,
    item.next_action ? `Next action: ${item.next_action}` : null,
    item.waiting_for ? `Waiting for: ${item.waiting_for}` : null,
    sources.length > 0 ? `Sources: ${sources.join(" ")}` : null,
    "Read the context with the TitleCat tools first. Do not send or change anything without asking me.",
  ]
    .filter((line) => line !== null)
    .join("\n");
}

export type AttentionGroupId = "decision" | "replies" | "tasks" | "waiting";

export interface AttentionGroup {
  readonly id: AttentionGroupId;
  readonly title: string;
  readonly items: ReadonlyArray<AttentionItem>;
}

export const GROUP_TITLES: Record<AttentionGroupId, string> = {
  decision: "Needs your decision",
  replies: "Replies owed",
  tasks: "Your tasks",
  waiting: "Waiting on others",
};

export const ATTENTION_GROUP_IDS = Object.keys(GROUP_TITLES) as ReadonlyArray<AttentionGroupId>;

export function isAttentionGroupId(value: unknown): value is AttentionGroupId {
  return typeof value === "string" && Object.hasOwn(GROUP_TITLES, value);
}

function groupOf(item: AttentionItem): AttentionGroupId {
  if (item.waiting) return "waiting";
  if (item.input_question) return "decision";
  if ((item.drafts?.length ?? 0) > 0) return "replies";
  return "tasks";
}

/**
 * The server's `all` filter leaves out waiting items, so they arrive as a second list. Each group
 * keeps the server's priority order; empty groups are dropped.
 */
export function groupAttention(
  open: ReadonlyArray<AttentionItem>,
  waiting: ReadonlyArray<AttentionItem>,
): ReadonlyArray<AttentionGroup> {
  const buckets: Record<AttentionGroupId, Array<AttentionItem>> = {
    decision: [],
    replies: [],
    tasks: [],
    waiting: [],
  };
  const seen = new Set<string>();
  for (const item of open) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    buckets[groupOf(item)].push(item);
  }
  for (const item of waiting) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    buckets.waiting.push(item);
  }
  return ATTENTION_GROUP_IDS.filter((id) => buckets[id].length > 0).map((id) => ({
    id,
    title: GROUP_TITLES[id],
    items: buckets[id],
  }));
}

function countOf(groups: ReadonlyArray<AttentionGroup>, id: AttentionGroupId) {
  return groups.find((group) => group.id === id)?.items.length ?? 0;
}

export function attentionSummary(groups: ReadonlyArray<AttentionGroup>): string {
  const decisions = countOf(groups, "decision");
  const replies = countOf(groups, "replies");
  const tasks = countOf(groups, "tasks");
  const parts = [
    decisions > 0 ? `${decisions} ${decisions === 1 ? "needs" : "need"} your decision` : null,
    replies > 0 ? `${replies} ${replies === 1 ? "reply" : "replies"} to review` : null,
    tasks > 0 ? `${tasks} ${tasks === 1 ? "task is" : "tasks are"} on your list` : null,
  ].filter((part) => part !== null);
  if (parts.length === 0) return "Nothing needs you right now.";
  const sentence =
    parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
  return `${sentence.charAt(0).toUpperCase()}${sentence.slice(1)}.`;
}

export interface AttentionChip {
  readonly label: string;
  readonly tone: "error" | "warning" | "outline";
}

function localDay(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (match === null) return null;
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

function startOfDay(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function daysBetween(from: Date, to: Date) {
  return Math.round((startOfDay(to).getTime() - startOfDay(from).getTime()) / 86_400_000);
}

const shortDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });

/**
 * Due date for open work, the next check-in for waiting work, else how long it has been open.
 * Labels spell out what the date means so "35d" never has to be decoded.
 */
export function attentionChip(item: AttentionItem, now: Date): AttentionChip | null {
  if (item.waiting) {
    const reviewAt = item.review_at ? new Date(item.review_at) : null;
    if (reviewAt !== null && !Number.isNaN(reviewAt.getTime())) {
      const days = daysBetween(now, reviewAt);
      if (days <= 0) return { label: "Waiting · check today", tone: "warning" };
      return {
        label: `Waiting · check ${days === 1 ? "tomorrow" : shortDate.format(reviewAt)}`,
        tone: "outline",
      };
    }
  }
  const due = item.due_date ? localDay(item.due_date) : null;
  if (due !== null) {
    const days = daysBetween(now, due);
    if (days < 0) return { label: `Overdue ${-days}d`, tone: "error" };
    if (days === 0) return { label: "Due today", tone: "warning" };
    if (days === 1) return { label: "Due tomorrow", tone: "outline" };
    if (days < 14) return { label: `Due in ${days}d`, tone: "outline" };
    return { label: `Due ${shortDate.format(due)}`, tone: "outline" };
  }
  const updatedAt = item.updated_at ? new Date(item.updated_at) : null;
  if (updatedAt === null || Number.isNaN(updatedAt.getTime())) return null;
  const age = daysBetween(updatedAt, now);
  if (age < 1) return null;
  return { label: `Open ${age}d`, tone: "outline" };
}

export type AttentionSource = "draft" | "task" | "company" | "waiting";

export function attentionSource(item: AttentionItem): AttentionSource {
  if (item.waiting) return "waiting";
  if ((item.drafts?.length ?? 0) > 0 || item.kind === "review_draft") return "draft";
  if (item.kind === "crm_follow_up") return "company";
  return "task";
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type AttentionTarget =
  | { readonly kind: "draft"; readonly draftId: string }
  | { readonly kind: "issue"; readonly issueId: string };

/**
 * Where a row opens in Panther: its first draft's review, else its CRM issue. A follow-up with
 * no issue behind it (`work:…`) has no native view.
 */
export function attentionTarget(item: AttentionItem): AttentionTarget | null {
  const draftId = item.drafts?.find((draft) => draft.id && UUID.test(draft.id))?.id;
  if (draftId) return { kind: "draft", draftId };
  return UUID.test(item.id) ? { kind: "issue", issueId: item.id } : null;
}

export type SessionState = "needs-you" | "working";

export interface ActiveSession {
  readonly thread: EnvironmentThreadShell;
  readonly state: SessionState;
  readonly label: string;
}

const SESSION_LABELS: Partial<Record<ThreadListStatus, { state: SessionState; label: string }>> = {
  approval: { state: "needs-you", label: "Needs approval" },
  input: { state: "needs-you", label: "Needs your answer" },
  request: { state: "needs-you", label: "Guest request" },
  preparing: { state: "working", label: "Starting" },
  working: { state: "working", label: "Working" },
};

/** Whether a session is at work or waiting on the user; undefined when it is neither. */
export function sessionActivity(
  thread: EnvironmentThreadShell,
): { state: SessionState; label: string } | undefined {
  return SESSION_LABELS[resolveThreadListStatus(thread)];
}

/**
 * Threads that are running or waiting on the user, the ones asking for the user first. Threads
 * writing briefs are Panther's own and stay out.
 */
export function activeSessions(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  limit = 6,
): ReadonlyArray<ActiveSession> {
  const sessions: Array<ActiveSession> = [];
  for (const thread of threads) {
    if (thread.archivedAt !== null || thread.deletedAt !== null || isBriefThread(thread.source)) {
      continue;
    }
    const status = sessionActivity(thread);
    if (status !== undefined) sessions.push({ thread, ...status });
  }
  return sessions
    .toSorted(
      (left, right) =>
        Number(right.state === "needs-you") - Number(left.state === "needs-you") ||
        right.thread.updatedAt.localeCompare(left.thread.updatedAt),
    )
    .slice(0, limit);
}

export interface CalendarEvent {
  readonly id: string;
  readonly iCalUID?: string;
  readonly status?: string;
  readonly summary?: string;
  readonly description?: string;
  readonly location?: string;
  readonly htmlLink?: string;
  readonly hangoutLink?: string;
  readonly organizer?: { readonly email?: string; readonly displayName?: string };
  readonly start?: { readonly dateTime?: string; readonly date?: string };
  readonly end?: { readonly dateTime?: string; readonly date?: string };
  readonly attendees?: ReadonlyArray<{
    readonly email?: string;
    readonly displayName?: string;
    readonly self?: boolean;
    readonly resource?: boolean;
    readonly responseStatus?: string;
  }>;
  readonly conferenceData?: {
    readonly entryPoints?: ReadonlyArray<{
      readonly entryPointType?: string;
      readonly uri?: string;
    }>;
  };
}

export interface TodayEvent {
  readonly id: string;
  readonly iCalUID: string | null;
  readonly title: string;
  /** Local midnight of the first day for all-day events. */
  readonly start: Date | null;
  readonly end: Date | null;
  readonly allDay: boolean;
  readonly attendees: number;
  readonly guests: ReadonlyArray<string>;
  readonly organizer: { readonly email?: string; readonly displayName?: string } | null;
  readonly location: string | null;
  readonly description: string | null;
  readonly joinUrl: string | null;
  readonly url: string | null;
}

function formatPerson(person: { readonly email?: string; readonly displayName?: string }) {
  if (person.displayName && person.email) return `${person.displayName} <${person.email}>`;
  return person.displayName ?? person.email ?? "";
}

/** Events the user hasn't declined, all-day events first, then timed ones in start order. */
function attendedEvents(events: ReadonlyArray<CalendarEvent>): ReadonlyArray<TodayEvent> {
  return events
    .filter(
      (event) =>
        event.status !== "cancelled" &&
        event.attendees?.find((attendee) => attendee.self)?.responseStatus !== "declined",
    )
    .map((event) => {
      const allDay = event.start?.dateTime === undefined;
      return {
        id: event.id,
        iCalUID: event.iCalUID ?? null,
        title: event.summary?.trim() || "(No title)",
        start: event.start?.dateTime
          ? new Date(event.start.dateTime)
          : event.start?.date
            ? localDay(event.start.date)
            : null,
        end: event.end?.dateTime ? new Date(event.end.dateTime) : null,
        allDay,
        attendees: event.attendees?.length ?? 0,
        guests: (event.attendees ?? [])
          .filter((attendee) => !attendee.resource)
          .map(formatPerson)
          .filter((guest) => guest !== ""),
        organizer: event.organizer ?? null,
        location: event.location ?? null,
        description: event.description ?? null,
        joinUrl:
          event.hangoutLink ??
          event.conferenceData?.entryPoints?.find((entry) => entry.entryPointType === "video")
            ?.uri ??
          null,
        url: event.htmlLink ?? null,
      };
    })
    .toSorted(
      (left, right) =>
        Number(right.allDay) - Number(left.allDay) ||
        (left.start?.getTime() ?? 0) - (right.start?.getTime() ?? 0),
    );
}

/** Today's remaining events the user hasn't declined, all-day events first. */
export function upcomingEvents(
  events: ReadonlyArray<CalendarEvent>,
  now: Date,
  limit = 4,
): ReadonlyArray<TodayEvent> {
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return attendedEvents(events)
    .filter((event) =>
      event.allDay
        ? event.start === null || daysBetween(now, event.start) === 0
        : event.start !== null && event.start < tomorrow && (event.end ?? event.start) >= now,
    )
    .slice(0, limit);
}

const NEXT_UP_WINDOW_MS = 36 * 3_600_000;

/** The meeting in progress or starting next within 36 hours; all-day events aren't meetings. */
export function nextMeeting(events: ReadonlyArray<CalendarEvent>, now: Date): TodayEvent | null {
  const horizon = now.getTime() + NEXT_UP_WINDOW_MS;
  return (
    attendedEvents(events).find(
      (event) =>
        !event.allDay &&
        event.start !== null &&
        event.start.getTime() <= horizon &&
        (event.end ?? event.start) > now,
    ) ?? null
  );
}

/** "in 2h 10m", "in 25m", or "now" once it has started. */
export function startsIn(start: Date, now: Date): string {
  const minutes = Math.ceil((start.getTime() - now.getTime()) / 60_000);
  if (minutes <= 0) return "now";
  const days = Math.floor(minutes / 1_440);
  const hours = Math.floor((minutes % 1_440) / 60);
  const rest = minutes % 60;
  const parts = [days > 0 ? `${days}d` : null, hours > 0 ? `${hours}h` : null];
  if (days === 0 && rest > 0) parts.push(`${rest}m`);
  return `in ${parts.filter((part) => part !== null).join(" ")}`;
}

/** "Today", "Tomorrow", or a short weekday for later days. */
export function dayLabel(date: Date, now: Date): string {
  const days = daysBetween(now, date);
  if (days === 0) return "Today";
  if (days === 1) return "Tomorrow";
  return new Intl.DateTimeFormat("en-US", {
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(date);
}

/** `YYYY-MM-DD` in local time. */
function civilDate(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

const clockFormat = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
const longDate = new Intl.DateTimeFormat("en-US", {
  weekday: "long",
  month: "long",
  day: "numeric",
  year: "numeric",
});

function eventTime(event: TodayEvent) {
  if (event.allDay || event.start === null) return "All day";
  const start = clockFormat.format(event.start);
  return event.end === null ? start : `${start}–${clockFormat.format(event.end)}`;
}

export type SuggestionId = "plan" | "reply" | "prep" | "slack";

export interface HomeSuggestion {
  readonly id: SuggestionId;
  readonly label: string;
  readonly prompt: string;
}

/** Starters for the composer, built from what is actually on the user's plate today. */
export function homeSuggestions(input: {
  readonly groups: ReadonlyArray<AttentionGroup>;
  readonly next: TodayEvent | null;
  readonly now: Date;
  readonly slackUnread: number;
}): ReadonlyArray<HomeSuggestion> {
  const reply = input.groups.find((group) => group.id === "replies")?.items[0];
  const { next } = input;
  return [
    {
      id: "plan" as const,
      label: "Plan my day",
      prompt: [
        "Plan my day.",
        "Read what needs my attention and my calendar for today, then list what matters in priority order with the next concrete action for each, fitted around my meetings.",
        "Do not send or change anything without asking me.",
      ].join("\n"),
    },
    reply
      ? {
          id: "reply" as const,
          label: `Reply to ${reply.title}`,
          prompt: [
            "Review the draft reply waiting on this item with me and suggest edits before anything is sent.",
            "",
            attentionPrompt(reply),
          ].join("\n"),
        }
      : null,
    next?.start
      ? {
          id: "prep" as const,
          label: `Prep ${next.title}`,
          prompt: [
            `Prep me for "${next.title}", ${dayLabel(next.start, input.now).toLowerCase()} at ${clockFormat.format(next.start)}.`,
            "Tell me who is attending, what we last discussed with them, open items, and what I should bring.",
            "Use my calendar, email and the TitleCat tools. Do not send or change anything without asking me.",
          ].join("\n"),
        }
      : null,
    input.slackUnread > 0
      ? {
          id: "slack" as const,
          label: "Catch up on Slack",
          prompt:
            "Catch me up on my unread Slack conversations: what was discussed, what is asked of me, and what needs a reply today. Do not post anything without asking me.",
        }
      : null,
  ].filter((suggestion) => suggestion !== null);
}

const BRIEF_ITEMS_PER_GROUP = 12;

function briefLine(item: AttentionItem, now: Date) {
  const companies = item.companies?.map((company) => company.name).join(", ");
  return `- ${[
    `${item.identifier ? `${item.identifier} ` : ""}${item.title}`,
    companies,
    attentionChip(item, now)?.label,
    item.input_question ? `Question for me: ${item.input_question}` : null,
    item.next_action ? `Next action: ${item.next_action}` : null,
    item.waiting && item.waiting_for ? `Waiting for: ${item.waiting_for}` : null,
    (item.drafts?.length ?? 0) > 0 ? "Draft reply ready for review" : null,
  ]
    .filter(Boolean)
    .join(" · ")}`;
}

/**
 * What the "Your day" brief is written from. `signature` changes only when the work or the day's
 * meetings do, so the brief isn't rewritten as each meeting ends or new mail arrives.
 */
export function dailyBriefInput(input: {
  readonly now: Date;
  readonly groups: ReadonlyArray<AttentionGroup>;
  readonly events: ReadonlyArray<CalendarEvent> | null;
  readonly unreadInbox: UnreadCount | null;
}): {
  readonly id: string;
  readonly title: string;
  readonly context: string;
  readonly signature: string;
} {
  const { now, groups, events, unreadInbox } = input;
  const today = events === null ? [] : upcomingEvents(events, startOfDay(now), 50);
  const remaining = events === null ? [] : upcomingEvents(events, now, 50);
  const drafts = groups.find((group) => group.id === "replies")?.items.length ?? 0;
  const context = [
    `Today is ${longDate.format(now)}. It is now ${clockFormat.format(now)}.`,
    unreadInbox === null
      ? null
      : `Unread inbox threads: ${unreadInbox.more ? `more than ${unreadInbox.count}` : unreadInbox.count}.`,
    `Drafts awaiting my review: ${drafts}.`,
    "",
    events === null
      ? "Calendar: not connected."
      : remaining.length === 0
        ? "Remaining meetings today: none."
        : [
            "Remaining meetings today:",
            ...remaining.map(
              (event) =>
                `- ${eventTime(event)} ${event.title}${event.attendees > 1 ? ` (${event.attendees} attendees)` : ""}`,
            ),
          ].join("\n"),
    ...groups.flatMap((group) => [
      "",
      `${group.title} (${group.items.length}):`,
      ...group.items.slice(0, BRIEF_ITEMS_PER_GROUP).map((item) => briefLine(item, now)),
    ]),
  ]
    .filter((line) => line !== null)
    .join("\n");
  const signature = [
    ...groups.flatMap((group) =>
      group.items.map(
        (item) => `${group.id}:${item.id}:${item.due_date ?? ""}:${item.review_at ?? ""}`,
      ),
    ),
    ...today.map((event) => `event:${event.id}:${event.start?.toISOString() ?? ""}`),
  ].join("\n");
  return {
    id: `daily:${civilDate(now)}`,
    title: `Your day, ${longDate.format(now)}`,
    context,
    signature,
  };
}
