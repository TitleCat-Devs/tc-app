import type { ScopedThreadRef } from "@t3tools/contracts";
import { TITLECAT_ADMIN_HOSTNAME, TITLECAT_SLACK_HOSTNAME } from "@t3tools/shared/forkBrand";

import { containsLikelySecret, isPrivateMarker } from "./capture/capturePrivacy";
import { isChromeSidePanel } from "./chrome-extension/runtime";
import { listCompanies, listIssues, listPeople } from "./crm/crmApi";
import {
  isRecordSearch,
  recordFromQuery,
  recordHref,
  recordLabel,
  RECORD_LABELS,
} from "./records/recordLinks";
import { searchTitlecatRecords } from "./records/recordsApi";
import { parseSlackSearch } from "./slack/slackRoute";

export const WORKSPACE_SEARCH_QUERY = "titlecat:";

export const SEARCH_SCOPES = {
  titlecat: "Search TitleCat",
  customers: "Companies and people",
  issues: "CRM issues",
  files: "Files and recordings",
  mail: "All CRM mail",
  support: "Support mail",
  meetings: "Granola meetings",
  sessions: "Team sessions",
  archive: "Session archive",
} as const;

export type WorkspaceSearchScope = keyof typeof SEARCH_SCOPES;
export type WorkspaceSearchResult = {
  readonly scope: WorkspaceSearchScope | "slack";
  readonly title: string;
  readonly detail?: string | undefined;
  readonly href: string;
  readonly original?: { readonly id: string; readonly ref: ScopedThreadRef | null };
};

const ISSUE = /^TIT-([1-9]\d{0,11})$/i;
const UUID = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;

export function directWorkspaceResult(query: string): WorkspaceSearchResult | null {
  const text = query.trim();
  const record = recordFromQuery(text);
  if (record) return { scope: "files", title: recordLabel(record), href: recordHref(record) };
  const issue = ISSUE.exec(text);
  if (issue)
    return { scope: "issues", title: text.toUpperCase(), href: `/crm/issues/TIT-${issue[1]}` };
  if (!/^https:\/\/[^/]/i.test(text) || /[\s\\]/.test(text) || text.length > 4096) return null;
  const url = URL.parse(text);
  if (!url || url.protocol !== "https:" || url.port || url.username || url.password) return null;
  if (url.hostname === TITLECAT_SLACK_HOSTNAME) {
    const match = /^\/archives\/([A-Z0-9]+)\/(p\d+)\/?$/.exec(url.pathname);
    if (!match) return null;
    const { c, at } = parseSlackSearch({ c: match[1], at: match[2] });
    return c && at
      ? {
          scope: "slack",
          title: "Open Slack message",
          href: `/slack?${new URLSearchParams({ c, at })}`,
        }
      : null;
  }
  if (url.hostname === TITLECAT_ADMIN_HOSTNAME && url.pathname === "/internal/crm") {
    for (const [key, section] of [
      ["company", "companies"],
      ["person", "people"],
      ["issue", "issues"],
    ] as const) {
      const id = url.searchParams.get(key);
      if (id && (UUID.test(id) || (section === "issues" && ISSUE.test(id)))) {
        return {
          scope: key === "issue" ? "issues" : "customers",
          title: `Open CRM ${key}`,
          href: `/crm/${section}/${id}`,
        };
      }
    }
  }
  return null;
}

export function searchScope(input: string): WorkspaceSearchScope | undefined {
  return Object.hasOwn(SEARCH_SCOPES, input) ? (input as WorkspaceSearchScope) : undefined;
}

/** Outside the TitleCat picker, a command, file path, or general thread query stays local. */
export function workspaceSearchQuery(input: string, selected?: WorkspaceSearchScope) {
  const text = input.trim();
  const match = /^([a-z]+):\s*(.*)$/i.exec(text);
  const scope = match && searchScope(match[1]!.toLowerCase());
  const query = scope ? match![2]!.trim() : text;
  const source = scope || selected;
  if ((!source || source === "titlecat") && /^rec:/i.test(query))
    return { scope: "files" as const, text: query };
  return { scope: source, text: query };
}

export function isWorkspaceQuery(input: string) {
  return (
    !isChromeSidePanel() &&
    (workspaceSearchQuery(input).scope !== undefined || directWorkspaceResult(input) !== null)
  );
}

export function canSearchWorkspace(text: string, scope?: WorkspaceSearchScope) {
  if ((scope === "files" || scope === "sessions") && /^[1-9]\d{1,17}$/.test(text)) return true;
  const recording = /^rec:/i.test(text);
  // Instrument numbers routinely have as many digits as a credit card number.
  if (/^rec: *\d+(?:[./-]\d+)*$/i.test(text)) return isRecordSearch(text);
  return (
    text.length >= 2 &&
    text.length <= 100 &&
    (recording ? isRecordSearch(text) && !text.includes("..") : !text.includes("/")) &&
    !containsLikelySecret(text, scope === "sessions" ? "records" : undefined) &&
    (scope === "sessions" || !isPrivateMarker(text)) &&
    !/\b(?:bearer|password|token|secret|api[ _-]?key)\s+\S+/i.test(text) &&
    !/\b(?:grn_|gh[pousr]_|github_pat_|sk-|xox[baprs]-)\S+/i.test(text) &&
    !/[\n\r\t\\<>{}=?]/.test(text) &&
    !/^(?:[./~@>$]|[\w+.-]+:)/i.test(text.replace(/^rec:/i, "").trim()) &&
    !text.includes("://") &&
    !/\S{48}/.test(text)
  );
}

async function customers(query: string, signal: AbortSignal): Promise<WorkspaceSearchResult[]> {
  const { companies } = await listCompanies(query, signal);
  return companies.slice(0, 5).map((company) => ({
    scope: "customers",
    title: company.name,
    detail: company.domains?.[0] ?? "Company",
    href: `/crm/companies/${encodeURIComponent(company.id)}`,
  }));
}

async function people(query: string, signal: AbortSignal): Promise<WorkspaceSearchResult[]> {
  const page = await listPeople(query, 1, signal);
  return page.people.slice(0, 5).map((person) => ({
    scope: "customers",
    title: person.name || person.email,
    detail: person.name ? person.email : "Contact",
    href: `/crm/people/${encodeURIComponent(person.id)}`,
  }));
}

async function issues(query: string, signal: AbortSignal): Promise<WorkspaceSearchResult[]> {
  const { nodes } = await listIssues({ search: query, sort: "updated", limit: 6 }, signal);
  return nodes.slice(0, 6).map((issue) => ({
    scope: "issues",
    title: `${issue.identifier}  ${issue.title}`,
    detail: issue.state.name ?? undefined,
    href: `/crm/issues/${encodeURIComponent(issue.identifier || issue.id)}`,
  }));
}

async function records(query: string, signal: AbortSignal) {
  const page = await searchTitlecatRecords(query, signal);
  const items = page.records.map<WorkspaceSearchResult>((record) => ({
    scope: "files",
    title: record.title,
    detail: [RECORD_LABELS[record.kind], record.subtitle, record.status]
      .filter(Boolean)
      .join(" · "),
    href: recordHref(record),
  }));
  return { items, hasMore: page.hasMore };
}

async function searchMail(
  query: string,
  scope: "mail" | "support",
  signal: AbortSignal,
): Promise<WorkspaceSearchResult[]> {
  const [{ sharedMailbox }, { fetchSharedAccounts, fetchSharedMail }] = await Promise.all([
    import("./mail/sharedMail"),
    import("./mail/sharedMailApi"),
  ]);
  signal.throwIfAborted();
  const support = scope === "support";
  const accounts = support ? await fetchSharedAccounts(signal) : { accounts: [], support: null };
  signal.throwIfAborted();
  const mailbox = support ? "support" : "crm";
  const account = sharedMailbox(accounts, new URLSearchParams({ mailbox, label: "ALL", q: query }));
  if (!account) throw new Error("Mailbox unavailable");
  const { threads } = await fetchSharedMail(account, signal);
  return threads.slice(0, 8).map((thread) => ({
    scope,
    title: thread.subject || "No subject",
    detail: thread.from,
    href: `/mail?${new URLSearchParams({ mailbox, label: "ALL", thread: thread.id })}`,
  }));
}

type SearchMatches = {
  results: WorkspaceSearchResult[];
  moreFiles: boolean;
  incomplete: boolean;
};

async function searchSessions(
  query: string,
  scope: "sessions" | "archive",
  signal: AbortSignal,
  onPartial?: (rows: WorkspaceSearchResult[]) => void,
): Promise<SearchMatches> {
  const [{ listTeamSessions, ownedTeamThreadRef }, { sessionQueries, sessionTitle }] =
    await Promise.all([
      import("./team-sessions/teamSessionsApi"),
      import("./team-sessions/teamSessions"),
    ]);
  signal.throwIfAborted();
  const limit = 8;
  const { notes, threads } = sessionQueries(
    {
      source: scope === "archive" ? "archive" : "panther",
      owner: "",
      view: "all",
      q: query,
    },
    0,
    0,
    limit,
  );
  let shown = false;
  const responses = await Promise.allSettled(
    (threads ? [threads, notes] : [notes]).map(async (request) => {
      const { sessions } = await listTeamSessions(request, signal);
      signal.throwIfAborted();
      const rows = sessions.slice(0, limit).map((session) => ({
        scope,
        title: sessionTitle(session),
        detail:
          session.source === "archive"
            ? session.owner
            : (session.source === "thread" ? "Conversation" : "Checkpoint") + " · " + session.owner,
        href: `/sessions?${new URLSearchParams({ session: session.id })}`,
        ...(session.source === "thread" && session.mine
          ? { original: { id: session.id, ref: ownedTeamThreadRef(session) } }
          : {}),
      }));
      if (threads && rows.length && !shown) {
        shown = true;
        onPartial?.(rows);
      }
      return rows;
    }),
  );
  signal.throwIfAborted();
  const [first, second] = responses.map((response) =>
    response.status === "fulfilled" ? response.value : [],
  );
  // Keep a checkpoint reachable even when all eight conversation slots match.
  const results = [...first!.slice(0, second?.length ? limit - 1 : limit), ...(second ?? [])].slice(
    0,
    limit,
  );
  return {
    results,
    moreFiles: false,
    incomplete: responses.some((result) => result.status === "rejected"),
  };
}

async function meetings(query: string, signal: AbortSignal): Promise<WorkspaceSearchResult[]> {
  const { searchGranolaNotes } = await import("./granola/granola");
  signal.throwIfAborted();
  const notes = await searchGranolaNotes(query, signal);
  signal.throwIfAborted();
  return notes.slice(0, 8).map((note) => ({
    scope: "meetings",
    title: note.title,
    detail: note.createdAt.slice(0, 10),
    href: `/granola?${new URLSearchParams({ note: note.id })}`,
  }));
}

export async function searchWorkspace(
  scope: WorkspaceSearchScope,
  query: string,
  signal: AbortSignal,
  onPartial?: (rows: WorkspaceSearchResult[]) => void,
): Promise<SearchMatches> {
  signal.throwIfAborted();
  if (!canSearchWorkspace(query, scope))
    return { results: [], incomplete: false, moreFiles: false };
  if (scope === "sessions" || scope === "archive")
    return searchSessions(query, scope, signal, onPartial);
  const sources: Promise<WorkspaceSearchResult[]>[] = [];
  if (scope === "titlecat" || scope === "customers")
    sources.push(customers(query, signal), people(query, signal));
  if (scope === "titlecat" || scope === "issues") sources.push(issues(query, signal));
  let moreFiles = false;
  if (scope === "titlecat" || scope === "files") {
    sources.push(
      records(query, signal).then((page) => {
        moreFiles = page.hasMore;
        return page.items;
      }),
    );
  }
  if (scope === "mail" || scope === "support") sources.push(searchMail(query, scope, signal));

  if (scope === "meetings") sources.push(meetings(query, signal));
  const settled = await Promise.allSettled(sources);
  signal.throwIfAborted();
  return {
    results: settled.flatMap((result) => (result.status === "fulfilled" ? result.value : [])),
    moreFiles,
    incomplete: settled.some((result) => result.status === "rejected"),
  };
}
