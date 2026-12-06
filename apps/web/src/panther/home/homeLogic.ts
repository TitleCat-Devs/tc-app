import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  resolveThreadListStatus,
  type ThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";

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

/** Due date for open work, the next check-in for waiting work, else how long it has sat. */
export function attentionChip(item: AttentionItem, now: Date): AttentionChip | null {
  if (item.waiting) {
    const reviewAt = item.review_at ? new Date(item.review_at) : null;
    if (reviewAt !== null && !Number.isNaN(reviewAt.getTime())) {
      const days = daysBetween(now, reviewAt);
      if (days <= 0) return { label: "Check today", tone: "warning" };
      return {
        label: `Check ${days === 1 ? "tomorrow" : shortDate.format(reviewAt)}`,
        tone: "outline",
      };
    }
  }
  const due = item.due_date ? localDay(item.due_date) : null;
  if (due !== null) {
    const days = daysBetween(now, due);
    if (days < 0) return { label: "Overdue", tone: "error" };
    if (days === 0) return { label: "Due today", tone: "warning" };
    if (days === 1) return { label: "Due tomorrow", tone: "outline" };
    return { label: `Due ${shortDate.format(due)}`, tone: "outline" };
  }
  const updatedAt = item.updated_at ? new Date(item.updated_at) : null;
  if (updatedAt === null || Number.isNaN(updatedAt.getTime())) return null;
  const age = daysBetween(updatedAt, now);
  if (age < 1) return null;
  return { label: `${age}d`, tone: "outline" };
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

/** Threads that are running or waiting on the user, the ones asking for the user first. */
export function activeSessions(
  threads: ReadonlyArray<EnvironmentThreadShell>,
  limit = 6,
): ReadonlyArray<ActiveSession> {
  const sessions: Array<ActiveSession> = [];
  for (const thread of threads) {
    if (thread.archivedAt !== null || thread.deletedAt !== null) continue;
    const status = SESSION_LABELS[resolveThreadListStatus(thread)];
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
  readonly status?: string;
  readonly summary?: string;
  readonly htmlLink?: string;
  readonly hangoutLink?: string;
  readonly start?: { readonly dateTime?: string; readonly date?: string };
  readonly end?: { readonly dateTime?: string; readonly date?: string };
  readonly attendees?: ReadonlyArray<{ readonly self?: boolean; readonly responseStatus?: string }>;
  readonly conferenceData?: {
    readonly entryPoints?: ReadonlyArray<{
      readonly entryPointType?: string;
      readonly uri?: string;
    }>;
  };
}

export interface TodayEvent {
  readonly id: string;
  readonly title: string;
  readonly start: Date | null;
  readonly end: Date | null;
  readonly allDay: boolean;
  readonly joinUrl: string | null;
  readonly url: string | null;
}

/** Today's remaining events the user hasn't declined, timed events in start order. */
export function upcomingEvents(
  events: ReadonlyArray<CalendarEvent>,
  now: Date,
  limit = 4,
): ReadonlyArray<TodayEvent> {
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
        title: event.summary?.trim() || "(No title)",
        start: event.start?.dateTime ? new Date(event.start.dateTime) : null,
        end: event.end?.dateTime ? new Date(event.end.dateTime) : null,
        allDay,
        joinUrl:
          event.hangoutLink ??
          event.conferenceData?.entryPoints?.find((entry) => entry.entryPointType === "video")
            ?.uri ??
          null,
        url: event.htmlLink ?? null,
      };
    })
    .filter((event) => event.allDay || (event.end ?? event.start ?? now) >= now)
    .toSorted(
      (left, right) =>
        Number(right.allDay) - Number(left.allDay) ||
        (left.start?.getTime() ?? 0) - (right.start?.getTime() ?? 0),
    )
    .slice(0, limit);
}
