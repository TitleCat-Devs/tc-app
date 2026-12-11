import { companyGroup, crmCompanyRef, crmIssueRef, crmPersonRef } from "../links/itemRef";
import {
  workObject,
  type WorkObject,
  type WorkObjectEntry,
  type WorkObjectField,
} from "../objects/workObject";
import {
  getIssueDetail,
  listIssueComments,
  type CrmActivity,
  type CrmComment,
  type CrmCompany,
  type CrmIssue,
  type CrmPerson,
} from "./crmApi";
import { addressText, isClosedState, PRIORITY_NAMES } from "./crmModel";

/** A company a record links to; list rows know only its name. */
export interface CrmCompanyName {
  readonly id?: string;
  readonly name: string;
}

const RECENT_ACTIVITIES = 25;
const ACTIVITY_TEXT_CHARS = 400;
const MAX_PEOPLE = 25;

const dayFormat = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
});

/** "Mar 4, 2026". A bare `YYYY-MM-DD` is a local date. */
function day(value: string | null | undefined) {
  if (!value) return null;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00`) : new Date(value);
  return Number.isNaN(date.getTime()) ? null : dayFormat.format(date);
}

const capitalize = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** The facts that have a value, in order. */
function fields(
  entries: ReadonlyArray<readonly [string, string | null | undefined | false]>,
): WorkObjectField[] {
  return entries.flatMap(([label, value]) =>
    typeof value === "string" && value.trim() !== "" ? [{ label, value }] : [],
  );
}

// The agent links companies to its session by id, so it gets them where they're known.
const relatedCompanies = (companies: ReadonlyArray<CrmCompanyName>) =>
  companies.flatMap((company) =>
    company.id ? [{ id: `crm-company:${company.id}`, title: company.name }] : [],
  );

export const crmIssueItemRef = (issue: CrmIssue, companies: ReadonlyArray<CrmCompanyName> = []) =>
  crmIssueRef(issue.id, `${issue.identifier} ${issue.title}`, {
    group: companyGroup(companies[0]?.id),
    snippet: issue.description,
  });

const commentEntry = (comment: CrmComment): WorkObjectEntry => ({
  author: comment.user?.name ?? "Someone",
  ...(comment.createdAt ? { at: comment.createdAt } : {}),
  body: comment.body,
});

function crmIssueObject(
  issue: CrmIssue,
  options: {
    readonly companies?: ReadonlyArray<CrmCompanyName>;
    /** Newest first, as the CRM lists them; null when they couldn't be loaded. */
    readonly comments?: ReadonlyArray<CrmComment> | null;
    readonly creator?: string | null;
  } = {},
): WorkObject {
  const { companies = [], comments, creator } = options;
  const title = `${issue.identifier} ${issue.title}`;
  // Company labels repeat the linked companies.
  const companyNames = new Set(companies.map((company) => company.name.toLowerCase()));
  const labels = issue.labels.nodes.flatMap((label) =>
    label.name && !companyNames.has(label.name.toLowerCase()) ? [label.name] : [],
  );
  const checkBack = day(issue.checkpointAt);
  const waiting =
    !isClosedState(issue.state.type) && (issue.waitingFor || checkBack)
      ? `${issue.waitingFor || "someone"}${checkBack ? `, check back ${checkBack}` : ""}`
      : null;
  return workObject({
    kind: "crm-issue",
    title,
    ref: crmIssueItemRef(issue, companies),
    body: issue.description?.trim() ?? "",
    details: {
      source: companies.map((company) => company.name).join(", ") || "CRM issue",
      link: issue.url,
      author: creator ?? undefined,
      at: issue.createdAt ?? undefined,
      fields: fields([
        ["Status", issue.state.name],
        ["Priority", issue.priority > 0 && PRIORITY_NAMES[issue.priority]],
        ["Assignee", issue.assignee?.name ?? issue.assignee?.email ?? "Unassigned"],
        ["Due", day(issue.dueDate)],
        ["Waiting for", waiting],
        ["Companies", companies.map((company) => company.name).join(", ")],
        ["Project", issue.project?.name],
        ["Labels", labels.join(", ")],
        ["Comments", comments === null && "Couldn’t be loaded"],
      ]),
      thread: comments?.toReversed().map(commentEntry),
      related: relatedCompanies(companies),
    },
  });
}

/** The issue with its comments and creator read from the CRM; a failed read leaves that part out. */
export async function loadCrmIssueObject(
  issue: CrmIssue,
  companies: ReadonlyArray<CrmCompanyName> = [],
): Promise<WorkObject> {
  const [comments, activity] = await Promise.all([
    listIssueComments(issue.id).then(
      (page) => page.nodes,
      () => null,
    ),
    getIssueDetail(issue.id).then(
      (detail) => detail.activity,
      () => [],
    ),
  ]);
  const created = activity.find((event) => event.action === "created");
  return crmIssueObject(issue, {
    companies,
    comments,
    creator: created ? (created.actor.name ?? "TitleCat") : null,
  });
}

function activityEntry(activity: CrmActivity): WorkObjectEntry {
  const kind = capitalize(activity.kind);
  const detail = activity.data.summary ?? activity.data.text?.slice(0, ACTIVITY_TEXT_CHARS);
  return {
    author: addressText(activity.data.from) ?? activity.data.author ?? kind,
    at: activity.occurredAt,
    body: [activity.subject ? `${kind}: ${activity.subject}` : kind, detail]
      .filter(Boolean)
      .join("\n"),
  };
}

/** The latest activities, oldest first; the CRM lists them newest first. */
const activityThread = (activities: ReadonlyArray<CrmActivity>) =>
  activities.length === 0
    ? undefined
    : activities.slice(0, RECENT_ACTIVITIES).toReversed().map(activityEntry);

function peopleText(people: ReadonlyArray<CrmPerson>) {
  const shown = people.slice(0, MAX_PEOPLE).map((person) => {
    const about = [person.title, person.name ? person.email : null].filter(Boolean).join(", ");
    const name = person.name || person.email;
    return about ? `${name} (${about})` : name;
  });
  const more = people.length - shown.length;
  return [...shown, ...(more > 0 ? [`${more} more`] : [])].join("; ");
}

export function crmCompanyObject(
  company: CrmCompany,
  options: {
    readonly people?: ReadonlyArray<CrmPerson>;
    /** Newest first, as the CRM lists them. */
    readonly activities?: ReadonlyArray<CrmActivity>;
  } = {},
): WorkObject {
  const { people = [], activities = [] } = options;
  return workObject({
    kind: "crm-company",
    title: company.name,
    ref: crmCompanyRef(company.id, company.name, company.summary),
    body: company.summary?.trim() ?? "",
    details: {
      source: "CRM company",
      fields: fields([
        ["Domains", company.domains?.join(", ")],
        ["Stage", company.stage],
        ["Status", company.status],
        ["Category", company.category],
        ["Owner", company.ownerId],
        ["Last activity", day(company.lastActivityAt)],
        ["People", peopleText(people)],
      ]),
      thread: activityThread(activities),
    },
  });
}

export function crmPersonObject(
  person: CrmPerson,
  options: { readonly company?: CrmCompanyName | null } = {},
): WorkObject {
  const { company } = options;
  const name = person.name || person.email;
  const emails = [...new Set([person.email, ...(person.emails ?? [])])].filter(Boolean);
  return workObject({
    kind: "crm-person",
    title: name,
    ref: crmPersonRef(person.id, name, {
      group: companyGroup(person.companyId),
      snippet: person.title,
    }),
    body: person.summary?.trim() ?? "",
    details: {
      source: company?.name ?? "CRM person",
      fields: fields([
        ["Email", emails.join(", ")],
        ["Role", person.title],
        ["Company", company?.name],
      ]),
      related: relatedCompanies(company ? [company] : []),
    },
  });
}
