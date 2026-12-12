import { escapeHtml } from "../escapeHtml";
import type {
  CrmActivity,
  CrmIssue,
  CrmIssueFields,
  CrmIssueFilters,
  CrmIssueView,
  CrmStateType,
  CrmTeamOptions,
  CrmTimelineFilters,
} from "./crmApi";

export function crmDisplayName(value: string) {
  return /^[A-Z0-9_]+$/.test(value)
    ? value.slice(0, 1) + value.slice(1).toLowerCase().replaceAll("_", " ")
    : value;
}

export const PRIORITY_NAMES = ["No priority", "Urgent", "High", "Normal", "Low"] as const;
/** Menu order: urgent first, "No priority" last. */
export const PRIORITY_ORDER = [1, 2, 3, 4, 0] as const;

const STATE_TYPE_ORDER: ReadonlyArray<CrmStateType> = [
  "triage",
  "backlog",
  "unstarted",
  "started",
  "completed",
  "canceled",
  "duplicate",
];
export const CLOSED_STATE_TYPES = ["completed", "canceled", "duplicate"];

export function sortStates<S extends CrmTeamOptions["states"][number]>(states: ReadonlyArray<S>) {
  const rank = (type: CrmStateType) => {
    const index = STATE_TYPE_ORDER.indexOf(type);
    return index === -1 ? STATE_TYPE_ORDER.length : index;
  };
  return states.toSorted(
    (a, b) => rank(a.type) - rank(b.type) || (a.position ?? 0) - (b.position ?? 0),
  );
}

/** Closing states go through the CRM's transition endpoint, which records the outcome. */
export function transitionOutcome(type: CrmStateType | null | undefined) {
  if (type === "completed") return "complete" as const;
  if (type === "canceled") return "dismiss" as const;
  return null;
}

export function addressText(address: CrmActivity["data"]["from"]): string | null {
  if (!address) return null;
  if (typeof address === "string") return address;
  if ("length" in address) return address.map(addressText).filter(Boolean).join(", ") || null;
  return address.name || address.email || null;
}

export function isClosedState(type: CrmStateType | null | undefined) {
  return type != null && CLOSED_STATE_TYPES.includes(type);
}

/** The state "Mark done" moves to: the team's first completed state. */
export function doneState(options: CrmTeamOptions | null) {
  return options?.states.find((state) => state.type === "completed") ?? null;
}

/** The state "Reopen" moves to: the first open state, preferring not started over in progress. */
export function reopenState(options: CrmTeamOptions | null) {
  const states = options?.states ?? [];
  for (const type of ["unstarted", "started", "backlog", "triage"] as const) {
    const state = states.find((option) => option.type === type);
    if (state) return state;
  }
  return null;
}

/**
 * `/crm/companies` and `/crm/people` search. The router JSON-parses values, so an all-digit query
 * arrives as a number.
 */
export function parseCrmListSearch(raw: Record<string, unknown>): {
  readonly q?: string | undefined;
} {
  const q = typeof raw.q === "string" || typeof raw.q === "number" ? String(raw.q).trim() : "";
  return { q: q.length > 0 && q.length <= 160 ? q : undefined };
}

export const COMPANY_TABS = {
  overview: "Overview",
  history: "History",
  issues: "Issues",
  investigations: "Investigations",
  files: "Files",
  people: "People",
  work: "Support",
} as const;
export const HISTORY_KINDS = {
  all: "All",
  email: "Email",
  meeting: "Meetings",
  note: "Notes",
  upcoming: "Upcoming",
} as const;

function optionKey<T extends string>(labels: Readonly<Record<T, string>>, value: unknown) {
  return typeof value === "string" && Object.hasOwn(labels, value) ? (value as T) : undefined;
}

export interface CrmCompanySearch {
  readonly tab?: keyof typeof COMPANY_TABS | undefined;
  readonly kind?: keyof typeof HISTORY_KINDS | undefined;
  readonly q?: string | undefined;
  readonly page?: number | undefined;
}

export function parseCrmCompanySearch(raw: Record<string, unknown>): CrmCompanySearch {
  const tab = optionKey(COMPANY_TABS, raw.tab);
  const page = typeof raw.page === "string" || typeof raw.page === "number" ? Number(raw.page) : 1;
  return {
    tab,
    ...(tab === "history" ? { kind: optionKey(HISTORY_KINDS, raw.kind) } : {}),
    ...(tab === "history" || tab === "people" ? parseCrmListSearch(raw) : {}),
    ...(tab === "history" && Number.isInteger(page) && page > 1 && page <= 1000 ? { page } : {}),
  };
}

export function timelineFilters({ kind, q }: CrmCompanySearch): CrmTimelineFilters {
  return {
    ...(kind === "upcoming" ? { when: "upcoming" } : kind && kind !== "all" ? { kind } : {}),
    ...(q ? { q } : {}),
  };
}

/** Keep the latest message per conversation on the overview. History still shows each message. */
export function recentConversations(activities: ReadonlyArray<CrmActivity>, limit: number) {
  const seen = new Set<string>();
  const rows: CrmActivity[] = [];
  for (const activity of activities) {
    if (activity.kind === "email" && activity.threadId) {
      if (seen.has(activity.threadId)) continue;
      seen.add(activity.threadId);
    }
    rows.push(activity);
    if (rows.length === limit) break;
  }
  return rows;
}

export const ISSUE_STATES = {
  open: "Open",
  active: "Active",
  backlog: "Backlog",
  all: "All statuses",
} as const;
export const ISSUE_PRIORITIES = {
  all: "Any priority",
  top: "Urgent or high",
  urgent: "Urgent",
  high: "High",
  normal: "Normal",
  low: "Low",
  none: "No priority",
} as const;
const PRIORITY_FILTERS = {
  all: "",
  top: "1,2",
  urgent: "1",
  high: "2",
  normal: "3",
  low: "4",
  none: "0",
} as const;
export const ISSUE_DATES = {
  all: "Any date",
  overdue: "Overdue",
  today: "Due today",
  week: "Due within a week",
  any: "Has a due date",
  none: "No due date",
} as const;
export const ISSUE_SORTS = {
  priority: "Priority",
  updated: "Last updated",
  due: "Due date",
  newest: "Newest",
  created: "Oldest",
  title: "Title",
} as const;

export interface CrmIssueSearch {
  readonly view?: string | undefined;
  readonly q?: string | undefined;
  readonly clear?: 1 | undefined;
  readonly issueState?: keyof typeof ISSUE_STATES | undefined;
  readonly owner?: string | undefined;
  readonly priority?: keyof typeof ISSUE_PRIORITIES | undefined;
  readonly due?: keyof typeof ISSUE_DATES | undefined;
  readonly issueSort?: keyof typeof ISSUE_SORTS | undefined;
}

export function parseCrmIssueSearch(raw: Record<string, unknown>): CrmIssueSearch {
  const { view, owner } = raw;
  const query = typeof raw.q === "number" || typeof raw.q === "string" ? String(raw.q).trim() : "";
  const q = query && query.length <= 240 ? query : undefined;
  return {
    view:
      typeof view === "string" &&
      /^(?:mine|all|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i.test(view)
        ? view
        : undefined,
    q,
    clear: !q && (raw.clear === 1 || raw.clear === "1") ? 1 : undefined,
    issueState: optionKey(ISSUE_STATES, raw.issueState),
    owner:
      typeof owner === "string" &&
      owner.length <= 254 &&
      /^(?:me|any|none|[^@\s;,:]+@[^@\s;,:]+)$/.test(owner)
        ? owner
        : undefined,
    priority: optionKey(ISSUE_PRIORITIES, raw.priority),
    due: optionKey(ISSUE_DATES, raw.due),
    issueSort: optionKey(ISSUE_SORTS, raw.issueSort),
  };
}

/** Edit only the fields Panther controls. Keep the CRM's team, labels, projects and exclusions. */
export function issueViewState(
  changes: CrmIssueSearch,
  saved: CrmIssueView["state"] | undefined,
  viewer: string,
): CrmIssueView["state"] {
  const base: CrmIssueView["state"] = saved ?? {
    tab: changes.view === "all" ? "all" : "mine",
    display: { showClosed: false, showSubIssues: true },
  };
  const filters = (base.filters ?? "").split(";").filter(Boolean);
  const state = changes.issueState ?? issueStatus(base);
  const mine = changes.owner ? changes.owner === "me" : base.tab === "mine";
  const tab = state === "active" || state === "backlog" ? state : mine ? "mine" : "all";
  const explicitMine = mine && tab !== "mine";
  const next = filters.filter((part) => {
    if (changes.priority && part.startsWith("priority:")) return false;
    if (changes.due && part.startsWith("due:")) return false;
    if (changes.owner && part.startsWith("assignee:")) return false;
    if (explicitMine && part.startsWith("assignee:is:")) return false;
    return true;
  });
  if (changes.priority && changes.priority !== "all") {
    next.push(`priority:is:${PRIORITY_FILTERS[changes.priority]}`);
  }
  if (changes.due && changes.due !== "all") next.push(`due:is:${changes.due}`);
  if (explicitMine) {
    // Switching out of the "mine" tab must keep its intersection with a saved assignee list.
    next.push(`assignee:is:${viewer}`);
    if (
      !changes.owner &&
      filters.some(
        (part) =>
          part.startsWith("assignee:is:") &&
          !part.slice("assignee:is:".length).split(",").includes(viewer),
      )
    ) {
      next.push(`assignee:not:${viewer}`);
    }
  }
  if (changes.owner && !mine && changes.owner !== "any") next.push(`assignee:is:${changes.owner}`);

  return {
    ...base,
    tab,
    search: changes.q ?? (changes.clear ? "" : (base.search ?? "")),
    filters: next.join(";"),
    display: {
      ...base.display,
      ordering: changes.issueSort ?? optionKey(ISSUE_SORTS, base.display?.ordering) ?? "priority",
      showClosed: state === "all",
    },
  };
}

function issueStatus(state: CrmIssueView["state"]) {
  if (state.tab === "active" || state.tab === "backlog") return state.tab;
  return state.display?.showClosed === false ? "open" : "all";
}

/** A CRM view can include multiple assignees or exclusions that won't fit a single menu choice. */
export function issueViewSelections(state: CrmIssueView["state"], viewer: string) {
  const filters = (state.filters ?? "").split(";").filter(Boolean);
  const value = (field: string, defaultValue: string) => {
    const parts = filters.filter((part) => part.startsWith(`${field}:`));
    if (parts.length === 0) return defaultValue;
    if (parts.length !== 1 || !parts[0]?.startsWith(`${field}:is:`)) return "custom";
    return parts[0].slice(field.length + 4);
  };
  const priority = value("priority", "");
  const owner = state.tab === "mine" ? "me" : value("assignee", "any");
  return {
    state: issueStatus(state),
    priority:
      Object.keys(PRIORITY_FILTERS).find(
        (key) => PRIORITY_FILTERS[key as keyof typeof PRIORITY_FILTERS] === priority,
      ) ?? "custom",
    due: optionKey(ISSUE_DATES, value("due", "all")) ?? "custom",
    owner: owner === viewer ? "me" : owner,
    sort: optionKey(ISSUE_SORTS, state.display?.ordering) ?? "priority",
  };
}

/** The local calendar day `offsetDays` after `now`, as `YYYY-MM-DD`. */
export function localDate(offsetDays: number, now: Date) {
  const day = new Date(now.getFullYear(), now.getMonth(), now.getDate() + offsetDays);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
}

type ListKey =
  | "stateIds"
  | "excludeStateIds"
  | "assignees"
  | "excludeAssignees"
  | "labelIds"
  | "excludeLabelIds"
  | "projectIds"
  | "excludeProjectIds";

const FILTER_PARAMS: Readonly<Record<string, readonly [ListKey, ListKey]>> = {
  status: ["stateIds", "excludeStateIds"],
  assignee: ["assignees", "excludeAssignees"],
  label: ["labelIds", "excludeLabelIds"],
  project: ["projectIds", "excludeProjectIds"],
};

/**
 * The issue list query for a saved CRM view, matching the CRM Issues page's `buildIssueParams`.
 * `viewer` is the signed-in employee's email, which the "My issues" tab filters on.
 */
export function viewFilters(
  state: CrmIssueView["state"],
  viewer: string | null,
  now = new Date(),
): CrmIssueFilters {
  const tab = state.tab ?? "all";
  const display = state.display ?? {};
  const lists: Partial<Record<ListKey, string[]>> = {};
  const add = (key: ListKey, values: ReadonlyArray<string>) => {
    lists[key] = [...new Set([...(lists[key] ?? []), ...values])];
  };
  const priorities: number[] = [];
  const excludePriorities: number[] = [];
  const dates: {
    hasDueDate?: boolean;
    dueAfter?: string;
    dueBefore?: string;
    createdAfter?: string;
    updatedSince?: string;
  } = {};
  const filters: CrmIssueFilters = {
    sort: optionKey(ISSUE_SORTS, display.ordering) ?? "priority",
    ...(state.team ? { teamId: state.team } : {}),
    ...(state.search?.trim() ? { search: state.search.trim() } : {}),
    ...(tab === "active" ? { stateTypes: ["triage", "unstarted", "started"] } : {}),
    ...(tab === "backlog" ? { stateTypes: ["backlog"] } : {}),
    ...((tab === "all" || tab === "mine") && display.showClosed === false
      ? { excludeStateTypes: CLOSED_STATE_TYPES }
      : {}),
    ...(display.showSubIssues === false ? { topLevelOnly: true } : {}),
    ...(display.showArchived === true ? { includeArchived: true } : {}),
  };
  if (tab === "mine" && viewer) add("assignees", [viewer]);

  for (const part of (state.filters ?? "").split(";")) {
    const [field = "", op, rawValues = ""] = part.split(":");
    const values = rawValues.split(",").filter(Boolean);
    if (values.length === 0) continue;
    const exclude = op === "not";
    const params = Object.hasOwn(FILTER_PARAMS, field) ? FILTER_PARAMS[field] : null;
    if (params) {
      const key = exclude ? params[1] : params[0];
      if (tab === "mine" && key === "assignees" && viewer) {
        // "My issues" already limits to the viewer; another assignee matches nothing.
        if (!values.includes(viewer)) add("excludeAssignees", [viewer]);
        continue;
      }
      add(key, values);
      continue;
    }
    if (field === "priority") {
      (exclude ? excludePriorities : priorities).push(...values.map(Number));
      continue;
    }
    const [value] = values;
    if (field === "due") {
      if (value === "overdue")
        Object.assign(dates, { hasDueDate: true, dueBefore: localDate(-1, now) });
      if (value === "today") {
        Object.assign(dates, { dueAfter: localDate(0, now), dueBefore: localDate(0, now) });
      }
      if (value === "week") {
        Object.assign(dates, { dueAfter: localDate(0, now), dueBefore: localDate(7, now) });
      }
      if (value === "any") dates.hasDueDate = true;
      if (value === "none") dates.hasDueDate = false;
    } else if (field === "created") {
      dates.createdAfter = localDate(-Number(value), now);
    } else if (field === "updated") {
      dates.updatedSince = localDate(-Number(value), now);
    }
  }
  return {
    ...filters,
    ...dates,
    ...lists,
    ...(priorities.length > 0 ? { priorities } : {}),
    ...(excludePriorities.length > 0 ? { excludePriorities } : {}),
  };
}

/** The issue as it will read once `fields` save, for showing an edit before the CRM confirms it. */
export function patchIssue(
  issue: CrmIssue,
  fields: CrmIssueFields,
  options: CrmTeamOptions | null,
): CrmIssue {
  let next = issue;
  if (fields.stateId !== undefined) {
    const state = options?.states.find((option) => option.id === fields.stateId);
    if (state) {
      next = {
        ...next,
        state: { id: state.id, type: state.type, name: state.name, color: state.color ?? null },
      };
    }
  }
  if (fields.assigneeEmail !== undefined) {
    const email = fields.assigneeEmail;
    const name = options?.assignees.find((person) => person.email === email)?.name ?? email;
    next = { ...next, assignee: email === null ? null : { id: null, name, email } };
  }
  if (fields.priority !== undefined) next = { ...next, priority: fields.priority };
  if (fields.dueOn !== undefined) next = { ...next, dueDate: fields.dueOn };
  return next;
}

// Mirrors the TitleCat plugin's placeholders.py; drafts saved before format 1 used looser markers.
const PLACEHOLDER = String.raw`\{\{\s*needs_input\b[^{}\r\n]*\}?\}?`;
const LEGACY_PLACEHOLDER = String.raw`${PLACEHOLDER}|\[\s*[A-Za-z][^\[\]]*\](?!\()|\{\{[^{}]+\}\}|<<[^<>]+>>`;

export interface DraftPlaceholder {
  /** The marker exactly as it appears in the text. */
  readonly marker: string;
  /** What the marker asks for, e.g. "the renewal price". */
  readonly prompt: string;
}

function placeholderPattern(placeholderFormat: number) {
  return new RegExp(placeholderFormat === 1 ? PLACEHOLDER : LEGACY_PLACEHOLDER, "g");
}

function placeholderPrompt(marker: string) {
  const prompt = marker
    .replace(/^(\{\{|\[|<<)\s*/, "")
    .replace(/\s*(\}\}?|\]|>>)$/, "")
    .replace(/^needs_input\b\s*:?\s*/, "")
    .trim();
  return prompt || "Missing detail";
}

/** Each distinct unfilled placeholder in `texts`, in order of first appearance. */
export function draftPlaceholders(
  texts: ReadonlyArray<string>,
  placeholderFormat: number,
): DraftPlaceholder[] {
  const seen = new Set<string>();
  const result: DraftPlaceholder[] = [];
  for (const text of texts) {
    for (const [marker] of text.matchAll(placeholderPattern(placeholderFormat))) {
      if (seen.has(marker)) continue;
      seen.add(marker);
      result.push({ marker, prompt: placeholderPrompt(marker) });
    }
  }
  return result;
}

/** Splits text into plain runs and placeholder markers, for highlighting. */
export function splitPlaceholders(text: string, placeholderFormat: number) {
  const parts: Array<{ readonly text: string; readonly placeholder: boolean }> = [];
  let cursor = 0;
  for (const match of text.matchAll(placeholderPattern(placeholderFormat))) {
    if (match.index > cursor)
      parts.push({ text: text.slice(cursor, match.index), placeholder: false });
    parts.push({ text: match[0], placeholder: true });
    cursor = match.index + match[0].length;
  }
  if (cursor < text.length) parts.push({ text: text.slice(cursor), placeholder: false });
  return parts;
}

/** Replaces every copy of `marker`; `html` escapes the value for a markup body. */
export function fillPlaceholder(text: string, marker: string, value: string, html: boolean) {
  return text.replaceAll(marker, html ? escapeHtml(value) : value);
}
