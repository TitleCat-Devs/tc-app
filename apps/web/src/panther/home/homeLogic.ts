import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import {
  resolveThreadListStatus,
  type ThreadListStatus,
} from "@t3tools/client-runtime/state/thread-status";

import type { AttentionItem } from "../titlecat/workspaceApi";

export const HOME_VIEWS = {
  needs: "Needs you",
  running: "Running",
  waiting: "Waiting",
  activity: "Activity",
  automations: "Automations",
  tasks: "Tasks",
  today: "Today",
};

export type HomeView = keyof typeof HOME_VIEWS | AttentionGroupId;

export function isHomeView(value: unknown): value is HomeView {
  return (
    typeof value === "string" && (Object.hasOwn(HOME_VIEWS, value) || isAttentionGroupId(value))
  );
}

export function matchesFilter(query: string, ...parts: ReadonlyArray<string | null | undefined>) {
  if (!query.trim()) return true;
  const text = parts.join(" ").toLowerCase();
  return query
    .toLowerCase()
    .trim()
    .split(/\s+/)
    .every((part) => text.includes(part));
}

export function webLink(value: string | null | undefined) {
  if (!value || !URL.canParse(value)) return null;
  const url = new URL(value);
  return url.protocol === "https:" || url.protocol === "http:" ? url.href : null;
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
  decision: "Questions for you",
  replies: "Drafts to review",
  tasks: "Open tasks",
  waiting: "Waiting on others",
};

const ATTENTION_GROUP_IDS = Object.keys(GROUP_TITLES) as ReadonlyArray<AttentionGroupId>;

function isAttentionGroupId(value: unknown): value is AttentionGroupId {
  return typeof value === "string" && Object.hasOwn(GROUP_TITLES, value);
}

function groupOf(item: AttentionItem): AttentionGroupId {
  if (item.waiting) return "waiting";
  if (item.input_question?.trim()) return "decision";
  if ((item.drafts?.length ?? 0) > 0 || item.kind === "review_draft") return "replies";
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
    buckets.waiting.push(item.waiting ? item : { ...item, waiting: true });
  }
  return ATTENTION_GROUP_IDS.filter((id) => buckets[id].length > 0).map((id) => ({
    id,
    title: GROUP_TITLES[id],
    items: buckets[id],
  }));
}

function needsAttentionAt(item: AttentionItem) {
  const followUp = item.review_at ? Date.parse(item.review_at) : NaN;
  const review = Number.isFinite(followUp) ? followUp : Infinity;
  if (item.waiting) return review;
  if (groupOf(item) !== "tasks" || item.priority === 1 || item.priority_group === "now")
    return -Infinity;
  const due = item.due_date ? localDay(item.due_date) : null;
  return Math.min(review, due?.getTime() ?? Infinity);
}

export function nextAttentionDeadline(groups: readonly AttentionGroup[] | undefined, now: number) {
  let next = Infinity;
  for (const group of groups ?? []) {
    for (const item of group.items) {
      const at = needsAttentionAt(item);
      if (at > now && at < next) next = at;
    }
  }
  return Number.isFinite(next) ? next : null;
}

export function matchesAttentionItem(
  item: AttentionItem,
  query: string,
  related: readonly string[] = [],
) {
  if (!query.trim()) return true;
  return matchesFilter(
    query,
    GROUP_TITLES[groupOf(item)],
    item.drafts?.length ? "draft" : null,
    item.title,
    item.identifier,
    item.next_action,
    item.input_question,
    item.waiting_for,
    item.status,
    item.context_summary,
    ...(item.companies?.map((company) => company.name) ?? []),
    ...(item.drafts?.flatMap((draft) => [draft.subject, draft.to]) ?? []),
    ...related,
  );
}

export function attentionForView(
  groups: ReadonlyArray<AttentionGroup>,
  view: HomeView,
  now: Date,
  query: string,
): ReadonlyArray<AttentionGroup> {
  const selected: AttentionGroup[] = [];
  for (const group of groups) {
    if (view !== "needs" && group.id !== view) continue;
    const items = group.items.filter(
      (item) =>
        (view !== "needs" || needsAttentionAt(item) <= now.getTime()) &&
        matchesAttentionItem(item, query),
    );
    if (!items.length) continue;
    const title =
      view === "needs" && group.id === "tasks"
        ? "Urgent and due"
        : view === "needs" && group.id === "waiting"
          ? "Follow up now"
          : GROUP_TITLES[group.id];
    selected.push({ ...group, items, title });
  }
  return selected;
}

export interface AttentionChip {
  readonly label: string;
  readonly tone: "error" | "warning" | "outline";
}

function localDay(value: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (match === null) return null;
  const day = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return day.getMonth() === Number(match[2]) - 1 && day.getDate() === Number(match[3]) ? day : null;
}

function startOfDay(date: Date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function daysBetween(from: Date, to: Date) {
  return Math.round((startOfDay(to).getTime() - startOfDay(from).getTime()) / 86_400_000);
}

const shortDate = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" });

const shortTime = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit" });
export function attentionChip(item: AttentionItem, now: Date): AttentionChip | null {
  if (item.review_at) {
    const reviewAt = new Date(item.review_at);
    if (!Number.isNaN(reviewAt.getTime())) {
      const days = daysBetween(now, reviewAt);
      if (reviewAt <= now) return { label: "Follow-up due", tone: "warning" };
      if (days === 0) return { label: `Check ${shortTime.format(reviewAt)}`, tone: "outline" };
      return {
        label: `Check ${days === 1 ? "tomorrow" : shortDate.format(reviewAt)}`,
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
  if (item.priority === 1) return { label: "Urgent", tone: "error" };
  if (item.priority_group === "now") return { label: "High priority", tone: "warning" };
  return null;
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

type SessionState = "needs-you" | "working";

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
export function attendedEvents(events: ReadonlyArray<CalendarEvent>): ReadonlyArray<TodayEvent> {
  return events
    .filter(
      (event) =>
        event.status !== "cancelled" &&
        event.attendees?.find((attendee) => attendee.self)?.responseStatus !== "declined",
    )
    .map((event) => {
      const allDay = event.start?.dateTime === undefined;
      const start = event.start?.dateTime
        ? parseEventTime(event.start.dateTime)
        : event.start?.date
          ? localDay(event.start.date)
          : null;
      const end = event.end?.dateTime
        ? parseEventTime(event.end.dateTime)
        : event.end?.date
          ? localDay(event.end.date)
          : null;
      return {
        id: event.id,
        iCalUID: event.iCalUID ?? null,
        title: event.summary?.trim() || "(No title)",
        start,
        end,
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
          webLink(event.hangoutLink) ??
          webLink(
            event.conferenceData?.entryPoints?.find((entry) => entry.entryPointType === "video")
              ?.uri,
          ),
        url: webLink(event.htmlLink),
      };
    })
    .toSorted(
      (left, right) =>
        Number(right.allDay) - Number(left.allDay) ||
        (left.start?.getTime() ?? 0) - (right.start?.getTime() ?? 0),
    );
}

function parseEventTime(value: string) {
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

export function agendaForToday(events: ReadonlyArray<CalendarEvent>, now: Date) {
  const today = startOfDay(now);
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return attendedEvents(events).filter(
    (event) =>
      event.start !== null &&
      event.start < tomorrow &&
      (event.start >= today || (event.end !== null && event.end > today)),
  );
}

const NEXT_UP_WINDOW_MS = 36 * 3_600_000;

/** Current and upcoming meetings within 36 hours, excluding all-day events. */
export function upcomingMeetings(events: ReadonlyArray<CalendarEvent>, now: Date) {
  const horizon = now.getTime() + NEXT_UP_WINDOW_MS;
  return attendedEvents(events).filter(
    (event) =>
      !event.allDay &&
      event.start !== null &&
      event.start.getTime() <= horizon &&
      (event.end ?? event.start) > now,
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
