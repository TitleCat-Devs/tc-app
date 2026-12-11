import { escapeHtml } from "../escapeHtml";
import type {
  CrmAddress,
  CrmIssue,
  CrmIssueFields,
  CrmIssueFilters,
  CrmIssueView,
  CrmStateType,
  CrmTeamOptions,
} from "./crmApi";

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

export function addressText(address: CrmAddress | string | null | undefined) {
  if (!address) return null;
  if (typeof address === "string") return address;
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
    ...(typeof display.ordering === "string"
      ? { sort: display.ordering as NonNullable<CrmIssueFilters["sort"]> }
      : { sort: "priority" }),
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
    const params = FILTER_PARAMS[field];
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
